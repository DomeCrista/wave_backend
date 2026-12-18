"""Coaching of a trip: what to work on, measured against the driver's own usual, never against a made-up ideal (WI-140, ADR-0127).

Pure function of the digests already built. For each habit that costs fuel, comfort or safety (hard braking, hard acceleration,
hard cornering, time above 130 km/h, engine running while stopped, coasting) the trip is compared with the median of the driver's
previous trips. Worse than usual by a clear margin = something to work on; better = a strength. The assistant only words it; the
numbers, the ranking and the goal are decided here. Maneuver counts include every severity: they are compared with the same driver's
own history, so the mix cancels out. Estimates are estimates: the unit of every figure says what it is.
"""
import statistics

BASELINE_TRIPS = 10     # previous trips that make the «usual»
MIN_BASELINE = 3        # fewer and the comparison is not made
MIN_KM = 3.0            # a shorter trip tells nothing about habits
WORSE_RATIO = 0.25      # at least a quarter worse than usual, and by at least `min_abs`
TREND_MIN = 6           # trips needed to say whether a habit is improving
TREND_RATIO = 0.15

# key, label, unit, higher_is_better, floor (denominator floor), min_abs (smallest difference worth mentioning)
METRICS = (
    ('braking', 'Frenate decise', 'ogni 100 km', False, 1.0, 1.5),
    ('acceleration', 'Accelerazioni decise', 'ogni 100 km', False, 1.0, 1.5),
    ('steering', 'Curve decise', 'ogni 100 km', False, 1.0, 1.5),
    ('fast', 'Tempo oltre 130 km/h', 'min ogni 100 km', False, 1.0, 1.0),
    ('idle', 'Motore al minimo da fermo (senza Start&Stop)', '% del viaggio', False, 2.0, 2.0),
    ('coasting', 'Rilascio con iniezione tagliata', '% del tempo in marcia', True, 5.0, 5.0),
)
LABELS = {key: label for key, label, *_ in METRICS}


def _value(digest, key):
    """The metric of one trip, or None when the trip does not have it."""
    km = digest.get('distance_km') or 0
    if km < MIN_KM:
        return None
    if key in ('braking', 'acceleration', 'steering'):
        by_type = {k.upper(): v for k, v in ((digest.get('maneuvers') or {}).get('by_type') or {}).items()}
        if (digest.get('maneuvers') or {}).get('total') is None or key.upper() not in by_type:
            return None
        return by_type[key.upper()] / km * 100
    eco = digest.get('eco') or {}
    if key == 'fast':
        return None if eco.get('over_130_min') is None else eco['over_130_min'] / km * 100
    if key == 'idle':
        minutes = digest.get('duration_min') or 0
        return None if eco.get('idle_min') is None or not minutes else eco['idle_min'] / minutes * 100
    return eco.get('coasting_percent')


def _round(value, digits=1):
    return round(value, digits)


def _gap(value, usual, higher_is_better, floor):
    """How much worse than usual (positive) or better (negative), as a fraction of the usual (never below the floor)."""
    diff = (usual - value) if higher_is_better else (value - usual)
    return diff / max(usual, floor)


def _trend(values, key, higher_is_better, floor):
    """Are the last three trips better or worse than the seven before them? None without enough trips."""
    if len(values) < TREND_MIN:
        return None
    recent, before = statistics.median(values[-3:]), statistics.median(values[:-3][-7:])
    gap = _gap(recent, before, higher_is_better, floor)
    return 'in peggioramento' if gap >= TREND_RATIO else 'in miglioramento' if gap <= -TREND_RATIO else 'stabile'


def _item(key, label, unit, value, usual, gap, trend):
    return {'area': key, 'label': label, 'unit': unit, 'value': _round(value), 'usual': _round(usual),
            'percent': round(abs(gap) * 100), 'trend': trend}


def goal_text(focus):
    """The goal for the next trip: back to the usual value of the habit that slipped most."""
    word = 'sotto' if not focus['higher_is_better'] else 'almeno a'
    return f'{focus["label"]}: restare {word} {format(focus["usual"], "g").replace(".", ",")} {focus["unit"]}'


