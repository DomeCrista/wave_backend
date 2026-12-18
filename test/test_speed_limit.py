"""Speed limit read by the front camera (WI-173): decoders on real payloads of the analysis copy (2026-10-30..11-05)."""
import sqlite3
import unittest

from backend.generated import telemetry_pb2 as pb
from backend.live.live_fuel import LiveFuel
from backend.driving.hotspots import build_hotspots, parse_query, speed_points
from backend.trips import signals as trip_signals
from backend.trips.trip_replay import TripReplayService
from backend.trips.signals import speed_limit as acc_module
from backend.trips.speed_limit import current_limit, decode_596, decode_59e, decode_5de, decode_5f2

h = bytes.fromhex


class FrontCameraInfoTests(unittest.TestCase):
    def test_limits_seen_on_the_car(self):
        self.assertEqual(current_limit(h('04005a2000')), 90)    # SS100, robust, sign just passed
        self.assertEqual(current_limit(h('08001e2800')), 30)    # town, robust, flag 0x08
        self.assertEqual(current_limit(h('0400282004')), 40)    # ramp, 80 m after the sign
        self.assertEqual(current_limit(h('04003c0003')), 60)    # not robust: still the shown value
        self.assertEqual(current_limit(h('04000a0006')), 10)

    def test_fields(self):
        f = decode_5f2(h('0800282807'))
        self.assertEqual((f['state'], f['limit_kmh'], f['sign'], f['robust'], f['flag_0x08'], f['distance_m']),
                         ('limit', 40, 'zone', True, True, 140))
        self.assertEqual(decode_5f2(h('040032000b'))['distance_m'], 220)   # frozen counter, still a distance

    def test_end_of_zone(self):
        for hexdata in ('0400fe4025', '0800fe482e', '0800fe6000', '0400fe6837'):
            f = decode_5f2(h(hexdata))
            self.assertEqual((f['state'], f['limit_kmh'], f['sign']), ('end', None, 'end'), hexdata)
        self.assertEqual(decode_5f2(h('0400fe6837'))['distance_m'], 1100)

    def test_nothing_read_yet(self):
        for hexdata in ('0000fec0fe', '0800fec8fe'):
            f = decode_5f2(h(hexdata))
            self.assertEqual((f['state'], f['limit_kmh'], f['sign'], f['distance_m']), ('none', None, 'undefined', None))

    def test_camera_fault(self):
        f = decode_5f2(h('0800ffc5fe'))
        self.assertEqual((f['state'], f['limit_kmh'], f['code'], f['distance_m']), ('fault', None, 5, None))

    def test_bad_payloads(self):
        self.assertIsNone(decode_5f2(None))
        self.assertIsNone(current_limit(h('04005a20')))
        self.assertIsNone(current_limit(h('04005a6000')))      # a number with an end-of-zone type is not a limit
        self.assertIsNone(current_limit(h('0400002000')))


class SignRecognitionTests(unittest.TestCase):
    def test_one_sign(self):
        self.assertEqual(decode_59e(h('15442220000000')),
                         {'signs': [{'id': 21, 'x_m': 34.0, 'y_m': 8.5, 'panel': 'unknown'}]})

    def test_two_signs_and_negative_offset(self):
        signs = decode_59e(h('330d02243350fc'))['signs']
        self.assertEqual([(s['id'], s['x_m'], s['y_m']) for s in signs], [(51, 6.5, 0.5), (51, 40.0, -1.0)])
        self.assertEqual(decode_59e(h('2565b000000000'))['signs'][0]['y_m'], -20.0)

    def test_no_sign(self):
        self.assertEqual(decode_59e(h('00000000000000')), {'signs': []})
        self.assertIsNone(decode_59e(h('1544')))


class ConditionalLimitTests(unittest.TestCase):
    def test_conditional_30(self):
        f = decode_596(h('1eaeef071702bfc0'))
        self.assertEqual((f['conditional_kmh'], f['conditional_context'], f['conditional_robustness_m'], f['conditional_robust']),
                         (30, 'unspecified', 200, False))
        self.assertTrue(decode_596(h('1e1eef870e807fc0'))['conditional_robust'])

    def test_implicit_event_and_nothing(self):
        f = decode_596(h('feef3327107f8060'))
        self.assertEqual((f['conditional_kmh'], f['implicit_event'], f['implicit_robustness_m']), (None, 'town_entry', 60))
        self.assertIsNone(decode_596(h('feefef2703ffbfc0'))['implicit_event'])


