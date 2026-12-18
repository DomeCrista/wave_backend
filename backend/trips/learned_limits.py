"""Limiti di velocità appresi dai viaggi precedenti (WI-176, ADR-0161).

La telecamera legge solo il cartello appena passato: non sa quale limite c'è davanti. I riassunti dei viaggi (parte privata,
`signal_points['speed_limit']`, accumulatore `speed_limit-1.1.0`) tengono i punti dove il limite letto è CAMBIATO, con la direzione
di marcia. Qui quei punti diventano un indice: celle di ~30 m, direzione entro ±30°, stesso limite; un punto vale solo se almeno
due viaggi diversi lo confermano. Data la posizione e la direzione di adesso, `next_change` restituisce il primo cambio davanti
(entro ~1 km, in un cono stretto attorno alla direzione di marcia: niente geometria delle strade, è una stima).

Tutto resta nel backend: posizioni mai verso Gemini né nei riassunti pubblici (ADR-0110). Il servizio costruisce l'indice in un
thread a parte e lo rinnova ogni 10 minuti; la risposta per la Live costa una ricerca in poche celle ed è tenuta in una cache a celle.
"""
import logging
import math
import threading
import time
from collections import OrderedDict

log = logging.getLogger(__name__)

CELL_M = 30.0           # due letture dello stesso cartello stanno entro una cella (GPS ±5-10 m, lettura ±1 s)
HEADING_TOL = 30.0      # stessa direzione di marcia
AHEAD_M = 1000.0        # quanto avanti si guarda
MIN_TRIPS = 2           # viaggi concordi per fidarsi
MIN_KMH = 30            # 10 e 20 km/h restano dubbi (ADR-0159): non si annunciano
GRID_M = 250.0          # celle dell'indice di ricerca
MAX_POINTS = 50_000     # punti letti dai riassunti al massimo
REFRESH_S = 600.
QUERY_CACHE = 256
MIN_SPEED_KMH = 8.      # sotto, la direzione del GPS non è affidabile
NEAR_M = 15.            # un cambio più vicino di così è quello che stai passando
EARTH_M = 6_371_000.0
M_PER_DEG = math.pi * EARTH_M / 180


def angle_diff(a, b):
    """Differenza fra due direzioni in gradi, 0..180."""
    d = abs((a - b) % 360.)
    return 360. - d if d > 180. else d


def offset_m(lat, lon, lat2, lon2):
    """(est, nord) in metri da (lat, lon) a (lat2, lon2): approssimazione locale, buona entro qualche km."""
    return (lon2 - lon) * M_PER_DEG * math.cos(math.radians((lat + lat2) * .5)), (lat2 - lat) * M_PER_DEG


def bearing(lat, lon, lat2, lon2):
    """Direzione da un punto all'altro, gradi da nord in senso orario (0..360)."""
    east, north = offset_m(lat, lon, lat2, lon2)
    return math.degrees(math.atan2(east, north)) % 360.


def _cell(lat, lon, size):
    step = size / M_PER_DEG
    return math.floor(lat / step), math.floor(lon * max(.05, math.cos(math.radians(lat))) / step)


def change_points(digests, limit=MAX_POINTS):
    """(viaggio, lat, lon, direzione, km/h) dei cambi di limite salvati nei riassunti (accumulatore 1.1.0 in poi)."""
    out = []
    for digest in digests or ():
        trip = digest.get('trip_id')
        for p in (digest.get('signal_points') or {}).get('speed_limit') or ():
            if not isinstance(p, dict) or p.get('kind') != 'change':
                continue
            try:
                lat, lon, heading, kmh = float(p['lat']), float(p['lon']), float(p['heading_deg']), int(p['limit_kmh'])
            except (KeyError, TypeError, ValueError):
                continue
            if kmh < MIN_KMH or not (-90 <= lat <= 90 and -180 <= lon <= 180 and math.isfinite(heading)):
                continue
            out.append((trip, lat, lon, heading % 360., kmh))
            if len(out) >= limit:
                return out
    return out


class Index:
    """Cambi di limite appresi: `items` = [{lat, lon, heading, kmh, trips, confidence}] e una griglia per la ricerca."""

    def __init__(self, items):
        self.items = items
        self.grid = {}
        for i, item in enumerate(items):
            self.grid.setdefault(_cell(item['lat'], item['lon'], GRID_M), []).append(i)

    def near(self, lat, lon, radius_m):
        row, col = _cell(lat, lon, GRID_M)
        reach = int(math.ceil(radius_m / GRID_M)) + 1
        for r in range(row - reach, row + reach + 1):
            for c in range(col - reach, col + reach + 1):
                for i in self.grid.get((r, c), ()):
                    yield self.items[i]


