"""Accumulatore del viaggio: modalita' di guida NORMAL / SPORT / ECO (WI-168, ADR-0153).

0x56E DRIVER_SELECTED_DRIVE_MODE: DBC little endian, start 14, 2 bit = byte 1, bit 6-7 (PSA-RE CMM_DYNAMIC_MODE_SETPOINT, 2.7-2.6). Etichette
confermate dall'utente (ADR-0062): 0 NORMAL, 1 SPORT, 2 ECO; il codice 3 non e' definito e non entra nei conteggi.
Per modalita': `seconds` (tempo osservato), `km` e `liters` (stima del modello utente: sample.fuel_l_h) sugli STESSI intervalli, cosi' che
litri/100 km abbia un senso, e `compared_seconds` (la durata di quegli intervalli). Un intervallo appartiene alla modalita' del campione
che lo apre; sopra i 2 s e' un buco e non conta.
"""
import statistics

NAME = 'drive_mode'
VERSION = 'drive_mode-1.0.0'
CAN_IDS = (0x56E,)
MODES = {0: 'NORMAL', 1: 'SPORT', 2: 'ECO'}   # backend.ingest.vehicle_signal_extensions.DRIVE_MODE_CHOICES
GAP_S = 2.
MIN_KM = 0.3          # sotto questa distanza per modalita' i litri/100 km non si calcolano
MIN_SECONDS = 60.


def mode_of(payload):
    """Nome della modalita' dal payload grezzo 0x56E (>= 2 byte); None se manca o il codice non e' definito."""
    return None if payload is None else MODES.get((payload[1] >> 6) & 3)


class Accumulator:
    def __init__(self):
        self.modes = {n: {'seconds': 0., 'km': 0., 'liters': 0., 'compared_seconds': 0.} for n in MODES.values()}
        self.changes = 0
        self.seen = False
        self.new_scope()

    def new_scope(self):
        self.prev = None   # (t_us, modo, km/h, l/h)
        self.last_mode = getattr(self, 'last_mode', None)

    def add(self, sample):
        mode = mode_of(sample.frame(0x56E, 2))
        speed, rate = sample.speed_kmh, sample.fuel_l_h
        prev = self.prev
        if prev is not None:
            dt = (sample.t_us - prev[0]) / 1e6
            if 0 < dt <= GAP_S and prev[1] is not None:
                m = self.modes[prev[1]]
                m['seconds'] += dt
                if rate is not None and prev[3] is not None and speed is not None and prev[2] is not None:
                    m['liters'] += prev[3] * dt / 3600
                    m['km'] += (speed + prev[2]) * .5 * dt / 3600
                    m['compared_seconds'] += dt
        if mode is not None:
            self.seen = True
            if self.last_mode is not None and mode != self.last_mode:
                self.changes += 1
            self.last_mode = mode
        self.prev = (sample.t_us, mode, speed, rate)

    def result(self):
        if not self.seen:
            return None
        total = sum(m['seconds'] for m in self.modes.values())
        return {'status': 'ok', 'observed_seconds': round(total, 1), 'changes': self.changes,
                'modes': {n: {k: round(v, 3 if k in ('km', 'liters') else 1) for k, v in m.items()}
                          for n, m in self.modes.items() if m['seconds'] > 0},
                'fuel_model': 'estimated'}


def l_per_100(km, liters):
    return round(liters / km * 100, 2) if km >= MIN_KM and liters > 0 else None


def aggregate(digests, from_ms, to_ms):
    """Tempo, distanza e consumo medio per modalita' sui viaggi del periodo [from_ms, to_ms) (dai riassunti, nessun accesso al bus).
    Il consumo e' la stima del modello utente, non validata fisicamente; litri/100 km solo con almeno MIN_KM e MIN_SECONDS per modalita'."""
    totals = {n: {'seconds': 0., 'km': 0., 'liters': 0., 'compared_seconds': 0., 'trips': 0, 'per_trip': []} for n in MODES.values()}
    trips = 0
    for d in digests:
        start = d.get('start_ms')
        sig = (d.get('signals') or {}).get(NAME)
        if start is None or not from_ms <= start < to_ms or not isinstance(sig, dict) or sig.get('status') != 'ok':
            continue
        trips += 1
        for name, m in (sig.get('modes') or {}).items():
            t = totals.get(name)
            if t is None:
                continue
            for k in ('seconds', 'km', 'liters', 'compared_seconds'):
                t[k] += m.get(k) or 0
            t['trips'] += 1
            value = l_per_100(m.get('km') or 0, m.get('liters') or 0)
            if value is not None and (m.get('compared_seconds') or 0) >= MIN_SECONDS:
                t['per_trip'].append(value)
    seconds = sum(t['seconds'] for t in totals.values())
    out = []
    for name, t in totals.items():
        if t['seconds'] <= 0:
            continue
        enough = t['compared_seconds'] >= MIN_SECONDS
        out.append({'mode': name, 'seconds': round(t['seconds']), 'share': round(t['seconds'] / seconds, 3) if seconds else None,
                    'km': round(t['km'], 1), 'liters': round(t['liters'], 2), 'trips': t['trips'],
                    'l_per_100km': l_per_100(t['km'], t['liters']) if enough else None,
                    'median_trip_l_per_100km': round(statistics.median(t['per_trip']), 2) if t['per_trip'] else None})
    return {'trips': trips, 'observed_seconds': round(seconds), 'modes': out, 'fuel_model': 'estimated'}
