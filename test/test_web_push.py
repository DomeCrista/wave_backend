import hashlib
import hmac
import io
import json
import tempfile
import unittest
import urllib.error
from pathlib import Path

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import encode_dss_signature
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from backend.notify import web_push as wp
from backend.core.storage import TelemetryStorage

# RFC 8291 Appendix A
PLAINTEXT = b'When I grow up, I want to be a watermelon'
AS_PRIVATE = 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw'
UA_PRIVATE = 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94'
UA_PUBLIC = 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4'
SALT = 'DGv6ra1nlYgDCS1FRnbzlw'
AUTH = 'BTBZMqHH6r4Tts7J_aSIgg'
EXPECTED = ('DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN')

APPLE = 'https://web.push.apple.com/QGuQyavXutnMHBRw7mKbLZKJ0Y8'


def hkdf(salt, ikm, info, length):
    prk = hmac.new(salt, ikm, hashlib.sha256).digest()
    return hmac.new(prk, info + b'\x01', hashlib.sha256).digest()[:length]


def decrypt(body, ua_private, auth):
    """What the browser does (written independently of the module under test)."""
    salt, rs, idlen = body[:16], int.from_bytes(body[16:20], 'big'), body[20]
    sender = body[21:21 + idlen]
    ciphertext = body[21 + idlen:]
    key = ec.derive_private_key(int.from_bytes(wp.unb64u(ua_private), 'big'), ec.SECP256R1())
    shared = key.exchange(ec.ECDH(), ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), sender))
    ua_public = wp.public_bytes(key)
    ikm = hkdf(wp.unb64u(auth), shared, b'WebPush: info\x00' + ua_public + sender, 32)
    cek = hkdf(salt, ikm, b'Content-Encoding: aes128gcm\x00', 16)
    nonce = hkdf(salt, ikm, b'Content-Encoding: nonce\x00', 12)
    plain = AESGCM(cek).decrypt(nonce, ciphertext, None)
    assert rs == 4096 and plain.endswith(b'\x02')
    return plain[:-1]


class Response:
    def __init__(self, status=201):
        self.status = status

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


class FakeOpener:
    def __init__(self, *outcomes):
        self.outcomes, self.requests = list(outcomes), []

    def __call__(self, request):
        self.requests.append(request)
        outcome = self.outcomes.pop(0) if self.outcomes else 201
        if isinstance(outcome, int) and outcome >= 300:
            raise urllib.error.HTTPError(request.full_url, outcome, 'x', {}, io.BytesIO(b'reason'))
        if isinstance(outcome, Exception):
            raise outcome
        return Response(outcome)


def browser_subscription(endpoint=APPLE):
    key = ec.generate_private_key(ec.SECP256R1())
    private = wp.b64u(key.private_numbers().private_value.to_bytes(32, 'big'))
    return private, {'subscription': {'endpoint': endpoint, 'keys': {'p256dh': wp.b64u(wp.public_bytes(key)), 'auth': wp.b64u(b'0123456789abcdef')}},
                     'label': 'iPhone di prova', 'origin': 'https://wave.example.org'}


