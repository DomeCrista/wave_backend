"""Fantasma del replay (WI-171, ADR-0157): i viaggi confrontabili con uno aperto e la traccia GPS leggera del fantasma scelto.

Confrontabili = stessi estremi del percorso (`trip_digest.similar_trips`, ~3 km) e lunghezza simile: due giri che partono e arrivano nello stesso posto
ma fanno strade diverse non si confrontano alla stessa distanza percorsa. La traccia legge solo `driving_trip_observations` (posizione e tempo),
mai i frame CAN: costa quanto la mappa di calore, non quanto il replay (KNOWN_ISSUES F26). Il tempo è quello dell'orologio del replay del fantasma
(millisecondi dall'inizio del viaggio), la distanza è cumulata lungo i fix.
"""
from backend.trips.heatmap import FRESH_US, GAP_US, MAX_KMH, _meters
from backend.trips.trip_digest import SAME_ROUTE_DEG
from backend.trips.usual_routes import MIN_KM, _fuel, _usable

LENGTH_SLACK = 0.30     # lunghezza del fantasma entro il 30 % di quella del viaggio aperto
LENGTH_SLACK_KM = 1.0   # ma almeno 1 km di margine (viaggi brevi)
MAX_CANDIDATES = 30     # candidati elencati (i più recenti)
MAX_POINTS = 1200       # punti della traccia: oltre, si prende un fix ogni tanto (il tempo resta quello vero)
DIGITS = 5              # ~1 m


def similar_trips(digest, digests):
    """Altri viaggi con partenza e arrivo entro ~3 km (la stessa regola di `trip_digest.similar_routes`)."""
    route = digest.get('route')
    if not route:
        return []
    near = lambda p, q: abs(p[0] - q[0]) <= SAME_ROUTE_DEG and abs(p[1] - q[1]) <= SAME_ROUTE_DEG  # noqa: E731
    return [d for d in digests if d.get('trip_id') != digest.get('trip_id') and (d.get('route') or {}).get('start')
            and near(d['route']['start'], route['start']) and near(d['route']['end'], route['end'])]


def segment_rows(c, device, segment):
    """Righe (acquired_us, latitude, longitude, gps_acquired_us) con posizione di un segmento, in ordine di lettura (come la mappa di calore)."""
    a, b = int(segment['start_us']), int(segment['end_us'])
    return c.execute(
        """SELECT acquired_us, latitude, longitude, gps_acquired_us FROM driving_trip_observations
           WHERE device_id=? AND boot_id=? AND latitude IS NOT NULL
             AND (length(acquired_us)>? OR (length(acquired_us)=? AND acquired_us>=?))
             AND (length(acquired_us)<? OR (length(acquired_us)=? AND acquired_us<=?))
           ORDER BY length(acquired_us), acquired_us, message_id""",
        (device, segment['boot_id'], len(str(a)), len(str(a)), str(a), len(str(b)), len(str(b)), str(b))).fetchall()


def segment_fixes(rows, start_us, end_us):
    """Fix validi di un segmento: (fix_us, lat, lon, nuova_linea). Stesse regole di `heatmap.segment_paths`: fix fresco, dentro il segmento, mai ripetuto;
    linea nuova dopo 3 s senza fix o dopo un salto impossibile."""
    last = None
    for acquired, lat, lon, fix in rows:
        if lat is None or lon is None or fix is None:
            continue
        t, f = int(acquired), int(fix)
        if not (0 <= t - f <= FRESH_US and start_us <= f <= end_us and -85.05112878 <= lat <= 85.05112878 and -180 <= lon <= 180):
            continue
        if last is not None and f <= last[0]:
            continue
        fresh = last is None or f - last[0] > GAP_US or _meters(last[1], (lat, lon)) / ((f - last[0]) / 1e6) * 3.6 > MAX_KMH
        yield f, lat, lon, fresh
        last = (f, (lat, lon))


def _summary(d):
    return {'trip_id': d['trip_id'], 'start_ms': d['start_ms'], 'duration_min': d.get('duration_min'), 'distance_km': d.get('distance_km'),
            'l_per_100km': _fuel(d), 'usable': _usable(d)}


