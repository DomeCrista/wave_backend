"""Accumulatore del viaggio: aderenza, interventi di ESP, controllo di trazione e ABS (WI-167, ADR-0153).

Frame letti (bit DBC, little endian; le etichette vengono da PSA-RE AEE2010.full, byte.bit contati da 1):
- 0x34D Dyn_CDS (= ESP_SYNCHRONISATION_DATA): P147 byte0 bit6 (ASR_ESP_REGULATION_ACTIVE), P047 byte0 bit0-2
  (ESP_TORQUE_REQUEST_STATUS: 0 nessuna azione, 5 riduzione ASR, 6 aumento MSR), P352 byte6 bit2 (ASR_REGULATION_ACTIVE, controllo di
  trazione), P353 byte6 bit4 (ESP_REGULATION_ACTIVE). P352/P353 sono validati sui byte reali della copia di analisi.
- 0x50D P351 byte0 bit5 (ABS_IN_PROGRESS).
- 0x5B2 byte2 (temperatura esterna, 0,5 C/bit da -40 C), con lo stesso intervallo di plausibilità della panoramica.

Un evento e' un flag che passa a 1 fino al ritorno a 0 (per tipo, indipendenti). Il bus e' campionato circa una volta al secondo mentre
l'ESP lavora a 20 ms: gli interventi piu' brevi di un campione si perdono e quelli visti durano almeno «1 s» (l'ultimo campione attivo conta
1 s nominale): conteggi e secondi sono stime per difetto, mai una misura esatta.
"""
NAME = 'grip'
VERSION = 'grip-1.0.0'
CAN_IDS = (0x34D, 0x50D, 0x5B2)
TYPES = ('tcs', 'esp', 'msr', 'abs')
MAX_POINTS = 40       # punti restituiti (posizione dell'inizio dell'evento)
MAX_STORED = 400      # oltre questo gli eventi restano contati ma non memorizzati con la posizione
COLD_C = 3.           # a questa temperatura o meno un intervento e' contato come «con rischio ghiaccio»
AMBIENT_RANGE_C = (-40., 60.)   # come trip_overview.AMBIENT_RANGE_C (non importato: import circolare)
GAP_S = 2.


def flags(f34d, f50d):
    """Tipi attivi {tcs, esp, msr, abs} dai payload grezzi 0x34D (>= 7 byte) e 0x50D (>= 1 byte); None se mancano entrambi."""
    if f34d is None and f50d is None:
        return None
    active = set()
    if f34d is not None:
        regulation = bool(f34d[0] & 0x40)
        status = f34d[0] & 7
        if f34d[6] & 0x04 or (regulation and status == 5):
            active.add('tcs')
        if f34d[6] & 0x10:
            active.add('esp')
        if status == 6:
            active.add('msr')
        if regulation and not active:
            active.add('esp')   # regolazione dichiarata senza un tipo preciso: la trattiamo come ESP
    if f50d is not None and f50d[0] & 0x20:
        active.add('abs')
    return active


def ambient_c(f5b2):
    if f5b2 is None:
        return None
    celsius = f5b2[2] * .5 - 40
    return celsius if AMBIENT_RANGE_C[0] <= celsius <= AMBIENT_RANGE_C[1] else None


class Accumulator:
    def __init__(self):
        self.count = dict.fromkeys(TYPES, 0)
        self.seconds = dict.fromkeys(TYPES, 0.)
        self.cold = dict.fromkeys(TYPES, 0)
        self.events = []
        self.observed = 0.
        self.seen = False
        self.new_scope()

    def new_scope(self):
        self._close()
        self.prev_t = None
        self.active = set()

    def _close(self):
        # l'ultimo campione attivo di un evento che finisce senza un campione successivo conta 1 s nominale
        for kind in getattr(self, 'active', ()):
            self.seconds[kind] += 1.
        self.active = set()

    def add(self, sample):
        f34d = sample.frame(0x34D, 7)
        f50d = sample.frame(0x50D, 1)
        now = flags(f34d, f50d)
        t = sample.t_us
        dt = (t - self.prev_t) / 1e6 if self.prev_t is not None else None
        if self.prev_t is not None and not 0 < dt <= GAP_S:
            self._close()   # buco o frame fuori ordine: gli eventi aperti finiscono qui
            dt = None
        if now is None:
            self.active = set()
            self.prev_t = t
            return
        self.seen = True
        if dt:
            self.observed += dt
            for kind in self.active:
                self.seconds[kind] += dt
        temp = ambient_c(sample.frame(0x5B2, 3))
        for kind in TYPES:
            if kind in now and kind not in self.active:
                self.count[kind] += 1
                if temp is not None and temp <= COLD_C:
                    self.cold[kind] += 1
                if sample.position is not None and len(self.events) < MAX_STORED:
                    speed = sample.speed_kmh
                    self.events.append({'lat': round(sample.position[0], 5), 'lon': round(sample.position[1], 5), 'kind': kind,
                                        'speed_kmh': None if speed is None else round(speed, 1),
                                        'temp_c': None if temp is None else round(temp, 1)})
        self.active = now
        self.prev_t = t

    def result(self):
        self._close()
        if not self.seen:
            return None
        total = sum(self.count.values())
        points = self.events
        if len(points) > MAX_POINTS:
            step = len(points) / MAX_POINTS
            points = [points[int(i * step)] for i in range(MAX_POINTS)]
        return {'status': 'ok', 'observed_seconds': round(self.observed, 1), 'events_total': total,
                'by_type': {k: {'count': self.count[k], 'seconds': round(self.seconds[k], 1), 'cold_count': self.cold[k]} for k in TYPES},
                'sampled_at': '1 Hz', 'points': points}