class RoadContextTests(unittest.TestCase):
    def test_town_single_carriageway(self):
        self.assertEqual(decode_5de(h('49544104ff8dfe80')),
                         {'country': 'ITA', 'junction_m': 40, 'speed_camera_m': None, 'explicit_limit': True, 'left_hand': False,
                          'road_type': 'single_carriageway', 'built_up': 'inside', 'lanes': None, 'opposite_lanes': None})

    def test_freeway_two_lanes(self):
        f = decode_5de(h('495441ffff845e80'))
        self.assertEqual((f['road_type'], f['built_up'], f['junction_m'], f['lanes']), ('freeway', 'outside', None, 2))

    def test_speed_camera_distance(self):
        self.assertEqual(decode_5de(h('49544104638cfe80'))['speed_camera_m'], 990)   # counts down to 40 m over ~960 m of wheel

    def test_no_map(self):
        f = decode_5de(h('000000ffff02fe80'))
        self.assertEqual((f['country'], f['road_type'], f['built_up']), (None, 'unknown', 'unknown'))


L90, L50, L40 = '04005a2000', '0400322000', '0400282004'
END, FAULT = '0400fe4025', '0800ffc5fe'


def drive(steps, position=(41.1, 12.87), north_mps=None):
    """steps: (payload hex o None, km/h, secondi) — ogni passo dura i suoi secondi, un campione al secondo.
    Con `north_mps` l'auto va verso nord di tanti metri al secondo (posizione che cambia, per la direzione di marcia)."""
    acc, cache, t, k = acc_module.Accumulator(), {}, 0, 0
    for payload, speed, seconds in steps:
        for i in range(seconds):
            if payload is not None and i == 0:
                cache[0x5F2] = (t, bytes.fromhex(payload))
            pos = position if north_mps is None else (position[0] + k * north_mps / 111_195, position[1])
            acc.add(trip_signals.Sample(t, lambda c, n: None, cache, speed, None, None, None, pos, []))
            t += 1_000_000
            k += 1
    return acc.result()


class AccumulatorTests(unittest.TestCase):
    def test_no_camera_frame_no_result(self):
        self.assertIsNone(drive([(None, 50, 30)]))

    def test_within_tolerance_is_not_over(self):
        r = drive([(L50, 54, 60)])
        self.assertEqual((r['over_seconds'], r['doubtful_seconds'], r['known_seconds']), (0, 0, 59.0))
        self.assertEqual(r['by_limit']['50']['seconds'], 59.0)

    def test_confirmed_limit_counts_after_the_grace(self):
        # 50 letto a 55 km/h (confermato subito), poi 70 km/h: eccesso 20 = fascia 10-40, i primi 150 m non contano
        r = drive([(L50, 55, 5), (None, 70, 60)])
        self.assertGreater(r['over_seconds'], 50)
        self.assertLess(r['over_seconds'], 60)
        self.assertEqual(r['bands']['10_40']['seconds'], r['over_seconds'])
        self.assertEqual(r['max_excess_kmh'], 20.0)
        self.assertEqual(r['points'][0]['limit_kmh'], 50)
        self.assertEqual(r['points'][0]['band'], '10_40')

    def test_latched_ramp_limit_is_doubtful(self):
        # 90, poi un 40 di rampa letto mentre si resta a 90: mai rallentato, nessun eccesso, tutto «dubbio»
        r = drive([(L90, 85, 30), (L40, 90, 60)])
        self.assertEqual(r['over_seconds'], 0)
        self.assertGreater(r['doubtful_seconds'], 40)
        self.assertEqual(r['points'], [])

    def test_slowing_down_confirms_the_lower_limit(self):
        r = drive([(L90, 85, 30), (L40, 48, 10), (None, 75, 60)])
        self.assertGreater(r['over_seconds'], 55)
        self.assertEqual(r['bands']['10_40']['seconds'], r['over_seconds'])
        self.assertEqual(r['doubtful_seconds'], 0)

    def test_over_40_band(self):
        r = drive([(L50, 50, 5), (None, 95, 30)])
        self.assertGreater(r['bands']['over_40']['seconds'], 20)

    def test_unknown_time(self):
        r = drive([(L50, 45, 10), (END, 60, 20), (FAULT, 60, 10)])
        self.assertEqual(r['unknown_seconds'], 30.0)
        self.assertEqual(r['known_seconds'], 9.0)          # il nuovo stato vale dall'intervallo che finisce con il campione che lo porta
        self.assertEqual(r['known_share'], .231)

    def test_gap_and_new_scope(self):
        acc, cache = acc_module.Accumulator(), {0x5F2: (0, bytes.fromhex(L50))}
        for t in (0, 1, 2, 10, 11):          # il buco fra 2 e 10 s non si integra
            acc.add(trip_signals.Sample(t * 1_000_000, None, cache, 40, None, None, None, None, []))
        acc.new_scope()
        acc.add(trip_signals.Sample(12_000_000, None, {}, 40, None, None, None, None, []))
        self.assertEqual(acc.result()['known_seconds'], 3.0)

    def test_low_limits_are_never_counted_as_excess(self):
        # 10 km/h reale (zona sud, 6 giorni) letto a passo d'uomo e poi tenuto: tempo noto, eccesso solo «dubbio»
        r = drive([('04000a2000', 8, 10), (None, 45, 60)])
        self.assertEqual(r['over_seconds'], 0)
        self.assertGreaterEqual(r['doubtful_seconds'], 45)        # dopo i 150 m di grazia
        self.assertEqual(r['by_limit']['10']['seconds'], 69.0)
        self.assertEqual(r['points'], [])

    def test_same_payload_object_is_not_decoded_again(self):
        acc, data = acc_module.Accumulator(), bytes.fromhex(L50)
        cache = {0x5F2: (0, data)}
        for t in range(5):
            acc.add(trip_signals.Sample(t * 1_000_000, None, cache, 40, None, None, None, None, []))
        self.assertIs(acc.raw, data)
        self.assertEqual(acc.result()['by_limit']['50']['seconds'], 4.0)

    def test_stopped_is_not_counted(self):
        r = drive([(L50, 0, 30)])
        self.assertEqual((r['known_seconds'], r['unknown_seconds']), (0, 0))

    def test_scan_and_private_points(self):
        public, points = trip_signals.split_private({'speed_limit': drive([(L50, 55, 5), (None, 80, 30)])})
        self.assertNotIn('points', public['speed_limit'])
        self.assertEqual(points['speed_limit'][0]['lat'], 41.1)
        self.assertEqual(acc_module.VERSION, 'speed_limit-1.1.0')
        self.assertIn(0x5F2, trip_signals.CAN_IDS)


    def test_change_points_with_heading(self):
        out = drive([(L90, 80, 10), (L50, 50, 10), (L50, 50, 5), (END, 50, 3), (L40, 40, 5)], north_mps=15)
        changes = [p for p in out['points'] if p.get('kind') == 'change']
        self.assertEqual([(c['limit_kmh'], c['from_kmh']) for c in changes], [(50, 90), (40, None)])
        self.assertTrue(all(c['heading_deg'] in (0, 360) for c in changes))   # verso nord
        self.assertEqual(out['changes'], 2)
        public, points = trip_signals.split_private({'speed_limit': out})
        self.assertNotIn('points', public['speed_limit'])
        self.assertEqual(len([p for p in points['speed_limit'] if p.get('kind') == 'change']), 2)

    def test_no_heading_no_change_point(self):
        out = drive([(L90, 80, 5), (L50, 50, 5)])                       # posizione ferma: direzione ignota
        self.assertEqual(out['changes'], 0)
        self.assertFalse([p for p in out['points'] if p.get('kind') == 'change'])

    def test_change_points_are_bounded(self):
        steps = [(L90 if i % 2 else L50, 60, 2) for i in range(400)]
        out = drive(steps, north_mps=15)
        self.assertEqual(out['changes'], acc_module.MAX_CHANGES)


