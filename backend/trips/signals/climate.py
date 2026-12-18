"""Accumulatore del viaggio: clima e consumi (WI-164, ADR-0150).

Segnali (PSA-RE AEE2010, verificati sui byte reali della copia di analisi; nessuno e' nel DBC, la 0x348 vi ha una scala diversa):
- 0x3CE BSI_CABIN_DATA: byte 1 temperatura dell'aria a monte dell'evaporatore (0,5 C/bit, -40), byte 4 bit 2-0 + byte 5 sonda
  dell'evaporatore (0,1 C/bit, -40; 0x7FF = non valida), byte 6 + byte 7 bit 7 portata d'aria del ventilatore (0,5 g/s; 0x1FF = non valida).
- 0x348 byte 2: pressione del refrigerante, raw*11+110 kPa (PSA-RE; il DBC la espone con fattore 1).
- 0x5B2 byte 2: temperatura esterna (0,5 C/bit, -40). 0x572 bit 3-2 del byte 0: 3 = motore fermato dallo Stop&Start.

"Clima acceso" (`ac_s`) = regime di raffreddamento: sonda dell'evaporatore fredda (<= 8 C e almeno 2 C sotto l'aria a monte).
E' un indicatore indiretto [D] ma ben corroborato: sonda bimodale (1-7 C contro 12-23 C con aria a monte uguale alla temperatura
esterna), ciclo regolare di circa 14 s (la sonda sale da 3 a 6,6 C, la pressione salta di 60-100 kPa, la sonda scende: compressore che
si innesta) e pressione piu' bassa nei viaggi/tratti col regime attivo. Ritardo di qualche decina di secondi allo spegnimento (l'evaporatore
si scalda piano). La portata del ventilatore (> 0) e' solo "ventilazione" (`fan_s`): quasi sempre accesa, non e' il clima.
Non esiste temperatura dell'abitacolo sul bus osservato (0x58E e 0x5AE sono sempre 0).
Il modello di consumo non vede il carico del compressore (a regime AC, al minimo, innestato o no: stessi l/h): per questo non si
attribuisce nessun costo al clima; si accumulano i litri DURANTE il regime AC e, per il confronto fra viaggi, secondi/litri/km per
regime di marcia e stato (`compare`) piu' l'autotest al minimo `idle_cycle` (`climate_stats`).
"""
NAME = 'climate'
VERSION = 'climate-1.0.0'
CAN_IDS = (0x3CE, 0x348, 0x5B2, 0x572)

RUNNING_RPM = 300.        # come trip_overview: sotto questo regime il motore non gira
AC_PROBE_MAX_C = 8.0      # evaporatore piu' freddo di cosi' = raffreddamento in corso (obiettivo del sistema: 3 C)
AC_UPSTREAM_MARGIN_C = 2.0
WARMUP_S = 300.           # motore acceso da meno di cosi': escluso dal confronto (partenza a freddo, regime piu' alto)
MAX_GAP_S = 2.0
AMBIENT_RANGE_C = (-40., 60.)
SERIES_CELLS = 240
REGIMES = ('idle', 'low', 'high')
LOW_MAX_KMH = 50.
FALLING_C = .15          # sonda in calo fra due campioni = compressore in presa (ciclo di circa 14 s osservato)


def decode_cabin(payload):
    """(aria a monte C, sonda evaporatore C, portata ventilatore g/s) dalla 0x3CE; None = valore non valido."""
    if payload is None or len(payload) < 8:
        return None, None, None
    up = payload[1] * .5 - 40 if payload[1] != 0xFF else None
    probe_raw = ((payload[4] & 7) << 8) | payload[5]
    probe = round(probe_raw * .1 - 40, 1) if probe_raw != 0x7FF else None
    blower_raw = (payload[6] << 1) | (payload[7] >> 7)
    blower = blower_raw * .5 if blower_raw != 0x1FF else None
    return up, probe, blower


def pressure_kpa(payload):
    """Pressione del refrigerante (kPa) dalla 0x348 [D: scala PSA-RE]; 0xFF = non valida."""
    if payload is None or len(payload) < 3 or payload[2] == 0xFF:
        return None
    return payload[2] * 11 + 110


def ambient_c(payload):
    if payload is None or len(payload) < 3:
        return None
    value = payload[2] * .5 - 40
    return value if AMBIENT_RANGE_C[0] <= value <= AMBIENT_RANGE_C[1] else None