class CryptoTest(unittest.TestCase):
    def test_rfc8291_example_is_reproduced_byte_for_byte(self):
        body = wp.encrypt(PLAINTEXT, UA_PUBLIC, AUTH, salt=wp.unb64u(SALT), sender=wp.private_key(wp.unb64u(AS_PRIVATE)))
        self.assertEqual(wp.b64u(body), EXPECTED)

    def test_the_browser_can_decrypt_what_we_send(self):
        private, data = browser_subscription()
        body = wp.encrypt(b'{"title":"ciao"}', data['subscription']['keys']['p256dh'], data['subscription']['keys']['auth'])
        self.assertEqual(decrypt(body, private, data['subscription']['keys']['auth']), b'{"title":"ciao"}')

    def test_vapid_token_is_a_valid_es256_jwt_for_the_push_service(self):
        private, public = wp.generate_keys()
        self.assertEqual(len(wp.unb64u(public)), 65)
        auth = wp.vapid_authorization(wp.private_key(wp.unb64u(private)), APPLE, 'https://wave.example.org', 1_000_000)
        token, key = auth[len('vapid t='):].split(', k=')
        self.assertEqual(key, public)
        header, claims, signature = token.split('.')
        self.assertEqual(json.loads(wp.unb64u(claims)), {'aud': 'https://web.push.apple.com', 'exp': 1_000_000 + 12 * 3600, 'sub': 'https://wave.example.org'})
        raw = wp.unb64u(signature)
        verifier = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), wp.unb64u(public))
        verifier.verify(encode_dss_signature(int.from_bytes(raw[:32], 'big'), int.from_bytes(raw[32:], 'big')),
                        f'{header}.{claims}'.encode(), ec.ECDSA(hashes.SHA256()))

    def test_only_browser_push_services_are_accepted(self):
        for ok in (APPLE, 'https://fcm.googleapis.com/fcm/send/abc', 'https://updates.push.services.mozilla.com/wpush/v2/x',
                   'https://wns2-db5p.notify.windows.com/w/?token=x'):
            self.assertTrue(wp.valid_endpoint(ok), ok)
        for bad in ('http://web.push.apple.com/x', 'https://evil.example.com/push.apple.com', 'https://push.apple.com.evil.org/x',
                    'https://127.0.0.1/x', None, 'https://' + 'a' * 1100 + '.push.apple.com/'):
            self.assertFalse(wp.valid_endpoint(bad), bad)

    def test_long_bodies_are_shortened_to_fit_one_record(self):
        raw = wp.payload_json('Titolo', 'x' * 10_000, '/app#costi')
        self.assertLessEqual(len(raw), wp.MAX_PAYLOAD)
        self.assertTrue(json.loads(raw)['body'].endswith('…'))
        self.assertEqual(json.loads(wp.payload_json('t', 'b', 'https://evil.org'))['url'], '/app')

    def test_next_routes_travel_beside_the_classic_address(self):
        self.assertEqual([wp.next_route(*args) for args in (('trip_started', 7), ('trip_finished', '42'), ('trip_finished', 'x'), ('refuel_detected', 3),
                                                            ('maintenance_due', 'olio:1'), ('release', '1.42.0'), ('geofence_exit', 2), ('rule',))],
                         ['live', 'trips/42', 'trips', 'spese/fuel/3', 'spese/maint', 'system', 'home', 'notifications'])
        message = json.loads(wp.payload_json('t', 'b', '/app#viaggio/7', route='trips/7'))
        self.assertEqual((message['url'], message['next']), ('/app#viaggio/7', 'trips/7'))
        for bad in ('https://evil.org', '//evil.org', '/next', 'trips/../x', ''):
            self.assertEqual(json.loads(wp.payload_json('t', 'b', route=bad))['next'], 'notifications')

    def test_app_links(self):
        self.assertEqual(wp.app_link('trip_finished', '42'), '/app#viaggio/42')
        self.assertEqual(wp.app_link('trip_finished', 'x'), '/app#viaggi')
        self.assertEqual(wp.app_link('refuel_detected', 'k'), '/app#costi')
        self.assertEqual(wp.app_link('rule'), '/app#notifiche')


class ServiceTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.storage = TelemetryStorage(Path(self.dir.name) / 't.sqlite3')
        self.opener = FakeOpener()
        self.push = wp.PushService(self.storage, opener=self.opener, clock=lambda: 123)

    def tearDown(self):
        self.storage.close()
        self.dir.cleanup()

    def drain(self, now_s=1_000_000):
        while self.push.process_next(now_s):
            pass

    def test_keys_are_generated_once_and_kept(self):
        first = self.push.public_key()
        self.assertEqual(wp.PushService(self.storage).public_key(), first)
        self.assertEqual(len(wp.unb64u(first)), 65)

    def test_subscribe_send_and_the_phone_reads_it(self):
        private, data = browser_subscription()
        item = self.push.subscribe(data)
        self.assertEqual((item['label'], item['service']), ('iPhone di prova', 'web.push.apple.com'))
        self.assertEqual(self.push.subscribe(data)['id'], item['id'])          # same endpoint: updated, not duplicated
        self.assertEqual(self.push.send('Viaggio finito', '12 km', '/app#viaggio/7', severity='info'), 1)
        self.drain()
        request = self.opener.requests[0]
        self.assertEqual(request.full_url, APPLE)
        self.assertEqual(request.get_header('Content-encoding'), 'aes128gcm')
        self.assertEqual(request.get_header('Urgency'), 'normal')
        self.assertTrue(request.get_header('Authorization').startswith('vapid t='))
        message = json.loads(decrypt(request.data, private, data['subscription']['keys']['auth']))
        self.assertEqual((message['title'], message['body'], message['url']), ('Viaggio finito', '12 km', '/app#viaggio/7'))
        self.assertEqual(self.push.status()['sent'], 1)
        self.assertEqual(self.push.subscriptions()[0]['last_ok_ms'], 123)

    def test_a_gone_subscription_is_removed(self):
        self.push.subscribe(browser_subscription()[1])
        self.opener.outcomes = [410]
        self.push.send('t', 'b')
        self.drain()
        self.assertEqual(self.push.subscriptions(), [])

    def test_temporary_errors_are_retried_later(self):
        self.push.subscribe(browser_subscription()[1])
        self.opener.outcomes = [503, 201]
        self.push.send('t', 'b', severity='critical')
        self.drain(1_000_000)
        self.assertEqual(len(self.opener.requests), 1)
        self.assertEqual(self.opener.requests[0].get_header('Urgency'), 'high')
        self.assertFalse(self.push.process_next(1_000_010))                       # not due yet
        self.drain(1_000_031)
        self.assertEqual(len(self.opener.requests), 2)
        self.assertIsNone(self.push.subscriptions()[0]['last_error'])

    def test_permanent_errors_are_recorded_not_retried(self):
        self.push.subscribe(browser_subscription()[1])
        self.opener.outcomes = [403]
        self.push.send('t', 'b')
        self.drain(2_000_000)
        self.drain(3_000_000)
        self.assertEqual(len(self.opener.requests), 1)
        self.assertIn('HTTP 403', self.push.subscriptions()[0]['last_error'])

    def test_invalid_subscriptions_are_rejected(self):
        _, data = browser_subscription('https://evil.example.com/x')
        with self.assertRaises(ValueError):
            self.push.subscribe(data)
        _, data = browser_subscription()
        data['subscription']['keys']['p256dh'] = 'abc'
        with self.assertRaises(ValueError):
            self.push.subscribe(data)
        with self.assertRaises(ValueError):
            self.push.subscribe({'subscription': 'x'})

    def test_unsubscribe_and_nothing_to_send(self):
        item = self.push.subscribe(browser_subscription()[1])
        self.assertTrue(self.push.unsubscribe(item['id']))
        self.assertFalse(self.push.unsubscribe(item['id']))
        self.assertEqual(self.push.send('t', 'b'), 0)