def assess(digest, previous):
    """Every habit the trip has data for, against the driver's own usual: ([{key, label, unit, higher_is_better, value, usual, gap, status, trend}], earlier trips used).
    `status` is worse / better / ok; the usual is the median of the last BASELINE_TRIPS earlier trips (at least MIN_BASELINE of them)."""
    before = sorted((d for d in previous if d.get('start_ms', 0) < digest.get('start_ms', 0) and d.get('trip_id') != digest.get('trip_id')),
                    key=lambda d: d['start_ms'])[-BASELINE_TRIPS:]
    out = []
    if (digest.get('distance_km') or 0) < MIN_KM or len(before) < MIN_BASELINE:
        return out, len(before)
    for key, label, unit, higher, floor, min_abs in METRICS:
        value = _value(digest, key)
        history = [v for v in (_value(d, key) for d in before) if v is not None]
        if value is None or len(history) < MIN_BASELINE:
            continue
        usual = statistics.median(history)
        gap = _gap(value, usual, higher, floor)
        status = 'worse' if gap >= WORSE_RATIO and abs(value - usual) >= min_abs else \
            'better' if gap <= -WORSE_RATIO and abs(value - usual) >= min_abs else 'ok'
        out.append({'key': key, 'label': label, 'unit': unit, 'higher_is_better': higher, 'value': value, 'usual': usual, 'gap': gap,
                    'status': status, 'trend': _trend(history + [value], key, higher, floor)})
    return out, len(before)


def build_coaching(digest, previous):
    """`previous`: the digests of the driver (any order); only those that started before this trip count."""
    base = {'status': 'ok', 'baseline_trips': 0, 'focus': [], 'strengths': [], 'goal': None}
    if (digest.get('distance_km') or 0) < MIN_KM:
        return {**base, 'status': 'too_short'}
    habits, count = assess(digest, previous)
    base['baseline_trips'] = count
    if count < MIN_BASELINE:
        return {**base, 'status': 'few_trips'}
    worse = sorted((h for h in habits if h['status'] == 'worse'), key=lambda h: -h['gap'])[:2]
    better = sorted((h for h in habits if h['status'] == 'better'), key=lambda h: h['gap'])[:1]

    def entry(h):
        return {**_item(h['key'], h['label'], h['unit'], h['value'], h['usual'], h['gap'], h['trend']), 'higher_is_better': h['higher_is_better']}
    base['focus'], base['strengths'] = [entry(h) for h in worse], [entry(h) for h in better]
    if base['focus']:
        base['goal'] = {'area': base['focus'][0]['area'], 'text': goal_text(base['focus'][0])}
    return base


# ---- the coaching page: every trip of a period against its own usual (WI-141, ADR-0128) --------------------------
TIPS = {
    'braking': "Anticipa i rallentamenti: solleva il piede in anticipo e lascia che sia l'auto a rallentare prima di toccare il freno.",
    'acceleration': 'Dai gas in modo progressivo, soprattutto dai semafori e in uscita dalle curve: i colpi di acceleratore costano carburante.',
    'steering': 'Scegli la traiettoria più larga e rallenta prima della curva, non dentro: sterzate più dolci sono più sicure e confortevoli.',
    'fast': 'Restare sui 110-120 km/h invece di superare i 130 riduce molto il consumo in autostrada e stanca meno.',
    'idle': "Con l'auto ferma a lungo spegni il motore: ogni minuto al minimo brucia carburante senza farti avanzare.",
    'coasting': "Quando vedi un rallentamento o una discesa, solleva il piede e lascia scorrere: a rilascio l'iniezione è tagliata.",
}
RANGES_MS = {'7d': 7 * 86_400_000, '30d': 30 * 86_400_000, '90d': 90 * 86_400_000}
MAX_LIST = 40
MAX_TIMELINE = 500


def _habit_trend(points, higher, floor):
    """First half of the period against the second: did the median of the habit move by more than TREND_RATIO?"""
    if len(points) < 4:
        return None
    half = len(points) // 2
    gap = _gap(statistics.median(p['value'] for p in points[half:]), statistics.median(p['value'] for p in points[:half]), higher, floor)
    return 'in peggioramento' if gap >= TREND_RATIO else 'in miglioramento' if gap <= -TREND_RATIO else 'stabile'


