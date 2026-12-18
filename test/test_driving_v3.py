"""Driving v3 (maneuvers): contract, ingest, reassembly, trace decoding, quality, routes.

PACKETS come from the real firmware encoder (wave_test Outbox/codec, nanopb), not from this repo's
Python bindings, so these tests prove wire interoperability.
"""
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
import backend.web.api  # noqa: F401  (import check for the ingest route wiring)
from backend.driving.driving_api import DrivingRoutes
from backend.driving.driving_v3_contract import pb, validate, TRACE_CHANNELS
from backend.driving.driving_v3_storage import ManeuverService
from backend.core.errors import IngestionError
from backend.ingest.mqtt_adapter import MqttIngestionAdapter
from backend.ingest.service import IngestionService
from backend.core.storage import TelemetryStorage, STORAGE_SCHEMA_VERSION

ROOT = Path(__file__).resolve().parents[1]
FIXTURE = json.loads((ROOT / 'test/data/driving_v3_packets.json').read_text())
PACKETS = [bytes.fromhex(h) for h in FIXTURE['packets_hex']]
HEALTH = bytes.fromhex(FIXTURE['health_hex'])
EXPECTED = FIXTURE['expected']
DEVICE = FIXTURE['device_id']
TOPIC = 'wavecar/v1/devices/' + DEVICE + '/driving/maneuvers'


def reencode(raw, change):
    packet = pb.DrivingPacket.FromString(raw)
    change(packet)
    return packet.SerializeToString()


