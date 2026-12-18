"""Read-only diagnosis of the Drive Score v3 on real trips: what fires, how strongly, and what-if scores (WI-133).

Nothing is stored and the production score is untouched: the lab only re-evaluates the stored maneuver
projections with alternative parameters (`driving_score_v3.evaluate(..., params)`).
"""
import statistics

from backend.driving.driving_score_v3 import (MODEL_11, MODEL_VERSION_11, RATE_SCALE, SEVERITY_POINTS, SPEED_THRESHOLDS, TYPE_WEIGHT, evaluate,
                                       exposure_seconds, mean_acceleration)

TYPES = {1: 'BRAKING', 2: 'ACCELERATION', 3: 'STEERING', 4: 'JERK'}
MAX_TRIPS = 20

# Hypotheses to compare against the user's own judgement of each trip. Names say what changes.
# Production is MODEL_11 (1.1.0). The lab compares it with the previous 1.0.0 and with variants around it.
SCENARIOS = (
    ('modello 1.0 (precedente)', {}),
    ('MODELLO 1.1.0 (produzione)', MODEL_11),
    ('1.1.0 con accelerazione dal picco (come 1.0)', {**MODEL_11, 'acceleration_by_mean': None}),
    ('1.1.0 senza velocita', {**MODEL_11, 'speed_points': None}),
    ('1.1.0 con scala x1', {**MODEL_11, 'rate_scale': RATE_SCALE}),
    ('1.1.0 con scala x3', {**MODEL_11, 'rate_scale': RATE_SCALE * 3}),
    ('1.1.0 con sterzo laterale 3,5 / 4,5 / 5,5', {**MODEL_11, 'steering_by_lateral': {'low': 3.5, 'medium': 4.5, 'high': 5.5}}),
    ('1.1.0 con accelerazione media 1,5 / 2,2 / 3,0', {**MODEL_11, 'acceleration_by_mean': {'low': 1.5, 'medium': 2.2, 'high': 3.0}}),
    ('1.1.0 con velocita piu severa', {**MODEL_11, 'speed_points': ((110.0, 1.0), (130.0, 3.0), (150.0, 5.0))}),
)
# Component-peak thresholds to count how many detections would survive a stricter entry level.
SWEEP = {1: (3.5, 4.5, 6.0), 2: (2.5, 3.5, 4.5), 3: (4, 7, 10, 15, 20, 25, 30), 4: (12, 18, 25, 30, 40, 50)}


def quantiles(values):
    values = sorted(v for v in values if v is not None)
    if not values:
        return None
    pick = lambda q: values[min(len(values) - 1, int(q * (len(values) - 1) + 0.5))]  # noqa: E731
    return {'n': len(values), 'p10': round(pick(.1), 2), 'p50': round(pick(.5), 2), 'p90': round(pick(.9), 2),
            'max': round(values[-1], 2)}


def type_report(items, km):
    report = {}
    for type_id, name in TYPES.items():
        mine = [it for it in items if it.get('type_name') == name]
        components = [c for it in items for c in it['components'] if c['type'] == type_id]
        severity = {'LOW': 0, 'MEDIUM': 0, 'HIGH': 0}
        for it in mine:
            severity[it['severity_name']] = severity.get(it['severity_name'], 0) + 1
        peaks = [(it.get('peaks') or {}) for it in mine]
        report[name] = {
            'maneuvers': len(mine), 'per_100km': round(len(mine) / km * 100, 1) if km else None, 'severity': severity,
            'component_peak': quantiles([c['peak'] for c in components]),
            'entry_threshold': quantiles([c['entry_threshold'] for c in components]),
            'peak_over_entry': quantiles([c['peak'] / c['entry_threshold'] for c in components if c.get('entry_threshold')]),
            'duration_ms': quantiles([it.get('duration_ms') for it in mine]),
            'speed_max_kmh': quantiles([p.get('speed_max_kmh') for p in peaks]),
            'max_long_jerk': quantiles([p.get('max_long_jerk') for p in peaks]),
            'max_lat_jerk': quantiles([p.get('max_lat_jerk') for p in peaks]),
            'max_steering_rate_dps': quantiles([p.get('max_steering_rate_dps') for p in peaks]),
            'max_decel': quantiles([p.get('max_decel') for p in peaks]),
            'max_accel': quantiles([p.get('max_accel') for p in peaks]),
            'mean_accel': quantiles([mean_acceleration(it) for it in mine]) if name == 'ACCELERATION' else None,
            'max_lat_accel': quantiles([p.get('max_lat_accel') for p in peaks]),
            'steering_amplitude_deg': quantiles([p.get('steering_amplitude_deg') for p in peaks]),
            'component_duration_ms': quantiles([c.get('duration_ms') for c in components]),
        }
    return report


