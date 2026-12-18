"""Link condivisi (WI-149, ADR-0140): un viaggio o la Live in corso, e nient'altro del sito."""
import json
import tempfile
import threading
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest import mock
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import backend.web.auth as auth_module
from backend.system import metrics
from backend.web.api import TOKEN_IN_PATH, make_handler
from backend.ingest.service import IngestionService
from backend.trips.share import LIVE_MAX_MS, LIVE_SILENCE_MS, MAX_OPEN_LINKS, ShareError, thin
from backend.core.storage import TelemetryStorage

auth_module.PBKDF2_ITERATIONS = 1000
NOW = 1_800_000_000_000
OVERVIEW = {'speed_mean_kmh': 41.5, 'speed_max_kmh': 88.0, 'fuel': {'l_per_100km': 5.9}}


class Clock:
    def __init__(self):
        self.now = NOW

    def __call__(self):
        return self.now


class Base(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.storage = TelemetryStorage(Path(self.dir.name) / 't.sqlite3')
        self.service = IngestionService(self.storage)
        self.shares, self.clock = self.service.shares, Clock()
        self.shares._clock = self.clock
        self.sql('PRAGMA foreign_keys=OFF')
        self.sql("INSERT INTO devices(device_id,last_message_id,last_boot_id,last_sequence_number,last_seen_ms) VALUES('dev',1,'1',1,?)", NOW)

    def tearDown(self):
        self.storage.close()
        self.dir.cleanup()

    def sql(self, query, *args):
        with self.storage._lock, self.storage.connection:
            return self.storage.connection.execute(query, args)

    def seen(self, at=None):
        self.sql("UPDATE devices SET last_seen_ms=? WHERE device_id='dev'", self.clock.now if at is None else at)

    def add_trip(self, state='COMPLETED', boot='1', points=4, name=None):
        trip = self.sql("INSERT INTO physical_trips(device_id,state,capture_status,created_at_ms,name) VALUES('dev',?,'observed',?,?)", state, NOW, name).lastrowid
        start = trip * 100_000_000
        self.sql("INSERT INTO physical_trip_segments(trip_id,device_id,boot_id,start_us,end_us,origin) VALUES(?,'dev',?,?,?,'automatic')",
                 trip, boot, str(start), str(start + points * 1_000_000))
        for i in range(points):
            self.sql('INSERT INTO driving_trip_observations(message_id,device_id,boot_id,legacy_trip_number,acquired_us,utc_us,speed,wheel_m,latitude,longitude) '
                     "VALUES(?,'dev',?,1,?,?,?,?,?,?)", trip * 1000 + i, boot, str(start + i * 1_000_000), str(NOW * 1000 + start + i * 1_000_000), 36.0,
                     100 + i * 10.0, 41.1 + i / 1000, 12.8)
        return trip

    def boot(self, boot):
        self.sql("UPDATE devices SET last_boot_id=? WHERE device_id='dev'", boot)

    def state(self, trip, state):
        self.sql('UPDATE physical_trips SET state=? WHERE id=?', state, trip)

    def new(self, kind='trip', trip=None, **extra):
        return self.shares.create({'kind': kind, 'device_id': 'dev', **({'trip_id': trip} if trip else {}), **extra})['path'].rsplit('/', 1)[1]

    def assertEnded(self, token, reason):
        with self.assertRaises(ShareError) as caught:
            self.shares.resolve(token)
        self.assertEqual((caught.exception.code, caught.exception.status), (reason, 404 if reason == 'unknown' else 410))


class TripLinkTest(Base):
    def test_only_the_hash_is_stored_and_the_payload_is_an_explicit_list(self):
        trip = self.add_trip(name='Casa → Lavoro')
        token = self.new(trip=trip)
        row = self.sql('SELECT * FROM share_links').fetchone()
        self.assertEqual(row['token_hash'], auth_module.token_hash(token))
        self.assertNotIn(token, [str(v) for v in tuple(row)])
        with mock.patch('backend.trips.trip_overview.calculate', return_value=OVERVIEW) as calculate:
            data = self.shares.data(token)
            self.shares.data(token)
        self.assertEqual(calculate.call_count, 1)   # stesso viaggio invariato: un solo calcolo
        self.assertEqual(set(data), {'kind', 'title', 'expires_at_ms', 'start_ms', 'duration_s', 'distance_km', 'speed_mean_kmh', 'speed_max_kmh', 'l_per_100km', 'paths'})
        self.assertEqual((data['title'], data['distance_km'], data['duration_s']), ('Casa → Lavoro', 0.03, 4))
        self.assertEqual(data['paths'], [[[0.0, 41.1, 12.8, 36.0], [1.0, 41.101, 12.8, 36.0], [2.0, 41.102, 12.8, 36.0], [3.0, 41.103, 12.8, 36.0]]])
        self.assertNotIn('dev', json.dumps(data))

    def test_opens_are_counted_at_most_once_a_minute(self):
        token = self.new(trip=self.add_trip())
        with mock.patch('backend.trips.trip_overview.calculate', return_value=OVERVIEW):
            for step in (0, 1000, 61_000):
                self.clock.now = NOW + step
                self.shares.data(token)
        self.assertEqual(self.shares.list()['items'][0]['opens'], 2)

    def test_expiry_revoke_and_no_expiry(self):
        trip = self.add_trip()
        day, forever, gone = self.new(trip=trip, expires_hours=24), self.new(trip=trip), self.new(trip=trip)
        self.shares.revoke(self.shares.resolve(gone)['id'])
        self.assertEnded(gone, 'revoked')
        self.clock.now += 24 * 3600_000 - 1
        self.shares.resolve(day)
        self.clock.now += 1
        self.assertEnded(day, 'expired')
        self.clock.now += 400 * 86_400_000
        self.shares.resolve(forever)
        self.assertFalse(self.shares.revoke(999))

    def test_merged_or_removed_trip_closes_the_link_for_good(self):
        a, b = self.add_trip(), self.add_trip()
        merged, removed = self.new(trip=a), self.new(trip=b)
        self.sql('INSERT INTO physical_trip_merges VALUES(?,?,?)', a, 99, NOW)
        self.sql("INSERT INTO physical_trip_management(trip_id,status,updated_at_ms) VALUES(?,'removed',?)", b, NOW)
        self.assertEnded(merged, 'removed')
        self.assertEnded(removed, 'removed')
        self.sql("UPDATE physical_trip_management SET status='active'")
        self.assertEnded(removed, 'removed')   # annullare la rimozione non riapre un link già chiuso

    def test_invalid_requests(self):
        trip, running = self.add_trip(), self.add_trip('IN_PROGRESS')
        for data, code in (({'kind': 'site', 'device_id': 'dev'}, 'invalid_request'), ({'kind': 'trip', 'device_id': 'dev', 'trip_id': True}, 'invalid_request'),
                           ({'kind': 'trip', 'device_id': 'altro', 'trip_id': trip}, 'unknown_trip'), ({'kind': 'trip', 'trip_id': trip}, 'invalid_request'),
                           ({'kind': 'trip', 'device_id': 'dev', 'trip_id': trip, 'expires_hours': 5}, 'invalid_request'),
                           ({'kind': 'trip', 'device_id': 'dev', 'trip_id': running}, 'trip_in_progress'), ([], 'invalid_request')):
            with self.assertRaises(ShareError) as caught:
                self.shares.create(data)
            self.assertEqual(caught.exception.code, code, data)
        self.assertEnded('x' * 43, 'unknown')
        self.assertEnded("' OR 1=1 --", 'unknown')

    def test_bounded_number_of_links(self):
        trip = self.add_trip()
        for _ in range(MAX_OPEN_LINKS):
            self.new(trip=trip)
        with self.assertRaises(ShareError) as caught:
            self.new(trip=trip)
        self.assertEqual(caught.exception.code, 'too_many_links')

    def test_gaps_stay_open_and_long_trips_are_thinned(self):
        row = lambda t: (t, {'latitude': 41.0, 'longitude': 16.0, 'speed': None})  # noqa: E731
        paths = self.shares._paths([row(t) for t in (0, 1, 2, 30, 31)])
        self.assertEqual([len(p) for p in paths], [3, 2])
        long = self.shares._paths([row(t) for t in range(9000)])
        self.assertLessEqual(len(long[0]), 1500)
        self.assertEqual((long[0][0][0], long[0][-1][0]), (0, 8999))
        self.assertEqual(thin([1, 2, 3], 5), [1, 2, 3])


class LiveLinkTest(Base):
    def snapshot(self, trip, boot='1', offset_us=2_500_000, **extra):
        return {'boot_id': boot, 'online': True, 'age_ms': 300, 'device_id': 'dev', **extra, 'publish': {
            'uptime_ms': (trip * 100_000_000 + offset_us) // 1000,
            'measurements': [{'signal_id': 2, 'value': 63.4, 'quality': 1, 'age_ms': 100}, {'signal_id': 1, 'value': 2100, 'quality': 1, 'age_ms': 5000}],
            'dbc_measurements': [{'can_id': 840, 'signal_name': 'P152_Gearbx_stGear', 'value': 4, 'quality': 1, 'age_ms': 5000, 'retained': True}],
            'mobile_network': {'iccid': 'segreto'}, 'gps': {'fix_valid': True, 'stale': False, 'latitude': 41.2, 'longitude': 12.9, 'course_deg': 90}}}

    def live(self, token, snapshot):
        self.clock.now += 2000   # oltre la cache
        self.seen()
        with mock.patch.object(self.storage, 'get_live_snapshot', return_value=snapshot):
            return self.shares.live(token)

    def test_needs_an_open_trip(self):
        self.add_trip('COMPLETED')
        with self.assertRaises(ShareError) as caught:
            self.new('live')
        self.assertEqual((caught.exception.code, caught.exception.status), ('no_live_session', 409))

    def test_payload_is_the_open_trip_only(self):
        self.add_trip('COMPLETED')
        trip = self.add_trip('IN_PROGRESS')
        token = self.new('live')
        out = self.live(token, self.snapshot(trip))
        self.assertEqual(out, {'online': True, 'age_ms': 300, 'speed': 63, 'rpm': None, 'gear': 4, 'position': {'lat': 41.2, 'lon': 12.9, 'course': 90}, 'duration_s': 2})
        self.assertEqual(self.shares.data(token), {'kind': 'live', 'title': None})
        track = self.shares.track(token)   # solo i punti del viaggio condiviso, non quelli di prima nello stesso avvio
        self.assertEqual((len(track['points']), track['distance_km']), (4, 0.03))

    def test_data_of_another_boot_or_before_the_trip_is_never_shown(self):
        trip = self.add_trip('IN_PROGRESS')
        token = self.new('live')
        for snap in (self.snapshot(trip, boot='2'), self.snapshot(trip, offset_us=-1_000_000), None):
            out = self.live(token, snap)
            self.assertEqual((out['position'], out['speed'], out['online']), (None, None, False))

    def test_stays_open_at_traffic_lights_and_closes_when_the_trip_is_closed(self):
        trip = self.add_trip('IN_PROGRESS')
        token = self.new('live')
        for state in ('STOP_CANDIDATE', 'PARTIAL', 'IN_PROGRESS'):
            self.state(trip, state)
            self.shares.resolve(token)
        self.state(trip, 'COMPLETED')
        self.assertEnded(token, 'ended')
        self.state(trip, 'PARTIAL')   # un'unione successiva rimette PARTIAL: il link resta chiuso
        self.assertEnded(token, 'ended')

    def test_sweep_closes_it_even_if_nobody_opens_the_link(self):
        trip = self.add_trip('IN_PROGRESS')
        token = self.new('live')
        self.state(trip, 'COMPLETED')
        self.service.system_events.shares = self.shares
        self.service.system_events.sweep_shares(self.clock.now)
        self.state(trip, 'IN_PROGRESS')
        self.assertEnded(token, 'ended')
        self.assertEqual(self.shares.list()['items'], [])

    def test_a_new_trip_silence_or_the_hard_limit_close_it(self):
        self.add_trip('PARTIAL')
        token = self.new('live')
        self.boot('2')                    # l'ESP è rimasto senza corrente: il viaggio prima non è mai arrivato a COMPLETED
        self.shares.resolve(token)        # l'analisi non ha ancora detto di quale viaggio è il nuovo avvio: si aspetta
        with self.assertRaises(ShareError) as caught:
            self.new('live')              # e un link nuovo non si aggancia al viaggio vecchio
        self.assertEqual(caught.exception.code, 'no_live_session')
        self.add_trip('IN_PROGRESS', boot='2')
        self.assertEnded(token, 'ended')
        token = self.new('live')
        self.clock.now += LIVE_SILENCE_MS
        self.assertEnded(token, 'ended')
        self.seen()
        token = self.new('live')
        self.clock.now += LIVE_MAX_MS
        self.seen()
        self.assertEnded(token, 'ended')

    def test_editing_an_old_trip_does_not_touch_the_running_one(self):
        self.boot('7')
        running = self.add_trip('IN_PROGRESS', boot='7')
        token = self.new('live')
        self.add_trip('PARTIAL', boot='3')   # un vecchio viaggio diviso: riga nuova con l'id più alto, su un avvio passato
        self.shares.resolve(token)
        self.assertEqual(self.shares.resolve(self.new('live'))['trip_id'], running)

    def test_a_trip_link_does_not_open_live(self):
        token = self.new(trip=self.add_trip())
        for call in (self.shares.live, self.shares.track):
            with self.assertRaises(ShareError):
                call(token)


class HttpTest(Base):
    def setUp(self):
        super().setUp()
        self.service.auth.add_user('domeaa', 'segreta1', first_name='M', last_name='R', role='admin')

        self.tile_state, outer = 'hit', self

        class Tiles:
            def get(self, z, x, y):
                return outer.tile_state, b'PNG'
        self.server = ThreadingHTTPServer(('127.0.0.1', 0), make_handler(self.service, tile_proxy=Tiles()))
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.base = f'http://127.0.0.1:{self.server.server_address[1]}'

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        super().tearDown()

    def call(self, path, body=None, method=None, headers=None):
        request = Request(self.base + path, data=None if body is None else json.dumps(body).encode(), method=method, headers=headers or {})
        try:
            with urlopen(request) as response:
                return response.status, response.headers, response.read()
        except HTTPError as error:
            return error.code, error.headers, error.read()

    def cookie(self):
        _, headers, _ = self.call('/api/auth/login', {'username': 'domeaa', 'password': 'segreta1'})
        return {'Cookie': headers['Set-Cookie'].split(';')[0]}

    def test_owner_routes_need_the_session_and_the_same_origin(self):
        trip = self.add_trip()
        body = {'kind': 'trip', 'device_id': 'dev', 'trip_id': trip}
        self.assertEqual(self.call('/api/shares')[0], 401)
        self.assertEqual(self.call('/api/shares', body)[0], 401)
        self.assertEqual(self.call('/api/shares/1', method='DELETE')[0], 401)
        auth = self.cookie()
        self.assertEqual(self.call('/api/shares', body, headers={**auth, 'Origin': 'https://altrove.example'})[0], 403)
        status, headers, raw = self.call('/api/shares', body, headers=auth)
        created = json.loads(raw)
        self.assertEqual((status, created['url'], headers['Cache-Control']), (201, None, 'no-store'))
        self.assertEqual(self.sql('SELECT created_by FROM share_links').fetchone()[0], 1)
        listed = self.call('/api/shares', headers=auth)[2]
        self.assertNotIn(created['path'].rsplit('/', 1)[1].encode(), listed)   # il token si vede solo alla creazione
        self.assertEqual(self.call(f"/api/shares/{created['item']['id']}", method='DELETE', headers=auth)[0], 200)
        self.assertEqual(self.call(created['path'])[0], 410)
        self.assertEqual(self.call('/api/shares/77', method='DELETE', headers=auth)[0], 404)
        self.assertEqual(self.call('/api/shares', {'kind': 'live', 'device_id': 'dev'}, headers=auth)[0], 409)

    def test_public_url_from_configuration(self):
        trip = self.add_trip()
        self.service.telegram_config = type('C', (), {'public_url': 'https://auto.example'})()
        raw = self.call('/api/shares', {'kind': 'trip', 'device_id': 'dev', 'trip_id': trip}, headers=self.cookie())[2]
        created = json.loads(raw)
        self.assertEqual(created['url'], 'https://auto.example' + created['path'])

    def test_the_token_opens_its_resource_and_nothing_else(self):
        trip, other = self.add_trip(), self.add_trip()
        token = self.new(trip=trip)
        status, headers, page = self.call(f'/s/{token}')
        self.assertEqual((status, headers['Cache-Control'], headers['Referrer-Policy'], headers['X-Frame-Options']), (200, 'no-store', 'no-referrer', 'DENY'))
        self.assertIn("default-src 'none'", headers['Content-Security-Policy'])
        self.assertNotIn(b'href="/next', page)
        with mock.patch('backend.trips.trip_overview.calculate', return_value=OVERVIEW):
            status, headers, body = self.call(f'/s/{token}/data?device=altro&trip_id={other}')
        self.assertEqual((status, headers['Cache-Control'], len(json.loads(body)['paths'][0])), (200, 'no-store', 4))
        self.assertEqual(self.call(f'/s/{token}/tiles/8/1/2.png')[::2], (200, b'PNG'))
        for path in (f'/s/{token}/live', f'/s/{token}/devices', f'/s/{token}/../../devices', f'/s/{token}/data/x', f'/s/{token}/', '/s/', '/s/corto'):
            self.assertEqual(self.call(path)[0], 404, path)
        carried = ({}, {'Cookie': f'wave_session={token}'}, {'Authorization': f'Bearer {token}'})
        for path in ('/devices', f'/driving/devices/dev/trips/{trip}/detail', f'/driving/devices/dev/trips/{trip}/overview', '/api/app/car', '/api/shares',
                     '/devices/dev/live', '/map/tiles/1/0/0.png', '/next/', '/', '/api/auth/me', '/gui/js/next-desktop.js', '/gui/js/next-store.js'):
            for headers in carried:
                self.assertEqual(self.call(f'{path}?s={token}&token={token}', headers=headers)[0], 401, path)
        for method in ('POST', 'PATCH', 'DELETE'):
            self.assertEqual(self.call(f'/s/{token}/data', {}, method)[0], 401, method)

    def test_tiles_are_bounded_to_the_route_and_in_number(self):
        token = self.new(trip=self.add_trip())
        inside = (15, 17549, 12273)   # 41.1 N 12.8 E
        with mock.patch('backend.trips.trip_overview.calculate', return_value=OVERVIEW), mock.patch('backend.trips.share.TILE_BURST', 3):
            for x, status in ((inside[1], 200), (inside[1] + 8, 200), (inside[1] + 9, 404), (inside[1] - 9, 404)):
                self.assertEqual(self.call(f'/s/{token}/tiles/15/{x}/{inside[2]}.png')[0], status, x)
            self.tile_state = 'miss'
            tile = f'/s/{token}/tiles/15/{inside[1]}/{inside[2]}.png'
            self.assertEqual([self.call(tile)[0] for _ in range(4)], [200, 200, 200, 429])
            self.clock.now += 2000
            self.assertEqual([self.call(tile)[0] for _ in range(3)], [200, 200, 429])
            self.assertEqual(self.call(f'/s/{self.new(trip=1)}/tiles/15/{inside[1]}/{inside[2]}.png')[0], 200)   # il limite è per link

    def test_an_ended_link_answers_410_everywhere(self):
        trip = self.add_trip('IN_PROGRESS')
        token = self.new('live')
        self.assertEqual(self.call(f'/s/{token}')[0], 200)
        self.assertEqual(self.call(f'/s/{token}/track')[0], 200)
        self.state(trip, 'COMPLETED')
        for part in ('/data', '/live', '/track', '/tiles/1/0/0.png'):
            status, _, body = self.call(f'/s/{token}{part}')
            self.assertEqual((status, json.loads(body)['error']), (410, 'ended'), part)
        status, headers, page = self.call(f'/s/{token}')
        self.assertEqual((status, headers['Content-Type']), (410, 'text/html; charset=utf-8'))
        self.assertIn(b'next-share.js', page)

    def test_page_files_are_public_and_the_token_stays_out_of_logs_and_metrics(self):
        for path in ('/gui/js/next-share.js', '/gui/css/next-share.css', '/gui/js/next-core.js', '/gui/vendor/leaflet/leaflet.js', '/gui/vendor/leaflet/leaflet.css'):
            self.assertEqual(self.call(path)[0], 200, path)
        token = 'abcdefghijklmnopqrstuvwxyz012345'   # minuscolo: passerebbe per un nome di rotta
        for part, label in (('', '/s/{token}'), ('/data', '/s/{token}/data'), ('/tiles/1/2/3.png', '/s/{token}/tiles'), ('/' + token, '/s/{token}')):
            self.assertEqual(metrics.route_label(f'/s/{token}{part}', 200), label)
        self.assertNotIn(token, TOKEN_IN_PATH.sub('/s/…', f'/s/{token}/data?x=1'))


if __name__ == '__main__':
    unittest.main()
