"""Coppe dei viaggi (WI-161, ADR-0147): traguardi standard e personalizzati, calcolati dai riassunti dei viaggi.

Le coppe sono una proiezione ricalcolabile come i riassunti (`trip_digests`): nulla viene salvato per viaggio, quindi valgono
subito per tutti i viaggi passati (retroattive) e cambiano da sole se un viaggio viene unito, diviso o rivalutato.
I viaggi si valutano in ordine di partenza: le coppe che guardano la storia (record, traguardi di km e di viaggi) usano solo
i viaggi precedenti, così un viaggio nuovo non toglie mai una coppa a uno vecchio.
Dato assente = condizione non soddisfatta, mai zero (regola 5 del progetto).
"""
import json
import threading
import time

TIERS = ('bronzo', 'argento', 'oro')
TIER_MEDAL = {'oro': '\U0001F947', 'argento': '\U0001F948', 'bronzo': '\U0001F949'}
OPERATORS = {'gte': '≥', 'lte': '≤', 'eq': '='}
MAX_RULES = 50
MAX_CONDITIONS = 4
NAME_LEN = (2, 40)
NOTE_LEN = 120
TELEGRAM_MAX = 6          # coppe elencate nel messaggio di fine viaggio; le altre diventano «e altre N»
RECORD_FROM = 5           # un record conta dal quinto viaggio: prima ogni viaggio sarebbe un record
WEEKDAY_NAMES = ('lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato', 'domenica')

SCHEMA = """
CREATE TABLE IF NOT EXISTS achievement_rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    tier TEXT NOT NULL,
    conditions TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL
);
"""


def now_ms():
    return time.time_ns() // 1_000_000


def _get(digest, *path):
    value = digest
    for key in path:
        if not isinstance(value, dict):
            return None
        value = value.get(key)
    return value if isinstance(value, (int, float)) and not isinstance(value, bool) else None


def _percent(value):
    return None if value is None else round(value * 100, 1)


def _weekday(digest):
    day = _get(digest, 'when', 'weekday')
    return None if day is None else day + 1   # 1 = lunedì … 7 = domenica, come lo legge una persona


# ---- grandezze che una coppa personalizzata può usare: chiave -> (etichetta, unità, lettura dal riassunto, minimo, massimo) ----------
METRICS = {
    'distance_km': ('Distanza', 'km', lambda d: _get(d, 'distance_km'), 0, 2000),
    'duration_min': ('Durata', 'min', lambda d: _get(d, 'duration_min'), 0, 1440),
    'speed_mean_kmh': ('Velocità media', 'km/h', lambda d: _get(d, 'speed_mean_kmh'), 0, 250),
    'speed_max_kmh': ('Velocità massima', 'km/h', lambda d: _get(d, 'speed_max_kmh'), 0, 250),
    'l_per_100km': ('Consumo (stima)', 'L/100 km', lambda d: _get(d, 'fuel', 'l_per_100km'), 0, 50),
    'liters': ('Carburante consumato (stima)', 'L', lambda d: _get(d, 'fuel', 'liters'), 0, 100),
    'maneuvers': ('Manovre', '', lambda d: _get(d, 'maneuvers', 'total'), 0, 1000),
    'maneuvers_per_100km': ('Manovre ogni 100 km', '', lambda d: _get(d, 'maneuvers', 'per_100km'), 0, 5000),
    'score': ('Punteggio di guida', '/100', lambda d: _get(d, 'score', 'value'), 0, 100),
    'coasting_percent': ('Tempo in rilascio', '%', lambda d: _get(d, 'eco', 'coasting_percent'), 0, 100),
    'idle_min': ('Minimo da fermo', 'min', lambda d: _get(d, 'eco', 'idle_min'), 0, 600),
    'stop_start_min': ('Start&Stop', 'min', lambda d: _get(d, 'eco', 'stop_start_min'), 0, 600),
    'over_130_min': ('Oltre 130 km/h', 'min', lambda d: _get(d, 'eco', 'over_130_min'), 0, 600),
    'fast_percent': ('Tempo sopra 90 km/h', '%', lambda d: _percent(_get(d, 'speed_mix', 'fast')), 0, 100),
    'urban_percent': ('Tempo sotto 50 km/h', '%', lambda d: _percent(_get(d, 'speed_mix', 'urban')), 0, 100),
    'hard_brakes': ('Frenate forti', '', lambda d: _get(d, 'brake', 'hard'), 0, 1000),
    'gentle_brake_percent': ('Frenate dolci', '%', lambda d: _get(d, 'brake', 'gentle_percent'), 0, 100),
    'hour': ('Ora di partenza', 'h', lambda d: _get(d, 'when', 'hour'), 0, 23),
    'weekday': ('Giorno della settimana', '', _weekday, 1, 7),
    'ambient_min_c': ('Temperatura esterna minima', '°C', lambda d: _get(d, 'ambient_c', 'min'), -40, 60),
    'ambient_max_c': ('Temperatura esterna massima', '°C', lambda d: _get(d, 'ambient_c', 'max'), -40, 60),
}


