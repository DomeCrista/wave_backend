"""Zone (WI-150, ADR-0141): passaggi confermati, margine d'uscita, prima volta in silenzio, stato che resta, API."""
import json
import math
import tempfile
import threading
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest import mock
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from backend.web.api import make_handler
from backend.generated import telemetry_pb2 as pb
from backend.notify.geofence import MAX_EVENTS, MAX_ZONES, GeofenceService, distance_m, exit_margin_m, is_inside
from backend.ingest.service import IngestionService
from backend.core.storage import TelemetryStorage
from test_notifications import v5

NOW = 1_800_000_000_000
LAT, LON = 41.1, 12.8
NORTH_M = 111_195   # metri per grado di latitudine (sfera di 6371 km)


class Base(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.path = Path(self.dir.name) / 't.sqlite3'
        self.storage = TelemetryStorage(self.path)
        self.service = IngestionService(self.storage)
        self.zones = self.service.geofences
        self.sequence = 0

    def tearDown(self):
        self.storage.close()
        self.dir.cleanup()

    def zone(self, **kw):
        return self.zones.create({'name': 'Casa', 'latitude': LAT, 'longitude': LON, 'radius_m': 200, **kw})

    def fix(self, metres, *, boot=77, device='dev-1', **gps):
        """Un messaggio vero, con l'auto a `metres` a nord del centro, un secondo dopo il precedente."""
        self.sequence += 1
        uptime = 60_000 + self.sequence * 1000
        e = v5(self.sequence, uptime=uptime, device=device)
        e.boot_id = boot
        g = e.gps
        g.latitude, g.longitude, g.fix_valid, g.age_ms = LAT + metres / NORTH_M, LON, True, 200
        g.fix_uptime_ms, g.hdop, g.hdop_valid, g.fix_mode, g.fix_mode_valid, g.sats_total, g.sats_total_valid = uptime - 200, 1.0, True, 3, True, 9, True
        for k, value in gps.items():
            setattr(g, k, value)
        result = self.service.ingest_hex_details(e.SerializeToString().hex(), received_at_ms=NOW + self.sequence * 1000)
        self.assertEqual(result.result['status'], 'accepted')

    def drive(self, *metres, **kw):
        for m in metres:
            self.fix(m, **kw)

    def kinds(self):
        return [e['kind'] for e in reversed(self.zones.list()['events'])]

    def notes(self):
        with self.storage._lock:
            return [dict(r) for r in self.storage.connection.execute('SELECT rule_name,message,metric FROM notifications ORDER BY id')]


class GeometryTest(unittest.TestCase):
    def test_distance_and_margin(self):
        self.assertAlmostEqual(distance_m(LAT, LON, LAT + 1000 / NORTH_M, LON), 1000, delta=1)
        self.assertAlmostEqual(distance_m(LAT, LON, LAT, LON + 1000 / NORTH_M / math.cos(math.radians(LAT))), 1000, delta=1)
        self.assertEqual([exit_margin_m(r) for r in (100, 400, 20_000)], [30, 60, 150])
        self.assertEqual([is_inside(d, 200, was) for d, was in ((200, False), (201, False), (230, True), (231, True))], [True, False, True, False])


class EvaluationTest(Base):
    def test_arrival_and_departure_notify_once_each(self):
        self.zone()
        self.drive(900, 800, 150, 100, 50, 60, 500, 600, 700)
        self.assertEqual(self.kinds(), ['enter', 'exit'])
        notes = self.notes()
        self.assertEqual([n['rule_name'] for n in notes], ['Arrivo: Casa', 'Partenza: Casa'])
        self.assertEqual([n['metric'] for n in notes], ['system.geofence_enter', 'system.geofence_exit'])
        self.assertIn('«Casa»', notes[0]['message'])
        event = self.zones.list()['events'][1]
        self.assertEqual((event['zone_name'], event['device_id']), ('Casa', 'dev-1'))
        self.assertAlmostEqual(distance_m(LAT, LON, event['latitude'], event['longitude']), 100, delta=3)   # la seconda conferma

    def test_one_stray_fix_or_the_border_never_notifies(self):
        self.zone()
        self.drive(900, 900, 50, 900, 50, 900, 900)
        self.drive(150, 150)                                # entra
        self.drive(205, 195, 225, 210, 190, 229, 180)       # balla sul bordo, dentro il margine
        self.drive(400, 150, 400, 150)                      # un fix solo fuori non basta
        self.assertEqual(self.kinds(), ['enter'])

    def test_first_time_is_silent_inside_and_outside(self):
        self.zone()
        self.zone(name='Lavoro', latitude=45.0)
        self.drive(10, 10, 10)
        listed = {z['name']: z['states'] for z in self.zones.list()['items']}
        self.assertEqual((listed['Casa'][0]['inside'], listed['Casa'][0]['since_ms'], listed['Lavoro'][0]['inside']), (True, None, False))
        self.assertEqual((self.kinds(), self.notes()), ([], []))
        self.drive(900, 900)                                # poi parte davvero: durata della sosta sconosciuta
        self.assertEqual(self.kinds(), ['exit'])
        self.assertEqual(self.notes()[0]['message'], "L'auto ha lasciato «Casa».")

    def test_the_stay_is_told_when_known(self):
        self.zone()
        self.drive(900, 900, 50, 50)
        self.sequence += 2 * 3600                           # due ore ferma
        self.drive(900, 900)
        self.assertEqual(self.notes()[1]['message'], "L'auto ha lasciato «Casa» dopo 2 h 00 min.")

    def test_state_survives_a_restart_and_a_new_boot(self):
        self.zone()
        self.drive(900, 900, 50, 50)
        self.service = IngestionService(self.storage)       # riavvio del backend
        self.zones = self.service.geofences
        self.drive(900, 900, boot=78)                       # e dell'ESP, il mattino dopo
        self.assertEqual(self.kinds(), ['enter', 'exit'])

    def test_unreliable_fixes_say_nothing(self):
        self.zone()
        self.drive(900, 900)
        for bad in ({'fix_valid': False}, {'stale': True}, {'age_ms': 5000}, {'hdop': 9.0}, {'latitude': 0, 'longitude': 0}):
            self.drive(10, 10, 10, **bad)
        self.assertEqual(self.kinds(), [])

    def test_the_same_fix_repeated_counts_once(self):
        self.zone()
        self.drive(900, 900)
        self.drive(10, 10, 10, fix_uptime_ms=62_500)
        self.assertEqual(self.kinds(), [])
        self.drive(10)
        self.assertEqual(self.kinds(), ['enter'])

    def test_zone_switches_and_global_settings(self):
        self.zone(notify_enter=False)
        self.drive(900, 900, 50, 50, 900, 900)
        self.assertEqual([n['rule_name'] for n in self.notes()], ['Partenza: Casa'])
        self.assertEqual(self.kinds(), ['enter', 'exit'])   # la cronologia li tiene comunque
        self.service.system_events.update_setting('geofence_exit', {'enabled': False})
        self.drive(50, 50, 900, 900)
        self.assertEqual(len(self.notes()), 1)

    def test_moving_disabling_or_deleting_a_zone(self):
        zone = self.zone()
        self.drive(900, 900, 50, 50)
        self.zones.update(zone['id'], {'name': 'Casa mia'})             # solo il nome: lo stato resta
        self.assertTrue(self.zones.list()['items'][0]['states'])
        self.zones.update(zone['id'], {'latitude': LAT + .05})          # spostata: si riparte in silenzio
        self.assertEqual(self.zones.list()['items'][0]['states'], [])
        self.drive(50, 50)
        self.assertEqual(self.kinds(), ['enter'])
        self.zones.update(zone['id'], {'latitude': LAT, 'enabled': False})
        self.drive(50, 50, 900, 900)
        self.assertEqual(self.kinds(), ['enter'])
        self.zones.update(zone['id'], {'enabled': True})
        self.drive(50, 50)                                              # riattivata con l'auto dentro: silenzio
        self.assertEqual(self.kinds(), ['enter'])
        self.assertTrue(self.zones.delete(zone['id']))
        self.assertFalse(self.zones.delete(zone['id']))
        self.drive(900, 900)
        self.assertEqual(self.kinds(), ['enter'])                       # la cronologia resta, niente di nuovo

    def test_two_cars_do_not_mix(self):
        self.zone()
        self.drive(900, 900, device='dev-a')
        self.drive(50, 50, device='dev-b')
        self.drive(50, 50, device='dev-a')
        self.assertEqual([(e['device_id'], e['kind']) for e in self.zones.list()['events']], [('dev-a', 'enter')])
        self.assertEqual(self.zones.list('dev-b')['events'], [])

    def test_evaluation_never_breaks_ingestion(self):
        self.zone()
        with mock.patch.object(GeofenceService, '_evaluate', side_effect=RuntimeError('x')), self.assertLogs('backend.notify.geofence', 'ERROR'):
            self.fix(10)

    def test_events_are_bounded(self):
        self.zone()
        self.drive(900, 900, 50, 50)
        with self.storage._lock, self.storage.connection:
            self.storage.connection.execute("UPDATE geofence_events SET id=1")
            self.storage.connection.execute('UPDATE sqlite_sequence SET seq=? WHERE name=?', (MAX_EVENTS, 'geofence_events'))
        self.drive(900, 900)
        self.assertEqual(self.kinds(), ['exit'])

    def test_last_position(self):
        self.assertIsNone(self.zones.last_position('dev-1'))
        self.fix(0)
        self.assertAlmostEqual(self.zones.last_position('dev-1')['latitude'], LAT, places=4)
        self.assertIsNone(self.zones.last_position('altro'))


class ApiTest(Base):
    def setUp(self):
        super().setUp()
        self.server = ThreadingHTTPServer(('127.0.0.1', 0), make_handler(self.service, require_login=False))
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.base = f'http://127.0.0.1:{self.server.server_address[1]}/api/geofences'

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        super().tearDown()

    def call(self, path='', body=None, method=None):
        request = Request(self.base + path, data=None if body is None else json.dumps(body).encode(), method=method)
        try:
            with urlopen(request) as response:
                return response.status, json.load(response)
        except HTTPError as error:
            with error:
                return error.code, json.load(error)

    def test_create_list_update_delete(self):
        body = {'name': '  Casa ', 'latitude': LAT, 'longitude': LON, 'radius_m': 250}
        status, created = self.call(body=body)
        self.assertEqual((status, created['item']['name'], created['item']['notify_exit']), (201, 'Casa', True))
        zone = created['item']['id']
        status, listed = self.call()
        self.assertEqual((status, len(listed['items']), listed['car'], listed['limits']['radius_m']), (200, 1, None, [100, 20000]))
        status, item = self.call(f'/{zone}', {'radius_m': 400, 'notify_enter': False}, 'PATCH')
        self.assertEqual((status, item['item']['radius_m'], item['item']['notify_enter']), (200, 400, False))
        self.assertEqual(self.call(f'/{zone}', method='DELETE')[0], 200)
        for path, body, method in ((f'/{zone}', None, 'DELETE'), (f'/{zone}', {'name': 'x'}, 'PATCH'), ('/abc', {'name': 'x'}, 'PATCH'), ('/1/2', None, None), ('/x', {}, 'POST')):
            self.assertEqual(self.call(path, body, method)[0], 404, path)

    def test_invalid_zones(self):
        good = {'name': 'Casa', 'latitude': LAT, 'longitude': LON, 'radius_m': 250}
        for bad in ({'name': ''}, {'name': 'x' * 61}, {'name': 'a\nb'}, {'name': 3}, {'latitude': 91}, {'longitude': True}, {'radius_m': 99}, {'radius_m': 20_001},
                    {'radius_m': '250'}, {'enabled': 1}, {'id': 5}):
            status, error = self.call(body={**good, **bad})
            self.assertEqual((status, error['error']), (400, 'invalid_geofence'), bad)
        self.assertEqual(self.call(body=[])[0], 400)
        self.assertEqual(self.call('?limit=abc')[0], 400)
        for i in range(MAX_ZONES):
            self.zones.create({**good, 'name': f'z{i}'})
        self.assertEqual(self.call(body=good)[0], 400)

    def test_login_is_required(self):
        server = ThreadingHTTPServer(('127.0.0.1', 0), make_handler(self.service))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            self.base = f'http://127.0.0.1:{server.server_address[1]}/api/geofences'
            for body, method in ((None, None), ({}, 'POST'), ({}, 'PATCH'), (None, 'DELETE')):
                self.assertEqual(self.call('' if method in (None, 'POST') else '/1', body, method)[0], 401)
        finally:
            server.shutdown()
            server.server_close()


if __name__ == '__main__':
    unittest.main()
