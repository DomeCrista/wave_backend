"""Zone (geofence): l'auto entra o esce da un cerchio sulla mappa (WI-150, ADR-0141).

Si valuta a ogni messaggio accettato, come le regole di notifica: tutto in memoria, si scrive solo quando lo stato cambia.
- Un passaggio vale se due fix GPS diversi di seguito dicono la stessa cosa, e per uscire bisogna superare il raggio più un margine:
  il GPS che balla sul bordo non genera notifiche.
- La prima volta lo stato si registra in silenzio (zona nuova, spostata o riattivata, avvio dopo l'aggiornamento): non è una notizia.
- Lo stato resta nel database: la partenza da casa si vede anche dopo una notte di auto spenta o un riavvio del backend.
L'ESP manda la posizione solo con l'auto accesa: da parcheggiata nessun passaggio può essere visto.
"""
import logging
import math
import threading
import time
import unicodedata

log = logging.getLogger(__name__)

SCHEMA = """
CREATE TABLE IF NOT EXISTS geofences (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  latitude REAL NOT NULL,
  longitude REAL NOT NULL,
  radius_m REAL NOT NULL,
  notify_enter INTEGER NOT NULL DEFAULT 1,
  notify_exit INTEGER NOT NULL DEFAULT 1,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS geofence_state (
  zone_id INTEGER NOT NULL,
  device_id TEXT NOT NULL,
  inside INTEGER NOT NULL,
  since_ms INTEGER NOT NULL,
  known INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (zone_id, device_id)
);
CREATE TABLE IF NOT EXISTS geofence_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  zone_id INTEGER NOT NULL,
  zone_name TEXT NOT NULL,
  device_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('enter','exit')),
  at_ms INTEGER NOT NULL,
  latitude REAL NOT NULL,
  longitude REAL NOT NULL,
  stay_ms INTEGER
);
"""

MAX_ZONES, MAX_EVENTS = 50, 1000
RADIUS_M = (100, 20_000)                # sotto i 100 m un fix al secondo in velocità può saltare la zona
CONFIRM_FIXES = 2
MAX_FIX_AGE_MS, MAX_HDOP = 3000, 5.0
MAX_DEVICES = 64
FIELDS = ('id', 'name', 'latitude', 'longitude', 'radius_m', 'notify_enter', 'notify_exit', 'enabled', 'created_at_ms', 'updated_at_ms')


def now_ms():
    return time.time_ns() // 1_000_000


def distance_m(lat1, lon1, lat2, lon2):
    """Distanza sulla sfera (haversine)."""
    p1, p2 = math.radians(lat1), math.radians(lat2)
    a = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lon2 - lon1) / 2) ** 2
    return 2 * 6_371_000 * math.asin(min(1.0, math.sqrt(a)))


def exit_margin_m(radius_m):
    return min(150.0, max(30.0, radius_m * 0.15))


def is_inside(distance, radius_m, was_inside):
    return distance <= radius_m + (exit_margin_m(radius_m) if was_inside else 0)


def usable_fix(gps):
    """(lat, lon, fix_uptime_ms) di un fix attendibile, o None: assente, vecchio o impreciso non dice né dentro né fuori."""
    if gps is None or not gps.fix_valid or gps.stale or gps.age_ms > MAX_FIX_AGE_MS:
        return None
    lat, lon = float(gps.latitude), float(gps.longitude)
    if not (math.isfinite(lat) and math.isfinite(lon) and abs(lat) <= 90 and abs(lon) <= 180) or (lat == 0 and lon == 0):
        return None
    if gps.hdop_valid and gps.hdop > MAX_HDOP:
        return None
    return lat, lon, gps.fix_uptime_ms


