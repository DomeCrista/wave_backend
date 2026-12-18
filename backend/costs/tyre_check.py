"""Pressione gomme indiretta, sperimentale: taratura, deviazione per ruota e stato «da verificare» (WI-166, ADR-0152).

Ogni viaggio porta nel suo riassunto (`signals.tyres`, accumulatore `backend/trips/signals/tyres.py`) gli impulsi delle quattro
ruote nei tratti puliti. L'utente preme «Ho controllato le gomme»: la base diventa il rapporto fra le ruote dei km puliti
successivi (impulsi sommati, almeno `BASE_KM`). Poi, viaggio per viaggio, la deviazione di ogni ruota dalla base:
- FL = Δ(sinistra/destra anteriore), FR = −Δ(sinistra/destra anteriore), RL e RR lo stesso sull'asse posteriore (+ = gira più
  veloce = raggio minore = forse sgonfia); la diagonale (FL+RR)/(FR+RL) deve spostarsi nello stesso verso.
- Il rapporto anteriore/posteriore cambia con la velocità (trazione anteriore): solo informativo, mai un avviso.
Stato «da verificare» solo se la stessa ruota supera la soglia in `CONSECUTIVE` viaggi consecutivi con abbastanza km puliti;
mai da un viaggio solo. Soglie scelte sulla ripetibilità misurata (ADR-0152), da validare sull'auto [V].
"""
import logging
import time

from backend.notify.telegram import next_path
from backend.trips.signals.tyres import WHEELS, ratios, uncertainty_ppt

log = logging.getLogger('wave.tyres')

BASE_KM = 50.0          # km puliti dopo la taratura per fissare la base
MIN_TRIP_KM = 5.0       # km puliti perché un viaggio conti (sotto il rumore sale oltre 0,4 ‰)
THRESHOLD_PPT = 1.5     # deviazione di una ruota sul suo asse: ~4-5 volte la dispersione fra viaggi (0,26-0,38 ‰)
DIAGONAL_PPT = 0.5      # la diagonale deve confermare il verso: ~4 volte la sua dispersione (0,13 ‰)
CONSECUTIVE = 3         # viaggi consecutivi oltre soglia per lo stato «da verificare»
STRONG_PPT = 2.0        # scarto netto (~7 volte la dispersione): bastano 2 viaggi (caso reale del 27/11/2026: 2,1 ‰ in 2 viaggi, 39 km)
FAST_KM = 30.0          # oppure 2 viaggi con almeno 30 km puliti insieme e l'usuale soglia di 1,5 ‰
FAST_TRIPS = 2
RECENT_TRIPS = 10
ENSURE_LIMIT = 2        # riassunti mancanti costruiti per richiesta (il primo calcolo non deve bloccare il server)
WHEEL_LABEL = {'FL': 'Anteriore sinistra', 'FR': 'Anteriore destra', 'RL': 'Posteriore sinistra', 'RR': 'Posteriore destra'}
# ruota -> (rapporto del suo asse, segno), verso atteso della diagonale
AXLE = {'FL': ('left_right_front_ppt', 1), 'FR': ('left_right_front_ppt', -1), 'RL': ('left_right_rear_ppt', 1), 'RR': ('left_right_rear_ppt', -1)}
DIAGONAL_SIGN = {'FL': 1, 'RR': 1, 'FR': -1, 'RL': -1}

SCHEMA = """
CREATE TABLE IF NOT EXISTS tyre_calibrations (
    id INTEGER PRIMARY KEY, device_id TEXT NOT NULL, created_at_ms INTEGER NOT NULL, odometer_km REAL, note TEXT NOT NULL DEFAULT '');
CREATE INDEX IF NOT EXISTS tyre_calibrations_device ON tyre_calibrations(device_id, created_at_ms);
"""


def now_ms():
    return time.time_ns() // 1_000_000


def pooled(trips):
    """Impulsi sommati di più viaggi (media pesata sui km, non media dei rapporti)."""
    total = [0, 0, 0, 0]
    for t in trips:
        for i, p in enumerate(t['pulses']):
            total[i] += p
    return total


def wheel_deltas(current, base):
    """Deviazione di ogni ruota dalla base (‰) e spostamento della diagonale, da due dict di `ratios`."""
    deltas = {w: round(sign * (current[key] - base[key]), 2) for w, (key, sign) in AXLE.items()}
    return deltas, round(current['diagonal_ppt'] - base['diagonal_ppt'], 2)


