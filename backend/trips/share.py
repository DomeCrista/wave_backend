"""Link condivisi: un viaggio passato o la sessione Live in corso, senza accesso al resto del sito (WI-149, ADR-0140).

Un link è un token casuale da 256 bit di cui il database conosce solo lo SHA-256. Dispositivo e viaggio si leggono sempre dalla riga
del link, mai dall'indirizzo: chi ha il link vede quella risorsa e nient'altro (`/s/<token>...` in `api.py`).

- viaggio: vale fino alla scadenza scelta (o finché non si disattiva) e finché il viaggio esiste;
- Live: legata al viaggio fisico in corso; si chiude da sola, e per sempre, appena quel viaggio è chiuso (`COMPLETED`), ne comincia un
  altro, l'auto tace per 15 minuti o passano 24 ore. La chiusura si scrive: unire o modificare il viaggio dopo non la riapre.

Le risposte sono elenchi espliciti di campi: niente id del dispositivo, costi, commenti, rete. I segnali dell'auto escono solo come
serie della scheda Grafici (`/charts`, GUI-100, ADR-0162), senza posizioni.
"""
import logging
import math
import secrets
import threading
import time
from collections import OrderedDict

from backend.web.auth import TOKEN_RE, token_hash

log = logging.getLogger(__name__)

SCHEMA = """
CREATE TABLE IF NOT EXISTS share_links (
  id INTEGER PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('trip','live')),
  device_id TEXT NOT NULL,
  trip_id INTEGER NOT NULL,
  created_by INTEGER,
  created_at_ms INTEGER NOT NULL,
  expires_at_ms INTEGER,
  closed_at_ms INTEGER,
  closed_reason TEXT,
  opens INTEGER NOT NULL DEFAULT 0,
  last_open_ms INTEGER
);
CREATE INDEX IF NOT EXISTS share_links_open ON share_links(closed_at_ms, kind);
"""

LIVE_MAX_MS = 24 * 3600_000
LIVE_SILENCE_MS = 15 * 60_000           # come la sosta che chiude un viaggio: un'auto muta non tiene vivo il link
MAX_OPEN_LINKS = 50
KEEP_CLOSED_MS = 30 * 24 * 3600_000     # le righe chiuse restano un mese (il link dice perché non vale più), poi si tolgono
TRIP_TTLS_H = (24, 168, 720)            # scadenze offerte per un viaggio; None = senza scadenza
OPEN_COUNT_EVERY_MS = 60_000            # chi guarda non scrive nel database a ogni richiesta
MAX_POINTS = 1500
GAP_S = 5.0
LIVE_TTL_MS, TRACK_TTL_MS = 1000, 8000  # molti spettatori = una sola lettura
FRESH_MS = 2000
LIVE_DBC = {(781, 'P263_VehV_VPsvValWhlFrtL'): 2, (520, 'P000_Com_nEng'): 1, (840, 'P152_Gearbx_stGear'): 4}
TRIP_CACHE, LIVE_CACHE = 16, 16
TILE_MARGIN, TILE_FREE_ZOOM = 8, 8      # viaggio: tile entro 8 riquadri dal percorso (uno schermo largo); fino allo zoom 8 ovunque
TILE_BURST, TILE_PER_S = 400, 1.0       # per link, solo le tile da scaricare: quelle già in cache non contano
STATUS = {'unknown': 404, 'ended': 410, 'revoked': 410, 'expired': 410, 'removed': 410}


class ShareError(ValueError):
    def __init__(self, code, status=None, message=''):
        super().__init__(message or code)
        self.code, self.status = code, status or STATUS.get(code, 400)


def now_ms():
    return time.time_ns() // 1_000_000


def thin(rows, limit):
    """Al massimo `limit` elementi, sempre con il primo e l'ultimo."""
    if len(rows) <= limit:
        return rows
    step = (len(rows) - 1) / (limit - 1)
    return [rows[round(i * step)] for i in range(limit)]


