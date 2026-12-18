"""Fantasma del replay (WI-171, ADR-0157): candidati dello stesso percorso e traccia GPS leggera con tempo e distanza cumulata."""
import contextlib
import json
import tempfile
import unittest
from pathlib import Path

from backend.trips import signals as trip_signals
from backend.core.storage import TelemetryStorage
from backend.ingest.service import IngestionService
from backend.trips.ghost import MAX_POINTS, build_track, candidates, decimate, segment_fixes, similar_trips
from backend.trips.trip_api import TripRoutes
from backend.trips.trip_digest import SCHEMA_VERSION, similar_routes

S = 1_000_000   # un secondo in µs
NOW = 1_800_000_000_000
HOME, WORK, ELSEWHERE = [41.10, 12.80], [41.20, 12.90], [40.50, 16.20]


def digest(n, start=HOME, end=WORK, minutes=20.0, km=12.0, fuel=6.0, coverage=100, at=NOW):
    return {'trip_id': n, 'start_ms': at + n * 3_600_000, 'route': {'start': list(start), 'end': list(end)}, 'distance_km': km, 'duration_min': minutes,
            'fuel': {'l_per_100km': fuel, 'liters': fuel * km / 100}, 'data': {'coverage_percent': coverage}}


class CandidatesTest(unittest.TestCase):
    def test_same_ends_other_trips_fastest_and_thriftiest(self):
        here = digest(1)
        others = [digest(2, minutes=18, fuel=6.5), digest(3, minutes=22, fuel=5.1), digest(4, minutes=17, fuel=4.0, coverage=20),
                  digest(5, start=ELSEWHERE), digest(6, end=ELSEWHERE), digest(7, km=30), digest(8, km=0.4, minutes=2)]
        found = candidates(here, [here] + others)
        self.assertEqual([i['trip_id'] for i in found['items']], [4, 3, 2], 'the latest first; other ends, other lengths and very short trips are left out')
        self.assertEqual(found['fastest_id'], 2, 'a trip with little CAN coverage is listed but does not win')
        self.assertEqual(found['thriftiest_id'], 3)
        self.assertEqual(found['this']['trip_id'], 1)
        self.assertFalse(found['items'][0]['usable'])

    def test_nothing_to_compare_with(self):
        here = digest(1)
        self.assertEqual(candidates(here, [here])['items'], [])
        self.assertIsNone(candidates(here, [here])['fastest_id'])
        no_route = {**digest(2), 'route': None}
        self.assertEqual(candidates(no_route, [no_route, digest(3)])['items'], [])

    def test_all_poorly_covered_still_has_a_fastest_but_no_thriftiest(self):
        here = digest(1)
        found = candidates(here, [here, digest(2, minutes=18, coverage=10), digest(3, minutes=19, coverage=30)])
        self.assertEqual((found['fastest_id'], found['thriftiest_id']), (2, None))

    def test_same_rule_as_the_assistant(self):
        here = digest(1)
        self.assertEqual([d['trip_id'] for d in similar_trips(here, [here, digest(2), digest(3, start=ELSEWHERE)])], [2])
        self.assertEqual(similar_routes(here, [here, digest(2, minutes=30)])['viaggi_simili'], len(similar_trips(here, [here, digest(2, minutes=30)])))


class TrackTest(unittest.TestCase):
    def test_fix_rules_match_the_heat_map(self):
        rows = [(str(1 * S), 41.0, 16.0, str(1 * S)), (str(2 * S), 41.5, 12.5, str(1 * S)), (str(3 * S), 41.9, 12.9, str(-2 * S)),
                (str(4 * S), 41.0002, 16.0, str(4 * S)), (str(30 * S), 41.0004, 16.0, str(30 * S)), (str(9 * S), 41.0003, 16.0, str(9 * S))]
        fixes = list(segment_fixes(rows, 0, 20 * S))
        self.assertEqual([f[0] for f in fixes], [1 * S, 4 * S, 9 * S])
        self.assertEqual([f[3] for f in fixes], [True, False, True])

    def test_distance_is_cumulative_and_gaps_start_a_new_line(self):
        a = [(1 * S, 41.0000, 16.0, True), (2 * S, 41.0001, 16.0, False), (9 * S, 41.0003, 16.0, True)]
        points = build_track([(0, a)])
        self.assertEqual([p[0] for p in points], [1000, 2000, 9000])
        self.assertEqual([p[4] for p in points], [1, 0, 1])
        self.assertEqual(points[0][3], 0)
        self.assertAlmostEqual(points[1][3], 11, delta=1)
        self.assertAlmostEqual(points[2][3], 33, delta=1)

    def test_a_receiver_jump_does_not_add_distance(self):
        a = [(1 * S, 41.0, 16.0, True), (2 * S, 41.0001, 16.0, False), (3 * S, 41.1, 16.0, False), (4 * S, 41.1001, 16.0, False)]
        points = build_track([(0, a)])
        self.assertEqual([p[4] for p in points], [1, 0, 1, 0])
        self.assertLess(points[-1][3], 30)

    def test_second_boot_continues_on_the_trip_clock(self):
        points = build_track([(0, [(1 * S, 41.0, 16.0, True)]), (60_000, [(1 * S, 41.0003, 16.0, True)])])
        self.assertEqual([p[0] for p in points], [1000, 61000])
        self.assertGreater(points[1][3], 30)

    def test_decimation_is_bounded_and_keeps_ends_and_breaks(self):
        points = [[i * 1000, 41.0 + i * 1e-5, 16.0, i, 1 if i == 3000 else 0] for i in range(6000)]
        points[0][4] = 1
        out = decimate(points)
        self.assertLessEqual(len(out), MAX_POINTS + 10)
        self.assertIs(out[0], points[0])
        self.assertIs(out[-1], points[-1])
        self.assertIn(points[2999], out)
        self.assertIn(points[3000], out)
        self.assertEqual(decimate(points[:50]), points[:50])


class ApiTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.storage = TelemetryStorage(Path(self.dir.name) / 't.sqlite3')
        self.service = IngestionService(self.storage)
        self.routes = TripRoutes(self.service)
        self.sql('PRAGMA foreign_keys=OFF')
        self.sql("INSERT INTO devices(device_id,last_message_id,last_boot_id,last_sequence_number,last_seen_ms) VALUES('dev',1,'1',1,?)", NOW)

    def tearDown(self):
        self.storage.close()
        self.dir.cleanup()

    def sql(self, query, *args):
        with self.storage._lock, self.storage.connection:
            return self.storage.connection.execute(query, args)

    def add_trip(self, minutes=20.0, km=12.0, fuel=6.0, seconds=30, with_gps=True, start=HOME, end=WORK):
        trip = self.sql("INSERT INTO physical_trips(device_id,state,capture_status,created_at_ms) VALUES('dev','COMPLETED','observed',?)", NOW + len(self.ids()) * 1000).lastrowid
        first = trip * 100_000_000
        self.sql("INSERT INTO physical_trip_segments(trip_id,device_id,boot_id,start_us,end_us,origin) VALUES(?,'dev','1',?,?,'automatic')",
                 trip, str(first), str(first + seconds * S))
        for i in range(seconds):
            at = first + i * S
            self.sql('INSERT INTO driving_trip_observations(message_id,device_id,boot_id,legacy_trip_number,acquired_us,speed,latitude,longitude,gps_acquired_us) '
                     "VALUES(?,'dev','1',1,?,36,?,?,?)", trip * 1000 + i, str(at), 41.1 + i / 10000 if with_gps else None, 12.8 if with_gps else None, str(at) if with_gps else None)
        version = self.storage.connection.execute('SELECT boundary_version FROM physical_trips WHERE id=?', (trip,)).fetchone()[0]
        d = {**digest(trip, start=start, end=end, minutes=minutes, km=km, fuel=fuel), 'device_id': 'dev', 'schema': SCHEMA_VERSION,
             'signal_versions': trip_signals.versions()}   # riassunto «attuale»: ensure non lo ricostruisce (WI-163)
        self.sql('INSERT INTO trip_digests(trip_id,device_id,boundary_version,schema_version,built_at_ms,digest) VALUES(?,?,?,?,?,?)',
                 trip, 'dev', version, SCHEMA_VERSION, NOW, json.dumps(d))
        return trip

    def ids(self):
        return [r[0] for r in self.storage.connection.execute('SELECT id FROM physical_trips')]

    def get(self, trip, kind, device='dev'):
        return self.routes.get(f'/driving/devices/{device}/trips/{trip}/{kind}', {})

    def test_candidates_endpoint(self):
        a, b, c = self.add_trip(minutes=21, fuel=6.0), self.add_trip(minutes=18, fuel=6.4), self.add_trip(minutes=25, fuel=5.0)
        other = self.add_trip(start=ELSEWHERE)
        status, body = self.get(a, 'ghosts')
        self.assertEqual(status, 200)
        self.assertTrue(body['route'])
        self.assertEqual(sorted(i['trip_id'] for i in body['items']), [b, c])
        self.assertNotIn(a, [i['trip_id'] for i in body['items']])
        self.assertNotIn(other, [i['trip_id'] for i in body['items']])
        self.assertEqual((body['fastest_id'], body['thriftiest_id']), (b, c))
        self.assertEqual(self.get(other, 'ghosts')[1]['items'], [])
        self.assertEqual(self.get(a, 'ghosts', device='nope')[0], 404)

    def test_track_endpoint_is_light_and_relative_to_the_trip_start(self):
        trip = self.add_trip(seconds=40)
        status, body = self.get(trip, 'ghost-track')
        self.assertEqual(status, 200)
        points = body['points']
        self.assertEqual(len(points), 40)
        self.assertEqual([p[0] for p in points[:3]], [0, 1000, 2000])
        self.assertEqual(points[0][4], 1)
        self.assertEqual(points[-1][3], body['distance_m'])
        self.assertAlmostEqual(body['distance_m'], 39 * 11.13, delta=15)
        self.assertEqual(body['fields'][0], 't_ms')
        self.assertFalse(body['sampled'])
        self.assertLess(len(json.dumps(body)), 8000)
        self.assertGreater(body['duration_ms'], 0)

    def test_track_without_gps_is_empty_and_unknown_trip_is_an_error(self):
        trip = self.add_trip(with_gps=False)
        status, body = self.get(trip, 'ghost-track')
        self.assertEqual((status, body['points'], body['distance_m']), (200, [], 0))
        with self.assertRaises(ValueError):
            self.get(99999, 'ghost-track')

    def test_the_tracks_never_read_can_frames(self):
        trip = self.add_trip()
        seen = []
        real = self.storage.reader

        @contextlib.contextmanager
        def traced():
            with real() as conn:
                conn.set_trace_callback(seen.append)
                try:
                    yield conn
                finally:
                    conn.set_trace_callback(None)
        self.storage.reader = traced
        self.get(trip, 'ghost-track')
        joined = ' '.join(seen).lower()
        self.assertIn('driving_trip_observations', joined)
        for table in ('can_frames', 'measurements', 'raw_frames'):
            self.assertNotIn(f'from {table}', joined)


if __name__ == '__main__':
    unittest.main()
