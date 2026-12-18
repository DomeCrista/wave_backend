"""Weekly summary of the driving (WI-132 D4, ADR-0124): trips, km, consumption, spending and style of one local week.

Pure numbers from the trip digests and the cost service; the assistant, when it is on, only words them. The week is the
local one (Monday 00:00 to the next Monday 00:00, Europe/Rome without tzdata, like the rest of the digests).
"""
import statistics
from datetime import timedelta, timezone

from backend.trips.trip_digest import WEEKDAYS, local_time

MONTHS = ('gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre')
STYLES = ('calmo', 'normale', 'sportivo')
MIN_KM = 0.3


def local_to_utc_ms(local):
    """UTC milliseconds of a local (Europe/Rome) wall-clock time; None cannot happen: one of the two offsets always fits."""
    for hours in (2, 1):
        utc = local - timedelta(hours=hours)
        if local_time(int(utc.replace(tzinfo=timezone.utc).timestamp() * 1000)) == local:
            return int(utc.replace(tzinfo=timezone.utc).timestamp() * 1000)
    return int((local - timedelta(hours=1)).replace(tzinfo=timezone.utc).timestamp() * 1000)


def monday_of(ms):
    local = local_time(ms)
    return (local - timedelta(days=local.weekday())).replace(hour=0, minute=0, second=0, microsecond=0)


def week_bounds(now_ms, completed=True):
    """(start_ms, end_ms, monday as a local datetime) of the last complete week, or of the one in progress."""
    monday = monday_of(now_ms)
    if completed:
        monday -= timedelta(days=7)
    return local_to_utc_ms(monday), local_to_utc_ms(monday + timedelta(days=7)), monday


def week_label(monday):
    sunday = monday + timedelta(days=6)
    if monday.month == sunday.month:
        return f'{monday.day}–{sunday.day} {MONTHS[monday.month - 1]}'
    return f'{monday.day} {MONTHS[monday.month - 1][:3]} – {sunday.day} {MONTHS[sunday.month - 1][:3]}'


def _r(value, digits=1):
    return None if value is None else round(value, digits)


def week_stats(items):
    """Numbers of one week from its trip digests (those long enough to count as a trip)."""
    trips = [d for d in items if (d.get('distance_km') or 0) >= MIN_KM]
    km = sum(d['distance_km'] for d in trips)
    litres = sum(d['fuel']['liters'] for d in trips if (d.get('fuel') or {}).get('liters'))
    fuel_km = sum(d['distance_km'] for d in trips if (d.get('fuel') or {}).get('liters'))
    scores = [d['score']['value'] for d in trips if isinstance((d.get('score') or {}).get('value'), (int, float))]
    styles = {name: sum(1 for d in trips if d.get('user_style') == name) for name in STYLES}
    longest = max(trips, key=lambda d: d['distance_km'], default=None)
    maneuvers = [d['maneuvers']['per_100km'] for d in trips if (d.get('maneuvers') or {}).get('per_100km') is not None]
    return {'trips': len(trips), 'km': _r(km), 'hours': _r(sum(d.get('duration_min') or 0 for d in trips) / 60),
            'days': len({local_time(d['start_ms']).date() for d in trips if d.get('start_ms')}),
            'litres': _r(litres), 'l_per_100km': _r(litres / fuel_km * 100) if fuel_km else None,
            'longest_km': _r(longest['distance_km']) if longest else None,
            'longest_day': WEEKDAYS[local_time(longest['start_ms']).weekday()] if longest and longest.get('start_ms') else None,
            'styles': styles, 'rated': sum(styles.values()),
            'score_mean': _r(statistics.fmean(scores), 0) if scores else None,
            'maneuvers_per_100km': _r(statistics.fmean(maneuvers)) if maneuvers else None}


def _delta(now, before, digits=1):
    return None if now is None or before is None else _r(now - before, digits)


class WeeklySummary:
    def __init__(self, digests, costs=None):
        self.digests, self.costs = digests, costs

    def build(self, device, start_ms, end_ms):
        """The week [start_ms, end_ms) of a device, with its comparison to the week before and the spending of the period."""
        items = self.digests.digests(device)
        inside = lambda a, b: [d for d in items if a <= d.get('start_ms', -1) < b]  # noqa: E731
        week = week_stats(inside(start_ms, end_ms))
        before = week_stats(inside(start_ms - (end_ms - start_ms), start_ms))
        spending = None
        if self.costs is not None and week['trips']:
            try:
                totals = self.costs.summary(device, start_ms, end_ms - 1, 'day')
            except (ValueError, KeyError):
                totals = None
            if totals:
                refuel, burned = totals.get('refuel_cost'), totals.get('trip_cost')
                spending = {'refuel_eur': _r(refuel, 2), 'refuel_count': totals.get('refuel_count'), 'trip_cost_eur': _r(burned, 2),
                            'trip_litres': _r(totals.get('trip_litres'))} if (refuel or burned) else None
        return {'device_id': device, 'start_ms': start_ms, 'end_ms': end_ms, 'week': week, 'before': before if before['trips'] else None,
                'changes': {'km': _delta(week['km'], before['km']), 'trips': week['trips'] - before['trips'],
                            'l_per_100km': _delta(week['l_per_100km'], before['l_per_100km'], 2)} if before['trips'] else None,
                'spending': spending}


