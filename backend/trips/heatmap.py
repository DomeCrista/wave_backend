"""Mappa di calore dei percorsi (WI-162, ADR-0148): le tracce GPS di tutti i viaggi completati, semplificate, per la scheda Percorsi.

Le posizioni sono quelle osservate (`driving_trip_observations`) con le stesse regole della panoramica del viaggio: fix fresco (al massimo
3 s prima della lettura), dentro il segmento, mai ripetuto; una linea nuova dopo 3 s senza fix o dopo un salto impossibile. Nessuna linea
sui buchi. Le tracce sono una proiezione in memoria, ricostruita su richiesta e legata alla versione del viaggio (unione, divisione).
"""
import logging
import math
import threading
import time
from collections import OrderedDict

log = logging.getLogger(__name__)

DAY_MS = 86_400_000
RANGES_MS = {'30d': 30 * DAY_MS, '90d': 90 * DAY_MS, '365d': 365 * DAY_MS}
FRESH_US = 3_000_000      # età massima del fix rispetto alla lettura (come la panoramica)
GAP_US = 3_000_000        # più di 3 s tra due fix: linea nuova
MAX_KMH = 250             # due fix che implicano più di 250 km/h: salto del ricevitore, linea nuova
SIMPLIFY_M = 12           # Douglas–Peucker: scarto massimo dalla strada vera
MAX_POINTS = 60_000       # punti nella risposta, per tutte le tracce insieme
CACHE_MAX = 4000          # viaggi tenuti in memoria
BUILD_BUDGET_S = 2.5      # tempo massimo di costruzione per richiesta: il resto arriva alle aperture successive
DIGITS = 5                # ~1 m


def _meters(a, b):
    """Distanza approssimata in metri tra due [lat, lon] (piano locale: tratti brevi)."""
    k = math.cos(math.radians((a[0] + b[0]) / 2))
    return math.hypot((b[0] - a[0]) * 111_320, (b[1] - a[1]) * 111_320 * k)


def segment_paths(rows, start_us, end_us):
    """Tratti [[lat, lon], …] di un segmento da righe (acquired_us, lat, lon, gps_acquired_us) in ordine di lettura."""
    paths, path, last = [], None, None   # last = (fix_us, [lat, lon])
    for acquired, lat, lon, fix in rows:
        if lat is None or lon is None or fix is None:
            continue
        t, f = int(acquired), int(fix)
        if not (0 <= t - f <= FRESH_US and start_us <= f <= end_us and -85.05112878 <= lat <= 85.05112878 and -180 <= lon <= 180):
            continue
        if last is not None and f <= last[0]:
            continue
        here = [lat, lon]
        if last is None or f - last[0] > GAP_US or _meters(last[1], here) / ((f - last[0]) / 1e6) * 3.6 > MAX_KMH:
            path = []
            paths.append(path)
        path.append(here)
        last = (f, here)
    return [p for p in paths if len(p) >= 2]


def simplify(path, tolerance_m=SIMPLIFY_M):
    """Douglas–Peucker in metri (iterativo): restano sempre il primo e l'ultimo punto."""
    if len(path) < 3:
        return list(path)
    lat0 = math.radians(path[0][0])
    xy = [(p[1] * 111_320 * math.cos(lat0), p[0] * 111_320) for p in path]
    keep = [False] * len(path)
    keep[0] = keep[-1] = True
    stack = [(0, len(path) - 1)]
    while stack:
        a, b = stack.pop()
        (ax, ay), (bx, by) = xy[a], xy[b]
        dx, dy = bx - ax, by - ay
        length = math.hypot(dx, dy)
        far, index = -1.0, None
        for i in range(a + 1, b):
            px, py = xy[i]
            d = abs(dy * (px - ax) - dx * (py - ay)) / length if length else math.hypot(px - ax, py - ay)
            if d > far:
                far, index = d, i
        if index is not None and far > tolerance_m:
            keep[index] = True
            stack += [(a, index), (index, b)]
    return [p for p, k in zip(path, keep) if k]


def thin(path, limit):
    """Al massimo `limit` punti, sempre con il primo e l'ultimo."""
    if len(path) <= limit:
        return path
    step = (len(path) - 1) / (limit - 1)
    return [path[round(i * step)] for i in range(limit)]


def within_budget(tracks, max_points=MAX_POINTS):
    """Le tracce (lista di tratti) ridotte in proporzione se insieme superano `max_points`."""
    total = sum(len(p) for t in tracks for p in t)
    if total <= max_points:
        return tracks
    share = max_points / total
    return [[thin(p, max(2, math.floor(len(p) * share))) for p in t] for t in tracks]


