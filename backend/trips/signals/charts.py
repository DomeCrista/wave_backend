"""Accumulatore del viaggio: serie per la scheda «Grafici» (GUI-100, WI-177, ADR-0162).

Raccoglie nella stessa passata della panoramica i valori che la scheda disegna, sull'orologio del Replay (`Sample.t_ms`), così un punto
del grafico apre il Replay a quel secondo. Tutto sotto `series`: resta nella panoramica salvata, non entra nel riassunto né va a Gemini,
e l'API lo toglie da `/overview` e lo serve da `/charts` (la pagina Riepilogo non lo scarica).

Uscita (bounded):
- `t` inizio di ogni intervallo in ms (al massimo `MAX_BUCKETS`, larghezza `bucket_ms` >= 1 s), `km` distanza a fine intervallo;
- `lanes[nome] = [media, minimo, massimo]` per intervallo, `null` dove non c'è nulla di registrato (assente non è zero);
- `cats` (marcia, modalità, limite): valore più frequente nell'intervallo; `flags` (ESP, ABS, Stop&Start): frazione di tempo attivo;
- `samples`: al più `MAX_SAMPLES` campioni grezzi a passo regolare (velocità, giri, coppia, l/h, pedale, marcia, freno, accelerazione)
  per dispersioni e distribuzioni, senza la media che mescolerebbe due marce;
- `gaps`: buchi di registrazione (> 2 s fra due acquisizioni) sull'orologio del Replay.

Decodifiche: core e accumulatori esistenti (freno ADR-0142, sterzo/accelerazione WI-165, clima WI-164, limiti WI-173); in più dal DBC
0x208 P002 pedale (0,5 %) e P003 coppia (3 Nm, -150), 0x348 P152 marcia rilevata (1-7, altro = nessuna), 0x612 INFO_NIV_CARB (0,5 L).
Nessuna posizione esce da qui.
"""
from backend.driving.brake_usage import pressure_bar
from backend.trips.speed_limit import decode_5f2
from .climate import ambient_c, decode_cabin, pressure_kpa
from .drive_mode import mode_of
from .elevation import _good_fix
from .grip import flags as grip_flags
from .tyres import accel_ms2, steering_deg

NAME = 'charts'
VERSION = 'charts-1.0.0'
CAN_IDS = (0x208, 0x348, 0x3CD, 0x38D, 0x305, 0x5B2, 0x3CE, 0x56E, 0x34D, 0x50D, 0x572, 0x5F2, 0x612)

MAX_BUCKETS = 600
MIN_BUCKET_MS = 1000
MAX_SAMPLES = 3000
MAX_ROWS = 40000          # oltre (viaggi di più di 11 ore a 1 Hz) si tiene un campione ogni due, poi ogni quattro...
MAX_GAPS = 400
GAP_MS = 2000
# corsie numeriche: (nome, cifre decimali)
LANES = (('speed', 1), ('rpm', 0), ('fuel', 2), ('pedal', 1), ('torque', 0), ('brake', 1), ('accel', 2), ('steer', 1),
         ('ambient', 1), ('evap', 1), ('intake', 1), ('blower', 1), ('refrigerant', 0), ('altitude', 1), ('tank', 1))
CATS = ('gear', 'mode', 'limit')
FLAGS = ('esp', 'tcs', 'abs', 'stt')
SAMPLE_KEYS = ('speed', 'rpm', 'torque', 'fuel', 'pedal', 'gear', 'brake', 'accel')
_LANE_INDEX = {name: i for i, (name, _) in enumerate(LANES)}
_SAMPLE_LANES = tuple(_LANE_INDEX.get(k) for k in SAMPLE_KEYS)


def pedal_pct(engine):
    """0x208 P002_Com_rAPP: posizione del pedale calcolata dalla centralina (byte 3, 0,5 %)."""
    if engine is None or len(engine) < 4:
        return None
    value = engine[3] * .5
    return value if value <= 100 else None


def torque_nm(engine):
    """0x208 P003_Com_trqActOut: coppia effettiva (byte 2, 3 Nm, -150). Il modello di consumo usa il byte grezzo, qui la scala del DBC."""
    if engine is None or len(engine) < 3:
        return None
    return engine[2] * 3 - 150


def gear_of(data):
    """0x348 P152_Gearbx_stGear (bit 4-7 del byte 0): marcia rilevata dal rapporto giri/velocità; 0 e codici alti = nessuna."""
    if data is None or len(data) < 1:
        return None
    gear = (data[0] >> 4) & 0xF
    return gear if 1 <= gear <= 7 else None


def tank_l(data):
    """0x612 INFO_NIV_CARB (byte 3, 0,5 L): litri nel serbatoio dal galleggiante."""
    if data is None or len(data) < 4:
        return None
    return data[3] * .5


def _limit(cache):
    """Limite letto dalla telecamera e tenuto fino al cartello successivo (la 0x5F2 arriva solo quando cambia): km/h, 0 = fine limite, None = nulla."""
    held = cache.get(0x5F2) if cache else None
    f = decode_5f2(held[1]) if held else None
    if not f:
        return None
    return f['limit_kmh'] if f['state'] == 'limit' else 0 if f['state'] == 'end' else None


