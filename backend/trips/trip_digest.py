"""Compact trip digests, driver profile and deterministic forecasts (WI-132, ADR-0107).

The backend computes every number; Gemini (later) only words them. Nothing here touches the network.
A digest is a small, recomputable projection of a trip (raw data stays immutable): it never contains
coordinates, exact timestamps or device identifiers in its public form.
"""
import json
import logging
import sqlite3
import statistics
import threading
import time
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone

from backend.trips import signals as trip_signals

log = logging.getLogger(__name__)

SCHEMA_VERSION = 5  # 5: trip signal accumulators (WI-163, ADR-0149); 4: brake use and hard-braking positions (ADR-0142); 3: eco, ambient temperature and route ends (ADR-0110)
PRIVATE_KEYS = ('trip_id', 'device_id', 'built_at_ms', 'start_ms', 'schema', 'brake_points', 'signal_points', 'signal_versions')
LEGACY_SCORE_MODELS = (None, 'maneuver-score-1.0.0')
TANK_L = 44.0  # confirmed by the user (2026-11-12)
RESERVE_L = 5.0  # assumed level of the reserve light **[V]**
CO2_G_PER_L = 2310.0  # petrol, tank-to-wheel **[D]** (the car is a PureTech)
IDLE_L_PER_H = 0.22   # idle burn of the fuel model (trip_overview.fuel_rate), used to price an engine stop
COORD_DIGITS = 2      # ~1 km: enough to name an area, not a doorstep
SAME_ROUTE_DEG = 0.03 # ends closer than ~3 km in both axes count as the same route
MIN_KM = 1.0  # shorter trips are noise for ratios
RECENT = 5
MIN_SLOT_DAYS = 2  # a habit needs at least two different days, not two trips of the same evening
SCORE_FLOOR = 10.0  # a mean score this low carries no information (saturated model)
URBAN_MAX_KMH, EXTRA_MAX_KMH = 50.0, 90.0
PARTS = ((6, 'notte'), (12, 'mattina'), (15, 'pranzo'), (19, 'pomeriggio'), (24, 'sera'))
WEEKDAYS = ('lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato', 'domenica')
STYLE_LABEL = {'calm': 'calmo', 'normal': 'normale', 'sporty': 'sportivo'}

SCHEMA = """
CREATE TABLE IF NOT EXISTS trip_digests (
    trip_id INTEGER PRIMARY KEY,
    device_id TEXT NOT NULL,
    boundary_version INTEGER NOT NULL,
    schema_version INTEGER NOT NULL,
    built_at_ms INTEGER NOT NULL,
    digest TEXT NOT NULL
);
"""


def now_ms():
    return time.time_ns() // 1_000_000


# ---- local time (Europe/Rome without tzdata: the slim image has none) -----------------------------
def _last_sunday(year, month):
    day = datetime(year, month, 31)
    return day - timedelta(days=(day.weekday() + 1) % 7)


def local_time(ms):
    utc = datetime.fromtimestamp(ms / 1000, timezone.utc).replace(tzinfo=None)
    start = _last_sunday(utc.year, 3).replace(hour=1)
    end = _last_sunday(utc.year, 10).replace(hour=1)
    return utc + timedelta(hours=2 if start <= utc < end else 1)


def part_of_day(hour):
    return next(name for limit, name in PARTS if hour < limit)


def day_type(weekday):
    return 'weekend' if weekday >= 5 else 'feriale'


def slot_key(local):
    return f'{day_type(local.weekday())} {part_of_day(local.hour)}'


def confidence(n):
    return None if n <= 0 else 'bassa' if n < 3 else 'media' if n < 10 else 'alta'


def _round(value, digits=1):
    return None if value is None else round(value, digits)


def _median(values):
    values = [v for v in values if v is not None]
    return statistics.median(values) if values else None


def _mean(values):
    values = [v for v in values if v is not None]
    return statistics.fmean(values) if values else None


def _end_points(overview):
    paths = [p for p in (((overview or {}).get('route') or {}).get('paths') or []) if p]
    if not paths:
        return None
    (lon0, lat0), (lon1, lat1) = paths[0][0], paths[-1][-1]
    return {'start': [round(lat0, COORD_DIGITS), round(lon0, COORD_DIGITS)], 'end': [round(lat1, COORD_DIGITS), round(lon1, COORD_DIGITS)]}


