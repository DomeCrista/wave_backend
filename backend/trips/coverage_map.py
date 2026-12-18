"""Mappa della copertura della rete mobile fra i viaggi (WI-169, ADR-0155).

Aggrega i punti `signal_points['coverage']` salvati nei riassunti dei viaggi (parte privata, mai verso Gemini) in celle di ~250 m:
mediana dei dBm, numero di misure, viaggi diversi, tecnologia più frequente e buchi di ricezione (una cella conta un buco se lo
contiene all'inizio o alla fine). Nessuna lettura delle acquisizioni: costa solo il caricamento dei riassunti.
"""
import math
from collections import Counter

from backend.trips.heatmap import DAY_MS, RANGES_MS, parse_range  # noqa: F401 - parse_range è l'API del modulo

CELL_M = 250.0
MAX_CELLS = 4000


def cell_key(lat, lon, cell_m=CELL_M):
    """(riga, colonna) della cella; la larghezza in longitudine segue la latitudine della riga."""
    step = cell_m / 111_320
    row = math.floor(lat / step)
    width = step / max(.05, math.cos(math.radians((row + .5) * step)))
    return row, math.floor(lon / width), ((row + .5) * step, (math.floor(lon / width) + .5) * width)


def median(values):
    ordered = sorted(values)
    n = len(ordered)
    return ordered[n // 2] if n % 2 else (ordered[n // 2 - 1] + ordered[n // 2]) / 2


def build_coverage(items, now_ms, span='all', cell_m=CELL_M):
    since = None if span == 'all' else now_ms - RANGES_MS[span]
    cells, trips = {}, 0

    def cell(lat, lon):
        row, col, center = cell_key(lat, lon, cell_m)
        return cells.setdefault((row, col), {'center': center, 'dbm': [], 'tech': Counter(), 'trips': set(), 'gaps': 0})

    for digest in items:
        if since is not None and (digest.get('start_ms') or 0) < since:
            continue
        points = (digest.get('signal_points') or {}).get('coverage')
        if not points:
            continue
        trips += 1
        trip = digest.get('trip_id')
        for p in points:
            try:
                if p.get('kind') == 'gap':
                    ends = {cell_key(lat, lon, cell_m)[:2]: (lat, lon) for lat, lon in ((p['lat'], p['lon']), (p['end_lat'], p['end_lon']))}
                    for lat, lon in ends.values():
                        c = cell(lat, lon)
                        c['gaps'] += 1
                        c['trips'].add(trip)
                else:
                    c = cell(p['lat'], p['lon'])
                    c['dbm'].append(p['dbm'])
                    c['trips'].add(trip)
                    if p.get('tech'):
                        c['tech'][p['tech']] += 1
            except (KeyError, TypeError):
                continue   # un punto rovinato non nasconde gli altri
    ranked = sorted(cells.values(), key=lambda c: (-(len(c['dbm']) + c['gaps']), c['center']))
    out = [{'lat': round(c['center'][0], 5), 'lon': round(c['center'][1], 5),
            'dbm': round(median(c['dbm'])) if c['dbm'] else None, 'samples': len(c['dbm']), 'trips': len(c['trips']),
            'gaps': c['gaps'], 'tech': c['tech'].most_common(1)[0][0] if c['tech'] else None}
           for c in ranked[:MAX_CELLS]]
    lats, lons = [c['lat'] for c in out], [c['lon'] for c in out]
    return {'range': span, 'cell_m': cell_m, 'trips': trips, 'cells_total': len(cells), 'cells': out,
            'gaps_total': sum(c['gaps'] for c in cells.values()),
            'bounds': [[min(lats), min(lons)], [max(lats), max(lons)]] if out else None}
