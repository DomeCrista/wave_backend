import json
import unittest
from pathlib import Path

from backend.web.api import STATIC_FILES
from backend.live.app_api import AppRoutes
from test_system_events import NOW, Fixture

STATIC = Path(__file__).resolve().parents[1] / 'backend' / 'static'


class FakeDigests:
    def __init__(self, fuel=None, fail=False):
        self.fuel, self.fail = fuel, fail

    def known_device(self, device):
        return device == 'dev'

    def latest_fuel(self, device, now):
        if self.fail:
            raise RuntimeError('boom')
        return self.fuel


class AppCarTest(Fixture):
    def routes(self, fuel=None, fail=False):
        with self.storage._lock, self.storage.connection:
            self.storage.connection.execute("INSERT OR REPLACE INTO devices(device_id,last_message_id,last_boot_id,last_sequence_number,last_seen_ms) VALUES('dev',1,1,0,?)",
                                            (NOW - 30_000,))
        service = type('S', (), {'storage': self.storage, 'digests': FakeDigests(fuel, fail), 'system_events': self.events})()
        return AppRoutes(service, clock=lambda: NOW)

    def test_parked_car_with_position_and_fuel(self):
        trip = self.add_trip('COMPLETED', gps=((41.1, 12.8), (41.2, 12.9)))
        status, body = self.routes(fuel={'percent': 62, 'litres': 27.3, 'range_km': 410}).get('/api/app/car', {})
        self.assertEqual(status, 200)
        self.assertEqual((body['device_id'], body['online'], body['driving'], body['age_ms']), ('dev', True, False, 30_000))
        self.assertEqual(body['parking'], {'latitude': 41.2, 'longitude': 12.9, 'trip_id': trip})
        self.assertEqual(body['fuel']['range_km'], 410)
        json.dumps(body)

    def test_driving_car_has_no_parking(self):
        self.add_trip('COMPLETED')
        self.add_trip('IN_PROGRESS')
        body = self.routes().get('/api/app/car', {})[1]
        self.assertTrue(body['driving'])
        self.assertIsNone(body['parking'])
        self.assertEqual(body['trip']['state'], 'IN_PROGRESS')

    def test_fuel_errors_do_not_break_the_screen(self):
        body = self.routes(fail=True).get('/api/app/car', {})[1]
        self.assertIsNone(body['fuel'])
        self.assertIsNone(body['trip'])

    def test_unknown_device_and_path(self):
        routes = self.routes()
        self.assertEqual(routes.get('/api/app/car', {'device': ['nope']})[0], 404)
        self.assertEqual(routes.get('/api/app/other', {})[0], 404)


class FakeWeather:
    def __init__(self, result=None, fail=False):
        self.result, self.fail, self.calls = result, fail, []

    def current(self, latitude, longitude):
        self.calls.append((latitude, longitude))
        if self.fail:
            raise RuntimeError('boom')
        return self.result

    def at(self, latitude, longitude, at_ms):
        self.calls.append((latitude, longitude, at_ms))
        if self.fail:
            raise RuntimeError('boom')
        return self.result


class AppWeatherTest(Fixture):
    """Meteo della scheda «Auto» (WI-147): dove l'auto è stata vista l'ultima volta."""

    routes = AppCarTest.routes

    def weather_routes(self, weather):
        routes = self.routes()
        routes.service.weather = weather
        return routes

    def test_weather_where_the_car_is_parked(self):
        self.add_trip('COMPLETED', gps=((41.1, 12.8), (41.2344, 12.9071)))
        weather = FakeWeather({'kind': 'rain', 'wet': True})
        status, body = self.weather_routes(weather).get('/api/app/weather', {})
        self.assertEqual(status, 200)
        self.assertEqual(weather.calls, [(41.2344, 12.9071)])
        self.assertEqual(body['position'], {'latitude': 41.23, 'longitude': 12.91, 'source': 'parking'})   # rounded in the answer
        self.assertEqual((body['weather']['kind'], body['reason']), ('rain', None))
        json.dumps(body)

    def test_trip_in_progress_uses_its_last_fix(self):
        self.add_trip('IN_PROGRESS', gps=((41.1, 12.8),))
        body = self.weather_routes(FakeWeather({'kind': 'clear'})).get('/api/app/weather', {})[1]
        self.assertEqual(body['position']['source'], 'live')

    def test_no_position_or_no_weather_keeps_the_scene_clear(self):
        body = self.weather_routes(FakeWeather({'kind': 'clear'})).get('/api/app/weather', {})[1]
        self.assertEqual((body['weather'], body['reason']), (None, 'no_position'))
        self.add_trip('COMPLETED', gps=((41.1, 12.8),))
        for source in (FakeWeather(None), FakeWeather(fail=True), None):
            body = self.weather_routes(source).get('/api/app/weather', {})[1]
            self.assertEqual((body['weather'], body['reason']), (None, 'unavailable'))
        self.assertEqual(self.routes().get('/api/app/weather', {'device': ['nope']})[0], 404)


