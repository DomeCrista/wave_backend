"""Read-only audit of the car's fuel signals (WI-132): is the data good enough to forecast from?

Signals: 0x612 INFO_NIV_CARB (litres, 0.5 L step), 0x54E FILTERED_FUEL_LEVEL (%, only decoded since ADR-0093),
0x52E AUTONOMY_KM (the car's own range). Opens the database read-only, samples a bounded number of messages per trip
through primary-key lookups, prints aggregates only (no coordinates, no device ids, no payloads).

On the home server, from <stack-dir> (the script is piped in, nothing is written to the container):
    Get-Content tools\\fuel_audit.py | docker exec -i wave-backend python - /data/telemetry.sqlite3 30
"""
import sqlite3
import statistics
import sys
import time
from datetime import datetime

SIGNALS = {'litres': (0x612, 'INFO_NIV_CARB', 'L'), 'percent': (0x54E, 'FILTERED_FUEL_LEVEL', '%'),
           'range_km': (0x52E, 'AUTONOMY_KM', 'km')}
TANK_L = 44.0  # fixed in the project (GUI-034)
MAX_SAMPLES_PER_TRIP = 80
REFUEL_JUMP_L = 3.0


def when(ms):
    return datetime.fromtimestamp(ms / 1000).strftime('%d/%m %H:%M')


def open_readonly(path):
    connection = sqlite3.connect(f'file:{path}?mode=ro', uri=True, timeout=10)
    connection.execute('PRAGMA query_only=ON')
    connection.row_factory = sqlite3.Row
    return connection


def definitions(connection):
    found = {}
    for key, (can_id, name, unit) in SIGNALS.items():
        row = connection.execute('SELECT id FROM dbc_signal_definitions WHERE can_id=? AND signal_name=? AND unit=?',
                                 (can_id, name, unit)).fetchone()
        found[key] = row[0] if row else None
    return found


def sample_ids(ids, limit=MAX_SAMPLES_PER_TRIP):
    if len(ids) <= limit:
        return ids
    step = len(ids) / (limit - 10)
    picked = [ids[int(i * step)] for i in range(limit - 10)]
    return sorted(set(picked + ids[:5] + ids[-5:]))


def trip_profile(connection, defs, ids):
    """Valid values (quality 1, fresh) of each signal at the sampled messages, in message order."""
    series = {key: [] for key in SIGNALS}
    total = 0
    for message_id in sample_ids(ids):
        total += 1
        for key, definition in defs.items():
            if definition is None:
                continue
            row = connection.execute('SELECT value,quality,age_ms FROM dbc_samples WHERE message_id=? AND definition_id=?',
                                     (message_id, definition)).fetchone()
            if row and row['quality'] == 1 and row['age_ms'] < 2000:
                series[key].append(row['value'])
    return series, total


def upward_steps(values, step):
    return sum(1 for a, b in zip(values, values[1:]) if b - a >= step)


def audit(path, days=30, out=print):
    connection = open_readonly(path)
    try:
        return _audit(connection, days, out)
    finally:
        connection.close()