class HotspotTests(unittest.TestCase):
    def test_change_points_are_not_speeding(self):
        change = {'kind': 'change', 'lat': 41.1, 'lon': 12.87, 'limit_kmh': 50, 'heading_deg': 10, 'from_kmh': 90}
        self.assertEqual(speed_points([{'trip_id': 1, 'start_ms': 0, 'signal_points': {'speed_limit': [change]}}]), [])

    def test_speeding_layer(self):
        day = 86_400_000
        point = {'lat': 41.1, 'lon': 12.87, 'limit_kmh': 50, 'speed_kmh': 75.0, 'seconds': 12.0, 'band': '10_40'}
        digests = [{'trip_id': i, 'start_ms': 1_700_000_000_000 + i * day, 'signal_points': {'speed_limit': [point]}} for i in range(2)]
        points = speed_points(digests)
        self.assertEqual(points[0]['kinds'], {'speeding': 2})
        out = build_hotspots(points, 1_700_000_000_000 + 5 * day, None, ('speeding',), 1)
        self.assertEqual((out['cells'][0]['main'], out['cells'][0]['recurring']), ('speeding', True))
        self.assertEqual(parse_query({'categories': ['speeding']})[1], ('speeding',))
        self.assertNotIn('speeding', parse_query({})[1])   # spento di base


def envelope(t, limit_hex=None):
    e = pb.TelemetryEnvelopeV5(schema_version=5, device_id='limit-test', boot_id=1, sequence_number=t // 1000, uptime_ms=t,
                               snapshot_uptime_ms=t, snapshot_id=t, part_count=1)
    frames = [(0x38d, bytes(8))] + ([(0x5F2, bytes.fromhex(limit_hex))] if limit_hex else [])
    for can_id, data in frames:
        e.raw_frames.add(can_id=can_id, dlc=len(data), data=data, last_seen_uptime_ms=t)
    e.snapshot_frame_count = len(e.raw_frames)
    return e.SerializeToString()


