"""Notifiche push sul telefono per la webapp (Web Push: RFC 8030 invio, RFC 8291 cifratura, RFC 8292 VAPID; WI-145, ADR-0130).

Il telefono (Safari su iPhone con la webapp aggiunta alla Home, o un browser Android/desktop) si iscrive dalla pagina e ci manda il
suo indirizzo push; il backend cifra ogni messaggio per quell'iscrizione e lo consegna al servizio push del produttore (Apple,
Google, Mozilla, Microsoft), che lo recapita anche a webapp chiusa. Niente librerie in più: `cryptography` c'è già (dipendenza di
google-auth) e l'invio usa `urllib` come il client Telegram. Le chiavi VAPID si generano da sole al primo uso e restano nel
database (o arrivano dalla variabile d'ambiente WAVECAR_VAPID_PRIVATE_KEY). Invii in un thread a parte: un servizio push lento non
blocca mai la telemetria.
"""
import base64
import hashlib
import heapq
import hmac
import itertools
import json
import logging
import os
import re
import threading
import time
import urllib.error
import urllib.request
from urllib.parse import urlsplit

try:
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    AVAILABLE = True
except ImportError:  # pragma: no cover - the image always has it; without it push is simply off
    AVAILABLE = False

log = logging.getLogger(__name__)

RECORD_SIZE = 4096
MAX_PAYLOAD = 3000           # bytes of JSON before encryption (the limit is 4096 per record)
TTL_S = 24 * 3600
JWT_LIFETIME_S = 12 * 3600
TIMEOUT_S = 10
RETRY_DELAYS_S = (30, 120, 600)
MAX_QUEUE = 300
MAX_SUBSCRIPTIONS = 20
MAX_FAILURES = 10            # consecutive failures before an endpoint is dropped
# Only the push services of the browser makers: the backend never posts to an arbitrary address taken from a request.
PUSH_HOSTS = ('push.apple.com', 'fcm.googleapis.com', 'android.googleapis.com', 'push.services.mozilla.com', 'notify.windows.com')
DEFAULT_SUBJECT = 'mailto:wave@localhost'

SCHEMA = """
CREATE TABLE IF NOT EXISTS push_subscriptions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    origin TEXT,
    label TEXT NOT NULL DEFAULT '',
    created_at_ms INTEGER NOT NULL,
    last_ok_ms INTEGER,
    last_error TEXT,
    failures INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS push_state (
    name TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
"""


def now_ms():
    return time.time_ns() // 1_000_000


# ---- encoding and crypto (pure functions, tested against the RFC 8291 example) ------------------------------------
def b64u(data):
    return base64.urlsafe_b64encode(data).rstrip(b'=').decode('ascii')


def unb64u(text):
    text = str(text).strip()
    return base64.urlsafe_b64decode(text + '=' * (-len(text) % 4))


def _hkdf(salt, ikm, info, length):
    """HKDF-SHA256 (RFC 5869) for outputs up to 32 bytes: one expand block is enough."""
    prk = hmac.new(salt, ikm, hashlib.sha256).digest()
    return hmac.new(prk, info + b'\x01', hashlib.sha256).digest()[:length]


def private_key(raw):
    return ec.derive_private_key(int.from_bytes(raw, 'big'), ec.SECP256R1())


def public_bytes(key):
    return key.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)


def generate_keys():
    """(private, public) VAPID keys, base64url: 32-byte scalar and 65-byte uncompressed point (the form browsers expect)."""
    key = ec.generate_private_key(ec.SECP256R1())
    return b64u(key.private_numbers().private_value.to_bytes(32, 'big')), b64u(public_bytes(key))


def encrypt(payload, p256dh, auth, salt=None, sender=None):
    """aes128gcm body of one record (RFC 8291 §3-4). `salt` and `sender` (private key) are injected only by the tests."""
    receiver = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), unb64u(p256dh))
    receiver_bytes = unb64u(p256dh)
    sender = sender or ec.generate_private_key(ec.SECP256R1())
    sender_bytes = public_bytes(sender)
    salt = salt or os.urandom(16)
    shared = sender.exchange(ec.ECDH(), receiver)
    ikm = _hkdf(unb64u(auth), shared, b'WebPush: info\x00' + receiver_bytes + sender_bytes, 32)
    cek = _hkdf(salt, ikm, b'Content-Encoding: aes128gcm\x00', 16)
    nonce = _hkdf(salt, ikm, b'Content-Encoding: nonce\x00', 12)
    ciphertext = AESGCM(cek).encrypt(nonce, payload + b'\x02', None)   # 0x02: last (and only) record, no padding
    return salt + RECORD_SIZE.to_bytes(4, 'big') + bytes([len(sender_bytes)]) + sender_bytes + ciphertext


