"""Usual routes (WI-152) and critical spots (WI-153), ADR-0142."""
import json
import sqlite3
import unittest

from backend.driving.hotspots import brake_points, build_hotspots, maneuver_points, parse_query
from backend.trips.trip_digest import local_time
from backend.trips.usual_routes import build_routes, route_detail, route_id

DAY, HOUR = 86_400_000, 3_600_000
BASE = 1_762_000_000_000  # 2025-11-01, any day: local hours are computed from it
HOME, WORK, GYM = [40.96, 12.92], [41.11, 12.88], [41.05, 12.70]


def trip(n, start, end, day, hour, minutes, fuel=6.0, km=15.0, coverage=100):
    t = BASE + day * DAY
    t += (hour - local_time(t).hour) * HOUR
    return {'trip_id': n, 'start_ms': t, 'route': {'start': list(start), 'end': list(end)}, 'distance_km': km, 'duration_min': minutes,
            'fuel': {'l_per_100km': fuel}, 'maneuvers': {'per_100km': 3}, 'speed_mean_kmh': km / minutes * 60,
            'brake': {'wear_index': 80, 'observed_km': km, 'hard': 1, 'gentle_percent': 50}, 'data': {'coverage_percent': coverage}}


class RouteTests(unittest.TestCase):
    def setUp(self):
        self.digests = [trip(1, HOME, WORK, 0, 8, 25), trip(2, HOME, [41.12, 12.88], 1, 8, 27), trip(3, HOME, WORK, 2, 7, 18),
                        trip(4, HOME, WORK, 3, 7, 19), trip(5, WORK, HOME, 0, 18, 30), trip(6, WORK, HOME, 1, 18, 31),
                        trip(7, HOME, GYM, 2, 20, 12), trip(8, HOME, WORK, 4, 8, 60, coverage=10)]

    def test_groups_adjacent_cells_keeps_direction_and_ignores_single_trips(self):
        r = build_routes(self.digests)
        self.assertEqual([x['trips'] for x in r['routes']], [5, 2])
        self.assertEqual((r['trips_on_routes'], r['other_trips']), (7, 1))
        out, back = r['routes']
        self.assertEqual(out['id'], route_id(HOME, WORK))
        self.assertEqual(out['return_id'], back['id'])
        self.assertEqual(back['return_id'], out['id'])

    def test_best_departure_hour_needs_two_days_per_hour(self):
        out = build_routes(self.digests)['routes'][0]
        self.assertEqual(out['duration_min'], 22.0)   # the low-coverage trip does not feed the median
        self.assertEqual(out['best_time'], {'hour': 7, 'value': 18.5, 'worst_hour': 8, 'worst_value': 26.0, 'gain': 7.5, 'days': 2})
        self.assertIsNone(build_routes(self.digests)['routes'][1]['best_time'])   # one hour only: nothing to choose

    def test_zone_names_and_letters(self):
        zones = [{'id': 4, 'name': 'Casa', 'latitude': 40.9612, 'longitude': 12.9203, 'radius_m': 150}]
        out = build_routes(self.digests, zones)['routes'][0]
        self.assertEqual(out['from'], {'name': 'Casa', 'zone_id': 4})
        self.assertEqual(out['to'], {'name': 'Luogo A', 'zone_id': None})
        self.assertEqual(build_routes(self.digests)['routes'][0]['from']['name'], 'Luogo A')   # the busiest place without a zone

    def test_detail_lists_latest_first_with_deltas(self):
        d = route_detail(self.digests, route_id(HOME, WORK))
        self.assertEqual([t['trip_id'] for t in d['trip_list']], [8, 4, 3, 2, 1])
        self.assertEqual(d['trip_list'][1]['duration_delta_min'], -3.0)
        self.assertFalse(d['trip_list'][0]['usable'])
        self.assertIsNone(route_detail(self.digests, 'f' * 12))

    def test_trips_without_ends_or_too_short_are_left_out(self):
        items = [trip(1, HOME, WORK, 0, 8, 20, km=0.4), trip(2, HOME, WORK, 1, 8, 20, km=0.4), {'trip_id': 3, 'start_ms': BASE}]
        r = build_routes(items)
        self.assertEqual(r['routes'], [])
        self.assertEqual(r['without_route'], 1)


