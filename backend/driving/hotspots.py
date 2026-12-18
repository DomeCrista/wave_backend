"""Critical spots (WI-153, ADR-0142): where the driver brakes, accelerates or turns hard most often, across every trip.

Two sources on one grid of ~150 m cells:
- maneuvers of the firmware (Driving v3) with their own start position (fix younger than 3 s, HDOP within 5);
- hard brake applications measured by the backend from the master cylinder pressure (`brake_points` of the digests, WI-151).
Grip losses (`slip`, WI-167): ESP / traction control / ABS interventions of the digests (`signal_points['grip']`), a layer that is off by default.
Over the limit (`speeding`, WI-173): stretches above the limit read by the front camera (`signal_points['speed_limit']`), off by default.
JERK is off by default: on this car it measures vibration (KNOWN_ISSUES F1), so it is offered only as «fondo stradale», experimental.
A cell is a «punto critico» when it recurs on different days; one bad moment is not a spot. Pure functions plus one bounded read.
"""
import json
import math

TYPES = {1: 'braking', 2: 'acceleration', 3: 'steering', 4: 'jerk'}
CATEGORIES = ('braking', 'acceleration', 'steering', 'hard_brake', 'jerk', 'slip', 'speeding')
DEFAULT_CATEGORIES = ('braking', 'acceleration', 'steering', 'hard_brake')
HARD_BRAKE_STRONG_BAR = 40.0       # severity 3 for a pressure application from here, 2 below (it is ≥ 25 bar anyway)
CELL_M = 150.0
MAX_FIX_AGE_MS = 3000
MAX_HDOP_X10 = 50
READ_LIMIT = 20000                 # most recent maneuvers read
CELL_LIMIT = 150
POINT_LIMIT = 2000
IDS_PER_CELL = 20
RANGES_DAYS = {'30d': 30, '90d': 90, '365d': 365, 'all': None}
DAY_MS = 86_400_000


def parse_query(query):
    """?range=30d|90d|365d|all &categories=braking,steering,… &min_severity=1..3 → (days, categories, min_severity). ValueError on bad input."""
    span = (query.get('range') or ['90d'])[0]
    if span not in RANGES_DAYS:
        raise ValueError('range must be 30d, 90d, 365d or all')
    raw = (query.get('categories') or [''])[0]
    categories = tuple(c for c in raw.split(',') if c) if raw else DEFAULT_CATEGORIES
    if not categories or any(c not in CATEGORIES for c in categories):
        raise ValueError('categories: ' + ', '.join(CATEGORIES))
    try:
        severity = int((query.get('min_severity') or ['1'])[0])
    except ValueError as exc:
        raise ValueError('min_severity must be 1, 2 or 3') from exc
    if severity not in (1, 2, 3):
        raise ValueError('min_severity must be 1, 2 or 3')
    return RANGES_DAYS[span], categories, severity


def maneuver_points(c, device, limit=READ_LIMIT):
    """One point per maneuver with a usable start position: categories from its components (max severity per type). Caller holds a reader."""
    points = []
    for r in c.execute('''SELECT id, boot_id, primary_type, severity, json_extract(projection,'$.start_position') AS pos,
            json_extract(projection,'$.components') AS comps, json_extract(projection,'$.utc_start_ms') AS utc
            FROM maneuvers WHERE device_id=? ORDER BY id DESC LIMIT ?''', (device, limit)):
        pos = json.loads(r['pos']) if r['pos'] else None
        if not pos or pos.get('lat_e7') is None or pos.get('lon_e7') is None:
            continue
        if (pos.get('fix_age_ms') or 0) > MAX_FIX_AGE_MS or (pos.get('hdop_x10') or 0) > MAX_HDOP_X10:
            continue
        lat, lon = int(pos['lat_e7']) / 1e7, int(pos['lon_e7']) / 1e7
        if not (-85 <= lat <= 85 and -180 <= lon <= 180) or (lat == 0 and lon == 0):
            continue
        kinds = {}
        for comp in json.loads(r['comps']) if r['comps'] else []:
            name = TYPES.get(comp.get('type'))
            if name:
                kinds[name] = max(kinds.get(name, 0), int(comp.get('severity') or 0))
        primary = TYPES.get(r['primary_type'])
        if primary:
            kinds[primary] = max(kinds.get(primary, 0), int(r['severity']))
        points.append({'lat': lat, 'lon': lon, 'kinds': kinds, 'at_ms': int(r['utc']) if r['utc'] else None,
                       'trip': f'b{r["boot_id"]}', 'maneuver_id': r['id']})
    return points


def brake_points(digests):
    """Hard brake applications of the digests (schema 4): one point each, with the trip's start time."""
    points = []
    for d in digests:
        for p in d.get('brake_points') or []:
            points.append({'lat': p['lat'], 'lon': p['lon'], 'at_ms': d.get('start_ms'), 'trip': f't{d["trip_id"]}', 'trip_id': d['trip_id'],
                           'kinds': {'hard_brake': 3 if p.get('peak_bar', 0) >= HARD_BRAKE_STRONG_BAR else 2},
                           'peak_bar': p.get('peak_bar'), 'speed_kmh': p.get('speed_kmh')})
    return points


