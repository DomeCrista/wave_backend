"""Accumulatore del viaggio: copertura della rete mobile (WI-169, ADR-0155).

Una misura di potenza (`mobile_network.power.rssi_dbm`) arriva ogni ~10 s (KNOWN_ISSUES F18) ed è ripetuta in ogni busta finché non
ne arriva una nuova: si conta solo quando cambia `observed_uptime_ms`. La busta che porta la misura nuova ha in genere 0,2-0,8 s
di età: la si abbina alla posizione del campione (fix <= 3 s, come per i freni). Punti salvati ogni `SPACING_M` metri al massimo
(`MAX_POINTS`, poi si dirada raddoppiando la distanza). Buchi: intervallo fra acquisizioni consecutive > `GAP_SECONDS` con l'auto
in moto (ai due lati), potenza invalidata dal modem con `NO_SERVICE`, oppure messaggi consegnati in ritardo (il firmware li accoda senza rete:
`sample.received_ms` - UTC dell'acquisizione). Il ritardo si misura rispetto al minimo del segmento: tre boot della copia hanno un
offset fisso di 25 s (orologio, non rete), con soglia assoluta sarebbero un buco continuo. Soglia `DELAY_EXCESS_S` = 10 s: i messaggi
normali stanno entro 3 s dal minimo (>99 % nei boot buoni), la coda sopra i 10 s sono le consegne dopo una pausa. Il tratto va dal primo
all'ultimo campione in ritardo: è un minimo (gli ultimi secondi prima della riconnessione arrivano in orario).
"""
import math

NAME = 'coverage'
VERSION = 'coverage-1.1.0'
CAN_IDS = ()

SPACING_M = 150.0
MAX_POINTS = 400
GAP_SECONDS = 5.0
MOVING_KMH = 5.0
MAX_GAPS = 40
DELAY_EXCESS_S = 10.0
MIN_DELAY_RUN_S = 3.0


def _tech_map():
    from backend.generated import mobile_network_pb2 as pb
    return {pb.TWO_G: '2G', pb.THREE_G: '3G', pb.FOUR_G: '4G'}


def meters(a, b):
    dy = (b[0] - a[0]) * 111320.
    dx = (b[1] - a[1]) * 111320. * math.cos(math.radians((a[0] + b[0]) / 2))
    return math.hypot(dx, dy)


