"""Accesso con utente e password per l'interfaccia Next (WI-146, ADR-0132).

Utenti e sessioni nel database; la password è salvata solo come hash PBKDF2-SHA256 (stdlib), il cookie di sessione
porta un token casuale di cui il database conosce solo lo SHA-256. «Ricordami» = cookie persistente con scadenza
che scorre (30 giorni dall'ultimo uso); senza, cookie di sessione del browser e scadenza dopo 12 ore di inattività.
Gli utenti si creano da riga di comando (`python -m backend.web.auth --database … add-user …`, password da stdin):
nessuna credenziale nel repository.
"""
import argparse
import base64
import getpass
import hashlib
import hmac
import re
import secrets
import sqlite3
import sys
import threading
import time

SCHEMA = """
CREATE TABLE IF NOT EXISTS auth_users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  first_name TEXT NOT NULL DEFAULT '',
  last_name TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL CHECK (role IN ('admin','user')),
  password_hash TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  password_changed_at_ms INTEGER NOT NULL,
  last_login_at_ms INTEGER
);
CREATE TABLE IF NOT EXISTS auth_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES auth_users(id),
  remember INTEGER NOT NULL,
  created_at_ms INTEGER NOT NULL,
  last_seen_ms INTEGER NOT NULL,
  expires_at_ms INTEGER NOT NULL,
  user_agent TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS auth_sessions_user ON auth_sessions(user_id, last_seen_ms);
"""

COOKIE = 'wave_session'
REMEMBER_TTL_MS = 30 * 24 * 3600 * 1000
SESSION_TTL_MS = 12 * 3600 * 1000
RENEW_EVERY_MS = 3600 * 1000            # la scadenza scorre al massimo una volta l'ora (una scrittura, non una per richiesta)
MAX_SESSIONS_PER_USER = 20
PBKDF2_ITERATIONS = 600_000
PASSWORD_MIN, PASSWORD_MAX = 6, 256
FAIL_LIMIT, FAIL_WINDOW_MS = 5, 15 * 60 * 1000
IP_FAIL_LIMIT = 20                      # errori per indirizzo nella stessa finestra, su qualsiasi username
SESSION_CACHE_MS, SESSION_CACHE_MAX = 30_000, 256   # sessioni già controllate: ogni richiesta del sito passa di qui, senza prendere il lock del DB
ROLES = ('admin', 'user')
EMAIL_RE = re.compile(r'^[^@\s]{1,64}@[^@\s]{1,190}\.[^@\s.]{2,}$')
USERNAME_RE = re.compile(r'^[A-Za-z0-9._-]{3,40}$')
TOKEN_RE = re.compile(r'^[A-Za-z0-9_-]{20,128}$')


class AuthError(ValueError):
    """Errore con codice per l'API (400 se non diversamente indicato)."""
    def __init__(self, code, message, status=400):
        super().__init__(message)
        self.code, self.status = code, status


def now_ms():
    return time.time_ns() // 1_000_000


def _b64(raw):
    return base64.b64encode(raw).decode('ascii')


def hash_password(password, iterations=None, salt=None):
    iterations = iterations or PBKDF2_ITERATIONS
    salt = salt or secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac('sha256', password.encode('utf-8'), salt, iterations)
    return f'pbkdf2_sha256${iterations}${_b64(salt)}${_b64(digest)}'


def verify_password(password, stored):
    try:
        scheme, iterations, salt, digest = stored.split('$')
        if scheme != 'pbkdf2_sha256':
            return False
        expected = base64.b64decode(digest)
        actual = hashlib.pbkdf2_hmac('sha256', password.encode('utf-8'), base64.b64decode(salt), int(iterations))
    except (ValueError, TypeError):
        return False
    return hmac.compare_digest(actual, expected)


def token_hash(token):
    return hashlib.sha256(token.encode('ascii')).hexdigest()


def _text(value, name, limit):
    if not isinstance(value, str):
        raise AuthError('invalid_profile', f'{name} deve essere un testo')
    value = value.strip()
    if len(value) > limit:
        raise AuthError('invalid_profile', f'{name}: al massimo {limit} caratteri')
    return value


def _password(value):
    if not isinstance(value, str) or not (PASSWORD_MIN <= len(value) <= PASSWORD_MAX):
        raise AuthError('weak_password', f'La password deve avere da {PASSWORD_MIN} a {PASSWORD_MAX} caratteri')
    return value


def _email(value):
    value = _text(value, 'Email', 254)
    if value and not EMAIL_RE.match(value):
        raise AuthError('invalid_email', 'Indirizzo email non valido')
    return value