class HotspotTests(unittest.TestCase):
    def maneuvers_db(self, rows):
        c = sqlite3.connect(':memory:')
        c.row_factory = sqlite3.Row
        c.execute('CREATE TABLE maneuvers(id INTEGER PRIMARY KEY, device_id TEXT, boot_id TEXT, primary_type INT, severity INT, projection TEXT)')
        for i, (lat, lon, typ, sev, comps, at, extra) in enumerate(rows, 1):
            pos = {'lat_e7': int(lat * 1e7), 'lon_e7': int(lon * 1e7), 'fix_age_ms': 200, 'hdop_x10': 12, **extra}
            c.execute('INSERT INTO maneuvers VALUES(?,?,?,?,?,?)', (i, 'dev', '7', typ, sev, json.dumps(
                {'start_position': pos, 'components': [{'type': t, 'severity': s} for t, s in comps], 'utc_start_ms': str(at)})))
        return c

    def test_recurring_cell_first_jerk_off_by_default_and_bad_fixes_skipped(self):
        now = BASE + 10 * DAY
        c = self.maneuvers_db([
            (41.10000, 12.90000, 1, 3, [(1, 3)], BASE + 1 * DAY, {}),
            (41.10030, 12.90020, 1, 2, [(1, 2)], BASE + 2 * DAY, {}),
            (41.20000, 12.95000, 3, 3, [(3, 3)], BASE + 2 * DAY, {}),
            (41.30000, 12.99000, 4, 3, [(4, 3)], BASE + 2 * DAY, {}),          # JERK only
            (41.10010, 12.90010, 2, 3, [(2, 3)], BASE + 3 * DAY, {'fix_age_ms': 9000}),   # stale fix
        ])
        pts = maneuver_points(c, 'dev')
        self.assertEqual(len(pts), 4)
        r = build_hotspots(pts, now)
        self.assertEqual((r['total'], r['cells_total'], r['recurring']), (3, 2, 1))
        top = r['cells'][0]
        self.assertEqual((top['count'], top['days'], top['main'], top['max_severity']), (2, 2, 'braking', 3))
        self.assertEqual(sorted(top['maneuver_ids']), [1, 2])
        self.assertEqual(build_hotspots(pts, now, categories=('jerk',))['total'], 1)
        self.assertEqual(build_hotspots(pts, now, min_severity=3)['total'], 2)
        self.assertEqual(build_hotspots(pts, BASE + 400 * DAY, days=30)['total'], 0)

    def test_brake_points_join_the_same_grid(self):
        digests = [{'trip_id': 9, 'start_ms': BASE + DAY, 'brake_points': [{'lat': 41.1, 'lon': 12.9, 'peak_bar': 45, 'speed_kmh': 50}]},
                   {'trip_id': 10, 'start_ms': BASE + 3 * DAY, 'brake_points': [{'lat': 41.1001, 'lon': 12.9001, 'peak_bar': 28, 'speed_kmh': 40}]},
                   {'trip_id': 11, 'start_ms': BASE}]
        r = build_hotspots(brake_points(digests), BASE + 5 * DAY)
        self.assertEqual(r['cells'][0]['by_category'], {'hard_brake': 2})
        self.assertEqual(r['cells'][0]['trip_ids'], [9, 10])
        self.assertTrue(r['cells'][0]['recurring'])

    def test_query_validation(self):
        self.assertEqual(parse_query({}), (90, ('braking', 'acceleration', 'steering', 'hard_brake'), 1))
        self.assertEqual(parse_query({'range': ['all'], 'categories': ['jerk'], 'min_severity': ['3']}), (None, ('jerk',), 3))
        for bad in ({'range': ['2d']}, {'categories': ['x']}, {'min_severity': ['4']}, {'min_severity': ['a']}):
            with self.assertRaises(ValueError):
                parse_query(bad)


if __name__ == '__main__':
    unittest.main()