def metric_list():
    return [{'key': k, 'label': v[0], 'unit': v[1], 'min': v[3], 'max': v[4]} for k, v in METRICS.items()]


# ---- coppe standard ---------------------------------------------------------------------------------------------------------------
def _km(d):
    return _get(d, 'distance_km')


def _l100(d):
    return _get(d, 'fuel', 'l_per_100km')


def _all(*values):
    return all(v is not None for v in values)


def _better_than_usual(d, _h):
    now, usual, km = _l100(d), _get(d, 'fuel', 'reference_l_per_100km'), _km(d)
    return _all(now, usual, km) and km >= 5 and usual > 0 and now <= usual * 0.9


def _gentle_brakes(d, _h):
    hard, gentle, count = _get(d, 'brake', 'hard'), _get(d, 'brake', 'gentle_percent'), _get(d, 'brake', 'applications')
    return _all(hard, gentle, count) and count >= 5 and hard == 0 and gentle >= 80


def _cruise(d, _h):
    over, fast, km = _get(d, 'eco', 'over_130_min'), _get(d, 'speed_mix', 'fast'), _km(d)
    return _all(over, fast, km) and km >= 20 and fast >= 0.3 and over == 0


def _score(d, _h):
    value, model = _get(d, 'score', 'value'), (d.get('score') or {}).get('model')
    return value is not None and value >= 90 and model not in (None, 'maneuver-score-1.0.0')


def _record_distance(d, h):
    km = _km(d)
    return km is not None and h['trips'] >= RECORD_FROM - 1 and h['best_km'] is not None and km > h['best_km']


def _record_fuel(d, h):
    now, km = _l100(d), _km(d)
    return (_all(now, km) and km >= 10 and h['fuel_trips'] >= RECORD_FROM - 1 and h['best_l100'] is not None
            and now < h['best_l100'])


def _trips_milestone(n):
    return lambda d, h: h['trips'] + 1 == n


def _km_milestone(n):
    return lambda d, h: _km(d) is not None and h['km'] < n <= h['km'] + _km(d)


