"""Brake use of a trip from the master cylinder pressure (WI-151, ADR-0142): how often, how hard and how gently the driver brakes,
and a relative wear index for the brake items of the maintenance page.

Scale from PSA-RE (AEE2010.full, HS.IS, 0x3CD BRAKE_IN_PROGRESS_STATUS, MASTER_CYLINDER_PRESSURE): bits 6.7-7.4 counted from 1,
factor 0.1, offset -55, bar, invalid 0xFFF, default 0x226 (= 0 bar); the firmware signal bank uses the same values. The repo DBC
names the field BRAKE_PRESSURE without a unit (factor 1) and stays untouched: its hash guards the vehicle extensions (B0).

The backend sees one 0x3CD frame per publish (every 0.5-1 s), not the 10 ms bus period: peaks are underestimated **[D]** and a rise
rate would be noise, so gentleness is the share of light applications, not a slope. Thresholds are provisional, read on the real
pressure of 356 applications (median peak 9 bar, p90 18, p99 42) and versioned below. Pressure held while the car stands still
(about 12 bar at a red light) is not braking: it never opens an application and never adds wear.
"""
PARAMS_VERSION = 'brake-usage-1.0.0'
ON_BAR, OFF_BAR = 2.0, 1.0        # an application starts at 2 bar and ends below 1 bar (hysteresis)
MOVING_KMH = 3.0                  # an application only starts while the car is moving
STOPPED_KMH = 1.0                 # at a standstill the pressure is holding, not braking: the application ends
GENTLE_BAR, HARD_BAR = 10.0, 25.0 # peak below 10 bar = gentle; from 25 bar (about p97 of the real applications) = hard
MAX_DT_S = 2.0                    # a longer silence is a gap: no integration across it
MAX_FIX_AGE_US = 3_000_000
POINT_LIMIT = 40                  # hard-application positions kept per trip (hotspot map, WI-153)
POINT_DIGITS = 4                  # ~11 m
PRESSURE_RANGE = (-55.0, 354.4)   # PSA-RE min/max
INVALID_RAW = 0xFFF


def pressure_bar(data):
    """MASTER_CYLINDER_PRESSURE of a 0x3CD payload in bar, or None (missing, invalid code, out of range)."""
    if data is None or len(data) < 7:
        return None
    raw = (data[5] << 4) | (data[6] >> 4)
    if raw == INVALID_RAW:
        return None
    bar = round(raw * 0.1 - 55.0, 1)
    return bar if PRESSURE_RANGE[0] <= bar <= PRESSURE_RANGE[1] else None


def _quantile(values, q):
    if not values:
        return None
    values = sorted(values)
    return values[min(len(values) - 1, int(q * len(values)))]


RECENT_DAYS = 30
MIN_PRIOR_TRIPS, MIN_RECENT_TRIPS = 3, 2
SAME_BAND = 0.15                  # within ±15 % of the usual the use is «come al solito»
BRAKE_ITEMS = ('brake_pads', 'brake_discs')


def _pooled(rows):
    """Wear and hard applications over the kilometres of several trips (a long trip weighs more than a short one)."""
    km = sum(b['observed_km'] for b in rows)
    if km < 1:
        return None
    wear = sum((b.get('wear_index') or 0) * b['observed_km'] / 100 for b in rows)
    gentle = [b['gentle_percent'] for b in rows if b.get('gentle_percent') is not None]
    return {'trips': len(rows), 'km': round(km, 1), 'wear_index': round(wear / km * 100, 1),
            'hard_per_100km': round(sum(b.get('hard') or 0 for b in rows) / km * 100, 2),
            'gentle_percent': round(sum(gentle) / len(gentle)) if gentle else None}


