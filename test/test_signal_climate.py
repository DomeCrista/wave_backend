"""Clima e consumi del viaggio (WI-164, ADR-0150): decodifica con payload reali della copia di analisi, accumulatore, confronto fra viaggi."""
import json
import unittest

from backend.trips import climate_stats
from backend.trips import signals as trip_signals
from backend.trips.signals import climate

# Payload reali (viaggi della copia di analisi, avvio con clima in automatico, novembre, 12 C).
COLD = bytes.fromhex('0068f00031b73200')     # aria a monte 12,0 C, sonda 3,9 C, ventilatore 50,0 g/s: raffreddamento
WARM_OFF = bytes.fromhex('0067f000320a0000')  # aria 11,5 C, sonda 12,2 C, ventilatore fermo
WARM_FAN = bytes.fromhex('006af00032542d80')  # aria 13,0 C, sonda 19,6 C, ventilatore 45,5 g/s: solo ventilazione
INVALID = bytes.fromhex('00ff000007ffff80')   # sonda 0x7FF e portata 0x1FF = non valide
PRESSURE = bytes.fromhex('0029343a29037119')  # byte 2 = 0x34
AMBIENT = bytes.fromhex('0000688000020000')   # 0x5B2, byte 2 = 0x68 = 12,0 C
STT_RUN, STT_STOPPED = bytes.fromhex('a880770001000000'), bytes.fromhex('9c80784001000000')


def make(t_s, cabin, rpm=1049.0, speed=0.0, rate=0.7, stt=STT_RUN):
    frames = {0x3CE: cabin, 0x348: PRESSURE, 0x5B2: AMBIENT, 0x572: stt}
    return trip_signals.Sample(int(t_s * 1e6), lambda can_id, length: frames.get(can_id), {}, speed, rpm, rate, None, None, [])


def run(steps):
    """steps = [(secondi, payload 0x3CE, argomenti di make)] campionati a 1 Hz."""
    acc, t = climate.Accumulator(), 0
    acc.new_scope()
    for seconds, cabin, kwargs in steps:
        for _ in range(seconds):
            acc.add(make(t, cabin, **kwargs))
            t += 1
    return acc.result()


class DecodeTest(unittest.TestCase):
    def test_real_frames(self):
        self.assertEqual(climate.decode_cabin(COLD), (12.0, 3.9, 50.0))
        up, probe, blower = climate.decode_cabin(WARM_OFF)
        self.assertEqual((up, round(probe, 1), blower), (11.5, 12.2, 0.0))
        up, probe, blower = climate.decode_cabin(WARM_FAN)
        self.assertEqual((up, round(probe, 1), blower), (13.0, 19.6, 45.5))
        self.assertEqual(climate.decode_cabin(INVALID)[1:], (None, None))
        self.assertEqual(climate.decode_cabin(None), (None, None, None))
        self.assertEqual(climate.decode_cabin(b'\x00\x01'), (None, None, None))

    def test_pressure_and_ambient(self):
        self.assertEqual(climate.pressure_kpa(PRESSURE), 682)
        self.assertIsNone(climate.pressure_kpa(bytes([0, 0, 0xFF])))
        self.assertEqual(climate.ambient_c(AMBIENT), 12.0)
        self.assertIsNone(climate.ambient_c(bytes([0, 0, 0xFF])))   # 87,5 C: fuori scala

    def test_cooling_needs_a_cold_probe_below_the_upstream_air(self):
        self.assertTrue(climate.cooling(3.9, 12.0))
        self.assertFalse(climate.cooling(12.2, 11.5))
        self.assertFalse(climate.cooling(19.6, 13.0))
        self.assertFalse(climate.cooling(7.5, 8.0))    # evaporatore freddo ma come l'aria che lo attraversa
        self.assertTrue(climate.cooling(3.0, None))
        self.assertFalse(climate.cooling(None, 12.0))


