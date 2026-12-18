"""Tendenze dei segnali per viaggio (GUI-099): righe dai riassunti pubblici, niente posizioni, assente ≠ zero, al massimo 60 viaggi."""
import json
import unittest

from backend.trips import signal_trends as st
from backend.trips.signals import has_position


def digest(i, **signals):
    return {'trip_id': i, 'start_ms': 1000 * i, 'distance_km': 12.0, 'fuel': {'l_per_100km': 6.0 + i / 10},
            'signals': signals, 'signal_points': {'speed_limit': [{'lat': 41.1, 'lon': 12.8, 'kind': 'change'}]}}


SL = {'status': 'ok', 'known_seconds': 600, 'known_share': .9, 'over_seconds': 60, 'over_share': .1}
CL = {'status': 'measured', 'ac_percent': 40, 'ambient_c': {'mean': 24.5, 'min': 22, 'max': 27}}
EL = {'status': 'measured', 'gain_m': 120, 'climb': {'l_per_100km': 8.1}, 'flat': {'l_per_100km': 6.0}, 'descent': {'l_per_100km': None}}
DM = {'modes': {'ECO': {'seconds': 300}, 'NORMAL': {'seconds': 900}, 'SPORT': {'seconds': 0}}}


class SignalTrendsTests(unittest.TestCase):
    def test_row(self):
        r = st.row(digest(1, speed_limit=SL, climate=CL, elevation=EL, drive_mode=DM))
        self.assertEqual((r['limit_over_share'], r['ac_percent'], r['ambient_c'], r['gain_m']), (.1, 40, 24.5, 120))
        self.assertEqual((r['climb_l100'], r['flat_l100'], r['descent_l100']), (8.1, 6.0, None))
        self.assertEqual(r['modes'], {'ECO': .25, 'NORMAL': .75})

    def test_missing_is_none_not_zero(self):
        r = st.row(digest(1))
        self.assertTrue(all(r[k] is None for k in ('limit_over_share', 'ac_percent', 'ambient_c', 'gain_m', 'climb_l100', 'modes')))
        short = st.row(digest(1, speed_limit={**SL, 'known_seconds': 30}))
        self.assertIsNone(short['limit_over_share'])          # limite noto per meno di un minuto
        self.assertEqual(short['limit_known_share'], .9)

    def test_build_bounded_sorted_and_without_positions(self):
        items = [digest(i, speed_limit={**SL, 'over_share': i / 100}) for i in range(80, 0, -1)] + [{**digest(99), 'distance_km': .3}]
        out = st.build(items)
        self.assertEqual(len(out['items']), st.MAX_TRIPS)
        self.assertEqual([r['trip_id'] for r in out['items']][:2], [21, 22])     # i più recenti, in ordine di tempo; i viaggi corti esclusi
        self.assertAlmostEqual(out['usual']['limit_over_share'], .505)
        self.assertFalse(has_position(out))
        self.assertNotIn('16.8', json.dumps(out))

    def test_empty(self):
        self.assertEqual(st.build([])['items'], [])
        self.assertIsNone(st.build([])['usual']['ac_percent'])


class RouteTests(unittest.TestCase):
    def test_route(self):
        from backend.assistant.insight_api import InsightRoutes

        class Digests:
            def known_device(self, device):
                return device == 'd'

            def ensure(self, device, limit):
                return 0

            def digests(self, device):
                return [digest(i, speed_limit=SL) for i in range(3)]

        routes = InsightRoutes(type('S', (), {'digests': Digests()})())
        status, body = routes.get('/api/insights/devices/d/signal-trends', {})
        self.assertEqual((status, len(body['items']), body['digests_missing']), (200, 3, 0))
        self.assertEqual(routes.get('/api/insights/devices/x/signal-trends', {})[0], 404)


if __name__ == '__main__':
    unittest.main()
