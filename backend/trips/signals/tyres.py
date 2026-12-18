"""Accumulatore del viaggio: pressione gomme indiretta, sperimentale (WI-166, ADR-0152).

Come i TPMS indiretti: una gomma sgonfia ha un raggio di rotolamento minore e, a parità di strada, gira più veloce delle altre.
Si sommano gli impulsi delle quattro ruote solo nei tratti «puliti» (rettilineo, velocità costante, niente freno) e si
confrontano le ruote fra loro in parti per mille (‰): sinistra/destra per asse e diagonale, come i sistemi DDS. La taratura e gli avvisi stanno in `backend/costs/tyre_check.py`.

Fonte: `0x40D` WHEEL_SPEED_RAW_2 (fuori DBC, PSA-RE `HS.IS/40D.yml`): quattro contatori a 14 bit (~48 impulsi per giro,
~25 impulsi/m sulla 208, un giro del contatore ogni ~650 m) e un bit di guasto per ruota. Bit contati da 1 in PSA-RE; qui
come indice dal bit più significativo del payload (big-endian): guasto 0/15/30/45, contatori da 1/16/31/46, 14 bit ciascuno.
Verificati sui byte reali della copia di analisi (ruote coerenti fra loro e con la velocità di `0x30D`, giro 16383 → 0).
`0x2ED` (11 bit, 96 impulsi/giro) gira ogni ~40 m: con un campione al secondo sopra ~140 km/h la differenza è ambigua, non si usa.
`0x30D`/`0x44D` danno velocità istantanee (un campione al secondo), non integrali: non bastano per il ‰.
"""
from backend.driving.brake_usage import pressure_bar

NAME = 'tyres'
VERSION = 'tyres-1.0.0'
CAN_IDS = (0x40D, 0x305, 0x38D, 0x3CD)

WHEELS = ('FL', 'FR', 'RL', 'RR')
COUNTER_START = (1, 16, 31, 46)   # indice dal bit più significativo, 14 bit ciascuno
FAULT_BITS = (0, 15, 30, 45)
COUNTER_MODULO = 1 << 14
SPEED_RANGE_KMH = (30.0, 150.0)
STEER_MAX_DEG = 3.0               # 0x305 STEERING_ALT.ANGLE: ~0,6 ‰ di differenza sinistra/destra per grado
STEER_LIMIT_DEG = 780             # PSA-RE: oltre è un valore non valido (0x7FFF)
ACCEL_MAX_MS2 = 0.6               # 0x38D ACCEL_LONGI_ROUES: niente trazione forte né rallentamenti
BRAKE_MAX_BAR = 2.0               # 0x3CD pressione del pedale (brake_usage.pressure_bar)
MIN_DT_S, MAX_GAP_S = 0.2, 2.0    # oltre 2 s è un buco (ADR-0142): nessuna differenza attraverso il buco
SPREAD_MAX = 0.03                 # una ruota a più del 3 % dalle altre: pattinamento o lettura sbagliata, intervallo scartato
MIN_KM = 0.5                      # sotto: «insufficiente», nessun rapporto
NOISE_PPT_KM, NOISE_FLOOR_PPT = 0.9, 0.2   # incertezza stimata di un viaggio: 0,9/√km, mai sotto 0,2 ‰ (misurata sulla copia)


def counters(data):
    """I quattro contatori (FL, FR, RL, RR) di un payload `0x40D`, o None (mancante, corto, bit di guasto)."""
    if data is None or len(data) < 8:
        return None
    value = int.from_bytes(data[:8], 'big')
    if any(value >> (63 - bit) & 1 for bit in FAULT_BITS):
        return None
    return tuple(value >> (50 - start) & 0x3FFF for start in COUNTER_START)


def steering_deg(data):
    """Angolo volante di `0x305` (gradi, 0,1 °/bit con segno), o None."""
    if data is None or len(data) < 2:
        return None
    raw = int.from_bytes(data[:2], 'big', signed=True)
    if raw == 0x7FFF or abs(raw) > STEER_LIMIT_DEG * 10:
        return None
    return raw / 10


def accel_ms2(data):
    """Accelerazione longitudinale di `0x38D` byte 4 (0,08 m/s² per bit, -14), o None."""
    if data is None or len(data) < 5:
        return None
    value = data[4] * 0.08 - 14
    return value if value <= 6.32 else None


