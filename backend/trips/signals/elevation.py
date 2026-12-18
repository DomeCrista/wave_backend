"""Accumulatore del viaggio: profilo altimetrico (WI-170, ADR-0156).

Quota GPS (`gps.altitude_m`, risoluzione 0,1 m, un fix al secondo): niente barometro, perché `0x588 P338_EnvP_p` ha 5 bit con passo
15 hPa (circa 130 m di quota): inutilizzabile. Filtro: solo fix 3D validi con vdop/pdop sensati, mediana mobile di 5 campioni e
isteresi di `HYSTERESIS_M` per il dislivello. Pendenza su una finestra di `SLOPE_WINDOW_M` di strada percorsa (velocità integrata).
"""
from collections import deque

NAME = 'elevation'
VERSION = 'elevation-1.0.0'
CAN_IDS = ()

MEDIAN_N = 5
HYSTERESIS_M = 3.0
MAX_VDOP = 5.0
MAX_PDOP = 6.0
MAX_STEP_S = 2.0        # oltre questo intervallo non si integra la distanza (buco, ADR-0142)
SLOPE_WINDOW_M = 150.0
FLAT_PERCENT = 2.5      # |pendenza| sotto questa soglia = piano
PROFILE_STEP_M = 20.0
PROFILE_MAX = 300
MIN_CLASS_KM = 0.3      # sotto questo percorso per classe non si dichiara l/100 km


def _good_fix(gps):
    if not gps.fix_valid or gps.fix_mode != 3:
        return False
    if gps.vdop > MAX_VDOP or gps.pdop > MAX_PDOP:
        return False
    return gps.vdop > 0 or gps.pdop > 0   # dop tutti a 0 = campo non popolato


class Accumulator:
    def __init__(self):
        self.gain = self.loss = 0.
        self.lo = self.hi = self.first = self.last = None
        self.km = 0.
        self.profile = []
        self.classes = {k: [0., 0., 0.] for k in ('climb', 'flat', 'descent')}   # km, litri, secondi
        self.fix_seconds = self.seconds = 0.
        self.new_scope()

    def new_scope(self):
        self.window = deque(maxlen=MEDIAN_N)
        self.anchor = None
        self.prev_t = None
        self.prev_alt = None
        self.trail = deque()    # (km cumulati, quota filtrata) per la pendenza
        self.last_profile_km = None
        self.last_slope = None

    def add(self, sample):
        t = sample.t_us
        dt = 0. if self.prev_t is None else (t - self.prev_t) / 1e6
        if self.prev_t is not None and not 0 < dt <= MAX_STEP_S:
            dt = 0.
            self.trail.clear()
            self.last_slope = None
        self.prev_t = t
        speed = sample.speed_kmh
        step_km = speed * dt / 3600 if speed is not None and dt else 0.
        self.km += step_km
        self.seconds += dt
        gps = None
        for e in sample.envelopes:
            if _good_fix(e.gps):
                gps = e.gps
        if gps is not None:
            self.fix_seconds += dt
            self._altitude(gps.altitude_m)
        if self.prev_alt is None:
            return
        slope = self._slope()
        if slope is None or not dt:
            return
        cls = self.classes['climb' if slope > FLAT_PERCENT else 'descent' if slope < -FLAT_PERCENT else 'flat']
        cls[0] += step_km
        if sample.fuel_l_h is not None:
            cls[1] += sample.fuel_l_h * dt / 3600
        cls[2] += dt

    def _altitude(self, altitude):
        self.window.append(altitude)
        if len(self.window) < MEDIAN_N:
            return
        alt = sorted(self.window)[MEDIAN_N // 2]
        self.prev_alt = alt
        if self.first is None:
            self.first = self.anchor = alt
        if self.anchor is None:
            self.anchor = alt
        delta = alt - self.anchor
        if abs(delta) >= HYSTERESIS_M:
            if delta > 0:
                self.gain += delta
            else:
                self.loss -= delta
            self.anchor = alt
        self.last = alt
        self.lo = alt if self.lo is None else min(self.lo, alt)
        self.hi = alt if self.hi is None else max(self.hi, alt)
        if not self.trail or self.km > self.trail[-1][0]:
            self.trail.append((self.km, alt))
        if self.last_profile_km is None or (self.km - self.last_profile_km) * 1000 >= PROFILE_STEP_M:
            self.profile.append((self.km, alt))
            self.last_profile_km = self.km

    def _slope(self):
        """Pendenza (%) sull'ultima finestra di strada; None finché non ci sono `SLOPE_WINDOW_M` metri di storia."""
        trail = self.trail
        if not trail:
            return self.last_slope
        km, alt = trail[-1]
        limit = km - SLOPE_WINDOW_M / 1000
        while len(trail) > 2 and trail[1][0] <= limit:
            trail.popleft()
        base_km, base_alt = trail[0]
        if km - base_km < SLOPE_WINDOW_M / 1000 * .8:
            return self.last_slope
        self.last_slope = (alt - base_alt) / ((km - base_km) * 1000) * 100
        return self.last_slope

    def result(self):
        if self.first is None or self.km < .2:
            return None
        profile = self.profile
        if len(profile) > PROFILE_MAX:
            stride = (len(profile) - 1) / (PROFILE_MAX - 1)
            profile = [profile[round(i * stride)] for i in range(PROFILE_MAX)]
        out = {'status': 'measured', 'source': 'gps_altitude', 'gain_m': round(self.gain), 'loss_m': round(self.loss),
               'min_m': round(self.lo), 'max_m': round(self.hi), 'start_m': round(self.first), 'end_m': round(self.last),
               'distance_km': round(self.km, 2), 'fix_coverage_percent': round(min(100, self.fix_seconds / self.seconds * 100)) if self.seconds else None}
        for name, (km, liters, seconds) in self.classes.items():
            out[name] = {'km': round(km, 2), 'seconds': round(seconds), 'liters': round(liters, 3),
                         'l_per_100km': round(liters / km * 100, 1) if km >= MIN_CLASS_KM and liters > 0 else None}
        out['series'] = {'profile': [[round(k, 3), round(a, 1)] for k, a in profile]}
        return out