class TripWeatherTest(Fixture):
    """Meteo dell'ora di un momento del viaggio (WI-157): il backend cerca e arrotonda la posizione, il client manda solo viaggio e ora."""

    weather_routes = AppWeatherTest.weather_routes
    routes = AppCarTest.routes

    def test_weather_at_the_hour_where_the_trip_ended(self):
        trip = self.add_trip('COMPLETED', created=NOW - 3_600_000, gps=((41.1, 12.8), (41.2344, 12.9071)))
        weather = FakeWeather({'kind': 'rain', 'wet': True})
        status, body = self.weather_routes(weather).get('/api/app/weather', {'trip': [str(trip)], 'at': [str(NOW - 1_800_000)]})
        self.assertEqual(status, 200)
        self.assertEqual(weather.calls, [(41.2344, 12.9071, NOW - 1_800_000)])
        self.assertEqual(body['position'], {'latitude': 41.23, 'longitude': 12.91})
        self.assertEqual((body['trip_id'], body['at_ms'], body['weather']['kind'], body['reason']), (trip, NOW - 1_800_000, 'rain', None))
        json.dumps(body)

    def test_bad_requests_unknown_trips_and_times_out_of_the_trip(self):
        trip = self.add_trip('COMPLETED', created=NOW - 3_600_000)
        routes = self.weather_routes(FakeWeather({'kind': 'clear'}))
        self.assertEqual(routes.get('/api/app/weather', {'trip': ['x'], 'at': ['1']})[0], 400)
        self.assertEqual(routes.get('/api/app/weather', {'trip': [str(trip)]})[0], 400)
        self.assertEqual(routes.get('/api/app/weather', {'trip': ['999'], 'at': [str(NOW)]})[0], 404)
        self.assertEqual(routes.get('/api/app/weather', {'trip': [str(trip)], 'at': [str(NOW - 3 * 3_600_000)]})[0], 400)
        self.assertEqual(routes.get('/api/app/weather', {'trip': [str(trip)], 'at': [str(NOW + 3_600_000)]})[0], 400)

    def test_no_position_or_no_weather_keeps_the_scene_clear(self):
        trip = self.add_trip('COMPLETED', created=NOW - 3_600_000, gps=())
        body = self.weather_routes(FakeWeather({'kind': 'clear'})).get('/api/app/weather', {'trip': [str(trip)], 'at': [str(NOW - 60_000)]})[1]
        self.assertEqual((body['weather'], body['reason']), (None, 'no_position'))
        trip = self.add_trip('COMPLETED', created=NOW - 3_600_000)
        for source in (FakeWeather(None), FakeWeather(fail=True), None):
            body = self.weather_routes(source).get('/api/app/weather', {'trip': [str(trip)], 'at': [str(NOW - 60_000)]})[1]
            self.assertEqual((body['weather'], body['reason']), (None, 'unavailable'))


class WebappFilesTest(unittest.TestCase):
    def test_webapp_shell_manifest_and_service_worker_are_served(self):
        for route in ('/app', '/sw.js', '/manifest.webmanifest', '/gui/js/webapp.js', '/gui/css/webapp.css', '/gui/app/icon-192.png'):
            self.assertIn(route, STATIC_FILES, route)
            self.assertTrue((STATIC / STATIC_FILES[route][0]).is_file(), route)
        manifest = json.loads((STATIC / 'manifest.webmanifest').read_text(encoding='utf-8'))
        self.assertEqual((manifest['start_url'], manifest['scope'], manifest['display']), ('/app', '/', 'standalone'))
        for icon in manifest['icons']:
            self.assertIn(icon['src'], STATIC_FILES)
        worker = (STATIC / 'sw.js').read_text(encoding='utf-8')
        self.assertNotIn('__VERSION__', worker)
        shell = json.loads(worker.split('const SHELL_FILES = ', 1)[1].split(';', 1)[0])
        for route in shell:   # every precached file must exist, or the service worker never installs
            self.assertIn(route, STATIC_FILES, route)


class NextFilesTest(unittest.TestCase):
    """Interfaccia Next (ADR-0131): rotte, manifest e service worker propri, senza toccare quelli della webapp classica."""

    def test_next_routes_are_served_and_the_classic_ones_untouched(self):
        for route in ('/next', '/next/', '/next/app', '/next/app/', '/next/app/sw.js', '/next/app/manifest.webmanifest',
                      '/gui/css/next-desktop.css', '/gui/css/next-mobile.css', '/gui/js/next-core.js', '/gui/js/next-mobile.js'):
            self.assertIn(route, STATIC_FILES, route)
            self.assertTrue((STATIC / STATIC_FILES[route][0]).is_file(), route)
        for route in ('/', '/live', '/trips', '/app', '/sw.js', '/manifest.webmanifest'):   # la vecchia UI resta dov'è
            self.assertIn(route, STATIC_FILES, route)
        self.assertEqual(STATIC_FILES['/'][0], 'live.html')
        self.assertEqual(STATIC_FILES['/app'][0], 'webapp.html')

    def test_next_webapp_has_its_own_identity_and_scope(self):
        manifest = json.loads((STATIC / 'next-app.webmanifest').read_text(encoding='utf-8'))
        classic = json.loads((STATIC / 'manifest.webmanifest').read_text(encoding='utf-8'))
        self.assertEqual((manifest['id'], manifest['start_url'], manifest['scope']), ('/next/app/', '/next/app/', '/next/app/'))
        self.assertNotEqual(manifest['id'], classic['id'])
        for icon in manifest['icons']:
            self.assertIn(icon['src'], STATIC_FILES)

    def test_next_service_worker_caches_do_not_collide_with_the_classic_one(self):
        worker = (STATIC / 'next-app-sw.js').read_text(encoding='utf-8')
        self.assertNotIn('__VERSION__', worker)
        self.assertNotIn('__SHELL_FILES__', worker)
        self.assertIn('wave-next-shell-', worker)
        self.assertNotIn("startsWith('wave-shell-')", worker)   # non cancella le cache della webapp classica
        shell = json.loads(worker.split('const SHELL_FILES = ', 1)[1].split(';', 1)[0])
        self.assertIn('/next/app/', shell)
        for route in shell:
            self.assertIn(route, STATIC_FILES, route)
        classic = (STATIC / 'sw.js').read_text(encoding='utf-8')
        self.assertNotIn('wave-next-', classic)


if __name__ == '__main__':
    unittest.main()
