import tempfile
import unittest
from pathlib import Path

from backend.core.storage import TelemetryStorage
from backend.costs import tyre_check
from backend.costs.tyre_check import TyreCheckService, evaluate, flagged, wheel_deltas
from backend.notify.notifications import NotificationService
from backend.notify.system_events import SystemEvents
from backend.trips import signals as trip_signals
from backend.trips.signals import tyres
from test_telegram_outbox import CONFIG

# Payload reali di 0x40D dalla copia di analisi (viaggio 20, ~43 km/h, un secondo fra i due) e un giro del contatore.
REAL_A, REAL_B = bytes.fromhex('248849a06d78e865'), bytes.fromhex('26d04e2c7688fa87')
WRAP_A, WRAP_B = bytes.fromhex('7c64f90dcabba2d5'), bytes.fromhex('019e0365df8bcbf9')


def wheel_frame(counts, fault=None):
    value = sum((c % 16384) << (50 - s) for c, s in zip(counts, tyres.COUNTER_START))
    if fault is not None:
        value |= 1 << (63 - tyres.FAULT_BITS[fault])
    return value.to_bytes(8, 'big')


def steering(deg):
    return int(round(deg * 10)).to_bytes(2, 'big', signed=True) + bytes(5)


def accel(ms2):
    return bytes(4) + bytes([round((ms2 + 14) / 0.08)]) + bytes(3)


def brake(bar):
    raw = round((bar + 55) / 0.1)
    return bytes(5) + bytes([raw >> 4, (raw & 15) << 4])


def drive(acc, seconds, speed=72.0, factors=(1, 1, 1, 1), start=(0, 0, 0, 0), t0=0, steer=lambda i: 0.0, bar=lambda i: 0.0, gap_at=None):
    """Simula `seconds` campioni a 1 Hz: 20 m/s, ~25 impulsi/m, ruote moltiplicate per `factors`."""
    exact = [float(c) for c in start]
    t = t0
    for i in range(seconds + 1):
        if i:
            t += 3_000_000 if i == gap_at else 1_000_000
            dt = (3 if i == gap_at else 1)
            for w in range(4):
                exact[w] += speed / 3.6 * dt * 25 * factors[w]
        frames = {0x40D: wheel_frame([int(x) for x in exact]), 0x305: steering(steer(i)), 0x38D: accel(0.0), 0x3CD: brake(bar(i))}
        cache = {k: (t - 20_000, v) for k, v in frames.items()}
        acc.add(trip_signals.Sample(t, lambda can_id, length, f=frames: f.get(can_id), cache, speed, 2000.0, 1.0, None, None, []))
    return t


class DecodeTest(unittest.TestCase):
    def test_real_payloads(self):
        self.assertEqual(tyres.counters(REAL_A), (4676, 4712, 3503, 3718))
        self.assertEqual(tyres.counters(REAL_B), (4968, 5003, 3793, 4008))
        a, b = tyres.counters(WRAP_A), tyres.counters(WRAP_B)
        deltas = [(y - x) % tyres.COUNTER_MODULO for x, y in zip(a, b)]
        self.assertTrue(all(650 <= d <= 680 for d in deltas), deltas)   # 2 s a ~48 km/h, oltre il giro 16383 -> 0

    def test_fault_bit_and_invalid_values(self):
        self.assertIsNone(tyres.counters(wheel_frame((1, 2, 3, 4), fault=2)))
        self.assertIsNone(tyres.counters(b'\x00' * 7))
        self.assertIsNone(tyres.steering_deg(b'\x7f\xff'))
        self.assertEqual(tyres.steering_deg(steering(-2.5)), -2.5)
        self.assertAlmostEqual(tyres.accel_ms2(accel(0.4)), 0.4, places=6)