class LiveTests(unittest.TestCase):
    def test_live_holds_the_last_limit(self):
        f = LiveFuel()
        self.assertIsNone(f.speed_limit())
        f.add(envelope(1000, L50), 0)
        f.add(envelope(2000), 1)                  # PARTIAL: frame non reinviato, il limite resta
        self.assertEqual(f.speed_limit(), {'kmh': 50, 'state': 'limit', 'robust': True, 'uptime_ms': '1000'})
        f.add(envelope(3000, END), 2)
        self.assertEqual((f.speed_limit()['kmh'], f.speed_limit()['state']), (None, 'end'))


class ReplayTests(unittest.TestCase):
    def test_limit_held_across_messages_and_pages(self):
        c = sqlite3.connect(':memory:')
        c.row_factory = sqlite3.Row
        c.execute('CREATE TABLE can_snapshot_parts_v5 (device, boot, snapshot, part, digest, message_id)')
        c.execute('CREATE TABLE can_snapshot_frames_v5 (device, boot, snapshot, part, extended, can_id, rtr, dlc, data, last_seen)')
        for mid in range(1, 7):
            c.execute('INSERT INTO can_snapshot_parts_v5 VALUES (?,?,?,?,?,?)', ('d', 'b', str(mid), 0, b'', mid))
        for mid, hexdata in ((1, '0000fec0fe'), (2, L90), (5, L40)):   # PARTIAL: solo quando cambia
            c.execute('INSERT INTO can_snapshot_frames_v5 VALUES (?,?,?,?,?,?,?,?,?,?)', ('d', 'b', str(mid), 0, 0, 0x5F2, 0, 5, bytes.fromhex(hexdata), mid * 1000))
        trip = {'segments': [{'boot_id': 'b', 'start_us': '1500000', 'end_us': '9000000'}]}     # il frame del messaggio 1 è prima del viaggio
        svc = TripReplayService.__new__(TripReplayService)
        out = svc.speed_limits(c, 'd', 'b', [{'message_id': m} for m in (1, 3, 4, 6)], trip)
        self.assertNotIn(1, out)
        self.assertEqual(out[3], {'kmh': 90, 'state': 'limit', 'robust': True})
        self.assertEqual(out[4]['kmh'], 90)
        self.assertEqual(out[6]['kmh'], 40)
        self.assertEqual(svc.speed_limits(c, 'd', 'b', [{'message_id': 4}], trip)[4]['kmh'], 90)   # pagina che parte a metà


class TimelineTests(unittest.TestCase):
    def test_whole_trip_changes_on_the_replay_clock(self):
        c = sqlite3.connect(':memory:')
        c.row_factory = sqlite3.Row
        c.execute('CREATE TABLE can_snapshot_parts_v5 (device, boot, snapshot, part, digest, message_id)')
        c.execute('CREATE TABLE can_snapshot_frames_v5 (device, boot, snapshot, part, extended, can_id, rtr, dlc, data, last_seen)')
        frames = ((1, '0000fec0fe'), (2, L90), (3, L90), (5, L40), (7, L50), (9, L50))
        for mid, hexdata in frames:
            c.execute('INSERT INTO can_snapshot_parts_v5 VALUES (?,?,?,?,?,?)', ('d', 'b', str(mid), 0, b'', mid))
            c.execute('INSERT INTO can_snapshot_frames_v5 VALUES (?,?,?,?,?,?,?,?,?,?)', ('d', 'b', str(mid), 0, 0, 0x5F2, 0, 5, bytes.fromhex(hexdata), mid * 1000))

        class Reader:
            def __enter__(self):
                return c

            def __exit__(self, *a):
                return False

        trip = {'segments': [{'boot_id': 'b', 'start_us': '1500000', 'end_us': '8000000'}]}
        clock = {'segments': trip['segments'], 'offsets_us': {'b': '0'}, 'origin_us': '1500000', 'duration_ms': 6500}
        svc = TripReplayService.__new__(TripReplayService)
        svc.storage = type('S', (), {'reader': lambda self: Reader()})()
        svc.history = type('H', (), {'etag': lambda self, p: 'v1'})()
        svc.context = lambda conn, device, trip_id: (trip, clock)
        out = svc.limit_timeline('d', 1)
        self.assertEqual([(i['t_ms'], i['kmh']) for i in out['items']], [(500.0, 90), (3500.0, 40), (5500.0, 50)])   # 9 è dopo la fine
        self.assertFalse(out['truncated'])
        self.assertEqual(len(svc.limit_timeline('d', 1, max_items=2)['items']), 2)
        self.assertTrue(svc.limit_timeline('d', 1, max_items=2)['truncated'])


if __name__ == '__main__':
    unittest.main()