def build_eco(overview, distance, duration_min):
    """Waste and savings of a trip in minutes, litres and CO2 (estimates of the user's fuel model, not measurements)."""
    eco = (overview or {}).get('eco')
    if not eco or not duration_min:
        return None
    idle_l, stop_h = eco['idle_l'], eco['stop_s'] / 3600
    liters = ((overview.get('fuel') or {}).get('liters')) or 0
    moving = eco['moving_s']
    return {'idle_min': _round(eco['idle_s'] / 60), 'idle_co2_g': round(idle_l * CO2_G_PER_L),
            'stop_start_min': _round(eco['stop_s'] / 60), 'stop_start_count': eco['stops'],
            'stop_start_co2_saved_g': round(stop_h * IDLE_L_PER_H * CO2_G_PER_L),
            'coasting_percent': round(eco['coast_s'] / moving * 100) if moving else None,
            'over_130_min': _round(eco['fast_s'] / 60), 'rpm_mean': _round((overview or {}).get('rpm_mean'), 0),
            'co2_g_per_km': round(liters * CO2_G_PER_L / distance) if liters and distance else None}


# ---- digest of one trip ----------------------------------------------------------------------------
def build_digest(device, trip_id, created_at_ms, statistics_, overview, speed_seconds, references, style, now=None):
    """Pure function of already computed trip data. `speed_seconds` = {'urban','extra','fast'} observed seconds."""
    local = local_time(created_at_ms)
    distance = statistics_.get('distance_km')
    duration_min = (statistics_.get('duration_ms') or 0) / 60000
    maneuvers = statistics_.get('maneuvers') or {}
    total_maneuvers = maneuvers.get('total')
    by_type = {name: sum(levels.values()) for name, levels in (maneuvers.get('by_type') or {}).items()}
    score = statistics_.get('drive_score') or {}
    fuel = (overview or {}).get('fuel') or {}
    refs = [r['consumption_l100km'] for r in references if r.get('consumption_l100km')]
    seconds = sum(speed_seconds.values()) if speed_seconds else 0
    brake = (overview or {}).get('brake') or {}
    signals, signal_points = trip_signals.split_private((overview or {}).get('signals'))
    return {
        'schema': SCHEMA_VERSION, 'trip_id': trip_id, 'device_id': device, 'built_at_ms': now or now_ms(),
        'start_ms': created_at_ms,
        'when': {'weekday': local.weekday(), 'day_type': day_type(local.weekday()), 'part': part_of_day(local.hour),
                 'hour': local.hour},
        'distance_km': _round(distance, 2), 'duration_min': _round(duration_min, 1),
        'speed_mean_kmh': _round((overview or {}).get('speed_mean_kmh')), 'speed_max_kmh': _round(statistics_.get('speed_max_kmh')),
        'speed_mix': {k: round(v / seconds, 3) for k, v in speed_seconds.items()} if seconds else None,
        'maneuvers': {'total': total_maneuvers,
                      'per_100km': _round(total_maneuvers / distance * 100) if total_maneuvers is not None and distance else None,
                      'by_type': by_type},
        'score': {'value': score.get('score'), 'status': score.get('status'), 'model': score.get('model'), 'categories': score.get('categories'),
                  'rate_per_100km': score.get('rate_per_100km')},
        'fuel': {'l_per_100km': _round(fuel.get('l_per_100km'), 2), 'liters': _round(fuel.get('liters'), 2),
                 'reference_l_per_100km': _round(statistics.fmean(refs), 2) if refs else None,
                 'source': 'modello utente (stima)'},
        'user_style': STYLE_LABEL.get(style),
        'eco': build_eco(overview, distance, duration_min),
        'ambient_c': {k: _round(v) for k, v in ((overview or {}).get('ambient_c') or {}).items()} or None,
        'route': _end_points(overview),
        'brake': {k: v for k, v in brake.items() if k != 'points'} if brake.get('status') == 'measured' else None,
        'brake_points': brake.get('points') or [],
        'signals': signals or None, 'signal_points': signal_points, 'signal_versions': trip_signals.versions(),
        'data': {'has_can': statistics_.get('has_can'), 'coverage_percent': _round(statistics_.get('coverage_percent'), 0)},
    }


def _signals_current(stored):
    """True when the stored digest was built with the current accumulator versions: a text check, no JSON parsing
    (`ensure` looks at every trip). json.dumps keeps the module order of `versions()`, so the substring is exact."""
    return '"signal_versions": ' + json.dumps(trip_signals.versions()) in stored['digest']


