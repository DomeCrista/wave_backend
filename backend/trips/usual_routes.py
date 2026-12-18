"""Usual routes (WI-152, ADR-0142): trips grouped by where they start and end, compared on duration, consumption and departure time.

Pure function of the trip digests (route ends already rounded to ~1 km, ADR-0110) and of the user's zones (names only).
Grouping is deterministic: oldest trip first, a trip joins the first route whose seed has both ends within one cell (0.01°) of its own,
otherwise it seeds a new route. Direction counts: home → work and work → home are two routes. The route id is a hash of the seed's
ends, stable while that trip exists. Nothing here leaves the backend: the assistant and the shared links never see it.
"""
import hashlib
import math
import statistics
from collections import defaultdict

from backend.trips.trip_digest import confidence, local_time

CELL_DEG = 0.01            # digest coordinates have 2 decimals: one cell
JOIN_DEG = 0.0101          # same or adjacent cell (floating point slack)
MIN_TRIPS = 2              # a route seen once is not a habit
MIN_KM = 1.0
MIN_COVERAGE = 50          # trips with less CAN coverage are listed but do not feed the medians
MIN_SLOT_DAYS = 2          # an hour of departure is compared only when seen on two different days
ZONE_SLACK_M = 700         # ends are rounded to ~1 km: a zone names an end within its radius plus this
TRIP_LIMIT = 60            # trips listed in a route detail (latest first)
EARTH_M = 6_371_000


def _meters(a, b):
    lat = math.radians((a[0] + b[0]) / 2)
    return math.hypot(math.radians(b[0] - a[0]), math.radians(b[1] - a[1]) * math.cos(lat)) * EARTH_M


def _median(values):
    values = [v for v in values if v is not None]
    return statistics.median(values) if values else None


def _round(value, digits=1):
    return None if value is None else round(value, digits)


def route_id(start, end):
    return hashlib.sha1(f'{start[0]:.2f},{start[1]:.2f}>{end[0]:.2f},{end[1]:.2f}'.encode()).hexdigest()[:12]


def _near(a, b):
    return abs(a[0] - b[0]) <= JOIN_DEG and abs(a[1] - b[1]) <= JOIN_DEG


def group(digests):
    """[(seed_start, seed_end, [digest, ...])] in order of first appearance."""
    routes = []
    for d in sorted(digests, key=lambda x: (x.get('start_ms') or 0, x.get('trip_id') or 0)):
        ends = d.get('route') or {}
        if not ends.get('start') or not ends.get('end') or (d.get('distance_km') or 0) < MIN_KM:
            continue
        for start, end, items in routes:
            if _near(start, ends['start']) and _near(end, ends['end']):
                items.append(d)
                break
        else:
            routes.append((tuple(ends['start']), tuple(ends['end']), [d]))
    return routes


class _Places:
    """Names of the route ends: the nearest zone that covers the end, otherwise «Luogo A», «Luogo B»… by how often the place appears."""

    def __init__(self, routes, zones):
        self.zones = [z for z in zones or [] if z.get('latitude') is not None]
        counts = defaultdict(int)
        for start, end, items in routes:
            for p in (start, end):
                if not self._zone(p):
                    counts[tuple(p)] += len(items)
        # the busiest end seeds a place; ends in the same or an adjacent cell are the same place
        self.places = []
        for p in sorted(counts, key=lambda q: (-counts[q], q)):
            if not any(_near(seed, p) for seed in self.places):
                self.places.append(p)

    @staticmethod
    def _letter(n):
        s = ''
        n += 1
        while n:
            n, r = divmod(n - 1, 26)
            s = chr(65 + r) + s
        return s

    def _zone(self, p):
        best = None
        for z in self.zones:
            d = _meters(p, (z['latitude'], z['longitude']))
            if d <= z['radius_m'] + ZONE_SLACK_M and (best is None or d < best[0]):
                best = (d, z)
        return best[1] if best else None

    def name(self, p):
        zone = self._zone(p)
        if zone:
            return {'name': zone['name'], 'zone_id': zone['id']}
        n = next((i for i, seed in enumerate(self.places) if _near(seed, p)), None)
        return {'name': f'Luogo {self._letter(n)}' if n is not None else 'Luogo', 'zone_id': None}


def _usable(d):
    data = d.get('data') or {}
    return data.get('coverage_percent') is None or data['coverage_percent'] >= MIN_COVERAGE


def _fuel(d):
    return (d.get('fuel') or {}).get('l_per_100km')


def _brake(d, key):
    return (d.get('brake') or {}).get(key) if isinstance(d.get('brake'), dict) else None


def _slots(items):
    by_hour = defaultdict(list)
    for d in items:
        by_hour[local_time(d['start_ms']).hour].append(d)
    slots = []
    for hour in sorted(by_hour):
        trips = by_hour[hour]
        days = {local_time(d['start_ms']).date() for d in trips}
        slots.append({'hour': hour, 'trips': len(trips), 'days': len(days),
                      'duration_min': _round(_median([d.get('duration_min') for d in trips])),
                      'l_per_100km': _round(_median([_fuel(d) for d in trips]), 2),
                      'comparable': len(days) >= MIN_SLOT_DAYS})
    return slots


