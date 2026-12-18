"""Copertura della rete mobile del viaggio (WI-169, ADR-0155)."""
import json
import unittest

from backend.trips import signals as trip_signals
from backend.trips.signals import coverage
from signal_fixtures import envelope, real, sample

LAT0, LON0 = 40.95, 12.92
M = 1 / 111320.


class CoverageTest(unittest.TestCase):
    def drive(self, seconds, speed=36., start=0, rssi=-70, every=6, invalidated=lambda i: False, skip=range(0), acc=None):
        acc = acc or coverage.Accumulator()
        for i in range(start, start + seconds):
            if i in skip:
                continue
            pos = (LAT0 + i * 10 * M, LON0)
            e = envelope(rssi=rssi - i % 5, observed=1000 * (i // every), invalidated=invalidated(i))
            acc.add(sample(i, [e], speed=speed, position=pos))
        return acc

    def test_real_envelopes_pair_one_measure_each_observation(self):
        acc = coverage.Accumulator()
        for i, e in enumerate(real()):
            acc.add(sample(i, [e], position=(LAT0, LON0 + i * 1e-3)))
        out = acc.result()
        self.assertEqual(out['measures'], 2)        # 529549 e 535568; la terza busta ripete la seconda
        self.assertEqual(out['paired'], 2)
        self.assertEqual((out['rssi_min_dbm'], out['rssi_max_dbm']), (-69, -67))
        self.assertEqual(out['technology_percent'], {'4G': 100})

    def test_points_are_spaced_by_distance(self):
        out = self.drive(300).result()           # 3 km a 10 m/s, misura ogni 6 s = 60 m
        signal = [p for p in out['points'] if p['kind'] == 'signal']
        self.assertTrue(15 <= len(signal) <= 22, len(signal))
        self.assertTrue(all(set(p) >= {'lat', 'lon', 'dbm', 'tech'} for p in signal))

    def test_stationary_car_adds_one_point(self):
        acc = coverage.Accumulator()
        for i in range(120):
            acc.add(sample(i, [envelope(rssi=-60, observed=1000 * (i // 6))], speed=0., position=(LAT0, LON0)))
        out = acc.result()
        self.assertEqual(len(out['points']), 1)
        self.assertEqual(out['measures'], 20)

    def test_points_are_bounded(self):
        acc = coverage.Accumulator()
        acc.spacing = 1.
        out = self.drive(1500, speed=36., every=1, acc=acc).result()
        self.assertLessEqual(len([p for p in out['points'] if p['kind'] == 'signal']), coverage.MAX_POINTS)

    def test_silence_while_moving_is_a_gap(self):
        out = self.drive(100, skip=range(40, 70)).result()
        gaps = [p for p in out['points'] if p['kind'] == 'gap']
        self.assertEqual(len(gaps), 1)
        self.assertEqual(gaps[0]['reason'], 'silence')
        self.assertEqual(gaps[0]['seconds'], 31)
        self.assertNotEqual((gaps[0]['lat'], gaps[0]['lon']), (gaps[0]['end_lat'], gaps[0]['end_lon']))
        self.assertEqual((out['gaps'], out['gap_seconds']), (1, 31))

    def test_silence_while_stopped_is_not_a_gap(self):
        out = self.drive(100, speed=0., skip=range(40, 70)).result()
        self.assertEqual(out['gaps'], 0)

    def test_no_service_is_a_gap(self):
        out = self.drive(100, invalidated=lambda i: 40 <= i < 55).result()
        gaps = [p for p in out['points'] if p['kind'] == 'gap']
        self.assertEqual([g['reason'] for g in gaps], ['no_service'])
        self.assertGreaterEqual(gaps[0]['seconds'], 10)

    def test_positions_only_under_points(self):
        out = self.drive(100, skip=range(40, 70)).result()
        public, points = trip_signals.split_private({'coverage': out})
        self.assertFalse(trip_signals.has_position(public))
        self.assertEqual(public['coverage']['gaps'], 1)
        self.assertEqual(len(points['coverage']), len(out['points']))
        json.dumps(out)

    def delivered(self, seconds, delay_ms, offset_ms=0, speed=36.):
        """Campioni con UTC valido; `delay_ms(i)` = ritardo di consegna del campione i oltre `offset_ms`."""
        acc = coverage.Accumulator()
        for i in range(seconds):
            e = envelope(rssi=-70, observed=1000 * (i // 6))
            e.utc_valid, e.utc_timestamp_ms = True, 1_800_000_000_000 + i * 1000
            acc.add(sample(i, [e], speed=speed, position=(LAT0 + i * 10 * M, LON0),
                           received_ms=e.utc_timestamp_ms + offset_ms + delay_ms(i)))
        return acc.result()

    def test_delivery_delay_while_moving_is_a_gap(self):
        out = self.delivered(120, lambda i: 600 + (60000 - i * 1000 if 30 <= i < 60 else 0))
        gaps = [p for p in out['points'] if p['kind'] == 'gap']
        self.assertEqual([g['reason'] for g in gaps], ['delivery_delay'])
        self.assertTrue(20 <= gaps[0]['seconds'] <= 31, gaps[0]['seconds'])
        self.assertLess(gaps[0]['lat'], gaps[0]['end_lat'])

    def test_constant_clock_offset_is_not_a_gap(self):
        out = self.delivered(120, lambda i: 600, offset_ms=25_000)
        self.assertEqual(out['gaps'], 0)

    def test_delay_while_stopped_or_unknown_is_ignored(self):
        self.assertEqual(self.delivered(120, lambda i: 600 + (40000 if 30 <= i < 60 else 0), speed=0.)['gaps'], 0)
        acc = coverage.Accumulator()
        for i in range(30):
            acc.add(sample(i, [envelope(rssi=-70, observed=1000)], position=(LAT0, LON0)))
        self.assertEqual(acc.result()['gaps'], 0)

    def test_no_network_no_result(self):
        acc = coverage.Accumulator()
        e = real()[0]
        e.ClearField('mobile_network')
        acc.add(sample(0, [e], position=(LAT0, LON0)))
        self.assertIsNone(acc.result())


if __name__ == '__main__':
    unittest.main()