# code, nome, descrizione, livello, gruppo, regola(digest, storia)
STANDARD = (
    ('distanza_50', 'Fuori porta', 'Un viaggio di almeno 50 km', 'bronzo', 'Strada',
     lambda d, h: (_km(d) or 0) >= 50),
    ('distanza_150', 'Gran turismo', 'Un viaggio di almeno 150 km', 'argento', 'Strada',
     lambda d, h: (_km(d) or 0) >= 150),
    ('distanza_300', 'Maratona', 'Un viaggio di almeno 300 km', 'oro', 'Strada',
     lambda d, h: (_km(d) or 0) >= 300),
    ('durata_120', 'Resistenza', 'Almeno 2 ore di guida in un viaggio', 'argento', 'Strada',
     lambda d, h: (_get(d, 'duration_min') or 0) >= 120),
    ('weekend', 'Gita del weekend', 'Sabato o domenica, almeno 30 km', 'bronzo', 'Strada',
     lambda d, h: _get(d, 'when', 'weekday') in (5, 6) and (_km(d) or 0) >= 30),
    ('nottambulo', 'Nottambulo', 'Partenza tra mezzanotte e le 5', 'bronzo', 'Strada',
     lambda d, h: _get(d, 'when', 'hour') is not None and _get(d, 'when', 'hour') < 5),
    ('alba', "All'alba", 'Partenza tra le 5 e le 7', 'bronzo', 'Strada',
     lambda d, h: _get(d, 'when', 'hour') in (5, 6)),
    ('sorso_leggero', 'Sorso leggero', 'Consumo stimato fino a 5 L/100 km su almeno 10 km', 'argento', 'Consumo',
     lambda d, h: _all(_l100(d), _km(d)) and _km(d) >= 10 and _l100(d) <= 5),
    ('meglio_del_solito', 'Meglio del solito', 'Consumo stimato almeno il 10% sotto il tuo solito, su almeno 5 km', 'bronzo', 'Consumo',
     _better_than_usual),
    ('veleggiatore', 'Veleggiatore', 'Almeno il 25% del tempo in rilascio, con iniezione tagliata', 'bronzo', 'Consumo',
     lambda d, h: (_get(d, 'eco', 'coasting_percent') or 0) >= 25),
    ('niente_minimo', 'Niente minimo', 'Al massimo mezzo minuto al minimo da fermo in un viaggio di almeno 15 minuti', 'bronzo', 'Consumo',
     lambda d, h: _all(_get(d, 'eco', 'idle_min'), _get(d, 'duration_min')) and _get(d, 'duration_min') >= 15
     and _get(d, 'eco', 'idle_min') <= 0.5),
    ('start_stop', 'Amico dello Start&Stop', 'Almeno 5 minuti a motore spento dallo Start&Stop', 'bronzo', 'Consumo',
     lambda d, h: (_get(d, 'eco', 'stop_start_min') or 0) >= 5),
    ('velluto', 'Guida di velluto', 'Nessuna manovra brusca su almeno 10 km', 'oro', 'Guida',
     lambda d, h: _all(_get(d, 'maneuvers', 'total'), _km(d)) and _km(d) >= 10 and _get(d, 'maneuvers', 'total') == 0),
    ('mano_leggera', 'Mano leggera', 'Al massimo 5 manovre ogni 100 km, su almeno 10 km', 'argento', 'Guida',
     lambda d, h: _all(_get(d, 'maneuvers', 'per_100km'), _km(d)) and _km(d) >= 10 and _get(d, 'maneuvers', 'per_100km') <= 5),
    ('piede_di_piuma', 'Piede di piuma', "Almeno 5 frenate, nessuna forte e almeno l'80% dolci", 'argento', 'Guida',
     _gentle_brakes),
    ('crociera', 'Velocità di crociera', 'Almeno 20 km con il 30% del tempo sopra 90 km/h e mai oltre 130 km/h', 'argento', 'Guida',
     _cruise),
    ('pilota_modello', 'Pilota modello', 'Punteggio di guida di almeno 90 (provvisorio)', 'argento', 'Guida',
     _score),
    ('zen', 'Zen', 'Viaggio che hai giudicato calmo', 'bronzo', 'Guida',
     lambda d, h: d.get('user_style') == 'calmo'),
    ('gelo', 'Polare', 'Temperatura esterna scesa a 0 °C o meno', 'bronzo', 'Meteo',
     lambda d, h: _get(d, 'ambient_c', 'min') is not None and _get(d, 'ambient_c', 'min') <= 0),
    ('canicola', 'Canicola', 'Temperatura esterna salita a 35 °C o più', 'bronzo', 'Meteo',
     lambda d, h: (_get(d, 'ambient_c', 'max') or -99) >= 35),
    ('primo_viaggio', 'Si parte!', 'Il primo viaggio registrato', 'bronzo', 'Storia', _trips_milestone(1)),
    ('viaggi_10', '10 viaggi', 'Il decimo viaggio', 'bronzo', 'Storia', _trips_milestone(10)),
    ('viaggi_50', '50 viaggi', 'Il cinquantesimo viaggio', 'bronzo', 'Storia', _trips_milestone(50)),
    ('viaggi_100', '100 viaggi', 'Il centesimo viaggio', 'argento', 'Storia', _trips_milestone(100)),
    ('viaggi_250', '250 viaggi', 'Il viaggio numero 250', 'argento', 'Storia', _trips_milestone(250)),
    ('viaggi_500', '500 viaggi', 'Il viaggio numero 500', 'oro', 'Storia', _trips_milestone(500)),
    ('km_1000', '1000 km', 'Il viaggio che porta il totale oltre 1000 km', 'bronzo', 'Storia', _km_milestone(1000)),
    ('km_5000', '5000 km', 'Il viaggio che porta il totale oltre 5000 km', 'argento', 'Storia', _km_milestone(5000)),
    ('km_10000', '10000 km', 'Il viaggio che porta il totale oltre 10000 km', 'oro', 'Storia', _km_milestone(10000)),
    ('km_25000', '25000 km', 'Il viaggio che porta il totale oltre 25000 km', 'oro', 'Storia', _km_milestone(25000)),
    ('record_distanza', 'Record di distanza', 'Il viaggio più lungo finora (dal quinto viaggio)', 'argento', 'Record',
     _record_distance),
    ('record_consumo', 'Record di consumo', 'Il consumo stimato più basso finora su almeno 10 km (dal quinto viaggio)', 'argento', 'Record',
     _record_fuel),
)
GROUPS = ('Strada', 'Consumo', 'Guida', 'Meteo', 'Storia', 'Record', 'Personali')


