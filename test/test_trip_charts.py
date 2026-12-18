"""Serie della scheda Grafici (GUI-100, WI-177, ADR-0162): accumulatore `charts` e risposte `/charts` e `/overview`."""
import unittest

from backend.trips import signals as trip_signals
from backend.trips.signals import charts
from backend.trips.trip_api import chart_series, without_charts


def engine(rpm=2000, torque_nm=60, pedal_pct=20):
    raw = int(rpm * 8)
    return bytes([raw >> 8, raw & 0xFF, (torque_nm + 150) // 3, int(pedal_pct * 2), 0, 0, 0, 0])


def sample(t_s, speed=50.0, rpm=2000.0, rate=3.0, frames=None, t_ms=None):
    frames = frames or {}
    return trip_signals.Sample(int(t_s * 1e6), lambda can_id, length: frames.get(can_id), {}, speed, rpm, rate, None, None, [],
                               t_ms=t_s * 1000 if t_ms is None else t_ms)


class ChartsAccumulatorTest(unittest.TestCase):
    def test_decoders_follow_the_dbc(self):
        self.assertEqual(charts.pedal_pct(engine(pedal_pct=37.5)), 37.5)
        self.assertEqual(charts.torque_nm(engine(torque_nm=90)), 90)
        self.assertEqual(charts.gear_of(bytes([0x30])), 3)
        self.assertIsNone(charts.gear_of(bytes([0x00])))
        self.assertIsNone(charts.gear_of(bytes([0xF0])))
        self.assertEqual(charts.tank_l(bytes([0, 0, 0, 61])), 30.5)
        self.assertIsNone(charts.pedal_pct(None))

    def test_buckets_mean_min_max_and_absent_is_null(self):
        acc = charts.Accumulator()
        for t in range(0, 30):
            acc.add(sample(t, speed=float(t), frames={0x208: engine(), 0x348: bytes([0x20, 0, 0])}))
        for t in range(40, 60):   # buco di 10 s
            acc.add(sample(t, speed=None))
        out = acc.result()
        s = out['series']
        self.assertEqual(s['bucket_ms'], 1000)
        self.assertEqual(set(out), {'status', 'series'})
        mean, lo, hi = s['lanes']['speed']
        self.assertEqual(mean[0], 0.0)
        self.assertEqual(mean[29], 29.0)
        self.assertIsNone(mean[35])          # nessun campione: null, mai zero
        self.assertIsNone(mean[45])          # velocità assente
        self.assertEqual(s['cats']['gear'][10], 2)
        self.assertEqual(s['gaps'], [[29000, 40000]])
        self.assertNotIn('steer', s['lanes'])   # mai visto: la corsia non c'è
        self.assertEqual(s['samples']['keys'][0], 't_ms')
        self.assertAlmostEqual(s['km'][-1], sum((a + a + 1) / 2 for a in range(29)) / 3600, places=3)

    def test_long_trip_is_bounded(self):
        acc = charts.Accumulator()
        for t in range(0, 7200):
            acc.add(sample(t))
        s = acc.result()['series']
        self.assertLessEqual(len(s['t']), charts.MAX_BUCKETS + 1)
        self.assertEqual(s['bucket_ms'] % 1000, 0)
        self.assertLessEqual(len(s['samples']['rows']), charts.MAX_SAMPLES)

    def test_without_replay_clock_nothing_is_collected(self):
        acc = charts.Accumulator()
        acc.add(trip_signals.Sample(0, lambda *_: None, {}, 10., 900., 1., None, None, []))
        self.assertIsNone(acc.result())

    def test_no_position_leaves_the_module(self):
        acc = charts.Accumulator()
        for t in range(5):
            acc.add(sample(t))
        public, points = trip_signals.split_private({'charts': acc.result()})
        self.assertNotIn('series', public['charts'])
        self.assertFalse(trip_signals.has_position(acc.result()))
        self.assertEqual(points, {})


class ChartsApiTest(unittest.TestCase):
    def overview(self, item):
        return {'trip_id': 7, 'version': 'v', 'duration_seconds': 12.5, 'signals': {'climate': {'status': 'ok'}, **({'charts': item} if item else {})}}

    def test_overview_drops_chart_series_without_touching_the_saved_copy(self):
        o = self.overview({'status': 'ok', 'buckets': 2, 'series': {'t': [0, 1000]}})
        out = without_charts(o)
        self.assertNotIn('charts', out['signals'])
        self.assertIn('charts', o['signals'])
        self.assertIn('climate', out['signals'])

    def test_chart_series_states(self):
        self.assertEqual(chart_series(self.overview(None))['status'], 'empty')
        self.assertEqual(chart_series(self.overview({'status': 'error'}))['status'], 'error')
        ok = chart_series(self.overview({'status': 'ok', 'series': {'t': [0], 'lanes': {}}}))
        self.assertEqual((ok['status'], ok['t'], ok['duration_ms']), ('ok', [0], 12500))


if __name__ == '__main__':
    unittest.main()
