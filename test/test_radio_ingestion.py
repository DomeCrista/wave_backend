from pathlib import Path
from contextlib import closing
import json
import sqlite3
import tempfile
import threading
import unittest
from unittest.mock import patch
from urllib.request import Request,urlopen
from urllib.error import HTTPError
from backend.core.storage import TelemetryStorage, STORAGE_SCHEMA_VERSION
from backend.ingest.service import IngestionService
from backend.core.errors import IngestionError
from backend.ingest.radio import decode_radio,record_json
from backend.ingest.radio_storage import migrate
from backend.generated import radio_diagnostics_pb2 as pb
from backend.web.api import ThreadingHTTPServer,make_handler
from backend.ingest.mqtt import MqttSubscriber
from backend.ingest.mqtt_adapter import MqttIngestionAdapter
from backend.core.config import MqttConfiguration
from tools.generate_radio_golden import build_envelope
from tools.generate_golden_payload import build_envelope as snapshot
from test_backend_mqtt import FakeClient

def wire(e): return e.SerializeToString(deterministic=True).hex()

class RadioTest(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(); self.path=Path(self.temp.name)/'test.sqlite3'
        self.storage=TelemetryStorage(self.path);self.service=IngestionService(self.storage)
    def tearDown(self): self.storage.close();self.temp.cleanup()
    def establish(self):
        e=snapshot();e.device_id='radio-test';e.boot_id=77
        self.service.ingest_hex(wire(e),1000)
    def query(self,**kw):return self.service.query_radio('radio-test','77',0,**kw)
    def ingest(self,e=None): return self.service.ingest_radio_hex(wire(e or build_envelope()),2000)

    def test_unknown_dedup_conflict_and_raw(self):
        with self.assertRaises(IngestionError) as caught:self.ingest()
        self.assertEqual('unknown_trip',caught.exception.code);self.assertEqual(1,self.service.unknown_radio_trips)
        self.establish();self.assertEqual([],self.query()['items'])
        self.assertEqual('accepted',self.ingest()['status']);self.assertEqual('duplicate',self.ingest()['status'])
        e=build_envelope();e.rf.rssi_code=21
        with self.assertRaises(IngestionError):self.ingest(e)
        self.assertEqual(bytes.fromhex(wire(build_envelope())),self.storage.connection.execute('SELECT raw_payload FROM radio_diagnostics').fetchone()[0])
        self.assertEqual(1,len(self.query()['items']))

    def test_rssi_endpoints_ber_unknown_and_ttl(self):
        for code,dbm,relation in ((0,-113,'AT_MOST'),(1,-111,'EXACT'),(30,-53,'EXACT'),(31,-51,'AT_LEAST'),(99,None,None)):
            e=build_envelope();e.rf.rssi_code=code
            decode_radio(wire(e));r=record_json(e,2000)['rf']
            self.assertEqual((dbm,relation),(r['rssi_dbm'],r['rssi_relation']));self.assertIsNone(r['ber_interval'])
            self.assertEqual('UNAVAILABLE' if code==99 else 'VALID',r['quality'])
        e=build_envelope();e.created_uptime_ms=24000
        self.assertEqual('STALE',record_json(e,2000)['rf']['quality'])
        e.created_uptime_ms=10000;e.rf.invalidated_by_loss=True
        self.assertEqual('STALE',record_json(e,2000)['rf']['quality'])
        e.rf.last_attempt_status=pb.TIMEOUT;e.rf.invalidated_by_loss=False
        self.assertEqual('STALE',record_json(e,2000)['rf']['quality'])

    def test_canonical_unavailable_and_separate_loss_rf(self):
        e=build_envelope();e.rf.CopyFrom(pb.RfObservation(rssi_code=99,ber_code=99));e.registration.Clear()
        decode_radio(wire(e));r=record_json(e,2000)
        self.assertIsNone(r['rf']['age_ms']);self.assertIsNone(r['registration']['status'])
        self.assertEqual(-103,r['last_loss']['rf_before_loss']['rssi_dbm'])
        self.assertEqual('7000',r['last_loss']['observed_uptime_ms'])

    def test_reject_domains_temporal_presence_and_wire_aliases(self):
        mutations=[lambda e:setattr(e.rf,'rssi_code',32),lambda e:setattr(e.rf,'ber_code',8),
            lambda e:setattr(e.rf,'observed_uptime_ms',10001),lambda e:setattr(e.rf,'last_attempt_status',99),
            lambda e:setattr(e.rf,'has_attempt',False),lambda e:setattr(e,'boot_id',0),
            lambda e:setattr(e.registration,'status',9),lambda e:setattr(e.last_loss,'loss_id',0),
            lambda e:setattr(e.last_loss.rf_before_loss,'attempt_uptime_ms',7001),lambda e:e.ClearField('health'),
            lambda e:setattr(e.health,'diagnostic_attempts',0)]
        for mutation in mutations:
            e=build_envelope();mutation(e)
            with self.subTest(mutation=mutation),self.assertRaises(IngestionError):decode_radio(wire(e))
        raw=bytes.fromhex(wire(build_envelope()))
        for data in (raw+b'\x08\x01',raw+b'\xa0\x06\x01',b'\x08\x81\x00'+raw[2:]):
            with self.assertRaises(IngestionError):decode_radio(data.hex())
        for data in (b'A'*1025,b'\xff',b'xyz'):
            with self.assertRaises(IngestionError):decode_radio(data)

    def test_out_of_order_uint64_cursor_filters_and_snapshot_unchanged(self):
        self.establish();before=dict(self.storage.connection.execute('SELECT * FROM devices').fetchone())
        for n in (3,1,2):
            e=build_envelope();e.diagnostic_id=n;e.health.diagnostic_attempts=n;e.created_uptime_ms=2**64-1 if n==3 else 10000
            self.ingest(e)
        page=self.query(limit=1);self.assertEqual('1',page['items'][0]['diagnostic_id']);self.assertEqual('3',page['latest']['diagnostic_id'])
        rest=self.query(cursor=page['next_cursor']);self.assertEqual(['2','3'],[i['diagnostic_id'] for i in rest['items']])
        self.assertEqual(str(2**64-1),rest['items'][-1]['created_uptime_ms'])
        self.assertEqual(1,len(self.query(from_uptime_ms=10001)['items']))
        self.assertEqual(before,dict(self.storage.connection.execute('SELECT * FROM devices').fetchone()))
        for kw in ({'limit':1001},{'cursor':'[]'},{'cursor':'"12"'},{'cursor':'["01","1"]'},{'from_uptime_ms':10,'to_uptime_ms':1}):
            with self.assertRaises(ValueError):self.query(**kw)

    def test_schema3_upgrade_backup_and_rollback_preserve_snapshots_and_existing_tables(self):
        self.establish()
        self.storage.connection.execute('CREATE TABLE obsolete_records (value TEXT)')
        self.storage.connection.execute("INSERT INTO obsolete_records VALUES ('preserved')")
        self.storage.connection.commit()
        self.storage.close()
        with closing(sqlite3.connect(self.path)) as db:
            db.execute('DROP TABLE radio_diagnostics');db.execute('PRAGMA user_version=3');db.commit()
        with patch('backend.ingest.radio_storage.migrate',side_effect=RuntimeError('injected')):
            with self.assertRaises(RuntimeError):TelemetryStorage(self.path)
        with closing(sqlite3.connect(self.path)) as db:
            self.assertEqual(3,db.execute('PRAGMA user_version').fetchone()[0]);self.assertEqual(1,db.execute('SELECT COUNT(*) FROM messages').fetchone()[0])
        self.storage=TelemetryStorage(self.path);self.service=IngestionService(self.storage)
        self.assertIn('pre-wi062',self.storage.migration_backup_path.name)
        with closing(sqlite3.connect(self.storage.migration_backup_path)) as db:self.assertEqual(3,db.execute('PRAGMA user_version').fetchone()[0])
        self.assertEqual(STORAGE_SCHEMA_VERSION,self.storage.connection.execute('PRAGMA user_version').fetchone()[0])
        self.assertEqual('accepted',self.ingest()['status'])
        self.assertEqual('preserved',self.storage.connection.execute('SELECT value FROM obsolete_records').fetchone()[0])

    def test_trip_delete_cascades_radio_and_rejects_orphan_afterwards(self):
        self.establish();self.ingest()
        self.storage.delete_trip('radio-test','77',0)
        self.assertEqual(0,self.storage.connection.execute('SELECT COUNT(*) FROM radio_diagnostics').fetchone()[0])
        with self.assertRaises(IngestionError) as caught:self.ingest()
        self.assertEqual('unknown_trip',caught.exception.code)

    def test_http_radio_cap_unknown_and_cursor(self):
        server=ThreadingHTTPServer(('127.0.0.1',0),make_handler(self.service, require_login=False));thread=threading.Thread(target=server.serve_forever);thread.start()
        base=f'http://127.0.0.1:{server.server_port}'
        try:
            for data,status in ((b'A'*1025,413),(wire(build_envelope()).encode(),409)):
                with self.assertRaises(HTTPError) as caught:urlopen(Request(base+'/ingest/radio',data=data),timeout=3)
                self.assertEqual(status,caught.exception.code);caught.exception.close()
            self.establish()
            with urlopen(Request(base+'/ingest/radio',data=wire(build_envelope()).encode()),timeout=3) as response:self.assertEqual('accepted',json.load(response)['status'])
            with urlopen(base+'/devices/radio-test/radio?boot_id=77&trip_number=0',timeout=3) as response:self.assertEqual(-73,json.load(response)['items'][0]['rf']['rssi_dbm'])
        finally:server.shutdown();thread.join();server.server_close()

    def test_mqtt_radio_topic_suback_cap_and_log(self):
        self.establish();client=FakeClient();logs=[]
        sub=MqttSubscriber(MqttConfiguration('broker.example',1883,'snapshot','test'),MqttIngestionAdapter(self.service,'snapshot'),lambda _:client,log_sink=logs.append)
        sub.start(network=False)
        try:
            sub._on_connect(client,None,None,0,None)
            self.assertEqual(4,len(client.subscription[0]))
            sub._on_subscribe(client,None,1,[0,128,0],None);self.assertEqual('subscribe_failed',sub.health()['network_error'])
            sub._on_subscribe(client,None,1,[0,0,0,0],None)
            message=type('Message',(),{'topic':'snapshot/radio','payload':wire(build_envelope()).encode()})()
            sub._on_message(client,None,message);sub._queue.join();sub._logs.join()
            self.assertEqual(1,sub.accepted);self.assertIn('radio=1',logs[0]);self.assertEqual(0,sub.log_errors)
            message.payload=b'A'*1025;sub._on_message(client,None,message);self.assertEqual(1,sub.dropped_oversize)
        finally:self.assertTrue(sub.stop())
