"""Previsione di spesa e consumo del mese in corso (WI-144, ADR-0129).

Funzione pura: riceve i viaggi già prezzati (FIFO della pagina Costi) e i rifornimenti, restituisce quanto si è fatto finora nel
mese e quanto si farà fino alla fine se si continua a guidare come al solito. «Come al solito» = chilometri medi per giorno della
settimana nelle ultime 8 settimane (i lunedì contano come i lunedì, non come una media piatta), consumo medio degli stessi viaggi,
prezzo dell'ultimo rifornimento. È una stima: la fascia bassa/alta viene dalla variabilità delle settimane osservate.
"""
from datetime import timedelta

from backend.trips.trip_digest import local_time
from backend.assistant.weekly_summary import MONTHS, local_to_utc_ms

DAY_MS = 86_400_000
HISTORY_DAYS = 56           # 8 weeks: every weekday counted eight times
MIN_HISTORY_DAYS = 14
MIN_HISTORY_TRIPS = 5
MIN_HISTORY_KM = 20.0       # below this the consumption is noise
PRICE_FALLBACK_DAYS = 60    # without a priced refuel, the price paid by the trips of the last two months


def _midnight(local):
    return local.replace(hour=0, minute=0, second=0, microsecond=0)


def _next_month(local):
    return (local.replace(day=28) + timedelta(days=4)).replace(day=1)


def _quantile(values, q):
    ordered = sorted(values)
    if not ordered:
        return None
    position = (len(ordered) - 1) * q
    low = int(position)
    high = min(low + 1, len(ordered) - 1)
    return ordered[low] + (ordered[high] - ordered[low]) * (position - low)


def _r(value, digits):
    return None if value is None else round(value, digits)


def _price(trips, refuels, now_ms):
    """(€/L, source, at_ms): the last refuel with a price, otherwise what the recent trips cost per litre, otherwise unknown."""
    priced = [r for r in refuels if r.get('price_eur_l') and r.get('status') != 'dismissed' and r['occurred_ms'] <= now_ms]
    if priced:
        last = max(priced, key=lambda r: r['occurred_ms'])
        return last['price_eur_l'], 'last_refuel', last['occurred_ms']
    recent = [t for t in trips if t.get('cost') is not None and t.get('litres') and now_ms - PRICE_FALLBACK_DAYS * DAY_MS <= t['start_ms'] <= now_ms]
    litres = sum(t['litres'] for t in recent)
    if litres > 0:
        return sum(t['cost'] for t in recent) / litres, 'recent_trips', None
    return None, None, None


def _totals(trips, refuels, start_ms, end_ms, price):
    """Km, litres and fuel cost of the trips in [start, end); a trip without a FIFO cost is priced at `price` (estimated)."""
    inside = [t for t in trips if start_ms <= t['start_ms'] < end_ms]
    km = sum(t.get('distance_km') or 0 for t in inside)
    litres = sum(t['litres'] for t in inside if t.get('litres') is not None)
    cost, estimated, unpriced = 0.0, 0, 0
    for t in inside:
        if t.get('cost') is not None:
            cost += t['cost']
        elif t.get('litres') is not None and price is not None:
            cost += t['litres'] * price
            estimated += 1
        elif t.get('litres') is not None:
            unpriced += 1
    spent = [r for r in refuels if start_ms <= r['occurred_ms'] < end_ms and r.get('status') != 'dismissed']
    # No trip at all costs 0; trips that burned fuel but none could be priced: the cost is unknown, not 0.
    known = not inside or unpriced < sum(1 for t in inside if t.get('litres') is not None) or not unpriced
    return {'trips': len(inside), 'km': km, 'litres': litres, 'cost': cost if known else None,
            'cost_estimated_trips': estimated, 'refuels': len(spent), 'refuel_litres': sum(r.get('litres') or 0 for r in spent),
            'refuel_spend': sum(r['cost'] for r in spent if r.get('cost') is not None)}


