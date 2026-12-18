"""Mappa di calore dei percorsi (WI-162, ADR-0148): tracce GPS osservate, mai linee sui buchi, semplificate e limitate."""
import tempfile
import unittest
from pathlib import Path

from backend.assistant.insight_api import InsightRoutes
from backend.core.storage import TelemetryStorage
from backend.ingest.service import IngestionService
from backend.trips.heatmap import MAX_POINTS, bounds, parse_range, segment_paths, simplify, within_budget

NOW = 1_800_000_000_000
S = 1_000_000   # un secondo in µs


def row(t_s, lat, lon, fix_s=None):
    """(acquired_us, lat, lon, gps_acquired_us) con il fix fresco di default."""
    return (str(int(t_s * S)), lat, lon, None if fix_s is False else str(int((t_s if fix_s is None else fix_s) * S)))


class PathTest(unittest.TestCase):
    def test_a_gap_without_fix_starts_a_new_line(self):
        rows = [row(1, 41.0, 16.0), row(2, 41.0001, 16.0), row(9, 41.0002, 16.0), row(10, 41.0003, 16.0)]
        self.assertEqual([len(p) for p in segment_paths(rows, 0, 20 * S)], [2, 2])

    def test_stale_repeated_and_outside_fixes_are_dropped(self):
        rows = [row(1, 41.0, 16.0),
                row(2, 41.5, 12.5, fix_s=1),            # the same fix again
                row(3, 41.9, 12.9, fix_s=-2),           # a fix 5 s old
                row(3.5, 41.8, 12.8, fix_s=False),      # no fix
                row(4, 41.0002, 16.0),
                row(30, 41.0004, 16.0)]                 # outside the segment
        self.assertEqual(segment_paths(rows, 0, 20 * S), [[[41.0, 16.0], [41.0002, 16.0]]])

    def test_an_impossible_jump_is_not_drawn(self):
        rows = [row(1, 41.0, 16.0), row(2, 41.0002, 16.0), row(3, 41.1, 16.0), row(4, 41.1002, 16.0)]   # 11 km in a second
        self.assertEqual([len(p) for p in segment_paths(rows, 0, 20 * S)], [2, 2])

    def test_simplify_keeps_the_ends_and_the_corners(self):
        straight = [[41.0 + i / 10000, 16.0] for i in range(50)]
        self.assertEqual(simplify(straight), [straight[0], straight[-1]])
        corner = straight + [[41.0049, 16.0 + i / 10000] for i in range(1, 50)]
        self.assertEqual(len(simplify(corner)), 3)

    def test_the_points_stay_within_the_budget(self):
        tracks = [[[[41.0 + i / 1e5, 16.0] for i in range(1000)]] for _ in range(100)]
        limited = within_budget(tracks, 5000)
        self.assertLessEqual(sum(len(p) for t in limited for p in t), 5000)
        self.assertTrue(all(p[0] == [41.0, 16.0] for t in limited for p in t))
        self.assertEqual(bounds([[[[1, 2], [3, 4]]]]), [[1, 2], [3, 4]])
        self.assertEqual(MAX_POINTS, 60_000)

    def test_range(self):
        self.assertEqual(parse_range({}), 'all')
        self.assertEqual(parse_range({'range': ['90d']}), '90d')
        with self.assertRaises(ValueError):
            parse_range({'range': ['7d']})


class RouteTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.storage = TelemetryStorage(Path(self.dir.name) / 't.sqlite3')
        self.service = IngestionService(self.storage)
        self.routes = InsightRoutes(self.service)
        self.sql('PRAGMA foreign_keys=OFF')
        self.sql("INSERT INTO devices(device_id,last_message_id,last_boot_id,last_sequence_number,last_seen_ms) VALUES('dev',1,'1',1,?)", NOW)

    def tearDown(self):
        self.storage.close()
        self.dir.cleanup()

    def sql(self, query, *args):
        with self.storage._lock, self.storage.connection:
            return self.storage.connection.execute(query, args)

    def add_trip(self, created_ms=NOW, points=6, state='COMPLETED'):
        trip = self.sql("INSERT INTO physical_trips(device_id,state,capture_status,created_at_ms) VALUES('dev',?,'observed',?)", state, created_ms).lastrowid
        start = trip * 100_000_000
        self.sql("INSERT INTO physical_trip_segments(trip_id,device_id,boot_id,start_us,end_us,origin) VALUES(?,'dev','1',?,?,'automatic')",
                 trip, str(start), str(start + points * S))
        for i in range(points):
            at = start + i * S
            self.sql('INSERT INTO driving_trip_observations(message_id,device_id,boot_id,legacy_trip_number,acquired_us,speed,latitude,longitude,gps_acquired_us) '
                     "VALUES(?,'dev','1',1,?,36,?,?,?)", trip * 1000 + i, str(at), 41.1 + i / 10000, 12.8 + (i % 2) / 10000, str(at))
        return trip

    def get(self, path='/api/insights/devices/dev/heatmap', **query):
        return self.routes.get(path, {k: [v] for k, v in query.items()})

    def test_tracks_of_completed_trips_with_range_and_cache(self):
        old = self.add_trip(created_ms=1_000)          # long ago: only in «all»
        new = self.add_trip(created_ms=self.service_now())
        self.add_trip(state='ACTIVE')
        status, body = self.get()
        self.assertEqual(status, 200)
        self.assertEqual((body['trips'], body['trips_total'], body['tracks_missing']), (2, 2, 0))
        self.assertGreater(body['points'], 0)
        self.assertEqual(len(body['bounds']), 2)
        status, body = self.get(range='30d')
        self.assertEqual((body['trips_total'], body['range']), (1, '30d'))
        heat = self.service.heatmap
        before = heat._cache[new][0]
        self.sql('UPDATE physical_trips SET boundary_version=boundary_version+1 WHERE id=?', new)   # trip edited: rebuilt
        self.get()
        self.assertNotEqual(heat._cache[new][0], before)
        self.assertIn(old, heat._cache)

    def service_now(self):
        import time
        return time.time_ns() // 1_000_000

    def test_errors(self):
        self.assertEqual(self.get('/api/insights/devices/ghost/heatmap')[0], 404)
        with self.assertRaises(ValueError):
            self.get(range='7d')
        self.assertEqual(self.get('/api/insights/devices/dev/heatmap/0123456789ab')[0], 404)


if __name__ == '__main__':
    unittest.main()
