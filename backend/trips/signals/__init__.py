"""Accumulatori dei segnali di un viaggio (WI-163, ADR-0149).

`trip_overview.calculate` scorre una volta le acquisizioni del viaggio (circa una al secondo) e passa a ogni accumulatore un
`Sample`; il risultato di ciascuno finisce in `overview['signals'][NAME]` e, ripulito delle posizioni, nel riassunto del viaggio.

Contratto di un modulo accumulatore:
- `NAME` (chiave in `signals`), `VERSION` (cambiarla ricostruisce i riassunti salvati, senza alzare lo schema del digest),
  `CAN_IDS` (frame da tenere in cache durante la scansione), classe `Accumulator` con:
  - `new_scope()`: cambio di segmento (o di boot): niente integrazione attraverso il confine;
  - `add(sample)`: O(1), nessuna query SQL, nessuna rete; un'eccezione disattiva l'accumulatore per quel viaggio (log);
  - `result()`: dict JSON (o None se non c'è nulla da dire). Le posizioni vanno SOLO sotto la chiave `points`
    (lista di dict con `lat`/`lon`, al massimo qualche centinaio): il riassunto le sposta nella parte privata, che non lascia
    mai il backend (ADR-0110). Le serie lunghe per i grafici (es. profilo altimetrico) vanno sotto `series`: restano solo
    nella panoramica del viaggio e non entrano nel riassunto (che resta piccolo e va a Gemini).
- Fra due campioni lo stesso accumulatore decide il `dt` da `t_us`; sopra 2 s è un buco (regola dei freni, ADR-0142).
"""
import logging

from . import charts, climate, coverage, drive_mode, elevation, grip, speed_limit, tyres

log = logging.getLogger(__name__)

MODULES = (climate, tyres, grip, drive_mode, coverage, elevation, speed_limit, charts)
CAN_IDS = frozenset(can_id for module in MODULES for can_id in module.CAN_IDS)
POINTS_KEY = 'points'
SERIES_KEY = 'series'
POSITION_KEYS = frozenset(('lat', 'lon', 'latitude', 'longitude'))


class Sample:
    """Una acquisizione del viaggio. `frame(can_id, length)` = payload più recente (≤ 2 s) o None; `cache[can_id]` =
    (acquired_us, bytes) dell'ultimo frame visto nel segmento; `position` = (lat, lon) di un fix ≤ 3 s o None;
    `envelopes` = buste wire già decodificate di questa acquisizione (GPS con quota, rete mobile): non ridecodificare;
    `received_ms` = quando il backend ha ricevuto il messaggio più tardivo dell'acquisizione (ritardo di consegna = rete assente,
    il firmware accoda e invia dopo), None se ignoto; `t_ms` = istante sull'orologio del Replay (ms dall'inizio del viaggio, stesso calcolo
    di `TripReplayService.time_ms`), None se ignoto."""
    __slots__ = ('t_us', 'frame', 'cache', 'speed_kmh', 'rpm', 'fuel_l_h', 'wheel_m', 'position', 'envelopes', 'received_ms', 't_ms')

    def __init__(self, t_us, frame, cache, speed_kmh, rpm, fuel_l_h, wheel_m, position, envelopes, received_ms=None, t_ms=None):
        self.t_us, self.frame, self.cache, self.t_ms = t_us, frame, cache, t_ms
        self.speed_kmh, self.rpm, self.fuel_l_h, self.wheel_m = speed_kmh, rpm, fuel_l_h, wheel_m
        self.position, self.envelopes, self.received_ms = position, envelopes, received_ms


def versions():
    return {m.NAME: m.VERSION for m in MODULES}


class Scan:
    """Tutti gli accumulatori di un calcolo; un accumulatore che solleva un'eccezione viene spento (il viaggio resta leggibile)."""

    def __init__(self, modules=MODULES):
        self.items = [[m.NAME, m.Accumulator()] for m in modules]
        self._bind()

    def _bind(self):
        # metodi legati una volta sola: `add` gira a ogni acquisizione, niente getattr per campione
        live = [item for item in self.items if item[1] is not None]
        self._adds = [(item, item[1].add) for item in live]
        self._scopes = [(item, item[1].new_scope) for item in live]

    def new_scope(self):
        for item, fn in self._scopes:
            try:
                fn()
            except Exception:  # noqa: BLE001
                self._fail(item, 'new_scope')

    def add(self, sample):
        for item, fn in self._adds:
            try:
                fn(sample)
            except Exception:  # noqa: BLE001 - un segnale nuovo non deve rompere la panoramica
                self._fail(item, 'add')

    def _fail(self, item, method):
        log.exception('trip signal %s failed in %s: disabled for this trip', item[0], method)
        item[1] = None
        self._bind()

    def result(self):
        out = {}
        for name, accumulator in self.items:
            if accumulator is None:
                out[name] = {'status': 'error'}
                continue
            try:
                value = accumulator.result()
            except Exception:  # noqa: BLE001
                log.exception('trip signal %s failed in result', name)
                value = {'status': 'error'}
            if value is not None:
                out[name] = value
        return out


def split_private(signals):
    """(pubblico, punti): le liste `points` escono dal riassunto pubblico, le `series` non entrano nel riassunto. Un modulo che mette una posizione altrove è un errore:
    il suo risultato pubblico diventa `{'status': 'error'}` (mai una coordinata verso Gemini)."""
    public, points = {}, {}
    for name, value in (signals or {}).items():
        if isinstance(value, dict) and (POINTS_KEY in value or SERIES_KEY in value):
            if POINTS_KEY in value:
                points[name] = value[POINTS_KEY]
            value = {k: v for k, v in value.items() if k not in (POINTS_KEY, SERIES_KEY)}
        if has_position(value):
            log.error('trip signal %s exposes a position outside "points": dropped from the public digest', name)
            value = {'status': 'error'}
        public[name] = value
    return public, points


def has_position(value):
    if isinstance(value, dict):
        return any(k in POSITION_KEYS or has_position(v) for k, v in value.items())
    if isinstance(value, (list, tuple)):
        return any(has_position(v) for v in value)
    return False
