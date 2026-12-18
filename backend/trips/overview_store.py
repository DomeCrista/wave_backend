"""Panoramica del viaggio salvata su disco e preparata a fine viaggio (WI-175, ADR-0160).

`trip_overview.calculate` rilegge e decodifica tutto il grezzo di un viaggio: costa da 0,3 s a decine di secondi. Il
risultato dei viaggi `COMPLETED` si salva in `trip_overviews` (JSON zlib) e vale finché non cambiano i confini del viaggio
(`boundary_version`), la versione del calcolo (`OVERVIEW_VERSION` + versioni degli accumulatori, ADR-0149) e il numero di
manovre del viaggio (gli ultimi pacchetti arrivano dopo la chiusura). Viaggi in corso o parziali non si salvano mai.

Il grezzo resta immutabile: la tabella è una proiezione ricalcolabile e non entra in nessuna migrazione (`CREATE TABLE IF NOT
EXISTS` solo se manca, come `trip_digests`; nessun cambio di `user_version`).
"""
import json
import logging
import os
import threading
import time
import zlib

from backend.driving.driving_v3_storage import _key
from backend.trips import signals as trip_signals

log = logging.getLogger(__name__)

OVERVIEW_VERSION = 'overview-1'   # alzare quando cambia il significato dei campi della panoramica (non degli accumulatori: hanno la loro VERSION)

SCHEMA = """
CREATE TABLE IF NOT EXISTS trip_overviews(
    trip_id INTEGER PRIMARY KEY,
    device_id TEXT NOT NULL,
    boundary_version INTEGER NOT NULL,
    calc_version TEXT NOT NULL,
    built_at_ms INTEGER NOT NULL,
    payload BLOB NOT NULL);
"""

BACKFILL_PAUSE_S = 2.0        # fra un viaggio e l'altro
BACKFILL_BUSY_PAUSE_S = 30.0  # ingest o database sotto carico
BACKFILL_IDLE_S = 900.0       # niente da fare: nuova scansione fra un quarto d'ora (versioni cambiate, viaggi modificati)
INGEST_RECENT_MS = 15_000     # un messaggio più recente = l'auto sta trasmettendo: il backfill aspetta
BACKFILL_START_DELAY_S = 90.0 # lascia finire l'avvio (analisi dei viaggi, warm-up della Live)


def now_ms():
    return time.time_ns() // 1_000_000


def calc_version():
    """Versione canonica del calcolo: cambia se cambia la panoramica o la versione di un accumulatore."""
    return OVERVIEW_VERSION + ':' + json.dumps(trip_signals.versions(), sort_keys=True, separators=(',', ':'))


def backfill_enabled():
    return os.environ.get('WAVECAR_OVERVIEW_BACKFILL', '1').strip() != '0'


def maneuver_count(c, device, segments):
    """Manovre del viaggio (stessi criteri di `trip_maneuvers`, senza decodificare le proiezioni)."""
    ids = set()
    for seg in segments:
        ids.update(r[0] for r in c.execute(
            'SELECT id FROM maneuvers WHERE device_id=? AND boot_id=? AND start_key>=? AND start_key<=? ORDER BY start_key LIMIT 5000',
            (device, seg['boot_id'], _key(seg['start_us']), _key(seg['end_us']))))
    return len(ids)


class OverviewStore:
    def __init__(self, storage, clock=now_ms):
        self.storage, self._clock = storage, clock
        self._locks = {}
        self._guard = threading.Lock()
        self.hits = self.computed = 0
        self.errors = {'compute': 0, 'save': 0, 'digest': 0}
        self.missing_trips = None   # impostato dal backfill dopo ogni scansione
        with storage._lock:
            ready = storage.connection.execute("SELECT 1 FROM sqlite_master WHERE name='trip_overviews'").fetchone()
        if not ready:
            with storage._lock, storage.connection:
                storage.connection.executescript(SCHEMA)

    def trip_lock(self, trip_id):
        """Un calcolo alla volta per viaggio: pagina, riassunto e fine viaggio non calcolano due volte."""
        with self._guard:
            return self._locks.setdefault(trip_id, threading.Lock())

    # ---- lettura / scrittura -------------------------------------------------------------------------------------------
    def stored_versions(self, device):
        """trip_id → (boundary_version, calc_version) senza toccare il payload."""
        with self.storage.reader() as c:
            return {r[0]: (r[1], r[2]) for r in c.execute(
                'SELECT trip_id,boundary_version,calc_version FROM trip_overviews WHERE device_id=?', (device,))}

    def get(self, history, device, trip):
        """La panoramica salvata se è ancora valida per `trip` (snapshot di `history.snapshots`), altrimenti None."""
        with self.storage.reader() as c:
            row = c.execute('SELECT device_id,boundary_version,calc_version,payload FROM trip_overviews WHERE trip_id=?',
                            (trip['id'],)).fetchone()
            if (row is None or row['device_id'] != device or row['boundary_version'] != trip['boundary_version']
                    or row['calc_version'] != calc_version()):
                return None
            try:
                overview = json.loads(zlib.decompress(row['payload']))
            except (zlib.error, ValueError):
                log.warning('overview of trip %s unreadable: recalculated', trip['id'])
                return None
            total = (overview.get('maneuvers_total') or {}).get('total')
            if total != maneuver_count(c, device, trip['segments']):
                return None   # pacchetti di manovre arrivati dopo il calcolo
        overview['version'] = history.etag(trip)   # nome e note non cambiano il contenuto ma cambiano la versione
        return overview

    def put(self, device, trip, overview):
        payload = zlib.compress(json.dumps(overview, separators=(',', ':')).encode(), 6)
        # Nessuna lettura in cache usa questa tabella: il commit non svuota la cache delle risposte (ADR-0125).
        with self.storage.neutral_write() as c:
            c.execute(
                """INSERT INTO trip_overviews(trip_id,device_id,boundary_version,calc_version,built_at_ms,payload) VALUES(?,?,?,?,?,?)
                   ON CONFLICT(trip_id) DO UPDATE SET device_id=excluded.device_id,boundary_version=excluded.boundary_version,
                   calc_version=excluded.calc_version,built_at_ms=excluded.built_at_ms,payload=excluded.payload""",
                (trip['id'], device, trip['boundary_version'], calc_version(), self._clock(), payload))

    def table_bytes(self):
        with self.storage.reader() as c:
            return c.execute('SELECT COALESCE(SUM(length(payload)),0) FROM trip_overviews').fetchone()[0]