def build_overview(digests, from_ms, to_ms):
    """Habits per trip in [from_ms, to_ms): series with the usual of the moment, KPIs, habits to work on and strengths.
    Every trip is judged against the trips before it (also those before the period), exactly as in the trip's own coaching."""
    ordered = sorted((d for d in digests if d.get('start_ms') is not None), key=lambda d: (d['start_ms'], d.get('trip_id', 0)))
    trips, series = [], {m[0]: [] for m in METRICS}
    for i, digest in enumerate(ordered):
        if not from_ms <= digest['start_ms'] < to_ms or (digest.get('distance_km') or 0) < MIN_KM:
            continue
        habits, _ = assess(digest, ordered[:i])
        trips.append({'trip_id': digest.get('trip_id'), 'start_ms': digest['start_ms'], 'km': round(digest['distance_km'], 1), 'judged': bool(habits),
                      'worse': [h['key'] for h in habits if h['status'] == 'worse'], 'better': [h['key'] for h in habits if h['status'] == 'better']})
        for h in habits:
            series[h['key']].append({'trip_id': digest.get('trip_id'), 'start_ms': digest['start_ms'], 'value': round(h['value'], 2),
                                     'usual': round(h['usual'], 2), 'gap_percent': round(h['gap'] * 100), 'status': h['status']})
    judged = [t for t in trips if t['judged']]
    habits_out = []
    for key, label, unit, higher, floor, _min_abs in METRICS:
        points = series[key]
        if not points:
            continue
        habits_out.append({'area': key, 'label': label, 'unit': unit, 'higher_is_better': higher, 'tip': TIPS[key], 'trips': len(points),
                           'worse_trips': sum(1 for p in points if p['status'] == 'worse'), 'better_trips': sum(1 for p in points if p['status'] == 'better'),
                           'trend': _habit_trend(points, higher, floor), 'median': round(statistics.median(p['value'] for p in points), 1),
                           'usual': round(statistics.median(p['usual'] for p in points), 1), 'latest': points[-1], 'series': points})
    to_work_on = sorted((h for h in habits_out if h['worse_trips']), key=lambda h: (-h['worse_trips'] / h['trips'], -h['worse_trips']))
    strengths = sorted((h for h in habits_out if h['better_trips']), key=lambda h: (-h['better_trips'] / h['trips'], -h['better_trips']))
    streak = 0
    for t in reversed(judged):
        if t['worse']:
            break
        streak += 1
    in_line = sum(1 for t in judged if not t['worse'])
    share = in_line / len(judged) if judged else None
    top = to_work_on[0] if to_work_on else None
    return {
        'from_ms': from_ms, 'to_ms': to_ms,
        'kpis': {'trips': len(trips), 'judged': len(judged), 'in_line_percent': round(share * 100) if judged else None, 'streak': streak,
                 'improving': sum(1 for h in habits_out if h['trend'] == 'in miglioramento'),
                 'worsening': sum(1 for h in habits_out if h['trend'] == 'in peggioramento'), 'focus_area': top['area'] if top else None},
        'goal': {'area': top['area'], 'text': f'{top["label"]}: tornare al tuo solito ({format(top["usual"], "g").replace(".", ",")} {top["unit"]})'} if top else None,
        'mood': 'preoccupato' if len(to_work_on) >= 2 and share is not None and share < 0.5
        else 'contento' if share is not None and (share >= 0.7 or streak >= 3) else 'neutro',
        'habits': habits_out, 'to_work_on': [h['area'] for h in to_work_on], 'strengths': [h['area'] for h in strengths],
        'trips': trips[-MAX_LIST:][::-1],
        # one entry per trip for the charts: [start_ms, habits to correct, strengths, judged 0/1]
        'timeline': [[t['start_ms'], len(t['worse']), len(t['better']), int(t['judged'])] for t in trips[-MAX_TIMELINE:]],
    }


def public_coaching(coaching):
    """What goes to the model: Italian keys, no flags of the code."""
    def item(e):
        return {k: v for k, v in {'area': e['label'], 'questo_viaggio': e['value'], 'tuo_solito': e['usual'], 'unita': e['unit'],
                                  'differenza_percento': e['percent'], 'andamento_recente': e['trend']}.items() if v is not None}
    return {'stato': coaching['status'], 'viaggi_di_confronto': coaching['baseline_trips'],
            'da_migliorare': [item(e) for e in coaching['focus']], 'punti_di_forza': [item(e) for e in coaching['strengths']],
            'obiettivo': coaching['goal']['text'] if coaching['goal'] else None}