def clean(speed_kmh, steering, accel, brake_bar):
    """True quando il campione è utile al confronto delle ruote: rettilineo, velocità costante, niente freno."""
    return (speed_kmh is not None and SPEED_RANGE_KMH[0] <= speed_kmh <= SPEED_RANGE_KMH[1]
            and steering is not None and abs(steering) <= STEER_MAX_DEG
            and accel is not None and abs(accel) <= ACCEL_MAX_MS2
            and brake_bar is not None and brake_bar <= BRAKE_MAX_BAR)


def ratios(pulses):
    """Rapporti in ‰ da impulsi sommati (FL, FR, RL, RR), +1 ‰ = il primo termine gira lo 0,1 % più veloce:
    sinistra/destra per asse, diagonale (FL+RR)/(FR+RL) e anteriore/posteriore. None se mancano impulsi.
    Sinistra/destra e diagonale non risentono della trazione (anteriore); anteriore/posteriore sì (cresce con la velocità):
    è solo informativo."""
    if not pulses or len(pulses) != 4 or min(pulses) <= 0:
        return None
    fl, fr, rl, rr = pulses
    return {'left_right_front_ppt': round((fl / fr - 1) * 1000, 3), 'left_right_rear_ppt': round((rl / rr - 1) * 1000, 3),
            'diagonal_ppt': round(((fl + rr) / (fr + rl) - 1) * 1000, 3),
            'front_rear_ppt': round(((fl + fr) / (rl + rr) - 1) * 1000, 3)}


def uncertainty_ppt(km):
    return round(max(NOISE_FLOOR_PPT, NOISE_PPT_KM / km ** 0.5), 2) if km and km > 0 else None


class Accumulator:
    def __init__(self):
        self.sums = [0, 0, 0, 0]
        self.km = self.seconds = 0.0
        self.intervals = 0
        self.seen = False
        self.prev = None   # (acquired_us, payload, pulito, velocità) dell'ultimo 0x40D

    def new_scope(self):
        self.prev = None

    def add(self, sample):
        item = sample.cache.get(0x40D)
        if item is None or (self.prev is not None and item[0] == self.prev[0]):
            return   # 0x40D si ritrasmette solo quando cambia: stesso frame, niente di nuovo
        acquired, data = item
        prev, speed = self.prev, sample.speed_kmh
        self.seen = True
        # Prima la velocità (gratis), poi gli altri frame: la maggior parte dei campioni si scarta senza decodificare nulla.
        frame = sample.frame
        ok = (speed is not None and SPEED_RANGE_KMH[0] <= speed <= SPEED_RANGE_KMH[1]
              and clean(speed, steering_deg(frame(0x305, 2)), accel_ms2(frame(0x38D, 5)), pressure_bar(frame(0x3CD, 7))))
        self.prev = (acquired, data, ok, speed)
        if not (ok and prev is not None and prev[2]):
            return
        dt = (acquired - prev[0]) / 1e6
        if not MIN_DT_S <= dt <= MAX_GAP_S:
            return
        a, b = counters(prev[1]), counters(data)
        if a is None or b is None:
            return
        deltas = [(y - x) % COUNTER_MODULO for x, y in zip(a, b)]
        ordered = sorted(deltas)
        middle = (ordered[1] + ordered[2]) / 2
        if middle <= 0 or any(abs(d - middle) > SPREAD_MAX * middle for d in deltas):
            return
        for i, d in enumerate(deltas):
            self.sums[i] += d
        self.km += (speed + prev[3]) * 0.5 * dt / 3600
        self.seconds += dt
        self.intervals += 1

    def result(self):
        if not self.seen:
            return None
        measured = self.km >= MIN_KM
        out = {'status': 'measured' if measured else 'insufficient', 'clean_km': round(self.km, 2),
               'clean_seconds': round(self.seconds), 'intervals': self.intervals, 'pulses': list(self.sums)}
        if measured:
            out.update(ratios(self.sums) or {})
            out['uncertainty_ppt'] = uncertainty_ppt(self.km)
            out['speed_mean_kmh'] = round(self.km / self.seconds * 3600, 1) if self.seconds else None
        return out