def sweep(items, km):
    """Detections per 100 km that would remain if the entry threshold of each type were raised (component peaks)."""
    result = {}
    for type_id, thresholds in SWEEP.items():
        peaks = [c['peak'] for it in items for c in it['components'] if c['type'] == type_id]
        result[TYPES[type_id]] = [{'min_peak': t, 'per_100km': round(sum(1 for v in peaks if v >= t) / km * 100, 1) if km else None}
                                  for t in thresholds]
    return result


def analyse(trips):
    """`trips`: [{'trip_id','style','distance_km','duration_ms','items'}]. Returns the lab report."""
    out_trips, pooled, km_total = [], [], 0.0
    for t in trips:
        km = t['distance_km']
        speed = t.get('speed_seconds')
        current = evaluate(t['items'], km, t['duration_ms'], True, MODEL_11, speed)
        out_trips.append({'trip_id': t['trip_id'], 'style': t.get('style'), 'km': round(km, 1) if km else None,
                          'minutes': round((t['duration_ms'] or 0) / 60000, 1), 'maneuvers': len(t['items']),
                          'score': current.get('score'), 'rate_per_100km': current.get('rate_per_100km'),
                          'categories': current.get('categories'),
                          'speed_minutes_over_kmh': {str(int(k)): round(v / 60, 1) for k, v in speed.items()} if speed else None,
                          'types': type_report(t['items'], km)})
        pooled += t['items']
        km_total += km or 0
    what_if = []
    for name, params in SCENARIOS:
        scores, categories = {}, {}
        for t in trips:
            result = evaluate(t['items'], t['distance_km'], t['duration_ms'], True, params or None, t.get('speed_seconds'))
            scores[str(t['trip_id'])] = result.get('score')
            categories[str(t['trip_id'])] = result.get('categories')
        what_if.append({'name': name, 'params': params, 'scores': scores, 'categories': categories})
    return {'model': MODEL_VERSION_11, 'weights': {TYPES[k]: v for k, v in MODEL_11['type_weight'].items()},
            'severity_points': {'LOW': SEVERITY_POINTS[1], 'MEDIUM': SEVERITY_POINTS[2], 'HIGH': SEVERITY_POINTS[3]},
            'rate_scale': MODEL_11['rate_scale'], 'trips': out_trips, 'all_trips': type_report(pooled, km_total) if trips else {},
            'sweep': sweep(pooled, km_total) if trips else {},
            'what_if': what_if,
            'help': 'peak e soglie sono nelle unita del firmware (jerk/sterzo in m/s^3, sterzo in gradi/s); '
                    'what_if mostra il punteggio dello stesso viaggio con parametri diversi, da confrontare col giudizio dell\'utente'}


def speed_over_seconds(history, device, trip_id, thresholds=SPEED_THRESHOLDS):
    """Seconds spent above each speed threshold (cumulative), from the observed speed samples of the trip."""
    with history.storage.reader() as c:
        plan = history.snapshots(c, device).get(str(trip_id))
        rows = history.observation_rows(c, device, plan['segments']) if plan else []
    return exposure_seconds(sorted(rows, key=lambda r: (str(r['boot_id']), int(r['acquired_us']))), thresholds)


def collect(history, device, trip_ids):
    """Load stored maneuver projections and basic stats of the given physical trips."""
    from backend.driving.driving_v3_storage import trip_maneuvers
    trips = []
    for trip_id in trip_ids[:MAX_TRIPS]:
        detail = history.detail(device, trip_id)
        statistics_ = detail['statistics']
        with history.storage.reader() as c:
            plan = history.snapshots(c, device).get(str(trip_id))
            items = trip_maneuvers(c, device, plan['segments']) if plan else []
        trips.append({'trip_id': trip_id, 'style': (detail.get('driving_style') or {}).get('style'),
                      'distance_km': statistics_.get('distance_km'), 'duration_ms': statistics_.get('duration_ms'), 'items': items,
                      'speed_seconds': speed_over_seconds(history, device, trip_id)})
    return trips
