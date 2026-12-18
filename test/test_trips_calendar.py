import json
import unittest

from backend.core.storage import TelemetryStorage
from backend.ingest.service import IngestionService
from backend.trips.calendar_api import CalendarRoutes, calendar
from backend.trips.trip_digest import SCHEMA as DIGEST_SCHEMA, local_time

DAY = 86_400_000
NOW = 1_795_000_000_000   # 2026-11-18, mezzogiorno circa


class CalendarTest(unittest.TestCase):
    def setUp(self):
        self.storage = TelemetryStorage(':memory:')
        IngestionService(self.storage)   # crea le tabelle dei viaggi
        self.c = self.storage.connection
        self.c.execute('PRAGMA foreign_keys=OFF')
        self.c.executescript(DIGEST_SCHEMA)

    def tearDown(self):
        self.storage.close()

    def trip(self, start, state='COMPLETED', digest=None, name=None, device='dev'):
        with self.storage._lock, self.c:
            tid = self.c.execute("INSERT INTO physical_trips(device_id,state,capture_status,name,created_at_ms) VALUES(?,?,'observed',?,?)",
                                 (device, state, name, start)).lastrowid
            if digest is not None:
                self.c.execute("INSERT INTO trip_digests(trip_id,device_id,boundary_version,schema_version,built_at_ms,digest) VALUES(?,?,1,4,0,?)",
                               (tid, device, json.dumps(digest)))
        return tid

    def test_lists_completed_trips_with_local_day_and_hour(self):
        a = self.trip(NOW - 3 * DAY, digest={'distance_km': 12.5, 'duration_min': 20.0}, name='Ufficio')
        b = self.trip(NOW - 2 * DAY, digest=None)                 # senza riassunto: conta lo stesso come viaggio
        self.trip(NOW - DAY, state='IN_PROGRESS')                  # in corso: escluso
        self.trip(NOW - 400 * DAY, digest={'distance_km': 5, 'duration_min': 5})   # fuori finestra
        self.trip(NOW - DAY, device='altro')                       # altro dispositivo
        result = calendar(self.storage, 'dev', 365, now=NOW)
        self.assertEqual([t['trip_id'] for t in result['trips']], [a, b])
        first = result['trips'][0]
        local = local_time(NOW - 3 * DAY)
        self.assertEqual((first['day'], first['hour'], first['weekday']), (local.date().isoformat(), local.hour, local.weekday()))
        self.assertEqual((first['km'], first['minutes'], first['title']), (12.5, 20.0, 'Ufficio'))
        self.assertEqual((result['trips'][1]['km'], result['digests_missing']), (None, 1))

    def test_merged_and_removed_trips_are_hidden(self):
        keep = self.trip(NOW - DAY, digest={'distance_km': 1, 'duration_min': 1})
        merged = self.trip(NOW - 2 * DAY)
        removed = self.trip(NOW - 3 * DAY)
        with self.storage._lock, self.c:
            self.c.execute("INSERT INTO physical_trip_merges(source_trip_id,target_trip_id,created_at_ms) VALUES(?,?,0)", (merged, keep))
            self.c.execute("INSERT INTO physical_trip_management(trip_id,status,updated_at_ms) VALUES(?,'removed',0)", (removed,))
        ids = [t['trip_id'] for t in calendar(self.storage, 'dev', 365, now=NOW)['trips']]
        self.assertEqual(ids, [keep])

    def test_route_validates_device_and_days(self):
        self.trip(NOW - DAY, digest={'distance_km': 1, 'duration_min': 1})
        digests = type('D', (), {'storage': self.storage, 'known_device': staticmethod(lambda d: d == 'dev')})()
        service = type('S', (), {'digests': digests, 'costs': type('C', (), {'default_device': staticmethod(lambda: 'dev')})()})()
        routes = CalendarRoutes(service)
        self.assertTrue(routes.matches('/api/trips/calendar'))
        self.assertFalse(routes.matches('/api/trips'))
        self.assertEqual(routes.get('/api/trips/calendar', {'device': ['altro']})[0], 404)
        self.assertEqual(routes.get('/api/trips/calendar', {'days': ['x']})[0], 400)
        status, body = routes.get('/api/trips/calendar', {'days': ['99999']})
        self.assertEqual((status, body['days'], body['device_id']), (200, 800, 'dev'))


if __name__ == '__main__':
    unittest.main()
