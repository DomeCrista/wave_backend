"""Accesso all'interfaccia Next (WI-146, ADR-0132): utenti, sessioni, «ricordami», pagine protette, API /api/auth/*."""
import io
import json
import tempfile
import threading
import unittest
from contextlib import redirect_stdout
from http.server import ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import backend.web.auth as auth_module
from backend.web.api import make_handler
from backend.web.auth import AuthError, AuthService, hash_password, verify_password
from backend.ingest.service import IngestionService
from backend.core.storage import TelemetryStorage

auth_module.PBKDF2_ITERATIONS = 1000   # i test non misurano la lentezza dell'hash


class Clock:
    def __init__(self, now=1_800_000_000_000):
        self.now = now

    def __call__(self):
        return self.now


class Base(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.storage = TelemetryStorage(Path(self.dir.name) / 't.sqlite3')
        self.clock = Clock()

    def tearDown(self):
        self.storage.close()
        self.dir.cleanup()

    def service(self):
        auth = AuthService(self.storage, clock=self.clock)
        auth.add_user('domeaa', 'segreta1', first_name='Mario', last_name='Rossi', email='m@example.com', role='admin')
        return auth


class PasswordTest(unittest.TestCase):
    def test_hash_roundtrip_and_salt(self):
        a, b = hash_password('abc123'), hash_password('abc123')
        self.assertNotEqual(a, b)
        self.assertTrue(a.startswith('pbkdf2_sha256$'))
        self.assertTrue(verify_password('abc123', a))
        self.assertFalse(verify_password('abc124', a))
        self.assertFalse(verify_password('abc123', 'garbage'))


class ServiceTest(Base):
    def test_login_session_logout(self):
        auth = self.service()
        user, token = auth.login('DomeAA', 'segreta1', remember=True, user_agent='ua')
        self.assertEqual(user['username'], 'domeaa')
        self.assertIsNotNone(user['last_login_at_ms'])
        session = auth.session(token)
        self.assertTrue(session['remember'])
        self.assertEqual(session['role'], 'admin')
        with self.storage._lock:
            stored = self.storage.connection.execute('SELECT token_hash, password_hash FROM auth_sessions, auth_users').fetchone()
        self.assertNotEqual(stored[0], token)          # nel database solo lo SHA-256 del token
        self.assertNotIn('segreta1', stored[1])
        auth.logout(token)
        self.assertIsNone(auth.session(token))
        self.assertIsNone(auth.session('not a token!'))
        self.assertIsNone(auth.session(None))

    def test_wrong_password_and_unknown_user(self):
        auth = self.service()
        for name, pw in (('domeaa', 'sbagliata'), ('nessuno', 'segreta1'), ('', ''), (None, 'x')):
            with self.assertRaises(AuthError) as caught:
                auth.login(name, pw)
            self.assertEqual(caught.exception.status, 401)

    def test_throttle_after_repeated_failures(self):
        auth = self.service()
        for _ in range(auth_module.FAIL_LIMIT):
            with self.assertRaises(AuthError):
                auth.login('domeaa', 'sbagliata')
        with self.assertRaises(AuthError) as caught:
            auth.login('domeaa', 'segreta1')
        self.assertEqual(caught.exception.status, 429)
        self.clock.now += auth_module.FAIL_WINDOW_MS + 1
        self.assertEqual(auth.login('domeaa', 'segreta1')[0]['username'], 'domeaa')

    def test_expiry_and_sliding_renewal(self):
        auth = self.service()
        _, short = auth.login('domeaa', 'segreta1', remember=False)
        _, long = auth.login('domeaa', 'segreta1', remember=True)
        self.clock.now += auth_module.SESSION_TTL_MS + 1
        self.assertIsNone(auth.session(short))           # 12 h senza uso: scaduta
        renewed = auth.session(long)
        self.assertTrue(renewed['renewed'])
        self.assertFalse(auth.session(long)['renewed'])  # rinnovo al massimo una volta l'ora
        self.clock.now += auth_module.REMEMBER_TTL_MS - 1000
        self.assertIsNotNone(auth.session(long))         # la scadenza è scivolata in avanti
        self.clock.now += auth_module.REMEMBER_TTL_MS + 1
        self.assertIsNone(auth.session(long))

    def test_profile_and_password_change(self):
        auth = self.service()
        user, token = auth.login('domeaa', 'segreta1')
        _, other = auth.login('domeaa', 'segreta1')
        updated = auth.update_profile(user['id'], {'first_name': ' Luigi ', 'email': 'l@example.org'})
        self.assertEqual((updated['first_name'], updated['last_name'], updated['email']), ('Luigi', 'Rossi', 'l@example.org'))
        for bad in ({'email': 'non-una-mail'}, {'first_name': ''}, {'last_name': 'x' * 81}, {'first_name': 3}):
            with self.assertRaises(AuthError):
                auth.update_profile(user['id'], bad)
        with self.assertRaises(AuthError) as caught:
            auth.change_password(user['id'], 'sbagliata', 'nuova123', token)
        self.assertEqual(caught.exception.status, 403)
        with self.assertRaises(AuthError):
            auth.change_password(user['id'], 'segreta1', '123', token)
        self.assertEqual(auth.change_password(user['id'], 'segreta1', 'nuova123', token), 1)
        self.assertIsNotNone(auth.session(token))
        self.assertIsNone(auth.session(other))           # gli altri accessi si chiudono
        with self.assertRaises(AuthError):
            auth.login('domeaa', 'segreta1')
        self.assertEqual(auth.login('domeaa', 'nuova123')[0]['first_name'], 'Luigi')

    def test_duplicate_and_invalid_users(self):
        auth = self.service()
        with self.assertRaises(AuthError) as caught:
            auth.add_user('DOMEAA', 'abcdef')
        self.assertEqual(caught.exception.status, 409)
        for kwargs in ({'username': 'a b', 'password': 'abcdef'}, {'username': 'ok_user', 'password': '123'},
                       {'username': 'ok_user', 'password': 'abcdef', 'role': 'root'}):
            with self.assertRaises(AuthError):
                auth.add_user(**kwargs)

    def test_ip_throttle_across_usernames(self):
        auth = self.service()
        for i in range(auth_module.IP_FAIL_LIMIT):
            with self.assertRaises(AuthError):
                auth.login(f'utente{i}', 'x', client_ip='203.0.113.9')
        with self.assertRaises(AuthError) as caught:
            auth.login('domeaa', 'segreta1', client_ip='203.0.113.9')
        self.assertEqual(caught.exception.status, 429)
        self.assertEqual(auth.login('domeaa', 'segreta1', client_ip='198.51.100.1')[0]['username'], 'domeaa')

    def test_session_cache_is_dropped_on_logout_revoke_and_profile(self):
        auth = self.service()
        user, token = auth.login('domeaa', 'segreta1')
        _, other = auth.login('domeaa', 'segreta1')
        self.assertIsNotNone(auth.session(other))          # ora in cache
        auth.revoke_others(user['id'], token)
        self.assertIsNone(auth.session(other))
        self.assertEqual(auth.session(token)['first_name'], 'Mario')
        auth.update_profile(user['id'], {'first_name': 'Luca'})
        self.assertEqual(auth.session(token)['first_name'], 'Luca')
        auth.logout(token)
        self.assertIsNone(auth.session(token))

    def test_session_cap_per_user(self):
        auth = self.service()
        tokens = []
        for _ in range(auth_module.MAX_SESSIONS_PER_USER + 3):
            self.clock.now += 1
            tokens.append(auth.login('domeaa', 'segreta1')[1])
        self.assertEqual(len(auth.sessions(1, tokens[-1])), auth_module.MAX_SESSIONS_PER_USER)
        self.assertIsNone(auth.session(tokens[0]))
        self.assertTrue(auth.sessions(1, tokens[-1])[0]['current'])


class CliTest(Base):
    def test_add_user_and_reset_from_command_line(self):
        self.storage.close()
        db = str(Path(self.dir.name) / 't.sqlite3')
        stdin = auth_module.sys.stdin
        try:
            auth_module.sys.stdin = io.StringIO('pw-iniziale\n')
            with redirect_stdout(io.StringIO()):
                auth_module.main(['--database', db, 'add-user', '--username', 'domeaa', '--first-name', 'A', '--last-name', 'B',
                                  '--email', 'a@b.it', '--role', 'admin', '--password-stdin'])
            auth_module.sys.stdin = io.StringIO('pw-nuova\n')
            with redirect_stdout(io.StringIO()):
                auth_module.main(['--database', db, 'set-password', '--username', 'domeaa', '--password-stdin'])
        finally:
            auth_module.sys.stdin = stdin
        self.storage = TelemetryStorage(db)
        auth = AuthService(self.storage)
        self.assertEqual(auth.login('domeaa', 'pw-nuova')[0]['role'], 'admin')


class HttpTest(Base):
    def setUp(self):
        super().setUp()
        self.svc = IngestionService(self.storage)
        self.svc.auth = self.service()
        self.server = ThreadingHTTPServer(('127.0.0.1', 0), make_handler(self.svc))
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.base = f'http://127.0.0.1:{self.server.server_port}'

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        super().tearDown()

    def call(self, path, body=None, method=None, cookie=None, headers=None):
        hdrs = dict(headers or {})
        if body is not None:
            hdrs['Content-Type'] = 'application/json'
        if cookie:
            hdrs['Cookie'] = cookie
        request = Request(self.base + path, data=None if body is None else json.dumps(body).encode(), method=method, headers=hdrs)
        try:
            with urlopen(request) as response:
                return response.status, response.headers, response.read()
        except HTTPError as exc:
            return exc.code, exc.headers, exc.read()

    def login(self, remember):
        status, headers, body = self.call('/api/auth/login', {'username': 'domeaa', 'password': 'segreta1', 'remember': remember})
        self.assertEqual(status, 200, body)
        return headers['Set-Cookie']

    def test_next_pages_need_a_session(self):
        for path in ('/next', '/next/', '/next/app', '/next/app/'):
            status, headers, body = self.call(path)
            self.assertEqual(status, 401, path)
            self.assertIn('text/html', headers['Content-Type'])
            self.assertIn(b'data-page="denied"', body)
            self.assertEqual(headers['Cache-Control'], 'no-store')
        cookie = self.login(False).split(';')[0]
        for path in ('/next/', '/next/app/'):
            status, headers, body = self.call(path, cookie=cookie)
            self.assertEqual(status, 200, path)
            self.assertIn('private', headers['Cache-Control'])
        self.assertEqual(self.call('/next/', cookie='wave_session=sbagliato-ma-lungo-abbastanza')[0], 401)

    def test_only_firmware_health_and_login_files_are_public(self):
        for path in ('/next/login', '/next/app/login', '/next/app/manifest.webmanifest', '/next/app/sw.js', '/manifest.webmanifest', '/sw.js',
                     '/health', '/gui/js/next-login.js', '/gui/js/next-core.js', '/gui/css/next-login.css', '/gui/app/icon-192.png'):
            self.assertEqual(self.call(path)[0], 200, path)
        # pagine della UI classica e della webapp: 401 visuale; API e file: 401 JSON
        for path in ('/', '/live', '/trips', '/app', '/debug'):
            status, headers, body = self.call(path)
            self.assertEqual((status, b'data-page="denied"' in body), (401, True), path)
        for path in ('/devices', '/api/app/car?device=x', '/driving/devices', '/gui/js/next-desktop.js', '/map/tiles/1/0/0.png', '/nonexistent'):
            status, headers, body = self.call(path)
            self.assertEqual((status, json.loads(body)['error']), (401, 'unauthorized'), path)
        status, _, body = self.call('/qualcosa', headers={'Sec-Fetch-Mode': 'navigate'})
        self.assertEqual((status, b'data-page="denied"' in body), (401, True))
        for method in ('POST', 'PATCH', 'DELETE'):
            self.assertEqual(self.call('/api/notifications/rules', {}, method)[0], 401, method)
        # firmware: l'ingest HTTP non chiede il login (400 = decodifica del corpo, non accesso)
        for path in ('/ingest', '/ingest/radio', '/ingest/driving', '/ingest/driving/maneuvers'):
            with self.assertRaises(HTTPError) as caught:
                urlopen(Request(self.base + path, data=b'zz', method='POST'))
            self.assertEqual(caught.exception.code, 400, path)

    def test_session_opens_the_whole_site(self):
        cookie = self.login(False).split(';')[0]
        for path in ('/', '/app', '/devices', '/gui/js/next-desktop.js', '/next/'):
            self.assertEqual(self.call(path, cookie=cookie)[0], 200, path)
        status, headers, _ = self.call('/next/login', cookie=cookie)
        self.assertEqual(headers['X-Frame-Options'], 'DENY')

    def test_cookie_flags(self):
        plain = self.login(False)
        self.assertIn('HttpOnly', plain)
        self.assertIn('SameSite=Lax', plain)
        self.assertNotIn('Max-Age', plain)              # senza «ricordami»: cookie di sessione del browser
        self.assertNotIn('Secure', plain)
        remembered = self.login(True)
        self.assertIn(f'Max-Age={auth_module.REMEMBER_TTL_MS // 1000}', remembered)
        status, headers, _ = self.call('/api/auth/login', {'username': 'domeaa', 'password': 'segreta1', 'remember': True},
                                       headers={'X-Forwarded-Proto': 'https'})
        self.assertIn('Secure', headers['Set-Cookie'])

    def test_api_flow(self):
        self.assertEqual(self.call('/api/auth/me')[0], 401)
        status, _, body = self.call('/api/auth/login', {'username': 'domeaa', 'password': 'no'})
        self.assertEqual((status, json.loads(body)['error']), (401, 'invalid_credentials'))
        cookie = self.login(True).split(';')[0]
        status, _, body = self.call('/api/auth/me', cookie=cookie)
        user = json.loads(body)['user']
        self.assertEqual((status, user['username'], user['role'], user['remember']), (200, 'domeaa', 'admin', True))
        self.assertNotIn('password_hash', user)
        self.assertNotIn('id', user)
        status, _, body = self.call('/api/auth/profile', {'first_name': 'Dome', 'last_name': 'C', 'email': 'd@c.it'}, 'PATCH', cookie)
        self.assertEqual((status, json.loads(body)['user']['first_name']), (200, 'Dome'))
        self.assertEqual(self.call('/api/auth/profile', {'email': 'x'}, 'PATCH', cookie)[0], 400)
        status, _, body = self.call('/api/auth/sessions', cookie=cookie)
        self.assertEqual(len(json.loads(body)['items']), 1)
        self.assertEqual(self.call('/api/auth/password', {'current_password': 'no', 'new_password': 'abcdefg'}, cookie=cookie)[0], 403)
        self.assertEqual(self.call('/api/auth/password', {'current_password': 'segreta1', 'new_password': 'abcdefg'}, cookie=cookie)[0], 200)
        self.assertEqual(self.call('/api/auth/sessions/revoke-others', {}, cookie=cookie)[0], 200)
        status, headers, _ = self.call('/api/auth/logout', {}, cookie=cookie)
        self.assertEqual(status, 200)
        self.assertIn('Max-Age=0', headers['Set-Cookie'])
        self.assertEqual(self.call('/api/auth/me', cookie=cookie)[0], 401)
        self.assertEqual(self.call('/next/', cookie=cookie)[0], 401)

    def test_cross_origin_writes_are_refused(self):
        status, _, _ = self.call('/api/auth/login', {'username': 'domeaa', 'password': 'segreta1'}, headers={'Origin': 'https://evil.example'})
        self.assertEqual(status, 403)
        status, _, _ = self.call('/api/auth/login', {'username': 'domeaa', 'password': 'segreta1'},
                                 headers={'Origin': self.base})
        self.assertEqual(status, 200)


if __name__ == '__main__':
    unittest.main()