def candidates(digest, digests):
    """Viaggi confrontabili con `digest`: {'this', 'items' (più recenti per primi), 'fastest_id', 'thriftiest_id'}.

    Il più veloce è quello di durata minima, il più parsimonioso quello con il consumo stimato (l/100 km) minimo; contano solo i viaggi con copertura
    CAN sufficiente (come le mediane dei percorsi abituali) e, se non ce ne sono, tutti per la durata e nessuno per il consumo."""
    km = digest.get('distance_km') or 0
    margin = max(km * LENGTH_SLACK, LENGTH_SLACK_KM)
    found = [d for d in similar_trips(digest, digests)
             if (d.get('distance_km') or 0) >= MIN_KM and d.get('duration_min') and (not km or abs(d['distance_km'] - km) <= margin)]
    found.sort(key=lambda d: (d['start_ms'], d['trip_id']), reverse=True)
    found = found[:MAX_CANDIDATES]
    good = [d for d in found if _usable(d)] or found
    fuel = [d for d in good if _fuel(d) and _usable(d)]
    fastest = min(good, key=lambda d: (d['duration_min'], -d['start_ms']), default=None)
    thriftiest = min(fuel, key=lambda d: (_fuel(d), -d['start_ms']), default=None)
    return {'this': _summary(digest) if digest.get('start_ms') is not None else None,
            'items': [_summary(d) for d in found],
            'fastest_id': fastest['trip_id'] if fastest else None, 'thriftiest_id': thriftiest['trip_id'] if thriftiest else None}


def decimate(points, limit=MAX_POINTS):
    """Al massimo circa `limit` punti [t_ms, lat, lon, d_m, nuova_linea]: restano sempre il primo, l'ultimo e i due lati di ogni interruzione."""
    if len(points) <= limit:
        return points
    stride = (points[-1][0] - points[0][0]) / limit
    kept, last_t = [], None
    for i, p in enumerate(points):
        edge = i == 0 or i == len(points) - 1 or p[4] or points[i + 1][4]
        if edge or last_t is None or p[0] - last_t >= stride:
            kept.append(p)
            last_t = p[0]
    return kept


def build_track(fixes_by_segment):
    """Punti [t_ms, lat, lon, d_m, nuova_linea] da `[(offset_ms, [(fix_us, lat, lon, nuova_linea), ...]), ...]` in ordine di tempo.

    La distanza è cumulata in linea retta tra fix consecutivi (anche attraverso un buco di registrazione); un salto oltre 250 km/h non conta."""
    points, total, last = [], 0.0, None
    for origin_ms, fixes in fixes_by_segment:
        for fix_us, lat, lon, fresh in fixes:
            t = fix_us / 1000 + origin_ms
            if last is not None:
                step = _meters(last[1:], (lat, lon))
                dt = (t - last[0]) / 1000
                if dt <= 0:
                    continue
                if step / dt * 3.6 <= MAX_KMH:
                    total += step
                else:
                    fresh = True
            points.append([round(t), round(lat, DIGITS), round(lon, DIGITS), round(total), 1 if fresh or last is None else 0])
            last = (t, lat, lon)
    if points:
        points[0][4] = 1
    return points


class GhostService:
    """Candidati (dai riassunti dei viaggi) e traccia (dalle osservazioni) del fantasma del replay."""

    def __init__(self, history, digests):
        self.history, self.digests = history, digests

    def candidates(self, device, trip_id, backfill=3):
        missing = self.digests.ensure(device, backfill)
        digest = self.digests.digest(device, trip_id)
        result = candidates(digest, self.digests.digests(device))
        route = bool(digest.get('route'))
        return {'device_id': device, 'trip_id': trip_id, 'route': route, **result, 'digests_missing': missing}

    def track(self, device, trip_id):
        """Traccia GPS con tempo relativo e distanza cumulata, bounded. Vuota (`points: []`) se il viaggio non ha posizioni."""
        with self.history.storage.reader() as c:
            snapshot = self.history.snapshots(c, device).get(str(trip_id))
            if snapshot is None:
                raise ValueError('unknown physical trip')
            clock = self.history.clock(c, device, snapshot['segments'])
            origin = int(clock['origin_us'])
            parts = []
            for segment in clock['segments']:
                offset = int(clock['offsets_us'][segment['boot_id']])
                rows = segment_rows(c, device, segment)
                fixes = list(segment_fixes(rows, int(segment['start_us']), int(segment['end_us'])))
                if fixes:
                    parts.append(((offset - origin) / 1000, fixes))
        points = build_track(parts)
        total = len(points)
        points = decimate(points)
        return {'device_id': device, 'trip_id': trip_id, 'version': self.history.etag(snapshot), 'duration_ms': clock['duration_ms'],
                'distance_m': points[-1][3] if points else 0, 'fields': ['t_ms', 'lat', 'lon', 'distance_m', 'new_line'],
                'points': points, 'points_total': total, 'sampled': len(points) < total}