# Segnali tenuti fuori da ciò che va a Gemini: il limite della telecamera ha confidenza media finché non è confrontato con il
# quadro strumenti (ADR-0159); resta nel riassunto salvato, nelle schede e nei punti critici.
GEMINI_HIDDEN_SIGNALS = frozenset(('speed_limit', 'charts'))   # charts: solo lo stato, le serie restano nella panoramica (GUI-100)


def public_digest(digest):
    """What may leave the backend: no ids, no exact timestamps, no precise coordinates (only the ~1 km route ends of ADR-0110)."""
    public = {k: v for k, v in digest.items() if k not in PRIVATE_KEYS}
    if isinstance(public.get('signals'), dict):
        public['signals'] = {k: v for k, v in public['signals'].items() if k not in GEMINI_HIDDEN_SIGNALS} or None
    return public


PART_ADJ = {'notte': 'notturno', 'mattina': 'mattutino', 'pranzo': 'a pranzo', 'pomeriggio': 'pomeridiano', 'sera': 'serale'}


def auto_title(digest):
    """Title without a model: «Viaggio serale di venerdì», or «Giro …» when start and end are in the same area (ADR-0111)."""
    when, route = digest.get('when') or {}, digest.get('route')
    loop = bool(route) and all(abs(a - b) <= SAME_ROUTE_DEG for a, b in zip(route['start'], route['end']))
    day = WEEKDAYS[when['weekday']] if isinstance(when.get('weekday'), int) else None
    return ' '.join(filter(None, ['Giro' if loop else 'Viaggio', PART_ADJ.get(when.get('part')), f'di {day}' if day else None]))


def similar_routes(digest, digests):
    """Earlier trips with the same start and end (within ~3 km): how this one compares with the usual route. None when new."""
    route = digest.get('route')
    if not route:
        return None
    near = lambda p, q: abs(p[0] - q[0]) <= SAME_ROUTE_DEG and abs(p[1] - q[1]) <= SAME_ROUTE_DEG  # noqa: E731
    same = [d for d in digests if d.get('trip_id') != digest.get('trip_id') and (d.get('route') or {}).get('start')
            and near(d['route']['start'], route['start']) and near(d['route']['end'], route['end'])]
    if not same:
        return None
    usual = _mean([d['fuel']['l_per_100km'] for d in same if d['fuel']['l_per_100km']])
    now = digest['fuel']['l_per_100km']
    return {'viaggi_simili': len(same), 'consumo_abituale_l100km': _round(usual, 1), 'consumo_questo_viaggio_l100km': now,
            'differenza_percento': _round((now - usual) / usual * 100, 0) if usual and now else None,
            'durata_abituale_min': _round(_mean([d['duration_min'] for d in same]), 0), 'durata_questo_viaggio_min': digest['duration_min']}


