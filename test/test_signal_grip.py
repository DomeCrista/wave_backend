"""Aderenza: interventi ESP / controllo di trazione / ABS del viaggio (WI-167). Payload reali della copia di analisi + sequenze sintetiche."""
import json
import unittest

from backend.driving.hotspots import build_hotspots, grip_points
from backend.trips import signals as trip_signals
from backend.trips.signals import grip

IDLE = bytes.fromhex('1023fafa000000e0')   # 0x34D a riposo
MSR = bytes.fromhex('4623fad32c0108fe')    # P047 = 6 (aumento MSR), P147 = 1
TCS = bytes.fromhex('45237676890c06fe')    # P047 = 5 (riduzione ASR), P352 = 1
ESP = bytes.fromhex('4023fafa000e90fe')    # P353 = 1, P147 = 0
ABS_OFF = bytes.fromhex('9100000000698029')  # 0x50D reale, P351 = 0
ABS_ON = bytes([ABS_OFF[0] | 0x20]) + ABS_OFF[1:]
TEMP = lambda c: bytes([0, 0, int((c + 40) * 2)])


def sample(sec, f34d=IDLE, f50d=ABS_OFF, temp=None, position=(41.1, 12.8), speed=50.):
    frames = {0x34D: f34d, 0x50D: f50d, 0x5B2: None if temp is None else TEMP(temp)}
    return trip_signals.Sample(int(sec * 1e6), lambda i, n: frames.get(i), {}, speed, 2000., 3., 1000., position, [])


def run(steps, scopes=()):
    acc = grip.Accumulator()
    for i, step in enumerate(steps):
        if i in scopes:
            acc.new_scope()
        acc.add(step)
    return acc.result()


class FlagsTest(unittest.TestCase):
    def test_real_payloads(self):
        self.assertEqual(grip.flags(IDLE, ABS_OFF), set())
        self.assertEqual(grip.flags(MSR, ABS_OFF), {'msr'})
        self.assertEqual(grip.flags(TCS, ABS_OFF), {'tcs'})
        self.assertEqual(grip.flags(ESP, ABS_OFF), {'esp'})
        self.assertEqual(grip.flags(IDLE, ABS_ON), {'abs'})
        self.assertIsNone(grip.flags(None, None))

    def test_regulation_without_type_counts_as_esp(self):
        self.assertEqual(grip.flags(bytes([0x40]) + IDLE[1:], None), {'esp'})

    def test_ambient_range(self):
        self.assertEqual(grip.ambient_c(TEMP(2.5)), 2.5)
        self.assertIsNone(grip.ambient_c(bytes([0, 0, 255])))   # 87.5 C: guasto del sensore
        self.assertIsNone(grip.ambient_c(None))


class AccumulatorTest(unittest.TestCase):
    def test_no_frames_no_result(self):
        self.assertIsNone(run([sample(i, f34d=None, f50d=None) for i in range(5)]))

    def test_quiet_trip_reports_zero(self):
        r = run([sample(i) for i in range(10)])
        self.assertEqual(r['events_total'], 0)
        self.assertEqual(r['observed_seconds'], 9.0)
        self.assertEqual(r['points'], [])

    def test_event_from_one_to_zero(self):
        seq = [sample(0), sample(1, TCS, temp=2.0), sample(2, TCS), sample(3, TCS), sample(4), sample(5)]
        r = run(seq)
        self.assertEqual(r['by_type']['tcs'], {'count': 1, 'seconds': 3.0, 'cold_count': 1})
        self.assertEqual(len(r['points']), 1)
        self.assertEqual(r['points'][0], {'lat': 41.1, 'lon': 12.8, 'kind': 'tcs', 'speed_kmh': 50.0, 'temp_c': 2.0})

    def test_single_sample_event_lasts_one_second(self):
        r = run([sample(0), sample(1, ESP), sample(2), sample(3)])
        self.assertEqual(r['by_type']['esp']['count'], 1)
        self.assertEqual(r['by_type']['esp']['seconds'], 1.0)

    def test_last_sample_counts_one_nominal_second(self):
        r = run([sample(0), sample(1, IDLE, ABS_ON)])
        self.assertEqual(r['by_type']['abs'], {'count': 1, 'seconds': 1.0, 'cold_count': 0})

    def test_gap_closes_the_event_and_a_new_one_counts(self):
        r = run([sample(0, TCS), sample(1, TCS), sample(10, TCS), sample(11)])
        self.assertEqual(r['by_type']['tcs']['count'], 2)
        self.assertEqual(r['by_type']['tcs']['seconds'], 1 + 1 + 1)   # 1 s fino al buco +1 s nominale, poi 1 s

    def test_scope_change_does_not_continue_an_event(self):
        r = run([sample(0, TCS), sample(1, TCS), sample(2, TCS), sample(3, TCS)], scopes=(2,))
        self.assertEqual(r['by_type']['tcs']['count'], 2)

    def test_types_are_independent_and_overlap(self):
        r = run([sample(0), sample(1, ESP, ABS_ON), sample(2, IDLE), sample(3)])
        self.assertEqual((r['by_type']['esp']['count'], r['by_type']['abs']['count'], r['events_total']), (1, 1, 2))

    def test_event_without_position_is_counted_but_has_no_point(self):
        r = run([sample(0), sample(1, TCS, position=None), sample(2)])
        self.assertEqual((r['events_total'], r['points']), (1, []))

    def test_points_are_limited_but_counts_are_not(self):
        steps = []
        for i in range(100):
            steps += [sample(i * 3, ESP, position=(41 + i / 1000, 16.8)), sample(i * 3 + 1)]
        r = run(steps)
        self.assertEqual(r['events_total'], 100)
        self.assertEqual(len(r['points']), grip.MAX_POINTS)

    def test_positions_only_under_points(self):
        r = run([sample(0), sample(1, TCS), sample(2)])
        public, points = trip_signals.split_private({'grip': r})
        self.assertFalse(trip_signals.has_position(public))
        self.assertEqual(len(points['grip']), 1)
        json.dumps(public)


class HotspotLayerTest(unittest.TestCase):
    def test_slip_layer_groups_on_the_same_grid(self):
        digests = [{'trip_id': i, 'start_ms': 1_700_000_000_000 + i * 86_400_000,
                    'signal_points': {'grip': [{'lat': 41.1, 'lon': 12.8, 'kind': 'esp', 'speed_kmh': 40., 'temp_c': 1.}]}} for i in range(3)]
        points = grip_points(digests)
        self.assertEqual(len(points), 3)
        out = build_hotspots(points, 1_700_000_000_000 + 5 * 86_400_000, None, ('slip',), 1)
        self.assertEqual(out['total'], 3)
        self.assertEqual(out['cells'][0]['main'], 'slip')
        self.assertTrue(out['cells'][0]['recurring'])
        self.assertEqual(out['cells'][0]['max_severity'], 3)
        # il livello non e' tra le categorie di default
        self.assertEqual(build_hotspots(points, 1_700_000_000_000 + 5 * 86_400_000)['total'], 0)


if __name__ == '__main__':
    unittest.main()
