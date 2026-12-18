"""Drive Score for Driving v3 maneuvers: static, deterministic, explainable (ADR-0092, ADR-0109).

Pure functions over maneuver projections; nothing is stored, so the score is recomputed from the
immutable maneuver packets whenever the model version changes. Parameters are PROVISIONAL: they
are not calibrated on vehicle data yet, which is why every result carries `calibration`.

Model: penalty points per maneuver -> rate per 100 km (per driving hour when distance is
unavailable) -> score = 100 * exp(-rate / scale), also per category.

Two parameter sets exist. The defaults are the original 1.0.0 model (kept for comparison in the score lab). Production
uses `MODEL_11` (1.1.0, WI-133): on real trips 1.0.0 scored every trip 0, because the firmware's JERK detector measures
accelerometer vibration and its STEERING detector (lateral jerk) fires on ordinary urban turns.
"""
import math

MODEL_VERSION = 'maneuver-score-1.0.0'
MODEL_VERSION_11 = 'maneuver-score-1.1.0'
STYLES = ('calm', 'normal', 'sporty')
STYLE_LABELS = {'calm': 'Calmo', 'normal': 'Normale', 'sporty': 'Sportivo'}

# Weight of one detection by type (BRAKING, ACCELERATION, STEERING, JERK) and by severity (LOW, MEDIUM, HIGH).
TYPE_WEIGHT = {1: 1.0, 2: 0.7, 3: 0.8, 4: 0.5}
SEVERITY_POINTS = {1: 1.0, 2: 3.0, 3: 7.0}
INTENSITY_CAP = 2.0       # peak/entry_threshold above this adds nothing (outlier guard)
SECONDARY_SHARE = 0.25    # merged secondary components count a quarter: they are the same situation
RATE_SCALE = 60.0         # points per 100 km giving score ~37; 6 points -> ~90
HOUR_TO_100KM = 0.6       # fallback exposure: 1 h ~ 60 km (only when distance is unavailable)
MIN_KM, MIN_MINUTES = 2.0, 5.0
CATEGORY = {1: 'braking', 2: 'acceleration', 3: 'steering', 4: 'smoothness'}
BANDS = ((90, 'Eccellente'), (75, 'Buono'), (55, 'Migliorabile'), (0, 'Brusco'))
# Overridable for what-if analysis (score lab, WI-133); the production score always uses these defaults.
# min_severity: component severity (1 LOW, 2 MEDIUM, 3 HIGH) below which a component of that type is ignored.
# min_peak: absolute component peak below which a component of that type is ignored.
# jerk_min_motion: a JERK component counts only if the speed-derived acceleration of its maneuver reached this (m/s^2):
#   the accelerometer jerk without any real speed change is vibration, not driving.
# steering_min_lat_accel: a STEERING component counts only if the lateral acceleration reached this (m/s^2).
# steering_by_lateral: {'low','medium','high'} lateral acceleration levels (m/s^2); a STEERING component takes its severity
#   from the maneuver's peak lateral acceleration instead of the firmware's jerk (an ordinary urban turn is ~2.5-3 m/s^2).
# speed_points: ((km/h, points per minute), ...) cumulative penalty for time spent above each speed; needs `speed_seconds`
#   (seconds above each threshold) given to evaluate(): motorway speed is driving style that no maneuver detector sees.
# acceleration_by_mean: {'low','medium','high'} levels (m/s^2) for the MEAN acceleration over the maneuver duration
#   (speed change / time): the firmware peak is a filtered derivative of wheel speed and can spike (a 7.1 m/s^2 peak at 60 km/h
#   in a trip the driver rated calm); applies to maneuvers whose primary type is ACCELERATION.
# model_version: label written in the result.
DEFAULT_PARAMS = {'type_weight': TYPE_WEIGHT, 'severity_points': SEVERITY_POINTS, 'rate_scale': RATE_SCALE, 'min_severity': {},
                  'min_peak': {}, 'jerk_min_motion': None, 'steering_min_lat_accel': None, 'steering_by_lateral': None,
                  'speed_points': None, 'acceleration_by_mean': None, 'model_version': None}

