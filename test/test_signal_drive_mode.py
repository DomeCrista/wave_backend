"""Modalita' di guida per viaggio e fra i viaggi (WI-168). Payload 0x56E reali della copia di analisi + sequenze sintetiche."""
import json
import unittest

from backend.trips import signals as trip_signals
from backend.trips.signals import drive_mode

NORMAL = bytes.fromhex('f4000000000000')
SPORT = bytes.fromhex('f4600017000000')
ECO = bytes.fromhex('6da00000000000')
UNDEFINED = bytes([0xf4, 0xe0, 0, 0, 0, 0, 0])   # codice 3


def sample(sec, payload, speed=36., rate=3.6):
    return trip_signals.Sample(int(sec * 1e6), lambda i, n: payload if i == 0x56E else None, {}, speed, 2000., rate, 1000., None, [])


def run(steps):
    acc = drive_mode.Accumulator()
    for s in steps:
        acc.add(s)
    return acc.result()


class ModeTest(unittest.TestCase):
    def test_real_payloads(self):
        self.assertEqual([drive_mode.mode_of(p) for p in (NORMAL, SPORT, ECO)], ['NORMAL', 'SPORT', 'ECO'])
        self.assertIsNone(drive_mode.mode_of(UNDEFINED))
        self.assertIsNone(drive_mode.mode_of(None))

    def test_seconds_km_liters_per_mode(self):
        steps = [sample(i, NORMAL) for i in range(0, 11)] + [sample(i, SPORT) for i in range(11, 21)] + [sample(21, ECO)]
        r = run(steps)
        self.assertEqual(r['changes'], 2)
        self.assertEqual(r['modes']['NORMAL']['seconds'], 11.0)   # l'intervallo 10->11 appartiene al campione che lo apre
        self.assertEqual(r['modes']['SPORT']['seconds'], 10.0)
        self.assertNotIn('ECO', r['modes'])
        n = r['modes']['NORMAL']
        self.assertAlmostEqual(n['km'], 36 * 11 / 3600, places=3)
        self.assertAlmostEqual(n['liters'], 3.6 * 11 / 3600, places=3)
        self.assertEqual(n['compared_seconds'], 11.0)
        json.dumps(r)

    def test_gap_and_undefined_are_not_counted(self):
        r = run([sample(0, NORMAL), sample(10, NORMAL), sample(11, UNDEFINED), sample(12, UNDEFINED)])
        self.assertEqual(r['modes']['NORMAL']['seconds'], 1.0)   # 10->11 passa a UNDEFINED ma l'intervallo e' di NORMAL
        self.assertNotIn('UNDEFINED', r['modes'])

    def test_missing_fuel_keeps_time_but_not_l_per_100(self):
        r = run([sample(i, ECO, rate=None) for i in range(5)])
        self.assertEqual(r['modes']['ECO']['seconds'], 4.0)
        self.assertEqual(r['modes']['ECO']['compared_seconds'], 0.0)

    def test_no_frame_no_result(self):
        self.assertIsNone(run([sample(i, None) for i in range(3)]))


class AggregateTest(unittest.TestCase):
    @staticmethod
    def digest(trip, start, modes):
        return {'trip_id': trip, 'start_ms': start, 'signals': {'drive_mode': {'status': 'ok', 'modes': modes}}}

    def test_average_consumption_and_share(self):
        d = [self.digest(1, 1000, {'NORMAL': {'seconds': 600., 'km': 10., 'liters': 0.6, 'compared_seconds': 600.},
                                   'ECO': {'seconds': 300., 'km': 5., 'liters': 0.25, 'compared_seconds': 300.}}),
             self.digest(2, 2000, {'NORMAL': {'seconds': 600., 'km': 10., 'liters': 0.8, 'compared_seconds': 600.}}),
             {'trip_id': 3, 'start_ms': 3000, 'signals': None},
             self.digest(4, 99_000, {'SPORT': {'seconds': 100., 'km': 2., 'liters': 0.2, 'compared_seconds': 100.}})]
        out = drive_mode.aggregate(d, 0, 10_000)
        by = {m['mode']: m for m in out['modes']}
        self.assertEqual(out['trips'], 2)
        self.assertNotIn('SPORT', by)   # fuori periodo
        self.assertEqual(by['NORMAL']['l_per_100km'], 7.0)
        self.assertEqual(by['ECO']['l_per_100km'], 5.0)
        self.assertAlmostEqual(by['NORMAL']['share'], 1200 / 1500, places=3)
        self.assertEqual(by['NORMAL']['trips'], 2)

    def test_too_little_data_gives_no_l_per_100(self):
        out = drive_mode.aggregate([self.digest(1, 1, {'SPORT': {'seconds': 30., 'km': .2, 'liters': .02, 'compared_seconds': 30.}})], 0, 10)
        self.assertIsNone(out['modes'][0]['l_per_100km'])


if __name__ == '__main__':
    unittest.main()