def vapid_authorization(key, endpoint, subject, now_s):
    """`Authorization: vapid t=<JWT ES256>, k=<public key>` for the push service of `endpoint` (RFC 8292)."""
    parts = urlsplit(endpoint)
    header = b64u(json.dumps({'typ': 'JWT', 'alg': 'ES256'}, separators=(',', ':')).encode())
    claims = b64u(json.dumps({'aud': f'{parts.scheme}://{parts.netloc}', 'exp': int(now_s) + JWT_LIFETIME_S, 'sub': subject},
                             separators=(',', ':')).encode())
    signing_input = f'{header}.{claims}'.encode()
    r, s = decode_dss_signature(key.sign(signing_input, ec.ECDSA(hashes.SHA256())))
    token = f'{header}.{claims}.{b64u(r.to_bytes(32, "big") + s.to_bytes(32, "big"))}'
    return f'vapid t={token}, k={b64u(public_bytes(key))}'


def valid_endpoint(endpoint):
    if not isinstance(endpoint, str) or len(endpoint) > 1024:
        return False
    parts = urlsplit(endpoint)
    host = (parts.hostname or '').lower()
    return parts.scheme == 'https' and any(host == h or host.endswith('.' + h) for h in PUSH_HOSTS)


def _subject(origin):
    configured = os.environ.get('WAVECAR_VAPID_SUBJECT', '').strip()
    if configured.startswith(('mailto:', 'https://')):
        return configured
    return origin if origin else DEFAULT_SUBJECT


NEXT_ROUTE = re.compile(r'[a-z]+(/[a-z0-9]+)*')


def payload_json(title, body, url='/app', tag=None, severity='info', route='notifications'):
    """The JSON the service worker reads; the body is shortened so that the whole thing fits one record."""
    data = {'title': str(title)[:120], 'body': str(body), 'url': url if str(url).startswith('/') else '/app', 'tag': tag, 'severity': severity,
            'next': route if NEXT_ROUTE.fullmatch(str(route)) else 'notifications'}
    raw = json.dumps(data, ensure_ascii=False).encode()
    while len(raw) > MAX_PAYLOAD and data['body']:
        data['body'] = data['body'][:max(0, len(data['body']) - max(64, (len(raw) - MAX_PAYLOAD)))].rstrip() + '…'
        raw = json.dumps(data, ensure_ascii=False).encode()
    return raw