class AccumulatorTest(unittest.TestCase):
    def test_equal_wheels(self):
        acc = tyres.Accumulator()
        drive(acc, 120)
        r = acc.result()
        self.assertEqual(r['status'], 'measured')
        self.assertAlmostEqual(r['clean_km'], 2.4, places=2)
        self.assertEqual(r['intervals'], 120)
        self.assertEqual(r['left_right_front_ppt'], 0)

    def test_faster_wheel_shows(self):
        acc = tyres.Accumulator()
        drive(acc, 300, factors=(1, 1.005, 1, 1))
        r = acc.result()
        self.assertAlmostEqual(r['left_right_front_ppt'], -5.0, delta=0.1)
        self.assertAlmostEqual(r['diagonal_ppt'], -2.5, delta=0.1)
        self.assertAlmostEqual(r['left_right_rear_ppt'], 0, delta=0.01)

    def test_counter_overflow(self):
        acc = tyres.Accumulator()
        drive(acc, 60, start=(16000, 16100, 16200, 16300))   # i contatori girano più volte
        r = acc.result()
        self.assertEqual(r['intervals'], 60)
        self.assertEqual(len(set(r['pulses'])), 1)

    def test_curves_and_braking_excluded(self):
        curve, brakes = tyres.Accumulator(), tyres.Accumulator()
        # in curva la ruota esterna gira più veloce: senza filtro sporcherebbe il rapporto
        drive(curve, 100, steer=lambda i: 20.0 if i % 10 < 5 else 0.0, factors=(1.01, 1, 1, 1))
        drive(brakes, 100, bar=lambda i: 15.0 if i % 4 == 0 else 0.0)
        self.assertLess(curve.result()['intervals'], 60)
        self.assertEqual(brakes.result()['intervals'], 50)   # ogni intervallo con un estremo in frenata è fuori

    def test_gap_and_scope(self):
        acc = tyres.Accumulator()
        drive(acc, 10, gap_at=5)
        self.assertEqual(acc.result()['intervals'], 9)
        acc = tyres.Accumulator()
        t = drive(acc, 5)
        acc.new_scope()
        drive(acc, 5, t0=t + 1_000_000, start=(9000, 9000, 9000, 9000))
        self.assertEqual(acc.result()['intervals'], 10)

    def test_nothing_seen_is_none(self):
        acc = tyres.Accumulator()
        acc.add(trip_signals.Sample(0, lambda c, n: None, {}, 50.0, None, None, None, None, []))
        self.assertIsNone(acc.result())
        drive(acc, 3)
        self.assertEqual(acc.result()['status'], 'insufficient')


def trip(tid, start_ms, factors=(1, 1, 1, 1), km=20.0):
    pulses = [round(km * 25000 * f) for f in factors]
    return {'trip_id': tid, 'start_ms': start_ms, 'status': 'measured', 'clean_km': km, 'pulses': pulses, 'uncertainty_ppt': 0.2}


class EvaluateTest(unittest.TestCase):
    CAL = {'id': 1, 'created_at_ms': 1000, 'odometer_km': 12000.0, 'note': ''}

    def test_states(self):
        before = [trip(1, 500)]
        self.assertEqual(evaluate(before, None)['state'], 'not_calibrated')
        self.assertEqual(evaluate(before + [trip(2, 2000)], self.CAL)['state'], 'calibrating')
        base = [trip(i, 1000 + i) for i in range(2, 5)]   # 60 km puliti
        out = evaluate(before + base, self.CAL)
        self.assertEqual(out['state'], 'waiting')
        self.assertTrue(out['calibration']['complete'])
        out = evaluate(before + base + [trip(9, 3000)], self.CAL)
        self.assertEqual(out['state'], 'ok')
        self.assertEqual({w['position']: w['deviation_ppt'] for w in out['wheels']}, {'FL': 0, 'FR': 0, 'RL': 0, 'RR': 0})

    def test_pooled_baseline_weights_km(self):
        base = [trip(2, 1001, (1.002, 1, 1, 1), km=45), trip(3, 1002, (1, 1, 1, 1), km=5)]
        out = evaluate(base, self.CAL)
        self.assertAlmostEqual(out['calibration']['base_ratios']['left_right_front_ppt'], 1.8, delta=0.01)

    def test_three_consecutive_trips(self):
        base = [trip(i, 1000 + i) for i in range(2, 5)]
        soft = (1, 1, 1.0017, 1)   # posteriore sinistra +1,7 ‰: oltre soglia ma non netto
        one = evaluate(base + [trip(10, 5000, soft)], self.CAL)
        self.assertEqual(one['state'], 'ok')   # mai da un viaggio solo
        self.assertEqual(one['trips'][0]['flagged'], ['RL'])
        broken = evaluate(base + [trip(10, 5000, soft, km=10), trip(11, 5001, km=10), trip(12, 5002, soft, km=10), trip(13, 5003, soft, km=10)], self.CAL)   # serie interrotta e solo 20 km nelle ultime due
        self.assertEqual(broken['state'], 'ok')
        short = trip(14, 5004, soft, km=2)   # troppo pochi km puliti: non conta e non interrompe la serie
        three = evaluate(base + [trip(10, 5000, soft), trip(11, 5001, soft), short, trip(12, 5002, soft)], self.CAL)
        self.assertEqual(three['state'], 'check')
        self.assertEqual(three['flagged_wheel'], 'RL')
        self.assertEqual(three['streak_start_trip'], 10)
        rl = next(w for w in three['wheels'] if w['position'] == 'RL')
        self.assertAlmostEqual(rl['deviation_ppt'], 1.7, delta=0.05)
        self.assertEqual(three['flagged_trips'], 3)

    def test_strong_deviation_needs_only_two_trips(self):
        base = [trip(i, 1000 + i) for i in range(2, 5)]
        strong = (1, 1.0021, 1, 1)   # anteriore destra +2,1 ‰ (caso del 27/11/2026)
        one = evaluate(base + [trip(10, 5000, strong, km=20)], self.CAL)
        self.assertEqual(one['state'], 'ok')   # un viaggio solo non basta mai
        two = evaluate(base + [trip(10, 5000, strong, km=20), trip(11, 5001, strong, km=20)], self.CAL)
        self.assertEqual(two['state'], 'check')
        self.assertEqual(two['flagged_wheel'], 'FR')
        self.assertEqual(two['flagged_trips'], 2)
        gap = evaluate(base + [trip(10, 5000, strong), trip(11, 5001), trip(12, 5002, strong)], self.CAL)
        self.assertEqual(gap['state'], 'ok')   # serie interrotta

    def test_two_trips_with_many_km_and_usual_threshold(self):
        base = [trip(i, 1000 + i) for i in range(2, 5)]
        mild = (1, 1.0017, 1, 1)   # +1,7 ‰: sotto lo scarto netto
        short = evaluate(base + [trip(10, 5000, mild, km=10), trip(11, 5001, mild, km=10)], self.CAL)
        self.assertEqual(short['state'], 'ok')   # 20 km puliti: ancora presto
        long = evaluate(base + [trip(10, 5000, mild, km=20), trip(11, 5001, mild, km=20)], self.CAL)
        self.assertEqual(long['state'], 'check')   # 40 km puliti insieme

    def test_diagonal_confirms_and_front_rear_never_flags(self):
        base = ({'left_right_front_ppt': 1.0, 'left_right_rear_ppt': 0.0, 'diagonal_ppt': 0.5, 'front_rear_ppt': 5.0})
        bigger = {'left_right_front_ppt': -1.0, 'left_right_rear_ppt': 0.0, 'diagonal_ppt': -0.5, 'front_rear_ppt': 9.0}
        deltas, diag = wheel_deltas(bigger, base)
        self.assertEqual(flagged(deltas, diag), ['FR'])   # FR +2 ‰ sul suo asse, diagonale -1 ‰: conferma
        bigger['diagonal_ppt'] = 0.4
        self.assertEqual(flagged(*wheel_deltas(bigger, base)), [])   # diagonale ferma: niente avviso
        self.assertEqual(flagged(*wheel_deltas({**base, 'front_rear_ppt': 15.0}, base)), [])


