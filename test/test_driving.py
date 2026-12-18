import copy
import hashlib
import json
import math
from pathlib import Path
import sqlite3
import tempfile
import threading
import unittest
from contextlib import closing
from unittest.mock import patch
from urllib.request import urlopen, Request
from urllib.error import HTTPError
from http.server import ThreadingHTTPServer

from backend.driving.driving_contract import pb,validate,utc_us,PROFILE,SIGNAL_META
from backend.driving.driving_analytics import (DriveScoreEngine,metrics,normalized_events,
    insights,route_similarity,FuelEnergyService)
from backend.web.api import make_handler
from backend.core.errors import IngestionError
from backend.ingest.mqtt_adapter import MqttIngestionAdapter
from backend.ingest.service import IngestionService
from backend.core.storage import TelemetryStorage, STORAGE_SCHEMA_VERSION

ROOT=Path(__file__).resolve().parents[1]
FIXTURE=json.loads((ROOT/'test/data/driving_v1_packets.json').read_text())
PACKETS=[bytes.fromhex(v) for v in FIXTURE['packets_hex']]
TOPIC='wavecar/v1/devices/drive-test/driving/events'


def batch(index=0,**kwargs):
    b=pb.DrivingEventBatch.FromString(PACKETS[index])
    for k,v in kwargs.items(): setattr(b,k,v)
    return b


class DrivingTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.path=Path(self.tmp.name)/'test.db'
        self.storage=TelemetryStorage(self.path)
        self.service=IngestionService(self.storage)
        self.adapter=MqttIngestionAdapter(self.service,'wavecar/v1/devices/+/telemetry')

    def tearDown(self):
        self.service.analytics.close();self.storage.close();self.tmp.cleanup()

    def send(self,b):
        return self.adapter.on_message(TOPIC,b if isinstance(b,bytes) else b.SerializeToString())

    def event(self): return self.service.driving.list('drive-test')[0]

    def observations(self,speeds=None,boot='18446744073709551615',utc=None):
        # Original telemetry storage remains untouched; these are analytical observation fixtures.
        speeds=speeds or [30]*20
        c=self.storage.connection
        c.execute('PRAGMA foreign_keys=OFF')
        base=c.execute('SELECT COALESCE(MAX(message_id),0) FROM driving_trip_observations').fetchone()[0]
        for i,s in enumerate(speeds):
            t=i*1000000
            c.execute('INSERT INTO driving_trip_observations VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
                (base+i+1,'drive-test',boot,0,str(t),str(utc+t) if utc is not None else None,
                 s,1000 if s>0 else 0,i*10,9+i*.0001,45,str(t)))
        c.commit()

    def test_actual_cpp_binary_all_categories_signals(self):
        self.assertEqual(hashlib.sha256((ROOT/'test/data/driving_events_v1.proto').read_bytes()).hexdigest(),FIXTURE['schema_sha256'])
        for raw in reversed(PACKETS): self.assertEqual(self.send(raw)['status'],'accepted')
        events=self.service.driving.list('drive-test')
        self.assertEqual({p['event']['type'] for p in events},set(range(1,24)))
        self.assertTrue(all(p['transport_complete'] and p['capture_complete'] for p in events))
        self.assertTrue(all(not p['replay_possible'] for p in events))
        self.assertEqual(set(SIGNAL_META),set(range(1,36)))
        detail=self.service.driving.detail('drive-test',events[0]['id'],True)
        self.assertEqual(detail['identity']['boot_id'],str(2**64-1))
        self.assertEqual(bytes.fromhex(detail['packets'][0]['raw_hex']),PACKETS[(int(events[0]['identity']['event_id'])-1)*3])

    def test_duplicate_conflict_durable_restart(self):
        self.send(PACKETS[1]);self.send(PACKETS[0])
        self.assertEqual(self.send(PACKETS[1])['status'],'duplicate')
        b=batch(1);b.context[0].values[0].value=11
        self.assertEqual(self.send(b)['status'],'conflict')
        self.storage.close();self.storage=TelemetryStorage(self.path);self.service=IngestionService(self.storage)
        self.adapter=MqttIngestionAdapter(self.service,'wavecar/v1/devices/+/telemetry')
        self.send(PACKETS[2]);self.assertTrue(self.event()['transport_complete'])
        self.assertEqual(self.service.driving.health('drive-test')['diagnostics']['conflict'],1)

    def test_qos0_loss_keeps_summary_orphan_and_gap(self):
        self.send(PACKETS[0]);self.send(PACKETS[2]);e=self.event()
        self.assertEqual(e['missing_chunks'],[1]);self.assertFalse(e['capture_complete'])
        self.assertTrue(e['analytics_usable']);self.assertIsNotNone(e['event'])
        health=self.service.driving.health('drive-test');self.assertEqual(health['sequence_gaps'][0]['from'],'2')
        self.service.driving.cleanup(10**15)
        self.assertEqual(self.event()['status'],'incomplete')
        self.send(PACKETS[1]);self.assertTrue(self.event()['transport_complete'])
        self.assertFalse(self.service.driving.health('drive-test')['sequence_gaps'])

    def test_orphan_and_retention(self):
        self.send(PACKETS[1]);self.assertIsNone(self.event()['event'])
        self.service.driving.cleanup(10**15)
        self.assertEqual(self.storage.connection.execute('SELECT COUNT(*) FROM driving_packets').fetchone()[0],1)
        self.send(PACKETS[0]);self.assertIsNotNone(self.event()['event'])

    def test_revision_precedence_and_interrupted_final(self):
        b=batch();b.revision=1;b.event.lifecycle=3;b.batch_sequence=100;b.event.reasons=16
        self.send(b);self.assertEqual(self.event()['revision'],1)
        self.send(PACKETS[0]);self.assertEqual(self.event()['revision'],2)
        b.batch_sequence=101
        self.assertEqual(self.send(b)['status'],'conflict')
        self.assertEqual(self.event()['revision'],2)
        b=batch(3);b.event.lifecycle=3;b.event.reasons=16
        self.send(b);self.assertFalse(self.event()['analytics_usable'])

    def test_metadata_and_count_mismatch(self):
        self.send(PACKETS[0]);self.send(PACKETS[1]);b=batch(2,configuration_hash=43)
        self.send(b);self.assertFalse(self.event()['transport_complete'])
        self.assertIn('METADATA_CONFLICT',self.event()['reasons'])

    def test_clock_reference_can_change_between_chunks(self):
        for i in range(3):
            b=batch(i,utc_valid=True,utc_reference_ms=1700000000000+i,utc_reference_monotonic_us=2000000+i*1000)
            self.send(b)
        self.assertTrue(self.event()['transport_complete'])
        self.assertEqual(self.event()['utc_start_us'],str(1700000000000000-990000))
        self.assertEqual(utc_us(batch(utc_valid=True,utc_reference_ms=1000,utc_reference_monotonic_us=2000),1000),999000)

    def test_presence_zero_and_timestamp_validation(self):
        self.assertIsNone(utc_us(batch(),0))
        b=batch(1);self.assertEqual(validate(b.SerializeToString()).context[0].values[0].value,0)
        b.context[0].values[0].acquired_us=b.context[0].sample_us+1
        with self.assertRaises(IngestionError): self.send(b)
        b=batch(utc_valid=True)
        with self.assertRaises(IngestionError): self.send(b)

    def test_rejections_and_unsupported_preservation(self):
        for b in [batch(schema_version=2),batch(chunk_count=0),batch(chunk_index=3),batch(boot_id=0),batch(revision=3)]:
            with self.assertRaises(IngestionError): self.send(b)
        with self.assertRaises(IngestionError): self.adapter.on_message(TOPIC.replace('drive-test','other-device'),PACKETS[0])
        with self.assertRaises(IngestionError): self.send(b'0'*1101)
        b=batch();b.event.type=99
        with self.assertRaises(IngestionError): self.send(b)
        self.assertEqual(self.service.driving.health('drive-test')['diagnostics']['unsupported_event_type'],1)
        self.assertFalse(self.service.driving.list('drive-test'))

    def test_unknown_profile_preserves_unusable_event(self):
        self.send(batch(signal_profile='future-profile'))
        self.assertFalse(self.event()['analytics_usable'])

    def test_truncated_capture_and_invalid_raw_not_discarded(self):
        b=batch();b.event.reasons=32|2048;self.send(b);self.send(PACKETS[1])
        b=batch(2);b.source_frames[0].dlc=15;b.source_frames[0].flags=3;self.send(b)
        self.assertTrue(self.event()['transport_complete']);self.assertFalse(self.event()['capture_complete'])
        self.assertFalse(self.event()['raw_replay_evidence_available'])

    def test_sessionization_idempotent_exposure_and_late_event(self):
        self.observations();a=self.service.analytics;a.sessionize('drive-test')
        trips=a.trips('drive-test');self.assertEqual(len(trips),1)
        a.sessionize('drive-test');self.assertEqual([p['id'] for p in a.trips('drive-test')],[trips[0]['id']])
        for p in PACKETS[:3]:self.send(p)
        result=a.calculate('drive-test',trips[0]['id'])
        self.assertEqual(result['metrics']['received_count'],1)
        self.assertAlmostEqual(result['metrics']['driving_hours'],19/3600)
        self.assertAlmostEqual(result['metrics']['distance_km'],.19)
        self.assertEqual(result['score']['status'],'unscorable')
        self.assertEqual(result['events'][0]['location']['age_us'],'10000')
        self.assertIsNone(a.location('drive-test',dict(result['events'][0],identity={'boot_id':'other'})))

    def test_reboot_requires_continuity(self):
        a=self.service.analytics;self.observations([30]*5,boot='1');self.observations([30]*5,boot='2')
        a.sessionize('drive-test');self.assertEqual(len(a.trips('drive-test')),2)

    def test_reboot_merges_with_explicit_utc_motion(self):
        a=self.service.analytics;self.observations([30]*5,boot='1',utc=10**15)
        self.observations([30]*5,boot='2',utc=10**15+5000000)
        a.sessionize('drive-test');self.assertEqual(len(a.trips('drive-test')),1)

    def test_stop_temporary_and_completed(self):
        a=self.service.analytics;self.observations([30]*3+[0]*10+[30]*3)
        a.sessionize('drive-test');self.assertEqual(len(a.trips('drive-test')),1)
        self.storage.connection.execute('DELETE FROM driving_trip_observations');self.storage.connection.commit()
        self.observations([30]*3+[0]*905)
        a.sessionize('drive-test');self.assertEqual(a.trips('drive-test')[0]['state'],'COMPLETED')
        # The 15 min wait is not part of the journey: it ends when the stop began.
        self.assertEqual(self.segments(),[(0,3)])

    def segments(self):
        return [(int(r[0])//1000000,int(r[1])//1000000) for r in self.storage.connection.execute(
            'SELECT start_us,end_us FROM physical_trip_segments ORDER BY id')]

    def ignition(self,offs):
        # P372_T15_st as stored by the DBC decoder: 0 off, -1 on, one sample per observation.
        c=self.storage.connection
        d=c.execute("INSERT INTO dbc_signal_definitions(can_id,signal_name,unit) VALUES(840,'P372_T15_st','')").lastrowid
        for i,(m,) in enumerate(c.execute('SELECT message_id FROM driving_trip_observations ORDER BY message_id').fetchall()):
            c.execute('INSERT INTO dbc_samples VALUES(?,?,?,1,10)',(m,d,0 if i in offs else -1))
        c.commit()

    def test_engine_stopped_with_ignition_on_does_not_close(self):
        # Start&Stop at a long traffic light: rpm 0 for 155 s, then the journey goes on.
        a=self.service.analytics;self.observations([30]*3+[0]*155+[30]*3);self.ignition(set())
        a.sessionize('drive-test');self.assertEqual(self.segments(),[(0,160)])

    def test_ignition_off_closes_at_once_and_ignores_the_parked_tail(self):
        a=self.service.analytics;self.observations([30]*3+[0]*20+[30]*3);self.ignition(set(range(5,20)))
        for _ in range(2):
            a.sessionize('drive-test');self.assertEqual(self.segments(),[(0,5),(23,25)])
        self.assertEqual(len(a.trips('drive-test')),2)
        self.assertEqual(self.storage.connection.execute("SELECT COUNT(*) FROM physical_trips WHERE state='COMPLETED'").fetchone()[0],1)

    def test_stale_ignition_off_is_ignored(self):
        a=self.service.analytics;self.observations([30]*3+[0]*20+[30]*3);self.ignition(set(range(5,20)))
        self.storage.connection.execute('UPDATE dbc_samples SET quality=2');self.storage.connection.commit()
        a.sessionize('drive-test');self.assertEqual(self.segments(),[(0,25)])

    def test_key_on_before_cranking_does_not_start_a_journey(self):
        a=self.service.analytics;self.observations([0]*10+[30]*3);self.ignition(set(range(0,5)))
        a.sessionize('drive-test');self.assertEqual(self.segments(),[(10,12)])

    def test_completed_journeys_stay_separate_when_rules_change(self):
        # Two journeys closed by the former 120 s rule: same boot, ignition never off.
        a=self.service.analytics;self.observations([30]*3+[0]*155+[30]*3);self.ignition(set())
        c=self.storage.connection
        first=c.execute("INSERT INTO physical_trips(device_id,state,capture_status,created_at_ms) VALUES('drive-test','COMPLETED','partial',1)").lastrowid
        second=c.execute("INSERT INTO physical_trips(device_id,state,capture_status,created_at_ms) VALUES('drive-test','PARTIAL','partial',2)").lastrowid
        for trip,start,end in ((first,0,123),(second,158,160)):
            c.execute("INSERT INTO physical_trip_segments(trip_id,device_id,boot_id,start_us,end_us,origin) VALUES(?,'drive-test','18446744073709551615',?,?,'automatic')",
                (trip,str(start*1000000),str(end*1000000)))
        c.commit()
        for _ in range(2):
            a.sessionize('drive-test');self.assertEqual(self.segments(),[(0,123),(158,160)])
        self.assertEqual(c.execute('SELECT COUNT(*) FROM physical_trips').fetchone()[0],2)

    def test_background_fuel_boundary_rescore(self):
        self.observations();a=self.service.analytics;a.sessionize('drive-test');trip=a.trips('drive-test')[0]
        a.add_fuel('drive-test',trip['id'],{'distance_km':18.9,'consumption_l100km':6,'covers_capture':False})
        self.assertTrue(a.run_next());result=a.result('drive-test',trip['id'])
        self.assertIsNone(result['fuel']['fuel_l']);self.assertEqual(result['fuel']['references'][0]['provenance'],'externally_reported')
        a.correct('drive-test',trip['id'],{'segments':[{'boot_id':str(2**64-1),'start_us':'0','end_us':'19000000'}]})
        self.assertTrue(a.result('drive-test',trip['id'])['stale']);a.run_next()
        self.assertFalse(a.result('drive-test',trip['id'])['stale'])

    def test_real_telemetry_backfill_and_regression(self):
        from test_backend_mqtt import raw_v3_payload
        for name in ('telemetry_v3_golden.hex','telemetry_v4_golden.hex'):
            self.service.ingest_hex((ROOT/'test/data'/name).read_bytes())
        self.service.ingest_hex(raw_v3_payload())
        for d in self.storage.list_devices():
            self.service.analytics.backfill(d['device_id'])
            self.service.analytics.sessionize(d['device_id'])
        self.assertEqual(self.storage.connection.execute('SELECT COUNT(*) FROM messages').fetchone()[0],2)
        self.assertEqual(self.storage.connection.execute('SELECT COUNT(*) FROM driving_trip_observations').fetchone()[0],2)

    def test_manual_merge_preserves_identity_and_blocks_float_boundaries(self):
        self.observations([30]*5,boot='1');self.observations([30]*5,boot='2')
        a=self.service.analytics;a.sessionize('drive-test');trips=a.trips('drive-test')
        target,source=trips[0]['id'],trips[1]['id']
        with self.assertRaises(ValueError):a.correct('drive-test',target,{'segments':[{'boot_id':'2','start_us':0.5,'end_us':'100'}]})
        a.merge('drive-test',target,source)
        self.assertEqual(len(a.trips('drive-test')),1)
        self.assertEqual(len(a.trips('drive-test')[0]['segments']),2)
        a.sessionize('drive-test');self.assertEqual(len(a.trips('drive-test')),1)
        self.assertEqual(self.storage.connection.execute('SELECT COUNT(*) FROM physical_trips').fetchone()[0],2)

    def test_sequence_uint64_gaps_split_heal_and_conflicting_new_identity(self):
        self.send(batch(batch_sequence=2**64-1));self.send(batch(1,batch_sequence=2**64-4))
        self.assertEqual(self.service.driving.health('drive-test')['sequence_gaps'][0]['from'],str(2**64-3))
        self.send(batch(2,batch_sequence=2**64-2))
        gap=self.service.driving.health('drive-test')['sequence_gaps'][0]
        self.assertEqual(gap['from'],str(2**64-3));self.assertEqual(gap['to'],str(2**64-3))
        b=batch(3,batch_sequence=2**64-1)
        self.assertEqual(self.send(b)['status'],'conflict')
        self.assertEqual(len(self.service.driving.list('drive-test')),1)

    def test_score_configuration_is_immutable_per_version(self):
        from backend.driving.driving_service import DrivingAnalyticsService
        from dataclasses import asdict
        config=asdict(self.service.analytics.engine.config);config['coefficients']['braking']=.5
        with self.assertRaisesRegex(ValueError,'new model version'):
            DrivingAnalyticsService(self.storage,self.service.driving,config)
        config['version']='test-new-version'
        DrivingAnalyticsService(self.storage,self.service.driving,config)
        self.assertEqual(self.storage.connection.execute('SELECT COUNT(*) FROM driving_models').fetchone()[0],2)

    def test_actual_mqtt_worker_binary_burst_backpressure_and_logging(self):
        from backend.ingest.mqtt import MqttSubscriber
        from backend.core.config import MqttConfiguration
        from test_backend_mqtt import FakeClient
        logs=[]
        sub=MqttSubscriber(MqttConfiguration('example',1883,'wavecar/v1/devices/+/telemetry','drive-test'),
            self.adapter,lambda _:FakeClient(),queue_size=2,log_sink=logs.append)
        sub.start(network=False)
        try:
            with self.storage._lock:
                for p in PACKETS[:20]:
                    sub._on_message(None,None,type('Message',(),{'topic':TOPIC,'payload':p})())
            sub._queue.join();sub._logs.join()
            self.assertGreater(sub.dropped_full,0)
            self.assertGreater(sub.accepted,0);self.assertEqual(sub.storage_errors,0);self.assertEqual(sub.log_errors,0)
            self.assertTrue(any('seq=' in line for line in logs))
        finally:self.assertTrue(sub.stop())

    def test_migration_preserves_old_tables_and_backup(self):
        self.storage.close()
        with closing(sqlite3.connect(self.path)) as c:
            tables=[r[0] for r in c.execute("SELECT name FROM sqlite_master WHERE type='table' AND (name LIKE 'driving_%' OR name LIKE 'physical_%')")]
            for t in tables:c.execute('DROP TABLE '+t)
            c.execute('PRAGMA user_version=5')
            c.execute('CREATE TABLE preserved (v BLOB)');c.execute("INSERT INTO preserved VALUES(X'0001ff')")
            c.commit()
        self.storage=TelemetryStorage(self.path);self.service=IngestionService(self.storage)
        self.assertTrue(self.storage.migration_backup_path.exists())
        self.assertEqual(self.storage.connection.execute('SELECT v FROM preserved').fetchone()[0],b'\0\1\xff')
        self.assertEqual(self.storage.connection.execute('PRAGMA user_version').fetchone()[0],STORAGE_SCHEMA_VERSION)