# ---- avanzamento verso una coppa non ancora vinta (barra della bacheca, GUI-086) ------------------------------------------------
# Per viaggio, 0..1; la bacheca mostra il viaggio migliore. Più condizioni = la più lontana (min). Soglie «di partenza» dedotte [D].
PROGRESS_OPEN_MAX = 0.99


def _up(value, target):
    """«almeno target»: value/target."""
    if value is None:
        return None
    return (1.0 if value >= target else 0.0) if target <= 0 else max(0.0, min(1.0, value / target))


def _down(value, target):
    """«al massimo target»: target/value (sotto la soglia = piena)."""
    if value is None:
        return None
    return 1.0 if value <= target else 0.0 if target <= 0 else max(0.0, min(1.0, target / value))


def _few(value):
    """«nessuno»: piena a zero, metà con uno, un terzo con due…"""
    return None if value is None else 1.0 / (1.0 + max(0.0, value))


def _flag(ok):
    return 1.0 if ok else 0.0


def _both(*parts):
    return None if any(p is None for p in parts) else min(parts)


def _hour(d):
    return _get(d, 'when', 'hour')


def _usual_progress(d):
    usual = _get(d, 'fuel', 'reference_l_per_100km')
    return None if not usual else _both(_up(_km(d), 5), _down(_l100(d), usual * 0.9))


def _score_progress(d):
    model = (d.get('score') or {}).get('model')
    return None if model in (None, 'maneuver-score-1.0.0') else _up(_get(d, 'score', 'value'), 90)


def _cold_progress(d):
    low = _get(d, 'ambient_c', 'min')
    return None if low is None else max(0.0, min(1.0, (20 - low) / 20))   # da 20 °C (niente) a 0 °C (vinta) [D]