class OverviewBackfill:
    """Prepara in background panoramica e riassunto dei viaggi chiusi che non li hanno aggiornati, dal più recente.

    Un viaggio alla volta, con pausa; più lunga se `busy()` dice che ingest o database sono sotto carico.
    Disattivabile con `WAVECAR_OVERVIEW_BACKFILL=0`."""

    def __init__(self, storage, history, store, digests, pause_s=BACKFILL_PAUSE_S, busy_pause_s=BACKFILL_BUSY_PAUSE_S,
                 idle_s=BACKFILL_IDLE_S, start_delay_s=BACKFILL_START_DELAY_S, busy=None):
        self.storage, self.history, self.store, self.digests = storage, history, store, digests
        self.pause_s, self.busy_pause_s, self.idle_s, self.start_delay_s = pause_s, busy_pause_s, idle_s, start_delay_s
        self.busy = busy   # callable → True se il backend è sotto carico (impostato da main)
        self._stop = threading.Event()
        self._thread = None
        self._failed = {}   # trip_id → boundary_version già fallito: non si ripete finché non cambia (o al riavvio)

    def missing(self):
        """[(device, trip_id)] dei viaggi chiusi senza panoramica o riassunto aggiornati, dal più recente."""
        current, found = calc_version(), []
        with self.storage.reader() as c:
            devices = [r[0] for r in c.execute('SELECT device_id FROM devices')]
        for device in devices:
            with self.storage.reader() as c:
                trips = self.history.snapshots(c, device)
            stored = self.store.stored_versions(device)
            for trip_id in self.digests.completed_trip_ids(device):
                trip = trips.get(str(trip_id))
                if trip is None or trip['state'] != 'COMPLETED' or self._failed.get(trip_id) == trip['boundary_version']:
                    continue
                if stored.get(trip_id) != (trip['boundary_version'], current) or not self.digests.is_current(trip_id, trip['boundary_version']):
                    found.append((device, trip_id))
        found.sort(key=lambda item: -item[1])
        return found

    def step(self):
        """Prepara il viaggio mancante più recente; True se ha lavorato, False se non c'è altro (o è stato fermato)."""
        todo = self.missing()
        self.store.missing_trips = len(todo)
        if not todo or self._stop.is_set():
            return False
        device, trip_id = todo[0]
        try:
            from backend.trips.trip_overview import calculate_cached
            calculate_cached(self.history, self.store, device, trip_id)
            self.digests.digest(device, trip_id)
            self.store.missing_trips = len(todo) - 1
        except Exception:  # noqa: BLE001 - un viaggio rotto non ferma gli altri
            self.store.errors['digest'] += 1
            log.exception('overview backfill of trip %s failed', trip_id)
            with self.storage.reader() as c:
                trip = self.history.snapshots(c, device).get(str(trip_id))
            self._failed[trip_id] = trip['boundary_version'] if trip else None
        return True

    def drain(self):
        """Prepara tutti i mancanti senza pause (test e uso manuale); si ferma allo stop."""
        done = 0
        while not self._stop.is_set() and self.step():
            done += 1
        return done

    def _work(self):
        if self._stop.wait(self.start_delay_s):
            return
        while not self._stop.is_set():
            if self._busy():   # niente lavoro mentre ingest o database sono sotto carico
                if self._stop.wait(self.busy_pause_s):
                    return
                continue
            try:
                worked = self.step()
            except Exception:  # noqa: BLE001 - il backfill non deve morire
                log.exception('overview backfill scan failed')
                worked = False
            if self._stop.wait(self.pause_s if worked else self.idle_s):
                return

    def _busy(self):
        """Ingest sotto carico (coda MQTT piena o in ritardo, da `busy`) o messaggi in arrivo adesso (auto in marcia)."""
        try:
            if self.busy is not None and self.busy():
                return True
            with self.storage.reader() as c:
                last = c.execute('SELECT received_at_ms FROM messages ORDER BY id DESC LIMIT 1').fetchone()
            return bool(last and last[0] is not None and now_ms() - last[0] < INGEST_RECENT_MS)
        except Exception:  # noqa: BLE001
            return False

    def start(self):
        if self._thread is None and backfill_enabled():
            self._thread = threading.Thread(target=self._work, name='overview-backfill', daemon=True)
            self._thread.start()

    def close(self):
        self._stop.set()
        if self._thread is not None:
            self._thread.join(5)


def mqtt_busy(health):
    """True se la coda MQTT è quasi piena o il ritardo supera il budget (stessi limiti di `backend_overloaded`)."""
    from backend.notify.system_events import OVERLOAD_QUEUE_RATIO

    def busy():
        h = health() or {}
        capacity = h.get('queue_capacity') or 0
        return bool(h.get('enabled') and ((capacity > 0 and h.get('queue_depth', 0) / capacity >= OVERLOAD_QUEUE_RATIO)
                                          or h.get('lag_ms', 0) > h.get('lag_budget_ms', float('inf'))))
    return busy