class AuthService:
    def __init__(self, storage, clock=now_ms, iterations=None):
        self.storage, self._clock, self._iterations = storage, clock, iterations
        self._fails, self._fails_lock = {}, threading.Lock()
        self._cache, self._cache_lock = {}, threading.Lock()
        with storage._lock:
            ready = storage.connection.execute(
                "SELECT COUNT(*) FROM sqlite_master WHERE name IN ('auth_users','auth_sessions')").fetchone()[0] == 2
        if not ready:
            with storage._lock, storage.connection:
                storage.connection.executescript(SCHEMA)
        self._dummy = None   # hash fittizio (creato al primo login): tempo costante anche per utenti inesistenti

    # ---- utenti ------------------------------------------------------------------------------------------------------
    @staticmethod
    def _user(row):
        if row is None:
            return None
        keys = ('id', 'username', 'first_name', 'last_name', 'email', 'role', 'created_at_ms', 'updated_at_ms',
                'password_changed_at_ms', 'last_login_at_ms')
        return dict(zip(keys, row))

    _COLUMNS = ('id, username, first_name, last_name, email, role, created_at_ms, updated_at_ms, '
                'password_changed_at_ms, last_login_at_ms')

    def user(self, user_id):
        with self.storage._lock:
            return self._user(self.storage.connection.execute(
                f'SELECT {self._COLUMNS} FROM auth_users WHERE id=?', (user_id,)).fetchone())

    def users_count(self):
        with self.storage._lock:
            return self.storage.connection.execute('SELECT COUNT(*) FROM auth_users').fetchone()[0]

    def add_user(self, username, password, *, first_name='', last_name='', email='', role='user'):
        if not isinstance(username, str) or not USERNAME_RE.match(username):
            raise AuthError('invalid_username', 'Username: da 3 a 40 caratteri tra lettere, numeri, punto, trattino e trattino basso')
        if role not in ROLES:
            raise AuthError('invalid_role', f'Ruolo non valido: {role}')
        first, last, mail = _text(first_name, 'Nome', 80), _text(last_name, 'Cognome', 80), _email(email)
        stored, now = hash_password(_password(password), self._iterations), self._clock()
        try:
            with self.storage._lock, self.storage.connection:
                cur = self.storage.connection.execute(
                    'INSERT INTO auth_users(username, first_name, last_name, email, role, password_hash, created_at_ms, updated_at_ms, '
                    'password_changed_at_ms) VALUES (?,?,?,?,?,?,?,?,?)', (username, first, last, mail, role, stored, now, now, now))
        except sqlite3.IntegrityError as exc:
            raise AuthError('username_taken', 'Username già in uso', 409) from exc
        return self.user(cur.lastrowid)

    def update_profile(self, user_id, data):
        if not isinstance(data, dict):
            raise AuthError('invalid_profile', 'Il corpo deve essere un oggetto JSON')
        current = self.user(user_id)
        if current is None:
            raise AuthError('unauthorized', 'Sessione non valida', 401)
        first = _text(data.get('first_name', current['first_name']), 'Nome', 80)
        last = _text(data.get('last_name', current['last_name']), 'Cognome', 80)
        mail = _email(data.get('email', current['email']))
        if not first or not last:
            raise AuthError('invalid_profile', 'Nome e cognome sono obbligatori')
        with self.storage._lock, self.storage.connection:
            self.storage.connection.execute('UPDATE auth_users SET first_name=?, last_name=?, email=?, updated_at_ms=? WHERE id=?',
                                            (first, last, mail, self._clock(), user_id))
        self._forget(user_id=user_id)
        return self.user(user_id)

    def set_password(self, user_id, password):
        stored, now = hash_password(_password(password), self._iterations), self._clock()
        with self.storage._lock, self.storage.connection:
            changed = self.storage.connection.execute(
                'UPDATE auth_users SET password_hash=?, password_changed_at_ms=?, updated_at_ms=? WHERE id=?',
                (stored, now, now, user_id)).rowcount
        return bool(changed)

    def change_password(self, user_id, current, new, keep_token):
        with self.storage._lock:
            row = self.storage.connection.execute('SELECT password_hash FROM auth_users WHERE id=?', (user_id,)).fetchone()
        if row is None:
            raise AuthError('unauthorized', 'Sessione non valida', 401)
        if not isinstance(current, str) or not verify_password(current, row[0]):
            raise AuthError('wrong_password', 'La password attuale non è corretta', 403)
        self.set_password(user_id, new)
        return self.revoke_others(user_id, keep_token)

    # ---- accesso ------------------------------------------------------------------------------------------------------
    def _throttled(self, key, now, limit=FAIL_LIMIT):
        with self._fails_lock:
            recent = [t for t in self._fails.get(key, ()) if now - t < FAIL_WINDOW_MS]
            if recent:
                self._fails[key] = recent
            else:
                self._fails.pop(key, None)
            return len(recent) >= limit

    def _failed(self, key, now):
        with self._fails_lock:
            if len(self._fails) > 1000 and key not in self._fails:   # limitato: si dimentica il più vecchio
                self._fails.pop(next(iter(self._fails)))
            self._fails.setdefault(key, []).append(now)

    def login(self, username, password, remember=False, user_agent='', client_ip=None):
        """Restituisce (utente, token) o solleva AuthError 401/429."""
        now, ip_key = self._clock(), f'ip:{client_ip}' if client_ip else None
        if ip_key and self._throttled(ip_key, now, IP_FAIL_LIMIT):
            raise AuthError('too_many_attempts', 'Troppi tentativi: riprova tra qualche minuto', 429)
        if not isinstance(username, str) or not isinstance(password, str) or not username.strip() or len(password) > PASSWORD_MAX:
            if ip_key:
                self._failed(ip_key, now)
            raise AuthError('invalid_credentials', 'Username o password non corretti', 401)
        key = username.strip().lower()[:64]
        if self._throttled(key, now):
            raise AuthError('too_many_attempts', 'Troppi tentativi: riprova tra qualche minuto', 429)
        with self.storage._lock:
            row = self.storage.connection.execute('SELECT id, password_hash FROM auth_users WHERE username=?', (username.strip(),)).fetchone()
        if row is None and self._dummy is None:
            self._dummy = hash_password(secrets.token_urlsafe(12), self._iterations)
        ok = verify_password(password, row[1] if row else self._dummy) and row is not None
        if not ok:
            self._failed(key, now)
            if ip_key:
                self._failed(ip_key, now)
            raise AuthError('invalid_credentials', 'Username o password non corretti', 401)
        with self._fails_lock:
            self._fails.pop(key, None)
        token = secrets.token_urlsafe(32)
        ttl = REMEMBER_TTL_MS if remember else SESSION_TTL_MS
        with self.storage._lock, self.storage.connection:
            c = self.storage.connection
            c.execute('DELETE FROM auth_sessions WHERE expires_at_ms<=?', (now,))
            c.execute('INSERT INTO auth_sessions(token_hash, user_id, remember, created_at_ms, last_seen_ms, expires_at_ms, user_agent) '
                      'VALUES (?,?,?,?,?,?,?)', (token_hash(token), row[0], int(bool(remember)), now, now, now + ttl, str(user_agent or '')[:300]))
            c.execute('DELETE FROM auth_sessions WHERE user_id=? AND token_hash NOT IN '
                      '(SELECT token_hash FROM auth_sessions WHERE user_id=? ORDER BY last_seen_ms DESC LIMIT ?)',
                      (row[0], row[0], MAX_SESSIONS_PER_USER))
            c.execute('UPDATE auth_users SET last_login_at_ms=? WHERE id=?', (now, row[0]))
        return self.user(row[0]), token

    def _forget(self, user_id=None, key=None, keep=None):
        with self._cache_lock:
            for k, v in list(self._cache.items()):
                if k == key or (user_id is not None and v[0]['id'] == user_id and k != keep):
                    del self._cache[k]

    def session(self, token):
        """Utente della sessione (con `remember` e `renewed`) o None se il token non vale.
        Una sessione appena controllata vale per SESSION_CACHE_MS senza rileggere il DB; uscita, cambio password e profilo la tolgono subito."""
        if not token or not TOKEN_RE.match(token):
            return None
        now, key = self._clock(), token_hash(token)
        with self._cache_lock:
            hit = self._cache.get(key)
        if hit and now - hit[1] < SESSION_CACHE_MS and hit[2] > now:
            return {**hit[0], 'renewed': False}
        user = self._session(key, now)
        with self._cache_lock:
            if user is None:
                self._cache.pop(key, None)
            else:
                if len(self._cache) >= SESSION_CACHE_MAX and key not in self._cache:
                    self._cache.pop(next(iter(self._cache)))
                self._cache[key] = ({k: v for k, v in user.items() if k not in ('renewed', 'expires_at_ms')}, now, user['expires_at_ms'])
        return None if user is None else {k: v for k, v in user.items() if k != 'expires_at_ms'}

    def _session(self, key, now):
        with self.storage._lock:
            row = self.storage.connection.execute(
                'SELECT user_id, remember, last_seen_ms, expires_at_ms FROM auth_sessions WHERE token_hash=?', (key,)).fetchone()
        if row is None or row[3] <= now:
            return None
        renewed = now - row[2] >= RENEW_EVERY_MS
        if renewed:
            with self.storage.neutral_write() as c:   # auth_sessions non entra nelle letture in cache
                c.execute('UPDATE auth_sessions SET last_seen_ms=?, expires_at_ms=? WHERE token_hash=?',
                          (now, now + (REMEMBER_TTL_MS if row[1] else SESSION_TTL_MS), key))
        user = self.user(row[0])
        if user is None:
            return None
        expires = now + (REMEMBER_TTL_MS if row[1] else SESSION_TTL_MS) if renewed else row[3]
        return {**user, 'remember': bool(row[1]), 'renewed': renewed, 'expires_at_ms': expires}

    def logout(self, token):
        if token and TOKEN_RE.match(token):
            self._forget(key=token_hash(token))
            with self.storage._lock, self.storage.connection:
                self.storage.connection.execute('DELETE FROM auth_sessions WHERE token_hash=?', (token_hash(token),))

    def sessions(self, user_id, current_token):
        current = token_hash(current_token) if current_token else None
        with self.storage._lock:
            rows = self.storage.connection.execute(
                'SELECT token_hash, remember, created_at_ms, last_seen_ms, expires_at_ms, user_agent FROM auth_sessions '
                'WHERE user_id=? AND expires_at_ms>? ORDER BY last_seen_ms DESC', (user_id, self._clock())).fetchall()
        return [{'id': r[0][:12], 'remember': bool(r[1]), 'created_at_ms': r[2], 'last_seen_ms': r[3], 'expires_at_ms': r[4],
                 'user_agent': r[5], 'current': r[0] == current} for r in rows]

    def revoke_others(self, user_id, keep_token):
        keep = token_hash(keep_token) if keep_token else ''
        self._forget(user_id=user_id, keep=keep)
        with self.storage._lock, self.storage.connection:
            return self.storage.connection.execute('DELETE FROM auth_sessions WHERE user_id=? AND token_hash<>?', (user_id, keep)).rowcount