def build(digests, cell_m=CELL_M, min_trips=MIN_TRIPS):
    """Indice dai riassunti: raggruppa i cambi vicini (≤ cell_m), con la stessa direzione e lo stesso limite; tiene quelli
    confermati da almeno `min_trips` viaggi e che vincono sugli eventuali gruppi in disaccordo nello stesso punto."""
    clusters, grid = [], {}
    for trip, lat, lon, heading, kmh in change_points(digests):
        row, col = _cell(lat, lon, cell_m)
        found = None
        for r in (row - 1, row, row + 1):
            for c in (col - 1, col, col + 1):
                for k in grid.get((r, c), ()):
                    g = clusters[k]
                    if g['kmh'] == kmh and angle_diff(g['heading'], heading) <= HEADING_TOL:
                        east, north = offset_m(g['lat'], g['lon'], lat, lon)
                        if math.hypot(east, north) <= cell_m:
                            found = g
                            break
                if found:
                    break
            if found:
                break
        if found is None:
            found = {'lat': lat, 'lon': lon, 'heading': heading, 'kmh': kmh, 'n': 0, 'vx': 0., 'vy': 0., 'trips': set()}
            grid.setdefault((row, col), []).append(len(clusters))
            clusters.append(found)
        n = found['n'] + 1
        found['lat'] += (lat - found['lat']) / n
        found['lon'] += (lon - found['lon']) / n
        found['vx'] += math.sin(math.radians(heading))
        found['vy'] += math.cos(math.radians(heading))
        found['heading'] = math.degrees(math.atan2(found['vx'], found['vy'])) % 360.
        found['n'] = n
        found['trips'].add(trip)
    items = []
    for g in clusters:
        trips = len(g['trips'])
        if trips < min_trips:
            continue
        rivals = 0
        for o in clusters:
            if o is g or o['kmh'] == g['kmh'] or angle_diff(o['heading'], g['heading']) > HEADING_TOL:
                continue
            east, north = offset_m(g['lat'], g['lon'], o['lat'], o['lon'])
            if math.hypot(east, north) <= cell_m * 2:
                rivals += len(o['trips'])
        if rivals >= trips:
            continue
        items.append({'lat': round(g['lat'], 6), 'lon': round(g['lon'], 6), 'heading': round(g['heading'], 1), 'kmh': g['kmh'],
                      'trips': trips, 'confidence': round(trips / (trips + rivals), 2)})
    return Index(items)


def next_change(index, lat, lon, heading, current_kmh=None, ahead_m=AHEAD_M):
    """Il primo cambio appreso davanti: {kmh, distance_m, trips, confidence} o None. «Davanti» = entro `ahead_m`, nella direzione
    di marcia (±30°), con la stessa direzione del cartello e a non più di 50 m (o un quarto della distanza) di lato."""
    if index is None or not index.items:
        return None
    best = None
    for item in index.near(lat, lon, ahead_m):
        if item['kmh'] == current_kmh or angle_diff(item['heading'], heading) > HEADING_TOL:
            continue
        east, north = offset_m(lat, lon, item['lat'], item['lon'])
        rad = math.radians(heading)
        along = east * math.sin(rad) + north * math.cos(rad)
        side = abs(east * math.cos(rad) - north * math.sin(rad))
        if along < NEAR_M or along > ahead_m or side > max(50., along * .25):
            continue
        if best is None or along < best[0]:
            best = (along, item)
    if best is None:
        return None
    along, item = best
    step = 10 if along < 200 else 50
    return {'kmh': item['kmh'], 'distance_m': int(round(along / step) * step), 'trips': item['trips'],
            'confidence': item['confidence'], 'source': 'learned'}


class LearnedLimits:
    """Indice per dispositivo, costruito in un thread a parte dai riassunti (`TripDigestService.digests`) e rinnovato ogni
    REFRESH_S secondi. `next_limit` non aspetta mai la costruzione: senza indice risponde None."""

    def __init__(self, digests, clock=time.monotonic, background=True):
        self.digests, self._clock, self._background = digests, clock, background
        self._lock = threading.Lock()
        self._index = {}            # device -> (costruito alle, Index)
        self._building = set()
        self._cache = OrderedDict()

    def refresh(self, device):
        """Costruisce subito l'indice del dispositivo (anche dai test)."""
        try:
            index = build(self.digests.digests(device))
        except Exception:  # noqa: BLE001 - la Live non deve mai rompersi per una stima
            log.exception('learned speed limits of %s not built', device)
            index = Index([])
        with self._lock:
            self._index[device] = (self._clock(), index)
            self._building.discard(device)
            for key in [k for k in self._cache if k[0] == device]:
                del self._cache[key]
        return index

    def index(self, device):
        with self._lock:
            entry = self._index.get(device)
            stale = entry is None or self._clock() - entry[0] >= REFRESH_S
            start = stale and device not in self._building
            if start:
                self._building.add(device)
        if start:
            if self._background:
                threading.Thread(target=self.refresh, args=(device,), name='learned-limits', daemon=True).start()
            else:
                return self.refresh(device)
        return entry[1] if entry else None

    def next_limit(self, device, lat, lon, heading, current_kmh=None):
        index = self.index(device)
        if index is None or not index.items:
            return None
        row, col = _cell(lat, lon, CELL_M)
        key = (device, row, col, int(heading // 15), current_kmh, id(index))
        with self._lock:
            if key in self._cache:
                self._cache.move_to_end(key)
                return self._cache[key]
        value = next_change(index, lat, lon, heading, current_kmh)
        with self._lock:
            self._cache[key] = value
            while len(self._cache) > QUERY_CACHE:
                self._cache.popitem(last=False)
        return value

    def for_snapshot(self, device, publish, summary):
        """`next_limit` della Live dal GPS dell'ultimo messaggio: serve un fix valido, non scaduto, in marcia."""
        gps = (publish or {}).get('gps') or {}
        try:
            lat, lon, course, speed = (float(gps[k]) for k in ('latitude', 'longitude', 'course_deg', 'speed_kmh'))
        except (KeyError, TypeError, ValueError):
            return None
        if not gps.get('fix_valid') or gps.get('stale') or speed < MIN_SPEED_KMH or (lat == 0 and lon == 0):
            return None
        held = (summary or {}).get('speed_limit') or {}
        current = held.get('kmh') if held.get('state') == 'limit' else None
        return self.next_limit(device, lat, lon, course % 360., current)