class Accumulator:
    def __init__(self):
        self.tech_map = _tech_map()
        self.points = []
        self.spacing = SPACING_M
        self.gaps = []
        self.rssi = []
        self.tech_count = {}
        self.last_point = None
        self.hole = None          # buco 'no_service' in corso
        self.total_s = self.gap_s = 0.
        self.longest_gap = 0.
        self.measures = self.paired = self.unpaired = 0
        self.new_scope()

    def new_scope(self):
        self.last_obs = None
        self.base_delay = None    # ritardo minimo di consegna del segmento (ms)
        self.run = None           # tratto in ritardo in corso: [t_inizio, pos_inizio, t_fine, pos_fine]
        self.prev = None          # (t_us, speed, position) del campione precedente
        self.technology = None
        self._close_hole()
        self._close_run()

    def _close_run(self):
        run, self.run = self.run, None
        if run and run[2] - run[0] >= MIN_DELAY_RUN_S * 1e6 and run[1]:
            self._gap((run[2] - run[0]) / 1e6 + 1, run[1], run[3], 'delivery_delay')

    def _delay(self, sample, position, speed):
        """Ritardo di consegna oltre il minimo del segmento; un tratto in ritardo con l'auto in moto è un buco."""
        envelopes = sample.envelopes
        if sample.received_ms is None or not envelopes:
            return
        e = envelopes[-1]
        if not e.utc_valid:
            return
        delay = sample.received_ms - e.utc_timestamp_ms
        if self.base_delay is None or delay < self.base_delay:
            self.base_delay = delay
        if delay - self.base_delay > DELAY_EXCESS_S * 1000 and (speed or 0.) >= MOVING_KMH:
            t = sample.t_us
            if self.run is None:
                self.run = [t, position or (self.prev[2] if self.prev else None), t, position]
            else:
                self.run[2] = t
                if position:
                    self.run[3] = position
        elif self.run is not None:
            self._close_run()

    def _close_hole(self):
        hole, self.hole = self.hole, None
        if hole:
            self._gap(max(0., (hole[3] - hole[0]) / 1e6), hole[1], hole[2], 'no_service')

    def _gap(self, seconds, start, end, reason):
        self.gap_s += seconds
        self.longest_gap = max(self.longest_gap, seconds)
        if len(self.gaps) < MAX_GAPS and start:
            self.gaps.append({'kind': 'gap', 'reason': reason, 'seconds': round(seconds), 'lat': start[0], 'lon': start[1],
                              'end_lat': (end or start)[0], 'end_lon': (end or start)[1]})

    def add(self, sample):
        t, speed, position = sample.t_us, sample.speed_kmh, sample.position
        if self.prev is not None:
            dt = (t - self.prev[0]) / 1e6
            if 0 < dt <= GAP_SECONDS:
                self.total_s += dt
            elif dt > GAP_SECONDS:
                moving = max(self.prev[1] or 0., speed or 0.) >= MOVING_KMH
                if moving:
                    self._gap(dt, self.prev[2], position, 'silence')
        self._delay(sample, position, speed)
        for e in sample.envelopes:
            if e.schema_version >= 4 and e.HasField('mobile_network'):
                self._network(e.mobile_network, position, t)
        self.prev = (t, speed, position or (self.prev[2] if self.prev else None))

    def _network(self, network, position, t):
        connection = network.connection
        if connection.observation.has_observation and not connection.observation.invalidated:
            self.technology = self.tech_map.get(connection.technology, self.technology)
        power = network.power
        observation = power.observation
        if not observation.has_observation:
            return
        key = observation.observed_uptime_ms
        if observation.invalidated:
            if self.hole is None and position:
                self.hole = [t, position, position, t]
            elif self.hole is not None:
                self.hole[2:] = [position or self.hole[2], t]
            return
        if self.hole is not None:
            self._close_hole()
        if not power.HasField('rssi_dbm') or key == self.last_obs:
            return
        self.last_obs = key
        self.measures += 1
        rssi = power.rssi_dbm
        self.rssi.append(rssi)
        if self.technology:
            self.tech_count[self.technology] = self.tech_count.get(self.technology, 0) + 1
        if position is None:
            self.unpaired += 1
            return
        self.paired += 1
        if self.last_point is None or meters(self.last_point, position) >= self.spacing:
            self.last_point = position
            self.points.append({'kind': 'signal', 'lat': position[0], 'lon': position[1], 'dbm': rssi, 'tech': self.technology})
            if len(self.points) > MAX_POINTS:
                self.points = self.points[::2]
                self.spacing *= 2

    def result(self):
        self._close_hole()
        self._close_run()
        if not self.measures and not self.gaps:
            return None
        ordered = sorted(self.rssi)
        n = len(ordered)
        total = sum(self.tech_count.values())
        return {'status': 'measured', 'measures': self.measures, 'paired': self.paired,
                'rssi_median_dbm': ordered[n // 2] if n else None, 'rssi_min_dbm': ordered[0] if n else None,
                'rssi_max_dbm': ordered[-1] if n else None,
                'weak_percent': round(sum(1 for v in ordered if v <= -100) / n * 100) if n else None,
                'technology_percent': {k: round(v / total * 100) for k, v in sorted(self.tech_count.items())} if total else None,
                'gaps': len(self.gaps), 'gap_seconds': round(self.gap_s), 'longest_gap_seconds': round(self.longest_gap),
                'points': self.points + self.gaps}