class ShareService:
    def __init__(self, storage, trip_history, clock=now_ms, overviews=None):
        self.storage, self.history, self._clock = storage, trip_history, clock
        self.overviews = overviews   # OverviewStore (WI-175): la panoramica salvata evita di rileggere il grezzo
        self._trip_cache, self._live_cache = OrderedDict(), OrderedDict()
        self._trip_lock, self._live_lock = threading.Lock(), threading.Lock()
        self._tiles, self._tiles_lock = OrderedDict(), threading.Lock()   # id del link -> [tile ancora scaricabili, istante]
        with storage._lock:
            ready = storage.connection.execute("SELECT 1 FROM sqlite_master WHERE name='share_links'").fetchone()
        if not ready:
            with storage._lock, storage.connection:
                storage.connection.executescript(SCHEMA)

    # ---- stato -------------------------------------------------------------------------------------------------------
    @staticmethod
    def _trip(c, device, trip_id):
        """Riga del viaggio se esiste ancora come viaggio a sé (non unito a un altro, non rimosso)."""
        return c.execute("""SELECT * FROM physical_trips t WHERE t.id=? AND t.device_id=?
            AND NOT EXISTS(SELECT 1 FROM physical_trip_merges m WHERE m.source_trip_id=t.id)
            AND NOT EXISTS(SELECT 1 FROM physical_trip_management g WHERE g.trip_id=t.id AND g.status='removed')""",
                         (trip_id, device)).fetchone()

    @staticmethod
    def _running_id(c, device):
        """Id del viaggio dell'ultimo tratto dell'avvio in corso dell'ESP; None se l'analisi non l'ha ancora creato.
        Non il viaggio con l'id più alto: dividere o modificare un vecchio viaggio crea righe nuove."""
        row = c.execute("""SELECT s.trip_id FROM physical_trip_segments s JOIN devices d ON d.device_id=s.device_id AND s.boot_id=d.last_boot_id
            WHERE s.device_id=? ORDER BY length(s.end_us) DESC, s.end_us DESC, s.id DESC LIMIT 1""", (device,)).fetchone()
        return row[0] if row else None

    def _open_trip(self, c, device, now):
        """Il viaggio in corso: non chiuso e con dati recenti. None se non c'è una sessione Live."""
        running = self._running_id(c, device)
        trip = self._trip(c, device, running) if running is not None else None
        if trip is None or trip['state'] == 'COMPLETED' or self._silent(c, device, now):
            return None
        return trip

    @staticmethod
    def _silent(c, device, now):
        row = c.execute('SELECT last_seen_ms FROM devices WHERE device_id=?', (device,)).fetchone()
        return row is None or now - row[0] >= LIVE_SILENCE_MS

    def _ended(self, c, link, now):
        """Perché il link non vale più, o None."""
        if link['closed_at_ms'] is not None:
            return link['closed_reason'] or 'ended'
        if link['expires_at_ms'] is not None and now >= link['expires_at_ms']:
            return 'ended' if link['kind'] == 'live' else 'expired'
        if link['kind'] == 'trip':
            return None if self._trip(c, link['device_id'], link['trip_id']) is not None else 'removed'
        trip = self._trip(c, link['device_id'], link['trip_id'])
        if trip is None or trip['state'] == 'COMPLETED' or self._silent(c, link['device_id'], now):
            return 'ended'
        # Riavvio dell'ESP appena visto: finché l'analisi non dice di quale viaggio è, la pagina resta in attesa senza dati (vedi `_live`).
        return None if self._running_id(c, link['device_id']) in (None, link['trip_id']) else 'ended'

    def _close(self, link_id, reason, now):
        with self.storage._lock, self.storage.connection:
            return self.storage.connection.execute(
                'UPDATE share_links SET closed_at_ms=?, closed_reason=? WHERE id=? AND closed_at_ms IS NULL', (now, reason, link_id)).rowcount

    def sweep(self, now=None):
        """Chiude i link finiti anche se nessuno li apre (ciclo di `system-events`, 5 s)."""
        now = self._clock() if now is None else now
        with self.storage.reader() as c:
            links = c.execute('SELECT * FROM share_links WHERE closed_at_ms IS NULL').fetchall()
            ended = [(r['id'], reason) for r in links for reason in (self._ended(c, r, now),) if reason]
        for link_id, reason in ended:
            self._close(link_id, reason, now)
        return len(ended)

    # ---- per chi condivide -------------------------------------------------------------------------------------------
    def _item(self, c, r):
        return {'id': r['id'], 'kind': r['kind'], 'trip_id': r['trip_id'], 'title': self._title(c, r['trip_id']),
                'created_at_ms': r['created_at_ms'], 'expires_at_ms': r['expires_at_ms'] if r['kind'] == 'trip' else None,
                'opens': r['opens'], 'last_open_ms': r['last_open_ms']}

    def list(self):
        self.sweep()
        with self.storage.reader() as c:
            rows = c.execute('SELECT * FROM share_links WHERE closed_at_ms IS NULL ORDER BY id DESC').fetchall()
            return {'items': [self._item(c, r) for r in rows]}

    def create(self, data, user_id=None):
        if not isinstance(data, dict) or data.get('kind') not in ('trip', 'live'):
            raise ShareError('invalid_request', 400, 'kind deve essere «trip» o «live»')
        kind, device, now = data['kind'], data.get('device_id'), self._clock()
        if not isinstance(device, str) or not device:
            raise ShareError('invalid_request', 400, 'device_id mancante')
        self.sweep(now)
        with self.storage.reader() as c:
            live = self._open_trip(c, device, now)
            if kind == 'live':
                if live is None:
                    raise ShareError('no_live_session', 409, 'Nessun viaggio in corso: la diretta si condivide mentre l\'auto è in marcia. '
                                     'Se sei appena partito riprova tra mezzo minuto.')
                trip_id, expires = live['id'], now + LIVE_MAX_MS
            else:
                trip_id, hours = data.get('trip_id'), data.get('expires_hours')
                if isinstance(trip_id, bool) or not isinstance(trip_id, int) or not 0 < trip_id < 2 ** 63:
                    raise ShareError('invalid_request', 400, 'trip_id non valido')
                if hours is not None and (isinstance(hours, bool) or hours not in TRIP_TTLS_H):
                    raise ShareError('invalid_request', 400, 'Scadenza non valida')
                if self._trip(c, device, trip_id) is None:
                    raise ShareError('unknown_trip', 404, 'Viaggio non trovato')
                if live is not None and live['id'] == trip_id:
                    raise ShareError('trip_in_progress', 409, 'Il viaggio è ancora in corso: condividi la diretta dalla Live.')
                expires = None if hours is None else now + hours * 3600_000
        token = secrets.token_urlsafe(32)
        with self.storage._lock, self.storage.connection:
            c = self.storage.connection
            c.execute('DELETE FROM share_links WHERE closed_at_ms IS NOT NULL AND closed_at_ms<?', (now - KEEP_CLOSED_MS,))
            if c.execute('SELECT COUNT(*) FROM share_links WHERE closed_at_ms IS NULL').fetchone()[0] >= MAX_OPEN_LINKS:
                raise ShareError('too_many_links', 409, f'Ci sono già {MAX_OPEN_LINKS} link attivi: disattivane qualcuno dal Profilo.')
            link_id = c.execute('INSERT INTO share_links(token_hash, kind, device_id, trip_id, created_by, created_at_ms, expires_at_ms) '
                                'VALUES (?,?,?,?,?,?,?)', (token_hash(token), kind, device, trip_id, user_id, now, expires)).lastrowid
            item = self._item(c, c.execute('SELECT * FROM share_links WHERE id=?', (link_id,)).fetchone())
        return {'item': item, 'path': f'/s/{token}'}

    def revoke(self, link_id):
        return bool(self._close(link_id, 'revoked', self._clock()))

    # ---- per chi apre il link ----------------------------------------------------------------------------------------
    def resolve(self, token):
        """Riga del link se vale ancora, altrimenti ShareError con il motivo."""
        if not token or not TOKEN_RE.match(token):
            raise ShareError('unknown')
        now = self._clock()
        with self.storage.reader() as c:
            row = c.execute('SELECT * FROM share_links WHERE token_hash=?', (token_hash(token),)).fetchone()
            if row is None:
                raise ShareError('unknown')
            reason = self._ended(c, row, now)
        if reason:
            if row['closed_at_ms'] is None:
                self._close(row['id'], reason, now)
            raise ShareError(reason)
        return dict(row)

    def _count_open(self, link):
        now = self._clock()
        if link['last_open_ms'] is not None and now - link['last_open_ms'] < OPEN_COUNT_EVERY_MS:
            return
        with self.storage._lock, self.storage.connection:
            self.storage.connection.execute('UPDATE share_links SET opens=opens+1, last_open_ms=? WHERE id=?', (now, link['id']))

    @staticmethod
    def _title(c, trip_id):
        row = c.execute('SELECT t.name, (SELECT title FROM trip_titles WHERE trip_id=t.id) AS title FROM physical_trips t WHERE t.id=?',
                        (trip_id,)).fetchone()
        return (row['name'] or row['title'] or None) if row else None

    def data(self, token):
        """Primo caricamento della pagina condivisa."""
        link = self.resolve(token)
        self._count_open(link)
        with self.storage.reader() as c:
            title = self._title(c, link['trip_id'])
        base = {'kind': link['kind'], 'title': title}
        if link['kind'] == 'live':
            return base
        return {**base, 'expires_at_ms': link['expires_at_ms'], **self._trip_payload(link['device_id'], link['trip_id'])}

    def charts(self, token):
        """Serie della scheda Grafici del viaggio condiviso (GUI-100, ADR-0162): solo link di viaggio, mai posizioni né dispositivo."""
        from backend.trips.trip_api import chart_series
        from backend.trips.trip_overview import calculate_cached
        link = self.resolve(token)
        if link['kind'] != 'trip':
            raise ShareError('unknown')
        with self.storage.reader() as c:
            if not self.history.snapshots(c, link['device_id']).get(str(link['trip_id'])):
                raise ShareError('removed')
        series = chart_series(calculate_cached(self.history, self.overviews, link['device_id'], link['trip_id']))
        series.pop('trip_id', None)
        series.pop('version', None)
        return series

    # ---- mappa: limitata, perché le tile arrivano da OSM a nome di chi condivide ------------------------------------------
    def tile(self, token, proxy, z, x, y):
        """PNG della tile se il link vale, la zona è quella del viaggio e il link non ne ha già scaricate troppe."""
        link = self.resolve(token)
        if link['kind'] == 'trip' and z > TILE_FREE_ZOOM and not self._near(self._trip_payload(link['device_id'], link['trip_id'])['paths'], z, x, y):
            raise ShareError('tile_outside', 404)
        with self._tiles_lock:
            now = self._clock()
            left, at = self._tiles.get(link['id'], (TILE_BURST, now))
            left = min(TILE_BURST, left + max(0, now - at) / 1000 * TILE_PER_S)
            self._tiles[link['id']] = (left, now)
            self._tiles.move_to_end(link['id'])
            while len(self._tiles) > MAX_OPEN_LINKS:
                self._tiles.popitem(last=False)
        if left < 1:
            raise ShareError('too_many_tiles', 429)
        state, body = proxy.get(z, x, y)
        if state != 'hit':
            with self._tiles_lock:
                left, at = self._tiles.get(link['id'], (TILE_BURST, now))
                self._tiles[link['id']] = (left - 1, at)
        return body

    @staticmethod
    def _near(paths, z, x, y):
        points = [p for path in paths for p in path if p[1] is not None]
        if not points:
            return False
        n = 2 ** z
        col = lambda lon: (lon + 180) / 360 * n  # noqa: E731
        row = lambda lat: (1 - math.asinh(math.tan(math.radians(max(-85.05, min(85.05, lat))))) / math.pi) / 2 * n  # noqa: E731
        lats, lons = [p[1] for p in points], [p[2] for p in points]
        return (math.floor(col(min(lons))) - TILE_MARGIN <= x <= math.floor(col(max(lons))) + TILE_MARGIN
                and math.floor(row(max(lats))) - TILE_MARGIN <= y <= math.floor(row(min(lats))) + TILE_MARGIN)

    # ---- viaggio passato ---------------------------------------------------------------------------------------------
    def _rows(self, c, device, segments, clock):
        rows = self.history.observation_rows(c, device, segments)
        rows.sort(key=lambda r: (int(r['acquired_us']) + int(clock['offsets_us'][r['boot_id']]), r['message_id']))
        origin = int(clock['origin_us'])
        return [((int(r['acquired_us']) + int(clock['offsets_us'][r['boot_id']]) - origin) / 1e6, r) for r in rows]

    @staticmethod
    def _paths(timed):
        """Tratti `[[s, lat|null, lon|null, km/h|null], …]`, spezzati dove mancano dati: nessuna linea inventata sui buchi."""
        paths, previous = [], None
        for t, r in timed:
            if previous is None or t - previous > GAP_S:
                paths.append([])
            previous = t
            here = r['latitude'] is not None and r['longitude'] is not None
            paths[-1].append([round(t, 1), round(r['latitude'], 6) if here else None, round(r['longitude'], 6) if here else None,
                              None if r['speed'] is None else round(r['speed'], 1)])
        total = sum(len(p) for p in paths)
        if total > MAX_POINTS:
            paths = [thin(p, max(2, math.floor(len(p) * MAX_POINTS / total))) for p in paths]
        return paths

    def _trip_payload(self, device, trip_id):
        from backend.trips.trip_overview import calculate_cached
        with self.storage.reader() as c:
            snapshot = self.history.snapshots(c, device).get(str(trip_id))
            if not snapshot:
                raise ShareError('removed')
            key = (device, trip_id, self.history.etag(snapshot))
        with self._trip_lock:   # un calcolo alla volta: un link molto aperto non moltiplica il lavoro
            hit = self._trip_cache.get(key)
            if hit is not None:
                self._trip_cache.move_to_end(key)
                return hit
            overview = calculate_cached(self.history, self.overviews, device, trip_id)
            with self.storage.reader() as c:
                clock = self.history.clock(c, device, snapshot['segments'])
                timed = self._rows(c, device, snapshot['segments'], clock)
            _, distance, _ = self.history.observed_motion([r for _, r in timed], snapshot['segments'])
            payload = {'start_ms': int(clock['utc_start_us']) // 1000 if clock['utc_start_us'] else None,
                       'duration_s': round(clock['duration_ms'] / 1000), 'distance_km': None if distance is None else round(distance, 2),
                       'speed_mean_kmh': overview['speed_mean_kmh'], 'speed_max_kmh': overview['speed_max_kmh'],
                       'l_per_100km': overview['fuel']['l_per_100km'], 'paths': self._paths(timed)}
            self._trip_cache[key] = payload
            while len(self._trip_cache) > TRIP_CACHE:
                self._trip_cache.popitem(last=False)
            return payload

    # ---- Live --------------------------------------------------------------------------------------------------------
    def _cached(self, key, ttl, compute):
        with self._live_lock:
            hit, now = self._live_cache.get(key), self._clock()
            if hit is not None and 0 <= now - hit[0] < ttl:
                return hit[1]
            value = compute()
            self._live_cache[key] = (now, value)
            self._live_cache.move_to_end(key)
            while len(self._live_cache) > LIVE_CACHE:
                self._live_cache.popitem(last=False)
            return value

    def _live_link(self, token):
        link = self.resolve(token)
        if link['kind'] != 'live':
            raise ShareError('unknown')
        return link

    def live(self, token):
        link = self._live_link(token)
        return self._cached(('live', link['trip_id']), LIVE_TTL_MS, lambda: self._live(link['device_id'], link['trip_id']))

    def track(self, token):
        link = self._live_link(token)
        return self._cached(('track', link['trip_id']), TRACK_TTL_MS, lambda: self._track(link['device_id'], link['trip_id']))

    @staticmethod
    def _segments(c, trip_id):
        return [dict(r) for r in c.execute('SELECT * FROM physical_trip_segments WHERE trip_id=? ORDER BY id', (trip_id,))]

    def _track(self, device, trip_id):
        with self.storage.reader() as c:
            segments = self._segments(c, trip_id)
            rows = self.history.observation_rows(c, device, segments)
        order = {s['boot_id']: s['id'] for s in reversed(segments)}
        rows.sort(key=lambda r: (order[r['boot_id']], int(r['acquired_us'])))
        points = [[round(r['latitude'], 6), round(r['longitude'], 6)] for r in rows if r['latitude'] is not None and r['longitude'] is not None]
        _, distance, _ = self.history.observed_motion(rows, segments)
        return {'points': thin(points, MAX_POINTS), 'distance_km': None if distance is None else round(distance, 2)}

    def _live(self, device, trip_id):
        now = self._clock()
        waiting = {'online': False, 'age_ms': None, 'speed': None, 'rpm': None, 'gear': None, 'position': None, 'duration_s': None}
        snapshot = self.storage.get_live_snapshot(device, now)
        with self.storage.reader() as c:
            segments = self._segments(c, trip_id)
        if snapshot is None or not segments:
            return waiting
        # Il dato deve appartenere a QUESTO viaggio: stesso avvio dell'ESP e dopo l'inizio del suo tratto. Altrimenti si aspetta.
        uptime_us = int(snapshot['publish']['uptime_ms']) * 1000
        own = [s for s in segments if s['boot_id'] == str(snapshot['boot_id']) and int(s['start_us']) <= uptime_us]
        if not own:
            return waiting
        current = max(own, key=lambda s: int(s['start_us']))
        duration_us = uptime_us - int(current['start_us']) + sum(
            int(s['end_us']) - int(s['start_us']) for s in segments if s['id'] != current['id'])
        publish, online = snapshot['publish'], bool(snapshot['online'])
        fresh = lambda m: (online and m.get('quality') == 1 and m.get('age_ms') is not None  # noqa: E731
                           and (m['age_ms'] < FRESH_MS or m.get('retained') is True))
        values = {m['signal_id']: m['value'] for m in publish.get('measurements') or [] if fresh(m)}
        for m in publish.get('dbc_measurements') or []:   # stessi ripieghi di LiveModel.metric
            signal = LIVE_DBC.get((m.get('can_id'), m.get('signal_name')))
            if signal is not None and signal not in values and fresh(m):
                values[signal] = m['value']
        gps = publish.get('gps') or {}
        position = None
        if gps.get('fix_valid') and not gps.get('stale') and gps.get('latitude') is not None and gps.get('longitude') is not None:
            position = {'lat': round(gps['latitude'], 6), 'lon': round(gps['longitude'], 6), 'course': gps.get('course_deg')}
        whole = lambda v: None if v is None else round(v)  # noqa: E731
        return {'online': online, 'age_ms': snapshot['age_ms'], 'speed': whole(values.get(2)), 'rpm': whole(values.get(1)),
                'gear': whole(values.get(4)), 'position': position, 'duration_s': max(0, duration_us // 1_000_000)}