class GeofenceService:
    def __init__(self, storage, clock=now_ms):
        self.storage, self._clock = storage, clock
        self.events = None   # SystemEvents, impostato dal servizio
        self._guard = threading.Lock()
        self._fixes, self._pending = {}, {}   # dispositivo -> ultimo fix; (zona, dispositivo) -> [dentro?, conferme]
        with storage._lock:
            ready = storage.connection.execute(
                "SELECT COUNT(*) FROM sqlite_master WHERE name IN ('geofences','geofence_state','geofence_events')").fetchone()[0] == 3
        if not ready:
            with storage._lock, storage.connection:
                storage.connection.executescript(SCHEMA)
        with storage._lock:
            self._state = {(r['zone_id'], r['device_id']): (bool(r['inside']), r['since_ms'], bool(r['known']))
                           for r in storage.connection.execute('SELECT * FROM geofence_state')}
        self._reload()

    def _reload(self):
        """Rilegge le zone. Lo stato si legge solo all'avvio: in memoria può essere più nuovo del database."""
        with self.storage._lock:
            zones = [self._zone(r) for r in self.storage.connection.execute(
                f"SELECT {','.join(FIELDS)} FROM geofences ORDER BY name COLLATE NOCASE, id")]
        with self._guard:
            self._zones = zones

    @staticmethod
    def _zone(r):
        zone = {k: r[k] for k in FIELDS}
        for flag in ('notify_enter', 'notify_exit', 'enabled'):
            zone[flag] = bool(zone[flag])
        return zone

    # ---- gestione ----------------------------------------------------------------------------------------------------
    @staticmethod
    def _clean(data, current=None):
        if not isinstance(data, dict):
            raise ValueError('serve un oggetto JSON')
        zone = dict(current or {'notify_enter': True, 'notify_exit': True, 'enabled': True})
        unknown = set(data) - {'name', 'latitude', 'longitude', 'radius_m', 'notify_enter', 'notify_exit', 'enabled'}
        if unknown:
            raise ValueError('campi sconosciuti: ' + ', '.join(sorted(unknown)))
        zone.update(data)
        name = zone.get('name')
        if not isinstance(name, str):
            raise ValueError('il nome è obbligatorio')
        name = unicodedata.normalize('NFC', name).strip()
        if not 1 <= len(name) <= 60 or any(unicodedata.category(ch).startswith('C') for ch in name):
            raise ValueError('il nome deve avere da 1 a 60 caratteri')
        zone['name'] = name
        for key, low, high in (('latitude', -85, 85), ('longitude', -180, 180), ('radius_m', *RADIUS_M)):
            value = zone.get(key)
            if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or not low <= value <= high:
                raise ValueError(f'{key} deve essere un numero tra {low} e {high}')
        for flag in ('notify_enter', 'notify_exit', 'enabled'):
            if not isinstance(zone[flag], bool):
                raise ValueError(f'{flag} deve essere vero o falso')
        return zone

    def create(self, data):
        zone, now = self._clean(data), self._clock()
        with self.storage._lock, self.storage.connection:
            c = self.storage.connection
            if c.execute('SELECT COUNT(*) FROM geofences').fetchone()[0] >= MAX_ZONES:
                raise ValueError(f'al massimo {MAX_ZONES} zone')
            zone_id = c.execute('INSERT INTO geofences(name,latitude,longitude,radius_m,notify_enter,notify_exit,enabled,created_at_ms,updated_at_ms) '
                                'VALUES (?,?,?,?,?,?,?,?,?)', (zone['name'], zone['latitude'], zone['longitude'], zone['radius_m'], int(zone['notify_enter']),
                                                               int(zone['notify_exit']), int(zone['enabled']), now, now)).lastrowid
        self._reload()
        return self.get(zone_id)

    def get(self, zone_id):
        with self._guard:
            return next((dict(z) for z in self._zones if z['id'] == zone_id), None)

    def update(self, zone_id, data):
        current = self.get(zone_id)
        if current is None:
            return None
        editable = {k: current[k] for k in FIELDS[1:8]}
        zone = self._clean(data, editable)
        # Zona spostata, ridimensionata o riattivata: quello che si sapeva non vale più, si riparte in silenzio.
        restart = any(zone[k] != current[k] for k in ('latitude', 'longitude', 'radius_m')) or (zone['enabled'] and not current['enabled'])
        with self.storage._lock, self.storage.connection:
            c = self.storage.connection
            c.execute('UPDATE geofences SET name=?,latitude=?,longitude=?,radius_m=?,notify_enter=?,notify_exit=?,enabled=?,updated_at_ms=? WHERE id=?',
                      (zone['name'], zone['latitude'], zone['longitude'], zone['radius_m'], int(zone['notify_enter']), int(zone['notify_exit']),
                       int(zone['enabled']), self._clock(), zone_id))
            if restart:
                c.execute('DELETE FROM geofence_state WHERE zone_id=?', (zone_id,))
        if restart:
            self._forget(zone_id)
        self._reload()
        return self.get(zone_id)

    def delete(self, zone_id):
        """Toglie la zona; i passaggi già registrati restano nella cronologia."""
        with self.storage._lock, self.storage.connection:
            done = self.storage.connection.execute('DELETE FROM geofences WHERE id=?', (zone_id,)).rowcount
            self.storage.connection.execute('DELETE FROM geofence_state WHERE zone_id=?', (zone_id,))
        self._forget(zone_id)
        self._reload()
        return bool(done)

    def _forget(self, zone_id):
        with self._guard:
            for known in (self._pending, self._state):
                for key in [k for k in known if k[0] == zone_id]:
                    del known[key]

    def zones(self):
        """Zones only (copies), without state or events: names for the usual routes (WI-152)."""
        with self._guard:
            return [dict(z) for z in self._zones]

    def list(self, device=None, limit=30):
        with self._guard:
            zones, state = [dict(z) for z in self._zones], dict(self._state)
        for zone in zones:
            zone['states'] = [{'device_id': d, 'inside': s[0], 'since_ms': s[1] if s[2] else None} for (z, d), s in sorted(state.items()) if z == zone['id']]
        with self.storage.reader() as c:
            events = [dict(r) for r in c.execute('SELECT * FROM geofence_events' + (' WHERE device_id=?' if device else '') + ' ORDER BY id DESC LIMIT ?',
                                                 ((device,) if device else ()) + (max(1, min(200, limit)),))]
        return {'items': zones, 'events': events, 'car': self.last_position(device), 'limits': {'radius_m': list(RADIUS_M), 'zones': MAX_ZONES}}

    def last_position(self, device=None):
        """Ultima posizione nota dell'auto: il fix appena visto, altrimenti l'ultimo registrato nei viaggi."""
        with self._guard:
            fixes = [(v[3], v[1], v[2]) for d, v in self._fixes.items() if device is None or d == device]
        if fixes:
            at, lat, lon = max(fixes)
            return {'latitude': lat, 'longitude': lon, 'at_ms': at}
        with self.storage.reader() as c:
            row = c.execute('SELECT latitude, longitude FROM driving_trip_observations WHERE latitude IS NOT NULL AND longitude IS NOT NULL'
                            + (' AND device_id=?' if device else '') + ' ORDER BY message_id DESC LIMIT 1', (device,) if device else ()).fetchone()
        return {'latitude': row['latitude'], 'longitude': row['longitude'], 'at_ms': None} if row else None

    # ---- valutazione ---------------------------------------------------------------------------------------------------
    def evaluate(self, envelope, received_at_ms):
        """Non solleva mai: le zone non devono poter fermare l'ingest. Restituisce i passaggi confermati."""
        try:
            fix = usable_fix(envelope.gps if envelope.HasField('gps') else None)
            return self._evaluate(envelope.device_id, str(envelope.boot_id), fix, received_at_ms) if fix else []
        except Exception:  # noqa: BLE001
            log.exception('geofence evaluation failed')
            return []

    def _evaluate(self, device, boot, fix, now):
        lat, lon, uptime = fix
        key = (boot, uptime)
        crossings, silent = [], []
        with self._guard:
            last = self._fixes.get(device)
            if last is not None and last[0][0] == boot and uptime <= last[0][1]:
                return []   # lo stesso fix in più messaggi (o uno arrivato tardi) non conta due volte
            if last is None and len(self._fixes) >= MAX_DEVICES:
                return []
            self._fixes[device] = (key, lat, lon, now)
            for zone in self._zones:
                if not zone['enabled']:
                    continue
                k = (zone['id'], device)
                known = self._state.get(k)
                inside = is_inside(distance_m(lat, lon, zone['latitude'], zone['longitude']), zone['radius_m'], bool(known and known[0]))
                if known is not None and known[0] == inside:
                    self._pending.pop(k, None)
                    continue
                pending = self._pending.get(k)
                count = pending[1] + 1 if pending and pending[0] == inside else 1
                if count < CONFIRM_FIXES:
                    self._pending[k] = (inside, count)
                    continue
                self._pending.pop(k, None)
                self._state[k] = (inside, now, known is not None)
                if known is None:
                    silent.append((zone['id'], inside))
                else:
                    stay = now - known[1] if known[0] and known[2] and now >= known[1] else None
                    crossings.append((dict(zone), inside, stay))
        for zone_id, inside in silent:
            self._save(zone_id, device, inside, now, False)
        return [self._crossing(zone, device, inside, stay, lat, lon, now) for zone, inside, stay in crossings]

    def _save(self, zone_id, device, inside, now, known):
        with self.storage._lock, self.storage.connection:
            self.storage.connection.execute(
                'INSERT INTO geofence_state(zone_id,device_id,inside,since_ms,known) SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM geofences WHERE id=?) '
                'ON CONFLICT(zone_id,device_id) DO UPDATE SET inside=excluded.inside,since_ms=excluded.since_ms,known=excluded.known',
                (zone_id, device, int(inside), now, int(known), zone_id))

    def _crossing(self, zone, device, inside, stay, lat, lon, now):
        kind = 'enter' if inside else 'exit'
        self._save(zone['id'], device, inside, now, True)
        with self.storage._lock, self.storage.connection:
            c = self.storage.connection
            event_id = c.execute('INSERT INTO geofence_events(zone_id,zone_name,device_id,kind,at_ms,latitude,longitude,stay_ms) VALUES (?,?,?,?,?,?,?,?)',
                                 (zone['id'], zone['name'], device, kind, now, lat, lon, stay)).lastrowid
            c.execute('DELETE FROM geofence_events WHERE id<=?', (event_id - MAX_EVENTS,))
        if self.events is not None and zone['notify_enter' if inside else 'notify_exit']:
            from backend.notify.system_events import format_duration, maps_link
            text = (f"L'auto è arrivata in «{zone['name']}»." if inside
                    else f"L'auto ha lasciato «{zone['name']}»" + (f' dopo {format_duration(stay)}.' if stay is not None and stay >= 60_000 else '.'))
            self.events.emit(f'geofence_{kind}', event_id, f'{text}\n{maps_link(lat, lon)}', device, now,
                             title=f"{'Arrivo' if inside else 'Partenza'}: {zone['name']}")
        return {'id': event_id, 'zone_id': zone['id'], 'kind': kind}