def _best(slots, key):
    """The comparable hour with the lowest value, when at least two comparable hours exist (otherwise there is nothing to choose)."""
    ok = [s for s in slots if s['comparable'] and s[key] is not None]
    if len(ok) < 2:
        return None
    best, worst = min(ok, key=lambda s: (s[key], s['hour'])), max(ok, key=lambda s: (s[key], -s['hour']))
    return {'hour': best['hour'], 'value': best[key], 'worst_hour': worst['hour'], 'worst_value': worst[key],
            'gain': _round(worst[key] - best[key], 2 if key == 'l_per_100km' else 1), 'days': best['days']}


def _summary(start, end, items, places):
    usable = [d for d in items if _usable(d)] or items
    days = {local_time(d['start_ms']).date() for d in items}
    slots = _slots(usable)
    durations = [d.get('duration_min') for d in usable if d.get('duration_min')]
    return {
        'id': route_id(start, end), 'from': places.name(start), 'to': places.name(end),
        'start': list(start), 'end': list(end), 'loop': _near(start, end),
        'trips': len(items), 'days': len(days), 'confidence': confidence(len(days)),
        'first_ms': items[0]['start_ms'], 'last_ms': items[-1]['start_ms'], 'last_trip_id': items[-1]['trip_id'],
        'distance_km': _round(_median([d.get('distance_km') for d in usable])),
        'duration_min': _round(_median(durations)), 'duration_best_min': _round(min(durations)) if durations else None,
        'duration_worst_min': _round(max(durations)) if durations else None,
        'l_per_100km': _round(_median([_fuel(d) for d in usable]), 2),
        'speed_mean_kmh': _round(_median([d.get('speed_mean_kmh') for d in usable])),
        'maneuvers_per_100km': _round(_median([(d.get('maneuvers') or {}).get('per_100km') for d in usable])),
        'brake_wear_index': _round(_median([_brake(d, 'wear_index') for d in usable])),
        'brake_hard_per_100km': _round(_median([_brake(d, 'hard') / _brake(d, 'observed_km') * 100 for d in usable
                                                if _brake(d, 'hard') is not None and (_brake(d, 'observed_km') or 0) >= 0.5]), 2),
        'best_time': _best(slots, 'duration_min'), 'cheapest_time': _best(slots, 'l_per_100km'),
        'slots': slots,
    }


def _return_id(start, end, usual):
    """The usual route that goes the other way (its start near this end and its end near this start); None for loops or when absent."""
    if _near(start, end):
        return None
    back = next(((s, e) for s, e, _ in usual if _near(s, end) and _near(e, start)), None)
    return route_id(*back) if back else None


def build_routes(digests, zones=None):
    """All usual routes, the most travelled first, and how many trips are not on a usual route."""
    groups = group(digests)
    places = _Places(groups, zones)
    usual = [g for g in groups if len(g[2]) >= MIN_TRIPS]
    routes = sorted((_summary(*g, places) for g in usual), key=lambda r: (-r['trips'], -r['last_ms']))
    for r in routes:
        r['return_id'] = _return_id(r['start'], r['end'], usual)
    on_route = sum(len(g[2]) for g in usual)
    return {'routes': routes, 'trips_on_routes': on_route, 'other_trips': sum(len(g[2]) for g in groups) - on_route,
            'without_route': sum(1 for d in digests if not (d.get('route') or {}).get('start')),
            'limits': {'min_trips': MIN_TRIPS, 'min_km': MIN_KM, 'min_slot_days': MIN_SLOT_DAYS, 'cell_deg': CELL_DEG}}


def route_detail(digests, rid, zones=None):
    """One route with its trips (latest first), each compared with the route's median. None when the id is unknown."""
    groups = group(digests)
    places = _Places(groups, zones)
    for start, end, items in groups:
        if route_id(start, end) != rid or len(items) < MIN_TRIPS:
            continue
        summary = _summary(start, end, items, places)
        med_d, med_f = summary['duration_min'], summary['l_per_100km']
        trips = []
        for d in reversed(items[-TRIP_LIMIT:]):
            local = local_time(d['start_ms'])
            dur, fuel = d.get('duration_min'), _fuel(d)
            trips.append({'trip_id': d['trip_id'], 'start_ms': d['start_ms'], 'weekday': local.weekday(), 'hour': local.hour,
                          'minute': local.minute, 'distance_km': d.get('distance_km'), 'duration_min': dur, 'l_per_100km': fuel,
                          'speed_mean_kmh': d.get('speed_mean_kmh'), 'maneuvers_per_100km': (d.get('maneuvers') or {}).get('per_100km'),
                          'brake_hard': _brake(d, 'hard'), 'brake_gentle_percent': _brake(d, 'gentle_percent'),
                          'usable': _usable(d),
                          'duration_delta_min': _round(dur - med_d) if dur is not None and med_d is not None else None,
                          'fuel_delta_percent': round((fuel - med_f) / med_f * 100) if fuel and med_f else None})
        summary['return_id'] = _return_id(start, end, [g for g in groups if len(g[2]) >= MIN_TRIPS])
        return {**summary, 'trip_list': trips, 'trips_listed': len(trips)}
    return None