# ---- profile ---------------------------------------------------------------------------------------
def build_profile(digests, now=None):
    """Aggregate digests (oldest first). Only trips with a usable distance feed ratios."""
    usable = [d for d in digests if (d.get('distance_km') or 0) >= MIN_KM]
    n = len(usable)
    if not n:
        return {'trips': 0, 'confidence': None}
    km = sum(d['distance_km'] for d in usable)
    days = {local_time(d['start_ms']).date() for d in usable}
    slots = defaultdict(list)
    for d in usable:
        slots[f'{d["when"]["day_type"]} {d["when"]["part"]}'].append(d)
    seconds = [(d['duration_min'] or 0, d['speed_mix']) for d in usable if d.get('speed_mix')]
    total_min = sum(m for m, _ in seconds) or 1
    mix = {k: round(sum(m * mix_[k] for m, mix_ in seconds) / total_min, 3) for k in ('urban', 'extra', 'fast')} if seconds else None

    def litres_km(items):
        pairs = [(d['fuel']['liters'], d['distance_km']) for d in items if d['fuel']['liters'] and d['fuel']['l_per_100km']]
        return sum(p[0] for p in pairs) / sum(p[1] for p in pairs) * 100 if pairs else None, len(pairs)

    recent, prior = usable[-RECENT:], usable[:-RECENT]
    consumption_all, n_fuel = litres_km(usable)
    consumption_recent, _ = litres_km(recent)
    consumption_prior, n_prior = litres_km(prior)
    gaps = [d['fuel']['l_per_100km'] - d['fuel']['reference_l_per_100km'] for d in usable
            if d['fuel']['l_per_100km'] and d['fuel']['reference_l_per_100km']]
    scores = [d['score']['value'] for d in usable if isinstance(d['score'].get('value'), (int, float))]
    score_recent = _mean([d['score']['value'] for d in recent if isinstance(d['score'].get('value'), (int, float))])
    score_prior = _mean([d['score']['value'] for d in prior if isinstance(d['score'].get('value'), (int, float))])
    categories = defaultdict(list)
    for d in usable:
        for name, value in (d['score'].get('categories') or {}).items():
            categories[name].append(value)
    return {
        'trips': n, 'confidence': confidence(n), 'total_km': _round(km), 'active_days': len(days),
        'span_days': (max(d['start_ms'] for d in usable) - min(d['start_ms'] for d in usable)) // 86_400_000 + 1,
        'typical': {'km': _round(_median([d['distance_km'] for d in usable])),
                    'minutes': _round(_median([d['duration_min'] for d in usable]), 0)},
        'speed_mix': mix,
        'slots': {key: {'n': len({local_time(d['start_ms']).date() for d in items}), 'trips': len(items),
                        'km': _round(_median([d['distance_km'] for d in items])),
                        'minutes': _round(_median([d['duration_min'] for d in items]), 0),
                        'l_per_100km': _round(litres_km(items)[0], 2)} for key, items in slots.items()},
        'consumption': {'n': n_fuel, 'confidence': confidence(n_fuel), 'mean_l_per_100km': _round(consumption_all, 2),
                        'recent_l_per_100km': _round(consumption_recent, 2),
                        'prior_l_per_100km': _round(consumption_prior, 2) if n_prior else None,
                        'model_minus_reference_l_per_100km': _round(_mean(gaps), 2), 'reference_trips': len(gaps)},
        'driving': {'score_mean': _round(_mean(scores)), 'score_recent': _round(score_recent),
                    'score_prior': _round(score_prior) if prior else None,
                    'categories': {k: _round(_mean(v)) for k, v in categories.items()},
                    'model': usable[-1]['score'].get('model'),
                    'maneuvers_per_100km': _round(_mean([d['maneuvers']['per_100km'] for d in usable])),
                    'user_styles': dict(Counter(d['user_style'] for d in usable if d.get('user_style')))},
    }


# ---- forecasts -------------------------------------------------------------------------------------
def next_slot(profile, now):
    """The next upcoming (day type, part of day) seen on at least 2 different days; the busiest such slot otherwise."""
    slots = {k: v for k, v in (profile.get('slots') or {}).items() if v.get('n', 0) >= MIN_SLOT_DAYS}
    if not slots:
        return None
    start = local_time(now)
    for hours in range(1, 49):
        moment = start + timedelta(hours=hours)
        key = slot_key(moment)
        if key in slots:
            when = 'oggi' if moment.date() == start.date() else 'domani' if moment.date() == (start + timedelta(days=1)).date() \
                else WEEKDAYS[moment.weekday()]
            return key, f'{when} {part_of_day(moment.hour)}'
    key = max(slots, key=lambda k: slots[k]['n'])
    return key, key