def cooling(probe, upstream):
    """Raffreddamento attivo: evaporatore freddo in assoluto e rispetto all'aria che lo attraversa."""
    if probe is None or probe > AC_PROBE_MAX_C:
        return False
    return upstream is None or probe <= upstream - AC_UPSTREAM_MARGIN_C


def _round(value, digits=1):
    return None if value is None else round(value, digits)


# indici dello stato di un campione (tupla: niente dict per campione, il ciclo scorre ~1 volta al secondo di viaggio)
T, VALID, ENGINE, FAN, AC, UP, PROBE, BLOWER, AMBIENT, RATE, SPEED, PRESSURE = range(12)
# colonne di una cella da un minuto di tempo osservato
OBS, FAN_S, AC_S, PROBE_W, PROBE_N, AMB_W, AMB_N, UP_W, UP_N, BLOWER_W = range(10)


class Accumulator:
    def __init__(self):
        self.previous = None
        self.observed_s = self.engine_s = self.fan_s = self.ac_s = self.run_s = 0.
        self.ac_liters = self.engine_liters = 0.
        self.ac_fuel_s = self.engine_fuel_s = self.cycle_s = self.engaged_s = 0.
        self.amb_lo = self.amb_hi = self.ev_lo = self.ev_hi = None
        self.p_ac_w = self.p_ac_n = self.p_other_w = self.p_other_n = 0.
        self.idle_cycle = {'engaged': [0., 0.], 'released': [0., 0.]}
        self.compare = {r: {'on': [0., 0., 0.], 'off': [0., 0., 0.]} for r in REGIMES}
        self.cells = []
        self.cell = None
        self.elapsed = 0.
        self.next_cell_at = 0.

    def new_scope(self):
        self.previous = None

    def add(self, sample):
        frame = sample.frame
        cabin = frame(0x3CE, 8)
        up, probe, blower = decode_cabin(cabin)
        previous = self.previous
        if cabin is None or (probe is None and blower is None):   # senza 0x3CE valida l'intervallo si chiude sullo stato precedente
            self.previous = None
            if previous is not None:
                dt = (sample.t_us - previous[T]) / 1e6
                if 0 < dt <= MAX_GAP_S:
                    self._integrate(previous, dt, None)
            return
        rpm = sample.rpm
        stt = frame(0x572, 1)
        engine = rpm is not None and rpm >= RUNNING_RPM and not (stt is not None and (stt[0] >> 2) & 3 == 3)
        self.previous = (sample.t_us, True, engine, blower is not None and blower > 0, engine and cooling(probe, up), up, probe, blower,
                         ambient_c(frame(0x5B2, 3)), sample.fuel_l_h, sample.speed_kmh, pressure_kpa(frame(0x348, 3)))
        if previous is None:
            return
        dt = (sample.t_us - previous[T]) / 1e6
        if 0 < dt <= MAX_GAP_S:
            before = previous[PROBE]
            self._integrate(previous, dt, None if before is None or probe is None else probe < before - FALLING_C)

    def _integrate(self, p, dt, falling):
        self.observed_s += dt
        if self.elapsed >= self.next_cell_at:
            while len(self.cells) <= int(self.elapsed // 60):
                self.cells.append([0.] * 10)
            self.cell = self.cells[int(self.elapsed // 60)]
            self.next_cell_at = (int(self.elapsed // 60) + 1) * 60.
        cell = self.cell
        cell[OBS] += dt
        self.elapsed += dt
        if p[FAN]:
            self.fan_s += dt
            cell[FAN_S] += dt
            cell[BLOWER_W] += p[BLOWER] * dt
        ambient = p[AMBIENT]
        if ambient is not None:
            cell[AMB_W] += ambient * dt
            cell[AMB_N] += dt
            if self.amb_lo is None:
                self.amb_lo = self.amb_hi = ambient
            elif ambient < self.amb_lo:
                self.amb_lo = ambient
            elif ambient > self.amb_hi:
                self.amb_hi = ambient
        if p[UP] is not None:
            cell[UP_W] += p[UP] * dt
            cell[UP_N] += dt
        if not p[ENGINE]:
            return
        self.engine_s += dt
        self.run_s += dt
        rate = p[RATE]
        liters = rate * dt / 3600 if rate is not None else None
        if liters is not None:
            self.engine_liters += liters
            self.engine_fuel_s += dt
        ac = p[AC]
        if ac:
            self.ac_s += dt
            cell[AC_S] += dt
            probe = p[PROBE]
            if probe is not None:
                cell[PROBE_W] += probe * dt
                cell[PROBE_N] += dt
                if self.ev_lo is None:
                    self.ev_lo = self.ev_hi = probe
                elif probe < self.ev_lo:
                    self.ev_lo = probe
                elif probe > self.ev_hi:
                    self.ev_hi = probe
            if falling is not None:
                self.cycle_s += dt
                if falling:
                    self.engaged_s += dt
            if liters is not None:
                self.ac_liters += liters
                self.ac_fuel_s += dt
        pressure = p[PRESSURE]
        if pressure is not None and p[FAN]:
            if ac:
                self.p_ac_w += pressure * dt
                self.p_ac_n += dt
            else:
                self.p_other_w += pressure * dt
                self.p_other_n += dt
        speed = p[SPEED]
        if liters is None or speed is None or self.run_s < WARMUP_S:
            return
        r = 'idle' if speed < 1 else 'low' if speed < LOW_MAX_KMH else 'high'
        bucket = self.compare[r]['on' if ac else 'off']
        bucket[0] += dt
        bucket[1] += liters
        bucket[2] += speed * dt / 3600
        if ac and r == 'idle' and falling is not None:
            cycle = self.idle_cycle['engaged' if falling else 'released']
            cycle[0] += dt
            cycle[1] += liters

    def _sum(self, column):
        return sum(c[column] for c in self.cells)

    def _series(self):
        group = -(-len(self.cells) // SERIES_CELLS) or 1
        out = {'step_s': 60 * group, 'fan': [], 'ac': [], 'evap': []}
        for i in range(0, len(self.cells), group):
            block = self.cells[i:i + group]
            total = sum(c[OBS] for c in block)
            out['fan'].append(round(sum(c[FAN_S] for c in block) / total * 100) if total else None)
            out['ac'].append(round(sum(c[AC_S] for c in block) / total * 100) if total else None)
            weight = sum(c[PROBE_N] for c in block)
            out['evap'].append(_round(sum(c[PROBE_W] for c in block) / weight) if weight else None)
        return out

    def _mean(self, weighted, weight, lo=None, hi=None):
        total, count = self._sum(weighted), self._sum(weight)
        if not count:
            return None
        return {'mean': _round(total / count), 'min': _round(lo), 'max': _round(hi)}

    def result(self):
        if self.observed_s < 30:
            return None
        compare = {r: {k: [round(v[0], 1), round(v[1], 5), round(v[2], 4)] for k, v in states.items()}
                   for r, states in self.compare.items()}
        up = self._mean(UP_W, UP_N)
        if up:
            up = {'mean': up['mean']}
        blower_n = self._sum(FAN_S)
        return {
            'status': 'measured', 'observed_s': round(self.observed_s), 'engine_s': round(self.engine_s),
            'fan_s': round(self.fan_s), 'ac_s': round(self.ac_s),
            'fan_percent': round(self.fan_s / self.observed_s * 100),
            'duty_percent': round(self.engaged_s / self.cycle_s * 100) if self.cycle_s >= 30 else None,
            'ac_percent': round(self.ac_s / self.engine_s * 100) if self.engine_s else None,
            'ac_liters': round(self.ac_liters, 4) if self.ac_fuel_s else None,
            'engine_liters': round(self.engine_liters, 4) if self.engine_fuel_s else None,
            'ac_fuel_s': round(self.ac_fuel_s), 'engine_fuel_s': round(self.engine_fuel_s),
            'ambient_c': self._mean(AMB_W, AMB_N, self.amb_lo, self.amb_hi), 'intake_c': up,
            'evaporator_c': self._mean(PROBE_W, PROBE_N, self.ev_lo, self.ev_hi),
            'blower_gs': _round(self._sum(BLOWER_W) / blower_n) if blower_n else None,
            'pressure_kpa': {'ac': _round(self.p_ac_w / self.p_ac_n, 0), 'other': _round(self.p_other_w / self.p_other_n, 0)}
            if self.p_ac_n and self.p_other_n else None,
            'idle_cycle': {k: [round(v[0], 1), round(v[1], 5)] for k, v in self.idle_cycle.items()}, 'compare': compare,
            'series': self._series(),
        }