class ModelTests(unittest.TestCase):
    def events(self):
        s=TelemetryStorage(':memory:');v=IngestionService(s)
        for raw in PACKETS:v.driving.ingest(raw)
        events=v.driving.list('drive-test');s.close();return events

    def test_normalization(self):
        events=self.events();credited=normalized_events(events)
        self.assertEqual(len(credited),20) # 3 overlapping moderate/elevated duplicates removed.
        p=copy.deepcopy(events[0]);p['id']=100;p['identity']['event_id']='100';p['event']['type']=13
        p['event']['component_ids']=[events[0]['identity']['event_id']]
        self.assertNotIn(events[0]['id'],[p['id'] for p in normalized_events([events[0],p])])

    def test_formula_missing_data_and_no_weight_redistribution(self):
        events=self.events();engine=DriveScoreEngine()
        result=engine.calculate([events[-1]],1,{1},75)
        self.assertAlmostEqual(result['components']['smoothness']['score'],100*math.exp(-.08*9))
        self.assertEqual(result['available_weight'],.3);self.assertIsNone(result['overall'])
        self.assertIsNone(result['components']['energy_efficiency']['score'])
        self.assertEqual(engine.calculate([],1,set(range(1,24)),100)['status'],'unscorable')
        self.assertEqual(engine.calculate(events,0,set(range(1,24)),100)['status'],'unscorable')

    def test_fuel_provenance_and_partial_exclusion(self):
        model=FuelEnergyService()
        refs=[{'consumption_l100km':6,'covers_capture':True}]*3
        result=model.calculate(18.9,refs)
        self.assertAlmostEqual(result['fuel_l'],1.134);self.assertFalse(result['validated'])
        self.assertIsNone(model.calculate(18.9,[{'consumption_l100km':6.2,'covers_capture':False}]*5)['fuel_l'])

    def test_route_interior_direction_and_missing_gnss(self):
        points=[[9+i*.001,45+(i%7)*.0001,str(i*1000000)] for i in range(30)]
        self.assertTrue(route_similarity(points,points)['similar'])
        self.assertFalse(route_similarity(points,points[::-1])['similar'])
        other=[[9+i*.001,45.1,str(i*1000000)] for i in range(30)];other[0]=points[0];other[-1]=points[-1]
        self.assertFalse(route_similarity(points,other)['similar'])
        self.assertFalse(route_similarity([],[])['similar'])

    def test_recommendations_require_observed_repetition(self):
        events=self.events();p=copy.deepcopy(events[-1]);p['id']=100;p['event']['start_us']='9000000';p['event']['end_us']='9200000';p['identity']['event_id']='100'
        m,_=metrics([events[-1],p],1,1,{1})
        result={'metrics':m,'events':[events[-1],p],'trip_id':1,'score':{'version':'v1'}}
        r=insights(result,[]);self.assertEqual(len(r['recommendations']),1)
        self.assertEqual(r['recommendations'][0]['supporting_observations']['count'],2)
        self.assertIsNone(r['validated_predictive_accuracy'])