def flagged(deltas, diagonal):
    """Ruote oltre soglia con la diagonale nel verso giusto (una gomma sgonfia gira più veloce)."""
    return [w for w in WHEELS if deltas[w] >= THRESHOLD_PPT and DIAGONAL_SIGN[w] * diagonal >= DIAGONAL_PPT]


def evaluate(trips, calibration):
    """Stato dai viaggi (ordinati per partenza) con `signals.tyres`. Funzione pura: niente database."""
    out = {'experimental': True, 'state': 'not_calibrated', 'calibration': None, 'wheels': None, 'flagged_wheel': None,
           'thresholds': {'base_km': BASE_KM, 'min_trip_km': MIN_TRIP_KM, 'wheel_ppt': THRESHOLD_PPT,
                          'diagonal_ppt': DIAGONAL_PPT, 'consecutive_trips': CONSECUTIVE,
                          'strong_ppt': STRONG_PPT, 'fast_km': FAST_KM, 'fast_trips': FAST_TRIPS}}
    rows = []
    for t in trips:
        rows.append({'trip_id': t['trip_id'], 'start_ms': t['start_ms'], 'status': t['status'], 'clean_km': t['clean_km'],
                     'speed_mean_kmh': t.get('speed_mean_kmh'), 'uncertainty_ppt': t.get('uncertainty_ppt'),
                     'ratios': ratios(t['pulses']) if t['status'] == 'measured' else None,
                     'eligible': t['status'] == 'measured' and t['clean_km'] >= MIN_TRIP_KM, 'phase': 'before',
                     'deltas': None, 'diagonal_delta': None, 'flagged': []})
    usable = {r['trip_id']: t for r, t in zip(rows, trips)}
    if calibration is None:
        out['trips'] = rows[-RECENT_TRIPS:][::-1]
        return out
    after = [r for r in rows if r['start_ms'] >= calibration['created_at_ms']]
    base_rows, km = [], 0.0
    for r in after:
        if km >= BASE_KM:
            break
        if r['eligible']:
            base_rows.append(r)
            km += r['clean_km']
            r['phase'] = 'base'
    complete = km >= BASE_KM
    base = ratios(pooled([usable[r['trip_id']] for r in base_rows])) if base_rows else None
    out['calibration'] = {**calibration, 'base_km': round(km, 1), 'base_trips': len(base_rows), 'complete': complete,
                          'base_ratios': base, 'base_uncertainty_ppt': uncertainty_ppt(km)}
    if not complete:
        out['state'] = 'calibrating'
        out['trips'] = rows[-RECENT_TRIPS:][::-1]
        return out
    last_base = base_rows[-1]['start_ms']
    checked = [r for r in after if r['eligible'] and r['start_ms'] > last_base and r['phase'] != 'base']
    for r in checked:
        r['phase'] = 'check'
        r['deltas'], r['diagonal_delta'] = wheel_deltas(r['ratios'], base)
        r['flagged'] = flagged(r['deltas'], r['diagonal_delta'])
    out['state'] = 'ok' if checked else 'waiting'
    recent = checked[-CONSECUTIVE:]
    if recent:
        current = ratios(pooled([usable[r['trip_id']] for r in recent]))
        deltas, diagonal = wheel_deltas(current, base)
        recent_km = sum(r['clean_km'] for r in recent)
        spread = ((uncertainty_ppt(recent_km) or 0) ** 2 + (uncertainty_ppt(km) or 0) ** 2) ** 0.5
        reliability = 'alta' if recent_km >= 30 else 'media' if recent_km >= 15 else 'bassa'
        out['wheels'] = [{'position': w, 'label': WHEEL_LABEL[w], 'deviation_ppt': deltas[w], 'uncertainty_ppt': round(spread, 2),
                          'reliability': reliability, 'flagged_trips': sum(1 for r in recent if w in r['flagged'])} for w in WHEELS]
        out['recent'] = {'trips': len(recent), 'clean_km': round(recent_km, 1), 'diagonal_delta_ppt': diagonal}
        common, trips_needed = set(), CONSECUTIVE
        if len(recent) == CONSECUTIVE:
            common = set(recent[0]['flagged']).intersection(*(r['flagged'] for r in recent[1:]))
        if not common and len(checked) >= FAST_TRIPS:
            # scarto netto: due viaggi bastano se insieme superano STRONG_PPT, o la soglia usuale con FAST_KM puliti
            last = checked[-FAST_TRIPS:]
            fast = set(last[0]['flagged']).intersection(*(r['flagged'] for r in last[1:]))
            fast_deltas, _ = wheel_deltas(ratios(pooled([usable[r['trip_id']] for r in last])), base)
            fast_km = sum(r['clean_km'] for r in last)
            common = {w for w in fast if fast_deltas[w] >= STRONG_PPT or (fast_km >= FAST_KM and fast_deltas[w] >= THRESHOLD_PPT)}
            trips_needed = FAST_TRIPS
            if common:
                deltas = fast_deltas
        if common:
            wheel = max(common, key=lambda w: deltas[w])
            streak = len(checked)
            while streak > 0 and wheel in checked[streak - 1]['flagged']:
                streak -= 1
            out.update(state='check', flagged_wheel=wheel, streak_start_trip=checked[streak]['trip_id'], flagged_trips=trips_needed)
    out['trips'] = rows[-RECENT_TRIPS:][::-1]
    return out


