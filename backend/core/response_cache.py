"""Cache in memoria delle risposte GET pesanti sui viaggi (ADR-0125).

Esatta, non a tempo: ogni voce vale finché `storage.data_version()` non cambia, cioè finché nessun
commit (ingest, analytics, API) ha toccato il database. Con DB in memoria (test) è disattivata.
I commit neutri (`TelemetryStorage.neutral_write`: campioni di sistema ogni minuto, rinnovo delle sessioni) toccano solo
tabelle che queste letture non usano e non la svuotano: prima, ad auto ferma, una voce durava al massimo un minuto.
Limitata per numero di voci e per byte serializzati; i risultati non vengono mai modificati dai chiamanti.
Due richieste uguali nello stesso momento fanno un solo calcolo: la seconda aspetta la prima (la pagina di un viaggio
chiede la stessa panoramica per la mappa e per le schede; il proxy chiude a 15 s e un calcolo doppio raddoppia il tempo).
"""
import json
import threading
import weakref
from collections import OrderedDict

INSTANCES = weakref.WeakValueDictionary()   # nome → cache, per le metriche (wave_response_cache_*)


class ResponseCache:
    def __init__(self, storage, max_entries=64, max_bytes=64 << 20, name=None):
        if name:
            INSTANCES[name] = self
        self.storage = storage
        self.max_entries = max_entries
        self.max_bytes = max_bytes
        self._lock = threading.Lock()
        self._entries: OrderedDict = OrderedDict()
        self._bytes = 0
        self._version = None
        self._running: dict = {}   # chiave → (versione, evento, esito) del calcolo in corso
        self.hits = self.misses = self.shared = 0

    def _sync(self, version):
        # Chiamare con il lock preso: un cambio di versione svuota tutto, salvo se in mezzo ci sono solo commit neutri.
        if self._version is not None and version < self._version:
            return   # letta prima che un altro thread vedesse un commit più nuovo (sempre dalla stessa connessione: cresce)
        if version != self._version:
            if not self.storage.same_content(self._version, version):
                self._entries.clear()
                self._bytes = 0
            self._version = version

    def size(self):
        with self._lock:
            return len(self._entries), self._bytes

    def get_or_compute(self, key, compute):
        version = self.storage.data_version()
        if version is None:
            return compute()
        with self._lock:
            self._sync(version)
            hit = self._entries.get(key)
            if hit is not None:
                self._entries.move_to_end(key)
                self.hits += 1
                return hit[0]
            running = self._running.get(key)
            if running is not None and self.storage.same_content(running[0], version):
                self.shared += 1
            else:
                running = None
                mine = (version, threading.Event(), {})
                self._running[key] = mine
                self.misses += 1
        if running is not None:
            running[1].wait()
            if 'result' in running[2]:
                return running[2]['result']
            return compute()   # il primo calcolo è fallito: questo ripete e solleva il suo errore
        try:
            result = compute()
            mine[2]['result'] = result
        finally:
            mine[1].set()
            with self._lock:
                if self._running.get(key) is mine:
                    del self._running[key]
        # Se nel frattempo è arrivato un commit non neutro il risultato può mescolare stati: non si conserva.
        now = self.storage.data_version()
        if not self.storage.same_content(version, now):
            return result
        size = len(json.dumps(result))
        if size > self.max_bytes // 4:
            return result
        with self._lock:
            self._sync(now)
            if not self.storage.same_content(now, self._version):
                return result   # un altro thread ha già visto un commit più nuovo: questo risultato è vecchio
            if key not in self._entries:
                self._entries[key] = (result, size)
                self._bytes += size
                while len(self._entries) > self.max_entries or self._bytes > self.max_bytes:
                    _, (_, dropped) = self._entries.popitem(last=False)
                    self._bytes -= dropped
        return result