class DrivingV3Tests(unittest.TestCase):
    def setUp(self):
        self.storage = TelemetryStorage(':memory:')
        self.service = ManeuverService(self.storage)

    def tearDown(self):
        self.storage.close()

    def send(self, raw, t=1000, topic=TOPIC):
        return self.service.ingest(raw, topic, t)[0]

    # ---- contract against real firmware bytes ------------------------------------------------

    def test_firmware_packets_validate(self):
        summary = validate(PACKETS[0], TOPIC)
        m = summary.maneuver
        self.assertEqual((summary.schema_version, summary.detector_version, summary.device_id),
                         (3, 3, DEVICE))
        self.assertEqual(str(summary.boot_id), FIXTURE['boot_id'])
        self.assertEqual(str(m.maneuver_id), EXPECTED['maneuver_id'])
        self.assertEqual((m.primary_type, m.severity, len(m.components)),
                         (EXPECTED['primary_type'], EXPECTED['severity'], EXPECTED['components']))
        self.assertEqual(m.duration_ms, EXPECTED['duration_ms'])
        self.assertEqual((m.trace_chunk_count, m.trace_sample_count, m.trace_period_ms),
                         (EXPECTED['trace_chunks'], EXPECTED['trace_samples'], 50))
        self.assertAlmostEqual(m.peaks.max_decel, EXPECTED['max_decel'], places=3)
        self.assertEqual(m.missed_samples, EXPECTED['missed_samples'])
        self.assertEqual((m.start_position.lat_e7, m.start_position.lon_e7), (EXPECTED['lat_e7'], EXPECTED['lon_e7']))
        self.assertTrue(m.HasField('start_utc_ms'))
        for raw in PACKETS[1:]:
            self.assertEqual(validate(raw, TOPIC).WhichOneof('body'), 'trace')
        self.assertEqual(validate(HEALTH, TOPIC).WhichOneof('body'), 'health')
        self.assertTrue(all(len(raw) <= 1100 for raw in PACKETS + [HEALTH]))

    def test_rejections_are_diagnosed_and_not_stored(self):
        cases = {
            'payload_too_large': b'',
            'invalid_protobuf': b'\xff\xff\xff',
            'unsupported_schema': reencode(PACKETS[0], lambda p: setattr(p, 'schema_version', 2)),
            'unsupported_detector': reencode(PACKETS[0], lambda p: setattr(p, 'detector_version', 2)),
            'invalid_identity': reencode(PACKETS[0], lambda p: setattr(p, 'packet_sequence', 0)),
            'invalid_device_id': reencode(PACKETS[0], lambda p: setattr(p, 'device_id', 'A_B')),
            'invalid_body': reencode(PACKETS[0], lambda p: p.ClearField('maneuver')),
            'invalid_enum': reencode(PACKETS[0], lambda p: setattr(p.maneuver, 'primary_type', 9)),
            'invalid_flags': reencode(PACKETS[0], lambda p: setattr(p.maneuver, 'quality_flags', p.maneuver.quality_flags | 256)),
            'invalid_position': reencode(PACKETS[0], lambda p: setattr(p.maneuver.start_position, 'lat_e7', 900000001)),
            'invalid_trace': reencode(PACKETS[0], lambda p: setattr(p.maneuver, 'trace_chunk_count', 17)),
            'invalid_components': reencode(PACKETS[0], lambda p: p.maneuver.ClearField('components')),
            'invalid_timestamp': reencode(PACKETS[0], lambda p: setattr(p.maneuver.components[0], 'start_offset_ms', 10 ** 6)),
            'invalid_chunk': reencode(PACKETS[2], lambda p: setattr(p.trace, 'chunk_index', 99)),
        }
        for code, raw in cases.items():
            with self.assertRaises(IngestionError, msg=code) as caught:
                self.service.ingest(raw, TOPIC, 1000)
            self.assertEqual(caught.exception.code, code)
        with self.assertRaises(IngestionError) as caught:
            self.service.ingest(PACKETS[0], 'wavecar/v1/devices/other/driving/maneuvers', 1000)
        self.assertEqual(caught.exception.code, 'device_topic_mismatch')
        with self.assertRaises(IngestionError):  # trace channel shorter than sample_count
            self.service.ingest(reencode(PACKETS[1], lambda p: p.trace.speed.pop()), TOPIC, 1000)
        self.assertEqual(self.storage.connection.execute('SELECT COUNT(*) FROM maneuver_packets').fetchone()[0], 0)
        self.assertEqual(self.storage.connection.execute('SELECT COUNT(*) FROM maneuvers').fetchone()[0], 0)
        self.assertGreaterEqual(self.storage.connection.execute('SELECT COUNT(*) FROM maneuver_diagnostics').fetchone()[0], len(cases))

    # ---- ingest, reassembly, trace ------------------------------------------------------------

    def ingest_all(self):
        for index, raw in enumerate(PACKETS):
            self.assertEqual(self.send(raw, 1000 + index)['status'], 'accepted')

    def test_complete_maneuver_and_trace_match_the_firmware_history(self):
        self.ingest_all()
        items = self.service.list(DEVICE)
        self.assertEqual(len(items), 1)
        item = items[0]
        self.assertEqual((item['type'], item['type_name'], item['severity']), (EXPECTED['primary_type'], 'STEERING', EXPECTED['severity']))
        self.assertEqual(item['severity_name'], 'HIGH')
        self.assertEqual(item['trace']['status'], 'complete')
        self.assertEqual((item['trace']['received_chunks'], item['trace']['missing_chunks']), (EXPECTED['trace_chunks'], []))
        self.assertEqual(item['start_us'], EXPECTED['start_us'])
        self.assertEqual(item['identity'], {'device_id': DEVICE, 'boot_id': FIXTURE['boot_id'], 'maneuver_id': EXPECTED['maneuver_id']})
        self.assertIsNotNone(item['utc_start_ms'])
        self.assertEqual(item['start_position']['lat_e7'], EXPECTED['lat_e7'])
        # Braking with an evasive steering: one maneuver, several merged components.
        self.assertIn('BRAKING', {c['type_name'] for c in item['components']})
        self.assertIn('STEERING', {c['type_name'] for c in item['components']})
        # The pedal frames were lost mid-maneuver but no component of this maneuver uses the pedal:
        # the trace shows the gap, the maneuver quality does not (v2 marked every event with Gap).
        self.assertFalse(item['quality']['data_incomplete'])
        self.assertEqual((item['quality']['missed_samples'], item['quality']['flag_names']), (0, []))
        trace = self.service.trace(DEVICE, item['id'])
        self.assertEqual(trace['samples'], EXPECTED['trace_samples'])
        self.assertEqual(len(trace['t_ms']), EXPECTED['trace_samples'])
        self.assertEqual(trace['t_ms'][1] - trace['t_ms'][0], 50)
        self.assertLess(trace['t_ms'][0], 0)  # pre-roll before the maneuver start
        speed = trace['channels']['speed']['values']
        pedal = trace['channels']['pedal']['values']
        for k, (want_speed, want_pedal, invalid) in enumerate(zip(EXPECTED['speed_x10'], EXPECTED['pedal_x2'], EXPECTED['pedal_invalid'])):
            if invalid:
                self.assertIsNone(pedal[k], k)
            else:
                self.assertAlmostEqual(pedal[k], want_pedal * 0.5, places=3)
            self.assertAlmostEqual(speed[k], want_speed * 0.1, places=3)
        self.assertTrue(any(EXPECTED['pedal_invalid']))  # the scenario really exercises invalid_mask
        self.assertEqual(set(trace['channels']), {name for name, _u, _s in TRACE_CHANNELS})

    def test_chunks_before_summary_wait_for_it(self):
        self.send(PACKETS[1], 1000)
        self.send(PACKETS[2], 1001)
        self.assertEqual(self.service.list(DEVICE), [])
        self.send(PACKETS[0], 1002)
        self.assertEqual(self.service.list(DEVICE)[0]['trace']['status'], 'complete')

    def test_missing_chunk_is_pending_then_incomplete_with_visible_gaps(self):
        self.send(PACKETS[0], 1000)
        self.send(PACKETS[1], 1001)
        item = self.service.list(DEVICE)[0]
        self.assertEqual((item['trace']['status'], item['trace']['missing_chunks']), ('pending', [1]))
        self.service.cleanup(10 ** 15)
        item = self.service.list(DEVICE)[0]
        self.assertEqual(item['trace']['status'], 'incomplete')
        trace = self.service.trace(DEVICE, item['id'])
        self.assertEqual(trace['missing_chunks'], [1])
        self.assertIn(None, trace['channels']['speed']['values'])
        self.assertFalse(all(trace['present']))
        self.send(PACKETS[2], 2000)  # late chunk repairs the projection
        self.assertEqual(self.service.list(DEVICE)[0]['trace']['status'], 'complete')

    def test_summary_without_trace_is_kept_as_absent(self):
        def drop(p):
            p.maneuver.trace_chunk_count = 0
            p.maneuver.trace_sample_count = 0
            p.maneuver.quality_flags |= 16
        self.send(reencode(PACKETS[0], drop))
        item = self.service.list(DEVICE)[0]
        self.assertEqual(item['trace']['status'], 'absent')
        self.assertIn('TRACE_DROPPED', item['quality']['flag_names'])
        self.assertEqual(self.service.trace(DEVICE, item['id'])['samples'], 0)

    def test_duplicate_conflict_and_sequence_gaps(self):
        self.send(PACKETS[0])
        self.assertEqual(self.send(PACKETS[0])['status'], 'duplicate')
        other = reencode(PACKETS[0], lambda p: setattr(p.maneuver, 'missed_samples', 99))
        self.assertEqual(self.send(other)['status'], 'conflict')
        self.assertEqual(self.service.list(DEVICE)[0]['quality']['missed_samples'], EXPECTED['missed_samples'])  # first wins
        self.send(HEALTH)
        health = self.service.health(DEVICE)
        gaps = [(g['from'], g['to']) for g in health['sequence_gaps']]
        self.assertEqual(len(gaps), 1)  # chunks 42..43 never seen between summary 41 and health 44
        self.assertEqual(health['diagnostics'].get('duplicate'), 1)
        self.assertEqual(health['diagnostics'].get('conflict'), 1)
        self.send(PACKETS[1])
        self.send(PACKETS[2])
        self.assertEqual(self.service.health(DEVICE)['sequence_gaps'], [])

    def test_health_stores_configuration_by_hash(self):
        self.send(HEALTH)
        health = self.service.health(DEVICE)
        self.assertEqual(health['configs'][0]['config_hash'], FIXTURE['config_hash'])
        config = health['configs'][0]['config']
        self.assertEqual((config['tick_ms'], len(config['families'])), (10, 4))
        latest = health['latest_health']
        self.assertEqual(latest['config_hash'], FIXTURE['config_hash'])
        self.assertEqual(latest['health']['controller_overflows'], '755')
        self.assertEqual([s['channel_name'] for s in latest['health']['signals']][:2], ['speed', 'long_accel'])
        self.assertEqual(self.service.health(DEVICE, boot='1')['latest_health'], None)

    def test_list_filters_and_bounds(self):
        self.ingest_all()
        self.assertEqual(len(self.service.list(DEVICE, maneuver_type=3)), 1)
        self.assertEqual(self.service.list(DEVICE, maneuver_type=1), [])
        self.assertEqual(self.service.list(DEVICE, boot='1'), [])
        self.assertEqual(self.service.list('other'), [])
        for bad in (0, 501):
            with self.assertRaises(ValueError):
                self.service.list(DEVICE, limit=bad)
        self.assertIsNone(self.service.detail('other', self.service.list(DEVICE)[0]['id']))
        self.assertIsNone(self.service.trace(DEVICE, 999))

    def test_trip_summary_uses_segment_interval_and_never_scores(self):
        self.ingest_all()
        c = self.storage.connection
        start = int(EXPECTED['start_us'])
        with self.storage._lock, c:
            c.execute("INSERT INTO physical_trips(id,device_id,state,capture_status,created_at_ms) VALUES(1,?,?,?,0)",
                      (DEVICE, 'closed', 'complete'))
            c.execute("INSERT INTO physical_trip_segments(trip_id,device_id,boot_id,start_us,end_us,origin) VALUES(1,?,?,?,?,?)",
                      (DEVICE, FIXTURE['boot_id'], str(start - 10 ** 7), str(start + 10 ** 7), 'test'))
            c.execute("INSERT INTO physical_trips(id,device_id,state,capture_status,created_at_ms) VALUES(2,?,?,?,0)",
                      (DEVICE, 'closed', 'complete'))
            c.execute("INSERT INTO physical_trip_segments(trip_id,device_id,boot_id,start_us,end_us,origin) VALUES(2,?,?,?,?,?)",
                      (DEVICE, FIXTURE['boot_id'], str(start + 10 ** 8), str(start + 2 * 10 ** 8), 'test'))
        inside = self.service.for_trip(DEVICE, 1)
        self.assertEqual(inside['summary']['total'], 1)
        self.assertEqual(inside['summary']['by_type']['STEERING']['HIGH'], 1)
        self.assertEqual((inside['summary']['trace_complete'], inside['summary']['score']), (1, None))
        self.assertEqual(inside['summary']['score_status'], 'not_evaluated')
        self.assertEqual(self.service.for_trip(DEVICE, 2)['summary']['total'], 0)
        self.assertIsNone(self.service.for_trip(DEVICE, 99))
        self.assertIsNone(self.service.for_trip('other', 1))

    # ---- wiring: schema, MQTT adapter, routes -------------------------------------------------

    def test_schema_upgrade_from_version_8_creates_the_tables(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = str(Path(tmp) / 'old.sqlite3')
            TelemetryStorage(path).close()
            raw = sqlite3.connect(path)
            for table in ('maneuver_packets', 'maneuvers', 'maneuver_configs', 'maneuver_health', 'maneuver_diagnostics',
                          'maneuver_streams', 'maneuver_sequence_gaps'):
                raw.execute('DROP TABLE ' + table)
            raw.execute('PRAGMA user_version = 8')
            raw.commit()
            raw.close()
            upgraded = TelemetryStorage(path)
            try:
                self.assertEqual(upgraded.connection.execute('PRAGMA user_version').fetchone()[0], STORAGE_SCHEMA_VERSION)
                self.assertEqual(STORAGE_SCHEMA_VERSION, 9)
                ManeuverService(upgraded).ingest(PACKETS[0], TOPIC, 1)
                self.assertEqual(len(ManeuverService(upgraded).list(DEVICE)), 1)
            finally:
                upgraded.close()

    def test_mqtt_adapter_routes_the_maneuver_topic(self):
        service = IngestionService(self.storage)
        adapter = MqttIngestionAdapter(service, 'wavecar/v1/devices/' + DEVICE + '/telemetry')
        self.assertIn(('wavecar/v1/devices/+/driving/maneuvers', 0), adapter.subscriptions)
        self.assertEqual(adapter.stream(TOPIC), 'maneuvers')
        self.assertEqual(adapter.payload_limit(TOPIC), 1100)
        self.assertEqual(adapter.on_message(TOPIC, PACKETS[0])['status'], 'accepted')
        self.assertEqual(adapter.on_message(TOPIC, PACKETS[0])['status'], 'duplicate')
        with self.assertRaises(IngestionError):
            adapter.on_message(TOPIC, b'x' * 1101)
        self.assertEqual(adapter.stream('wavecar/v1/devices/' + DEVICE + '/driving/events'), 'driving')

    def test_routes(self):
        service = IngestionService(self.storage)
        for index, raw in enumerate(PACKETS):
            service.ingest_maneuver_details(raw, 1000 + index, TOPIC)
        service.ingest_maneuver_details(HEALTH, 2000, TOPIC)
        routes = DrivingRoutes(service)
        base = '/driving/devices/' + DEVICE
        status, body = routes.get(base + '/maneuvers', {})
        self.assertEqual((status, len(body['items'])), (200, 1))
        pk = body['items'][0]['id']
        self.assertEqual(routes.get(base + '/maneuvers', {'type': ['1']})[1]['items'], [])
        with self.assertRaises(ValueError):
            routes.get(base + '/maneuvers', {'type': ['9']})
        with self.assertRaises(ValueError):
            routes.get(base + '/maneuvers', {'severity': ['0']})
        self.assertEqual(routes.get(base + '/maneuvers/%d' % pk, {})[1]['type_name'], 'STEERING')
        self.assertEqual(routes.get(base + '/maneuvers/%d/trace' % pk, {})[1]['samples'], EXPECTED['trace_samples'])
        self.assertEqual(routes.get(base + '/maneuvers/999', {})[0], 404)
        self.assertEqual(routes.get('/driving/devices/other/maneuvers/%d' % pk, {})[0], 404)
        self.assertEqual(routes.get(base + '/maneuvers/health', {})[1]['maneuvers'], 1)
        self.assertEqual(routes.get(base + '/trips/1/maneuvers', {})[0], 404)
        self.assertEqual(routes.get('/driving/capabilities', {})[1]['maneuvers_v3']['schema_version'], 3)
        self.assertIn(DEVICE, routes.get('/driving/devices', {})[1]['items'])

    def test_http_end_to_end_ingest_and_read_back(self):
        """Real HTTP server: POST the firmware's bytes, then read list/detail/trace/health/trip routes back."""
        import threading
        from urllib.error import HTTPError
        from urllib.request import Request, urlopen
        from backend.web.api import ThreadingHTTPServer, make_handler
        service = IngestionService(self.storage)
        server = ThreadingHTTPServer(('127.0.0.1', 0), make_handler(service, require_login=False))
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        base = 'http://127.0.0.1:%d' % server.server_address[1]

        def get(path):
            with urlopen(base + path) as response:
                return json.load(response)

        def post(raw):
            request = Request(base + '/ingest/driving/maneuvers', data=raw, method='POST',
                              headers={'Content-Type': 'application/octet-stream'})
            with urlopen(request) as response:
                return response.status, json.load(response)
        try:
            for raw in PACKETS + [HEALTH]:
                status, body = post(raw)
                self.assertEqual((status, body['status'], body['stream']), (202, 'accepted', 'driving_v3'))
            self.assertEqual(post(PACKETS[0])[1]['status'], 'duplicate')
            with self.assertRaises(HTTPError) as caught:
                post(reencode(PACKETS[0], lambda p: setattr(p, 'schema_version', 2)))
            self.assertEqual(caught.exception.code, 400)
            caught.exception.close()
            base_path = '/driving/devices/' + DEVICE
            listing = get(base_path + '/maneuvers')
            self.assertEqual(len(listing['items']), 1)
            pk = listing['items'][0]['id']
            self.assertEqual(get(base_path + '/maneuvers/%d' % pk)['trace']['status'], 'complete')
            self.assertEqual(get(base_path + '/maneuvers/%d/trace' % pk)['samples'], EXPECTED['trace_samples'])
            self.assertEqual(get(base_path + '/maneuvers/health')['latest_health']['config_hash'], FIXTURE['config_hash'])
            capabilities = get('/driving/capabilities')
            self.assertEqual(capabilities['maneuvers_v3']['schema_version'], 3)
            self.assertEqual(capabilities['deprecated']['status'], 'deprecated')
            with self.assertRaises(HTTPError) as missing:
                get(base_path + '/trips/99/maneuvers')
            self.assertEqual(missing.exception.code, 404)
            missing.exception.close()
        finally:
            server.shutdown()
            server.server_close()
            thread.join(5)

    def test_v2_features_are_flagged_deprecated_and_log_once(self):
        import logging
        from backend.core import deprecation
        deprecation.reset_for_tests()
        service = IngestionService(self.storage)
        routes = DrivingRoutes(service)
        with self.assertLogs('wavecar.deprecation', level=logging.WARNING) as logs:
            routes.get('/driving/devices/' + DEVICE + '/events', {})
            routes.get('/driving/devices/' + DEVICE + '/events', {})  # second call must not log again
            routes.get('/driving/devices/' + DEVICE + '/maneuvers', {})  # v3 never logs
        self.assertEqual(len(logs.records), 1)
        self.assertIn('driving_v2_route', logs.output[0])
        self.assertIn('0090', logs.output[0])
        with self.assertLogs('wavecar.deprecation', level=logging.WARNING) as ingest_logs:
            with self.assertRaises(IngestionError):
                service.driving.ingest(bytes([255]), None, 1)  # even a rejected v1 packet marks the path as used
        self.assertIn('driving_v1_ingest', ingest_logs.output[0])
        self.assertEqual(deprecation.warn_once('driving_v1_ingest'), False)

    def test_trip_replay_places_maneuvers_on_the_replay_clock(self):
        from backend.trips.trip_replay import TripReplayService
        self.ingest_all()
        start = int(EXPECTED['start_us'])
        storage = self.storage

        class StubHistory:  # only the three calls the replay service makes
            def __init__(self):
                self.storage = storage

            def snapshots(self, c, device):
                if device != DEVICE:
                    return {}
                return {'1': {'segments': [{'boot_id': FIXTURE['boot_id'], 'start_us': str(start - 10 ** 7), 'end_us': str(start + 10 ** 7)}]}}

            def clock(self, c, device, segments):
                return {'offsets_us': {FIXTURE['boot_id']: '500000'}, 'origin_us': str(start - 10 ** 6), 'duration_ms': 20000}

            def etag(self, p):
                return '1:1'
        replay = TripReplayService(StubHistory(), None)
        page = replay.maneuvers(DEVICE, 1)
        self.assertEqual(len(page['items']), 1)
        timeline = page['items'][0]['timeline']
        # (start_us + offset - origin) / 1000: 1 s of pre-trip + the 0.5 s boot offset
        self.assertEqual(timeline['start_ms'], 1500.0)
        self.assertEqual(timeline['end_ms'], 1500.0 + EXPECTED['duration_ms'])
        self.assertEqual(page['summary']['total'], 1)
        self.assertEqual(page['version'], '1:1')
        self.assertIsNone(replay.maneuvers(DEVICE, 99))
        self.assertIsNone(replay.maneuvers('other', 1))
        self.assertEqual(replay.maneuvers(DEVICE, 1, limit=1, offset=1)['items'], [])
        with self.assertRaises(ValueError):
            replay.maneuvers(DEVICE, 1, limit=0)
        # A boot without a clock offset (no observations) is still listed, without a timeline position.
        StubHistory.clock = lambda self, c, d, seg: {'offsets_us': {}, 'origin_us': '0', 'duration_ms': 0}
        self.assertIsNone(replay.maneuvers(DEVICE, 1)['items'][0]['timeline'])

    def test_trace_channel_table_matches_the_schema(self):
        self.assertEqual([c[0] for c in TRACE_CHANNELS],
                         [f.name for f in sorted((f for f in pb.TraceChunk.DESCRIPTOR.fields if 6 <= f.number <= 14),
                                                 key=lambda f: f.number)])

    def test_vendored_schema_and_contract_parity(self):
        import importlib.util
        spec = importlib.util.spec_from_file_location('check_driving_v3_parity', ROOT / 'tools/check_driving_v3_parity.py')
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        self.assertEqual(module.problems(), [])


if __name__ == '__main__':
    unittest.main()