if __name__ == '__main__':
    unittest.main()


class FakePush:
    enabled = True

    def __init__(self):
        self.sent = []

    def send(self, title, body, url='/app', tag=None, severity='info', only=None, route='notifications'):
        self.sent.append({'title': title, 'body': body, 'url': url, 'tag': tag, 'severity': severity})
        return 1


class WiringTest(unittest.TestCase):
    """Rules and system events reach the phone only when their «push» switch is on."""

    def setUp(self):
        from backend.ingest.service import IngestionService
        self.dir = tempfile.TemporaryDirectory()
        self.storage = TelemetryStorage(Path(self.dir.name) / 't.sqlite3')
        self.service = IngestionService(self.storage)
        self.fake = FakePush()
        self.service.notifications.push = self.fake
        self.service.system_events.push = self.fake

    def tearDown(self):
        self.storage.close()
        self.dir.cleanup()

    def test_system_events_have_a_push_switch_on_by_default(self):
        events = self.service.system_events
        setting = events._setting('refuel_detected')
        self.assertTrue(setting['push'])
        self.assertIn('push', setting['switches'])
        self.assertNotIn('push', events._setting('trip_ai')['switches'])
        events.emit('refuel_detected', 'r1', 'Rifornimento: 30 L', 'dev', 1000)
        self.assertEqual(self.fake.sent[-1]['url'], '/app#costi')
        self.assertEqual(self.fake.sent[-1]['body'], 'Rifornimento: 30 L')
        events.update_setting('refuel_detected', {'push': False})
        self.assertFalse(events._setting('refuel_detected')['push'])
        events.emit('refuel_detected', 'r2', 'altro', 'dev', 2000)
        self.assertEqual(len(self.fake.sent), 1)
        with self.assertRaises(ValueError):
            events.update_setting('refuel_detected', {'push': 'yes'})

    def test_rules_push_only_when_asked(self):
        from test_notifications import v5
        n = self.service.notifications
        rule = n.create_rule({'metric': 'esp_temp_c', 'operator': '>', 'threshold': 70, 'severity': 'critical'}, 1_000_000)
        self.assertFalse(rule['push'])
        self.assertTrue(n.update_rule(rule['id'], {'push': True})['push'])
        self.service.ingest_hex_details(v5(1, esp_temp_x10=720).SerializeToString().hex(), received_at_ms=1_000_000)
        self.assertEqual(len(self.fake.sent), 1)
        self.assertEqual((self.fake.sent[0]['severity'], self.fake.sent[0]['url']), ('critical', '/app#notifiche'))
        with self.assertRaises(ValueError):
            n.update_rule(rule['id'], {'push': 1})

    def test_routes(self):
        from backend.notify.notification_api import NotificationRoutes
        routes = NotificationRoutes(self.service)
        status, body = routes.get('/api/notifications/push', {})
        self.assertEqual(status, 200)
        self.assertEqual(len(wp.unb64u(body['public_key'])), 65)
        self.assertEqual(routes.post('/api/notifications/push/test', {})[0], 409)        # nobody subscribed yet
        status, body = routes.post('/api/notifications/push/subscriptions', browser_subscription()[1])
        self.assertEqual(status, 201)
        self.assertEqual(routes.post('/api/notifications/push/test', {'id': body['item']['id']}), (202, {'queued': 1}))
        self.assertEqual(routes.delete(f'/api/notifications/push/subscriptions/{body["item"]["id"]}')[0], 200)
        self.assertEqual(routes.delete(f'/api/notifications/push/subscriptions/{body["item"]["id"]}')[0], 404)
        with self.assertRaises(ValueError):
            routes.post('/api/notifications/push/subscriptions', {'subscription': {'endpoint': 'https://evil.org/x'}})
        self.assertIn('push', routes.get('/api/notifications/system', {})[1]['items'][0])
