"""Profilo altimetrico del viaggio (WI-170, ADR-0156)."""
import json
import unittest

from backend.trips import signals as trip_signals
from backend.trips.signals import elevation
from signal_fixtures import envelope, real, sample


def run(altitudes, speed=36., fuel=None, **fix):
    acc = elevation.Accumulator()
    for i, altitude in enumerate(altitudes):
        acc.add(sample(i, [envelope(altitude, **fix)], speed=speed, fuel=fuel))
    return acc.result()


class ElevationTest(unittest.TestCase):
    def test_real_envelope_has_usable_fix(self):
        self.assertTrue(elevation._good_fix(real()[0].gps))

    def test_climb_then_descent(self):
        # 10 m/s: salita 10 % per 300 s (3 km, +300 m), poi discesa 10 % per 300 s.
        up = [100 + i for i in range(300)]
        down = [400 - i for i in range(300)]
        out = run(up + down, fuel=3.6)
        self.assertEqual(out['status'], 'measured')
        self.assertAlmostEqual(out['gain_m'], 299, delta=6)
        self.assertAlmostEqual(out['loss_m'], 299, delta=6)
        self.assertAlmostEqual(out['min_m'], 100, delta=3)
        self.assertAlmostEqual(out['max_m'], 399, delta=3)
        self.assertAlmostEqual(out['climb']['km'], 2.8, delta=.4)
        self.assertAlmostEqual(out['descent']['km'], 2.8, delta=.4)
        self.assertLess(out['flat']['km'], .3)
        self.assertAlmostEqual(out['climb']['l_per_100km'], 10.0, delta=.2)   # 3,6 l/h a 36 km/h
        self.assertLessEqual(len(out['series']['profile']), elevation.PROFILE_MAX)
        self.assertLess(out['series']['profile'][0][0], .1)

    def test_noise_is_not_climbing(self):
        noisy = [200 + (1.5 if i % 2 else -1.5) + (0.8 if i % 7 == 0 else 0) for i in range(600)]
        out = run(noisy)
        self.assertEqual(out['gain_m'], 0)
        self.assertEqual(out['loss_m'], 0)
        self.assertEqual(out['climb']['km'], 0.0)
        self.assertGreater(out['flat']['km'], 5)

    def test_median_drops_single_spikes(self):
        altitudes = [200.] * 600
        for i in range(10, 600, 25):
            altitudes[i] = 260.
        self.assertEqual(run(altitudes)['gain_m'], 0)

    def test_bad_dop_fixes_are_ignored(self):
        self.assertIsNone(run([100 + i for i in range(300)], vdop=9., pdop=9.))
        self.assertIsNone(run([100 + i for i in range(300)], vdop=0., pdop=0.))

    def test_profile_is_bounded_and_short_trips_are_silent(self):
        out = run([100.] * 6000)
        self.assertEqual(len(out['series']['profile']), elevation.PROFILE_MAX)
        self.assertIsNone(run([100.] * 10))

    def test_gap_does_not_integrate_distance(self):
        acc = elevation.Accumulator()
        for i in range(20):
            acc.add(sample(i, [envelope(100.)]))
        acc.add(sample(500, [envelope(100.)]))
        self.assertLess(acc.km, .25)

    def test_series_leaves_the_digest_and_has_no_position(self):
        out = run([100 + i for i in range(300)])
        public, points = trip_signals.split_private({'elevation': out})
        self.assertNotIn('series', public['elevation'])
        self.assertEqual(points, {})
        self.assertFalse(trip_signals.has_position(public))
        json.dumps(out)


if __name__ == '__main__':
    unittest.main()
