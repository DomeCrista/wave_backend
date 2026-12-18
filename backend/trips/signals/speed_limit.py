"""Accumulatore del viaggio: velocità rispetto al limite letto dalla telecamera (WI-173, ADR-0159).

Il limite è il byte 3 di 0x5F2 (`backend/trips/speed_limit.py`, analisi in docs/analysis/speed-limit-camera-re.md). In modalità
snapshot PARTIAL il frame arriva solo quando cambia: vale l'ultimo payload del segmento (`sample.cache`), di qualunque età.
Per campione poche operazioni sui numeri: il limite si ricava da due byte (`current_limit`) solo quando arriva un payload nuovo, nessun dict.

Regole (parametri versionati in VERSION, tarati sulla copia di produzione al 2026-12-01: con grazia 150 m e prova 400 m/+10 km/h
l'eccesso su tratti dove OSM ha un limite più alto della telecamera scende da 1971 a 646 s, quello dove OSM coincide da 6577 a 5632 s):
- tolleranza: oltre il limite solo sopra max(5 km/h, 5 %); fasce dell'eccesso come il Codice della Strada (fino a 10, 10-40, oltre 40);
- dopo un calo di limite (o il primo limite letto) i primi GRACE_M metri non contano: il tempo per rallentare dal cartello;
- limite «agganciato»: la telecamera tiene il limite più basso di una rampa o di uno svincolo finché non legge il cartello successivo.
  Dopo un calo l'eccesso resta in sospeso finché la velocità non scende almeno una volta entro CONFIRM_KMH dal limite; se entro
  PROBATION_M metri non succede, il tratto conta come «limite dubbio» (non come eccesso) fino al cambio successivo;
- limiti sotto TRUSTED_KMH (10 e 20 km/h, letti in poche zone e poi tenuti anche a 60 km/h, [V] nell'analisi): tempo noto, ma l'eccesso
  conta sempre come «limite dubbio» (sulla copia di produzione 591 s di eccesso e 63 punti critici che sarebbero stati falsi);
- limite ignoto (fine limite, telecamera non disponibile, nessun cartello letto): tempo e km a parte; frame mai arrivato = None.
Un campione al secondo: i tempi sono stime, il cambio di limite ha un errore di ±1 s.

1.1.0 (WI-176, ADR-0161): anche i punti dove il limite letto CAMBIA (nuovo limite > 0), con la direzione di marcia, sotto `points`
con `kind: 'change'` (privati come gli altri punti): servono a `backend/trips/learned_limits.py` per annunciare nella Live il limite
che c'è davanti. La direzione viene dal GPS: l'ultimo spostamento di almeno HEADING_M metri (un'ancora e due moltiplicazioni per
campione, nessun dict).
"""
import math

from backend.trips.speed_limit import current_limit

NAME = 'speed_limit'
VERSION = 'speed_limit-1.1.0'
CAN_IDS = (0x5F2,)
TOL_KMH, TOL_SHARE = 5., .05
BANDS = ('up_to_10', '10_40', 'over_40')
BAND_EDGES = (10., 40.)
GRACE_M = 150.
PROBATION_M = 400.
CONFIRM_KMH = 10.
MOVING_KMH = 3.
TRUSTED_KMH = 30
GAP_S = 2.
MAX_POINTS = 40
MAX_STORED = 400
CONFIRMED, PROBATION, DOUBTFUL = 0, 1, 2
MAX_CHANGES = 120             # punti di cambio per viaggio al massimo
HEADING_M = 20.               # spostamento minimo per la direzione di marcia
JUMP_M = 400.                 # oltre: salto del GPS, la direzione si azzera
M_PER_DEG = 111_195.


def band(excess):
    """Indice della fascia di un eccesso già oltre la tolleranza: 0 fino a +10, 1 fino a +40, 2 oltre."""
    return 0 if excess <= BAND_EDGES[0] else 1 if excess <= BAND_EDGES[1] else 2


