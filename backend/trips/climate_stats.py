"""Clima e consumi fra viaggi (WI-164, ADR-0150): funzione pura sui riassunti (`digest['signals']['climate']`).

Per ogni fascia di temperatura esterna (4 C) confronta il consumo del MODELLO con e senza regime AC, per regime di marcia. Non e' una
misura e non si dichiara un costo del clima a meno che il modello non mostri di vedere il compressore: l'autotest `idle_cycle`
confronta, dentro lo stesso regime AC e al minimo, i secondi con compressore innestato (sonda in calo) e quelli con compressore
staccato; se i l/h non differiscono di almeno `MODEL_RESPONSE_L_H` il modello e' cieco al carico e il costo resta non attribuibile.
"""
BIN_C = 4
MIN_IDLE_S = 300.          # secondi minimi per lato per fidarsi di un confronto al minimo
MIN_MOVING_S = 1200.       # idem in marcia (l/100 km)
MODEL_RESPONSE_L_H = 0.1   # un compressore vero pesa piu' di cosi' al minimo; sotto, il modello non lo vede
REGIMES = ('idle', 'low', 'high')


def _rate(bucket):
    seconds, liters, km = bucket
    return {'seconds': round(seconds), 'l_h': round(liters / seconds * 3600, 3) if seconds else None,
            'l_100km': round(liters / km * 100, 2) if km >= 0.5 else None}


def _side(buckets, regime):
    total = [0., 0., 0.]
    for b in buckets:
        for i in range(3):
            total[i] += b[i]
    out = _rate(total)
    out['reliable'] = total[0] >= (MIN_IDLE_S if regime == 'idle' else MIN_MOVING_S)
    return out


def build(digests):
    climates = []
    for d in digests:
        c = (d.get('signals') or {}).get('climate')
        if isinstance(c, dict) and c.get('status') == 'measured' and c.get('engine_s'):
            climates.append((d, c))
    out = {'trips_total': len(digests), 'trips_measured': len(climates), 'ac_s': 0, 'engine_s': 0, 'ac_percent': None, 'ac_liters': None,
           'trips_with_ac': 0, 'ambient_c': None, 'by_ambient': [], 'model_check': None,
           'cost': {'status': 'insufficient_data', 'extra_l': None}}
    if not climates:
        return out
    out['ac_s'] = sum(c['ac_s'] for _, c in climates)
    out['engine_s'] = sum(c['engine_s'] for _, c in climates)
    out['ac_percent'] = round(out['ac_s'] / out['engine_s'] * 100) if out['engine_s'] else None
    out['trips_with_ac'] = sum(1 for _, c in climates if (c['ac_percent'] or 0) >= 10)
    liters = [c['ac_liters'] for _, c in climates if c.get('ac_liters') is not None]
    out['ac_liters'] = round(sum(liters), 3) if liters else None
    means = [c['ambient_c']['mean'] for _, c in climates if c.get('ambient_c') and c['ambient_c'].get('mean') is not None]
    if means:
        out['ambient_c'] = {'min': round(min(means), 1), 'max': round(max(means), 1)}
    bins = {}
    for d, c in climates:
        mean = (c.get('ambient_c') or {}).get('mean')
        if mean is None:
            continue
        bins.setdefault(int(mean // BIN_C) * BIN_C, []).append(c)
    engaged, released = [0., 0.], [0., 0.]
    extra, reliable_bins = 0., 0
    for low in sorted(bins):
        items = bins[low]
        row = {'from_c': low, 'to_c': low + BIN_C, 'trips': len(items),
               'ac_percent': round(sum(c['ac_s'] for c in items) / max(1, sum(c['engine_s'] for c in items)) * 100)}
        for regime in REGIMES:
            row[regime] = {state: _side([c['compare'][regime][state] for c in items if c.get('compare')], regime)
                           for state in ('on', 'off')}
        for c in items:
            for acc, key in ((engaged, 'engaged'), (released, 'released')):
                acc[0] += c['idle_cycle'][key][0]
                acc[1] += c['idle_cycle'][key][1]
        idle = row['idle']
        if idle['on']['reliable'] and idle['off']['reliable']:
            reliable_bins += 1
            extra += max(0., idle['on']['l_h'] - idle['off']['l_h']) * idle['on']['seconds'] / 3600
        out['by_ambient'].append(row)
    if engaged[0] >= MIN_IDLE_S and released[0] >= MIN_IDLE_S:
        delta = engaged[1] / engaged[0] * 3600 - released[1] / released[0] * 3600
        responds = delta >= MODEL_RESPONSE_L_H
        out['model_check'] = {'engaged_s': round(engaged[0]), 'released_s': round(released[0]), 'delta_l_h': round(delta, 3),
                              'responds': responds}
        if not responds:
            out['cost'] = {'status': 'not_attributable', 'extra_l': None, 'reason': 'model_blind'}
        elif reliable_bins:
            out['cost'] = {'status': 'estimated', 'extra_l': round(extra, 3), 'scope': 'idle_only', 'bins': reliable_bins}
    return out
