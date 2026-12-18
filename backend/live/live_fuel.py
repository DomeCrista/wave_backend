"""Incremental read-only integration of the user's warm-engine fuel model (and, on the same frames, the camera speed limit, WI-173)."""
from backend.ingest.can_v5 import frame_json
from backend.ingest.decoder import parse_wire_envelope
from backend.trips.speed_limit import decode_5f2
from backend.trips.trip_overview import MODEL, fuel_rate, wheel_delta


class LiveFuel:
    def __init__(self):
        self.frames = {}
        self.current = self.previous = None
        self.liters = self.seconds = self.distance = self.distance_seconds = 0.
        self.edge = (0., 0., 0., 0.)
        self.sequence = None
        self.limit = None             # (uptime ms, 0x5F2 payload): held, PARTIAL snapshots send it only when it changes

    def add(self, raw, sequence):
        e = parse_wire_envelope(raw)
        t = e.snapshot_uptime_ms if e.schema_version == 5 else e.uptime_ms
        gap = self.sequence is not None and sequence != self.sequence + 1
        self.sequence = sequence
        if gap:
            self.frames.clear()
            self.current = self.previous = None
        if self.current is None or t != self.current['t']:
            self.previous = self.current
            self.edge = (0., 0., 0., 0.)
        for f in frame_json(e):
            acquired = e.uptime_ms - f['age_ms']
            if f['can_id'] == 0x5F2 and not f['extended'] and f['observed'] and (self.limit is None or acquired >= self.limit[0]):
                self.limit = (acquired, bytes.fromhex(f['data_hex']))
            if (f['can_id'] not in (0x208, 0x38d, 0x468) or f['extended'] or f['rtr']
                    or not f['observed'] or not 0 <= t-acquired < 2000):
                continue
            old = self.frames.get(f['can_id'])
            if old is None or acquired >= old[0]:
                self.frames[f['can_id']] = (acquired, bytes.fromhex(f['data_hex']))

        def frame(can_id, length):
            f = self.frames.get(can_id)
            return f[1] if f and 0 <= t-f[0] < 2000 and len(f[1]) >= length else None

        engine, wheels, air = frame(0x208, 8), frame(0x38d, 8), frame(0x468, 6)
        rpm = int.from_bytes(engine[:2], 'big')/8 if engine else None
        if rpm is not None and rpm > 8191.75:
            rpm = None
        speed = int.from_bytes(wheels[:2], 'big')*.01 if wheels else None
        if speed is not None and speed > 655.34:
            speed = None
        wheel = int.from_bytes(wheels[2:4], 'big')*.1 if wheels else None
        rate = fuel_rate(rpm, engine[2] if engine else None, engine[3] if engine else None,
                         air[2] if air else None, speed)
        current = dict(t=t, rate=rate, speed=speed, wheel=wheel)
        # Re-evaluate the last edge when another V5 part completes this instant.
        self.liters -= self.edge[0]
        self.seconds -= self.edge[1]
        self.distance -= self.edge[2]
        self.distance_seconds -= self.edge[3]
        liters = seconds = distance = distance_seconds = 0.
        p = self.previous
        if p and rate is not None and p['rate'] is not None:
            dt = (t-p['t'])/1000
            if 0 < dt <= 2:
                liters, seconds = p['rate']*dt/3600, dt
                if speed is not None and p['speed'] is not None:
                    distance = wheel_delta(p['wheel'], wheel, dt, max(speed, p['speed']))
                    if distance is None:
                        distance = (speed+p['speed'])*.5*dt/3600
                    distance_seconds = dt
        self.edge = (liters, seconds, distance, distance_seconds)
        self.liters += liters
        self.seconds += seconds
        self.distance += distance
        self.distance_seconds += distance_seconds
        self.current = current

    def speed_limit(self):
        """Last camera speed limit of the trip: {kmh, state, robust, uptime_ms} or None before the first 0x5F2 frame."""
        if self.limit is None:
            return None
        f = decode_5f2(self.limit[1])
        return None if f is None else {'kmh': f['limit_kmh'], 'state': f['state'], 'robust': f['robust'], 'uptime_ms': str(self.limit[0])}

    def result(self):
        c = self.current
        comparable = self.seconds > 0 and abs(self.seconds-self.distance_seconds) < 1e-6
        return dict(model=MODEL, liters=self.liters if self.seconds else None,
                    observed_seconds=self.seconds, rate_lh=c['rate'] if c else None,
                    observation_uptime_ms=str(c['t']) if c else None,
                    l_per_100km=self.liters/self.distance*100 if comparable and self.distance > 0 else None,
                    temperature_correction=False, status='estimated' if self.seconds else 'unavailable')