class TyreCheckService:
    def __init__(self, storage, digests, maintenance=None, clock=now_ms):
        self.storage, self.digests, self.maintenance, self._clock = storage, digests, maintenance, clock
        self.events = None   # SystemEvents, impostato dal servizio
        with storage._lock:
            ready = storage.connection.execute("SELECT 1 FROM sqlite_master WHERE name='tyre_calibrations'").fetchone()
        if not ready:
            with storage._lock, storage.connection:
                storage.connection.executescript(SCHEMA)

    def calibrations(self, device, limit=5):
        with self.storage.reader() as c:
            rows = c.execute('SELECT id,created_at_ms,odometer_km,note FROM tyre_calibrations WHERE device_id=? ORDER BY created_at_ms DESC,id DESC LIMIT ?',
                             (device, limit)).fetchall()
        return [dict(r) for r in rows]

    def _trips(self, device):
        items = []
        for d in self.digests.digests(device):
            t = (d.get('signals') or {}).get('tyres')
            if isinstance(t, dict) and t.get('status') in ('measured', 'insufficient') and isinstance(t.get('pulses'), list):
                items.append({**t, 'trip_id': d['trip_id'], 'start_ms': d['start_ms']})
        return items

    def status(self, device, build=ENSURE_LIMIT):
        missing = self.digests.ensure(device, build)
        history = self.calibrations(device)
        out = evaluate(self._trips(device), history[0] if history else None)
        out.update(device_id=device, calibrations=history, pending_trips=missing)
        return out

    def calibrate(self, device, data=None):
        note = (data or {}).get('note') or ''
        if not isinstance(note, str) or len(note) > 200:
            raise ValueError('note must be a text up to 200 characters')
        km = None
        if self.maintenance is not None:
            try:
                km = self.maintenance.odometer(device)['km']
            except Exception:  # noqa: BLE001 - la taratura vale anche senza odometro
                log.exception('odometer unavailable for the tyre calibration')
        with self.storage._lock, self.storage.connection:
            self.storage.connection.execute('INSERT INTO tyre_calibrations(device_id,created_at_ms,odometer_km,note) VALUES(?,?,?,?)',
                                            (device, self._clock(), km, note))
        return self.status(device, 0)

    def check(self, device):
        """Notifica (tipo `tyres_check`, spento di default) una volta per taratura, ruota e serie di viaggi. Ritorna 0 o 1."""
        if self.events is None:
            return 0
        state = self.status(device, 0)
        if state['state'] != 'check':
            return 0
        wheel = state['flagged_wheel']
        key = f"{device}:{state['calibration']['id']}:{wheel}:{state['streak_start_trip']}"
        if self.events._seen('tyres_check', key):
            return 0
        dev = next(w for w in state['wheels'] if w['position'] == wheel)['deviation_ppt']
        links = self.events.config.links(next_path('spese/maint')) if hasattr(self.events.config, 'links') else []
        message = (f"{WHEEL_LABEL[wheel]}: gira {str(dev).replace('.', ',')} ‰ più veloce del solito in {state['flagged_trips']} viaggi di fila. "
                   'Stima sperimentale: controlla la pressione al prossimo distributore.')
        self.events.emit('tyres_check', key, '\n'.join([message, *links]), device, self._clock(), title='Gomme da verificare (sperimentale)')
        return 1