SLIP_SEVERITY = {'esp': 3, 'abs': 3, 'tcs': 2, 'msr': 1}   # ESP or ABS at work = a real loss of grip; traction control and engine-brake control are milder


def grip_points(digests):
    """ESP / traction control / ABS interventions (WI-167): one point each, category `slip`, with the trip's start time."""
    points = []
    for d in digests:
        for p in (d.get('signal_points') or {}).get('grip') or []:
            points.append({'lat': p['lat'], 'lon': p['lon'], 'at_ms': d.get('start_ms'), 'trip': f't{d["trip_id"]}', 'trip_id': d['trip_id'],
                           'kinds': {'slip': SLIP_SEVERITY.get(p.get('kind'), 1)}, 'slip_kind': p.get('kind'),
                           'speed_kmh': p.get('speed_kmh'), 'temp_c': p.get('temp_c')})
    return points


SPEEDING_SEVERITY = {'up_to_10': 1, '10_40': 2, 'over_40': 3}   # bands of the excess, as the Codice della Strada


def speed_points(digests):
    """Stretches over the camera speed limit (WI-173): one point each (where the stretch starts), category `speeding`."""
    points = []
    for d in digests:
        for p in (d.get('signal_points') or {}).get('speed_limit') or []:
            if p.get('kind') == 'change':   # cambi di limite (speed_limit-1.1.0, WI-176): servono ai limiti appresi, non sono eccessi
                continue
            points.append({'lat': p['lat'], 'lon': p['lon'], 'at_ms': d.get('start_ms'), 'trip': f't{d["trip_id"]}', 'trip_id': d['trip_id'],
                           'kinds': {'speeding': SPEEDING_SEVERITY.get(p.get('band'), 1)}, 'limit_kmh': p.get('limit_kmh'),
                           'speed_kmh': p.get('speed_kmh'), 'seconds': p.get('seconds')})
    return points


def _day(ms):
    return None if ms is None else ms // DAY_MS


def build_hotspots(points, now_ms, days=90, categories=DEFAULT_CATEGORIES, min_severity=1):
    since = None if days is None else now_ms - days * DAY_MS
    kept = []
    for p in points:
        if since is not None and (p.get('at_ms') is None or p['at_ms'] < since):
            continue
        kinds = {k: s for k, s in p['kinds'].items() if k in categories and s >= min_severity}
        if kinds:
            kept.append({**p, 'kinds': kinds})
    if not kept:
        return {'cells': [], 'points': [], 'total': 0, 'recurring': 0, 'categories': list(categories), 'days': days,
                'min_severity': min_severity, 'cell_m': CELL_M}
    lat0 = sorted(p['lat'] for p in kept)[len(kept) // 2]
    step_lat = CELL_M / 111_320
    step_lon = step_lat / max(0.2, math.cos(math.radians(lat0)))
    cells = {}
    for p in kept:
        key = (math.floor(p['lat'] / step_lat), math.floor(p['lon'] / step_lon))
        cell = cells.setdefault(key, {'n': 0, 'lat': 0.0, 'lon': 0.0, 'by': {}, 'sev': 0, 'days': set(), 'trips': set(),
                                      'last_ms': None, 'maneuver_ids': [], 'trip_ids': set()})
        cell['n'] += 1
        cell['lat'] += p['lat']
        cell['lon'] += p['lon']
        for k, s in p['kinds'].items():
            cell['by'][k] = cell['by'].get(k, 0) + 1
            cell['sev'] = max(cell['sev'], s)
        if p.get('at_ms') is not None:
            cell['days'].add(_day(p['at_ms']))
            cell['last_ms'] = max(cell['last_ms'] or 0, p['at_ms'])
        cell['trips'].add(p['trip'])
        if p.get('maneuver_id') is not None and len(cell['maneuver_ids']) < IDS_PER_CELL:
            cell['maneuver_ids'].append(p['maneuver_id'])
        if p.get('trip_id') is not None:
            cell['trip_ids'].add(p['trip_id'])
    out = []
    for cell in cells.values():
        main = max(cell['by'].items(), key=lambda kv: (kv[1], -CATEGORIES.index(kv[0])))[0]
        out.append({'lat': round(cell['lat'] / cell['n'], 5), 'lon': round(cell['lon'] / cell['n'], 5), 'count': cell['n'],
                    'days': len(cell['days']), 'trips': len(cell['trips']), 'recurring': len(cell['days']) >= 2,
                    'by_category': cell['by'], 'main': main, 'max_severity': cell['sev'], 'last_ms': cell['last_ms'],
                    'maneuver_ids': cell['maneuver_ids'], 'trip_ids': sorted(cell['trip_ids'])[-IDS_PER_CELL:]})
    out.sort(key=lambda c: (-c['days'], -c['count'], -c['max_severity'], -(c['last_ms'] or 0)))
    pts = sorted(kept, key=lambda p: -(p.get('at_ms') or 0))[:POINT_LIMIT]
    return {'cells': out[:CELL_LIMIT], 'cells_total': len(out), 'recurring': sum(1 for c in out if c['recurring']),
            'points': [[round(p['lat'], 5), round(p['lon'], 5), max(p['kinds'], key=p['kinds'].get), max(p['kinds'].values())] for p in pts],
            'total': len(kept), 'categories': list(categories), 'days': days, 'min_severity': min_severity, 'cell_m': CELL_M}