PROGRESS = {
    'distanza_50': lambda d, h: _up(_km(d), 50),
    'distanza_150': lambda d, h: _up(_km(d), 150),
    'distanza_300': lambda d, h: _up(_km(d), 300),
    'durata_120': lambda d, h: _up(_get(d, 'duration_min'), 120),
    'weekend': lambda d, h: _both(_flag(_get(d, 'when', 'weekday') in (5, 6)), _up(_km(d), 30)),
    'nottambulo': lambda d, h: _flag(_hour(d) is not None and _hour(d) < 5),
    'alba': lambda d, h: _flag(_hour(d) in (5, 6)),
    'sorso_leggero': lambda d, h: _both(_up(_km(d), 10), _down(_l100(d), 5)),
    'meglio_del_solito': lambda d, h: _usual_progress(d),
    'veleggiatore': lambda d, h: _up(_get(d, 'eco', 'coasting_percent'), 25),
    'niente_minimo': lambda d, h: _both(_up(_get(d, 'duration_min'), 15), _down(_get(d, 'eco', 'idle_min'), 0.5)),
    'start_stop': lambda d, h: _up(_get(d, 'eco', 'stop_start_min'), 5),
    'velluto': lambda d, h: _both(_up(_km(d), 10), _few(_get(d, 'maneuvers', 'total'))),
    'mano_leggera': lambda d, h: _both(_up(_km(d), 10), _down(_get(d, 'maneuvers', 'per_100km'), 5)),
    'piede_di_piuma': lambda d, h: _both(_up(_get(d, 'brake', 'applications'), 5), _few(_get(d, 'brake', 'hard')),
                                         _up(_get(d, 'brake', 'gentle_percent'), 80)),
    'crociera': lambda d, h: _both(_up(_km(d), 20), _up(_get(d, 'speed_mix', 'fast'), 0.3), _few(_get(d, 'eco', 'over_130_min'))),
    'pilota_modello': lambda d, h: _score_progress(d),
    'zen': lambda d, h: _flag(d.get('user_style') == 'calmo'),
    'gelo': lambda d, h: _cold_progress(d),
    'canicola': lambda d, h: _up(_get(d, 'ambient_c', 'max'), 35),
    **{f'viaggi_{n}': (lambda n: lambda d, h: _up(h['trips'] + 1, n))(n) for n in (10, 50, 100, 250, 500)},
    'primo_viaggio': lambda d, h: 1.0,
    **{f'km_{n}': (lambda n: lambda d, h: _up(h['km'] + (_km(d) or 0), n))(n) for n in (1000, 5000, 10000, 25000)},
    'record_distanza': lambda d, h: _both(_up(h['trips'] + 1, RECORD_FROM), _up(_km(d), h['best_km']) if h['best_km'] else _flag(True)),
    'record_consumo': lambda d, h: _both(_up(_km(d), 10), _up(h['fuel_trips'] + 1, RECORD_FROM),
                                         _down(_l100(d), h['best_l100']) if h['best_l100'] else _flag(True)),
}


def condition_progress(conditions, digest):
    """Avanzamento di una coppa personale su un viaggio: la condizione più lontana; None se manca un dato."""
    parts = []
    for c in conditions:
        value = METRICS[c['metric']][2](digest)
        parts.append(_up(value, c['value']) if c['op'] == 'gte' else _down(value, c['value']) if c['op'] == 'lte'
                     else None if value is None else _flag(abs(value - c['value']) <= 1e-9))
    return _both(*parts) if parts else None


# ---- regole personalizzate --------------------------------------------------------------------------------------------------------
def _number(value, field):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or value != value or value in (float('inf'), float('-inf')):
        raise ValueError(f'{field} must be a number')
    return value


def clean_conditions(conditions):
    if not isinstance(conditions, list) or not 1 <= len(conditions) <= MAX_CONDITIONS:
        raise ValueError(f'conditions: from 1 to {MAX_CONDITIONS}')
    cleaned = []
    for i, item in enumerate(conditions):
        if not isinstance(item, dict) or set(item) - {'metric', 'op', 'value'}:
            raise ValueError(f'conditions[{i}]: metric, op and value')
        metric, op = item.get('metric'), item.get('op')
        if metric not in METRICS:
            raise ValueError(f'conditions[{i}].metric unknown')
        if op not in OPERATORS:
            raise ValueError(f'conditions[{i}].op must be gte, lte or eq')
        value = _number(item.get('value'), f'conditions[{i}].value')
        low, high = METRICS[metric][3], METRICS[metric][4]
        if not low <= value <= high:
            raise ValueError(f'conditions[{i}].value must be {low}..{high}')
        cleaned.append({'metric': metric, 'op': op, 'value': round(float(value), 2) if value != int(value) else int(value)})
    return cleaned


def _fmt(value):
    return str(value).replace('.', ',')


def describe(conditions):
    """«Distanza ≥ 20 km e ora di partenza ≤ 8 h»: la descrizione di una coppa personalizzata, scritta dalle condizioni."""
    parts = []
    for c in conditions:
        label, unit = METRICS[c['metric']][0], METRICS[c['metric']][1]
        if c['metric'] == 'weekday' and c['op'] == 'eq' and 1 <= c['value'] <= 7 and c['value'] == int(c['value']):
            parts.append(f'di {WEEKDAY_NAMES[int(c["value"]) - 1]}')
            continue
        suffix = unit if unit in ('%', '/100') else f' {unit}' if unit else ''
        parts.append(f'{label.lower() if parts else label} {OPERATORS[c["op"]]} {_fmt(c["value"])}{suffix}')
    return ' e '.join(parts)