def build_forecasts(profile, fuel_level, now):
    result = {}
    if not profile.get('trips'):
        return result
    slot = next_slot(profile, now)
    if slot:
        key, label = slot
        info = profile['slots'][key]
        result['next_trip'] = {'label': label, 'km': info['km'], 'minutes': info['minutes'],
                               'l_per_100km': info['l_per_100km'] or profile['consumption']['mean_l_per_100km'],
                               'based_on_trips': info['trips'], 'distinct_days': info['n'], 'confidence': confidence(info['n'])}
    consumption = profile['consumption']
    if consumption['mean_l_per_100km'] is not None:
        recent, prior = consumption['recent_l_per_100km'], consumption['prior_l_per_100km']
        delta = round((recent - prior) / prior * 100, 1) if recent is not None and prior else None
        result['consumption'] = {
            'mean_l_per_100km': consumption['mean_l_per_100km'], 'recent_l_per_100km': recent, 'change_percent': delta,
            'direction': None if delta is None else 'in aumento' if delta > 3 else 'in calo' if delta < -3 else 'stabile',
            'model_error_l_per_100km': consumption['model_minus_reference_l_per_100km'],
            'based_on_trips': consumption['n'], 'confidence': consumption['confidence']}
    driving = profile['driving']
    if driving['score_mean'] is not None:
        weakest = min(driving['categories'].items(), key=lambda kv: kv[1], default=(None, None))
        rate = driving['maneuvers_per_100km']
        # the 1.0.0 model scored every real trip 0 (WI-133); a score this low carries no information in any model
        reliable = driving.get('model') not in LEGACY_SCORE_MODELS and driving['score_mean'] >= SCORE_FLOOR
        delta = round(driving['score_recent'] - driving['score_prior'], 1) \
            if driving['score_recent'] is not None and driving['score_prior'] is not None else None
        result['driving_style'] = {
            'score_mean': driving['score_mean'], 'score_change': delta,
            'direction': None if delta is None else 'in miglioramento' if delta > 3 else 'in peggioramento' if delta < -3 else 'stabile',
            'weakest_category': weakest[0], 'user_styles': driving['user_styles'],
            'score_status': 'provvisorio', 'score_reliable': reliable,
            'score_note': None if reliable else 'punteggio del modello 1.0.0 o saturo: non usarlo per giudicare lo stile',
            'maneuvers_per_100km': rate, 'based_on_trips': profile['trips'], 'confidence': profile['confidence']}
    litres = fuel_level.get('litres') if fuel_level else None
    percent = fuel_level.get('percent') if fuel_level else None
    if percent is not None:
        litres = percent / 100 * TANK_L
    rate = consumption['mean_l_per_100km']
    if litres is not None and rate:
        daily_km = profile['total_km'] / profile['active_days'] if profile['active_days'] >= 2 else None
        car_range = (fuel_level or {}).get('range_km')
        car_rate = litres / car_range * 100 if car_range else None
        # With little history the car's own long-term average is the safer rate; the model takes over from "media".
        source = 'auto' if car_rate and consumption['confidence'] in (None, 'bassa') else 'modello'
        used = car_rate if source == 'auto' else rate
        to_reserve = max(0.0, litres - RESERVE_L) / used * 100
        result['fuel'] = {
            'litres': _round(litres), 'percent': _round(percent, 0) if percent is not None else _round(litres / TANK_L * 100, 0),
            'km_to_empty': _round(litres / used * 100, 0), 'km_to_reserve': _round(to_reserve, 0),
            'days_to_reserve': _round(to_reserve / daily_km, 0) if daily_km else None,
            'estimate_source': source, 'l_per_100km_used': _round(used, 2),
            'car_range_km': car_range, 'car_implied_l_per_100km': _round(car_rate, 2), 'model_l_per_100km': _round(rate, 2),
            'assumptions': f'serbatoio {TANK_L:g} L, riserva {RESERVE_L:g} L (assunta)', 'confidence': consumption['confidence']}
    return result


# ---- persistence and live sources ----------------------------------------------------------------------
class HistorySource:
    """Adapter over the existing services: statistics, fuel overview, speed bands and fuel references of a trip."""

    def __init__(self, history, analytics, overviews=None):
        self.history, self.analytics, self.overviews = history, analytics, overviews   # overviews: OverviewStore (WI-175) o None

    def trip(self, device, trip_id):
        with self.history.storage.reader() as c:
            return self.history.snapshots(c, device).get(str(trip_id))

    def statistics(self, device, trip_id):
        return self.history.detail(device, trip_id)['statistics']

    def overview(self, device, trip_id):
        from backend.trips.trip_overview import calculate_cached
        try:
            return calculate_cached(self.history, self.overviews, device, trip_id)
        except Exception:  # noqa: BLE001 - the digest is useful without the fuel model
            log.exception('fuel overview failed for trip %s', trip_id)
            return None

    def speed_seconds(self, device, trip_id):
        bands = {'urban': 0.0, 'extra': 0.0, 'fast': 0.0}
        with self.history.storage.reader() as c:
            trip = self.history.snapshots(c, device).get(str(trip_id))
            if trip is None:
                return bands
            rows = self.history.observation_rows(c, device, trip['segments'])
        rows = sorted(rows, key=lambda r: (str(r['boot_id']), int(r['acquired_us'])))
        for previous, row in zip(rows, rows[1:]):
            dt = (int(row['acquired_us']) - int(previous['acquired_us'])) / 1e6
            if previous['boot_id'] != row['boot_id'] or not 0 < dt <= 2 or previous['speed'] is None:
                continue
            speed = previous['speed']
            bands['urban' if speed <= URBAN_MAX_KMH else 'extra' if speed <= EXTRA_MAX_KMH else 'fast'] += dt
        return bands

    def references(self, device, trip_id):
        return self.analytics.fuel_references(device, trip_id)

    def style(self, device, trip_id):
        with self.history.storage.reader() as c:
            return self.history.style(c, device, trip_id)['style']