class ServiceTest(unittest.TestCase):
    class Digests:
        def __init__(self, items):
            self.items = items

        def ensure(self, device, limit=5):
            return 0

        def digests(self, device):
            return self.items

    class Odo:
        def odometer(self, device):
            return {'km': 12345.6}

    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.storage = TelemetryStorage(Path(self.dir.name) / 't.sqlite3')
        soft = (1, 1, 1, 1.004)
        items = [trip(i, 2000 + i) for i in range(1, 4)] + [trip(i, 3000 + i, soft) for i in range(4, 7)]
        self.digests = self.Digests([{'trip_id': t.pop('trip_id'), 'start_ms': t.pop('start_ms'), 'signals': {'tyres': t}} for t in items])
        self.service = TyreCheckService(self.storage, self.digests, self.Odo(), clock=lambda: 1500)
        self.events = SystemEvents(self.storage, NotificationService(self.storage), None, CONFIG, None)
        self.service.events = self.events

    def tearDown(self):
        self.storage.close()
        self.dir.cleanup()

    def test_calibrate_and_notify_only_when_enabled(self):
        self.assertEqual(self.service.status('dev')['state'], 'not_calibrated')
        out = self.service.calibrate('dev', {})
        self.assertEqual(out['state'], 'check')
        self.assertEqual(out['flagged_wheel'], 'RR')
        self.assertEqual(out['calibrations'][0]['odometer_km'], 12345.6)
        setting = self.events._setting('tyres_check')
        self.assertFalse(setting['enabled'])   # sperimentale: spenta di default
        self.assertEqual(self.service.check('dev'), 1)
        with self.storage._lock:
            self.assertEqual(self.storage.connection.execute("SELECT COUNT(*) FROM notifications WHERE metric='system.tyres_check'").fetchone()[0], 0)
        self.assertEqual(self.service.check('dev'), 0)   # stessa serie: una volta sola
        self.events.update_setting('tyres_check', {'enabled': True})
        with self.storage._lock, self.storage.connection:
            self.storage.connection.execute('DELETE FROM notified_events')
        self.assertEqual(self.service.check('dev'), 1)
        with self.storage._lock:
            row = self.storage.connection.execute("SELECT rule_name,message FROM notifications WHERE metric='system.tyres_check'").fetchone()
        self.assertIn('sperimentale', row[0])
        self.assertIn('Posteriore destra', row[1])

    def test_bad_note(self):
        with self.assertRaises(ValueError):
            self.service.calibrate('dev', {'note': 'x' * 300})


if __name__ == '__main__':
    unittest.main()
