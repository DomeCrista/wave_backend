"""Brake use from the 0x3CD master cylinder pressure (WI-151, ADR-0142)."""
import unittest

import test_trip_history_replay as fixtures
from backend.driving.brake_usage import BrakeUsage, pressure_bar, wear_trend
from backend.ingest.decoder import parse_wire_envelope
from backend.trips.trip_digest import build_digest, public_digest
from backend.trips.trip_overview import calculate

DAY = 86_400_000


def frame(bar=None, raw=None):
    raw = round((bar + 55) * 10) if raw is None else raw
    return bytes([0, 0, 0, 0, 0, raw >> 4, (raw & 0xF) << 4, 0])


class PressureTests(unittest.TestCase):
    def test_psa_re_scale_default_invalid_and_range(self):
        self.assertEqual(pressure_bar(frame(raw=0x226)), 0.0)          # PSA-RE default = 0 bar
        self.assertEqual(pressure_bar(frame(raw=0x2D0)), 17.0)          # 720 * 0.1 - 55
        self.assertIsNone(pressure_bar(frame(raw=0xFFF)))               # invalid
        self.assertEqual(pressure_bar(frame(raw=0)), -55.0)             # PSA-RE minimum is still a value
        self.assertIsNone(pressure_bar(b'\x00' * 6))
        self.assertIsNone(pressure_bar(None))

    def test_top_of_range(self):
        self.assertEqual(pressure_bar(frame(raw=4094)), 354.4)


class UsageTests(unittest.TestCase):
    def run_samples(self, samples, step_s=1.0, position=(41.1, 12.9)):
        b = BrakeUsage()
        for i, (bar, speed) in enumerate(samples):
            b.add(int(i * step_s * 1e6), bar, speed, position)
        return b.result()

    def test_applications_gentle_firm_hard_and_points(self):
        r = self.run_samples([(0, 50), (6, 50), (8, 45), (0, 40), (15, 40), (0, 40), (30, 40), (45, 30), (0.5, 20), (0, 20)] + [(0, 40)] * 60)
        self.assertEqual((r['applications'], r['gentle'], r['firm'], r['hard']), (3, 1, 1, 1))
        self.assertEqual(r['peak_bar'], 45)
        self.assertEqual(r['points'], [{'lat': 41.1, 'lon': 12.9, 'peak_bar': 45, 'speed_kmh': 30}])
        self.assertEqual(r['gentle_percent'], 33)
        self.assertGreater(r['wear_index'], 0)
        self.assertEqual(r['status'], 'measured')

    def test_holding_pressure_at_standstill_is_not_braking(self):
        r = self.run_samples([(0, 30)] * 3 + [(12, 0)] * 30 + [(0, 0)] * 3 + [(0, 30)] * 600)
        self.assertEqual(r['applications'], 0)
        self.assertEqual(r['wear_index'], 0)
        self.assertEqual(r['braking_s'], 0)

    def test_application_ends_when_the_car_stops(self):
        r = self.run_samples([(0, 40), (10, 30), (20, 10), (30, 0), (40, 0), (0, 0), (0, 30)] + [(0, 30)] * 60)
        self.assertEqual(r['applications'], 1)
        self.assertEqual(r['peak_bar'], 20)   # the squeeze after the stop is holding, not braking

    def test_gap_closes_the_application_and_integrates_nothing(self):
        b = BrakeUsage()
        b.add(0, 10, 50)
        b.add(5_000_000, 10, 50)   # 5 s silence
        r = b.result()
        self.assertEqual(r['applications'], 2)
        self.assertEqual(r['braking_s'], 0)

    def test_missing_pressure_is_unavailable_not_zero(self):
        r = self.run_samples([(None, 50)] * 10)
        self.assertEqual(r['status'], 'unavailable')
        self.assertNotIn('applications', r)


class TrendTests(unittest.TestCase):
    def digest(self, day, wear, km=20, hard=1):
        return {'start_ms': day * DAY, 'brake': {'wear_index': wear, 'observed_km': km, 'hard': hard, 'gentle_percent': 60}}

    def test_recent_against_usual(self):
        now = 100 * DAY
        items = [self.digest(d, 100) for d in (10, 20, 30, 40)] + [self.digest(d, 150) for d in (80, 90)]
        r = wear_trend(items, now)
        self.assertEqual(r['ratio'], 1.5)
        self.assertEqual(r['direction'], 'più del solito')
        self.assertEqual(r['usual']['trips'], 4)

    def test_not_enough_history_gives_no_ratio(self):
        r = wear_trend([self.digest(90, 100), self.digest(95, 100), {'start_ms': 0, 'brake': None}, {'start_ms': 0}], 100 * DAY)
        self.assertIsNone(r['ratio'])
        self.assertIsNone(r['direction'])


class OverviewBrakeTests(unittest.TestCase):
    setUp = fixtures.TripHistoryTests.setUp
    tearDown = fixtures.TripHistoryTests.tearDown

    def test_overview_counts_a_hard_application_with_its_position(self):
        c = self.storage.connection
        for i, row in enumerate(c.execute('SELECT id,raw_payload FROM messages ORDER BY id').fetchall()):
            e = parse_wire_envelope(row['raw_payload'])
            e.raw_frames.add(can_id=0x3cd, dlc=8, data=frame(30 if 5 <= i <= 7 else 0), last_seen_uptime_ms=e.uptime_ms)
            c.execute('UPDATE messages SET raw_payload=? WHERE id=?', (e.SerializeToString(), row['id']))
        c.commit()
        brake = calculate(self.h, fixtures.DEVICE, self.trip)['brake']
        self.assertEqual((brake['applications'], brake['hard']), (1, 1))
        self.assertEqual(len(brake['points']), 1)
        self.assertAlmostEqual(brake['points'][0]['lat'], 45.1, places=1)

    def test_overview_without_the_frame_is_unavailable(self):
        self.assertEqual(calculate(self.h, fixtures.DEVICE, self.trip)['brake']['status'], 'unavailable')


class DigestTests(unittest.TestCase):
    def test_points_stay_out_of_the_public_digest(self):
        brake = {'status': 'measured', 'applications': 2, 'points': [{'lat': 41.1, 'lon': 12.9, 'peak_bar': 30, 'speed_kmh': 50}]}
        d = build_digest('dev', 1, 1_762_000_000_000, {'distance_km': 10, 'duration_ms': 600000}, {'brake': brake}, {}, [], None, 1)
        self.assertEqual(d['brake'], {'status': 'measured', 'applications': 2})
        self.assertEqual(len(d['brake_points']), 1)
        self.assertNotIn('brake_points', public_digest(d))
        self.assertIn('brake', public_digest(d))


if __name__ == '__main__':
    unittest.main()