def rule_matches(conditions, digest):
    for c in conditions:
        value = METRICS[c['metric']][2](digest)
        if value is None:
            return False
        if c['op'] == 'gte' and not value >= c['value']:
            return False
        if c['op'] == 'lte' and not value <= c['value']:
            return False
        if c['op'] == 'eq' and abs(value - c['value']) > 1e-9:
            return False
    return True


# ---- valutazione ------------------------------------------------------------------------------------------------------------------
def catalogue(rules):
    items = [{'code': code, 'name': name, 'description': text, 'tier': tier, 'group': group, 'kind': 'standard'}
             for code, name, text, tier, group, _ in STANDARD]
    items += [{'code': f'custom:{r["id"]}', 'name': r['name'], 'description': r['note'] or describe(r['conditions']), 'tier': r['tier'],
               'group': 'Personali', 'kind': 'custom', 'rule_id': r['id']} for r in rules if r['enabled']]
    return items


def _walk(digests):
    """I riassunti dal più vecchio, ognuno con la storia dei viaggi partiti prima (lo stesso dizionario, aggiornato dopo ogni viaggio)."""
    history = {'trips': 0, 'km': 0.0, 'best_km': None, 'fuel_trips': 0, 'best_l100': None}
    for digest in sorted(digests, key=lambda d: (d.get('start_ms') or 0, d.get('trip_id') or 0)):
        yield digest, history
        km, l100 = _km(digest), _l100(digest)
        history['trips'] += 1
        if km is not None:
            history['km'] += km
            history['best_km'] = km if history['best_km'] is None else max(history['best_km'], km)
        if l100 is not None and km is not None and km >= 10:
            history['fuel_trips'] += 1
            history['best_l100'] = l100 if history['best_l100'] is None else min(history['best_l100'], l100)


def evaluate(digests, rules):
    """{trip_id: [codici]} per riassunti in ordine qualsiasi; la storia di ogni viaggio è quella dei viaggi partiti prima."""
    custom = [(f'custom:{r["id"]}', r['conditions']) for r in rules if r['enabled']]
    earned = {}
    for digest, history in _walk(digests):
        codes = [code for code, *_, rule in STANDARD if _safe(rule, digest, history)]
        codes += [code for code, conditions in custom if rule_matches(conditions, digest)]
        if codes:
            earned[digest['trip_id']] = codes
    return earned


def progress(digests, rules):
    """{codice: 0..1} = il viaggio che è andato più vicino a vincere ogni coppa (assente se nessun viaggio ha i dati per misurarlo)."""
    custom = [(f'custom:{r["id"]}', r['conditions']) for r in rules if r['enabled']]
    best = {}
    for digest, history in _walk(digests):
        values = [(code, _safe_ratio(fn, digest, history)) for code, fn in PROGRESS.items()]
        values += [(code, _safe_ratio(lambda d, _h, c=conditions: condition_progress(c, d), digest, history)) for code, conditions in custom]
        for code, value in values:
            if value is not None and value > best.get(code, -1):
                best[code] = value
    return best


def evaluated(digests, rules):
    """Coppe vinte, avanzamento, catalogo e partenze dei viaggi: tutto ciò che serve a riepilogo e schede (puro, ricalcolabile)."""
    return {'earned': evaluate(digests, rules), 'progress': progress(digests, rules), 'catalogue': catalogue(rules),
            'starts': {d['trip_id']: d.get('start_ms') for d in digests}, 'trips': len(digests)}


def summarize(data, device, missing=0):
    """La bacheca: ogni coppa con quante volte è stata vinta, il primo e l'ultimo viaggio; le coppe di ogni viaggio; i totali."""
    counts, first, last = {}, {}, {}
    for trip_id, codes in sorted(data['earned'].items(), key=lambda kv: (data['starts'].get(kv[0]) or 0, kv[0])):
        for code in codes:
            counts[code] = counts.get(code, 0) + 1
            first.setdefault(code, trip_id)
            last[code] = trip_id
    near = data.get('progress') or {}
    items = [{**item, 'count': counts.get(item['code'], 0), 'first_trip_id': first.get(item['code']),
              'last_trip_id': last.get(item['code']), 'last_ms': data['starts'].get(last.get(item['code'])),
              # vinta = piena; altrimenti mai piena (un pareggio con il record o un arrotondamento non è una vittoria)
              'progress': 1.0 if counts.get(item['code']) else None if near.get(item['code']) is None else round(min(near[item['code']], PROGRESS_OPEN_MAX), 3)}
             for item in data['catalogue']]
    by_tier = {tier: sum(1 for i in items if i['tier'] == tier and i['count']) for tier in TIERS}
    return {'device_id': device, 'items': items, 'by_trip': {str(k): v for k, v in data['earned'].items()},
            'totals': {'won': sum(counts.values()), 'unlocked': sum(1 for i in items if i['count']), 'available': len(items),
                       'by_tier': by_tier, 'trips': data['trips']},
            'groups': list(GROUPS), 'digests_missing': missing}


