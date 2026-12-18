"""v4 ingest/API/storage checks, entirely on temporary SQLite databases."""
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
import json
from pathlib import Path
import tempfile
import sqlite3
import threading
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from backend.web.api import ThreadingHTTPServer, make_handler
from backend.ingest.decoder import decode_hex_envelope
from backend.core.errors import IngestionError
from backend.generated import mobile_network_pb2 as mobile, telemetry_pb2 as pb
from backend.ingest.mqtt_adapter import MqttIngestionAdapter
from backend.ingest.mqtt import MqttSubscriber
from backend.core.config import MqttConfiguration
from backend.ingest.service import IngestionService
from backend.core.storage import TelemetryStorage, STORAGE_SCHEMA_VERSION
from tools.generate_unified_golden import build_envelope
from tools.generate_golden_payload import build_envelope as legacy
from tools.generate_mobile_network_golden import cases
from test_backend_mqtt import FakeClient, Message


class MobileBackendTest(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.path = Path(self.temporary.name) / 'backend.sqlite3'
        self.storage = TelemetryStorage(self.path)
        self.service = IngestionService(self.storage)

    def tearDown(self):
        self.storage.close()
        self.temporary.cleanup()

    def publish(self, e, stamp=1000):
        return self.service.ingest_hex(e.SerializeToString().hex(), received_at_ms=stamp)

    def detail(self, e):
        return self.storage.get_trip_message(e.device_id, str(e.boot_id), 0, e.sequence_number)

    def snapshot(self):
        return {table: [tuple(row) for row in self.storage.connection.execute(f'SELECT * FROM {table}')]
                for table in ('messages', 'devices', 'measurements', 'dbc_samples',
                              'trip_stats', 'trip_number_counters')}

    def test_same_publish_contains_can_gps_and_network_after_reopen(self):
        e = build_envelope()
        self.assertEqual('accepted', self.publish(e)['status'])
        before = self.snapshot()
        self.storage.rename_trip(e.device_id, str(e.boot_id), 0, 'Originale')
        self.storage.close()
        self.storage = TelemetryStorage(self.path)
        self.assertIsNone(self.storage.migration_backup_path)
        self.assertEqual(before, self.snapshot())
        self.assertEqual(STORAGE_SCHEMA_VERSION, self.storage.connection.execute('PRAGMA user_version').fetchone()[0])
        detail = self.detail(e)
        self.assertTrue(detail['gps']['fix_valid'])
        self.assertEqual(20, len(detail['raw_frames']))
        self.assertTrue(detail['dbc_measurements'])
        self.assertEqual(-73, detail['mobile_network']['power']['rssi_dbm'])
        self.assertEqual('EXACT', detail['mobile_network']['power']['relation'])
        self.assertEqual('4G', detail['mobile_network']['connection']['technology'])
        observation = detail['mobile_network']['power']['observation']
        self.assertEqual(str(e.uptime_ms - 9000), observation['age_ms'])
        self.assertEqual('OK', observation['attempt_status'])
        self.assertEqual(e.SerializeToString(), self.storage.connection.execute(
            'SELECT raw_payload FROM messages').fetchone()[0])
        self.assertEqual('ok', self.storage.connection.execute('PRAGMA integrity_check').fetchone()[0])
        self.assertFalse(self.storage.connection.execute('PRAGMA foreign_key_check').fetchall())

    def test_v3_and_v4_absent_are_distinct_without_inventing_off(self):
        old = legacy()
        self.publish(old)
        self.assertEqual('legacy_absent', self.detail(old)['mobile_network']['absence_reason'])
        e = build_envelope()
        e.sequence_number += 1
        e.ClearField('mobile_network')
        self.publish(e)
        self.assertEqual('not_provided', self.detail(e)['mobile_network']['absence_reason'])
        self.assertEqual(1, len(self.storage.list_sessions(e.device_id)))

    def test_duplicate_and_changed_sequence_identity_never_overwrite(self):
        e = build_envelope()
        self.publish(e)
        before = self.snapshot()
        self.assertEqual('duplicate', self.publish(e)['status'])
        e.mobile_network.power.csq_code = 21
        e.mobile_network.power.rssi_dbm = -71
        self.assertEqual('duplicate', self.publish(e)['status'])
        self.assertEqual(before, self.snapshot())
        self.assertEqual(-73, self.detail(e)['mobile_network']['power']['rssi_dbm'])

    def test_concurrent_duplicates_are_atomic(self):
        payload = build_envelope().SerializeToString().hex()
        with ThreadPoolExecutor(max_workers=8) as pool:
            results = list(pool.map(lambda _: self.service.ingest_hex(payload, 1000), range(16)))
        self.assertEqual(1, sum(r['status'] == 'accepted' for r in results))
        self.assertEqual(15, sum(r['status'] == 'duplicate' for r in results))
        self.assertEqual(1, self.storage.count('messages'))

    def test_transaction_failure_rolls_back_network_can_and_trip(self):
        e = build_envelope()
        self.publish(e)
        before = self.snapshot()
        decoded = self.service.dbc_decoder.decode(e.raw_frames)
        e.sequence_number += 1
        measurements = decoded.measurements + (replace(decoded.measurements[0], unit='new-unit'),)
        with self.assertRaises(sqlite3.IntegrityError):
            self.storage.ingest(e, e.SerializeToString(), 2000,
                semantic_measurements=decoded.semantic_measurements,
                dbc_measurements=measurements, decoder_dbc_sha256=decoded.dbc_sha256)
        self.assertEqual(before, self.snapshot())
        self.assertIsNone(self.detail(e))
        self.assertIsNone(self.storage.connection.execute(
            "SELECT 1 FROM dbc_signal_definitions WHERE unit='new-unit'").fetchone())

    def test_cache_repetition_and_failed_attempt_do_not_renew_observation(self):
        e = build_envelope()
        e.uptime_ms = 10000
        e.mobile_network.power.observation.attempt_uptime_ms = 10000
        e.mobile_network.power.observation.attempt_status = mobile.TIMEOUT
        self.publish(e)
        first = self.detail(e)['mobile_network']
        e.sequence_number += 1
        e.uptime_ms = 24000
        self.publish(e)
        second = self.detail(e)['mobile_network']
        self.assertEqual('TIMEOUT', second['power']['observation']['attempt_status'])
        self.assertEqual('9000', second['power']['observation']['observed_uptime_ms'])
        self.assertEqual('9000', second['connection']['observation']['attempt_uptime_ms'])
        self.assertTrue(first['power']['observation']['fresh'])
        self.assertFalse(second['power']['observation']['fresh'])
        self.assertEqual('15000', second['power']['observation']['age_ms'])

    def test_upper_power_boundary_and_v4_track_are_preserved(self):
        e = build_envelope()
        e.mobile_network.power.csq_code = 31
        e.mobile_network.power.rssi_dbm = -51
        e.mobile_network.power.relation = mobile.AT_LEAST
        self.publish(e)
        power = self.detail(e)['mobile_network']['power']
        self.assertEqual(-51, power['rssi_dbm'])
        self.assertEqual('AT_LEAST', power['relation'])
        track = self.storage.list_trip_track(e.device_id, str(e.boot_id), 0)
        self.assertEqual(1, len(track))
        self.assertTrue(track[0]['fix_valid'])

    def test_invalid_network_is_rejected_before_any_write(self):
        before = self.snapshot()
        for mutate in (
            lambda e: setattr(e.mobile_network.power, 'rssi_dbm', 0),
            lambda e: setattr(e.mobile_network.connection, 'technology', mobile.TWO_G),
            lambda e: setattr(e.mobile_network.power.observation, 'observed_uptime_ms', e.uptime_ms+1),
            lambda e: e.mobile_network.ClearField('connection'),
            lambda e: e.mobile_network.power.ParseFromString(
                e.mobile_network.power.SerializeToString() + b'\x78\x01'),
        ):
            e = build_envelope()
            mutate(e)
            with self.assertRaises(IngestionError) as caught:
                self.publish(e)
            self.assertEqual('invalid_mobile_network', caught.exception.code)
            self.assertEqual(before, self.snapshot())

    def test_v4_retired_unknown_and_disguised_fields_are_rejected(self):
        raw = build_envelope().SerializeToString()
        for extension in (b'\x5a\x00', b'\x7a\x00', b'\x92\x01\x00', b'\x98\x01\x01'):
            with self.assertRaises(IngestionError) as caught:
                self.service.ingest_hex((raw+extension).hex())
            self.assertEqual('invalid_schema_payload', caught.exception.code)
        e = build_envelope()
        e.schema_version = 3
        with self.assertRaises(IngestionError):
            self.publish(e)
        e.schema_version = 6
        with self.assertRaises(IngestionError) as caught:
            self.publish(e)
        self.assertEqual('unsupported_schema', caught.exception.code)

    def test_never_unknown_invalidated_and_stale_are_not_zero(self):
        for sequence, name in enumerate(('absent', 'unverified', 'full')):
            e = build_envelope()
            e.sequence_number = sequence
            e.mobile_network.CopyFrom(cases()[name])
            e.uptime_ms = 24000
            self.publish(e)
            summary = self.detail(e)['mobile_network']
            self.assertFalse(summary['power']['observation']['fresh'])
            if name == 'full':
                self.assertEqual(-73, summary['power']['rssi_dbm'])
                self.assertEqual('15000', summary['power']['observation']['age_ms'])
            else:
                self.assertIsNone(summary['power']['rssi_dbm'])
                self.assertIsNone(summary['connection']['technology'])
        e = build_envelope()
        e.sequence_number = 10
        for field in (e.mobile_network.power, e.mobile_network.connection):
            field.observation.invalidated = True
            field.observation.absence_reason = mobile.NO_SERVICE
            field.observation.attempt_status = mobile.LINK_LOST
        self.publish(e)
        self.assertIsNone(self.detail(e)['mobile_network']['power']['rssi_dbm'])
        self.assertEqual(20, self.detail(e)['mobile_network']['power']['csq_code'])

    def test_csq_zero_and_uint64_boot_remain_lossless(self):
        e = build_envelope()
        e.boot_id = 2**64-1
        e.uptime_ms = 2**63-1
        for field in (e.mobile_network.power, e.mobile_network.connection):
            field.observation.observed_uptime_ms = field.observation.attempt_uptime_ms = e.uptime_ms
        e.mobile_network.power.csq_code = 0
        e.mobile_network.power.rssi_dbm = -113
        e.mobile_network.power.relation = mobile.AT_MOST
        self.publish(e)
        detail = self.detail(e)
        self.assertEqual(str(2**64-1), detail['boot_id'])
        self.assertEqual(0, detail['mobile_network']['power']['csq_code'])
        self.assertEqual(str(2**63-1), detail['mobile_network']['power']['observation']['observed_uptime_ms'])
        e.uptime_ms = 2**63
        with self.assertRaises(IngestionError) as caught:
            self.publish(e)
        self.assertEqual('invalid_timestamp', caught.exception.code)

    def test_mqtt_adapter_uses_base_topic_and_normal_envelope(self):
        adapter = MqttIngestionAdapter(self.service, 'test/telemetry')
        e = build_envelope()
        outcome = adapter.on_message_details('test/telemetry', e.SerializeToString().hex().encode(), 1000)
        self.assertIsInstance(outcome.envelope, pb.TelemetryEnvelopeV4)
        self.assertEqual('accepted', outcome.result['status'])
        self.assertNotIn('stream', outcome.result)
        self.assertEqual(-73, self.detail(e)['mobile_network']['power']['rssi_dbm'])

    def test_subscriber_worker_accepts_v4_and_reports_it_without_new_topic(self):
        topic = 'test/telemetry'
        logs = []
        subscriber = MqttSubscriber(
            MqttConfiguration('example', 1883, topic, 'test-v4'),
            MqttIngestionAdapter(self.service, topic), lambda _: FakeClient(),
            log_mode='full', log_sink=logs.append)
        subscriber.start(network=False)
        try:
            e = build_envelope()
            message = Message()
            message.topic = topic
            message.payload = e.SerializeToString().hex().encode()
            subscriber._on_message(None, None, message)
            subscriber._queue.join()
            subscriber._logs.join()
            self.assertEqual(1, subscriber.accepted)
            self.assertEqual(0, subscriber.storage_errors)
            self.assertEqual(0, subscriber.log_errors)
            self.assertIn('RSSI=-73', '\n'.join(logs))
            self.assertIn('tecnologia=4G', '\n'.join(logs))
        finally:
            self.assertTrue(subscriber.stop())

    def test_http_ingest_replay_live_and_invalid_response(self):
        server = ThreadingHTTPServer(('127.0.0.1', 0), make_handler(self.service, require_login=False))
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        base = f'http://127.0.0.1:{server.server_port}'
        try:
            e = build_envelope()
            request = Request(base+'/ingest', data=e.SerializeToString().hex().encode(), method='POST')
            with urlopen(request) as response:
                self.assertEqual(202, response.status)
                self.assertEqual('accepted', json.load(response)['status'])
            query = f'?boot_id={e.boot_id}&trip_number=0'
            with urlopen(base+f'/devices/{e.device_id}/messages'+query+f'&sequence_number={e.sequence_number}') as response:
                self.assertEqual('4G', json.load(response)['item']['mobile_network']['connection']['technology'])
            with urlopen(base+f'/devices/{e.device_id}/live') as response:
                self.assertEqual(-73, json.load(response)['publish']['mobile_network']['power']['rssi_dbm'])
            e.mobile_network.power.rssi_dbm = 0
            with self.assertRaises(HTTPError) as caught:
                urlopen(Request(base+'/ingest', data=e.SerializeToString().hex().encode(), method='POST'))
            self.assertEqual(400, caught.exception.code)
            self.assertEqual('invalid_mobile_network', json.load(caught.exception)['error'])
            caught.exception.close()
        finally:
            server.shutdown()
            server.server_close()
            thread.join()


if __name__ == '__main__':
    unittest.main()