def _audit(connection, days, out):
    defs = definitions(connection)
    out(f'Segnali con definizione nel DB: ' + ', '.join(f'{k}={"si" if v is not None else "NO"}' for k, v in defs.items()))
    since = int((time.time() - days * 86400) * 1000)
    devices = [r[0] for r in connection.execute('SELECT DISTINCT device_id FROM messages WHERE received_at_ms>=?', (since,))]
    out(f'Finestra: ultimi {days} giorni, dispositivi: {len(devices)}')
    all_trips = []
    for number, device in enumerate(devices, 1):
        trips = connection.execute(
            """SELECT boot_id,trip_number,MIN(received_at_ms) AS t0,MAX(received_at_ms) AS t1,COUNT(*) AS n
               FROM messages WHERE device_id=? AND received_at_ms>=? GROUP BY boot_id,trip_number ORDER BY t0""",
            (device, since)).fetchall()
        for trip in trips:
            ids = [r[0] for r in connection.execute(
                'SELECT id FROM messages WHERE device_id=? AND boot_id=? AND trip_number=? ORDER BY received_at_ms,sequence_number,id',
                (device, trip['boot_id'], trip['trip_number']))]
            series, sampled = trip_profile(connection, defs, ids)
            all_trips.append({'dev': number, 't0': trip['t0'], 't1': trip['t1'], 'n': trip['n'], 'sampled': sampled, 's': series})
    out(f'Viaggi legacy (boot, numero) trovati: {len(all_trips)}\n')

    out('Per viaggio: ora inizio, durata, messaggi | litri inizio>fine | % inizio>fine | autonomia inizio>fine | risalite sospette')
    for t in all_trips[-25:]:
        def span(key, fmt):
            values = t['s'][key]
            return f'{fmt(values[0])}>{fmt(values[-1])}' if values else '-'
        up = upward_steps(t['s']['litres'], 1.0)
        out(f'  d{t["dev"]} {when(t["t0"])} {round((t["t1"] - t["t0"]) / 60000):>4} min {t["n"]:>6} msg | '
            f'{span("litres", lambda v: f"{v:.1f}L")} | {span("percent", lambda v: f"{v:.0f}%")} | '
            f'{span("range_km", lambda v: f"{v:.0f}km")} | {up}')

    out('\nQualita per segnale (campioni validi / campionati, valori distinti, passo minimo)')
    for key in SIGNALS:
        values = [v for t in all_trips for v in t['s'][key]]
        sampled = sum(t['sampled'] for t in all_trips)
        distinct = sorted(set(values))
        steps = [b - a for a, b in zip(distinct, distinct[1:])]
        out(f'  {key:9} validi {len(values)}/{sampled}'
            + (f' | distinti {len(distinct)} | min {distinct[0]:g} max {distinct[-1]:g} | passo minimo {min(steps):g}' if len(distinct) > 1 else ''))
    with_percent = [t for t in all_trips if t['s']['percent']]
    if with_percent:
        out(f'  % disponibile dal viaggio del {when(with_percent[0]["t0"])} ({len(with_percent)} viaggi su {len(all_trips)})')

    gaps = []
    for a, b in zip(all_trips, all_trips[1:]):
        if a['dev'] == b['dev'] and a['s']['litres'] and b['s']['litres']:
            gaps.append((a, b, b['s']['litres'][0] - a['s']['litres'][-1]))
    refuels = [g for g in gaps if g[2] >= REFUEL_JUMP_L]
    out(f'\nTra viaggi consecutivi: {len(gaps)} confronti, rifornimenti probabili (salita >= {REFUEL_JUMP_L:g} L): {len(refuels)}')
    for a, b, jump in refuels[-8:]:
        out(f'  {when(a["t1"])} > {when(b["t0"])}: +{jump:.1f} L ({a["s"]["litres"][-1]:.1f} > {b["s"]["litres"][0]:.1f} L)')
    drift = [abs(g[2]) for g in gaps if g[2] < REFUEL_JUMP_L]
    if drift:
        out(f'  variazione a motore spento senza rifornimento: mediana {statistics.median(drift):.2f} L (rumore del galleggiante)')

    pairs = [(l, p) for t in all_trips for l, p in zip(t['s']['litres'], t['s']['percent'])]
    if pairs:
        diff = statistics.mean(abs(p - l / TANK_L * 100) for l, p in pairs)
        out(f'\nCoerenza litri e %: differenza media {diff:.1f} punti % (serbatoio {TANK_L:g} L, {len(pairs)} coppie)')
    implied = [r / l for t in all_trips for l, r in zip(t['s']['litres'], t['s']['range_km']) if l >= 5]
    if implied:
        out(f'Autonomia dell\'auto / litri: mediana {statistics.median(implied):.1f} km per litro '
            f'(= {100 / statistics.median(implied):.1f} L/100 km impliciti), min {min(implied):.1f}, max {max(implied):.1f}')
    return all_trips


if __name__ == '__main__':
    audit(sys.argv[1] if len(sys.argv) > 1 else '/data/telemetry.sqlite3', int(sys.argv[2]) if len(sys.argv) > 2 else 30)
