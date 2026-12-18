"""Mappa della copertura fra i viaggi (WI-169, ADR-0155): celle dai punti privati dei riassunti e rotta `/coverage`."""
import unittest
from types import SimpleNamespace

from backend.assistant.insight_api import InsightRoutes
from backend.trips.coverage_map import build_coverage, cell_key

NOW = 1_800_000_000_000
DAY = 86_400_000
LAT, LON = 40.95, 12.92
M = 1 / 111320.


def digest(trip, start_ms, points):
    return {'trip_id': trip, 'start_ms': start_ms, 'signal_points': {'coverage': points}}


def sig(dx_m, dbm, tech='4G'):
    return {'kind': 'signal', 'lat': LAT, 'lon': LON + dx_m * M * 1.3, 'dbm': dbm, 'tech': tech}


class CoverageMapTest(unittest.TestCase):
    def test_cells_median_trips_and_gaps(self):
        a = digest(1, NOW, [sig(0, -60), sig(10, -70), sig(20, -80), sig(2000, -90, '3G'),
                            {'kind': 'gap', 'reason': 'silence', 'seconds': 30, 'lat': LAT, 'lon': LON + 2000 * M * 1.3,
                             'end_lat': LAT, 'end_lon': LON + 2600 * M * 1.3}])
        b = digest(2, NOW - 40 * DAY, [sig(5, -100)])
        out = build_coverage([a, b, {'trip_id': 3, 'start_ms': NOW}], NOW)
        self.assertEqual((out['trips'], out['gaps_total'], out['range']), (2, 2, 'all'))   # il buco tocca due celle
        first = next(c for c in out['cells'] if c['samples'] >= 3)
        self.assertEqual((first['dbm'], first['trips'], first['tech']), (-75, 2, '4G'))
        self.assertTrue(any(c['dbm'] is None and c['gaps'] == 1 for c in out['cells']))
        self.assertEqual(len(out['bounds']), 2)
        recent = build_coverage([a, b], NOW, '30d')
        self.assertEqual(recent['trips'], 1)
        self.assertEqual(max(c['samples'] for c in recent['cells']), 3)

    def test_empty_and_broken_points(self):
        out = build_coverage([digest(1, NOW, [{'kind': 'signal', 'lat': 'x'}, {'kind': 'gap'}, sig(0, -61)])], NOW)
        self.assertEqual(out['cells_total'], 1)
        empty = build_coverage([], NOW)
        self.assertEqual((empty['cells'], empty['bounds']), ([], None))

    def test_cell_size(self):
        a, b = cell_key(LAT, LON)[:2], cell_key(LAT + 300 * M, LON)[:2]
        self.assertNotEqual(a, b)
        self.assertEqual(cell_key(LAT, LON)[:2], cell_key(LAT + 1 * M, LON + 1 * M)[:2])

    def test_route(self):
        class Digests:
            def known_device(self, d): return d == 'dev'
            def ensure(self, d, n): return 2
            def digests(self, d): return [digest(1, int(__import__('time').time() * 1000), [sig(0, -60)])]
        routes = InsightRoutes(SimpleNamespace(digests=Digests()))
        status, body = routes.get('/api/insights/devices/dev/coverage', {})
        self.assertEqual((status, body['trips'], body['digests_missing'], len(body['cells'])), (200, 1, 2, 1))
        self.assertEqual(routes.get('/api/insights/devices/ghost/coverage', {})[0], 404)
        self.assertEqual(routes.get('/api/insights/devices/dev/coverage/0123456789ab', {})[0], 404)
        with self.assertRaises(ValueError):
            routes.get('/api/insights/devices/dev/coverage', {'range': ['7d']})


if __name__ == '__main__':
    unittest.main()