def public_user(user):
    return {k: user[k] for k in ('username', 'first_name', 'last_name', 'email', 'role', 'created_at_ms', 'last_login_at_ms',
                                 'password_changed_at_ms')} | ({'remember': user['remember']} if 'remember' in user else {})


# ---- riga di comando: creare utenti e reimpostare password (dentro il container: docker exec -i wave-backend python -m backend.web.auth …) ----
class _Db:
    def __init__(self, path):
        self._lock = threading.RLock()
        self.connection = sqlite3.connect(path, timeout=30, check_same_thread=False)
        self.connection.execute('PRAGMA busy_timeout=30000')


def _read_password(args):
    if args.password_stdin or not sys.stdin.isatty():
        return sys.stdin.readline().rstrip('\r\n')
    first = getpass.getpass('Password: ')
    if first != getpass.getpass('Ripeti la password: '):
        raise SystemExit('Le password non coincidono')
    return first


def main(argv=None):
    parser = argparse.ArgumentParser(prog='python -m backend.web.auth', description='Utenti dell\'interfaccia Next')
    parser.add_argument('--database', required=True)
    sub = parser.add_subparsers(dest='cmd', required=True)
    add = sub.add_parser('add-user', help='crea un utente (password da stdin o richiesta)')
    add.add_argument('--username', required=True)
    add.add_argument('--first-name', default='')
    add.add_argument('--last-name', default='')
    add.add_argument('--email', default='')
    add.add_argument('--role', choices=ROLES, default='user')
    add.add_argument('--password-stdin', action='store_true')
    reset = sub.add_parser('set-password', help='reimposta la password e chiude tutte le sessioni')
    reset.add_argument('--username', required=True)
    reset.add_argument('--password-stdin', action='store_true')
    sub.add_parser('list', help='elenca gli utenti')
    args = parser.parse_args(argv)
    auth = AuthService(_Db(args.database))
    try:
        if args.cmd == 'add-user':
            user = auth.add_user(args.username, _read_password(args), first_name=args.first_name, last_name=args.last_name,
                                 email=args.email, role=args.role)
            print(f"creato l'utente {user['username']} ({user['role']})")
        elif args.cmd == 'set-password':
            with auth.storage._lock:
                row = auth.storage.connection.execute('SELECT id FROM auth_users WHERE username=?', (args.username,)).fetchone()
            if row is None:
                raise SystemExit(f'utente inesistente: {args.username}')
            auth.set_password(row[0], _read_password(args))
            auth.revoke_others(row[0], None)
            print(f"password di {args.username} reimpostata; sessioni chiuse")
        else:
            with auth.storage._lock:
                for row in auth.storage.connection.execute('SELECT username, role, first_name, last_name FROM auth_users ORDER BY id'):
                    print(f'{row[0]}\t{row[1]}\t{row[2]} {row[3]}')
    except AuthError as exc:
        raise SystemExit(str(exc)) from exc
    finally:
        auth.storage.connection.close()
    return 0


if __name__ == '__main__':
    sys.exit(main())