def bounds(tracks):
    points = [pt for t in tracks for p in t for pt in p]
    if not points:
        return None
    lats, lons = [p[0] for p in points], [p[1] for p in points]
    return [[min(lats), min(lons)], [max(lats), max(lons)]]


def parse_range(query):
    span = (query.get('range') or ['all'])[0]
    if span != 'all' and span not in RANGES_MS:
        raise ValueError('range must be 30d, 90d, 365d or all')
    return span


class HeatmapService:
    """Tracce semplificate per viaggio, in memoria (LRU), chiave = (viaggio, versione del viaggio)."""

    def __init__(self, history, digests, clock=lambda: time.time_ns() // 1_000_000, monotonic=time.monotonic):
        self.history, self.digests, self._clock, self._monotonic = history, digests, clock, monotonic
        self._cache = OrderedDict()
        self._lock = threading.Lock()   # una costruzione alla volta

    def _rows(self, c, device, segment):
        a, b = int(segment['start_us']), int(segment['end_us'])
        return c.execute(
            """SELECT acquired_us, latitude, longitude, gps_acquired_us FROM driving_trip_observations
               WHERE device_id=? AND boot_id=? AND latitude IS NOT NULL
                 AND (length(acquired_us)>? OR (length(acquired_us)=? AND acquired_us>=?))
                 AND (length(acquired_us)<? OR (length(acquired_us)=? AND acquired_us<=?))
               ORDER BY length(acquired_us), acquired_us, message_id""",
            (device, segment['boot_id'], len(str(a)), len(str(a)), str(a), len(str(b)), len(str(b)), str(b))).fetchall()

    def _build(self, c, device, snapshot):
        paths = []
        for segment in snapshot['segments']:
            paths += segment_paths(self._rows(c, device, segment), int(segment['start_us']), int(segment['end_us']))
        return [[[round(lat, DIGITS), round(lon, DIGITS)] for lat, lon in simplify(p)] for p in paths]

    def _starts(self, c, device, ids):
        """Partenza di ogni viaggio: dal riassunto, altrimenti dalla creazione del viaggio (approssimata)."""
        starts = {r[0]: r[1] for r in c.execute('SELECT id, created_at_ms FROM physical_trips WHERE device_id=?', (device,))}
        try:
            for trip_id, start in c.execute("SELECT trip_id, json_extract(digest,'$.start_ms') FROM trip_digests WHERE device_id=?", (device,)):
                if start is not None:
                    starts[trip_id] = start
        except Exception:  # noqa: BLE001 - no digests yet
            pass
        return {i: starts.get(i) for i in ids}

    def overview(self, device, span='all'):
        now = self._clock()
        ids = self.digests.completed_trip_ids(device)
        with self.history.storage.reader() as c:
            starts = self._starts(c, device, ids)
            snapshots = self.history.snapshots(c, device)
        since = None if span == 'all' else now - RANGES_MS[span]
        chosen = [i for i in ids if since is None or (starts.get(i) or 0) >= since]
        chosen.sort(key=lambda i: -(starts.get(i) or 0))   # i più recenti per primi: con poco tempo si vede subito l'ultimo periodo
        tracks, missing, built, began = [], 0, 0, self._monotonic()
        with self._lock:
            for trip_id in chosen:
                snapshot = snapshots.get(str(trip_id))
                if snapshot is None:
                    continue
                key = (trip_id, self.history.etag(snapshot))
                found = self._cache.get(trip_id)
                if found is None or found[0] != key:
                    if self._monotonic() - began > BUILD_BUDGET_S:
                        missing += 1
                        continue
                    try:
                        with self.history.storage.reader() as c:
                            found = (key, self._build(c, device, snapshot))
                    except Exception:  # noqa: BLE001 - a broken trip never hides the others
                        log.exception('heatmap track of trip %s failed', trip_id)
                        continue
                    self._cache[trip_id] = found
                    built += 1
                    while len(self._cache) > CACHE_MAX:
                        self._cache.popitem(last=False)
                self._cache.move_to_end(trip_id)
                if found[1]:
                    tracks.append(found[1])
        if built:
            log.info('heatmap: %s tracks built in %.2f s, %s still missing', built, self._monotonic() - began, missing)
        tracks = within_budget(tracks)
        return {'device_id': device, 'range': span, 'trips': len(tracks), 'trips_total': len(chosen), 'tracks_missing': missing,
                'points': sum(len(p) for t in tracks for p in t), 'bounds': bounds(tracks),
                'tracks': [p for t in tracks for p in t]}