class Accumulator:
    def __init__(self):
        self.seen = False
        self.known_s = self.known_km = self.unknown_s = self.unknown_km = 0.
        self.over_s, self.over_km = [0., 0., 0.], [0., 0., 0.]
        self.doubt_s = self.doubt_km = 0.
        self.max_excess = 0.
        self.by_limit = {}            # limite -> [secondi, km, secondi oltre]
        self.runs = []                # tratti oltre il limite: [lat, lon, limite, velocità massima, secondi]
        self.changes = []             # cambi di limite: [lat, lon, limite nuovo, direzione, limite di prima]
        self.run = None
        self.state = CONFIRMED
        self.km = 0.
        self._episode(0, False)
        self.new_scope()

    def new_scope(self):
        self._close_episode()
        self._end_run()
        self.prev_t = self.prev_v = None
        self.raw = None
        self.km = 0.                  # km percorsi nel segmento
        self.anchor = None            # (lat, lon, cos(lat)) dell'ultimo punto da cui si è misurata la direzione
        self.heading = None
        self._episode(0, False)

    def _episode(self, limit, lower):
        self.limit, self.tol = limit, max(TOL_KMH, limit * TOL_SHARE)
        self.since_km = self.km
        self.state = DOUBTFUL if 0 < limit < TRUSTED_KMH else PROBATION if lower else CONFIRMED
        self.pend_s, self.pend_km, self.pend_runs, self.pend_max = [0., 0., 0.], [0., 0., 0.], [], 0.

    def _end_run(self):
        run = self.run
        if run is not None:
            if self.state == PROBATION:
                self.pend_runs.append(run)
            elif len(self.runs) < MAX_STORED:
                self.runs.append(run)
            self.run = None

    def _move(self, pos):
        anchor = self.anchor
        if anchor is None:
            self.anchor = (pos[0], pos[1], math.cos(math.radians(pos[0])))
            return
        east, north = (pos[1] - anchor[1]) * M_PER_DEG * anchor[2], (pos[0] - anchor[0]) * M_PER_DEG
        d2 = east * east + north * north
        if d2 >= JUMP_M * JUMP_M:
            self.heading = None
        elif d2 >= HEADING_M * HEADING_M:
            self.heading = math.degrees(math.atan2(east, north)) % 360.
        else:
            return
        self.anchor = (pos[0], pos[1], math.cos(math.radians(pos[0])))

    def add(self, sample):
        t, v = sample.t_us, sample.speed_kmh
        pos = sample.position
        if pos is not None:
            self._move(pos)
        entry = sample.cache.get(0x5F2)
        if entry is not None and entry[1] is not self.raw:
            self.raw = entry[1]
            limit = current_limit(entry[1]) or 0
            self.seen = True
            if limit != self.limit:
                if limit and pos is not None and self.heading is not None and len(self.changes) < MAX_CHANGES:
                    self.changes.append((round(pos[0], 5), round(pos[1], 5), limit, round(self.heading), self.limit or None))
                self._end_run()
                self._close_episode()
                self._episode(limit, bool(limit) and (self.limit == 0 or limit < self.limit))
        if self.state == PROBATION and v is not None and v <= self.limit + CONFIRM_KMH:
            self._confirm()
        pt, pv = self.prev_t, self.prev_v
        self.prev_t, self.prev_v = t, v
        if pt is None or pv is None or v is None:
            return
        dt = (t - pt) / 1e6
        if not 0 < dt <= GAP_S:
            self._end_run()
            return
        if (pv < MOVING_KMH and v < MOVING_KMH) or not self.seen:
            return
        km = (v + pv) * .5 * dt / 3600
        self.km += km
        limit = self.limit
        if not limit:
            self.unknown_s += dt
            self.unknown_km += km
            return
        self.known_s += dt
        self.known_km += km
        row = self.by_limit.get(limit)
        if row is None:
            row = self.by_limit[limit] = [0., 0., 0.]
        row[0] += dt
        row[1] += km
        if self.state == PROBATION and (self.km - self.since_km) * 1000 >= PROBATION_M:
            self._end_run()
            self._doubt()
        excess = v - limit
        if excess <= self.tol or (self.km - self.since_km) * 1000 < GRACE_M:
            self._end_run()
            return
        if self.state == DOUBTFUL:
            self.doubt_s += dt
            self.doubt_km += km
            return
        k = band(excess)
        if self.state == PROBATION:
            self.pend_s[k] += dt
            self.pend_km[k] += km
            if excess > self.pend_max:
                self.pend_max = excess
        else:
            self.over_s[k] += dt
            self.over_km[k] += km
            row[2] += dt
            if excess > self.max_excess:
                self.max_excess = excess
        run = self.run
        if run is None:
            if pos is not None:
                self.run = [round(pos[0], 5), round(pos[1], 5), limit, v, dt]
        else:
            if v > run[3]:
                run[3] = v
            run[4] += dt

    def _confirm(self):
        """La velocità è scesa vicino al limite: il cartello è vero, l'eccesso in sospeso conta."""
        for k in range(3):
            self.over_s[k] += self.pend_s[k]
            self.over_km[k] += self.pend_km[k]
        row = self.by_limit.get(self.limit)
        if row is not None:
            row[2] += sum(self.pend_s)
        if self.pend_max > self.max_excess:
            self.max_excess = self.pend_max
        self.runs.extend(self.pend_runs[:max(0, MAX_STORED - len(self.runs))])
        self.state = CONFIRMED
        self.pend_s, self.pend_km, self.pend_runs, self.pend_max = [0., 0., 0.], [0., 0., 0.], [], 0.

    def _doubt(self):
        """Mai rallentato dopo il calo: limite probabilmente agganciato (rampa, svincolo). Niente eccesso fino al prossimo cambio."""
        self.doubt_s += sum(self.pend_s)
        self.doubt_km += sum(self.pend_km)
        self.state = DOUBTFUL
        self.pend_s, self.pend_km, self.pend_runs, self.pend_max = [0., 0., 0.], [0., 0., 0.], [], 0.

    def _close_episode(self):
        if self.state == PROBATION:   # finito ancora in prova: mai rallentato, l'eccesso in sospeso resta dubbio
            self.run = None
            self._doubt()

    def result(self):
        self._end_run()
        self._close_episode()
        if not self.seen:
            return None
        over_s = sum(self.over_s)
        moving = self.known_s + self.unknown_s
        runs = sorted(self.runs, key=lambda r: (-(r[3] - r[2]), -r[4]))[:MAX_POINTS]
        points = [{'lat': r[0], 'lon': r[1], 'limit_kmh': r[2], 'speed_kmh': round(r[3], 1), 'seconds': round(r[4], 1),
                   'band': BANDS[band(r[3] - r[2])]} for r in runs]
        points += [{'kind': 'change', 'lat': c[0], 'lon': c[1], 'limit_kmh': c[2], 'heading_deg': c[3], 'from_kmh': c[4]} for c in self.changes]
        return {'status': 'ok', 'source': 'camera', 'sampled_at': '1 Hz',
                'known_seconds': round(self.known_s, 1), 'known_km': round(self.known_km, 2),
                'unknown_seconds': round(self.unknown_s, 1), 'unknown_km': round(self.unknown_km, 2),
                'known_share': round(self.known_s / moving, 3) if moving else None,
                'over_seconds': round(over_s, 1), 'over_km': round(sum(self.over_km), 2),
                'over_share': round(over_s / self.known_s, 3) if self.known_s else None,
                'bands': {b: {'seconds': round(self.over_s[i], 1), 'km': round(self.over_km[i], 2)} for i, b in enumerate(BANDS)},
                'doubtful_seconds': round(self.doubt_s, 1), 'doubtful_km': round(self.doubt_km, 2),
                'max_excess_kmh': round(self.max_excess, 1) if over_s else None,
                'by_limit': {str(k): {'seconds': round(r[0], 1), 'km': round(r[1], 2), 'over_seconds': round(r[2], 1)}
                             for k, r in sorted(self.by_limit.items())},
                'changes': len(self.changes),
                'tolerance': {'kmh': TOL_KMH, 'share': TOL_SHARE}, 'points': points}