# ---- the service ------------------------------------------------------------------------------------------------
class PushService:
    def __init__(self, storage, opener=None, clock=now_ms, sleep=None):
        self.storage, self._clock = storage, clock
        self._open = opener or (lambda request: urllib.request.urlopen(request, timeout=TIMEOUT_S))
        self._lock = threading.Lock()
        self._wake = threading.Event()
        self._stop = threading.Event()
        self._thread = None
        self._queue, self._seq = [], itertools.count()
        self.sent = self.failed = self.dropped = 0
        self.last_error = None
        with storage._lock:
            ready = storage.connection.execute(
                "SELECT COUNT(*) FROM sqlite_master WHERE name IN ('push_subscriptions','push_state')").fetchone()[0] == 2
        if not ready:
            with storage._lock, storage.connection:
                storage.connection.executescript(SCHEMA)

    @property
    def enabled(self):
        return AVAILABLE

    # ---- keys --------------------------------------------------------------------------------------------------
    def _key(self):
        """The VAPID private key: environment first, otherwise the one generated once and kept in the database."""
        configured = os.environ.get('WAVECAR_VAPID_PRIVATE_KEY', '').strip()
        if configured:
            return private_key(unb64u(configured))
        with self.storage._lock:
            row = self.storage.connection.execute("SELECT value FROM push_state WHERE name='vapid_private'").fetchone()
        if row:
            return private_key(unb64u(row[0]))
        private, _ = generate_keys()
        with self.storage._lock, self.storage.connection:
            self.storage.connection.execute("INSERT OR IGNORE INTO push_state(name,value) VALUES('vapid_private',?)", (private,))
            row = self.storage.connection.execute("SELECT value FROM push_state WHERE name='vapid_private'").fetchone()
        return private_key(unb64u(row[0]))

    def public_key(self):
        return b64u(public_bytes(self._key())) if AVAILABLE else None

    # ---- subscriptions -----------------------------------------------------------------------------------------
    @staticmethod
    def _row(row):
        return {'id': row['id'], 'label': row['label'], 'service': (urlsplit(row['endpoint']).hostname or ''),
                'created_at_ms': row['created_at_ms'], 'last_ok_ms': row['last_ok_ms'], 'last_error': row['last_error'],
                'failures': row['failures']}

    def subscriptions(self):
        with self.storage._lock:
            rows = self.storage.connection.execute('SELECT * FROM push_subscriptions ORDER BY id').fetchall()
        return [self._row(r) for r in rows]

    def subscribe(self, data):
        """{subscription:{endpoint, keys:{p256dh, auth}}, label?, origin?} -> the stored subscription (same endpoint = updated)."""
        if not AVAILABLE:
            raise ValueError('push is not available on this server')
        if not isinstance(data, dict) or not isinstance(data.get('subscription'), dict):
            raise ValueError('subscription object required')
        sub, keys = data['subscription'], data['subscription'].get('keys') or {}
        endpoint, p256dh, auth = sub.get('endpoint'), keys.get('p256dh'), keys.get('auth')
        if not valid_endpoint(endpoint):
            raise ValueError('endpoint must be an https address of a browser push service')
        try:
            point, secret = unb64u(p256dh), unb64u(auth)
            ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), point)
        except Exception as exc:  # noqa: BLE001 - any decoding problem is a bad request
            raise ValueError('keys.p256dh and keys.auth must be valid base64url keys') from exc
        if len(point) != 65 or len(secret) != 16:
            raise ValueError('keys.p256dh and keys.auth have the wrong length')
        label = re.sub(r'\s+', ' ', str(data.get('label') or '')).strip()[:60]
        origin = data.get('origin')
        origin = origin if isinstance(origin, str) and re.fullmatch(r'https://[A-Za-z0-9.-]{1,253}(:\d{1,5})?', origin) else None
        now = self._clock()
        with self.storage._lock, self.storage.connection:
            c = self.storage.connection
            if c.execute('SELECT 1 FROM push_subscriptions WHERE endpoint=?', (endpoint,)).fetchone() is None and \
                    c.execute('SELECT COUNT(*) FROM push_subscriptions').fetchone()[0] >= MAX_SUBSCRIPTIONS:
                raise ValueError(f'at most {MAX_SUBSCRIPTIONS} devices')
            c.execute("""INSERT INTO push_subscriptions(endpoint,p256dh,auth,origin,label,created_at_ms) VALUES(?,?,?,?,?,?)
                         ON CONFLICT(endpoint) DO UPDATE SET p256dh=excluded.p256dh, auth=excluded.auth, origin=excluded.origin,
                         label=excluded.label, failures=0, last_error=NULL""", (endpoint, p256dh, auth, origin, label, now))
            row = c.execute('SELECT * FROM push_subscriptions WHERE endpoint=?', (endpoint,)).fetchone()
        return self._row(row)

    def unsubscribe(self, subscription_id):
        with self.storage._lock, self.storage.connection:
            return self.storage.connection.execute('DELETE FROM push_subscriptions WHERE id=?', (subscription_id,)).rowcount > 0

    def status(self):
        with self._lock:
            pending = len(self._queue)
        return {'enabled': AVAILABLE, 'public_key': self.public_key(), 'subscriptions': self.subscriptions() if AVAILABLE else [],
                'pending': pending, 'sent': self.sent, 'failed': self.failed, 'dropped': self.dropped, 'last_error': self.last_error}

    # ---- sending -----------------------------------------------------------------------------------------------
    def send(self, title, body, url='/app', tag=None, severity='info', only=None, route='notifications'):
        """Queue one notification for every subscribed device (or only for subscription `only`). Returns how many were queued."""
        if not AVAILABLE:
            return 0
        with self.storage._lock:
            ids = [r[0] for r in self.storage.connection.execute(
                'SELECT id FROM push_subscriptions' + (' WHERE id=?' if only is not None else ''), (() if only is None else (only,)))]
        raw = payload_json(title, body, url, tag, severity, route)
        urgency = 'high' if severity == 'critical' else 'normal'
        queued = 0
        with self._lock:
            for sub_id in ids:
                if len(self._queue) >= MAX_QUEUE:
                    self.dropped += 1
                    continue
                heapq.heappush(self._queue, (0, next(self._seq), sub_id, raw, urgency, 0))
                queued += 1
        self._wake.set()
        return queued

    def process_next(self, now_s=None):
        """Deliver the first due message; False when nothing is due (used by the worker and by the tests)."""
        now_s = time.time() if now_s is None else now_s
        with self._lock:
            if not self._queue or self._queue[0][0] > now_s:
                return False
            _, _, sub_id, raw, urgency, attempt = heapq.heappop(self._queue)
        with self.storage._lock:
            row = self.storage.connection.execute('SELECT * FROM push_subscriptions WHERE id=?', (sub_id,)).fetchone()
        if row is None:
            return True
        outcome, detail = self._deliver(row, raw, urgency, now_s)
        with self.storage._lock, self.storage.connection:
            c = self.storage.connection
            if outcome == 'ok':
                self.sent += 1
                c.execute('UPDATE push_subscriptions SET last_ok_ms=?, last_error=NULL, failures=0 WHERE id=?', (self._clock(), sub_id))
            elif outcome == 'gone':
                self.failed += 1
                c.execute('DELETE FROM push_subscriptions WHERE id=?', (sub_id,))
                log.info('push subscription %s removed by the push service (%s)', sub_id, detail)
            else:
                self.failed += 1
                self.last_error = detail
                failures = row['failures'] + 1
                if failures >= MAX_FAILURES:
                    c.execute('DELETE FROM push_subscriptions WHERE id=?', (sub_id,))
                else:
                    c.execute('UPDATE push_subscriptions SET last_error=?, failures=? WHERE id=?', (detail[:200], failures, sub_id))
                if outcome == 'retry' and attempt < len(RETRY_DELAYS_S) and failures < MAX_FAILURES:
                    with self._lock:
                        heapq.heappush(self._queue, (now_s + RETRY_DELAYS_S[attempt], next(self._seq), sub_id, raw, urgency, attempt + 1))
        return True

    def _deliver(self, row, raw, urgency, now_s):
        """('ok'|'gone'|'retry'|'error', detail)."""
        try:
            body = encrypt(raw, row['p256dh'], row['auth'])
            request = urllib.request.Request(row['endpoint'], data=body, method='POST', headers={
                'Content-Type': 'application/octet-stream', 'Content-Encoding': 'aes128gcm', 'TTL': str(TTL_S), 'Urgency': urgency,
                'Authorization': vapid_authorization(self._key(), row['endpoint'], _subject(row['origin']), now_s)})
            with self._open(request) as response:
                status = getattr(response, 'status', 201)
            return ('ok', str(status)) if 200 <= status < 300 else ('error', f'HTTP {status}')
        except urllib.error.HTTPError as exc:
            reason = ''
            try:
                reason = exc.read(300).decode('utf-8', 'replace')
            except Exception:  # noqa: BLE001 - the body is only a hint
                pass
            detail = f'HTTP {exc.code} {reason}'.strip()
            if exc.code in (404, 410):
                return 'gone', detail
            if exc.code == 429 or exc.code >= 500:
                return 'retry', detail
            return 'error', detail
        except (urllib.error.URLError, OSError, TimeoutError) as exc:
            return 'retry', f'network: {exc}'[:200]

    # ---- worker ------------------------------------------------------------------------------------------------
    def _work(self):
        while not self._stop.is_set():
            try:
                busy = self.process_next()
            except Exception:  # noqa: BLE001 - the sender must outlive any single failure
                log.exception('push sender error')
                busy = False
            if not busy:
                self._wake.wait(5)
                self._wake.clear()

    def start(self):
        if AVAILABLE and self._thread is None:
            self._thread = threading.Thread(target=self._work, name='push-sender', daemon=True)
            self._thread.start()

    def close(self):
        self._stop.set()
        self._wake.set()
        if self._thread is not None:
            self._thread.join(5)