def _safe_ratio(fn, digest, history):
    try:
        value = fn(digest, history)
    except (TypeError, KeyError, ValueError, ZeroDivisionError):
        return None
    return None if value is None else float(value)


def _safe(rule, digest, history):
    try:
        return bool(rule(digest, history))
    except (TypeError, KeyError, ValueError):   # a digest of an older schema lacks a part: the trophy is simply not won
        return False


def telegram_block(items):
    """Le coppe di un viaggio come righe del messaggio Telegram di fine viaggio (prima le più preziose)."""
    if not items:
        return ''
    ranked = sorted(items, key=lambda i: -TIERS.index(i['tier']))
    lines = ['\U0001F3C6 Coppe del viaggio']
    lines += [f'{TIER_MEDAL[i["tier"]]} {i["name"]} — {i["description"]}' for i in ranked[:TELEGRAM_MAX]]
    if len(ranked) > TELEGRAM_MAX:
        lines.append(f'e altre {len(ranked) - TELEGRAM_MAX}')
    return '\n'.join(lines)


def medals_line(items):
    """Una riga compatta per i comandi Telegram: «🏆 🥇 Maratona · 🥉 Fuori porta»."""
    ranked = sorted(items, key=lambda i: -TIERS.index(i['tier']))
    return '\U0001F3C6 ' + ' · '.join(f'{TIER_MEDAL[i["tier"]]} {i["name"]}' for i in ranked[:TELEGRAM_MAX]) if ranked else ''


