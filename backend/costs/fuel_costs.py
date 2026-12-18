"""Cost of the fuel: FIFO over the tank lots, and the sums for the cost dashboard (WI-135, ADR-0113).

Pure functions: no database, no clock. The litres of a trip are the estimate of the user's fuel model, so every cost derived from them is an
estimate too; the price of a lot is the one paid at the station when the refuel was detected."""
from datetime import timedelta

TOLERANCE_L = 1.0   # difference between the lots left in the model and the level measured at the next refuel that is just rounding
EPS = 1e-9


def fifo(refuels, trips):
    """Price every trip with the oldest fuel in the tank first.

    refuels: [{id, at_ms, litres, price (EUR/L or None), before_l (level measured before the refuel, or None)}]
    trips:   [{id, at_ms, litres}] (litres = estimated consumption)
    -> {trip id: {'litres', 'cost', 'priced_litres', 'complete', 'avg_price', 'lots': [{refuel_id, litres, price}], 'reason'}}

    At every refuel the lots still in the model are reconciled with the measured level: lots consumed by trips the model did not see
    are dropped from the front, a missing quantity becomes an opening lot (priced like the lot after it, flagged `estimated`).
    Trips before the first refuel have no price (`reason: no_refuel`)."""
    events = sorted([(r['at_ms'], 0, r) for r in refuels] + [(t['at_ms'], 1, t) for t in trips], key=lambda e: (e[0], e[1]))
    lots, result, seen_refuel = [], {}, False  # lot = [litres, price, refuel_id, estimated]
    for _, kind, item in events:
        if kind == 0:
            seen_refuel = True
            before = item.get('before_l')
            if before is not None:
                total = sum(lot[0] for lot in lots)
                if total > before + TOLERANCE_L:
                    _take(lots, total - before)
                elif total < before - TOLERANCE_L:
                    lots.insert(0, [before - total, item['price'] if not lots else lots[0][1], None, True])
            if item['litres'] > EPS:
                lots.append([item['litres'], item['price'], item['id'], False])
            continue
        litres = max(0.0, item['litres'] or 0.0)
        if not seen_refuel:
            result[item['id']] = _cost(litres, [], 'no_refuel')
            continue
        taken = _take(lots, litres)
        result[item['id']] = _cost(litres, taken, 'tank_model_empty' if litres - sum(part[0] for part in taken) > EPS else None)
    return result


def _take(lots, litres):
    taken = []
    while litres > EPS and lots:
        lot = lots[0]
        part = min(lot[0], litres)
        taken.append((part, lot[1], lot[2], lot[3]))
        lot[0] -= part
        litres -= part
        if lot[0] <= EPS:
            lots.pop(0)
    return taken


def _cost(litres, taken, reason):
    priced = [p for p in taken if p[1] is not None]
    priced_l = sum(p[0] for p in priced)
    unpriced = litres - priced_l
    complete = litres > EPS and unpriced <= EPS
    if litres > EPS and not priced:
        reason = reason or 'price_missing'
    elif unpriced > EPS:
        reason = reason or 'price_missing'
    cost = sum(p[0] * p[1] for p in priced) if priced else None
    lots = {}
    for part, price, refuel_id, estimated in taken:
        key = (refuel_id, price)
        entry = lots.setdefault(key, {'refuel_id': refuel_id, 'price': price, 'litres': 0.0, 'estimated': estimated})
        entry['litres'] += part
    return {'litres': litres, 'cost': cost, 'priced_litres': priced_l, 'complete': complete, 'reason': reason,
            'avg_price': (cost / priced_l) if priced_l > EPS and cost is not None else None,
            'lots': [{**lot, 'litres': round(lot['litres'], 3)} for lot in lots.values()]}


# ---- buckets for the dashboard ---------------------------------------------------------------------
GROUPS = ('day', 'week', 'month')


def bucket(local, group):
    """Label of the period a local date-time falls in: `2026-11-12`, week = its Monday, `2026-11`."""
    if group == 'month':
        return local.strftime('%Y-%m')
    day = local.date() if group == 'day' else (local - timedelta(days=local.weekday())).date()
    return day.isoformat()


def summarize(refuels, trips, group, local_time):
    """Totals and the series of the buckets.

    refuels: [{at_ms, litres, price, cost}]  trips: [{at_ms, distance_km, litres, cost, complete}]; local_time: ms -> naive local datetime."""
    if group not in GROUPS:
        raise ValueError(f'group must be one of {", ".join(GROUPS)}')
    series = {}

    def row(ms):
        return series.setdefault(bucket(local_time(ms), group), {
            'refuel_cost': 0.0, 'refuel_litres': 0.0, 'refuel_count': 0, 'trip_cost': 0.0, 'trip_litres': 0.0, 'trip_km': 0.0,
            'trip_count': 0, 'priced_litres': 0.0, 'price_sum': 0.0})

    for r in refuels:
        b = row(r['at_ms'])
        b['refuel_count'] += 1
        b['refuel_litres'] += r['litres']
        if r.get('cost') is not None:
            b['refuel_cost'] += r['cost']
            b['priced_litres'] += r['litres']
            b['price_sum'] += r['cost']
    for t in trips:
        b = row(t['at_ms'])
        b['trip_count'] += 1
        b['trip_litres'] += t['litres'] or 0
        b['trip_km'] += t['distance_km'] or 0
        if t.get('cost') is not None:
            b['trip_cost'] += t['cost']
    points = []
    for label in sorted(series):
        b = series[label]
        points.append({'period': label, 'refuel_cost': round(b['refuel_cost'], 2), 'refuel_litres': round(b['refuel_litres'], 2),
                       'refuel_count': b['refuel_count'], 'trip_cost': round(b['trip_cost'], 2), 'trip_litres': round(b['trip_litres'], 2),
                       'trip_km': round(b['trip_km'], 1), 'trip_count': b['trip_count'],
                       'avg_price': round(b['price_sum'] / b['priced_litres'], 3) if b['priced_litres'] > EPS else None})
    priced_refuels = [r for r in refuels if r.get('cost') is not None]
    refuel_litres = sum(r['litres'] for r in refuels)
    priced_litres = sum(r['litres'] for r in priced_refuels)
    spent = sum(r['cost'] for r in priced_refuels)
    km = sum(t['distance_km'] or 0 for t in trips)
    priced_trips = [t for t in trips if t.get('cost') is not None]
    trip_cost = sum(t['cost'] for t in priced_trips)
    trip_km_priced = sum(t['distance_km'] or 0 for t in priced_trips)
    totals = {'refuel_count': len(refuels), 'refuel_litres': round(refuel_litres, 2), 'refuel_cost': round(spent, 2),
              'avg_price': round(spent / priced_litres, 3) if priced_litres > EPS else None,
              'trip_count': len(trips), 'trip_km': round(km, 1), 'trip_litres': round(sum(t['litres'] or 0 for t in trips), 2),
              'trip_cost': round(trip_cost, 2), 'trips_priced': len(priced_trips),
              'trips_incomplete': sum(1 for t in priced_trips if not t.get('complete')),
              'cost_per_100km': round(trip_cost / trip_km_priced * 100, 2) if trip_km_priced > 0 else None,
              'cost_per_km': round(trip_cost / trip_km_priced, 3) if trip_km_priced > 0 else None}
    return {'totals': totals, 'series': points}