SPEED_THRESHOLDS = (90.0, 110.0, 130.0, 150.0)
# Production model 1.1.0 (WI-133, ADR-0109). Provisional: tuned on two rated trips, to be retuned with more ratings.
MODEL_11 = {
    'model_version': MODEL_VERSION_11,
    'type_weight': {1: 1.0, 2: 0.7, 3: 0.8, 4: 0.0},                       # JERK counted but weightless: vibration
    'steering_by_lateral': {'low': 3.0, 'medium': 4.0, 'high': 5.0},       # m/s^2; an ordinary urban turn is 2.5-3
    'acceleration_by_mean': {'low': 2.0, 'medium': 2.8, 'high': 3.6},      # m/s^2; 2.8 = 0-100 km/h in 10 s
    'speed_points': ((110.0, 0.5), (130.0, 2.0), (150.0, 4.0)),            # points per minute above, cumulative
    'rate_scale': RATE_SCALE * 2,
}


def _param(params, name):
    return (params or {}).get(name, DEFAULT_PARAMS[name])


def _component_points(c, params=None, severity=None, intensity=None):
    if intensity is None:
        intensity = min(max(c['peak'] / c['entry_threshold'], 1.0), INTENSITY_CAP) if c.get('entry_threshold') else 1.0
    return (_param(params, 'type_weight')[c['type']] * _param(params, 'severity_points')[severity or c['severity']]
            * (0.5 + 0.5 * intensity))


def mean_acceleration(item):
    """Mean speed-derived acceleration over the maneuver (m/s^2), or None without speeds or duration."""
    peaks = item.get('peaks') or {}
    seconds = (item.get('duration_ms') or 0) / 1000
    start, end = peaks.get('speed_start_kmh'), peaks.get('speed_end_kmh')
    if seconds <= 0 or start is None or end is None:
        return None
    return max(0.0, (end - start) / 3.6 / seconds)


def maneuver_points(item, params=None):
    """Points of one maneuver by category. The strongest component counts in full, the others partially."""
    floor, min_peak = _param(params, 'min_severity'), _param(params, 'min_peak')
    jerk_motion, steer_lat = _param(params, 'jerk_min_motion'), _param(params, 'steering_min_lat_accel')
    peaks = item.get('peaks') or {}
    motion = max(peaks.get('max_decel') or 0.0, peaks.get('max_accel') or 0.0)
    lateral = peaks.get('max_lat_accel') or 0.0

    by_lateral, by_mean = _param(params, 'steering_by_lateral'), _param(params, 'acceleration_by_mean')
    mean = mean_acceleration(item) if by_mean and item.get('type_name') == 'ACCELERATION' else None
    parts = []
    for c in item['components']:
        severity, intensity = c['severity'], None
        if c['type'] == 3 and by_lateral:
            severity = 3 if lateral >= by_lateral['high'] else 2 if lateral >= by_lateral['medium'] else \
                1 if lateral >= by_lateral['low'] else 0
            if not severity:
                continue  # an ordinary turn
            intensity = 1.0
        elif c['type'] == 2 and mean is not None:
            severity = 3 if mean >= by_mean['high'] else 2 if mean >= by_mean['medium'] else 1 if mean >= by_mean['low'] else 0
            if not severity:
                continue  # a gentle pull-away
            intensity = 1.0
        elif c['type'] == 2 and by_mean:
            # acceleration inside a maneuver of another type (merged detection): there is no mean to judge it by, and its
            # firmware peak is the unreliable measure; count it as mild at most
            severity, intensity = min(severity, 1), 1.0
        if severity < floor.get(c['type'], 1) or c['peak'] < min_peak.get(c['type'], 0.0):
            continue
        if c['type'] == 4 and jerk_motion is not None and motion < jerk_motion:
            continue
        if c['type'] == 3 and steer_lat is not None and lateral < steer_lat:
            continue
        parts.append((_component_points(c, params, severity, intensity), c['type']))
    parts.sort(reverse=True)
    result = {}
    for rank, (points, kind) in enumerate(parts):
        result[CATEGORY[kind]] = result.get(CATEGORY[kind], 0.0) + points * (1.0 if rank == 0 else SECONDARY_SHARE)
    return result