class Accumulator:
    def __init__(self):
        self.rows = []        # (t_ms, valori delle corsie, categorie, bandiere)
        self.stride = 1
        self.skip = 0
        self.km = 0.
        self.kms = []
        self.gaps = []
        self.prev = None      # (t_ms, km/h) dell'acquisizione precedente nello stesso segmento
        self.last_t = None

    def new_scope(self):
        self.prev = None

    def add(self, sample):
        t = sample.t_ms
        if t is None:
            return
        if self.last_t is not None and t - self.last_t > GAP_MS and len(self.gaps) < MAX_GAPS:
            self.gaps.append([round(self.last_t), round(t)])
        prev = self.prev
        if prev is not None and sample.speed_kmh is not None and prev[1] is not None and 0 < t - prev[0] <= GAP_MS:
            self.km += (sample.speed_kmh + prev[1]) * .5 * (t - prev[0]) / 3.6e6
        self.prev = (t, sample.speed_kmh)
        self.last_t = t if self.last_t is None else max(self.last_t, t)
        self.skip += 1
        if self.skip < self.stride:
            return
        self.skip = 0
        frame = sample.frame
        engine = frame(0x208, 3)
        up, probe, blower = decode_cabin(frame(0x3CE, 8))
        altitude = None
        for e in sample.envelopes or ():
            gps = getattr(e, 'gps', None)
            if gps is not None and _good_fix(gps):
                altitude = gps.altitude_m
        stt = frame(0x572, 1)
        grip = grip_flags(frame(0x34D, 7), frame(0x50D, 1))
        lanes = (sample.speed_kmh, sample.rpm, sample.fuel_l_h, pedal_pct(engine), torque_nm(engine), pressure_bar(frame(0x3CD, 7)),
                 accel_ms2(frame(0x38D, 5)), steering_deg(frame(0x305, 2)), ambient_c(frame(0x5B2, 3)), probe, up, blower,
                 pressure_kpa(frame(0x348, 3)), altitude, tank_l(frame(0x612, 4)))
        cats = (gear_of(frame(0x348, 1)), mode_of(frame(0x56E, 2)), _limit(sample.cache))
        flags = (None if grip is None else 'esp' in grip, None if grip is None else 'tcs' in grip, None if grip is None else 'abs' in grip,
                 None if stt is None else (stt[0] >> 2) & 3 == 3)
        self.rows.append((t, lanes, cats, flags))
        self.kms.append(self.km)
        if len(self.rows) >= MAX_ROWS:
            self.rows = self.rows[::2]
            self.kms = self.kms[::2]
            self.stride *= 2

    def result(self):
        rows = self.rows
        if len(rows) < 2:
            return None
        order = sorted(range(len(rows)), key=lambda i: rows[i][0])
        start, end = rows[order[0]][0], rows[order[-1]][0]
        span = max(end - start, 1)
        width = max(MIN_BUCKET_MS, -(-span // MAX_BUCKETS))
        width = int(-(-width // 1000) * 1000)     # secondi interi: etichette e salti al Replay puliti
        base = int(start // 1000 * 1000)
        n = min(MAX_BUCKETS + 1, int((end - base) // width) + 1)
        sums = [[0.] * n for _ in LANES]
        cnts = [[0] * n for _ in LANES]
        los = [[None] * n for _ in LANES]
        his = [[None] * n for _ in LANES]
        votes = [[None] * n for _ in CATS]
        flag_on = [[0] * n for _ in FLAGS]
        flag_n = [[0] * n for _ in FLAGS]
        km = [None] * n
        for i in order:
            t, lanes, cats, flags = rows[i]
            b = min(n - 1, int((t - base) // width))
            km[b] = self.kms[i]
            for k, v in enumerate(lanes):
                if v is None:
                    continue
                sums[k][b] += v
                cnts[k][b] += 1
                if los[k][b] is None or v < los[k][b]:
                    los[k][b] = v
                if his[k][b] is None or v > his[k][b]:
                    his[k][b] = v
            for k, v in enumerate(cats):
                if v is None:
                    continue
                box = votes[k][b]
                if box is None:
                    box = votes[k][b] = {}
                box[v] = box.get(v, 0) + 1
            for k, v in enumerate(flags):
                if v is None:
                    continue
                flag_n[k][b] += 1
                if v:
                    flag_on[k][b] += 1
        last = 0.
        for b in range(n):      # distanza a fine intervallo: un intervallo vuoto tiene quella di prima
            if km[b] is None:
                km[b] = last
            last = km[b]
        out_lanes = {}
        for k, (name, digits) in enumerate(LANES):
            if not any(cnts[k]):
                continue
            out_lanes[name] = [[round(sums[k][b] / cnts[k][b], digits) if cnts[k][b] else None for b in range(n)],
                               [None if los[k][b] is None else round(los[k][b], digits) for b in range(n)],
                               [None if his[k][b] is None else round(his[k][b], digits) for b in range(n)]]
        out_cats = {}
        for k, name in enumerate(CATS):
            column = [max(box.items(), key=lambda kv: kv[1])[0] if box else None for box in votes[k]]
            if any(v is not None for v in column):
                out_cats[name] = column
        out_flags = {}
        for k, name in enumerate(FLAGS):
            if any(flag_n[k]):
                out_flags[name] = [round(flag_on[k][b] / flag_n[k][b], 2) if flag_n[k][b] else None for b in range(n)]
        step = max(1, -(-len(order) // MAX_SAMPLES))
        picks = []
        for i in order[::step]:
            t, lanes, cats, _ = rows[i]
            row = [round(t)]
            for key, lane in zip(SAMPLE_KEYS, _SAMPLE_LANES):
                v = cats[0] if key == 'gear' else lanes[lane]
                row.append(None if v is None else round(v, 2))
            picks.append(row)
        return {'status': 'ok',
                'series': {'version': VERSION, 'bucket_ms': width, 't': [base + b * width for b in range(n)],
                           'km': [round(v, 3) for v in km], 'lanes': out_lanes, 'cats': out_cats, 'flags': out_flags,
                           'samples': {'keys': ['t_ms', *SAMPLE_KEYS], 'rows': picks}, 'gaps': self.gaps,
                           'start_ms': round(start), 'end_ms': round(end)}}