class TripDigestService:
    def __init__(self, storage, source, clock=now_ms):
        self.storage, self.source, self._clock = storage, source, clock
        # Un riassunto costa quanto aprire il viaggio (dettaglio + panoramica): uno alla volta, e chi arriva mentre
        # un altro lo sta costruendo usa il suo (fine viaggio, pagina Spese e previsione chiedevano gli stessi insieme).
        self._build_lock = threading.Lock()
        self._ensure_locks = {}
        self._ensure_guard = threading.Lock()
        with storage._lock:
            ready = storage.connection.execute("SELECT 1 FROM sqlite_master WHERE name='trip_digests'").fetchone()
        if not ready:
            with storage._lock, storage.connection:
                storage.connection.executescript(SCHEMA)

    def known_device(self, device):
        with self.storage.reader() as c:
            return c.execute('SELECT 1 FROM devices WHERE device_id=?', (device,)).fetchone() is not None

    def _stored(self, trip_id):
        with self.storage.reader() as c:
            return c.execute('SELECT * FROM trip_digests WHERE trip_id=?', (trip_id,)).fetchone()

    def is_current(self, trip_id, boundary_version):
        """True se il riassunto salvato vale ancora (confini, schema, versioni degli accumulatori): nessun JSON decodificato."""
        stored = self._stored(trip_id)
        return bool(stored and stored['boundary_version'] == boundary_version and stored['schema_version'] == SCHEMA_VERSION
                    and _signals_current(stored))

    def digest(self, device, trip_id):
        """Cached by boundary_version: editing a trip (merge, split) rebuilds it; raw data is never altered."""
        trip = self.source.trip(device, trip_id)
        if trip is None:
            raise ValueError('unknown physical trip')
        cached = self._cached(device, trip_id, trip)
        if cached is not None:
            return cached
        with self._build_lock:
            cached = self._cached(device, trip_id, trip)   # costruito mentre aspettavamo
            return cached if cached is not None else self._build(device, trip_id, trip)

    def _cached(self, device, trip_id, trip):
        stored = self._stored(trip_id)
        if stored and stored['boundary_version'] == trip['boundary_version'] and stored['schema_version'] == SCHEMA_VERSION:
            cached = json.loads(stored['digest'])
            if not _signals_current(stored):
                return None   # an accumulator changed (WI-163): rebuild this digest without a schema bump
            cached['user_style'] = STYLE_LABEL.get(self.source.style(device, trip_id))  # rated after the digest was built
            return cached
        return None

    def _build(self, device, trip_id, trip):
        digest = build_digest(device, trip_id, trip['created_at_ms'], self.source.statistics(device, trip_id),
                              self.source.overview(device, trip_id), self.source.speed_seconds(device, trip_id),
                              self.source.references(device, trip_id), self.source.style(device, trip_id), self._clock())
        with self.storage._lock, self.storage.connection:
            self.storage.connection.execute(
                """INSERT INTO trip_digests(trip_id,device_id,boundary_version,schema_version,built_at_ms,digest) VALUES(?,?,?,?,?,?)
                   ON CONFLICT(trip_id) DO UPDATE SET boundary_version=excluded.boundary_version,
                   schema_version=excluded.schema_version,built_at_ms=excluded.built_at_ms,digest=excluded.digest""",
                (trip_id, device, trip['boundary_version'], SCHEMA_VERSION, digest['built_at_ms'], json.dumps(digest)))
        return digest

    def completed_trip_ids(self, device):
        with self.storage.reader() as c:
            return [r[0] for r in c.execute(
                """SELECT id FROM physical_trips WHERE device_id=? AND state='COMPLETED'
                   AND NOT EXISTS(SELECT 1 FROM physical_trip_merges WHERE source_trip_id=physical_trips.id)
                   AND NOT EXISTS(SELECT 1 FROM physical_trip_management WHERE trip_id=physical_trips.id AND status='removed')
                   ORDER BY created_at_ms,id""", (device,))]

    def ensure(self, device, limit=5):
        """Build at most `limit` missing digests (a first call must not stall the server); returns how many are still missing.

        While another request is building for the same device this one waits for it and builds nothing more: two pages
        opened together would otherwise each add `limit` builds, one after the other."""
        with self._ensure_guard:
            lock = self._ensure_locks.setdefault(device, threading.Lock())
        if not lock.acquire(blocking=False):
            with lock:
                pass
            return self._ensure(device, 0)
        try:
            return self._ensure(device, limit)
        finally:
            lock.release()

    def _ensure(self, device, limit):
        built, missing = 0, 0
        for trip_id in self.completed_trip_ids(device):
            stored = self._stored(trip_id)
            if stored and stored['schema_version'] == SCHEMA_VERSION and _signals_current(stored):
                continue
            if built >= limit:
                missing += 1
                continue
            try:
                self.digest(device, trip_id)
                built += 1
            except Exception:  # noqa: BLE001
                log.exception('digest of trip %s failed', trip_id)
        return missing

    def digests(self, device):
        ids = set(self.completed_trip_ids(device))
        with self.storage.reader() as c:
            rows = c.execute(
                'SELECT trip_id,digest FROM trip_digests WHERE device_id=? ORDER BY trip_id', (device,)).fetchall()
        items = sorted((json.loads(r['digest']) for r in rows if r['trip_id'] in ids), key=lambda d: (d['start_ms'], d['trip_id']))
        try:  # the user's rating can come after the digest was built (site or Telegram buttons): the rating table is the truth
            with self.storage.reader() as c:
                styles = {r[0]: r[1] for r in c.execute(
                    'SELECT trip_id,style FROM trip_driving_style WHERE device_id=?', (device,))}
        except sqlite3.OperationalError:
            styles = None
        if styles is not None:
            for item in items:
                item['user_style'] = STYLE_LABEL.get(styles.get(item['trip_id']))
        return items

    def latest_fuel(self, device, now=None, until_ms=None):
        """Last valid fuel readings of the car (up to `until_ms` if given, e.g. the end of a trip): litres (0x612),
        percent (0x54E, the car's own), range (0x52E)."""
        names = {'litres': (0x612, 'INFO_NIV_CARB', 'L'), 'percent': (0x54E, 'FILTERED_FUEL_LEVEL', '%'),
                 'range_km': (0x52E, 'AUTONOMY_KM', 'km')}
        result = {}
        with self.storage.reader() as c:
            if until_ms is None:
                top = c.execute('SELECT MAX(id) FROM messages WHERE device_id=?', (device,)).fetchone()[0]
            else:
                top = c.execute('SELECT MAX(id) FROM messages WHERE device_id=? AND received_at_ms<=?',
                                (device, until_ms)).fetchone()[0]
            if top is None:
                return None
            for key, (can_id, name, unit) in names.items():
                definition = c.execute('SELECT id FROM dbc_signal_definitions WHERE can_id=? AND signal_name=? AND unit=?',
                                       (can_id, name, unit)).fetchone()
                if not definition:
                    continue
                row = c.execute(
                    """SELECT s.value, m.received_at_ms FROM messages m JOIN dbc_samples s ON s.message_id=m.id AND s.definition_id=?
                       WHERE m.device_id=? AND m.id>? AND s.quality=1 ORDER BY m.id DESC LIMIT 1""",
                    (definition[0], device, top - 20_000)).fetchone() if until_ms is None else c.execute(
                    """SELECT s.value, m.received_at_ms FROM messages m JOIN dbc_samples s ON s.message_id=m.id AND s.definition_id=?
                       WHERE m.device_id=? AND m.id>? AND m.id<=? AND s.quality=1 ORDER BY m.id DESC LIMIT 1""",
                    (definition[0], device, top - 20_000, top)).fetchone()
                if row:
                    result[key] = row['value']
                    result['as_of_ms'] = max(result.get('as_of_ms', 0), row['received_at_ms'])
        return result or None

    def insight(self, device, now=None, backfill=5, fuel_until_ms=None):
        now = now or self._clock()
        missing = self.ensure(device, backfill)
        profile = build_profile(self.digests(device), now)
        fuel = self.latest_fuel(device, now, fuel_until_ms)
        return {'profile': profile, 'forecasts': build_forecasts(profile, fuel, now), 'fuel_level': fuel,
                'digests_missing': missing}