# Where a notification opens the webapp: the screen that shows what the notification is about.
APP_LINKS = {'geofence_enter': '/app#auto', 'geofence_exit': '/app#auto', 'trip_started': '/app#auto', 'parking_saved': '/app#auto', 'trip_finished': '/app#viaggio/{key}', 'refuel_detected': '/app#costi',
             'week_summary': '/app#viaggi', 'maintenance_due': '/app#altro', 'tyres_check': '/app#altro', 'release': '/app#altro', 'engine_lamp': '/app#altro', 'engine_fault': '/app#altro'}


def app_link(kind, key=None):
    link = APP_LINKS.get(kind, '/app#notifiche')
    return link.replace('{key}', str(key)) if '{key}' in link and str(key).isdigit() else link.replace('#viaggio/{key}', '#viaggi')


# The same screens as routes of the Next interface (ADR-0146). A message carries both: the classic webapp reads `url`, Next reads `next`.
NEXT_LINKS = {'geofence_enter': 'home', 'geofence_exit': 'home', 'trip_started': 'live', 'parking_saved': 'home', 'trip_finished': 'trips/{key}',
              'refuel_detected': 'spese/fuel/{key}', 'week_summary': 'trips', 'maintenance_due': 'spese/maint', 'tyres_check': 'spese/maint', 'release': 'system', 'engine_lamp': 'spese/maint', 'engine_fault': 'spese/maint'}


def next_route(kind, key=None):
    route = NEXT_LINKS.get(kind, 'notifications')
    return route.replace('{key}', str(key)) if str(key).isdigit() else route.replace('/{key}', '')