def _band(value):
    return next(label for floor, label in BANDS if value >= floor)


def exposure_seconds(rows, thresholds=SPEED_THRESHOLDS):
    """Seconds spent above each speed threshold (cumulative). `rows`: time-ordered observations with
    `boot_id`, `acquired_us` and `speed`; gaps over 2 s and boot changes are not counted."""
    over = {t: 0.0 for t in thresholds}
    rows = list(rows)
    for previous, row in zip(rows, rows[1:]):
        dt = (int(row['acquired_us']) - int(previous['acquired_us'])) / 1e6
        if previous['boot_id'] != row['boot_id'] or not 0 < dt <= 2 or previous['speed'] is None:
            continue
        for threshold in thresholds:
            if previous['speed'] > threshold:
                over[threshold] += dt
    return over


def _unscored(reason, counted, exposure, model=MODEL_VERSION):
    return {'model': model, 'status': 'insufficient_data', 'reason': reason, 'score': None, 'label': 'Non valutabile',
        'calibration': 'provisional', 'exposure': exposure, 'maneuvers_counted': counted}


def evaluate(items, distance_km, duration_ms, stream_present, params=None, speed_seconds=None):
    """Score a trip. `stream_present` is False when the firmware v3 stream never covered the trip."""
    usable = [it for it in items if not it['quality']['data_incomplete']]
    minutes = (duration_ms or 0) / 60000
    km = distance_km if distance_km and distance_km >= MIN_KM else None
    exposure = {'distance_km': distance_km, 'duration_min': round(minutes, 2) if duration_ms else None,
        'basis': 'distance' if km else 'duration'}
    model = _param(params, 'model_version') or MODEL_VERSION
    if not stream_present:
        return _unscored('no_maneuver_stream', 0, exposure, model)
    if km is None and minutes < MIN_MINUTES:
        return _unscored('trip_too_short', len(usable), exposure, model)
    units = km / 100 if km else minutes / 60 * HOUR_TO_100KM
    totals = {name: 0.0 for name in CATEGORY.values()}
    for it in usable:
        for name, points in maneuver_points(it, params).items():
            totals[name] += points
    speed_points = _param(params, 'speed_points')
    if speed_points and speed_seconds is not None:  # motorway speed: invisible to the maneuver detectors
        totals['speed'] = sum(speed_seconds.get(threshold, 0.0) / 60 * per_minute for threshold, per_minute in speed_points)
    rates = {name: round(points / units, 3) for name, points in totals.items()}
    overall_rate = sum(rates.values())
    scale = _param(params, 'rate_scale')
    categories = {name: round(100 * math.exp(-rate / scale), 1) for name, rate in rates.items()}
    score = round(100 * math.exp(-overall_rate / scale), 1)
    excluded = len(items) - len(usable)
    return {'model': model, 'status': 'provisional', 'score': score, 'label': _band(score),
        'calibration': 'provisional', 'categories': categories, 'rate_per_100km': round(overall_rate, 3),
        'category_rates': rates, 'points': {n: round(p, 2) for n, p in totals.items()}, 'exposure': exposure,
        'maneuvers_counted': len(usable), 'maneuvers_excluded_data_incomplete': excluded,
        'confidence': 'low' if items and excluded * 2 > len(items) else ('medium' if units < 0.2 else 'high'),
        'notes': 'Parametri non calibrati su guide reali; usare le etichette di stile per confrontarli.'}