def wear_trend(digests, now_ms, recent_days=RECENT_DAYS):
    """How hard the brakes worked in the last `recent_days` against the trips before: a relative index, not a wear measure.
    Nothing is calibrated, so due dates and maintenance alerts never depend on it."""
    rows = [(d['start_ms'], d['brake']) for d in digests
            if isinstance(d.get('brake'), dict) and d['brake'].get('wear_index') is not None and (d['brake'].get('observed_km') or 0) > 0]
    since = now_ms - recent_days * 86_400_000
    recent, prior = _pooled([b for t, b in rows if t >= since]), _pooled([b for t, b in rows if t < since])
    ratio = None
    if recent and prior and recent['trips'] >= MIN_RECENT_TRIPS and prior['trips'] >= MIN_PRIOR_TRIPS and prior['wear_index'] > 0:
        ratio = round(recent['wear_index'] / prior['wear_index'], 2)
    return {'version': PARAMS_VERSION, 'recent_days': recent_days, 'recent': recent, 'usual': prior, 'ratio': ratio,
            'direction': None if ratio is None else 'più del solito' if ratio > 1 + SAME_BAND else 'meno del solito' if ratio < 1 - SAME_BAND
            else 'come al solito', 'trips_measured': len(rows), 'items': list(BRAKE_ITEMS),
            'note': 'indice relativo dalla pressione dei freni (pressione × velocità): non misura lo spessore delle pastiglie'}


class BrakeUsage:
    """Accumulates one sample per acquisition: `add(t_us, bar, speed_kmh, position)`; `new_scope()` at every segment change."""

    def __init__(self):
        self.prev = None
        self.open = None
        self.apps = []
        self.points = []
        self.samples = 0
        self.braking_s = self.moving_s = self.bar_s = 0.0
        self.distance_km = self.wear_bar_km = 0.0

    def new_scope(self):
        self._close()
        self.prev = None

    def _close(self):
        if self.open:
            self.apps.append(self.open)
            if self.open['peak'] >= HARD_BAR and self.open['at'] and len(self.points) < POINT_LIMIT:
                lat, lon = self.open['at']
                self.points.append({'lat': round(lat, POINT_DIGITS), 'lon': round(lon, POINT_DIGITS),
                                    'peak_bar': self.open['peak'], 'speed_kmh': round(self.open['speed'])})
            self.open = None

    def add(self, t_us, bar, speed_kmh, position=None):
        if bar is not None:
            self.samples += 1
        prev = self.prev
        if prev is not None:
            dt = (t_us - prev['t']) / 1e6
            if not 0 < dt <= MAX_DT_S:
                self._close()
                prev = None
            elif prev['bar'] is not None and prev['speed'] is not None and prev['speed'] >= STOPPED_KMH:
                self.moving_s += dt
                self.distance_km += prev['speed'] * dt / 3600
                if prev['bar'] >= ON_BAR:
                    self.braking_s += dt
                    self.bar_s += prev['bar'] * dt
                    self.wear_bar_km += prev['bar'] * prev['speed'] * dt / 3600
        self.prev = {'t': t_us, 'bar': bar, 'speed': speed_kmh}
        if bar is None or speed_kmh is None:
            self._close()
            return
        if self.open is not None:
            if bar < OFF_BAR or speed_kmh < STOPPED_KMH:
                self._close()
            elif bar > self.open['peak']:
                self.open.update(peak=bar, at=position or self.open['at'], speed=speed_kmh)
            return
        if bar >= ON_BAR and speed_kmh >= MOVING_KMH:
            self.open = {'peak': bar, 'at': position, 'speed': speed_kmh}

    def result(self):
        self._close()
        if not self.samples:
            return {'version': PARAMS_VERSION, 'status': 'unavailable', 'samples': 0}
        peaks = [a['peak'] for a in self.apps]
        gentle = sum(1 for p in peaks if p < GENTLE_BAR)
        hard = sum(1 for p in peaks if p >= HARD_BAR)
        km = self.distance_km
        per_km = (lambda v: round(v / km * 100, 1)) if km >= 0.5 else (lambda v: None)
        return {
            'version': PARAMS_VERSION, 'status': 'measured', 'samples': self.samples,
            'observed_km': round(km, 2), 'applications': len(peaks), 'per_100km': per_km(len(peaks)),
            'gentle': gentle, 'firm': len(peaks) - gentle - hard, 'hard': hard,
            'gentle_percent': round(gentle / len(peaks) * 100) if peaks else None,
            'peak_bar': max(peaks) if peaks else None, 'peak_median_bar': _quantile(peaks, .5), 'peak_p90_bar': _quantile(peaks, .9),
            'mean_bar': round(self.bar_s / self.braking_s, 1) if self.braking_s else None,
            'braking_s': round(self.braking_s), 'braking_percent': round(self.braking_s / self.moving_s * 100, 1) if self.moving_s else None,
            'wear_index': per_km(self.wear_bar_km),
            'points': self.points,
        }