def public_week(week):
    """What may leave the backend for the assistant: aggregates only, no ids, no timestamps, no places."""
    w, c, s = week['week'], week['changes'], week['spending']
    return {k: v for k, v in {
        'settimana': {'viaggi': w['trips'], 'km': w['km'], 'ore_in_viaggio': w['hours'], 'giorni_di_guida': w['days'],
                      'consumo_l_100km': w['l_per_100km'], 'viaggio_piu_lungo_km': w['longest_km'], 'giorno_del_viaggio_piu_lungo': w['longest_day'],
                      'stile_giudicato_dall_utente': w['styles'] if w['rated'] else None, 'manovre_per_100km': w['maneuvers_per_100km']},
        'rispetto_alla_settimana_prima': {'km': c['km'], 'viaggi': c['trips'], 'consumo_l_100km': c['l_per_100km']} if c else None,
        'spesa': {'rifornimenti_eur': s['refuel_eur'], 'rifornimenti': s['refuel_count'], 'carburante_consumato_eur_stima': s['trip_cost_eur']} if s else None,
    }.items() if v}


def _signed(value, unit, digits=0):
    if value is None or value == 0:
        return None
    text = f'{abs(value):.{digits}f}'.replace('.', ',')
    return f'{"+" if value > 0 else "−"}{text} {unit}'


def hours_text(hours):
    minutes = round((hours or 0) * 60)
    return f'{minutes // 60} h {minutes % 60:02d} min' if minutes >= 60 else f'{minutes} min'


def telegram_text(week, label, links=()):
    """The message of the week: the numbers first; the assistant's words are added to it later, when they are ready."""
    w, c, s = week['week'], week['changes'], week['spending']
    km = f'{w["km"]:.0f}' if w['km'] and w['km'] >= 10 else f'{w["km"]:.1f}'.replace('.', ',')
    lines = [f'🚗 {w["trips"]} {"viaggio" if w["trips"] == 1 else "viaggi"} · {km} km · {hours_text(w["hours"])} in {w["days"]} {"giorno" if w["days"] == 1 else "giorni"}']
    if c:
        parts = [p for p in (_signed(c['km'], 'km'), _signed(c['trips'], 'viaggi' if abs(c['trips']) != 1 else 'viaggio')) if p]
        if parts:
            lines[0] += f'\n   rispetto alla settimana prima: {", ".join(parts)}'
    if w['l_per_100km']:
        change = _signed(c['l_per_100km'], 'L/100 km', 1) if c else None
        lines.append(f'⛽ Consumo {w["l_per_100km"]:.1f} L/100 km'.replace('.', ',') + (f' ({change} sulla settimana prima)' if change else '') + ' · stima')
    if s:
        pieces = []
        if s['refuel_eur']:
            pieces.append(f'rifornimenti {s["refuel_eur"]:.2f} €'.replace('.', ','))
        if s['trip_cost_eur']:
            pieces.append(f'carburante consumato {s["trip_cost_eur"]:.2f} € (stima)'.replace('.', ','))
        lines.append('💶 Spesa: ' + ' · '.join(pieces))
    if w['rated']:
        lines.append('🏁 Stile giudicato da te: ' + ' · '.join(f'{n} {name}' for name, n in w['styles'].items() if n))
    if w['longest_km'] and w['trips'] > 1:
        lines.append(f'📏 Il più lungo: {w["longest_km"]:.0f} km, di {w["longest_day"]}'.replace('.', ','))
    return '\n'.join([f'📅 Settimana {label}', *lines, *(['Tutti i viaggi:', *links] if links else [])])


def week_block(output, model=''):
    """The assistant's words for the week, as they are added to the Telegram message; the header names the model."""
    from backend.assistant.gemini import assistant_header
    lines = [assistant_header(model), output['summary']]
    lines += [f'• {item}' for item in output.get('highlights', [])]
    lines.append(f'\U0001F4A1 {output["tip"]}')
    return '\n'.join(lines)