class ApiTests(unittest.TestCase):
    def setUp(self):
        self.storage=TelemetryStorage(':memory:');self.service=IngestionService(self.storage)
        base=make_handler(self.service, require_login=False)
        class Handler(base):
            def log_message(self,*args): pass
        self.server=ThreadingHTTPServer(('127.0.0.1',0),Handler)
        self.thread=threading.Thread(target=self.server.serve_forever);self.thread.start()
        self.url=f'http://127.0.0.1:{self.server.server_port}'

    def tearDown(self):
        self.server.shutdown();self.server.server_close();self.thread.join()
        self.service.analytics.close();self.storage.close()

    def get(self,path):
        with urlopen(self.url+path) as r:return r.status,json.load(r)

    def test_binary_database_api_chain_and_pagination(self):
        for p in PACKETS[:3]:
            with urlopen(Request(self.url+'/ingest/driving',data=p,method='POST')) as r:
                self.assertEqual(r.status,202)
        status,items=self.get('/driving/devices/drive-test/events?limit=1')
        event=items['items'][0];self.assertEqual(event['identity']['boot_id'],str(2**64-1))
        self.assertNotIn('packets',event)
        _,detail=self.get(f"/driving/devices/drive-test/events/{event['id']}/raw?limit=1")
        self.assertEqual(bytes.fromhex(detail['packets'][0]['raw_hex']),PACKETS[0])
        self.assertEqual(self.get('/driving/capabilities')[1]['schema_version'],1)
        self.assertEqual(self.get('/driving/devices/other/events')[1]['items'],[])
        for path in ('events?limit=0','events?type=99','events?severity=5','events?offset=-1'):
            with self.assertRaises(HTTPError) as cm:self.get('/driving/devices/drive-test/'+path)
            self.assertEqual(cm.exception.code,400)
        self.assertEqual(self.get('/driving/devices/drive-test/trips/1/analytics')[0],202)

    def test_v2_http_snapshot_changes_partial_and_stable_tile(self):
        self.service.driving.ingest(PACKETS[1],received_at_ms=1000)
        _,snapshot=self.get('/driving/devices/drive-test/feed?limit=1')
        item=snapshot['items'][0];self.assertIsNone(item['event'])
        self.service.driving.ingest(PACKETS[3],received_at_ms=2000)
        self.service.driving.ingest(PACKETS[0],received_at_ms=3000)
        _,changed=self.get('/driving/devices/drive-test/changes?after='+str(snapshot['watermark']))
        updated=next(x['item'] for x in changed['items'] if x['id']==item['id'])
        self.assertEqual(updated['tile_id'],item['tile_id']);self.assertEqual(updated['first_received_at_ms'],1000)
        self.assertEqual(updated['metric']['unit'],'m/s²');self.assertFalse(updated['quality']['scoring_eligible'])
        _,page=self.get('/driving/devices/drive-test/feed?limit=1')
        self.assertNotEqual(page['items'][0]['id'],item['id'])
        self.assertIsNotNone(page['next_cursor'])


if __name__=='__main__': unittest.main()