class AccumulatorTest(unittest.TestCase):
    def test_minutes_and_share(self):
        out = run([(400, WARM_FAN, {'speed': 50.0, 'rate': 2.0}), (100, COLD, {}), (50, WARM_OFF, {})])
        self.assertEqual(out['status'], 'measured')
        self.assertEqual(out['engine_s'], 549)   # il primo campione non ha un intervallo precedente
        self.assertEqual(out['ac_s'], 100)
        self.assertEqual(out['ac_percent'], round(100 / 549 * 100))
        self.assertEqual(out['fan_s'], 500)
        self.assertEqual(out['ac_liters'], round(0.7 * 100 / 3600, 4))
        self.assertEqual(out['ac_fuel_s'], 100)
        self.assertEqual(out['ambient_c']['mean'], 12.0)
        self.assertEqual(out['evaporator_c']['mean'], 3.9)
        self.assertEqual(out['pressure_kpa'], {'ac': 682.0, 'other': 682.0})
        # confronto: a motore caldo (>= 300 s), al minimo col clima, in marcia senza
        self.assertEqual(out['compare']['idle']['on'][0], 100.0)
        self.assertEqual(out['compare']['idle']['off'][0], 49.0)
        self.assertGreater(out['compare']['low']['off'][0] + out['compare']['high']['off'][0], 0)
        json.dumps(out)

    def test_warmup_is_excluded_from_the_comparison(self):
        out = run([(100, COLD, {})])
        self.assertEqual(out['compare']['idle']['on'], [0.0, 0.0, 0.0])
        self.assertEqual(out['ac_s'], 99)

    def test_engine_stopped_by_stop_and_start_is_not_cooling(self):
        out = run([(60, COLD, {'rpm': 0.0, 'rate': 0.0, 'stt': STT_STOPPED}), (60, COLD, {})])
        self.assertEqual(out['ac_s'], 59)
        self.assertEqual(out['engine_s'], 59)
        self.assertEqual(out['fan_s'], 119)

    def test_invalid_or_missing_frames_are_not_counted(self):
        self.assertIsNone(run([(120, INVALID, {})]))
        acc = climate.Accumulator()
        for t in range(60):
            acc.add(trip_signals.Sample(t * 1_000_000, lambda c, n: None, {}, 0.0, 1000.0, 0.7, None, None, []))
        self.assertIsNone(acc.result())

    def test_gaps_and_scopes_do_not_integrate(self):
        acc = climate.Accumulator()
        acc.new_scope()
        for t in (0, 1, 2, 3):
            acc.add(make(t, COLD))
        acc.add(make(30, COLD))     # buco di 27 s: scartato
        acc.new_scope()
        acc.add(make(31, COLD))     # nuovo segmento: niente integrazione attraverso il confine
        for t in range(32, 70):
            acc.add(make(t, COLD))
        self.assertEqual(acc.result()['observed_s'], 3 + 38)

    def test_duty_and_idle_cycle_follow_the_probe_sawtooth(self):
        def frame(probe):
            raw = round((probe + 40) * 10)
            return bytes([0, 0x68, 0xF0, 0, 0x30 | (raw >> 8), raw & 0xFF, 0x32, 0])
        acc = climate.Accumulator()
        acc.new_scope()
        t = 0
        for _ in range(60):   # 4 s in discesa (innesto), 10 s fra tenuta e salita, come il ciclo di circa 14 s osservato
            for probe in (6.4, 5.4, 4.5, 3.8, 3.4, 3.4, 3.6, 3.9, 4.3, 4.8, 5.3, 5.8, 6.1, 6.4):
                acc.add(make(t, frame(probe)))
                t += 1
        out = acc.result()
        self.assertEqual(out['ac_percent'], 100)
        self.assertTrue(25 <= out['duty_percent'] <= 35, out['duty_percent'])
        self.assertGreater(out['idle_cycle']['engaged'][0], 100)
        self.assertGreater(out['idle_cycle']['released'][0], 100)

    def test_series_is_bounded_and_the_result_has_no_position(self):
        out = run([(300, COLD, {})])
        series = out['series']
        self.assertEqual(series['step_s'], 60)
        self.assertEqual(len(series['ac']), 5)
        self.assertEqual(series['ac'][1], 100)
        public, points = trip_signals.split_private({'climate': out})
        self.assertEqual(points, {})
        self.assertEqual(public['climate']['status'], 'measured')
        self.assertNotIn('series', public['climate'])
        long = climate.Accumulator()
        long.cells = [[60., 60., 0., 0., 0.]] * 1000
        self.assertLessEqual(len(long._series()['fan']), climate.SERIES_CELLS)


def digest(ambient, ac_s, engine_s, idle_on, idle_off, engaged, released):
    """Riassunto con solo il clima; i secchi sono [secondi, litri, km]."""
    zero = [0., 0., 0.]
    return {'signals': {'climate': {
        'status': 'measured', 'ac_s': ac_s, 'engine_s': engine_s, 'ac_percent': round(ac_s / engine_s * 100), 'ac_liters': 0.5,
        'ambient_c': {'mean': ambient}, 'idle_cycle': {'engaged': engaged, 'released': released},
        'compare': {'idle': {'on': idle_on, 'off': idle_off}, 'low': {'on': zero, 'off': zero}, 'high': {'on': zero, 'off': zero}}}}}


class StatsTest(unittest.TestCase):
    def test_no_data(self):
        out = climate_stats.build([{'signals': None}, {}])
        self.assertEqual((out['trips_total'], out['trips_measured']), (2, 0))
        self.assertEqual(out['cost']['status'], 'insufficient_data')

    def test_blind_model_gives_no_cost(self):
        d = digest(13.0, 900, 1000, [400., 0.08, 0.], [400., 0.075, 0.], [400., 0.0777], [400., 0.0750])
        out = climate_stats.build([d, d])
        self.assertEqual(out['ac_percent'], 90)
        self.assertEqual(out['by_ambient'][0]['from_c'], 12)
        self.assertTrue(out['by_ambient'][0]['idle']['on']['reliable'])
        self.assertFalse(out['model_check']['responds'])
        self.assertEqual(out['cost'], {'status': 'not_attributable', 'extra_l': None, 'reason': 'model_blind'})

    def test_responsive_model_gives_an_idle_only_estimate(self):
        d = digest(13.0, 900, 1000, [400., 0.1111, 0.], [400., 0.0667, 0.], [400., 0.1222], [400., 0.0667])
        out = climate_stats.build([d])
        self.assertTrue(out['model_check']['responds'])
        self.assertEqual(out['cost']['status'], 'estimated')
        self.assertEqual(out['cost']['scope'], 'idle_only')
        self.assertAlmostEqual(out['cost']['extra_l'], 0.0444, places=3)


if __name__ == '__main__':
    unittest.main()