def _public(t):
    return {'trips': t['trips'], 'km': _r(t['km'], 1), 'litres': _r(t['litres'], 1), 'cost': _r(t['cost'], 2),
            'cost_estimated_trips': t['cost_estimated_trips'], 'refuels': t['refuels'], 'refuel_litres': _r(t['refuel_litres'], 1),
            'refuel_spend': _r(t['refuel_spend'], 2)}


def forecast(trips, refuels, now_ms):
    """trips: [{start_ms, distance_km, litres, cost}] (cost = FIFO cost or None); refuels: [{occurred_ms, litres, price_eur_l, cost, status}]."""
    now = local_time(now_ms)
    today = _midnight(now)
    month_start, month_end = today.replace(day=1), _next_month(today)
    start_ms, end_ms, today_ms = local_to_utc_ms(month_start), local_to_utc_ms(month_end), local_to_utc_ms(today)
    days_in_month, day = (month_end - month_start).days, today.day
    price, price_source, price_at = _price(trips, refuels, now_ms)
    actual = _totals(trips, refuels, start_ms, now_ms + 1, price)
    previous_start = local_to_utc_ms((month_start - timedelta(days=1)).replace(day=1))
    previous = _totals(trips, refuels, previous_start, start_ms, price)
    result = {'status': 'insufficient',
              'month': {'label': f'{MONTHS[month_start.month - 1]} {month_start.year}', 'from_ms': start_ms, 'to_ms': end_ms,
                        'days': days_in_month, 'day': day, 'days_left': days_in_month - day},
              'actual': _public(actual), 'forecast': None,
              'previous': {'label': f'{MONTHS[(month_start - timedelta(days=1)).month - 1]}', **_public(previous)} if previous['trips'] else None,
              'basis': {'price_eur_l': _r(price, 3), 'price_source': price_source, 'price_at_ms': price_at}, 'days': []}
    if not trips:
        result['status'] = 'no_data'
        return result

    # The habit: km per weekday over the last 8 weeks (or since the first trip, if more recent), today excluded.
    first_day = _midnight(local_time(min(t['start_ms'] for t in trips)))
    history_start = max(today - timedelta(days=HISTORY_DAYS), first_day)
    history_days = (today - history_start).days
    history = [t for t in trips if local_to_utc_ms(history_start) <= t['start_ms'] < today_ms]
    history_km = sum(t.get('distance_km') or 0 for t in history)
    result['basis'].update({'history_days': history_days, 'history_trips': len(history), 'history_km': _r(history_km, 1)})
    if history_days < MIN_HISTORY_DAYS or len(history) < MIN_HISTORY_TRIPS:
        return result
    weekday_days, weekday_km = [0] * 7, [0.0] * 7
    for i in range(history_days):
        weekday_days[(history_start + timedelta(days=i)).weekday()] += 1
    for t in history:
        weekday_km[local_time(t['start_ms']).weekday()] += t.get('distance_km') or 0
    per_day = history_km / history_days
    by_weekday = [weekday_km[w] / weekday_days[w] if weekday_days[w] else per_day for w in range(7)]
    burned = [t for t in history if t.get('litres') is not None and (t.get('distance_km') or 0) > 0]
    burned_km = sum(t['distance_km'] for t in burned)
    l100 = sum(t['litres'] for t in burned) / burned_km * 100 if burned_km >= MIN_HISTORY_KM else None

    # Weekly variability -> the low/high band (needs at least three full weeks).
    weeks = [sum(t.get('distance_km') or 0 for t in history
                 if local_to_utc_ms(today - timedelta(days=7 * (k + 1))) <= t['start_ms'] < local_to_utc_ms(today - timedelta(days=7 * k)))
             for k in range(history_days // 7)]
    mean_week = sum(weeks) / len(weeks) if weeks else 0
    low_ratio = _quantile(weeks, .25) / mean_week if len(weeks) >= 3 and mean_week > 0 else None
    high_ratio = _quantile(weeks, .75) / mean_week if len(weeks) >= 3 and mean_week > 0 else None

    # The rest of the month: what is usually still to come today, then every remaining day by its weekday.
    km_today = sum(t.get('distance_km') or 0 for t in trips if today_ms <= t['start_ms'] <= now_ms)
    remaining_by_day = [max(0.0, by_weekday[today.weekday()] - km_today)]
    remaining_by_day += [by_weekday[(today + timedelta(days=i)).weekday()] for i in range(1, days_in_month - day + 1)]
    remaining_km = sum(remaining_by_day)
    to_litres = (lambda km: km * l100 / 100) if l100 is not None else (lambda km: None)
    to_cost = (lambda km: to_litres(km) * price) if l100 is not None and price is not None else (lambda km: None)
    remaining_litres, remaining_cost = to_litres(remaining_km), to_cost(remaining_km)
    plus = lambda a, b: None if a is None or b is None else a + b  # noqa: E731

    projected_cost = plus(actual['cost'], remaining_cost)
    result['status'] = 'ok'
    result['forecast'] = {
        'km': _r(actual['km'] + remaining_km, 0), 'litres': _r(plus(actual['litres'], remaining_litres), 1), 'cost': _r(projected_cost, 2),
        'remaining_km': _r(remaining_km, 1), 'remaining_litres': _r(remaining_litres, 1), 'remaining_cost': _r(remaining_cost, 2),
        'km_low': _r(actual['km'] + remaining_km * low_ratio, 0) if low_ratio is not None else None,
        'km_high': _r(actual['km'] + remaining_km * high_ratio, 0) if high_ratio is not None else None,
        'cost_low': _r(plus(actual['cost'], to_cost(remaining_km * low_ratio)), 2) if low_ratio is not None else None,
        'cost_high': _r(plus(actual['cost'], to_cost(remaining_km * high_ratio)), 2) if high_ratio is not None else None,
        'vs_previous_percent': round((projected_cost - previous['cost']) / previous['cost'] * 100)
        if projected_cost is not None and previous['trips'] and previous['cost'] else None}
    result['basis'].update({'km_per_day': _r(per_day, 1), 'km_by_weekday': [_r(v, 1) for v in by_weekday], 'l_per_100km': _r(l100, 2),
                            'weeks': len(weeks)})

    # Cumulative day by day: observed up to today, then the projection from today's observed total.
    days, cum_km, cum_cost = [], 0.0, 0.0
    for d in range(1, days_in_month + 1):
        lo = local_to_utc_ms(month_start + timedelta(days=d - 1))
        hi = local_to_utc_ms(month_start + timedelta(days=d))
        if d <= day:
            part = _totals(trips, [], lo, min(hi, now_ms + 1), price)
            cum_km += part['km']
            cum_cost += part['cost'] or 0
            days.append({'day': d, 'km': _r(cum_km, 1), 'cost': _r(cum_cost, 2), 'projected_km': None, 'projected_cost': None})
        else:
            days.append({'day': d, 'km': None, 'cost': None, 'projected_km': None, 'projected_cost': None})
    # Today is the bridge between the two lines; what is still to come today lands on tomorrow (or on today if it is the last day).
    steps = [0.0] * len(remaining_by_day)
    if len(steps) > 1:
        steps[1] = remaining_by_day[0]
    else:
        steps[0] = remaining_by_day[0]
    run_km, run_cost = cum_km, cum_cost
    for i, extra in enumerate(remaining_by_day):
        add = steps[i] + (extra if i else 0.0)
        run_km += add
        run_cost = None if run_cost is None or to_cost(add) is None else run_cost + to_cost(add)
        entry = days[day - 1 + i]
        entry['projected_km'], entry['projected_cost'] = _r(run_km, 1), _r(run_cost, 2)
    result['days'] = days
    return result