class AchievementService:
    def __init__(self, storage, digests, clock=now_ms):
        self.storage, self.digests, self._clock = storage, digests, clock
        self._cache, self._cache_lock, self._version = {}, threading.Lock(), 0
        with storage._lock:
            ready = storage.connection.execute("SELECT 1 FROM sqlite_master WHERE name='achievement_rules'").fetchone()
        if not ready:   # an existing database starts without writing anything
            with storage._lock, storage.connection:
                storage.connection.executescript(SCHEMA)

    # ---- regole -----------------------------------------------------------------------------------------------
    @staticmethod
    def _rule(row):
        return {'id': row['id'], 'name': row['name'], 'note': row['note'], 'tier': row['tier'],
                'conditions': json.loads(row['conditions']), 'enabled': bool(row['enabled']),
                'description': row['note'] or describe(json.loads(row['conditions'])),
                'created_at_ms': row['created_at_ms'], 'updated_at_ms': row['updated_at_ms']}

    def rules(self):
        with self.storage.reader() as c:
            return [self._rule(r) for r in c.execute('SELECT * FROM achievement_rules ORDER BY id')]

    def _clean(self, data, current=None):
        if not isinstance(data, dict):
            raise ValueError('JSON object required')
        unknown = set(data) - {'name', 'note', 'tier', 'conditions', 'enabled'}
        if unknown:
            raise ValueError(f'unknown fields: {", ".join(sorted(unknown))}')
        rule = dict(current or {'note': '', 'enabled': True})
        if 'name' in data or current is None:
            name = data.get('name')
            if not isinstance(name, str) or not NAME_LEN[0] <= len(' '.join(name.split())) <= NAME_LEN[1]:
                raise ValueError(f'name: from {NAME_LEN[0]} to {NAME_LEN[1]} characters')
            rule['name'] = ' '.join(name.split())
        if 'note' in data:
            if not isinstance(data['note'], str) or len(data['note'].strip()) > NOTE_LEN:
                raise ValueError(f'note: at most {NOTE_LEN} characters')
            rule['note'] = ' '.join(data['note'].split())
        if 'tier' in data or current is None:
            if data.get('tier') not in TIERS:
                raise ValueError('tier must be bronzo, argento or oro')
            rule['tier'] = data['tier']
        if 'conditions' in data or current is None:
            rule['conditions'] = clean_conditions(data.get('conditions'))
        if 'enabled' in data:
            if not isinstance(data['enabled'], bool):
                raise ValueError('enabled must be boolean')
            rule['enabled'] = data['enabled']
        return rule

    def create(self, data):
        rule, now = self._clean(data), self._clock()
        with self.storage._lock, self.storage.connection:
            if self.storage.connection.execute('SELECT COUNT(*) FROM achievement_rules').fetchone()[0] >= MAX_RULES:
                raise ValueError(f'at most {MAX_RULES} custom trophies')
            cursor = self.storage.connection.execute(
                'INSERT INTO achievement_rules(name,note,tier,conditions,enabled,created_at_ms,updated_at_ms) VALUES(?,?,?,?,?,?,?)',
                (rule['name'], rule['note'], rule['tier'], json.dumps(rule['conditions']), int(rule['enabled']), now, now))
        self._changed()
        return self.rule(cursor.lastrowid)

    def rule(self, rule_id):
        with self.storage.reader() as c:
            row = c.execute('SELECT * FROM achievement_rules WHERE id=?', (rule_id,)).fetchone()
        return self._rule(row) if row else None

    def update(self, rule_id, data):
        current = self.rule(rule_id)
        if current is None:
            return None
        rule = self._clean(data, current)
        with self.storage._lock, self.storage.connection:
            self.storage.connection.execute(
                'UPDATE achievement_rules SET name=?,note=?,tier=?,conditions=?,enabled=?,updated_at_ms=? WHERE id=?',
                (rule['name'], rule['note'], rule['tier'], json.dumps(rule['conditions']), int(rule['enabled']), self._clock(), rule_id))
        self._changed()
        return self.rule(rule_id)

    def delete(self, rule_id):
        with self.storage._lock, self.storage.connection:
            done = self.storage.connection.execute('DELETE FROM achievement_rules WHERE id=?', (rule_id,)).rowcount
        self._changed()
        return bool(done)

    def _changed(self):
        with self._cache_lock:
            self._version += 1
            self._cache.clear()

    # ---- valutazione con cache --------------------------------------------------------------------------------
    def _signature(self, device):
        """Cambia quando cambia un riassunto, un giudizio, l'elenco dei viaggi validi o una regola: solo allora si ricalcola."""
        with self.storage.reader() as c:
            stats = tuple(c.execute('SELECT COUNT(*),MAX(built_at_ms),TOTAL(trip_id) FROM trip_digests WHERE device_id=?', (device,)).fetchone())
            try:
                styles = c.execute("SELECT group_concat(trip_id||':'||style) FROM trip_driving_style WHERE device_id=?", (device,)).fetchone()[0]
            except Exception:  # noqa: BLE001 - the ratings table may not exist yet
                styles = None
        return stats, hash(styles), hash(tuple(self.digests.completed_trip_ids(device))), self._version

    def _evaluated(self, device):
        signature = self._signature(device)
        with self._cache_lock:
            found = self._cache.get(device)
            if found and found[0] == signature:
                return found[1]
        result = evaluated(self.digests.digests(device), self.rules())
        with self._cache_lock:
            self._cache[device] = (signature, result)
        return result

    def overview(self, device, missing=0):
        return summarize(self._evaluated(device), device, missing)

    def for_trip(self, device, trip_id):
        """Le coppe di un viaggio, complete di nome e descrizione (prima le più preziose); [] se il viaggio non ne ha."""
        data = self._evaluated(device)
        codes = data['earned'].get(trip_id) or []
        by_code = {item['code']: item for item in data['catalogue']}
        items = [by_code[c] for c in codes if c in by_code]
        return sorted(items, key=lambda i: -TIERS.index(i['tier']))

    def for_new_trip(self, device, trip_id):
        """Alla fine di un viaggio: costruisce il suo riassunto (se manca) e restituisce le sue coppe."""
        self.digests.digest(device, trip_id)
        return self.for_trip(device, trip_id)
