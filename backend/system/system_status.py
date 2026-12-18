"""State of the system: one sample a minute of database, disk, memory, MQTT and queues, health checks and history (ADR-0123).

Everything here only reads: the sampler never changes the data it measures, a collector that fails turns into a visible
"not readable" check instead of an error, and the log of samples (`system_samples`) is the only thing it writes.
"""
import logging
import os
import shutil
import threading
import time
from pathlib import Path

log = logging.getLogger(__name__)

SAMPLE_S = 60
KEEP_MS = 14 * 86_400_000
GAP_MS = 5 * 60_000            # two samples further apart than this are a hole (monitor stopped), not a rate
DIR_SIZE_TTL_S = 600
# range -> (length ms, bucket ms)
RANGES = {'1h': (3_600_000, 60_000), '24h': (86_400_000, 900_000), '7d': (7 * 86_400_000, 3_600_000), '14d': (14 * 86_400_000, 10_800_000)}
LEVELS = {'ok': 0, 'info': 0, 'warning': 1, 'critical': 2}
DISK_WARNING_PERCENT = 15
DISK_CRITICAL_PERCENT = 5
LAST_DATA_IDLE_MS = 120_000    # an ESP silent for longer is "resting", which is normal with the car parked

SCHEMA = """
CREATE TABLE IF NOT EXISTS system_samples (
    at_ms INTEGER PRIMARY KEY,
    process_start_ms INTEGER NOT NULL,
    db_bytes INTEGER, wal_bytes INTEGER, disk_free_bytes INTEGER, disk_total_bytes INTEGER,
    rss_bytes INTEGER, load1 REAL,
    messages_total INTEGER, last_seen_ms INTEGER,
    mqtt_connected INTEGER, queue_depth INTEGER, queue_capacity INTEGER, lag_ms REAL,
    mqtt_accepted INTEGER, mqtt_rejected INTEGER, mqtt_dropped INTEGER, storage_errors INTEGER,
    outbox_pending INTEGER, outbox_failed INTEGER
);
"""
COLUMNS = ('db_bytes', 'wal_bytes', 'disk_free_bytes', 'disk_total_bytes', 'rss_bytes', 'load1', 'messages_total', 'last_seen_ms',
           'mqtt_connected', 'queue_depth', 'queue_capacity', 'lag_ms', 'mqtt_accepted', 'mqtt_rejected', 'mqtt_dropped',
           'storage_errors', 'outbox_pending', 'outbox_failed')


def now_ms():
    return int(time.time() * 1000)


def process_rss_bytes():
    """Resident memory of this process (Linux, where the backend runs); None elsewhere."""
    try:
        with open('/proc/self/status', encoding='ascii') as status:
            for line in status:
                if line.startswith('VmRSS:'):
                    return int(line.split()[1]) * 1024
    except (OSError, ValueError, IndexError):
        pass
    return None


def dir_size(path):
    total = 0
    try:
        for entry in Path(path).rglob('*'):
            try:
                if entry.is_file():
                    total += entry.stat().st_size
            except OSError:
                continue
    except OSError:
        return None
    return total


class SystemMonitor:
    def __init__(self, storage, *, clock=now_ms, mqtt_health=None, outbox=None, ai=None, analytics=None, events=None, cache_dirs=None):
        self.storage, self._clock = storage, clock
        self.mqtt_health, self.outbox, self.ai, self.analytics, self.events = mqtt_health, outbox, ai, analytics, events
        self.cache_dirs = dict(cache_dirs or {})   # name -> directory, set by main for the map caches and attachments
        self.process_start_ms = clock()
        self.latest = None
        self._dir_sizes = {}
        self._stop = threading.Event()
        self._thread = None
        path = getattr(storage, '_path', '') or ''
        self.in_memory = path in ('', ':memory:') or path.startswith('file::memory:')
        self.db_path = None if self.in_memory else Path(path)
        with storage._lock:
            ready = storage.connection.execute("SELECT 1 FROM sqlite_master WHERE name='system_samples'").fetchone()
        if not ready:
            with storage._lock, storage.connection:
                storage.connection.executescript(SCHEMA)

    # ---- collection --------------------------------------------------------------------
    def collect(self, now):
        """One reading of everything measured; a missing source is None, never an exception."""
        sample = {'at_ms': now, 'process_start_ms': self.process_start_ms}
        if self.db_path is not None:
            try:
                sample['db_bytes'] = self.db_path.stat().st_size
                wal = Path(str(self.db_path) + '-wal')
                sample['wal_bytes'] = wal.stat().st_size if wal.exists() else 0
                usage = shutil.disk_usage(self.db_path.parent)
                sample['disk_free_bytes'], sample['disk_total_bytes'] = usage.free, usage.total
            except OSError:
                pass
        sample['rss_bytes'] = process_rss_bytes()
        try:
            sample['load1'] = os.getloadavg()[0]
        except (AttributeError, OSError):
            sample['load1'] = None
        try:
            with self.storage.reader() as c:
                sample['messages_total'] = c.execute('SELECT COALESCE(MAX(id),0) FROM messages').fetchone()[0]
                sample['last_seen_ms'] = c.execute('SELECT MAX(last_seen_ms) FROM devices').fetchone()[0]
        except Exception:  # noqa: BLE001 - a reading that fails is reported, not raised
            log.warning('system sample: database not readable', exc_info=True)
        health = self._call(self.mqtt_health) or {}
        if health.get('enabled'):
            sample.update(mqtt_connected=int(bool(health.get('connected') and health.get('subscribed'))), queue_depth=health.get('queue_depth'),
                          queue_capacity=health.get('queue_capacity'), lag_ms=health.get('lag_ms'), mqtt_accepted=health.get('accepted'),
                          mqtt_rejected=health.get('rejected'),
                          mqtt_dropped=(health.get('dropped_full') or 0) + (health.get('dropped_oversize') or 0) + (health.get('dropped_stopped') or 0),
                          storage_errors=health.get('storage_errors'))
        outbox = self._call(getattr(self.outbox, 'status', None)) if self.outbox is not None else None
        if outbox:
            sample['outbox_pending'], sample['outbox_failed'] = outbox.get('pending'), outbox.get('failed')
        return sample

    @staticmethod
    def _call(function):
        try:
            return function() if function else None
        except Exception:  # noqa: BLE001
            log.warning('system status source failed', exc_info=True)
            return None

    def sample(self, now=None):
        now = self._clock() if now is None else now
        values = self.collect(now)
        self.latest = values
        with self.storage.neutral_write() as c:   # nessuna lettura in cache usa system_samples: non la svuota
            c.execute('INSERT OR REPLACE INTO system_samples(at_ms,process_start_ms,' + ','.join(COLUMNS) + ') VALUES(?,?,' + ','.join('?' * len(COLUMNS)) + ')',
                      (now, self.process_start_ms, *(values.get(name) for name in COLUMNS)))
            c.execute('DELETE FROM system_samples WHERE at_ms<?', (now - KEEP_MS - 3_600_000,))
        return values

    def _work(self):
        while True:
            try:
                self.sample()
            except Exception:  # noqa: BLE001 - monitoring must never die
                log.exception('system sample failed')
            if self._stop.wait(SAMPLE_S):
                return

    def start(self):
        if self._thread is None:
            self._thread = threading.Thread(target=self._work, name='system-monitor', daemon=True)
            self._thread.start()

    def close(self):
        self._stop.set()
        if self._thread is not None:
            self._thread.join(5)

    # ---- history -------------------------------------------------------------------------
    def history(self, span, now=None):
        """Series for the charts: messages per minute, sizes, disk, memory, queue, lag and MQTT discards per bucket."""
        now = self._clock() if now is None else now
        span = span if span in RANGES else '24h'
        length, bucket = RANGES[span]
        end = (now // bucket + 1) * bucket
        start = end - length
        with self.storage.reader() as c:
            rows = c.execute('SELECT * FROM system_samples WHERE at_ms>=? AND at_ms<? ORDER BY at_ms', (start - bucket, end)).fetchall()
        series = [{'t': start + i * bucket, 'messages_per_min': None, 'db_bytes': None, 'wal_bytes': None, 'disk_free_bytes': None,
                   'rss_bytes': None, 'queue_max': None, 'lag_max_ms': None, 'dropped': 0, 'rejected': 0, 'storage_errors': 0,
                   'connected_pct': None, 'samples': 0, '_msgs': 0, '_known_min': 0.0, '_up': 0}
                  for i in range(length // bucket)]
        previous = None
        for row in rows:
            if row['at_ms'] >= start:
                point = series[(row['at_ms'] - start) // bucket]
                point['samples'] += 1
                for key, column in (('db_bytes', 'db_bytes'), ('wal_bytes', 'wal_bytes'), ('disk_free_bytes', 'disk_free_bytes')):
                    if row[column] is not None:
                        point[key] = row[column]                         # the last reading of the bucket
                for key, column in (('rss_bytes', 'rss_bytes'), ('queue_max', 'queue_depth'), ('lag_max_ms', 'lag_ms')):
                    if row[column] is not None:
                        point[key] = row[column] if point[key] is None else max(point[key], row[column])
                if row['mqtt_connected'] is not None:
                    point['_up'] += row['mqtt_connected']
                    point['connected_pct'] = 0                         # marked: filled below from _up / samples
                if previous is not None and 0 < row['at_ms'] - previous['at_ms'] <= GAP_MS:
                    minutes = (row['at_ms'] - previous['at_ms']) / 60_000
                    if row['messages_total'] is not None and previous['messages_total'] is not None:
                        point['_msgs'] += max(0, row['messages_total'] - previous['messages_total'])
                        point['_known_min'] += minutes
                    if row['process_start_ms'] == previous['process_start_ms']:   # counters restart with the process
                        for key, column in (('dropped', 'mqtt_dropped'), ('rejected', 'mqtt_rejected'), ('storage_errors', 'storage_errors')):
                            if row[column] is not None and previous[column] is not None:
                                point[key] += max(0, row[column] - previous[column])
            previous = row
        for point in series:
            if point['_known_min']:
                point['messages_per_min'] = round(point['_msgs'] / point['_known_min'], 2)
            if point['connected_pct'] is not None and point['samples']:
                point['connected_pct'] = round(point['_up'] / point['samples'] * 100)
            for key in ('_msgs', '_known_min', '_up'):
                del point[key]
        return {'range': span, 'from_ms': start, 'to_ms': end, 'bucket_ms': bucket, 'sample_every_s': SAMPLE_S, 'series': series,
                'first_sample_ms': rows[0]['at_ms'] if rows else None}

    # ---- status ----------------------------------------------------------------------------
    def _growth(self, now):
        """(bytes per day, messages in the last 24 h) from the stored samples; None until there is enough history."""
        with self.storage.reader() as c:
            first = c.execute('SELECT at_ms,db_bytes,wal_bytes,messages_total FROM system_samples WHERE at_ms>=? ORDER BY at_ms LIMIT 1',
                              (now - 7 * 86_400_000,)).fetchone()
            day = c.execute('SELECT messages_total FROM system_samples WHERE at_ms>=? ORDER BY at_ms LIMIT 1', (now - 86_400_000,)).fetchone()
        per_day = None
        latest = self.latest or {}
        if first and latest.get('db_bytes') is not None and first['db_bytes'] is not None and now - first['at_ms'] >= 6 * 3_600_000:
            grown = (latest['db_bytes'] + (latest.get('wal_bytes') or 0)) - (first['db_bytes'] + (first['wal_bytes'] or 0))
            per_day = grown / ((now - first['at_ms']) / 86_400_000)
        messages_24h = None
        if day and day['messages_total'] is not None and latest.get('messages_total') is not None and day['messages_total'] <= latest['messages_total']:
            messages_24h = latest['messages_total'] - day['messages_total']
        return per_day, messages_24h

    def _cache_sizes(self, now):
        items = []
        for name, path in self.cache_dirs.items():
            cached = self._dir_sizes.get(name)
            if cached is None or now - cached[1] > DIR_SIZE_TTL_S * 1000:
                cached = (dir_size(path), now)
                self._dir_sizes[name] = cached
            items.append({'name': name, 'bytes': cached[0]})
        return items

    def status(self, now=None):
        now = self._clock() if now is None else now
        current = self.collect(now)
        self.latest = current
        per_day, messages_24h = self._growth(now)
        free, total = current.get('disk_free_bytes'), current.get('disk_total_bytes')
        days_to_full = free / per_day if per_day and per_day > 0 and free is not None else None
        devices = []
        try:
            with self.storage.reader() as c:
                devices = [{'device_id': r['device_id'], 'last_seen_ms': r['last_seen_ms'], 'age_ms': max(0, now - r['last_seen_ms'])}
                           for r in c.execute('SELECT device_id,last_seen_ms FROM devices ORDER BY last_seen_ms DESC LIMIT 20')]
        except Exception:  # noqa: BLE001
            log.warning('system status: devices not readable', exc_info=True)
        health = self._call(self.mqtt_health) or {}
        outbox = (self._call(getattr(self.outbox, 'status', None)) if self.outbox is not None else None) or {}
        gemini = self._call(getattr(self.ai, 'status', None)) if self.ai is not None else None
        caches = self._cache_sizes(now)
        checks = self._checks(now, current, health, outbox, gemini, devices, free, total, days_to_full)
        level = max((c['level'] for c in checks), key=lambda name: LEVELS[name], default='ok')
        return {'generated_ms': now, 'process_start_ms': self.process_start_ms, 'uptime_ms': now - self.process_start_ms,
                'overall': {'level': 'ok' if level == 'info' else level, 'warnings': sum(c['level'] == 'warning' for c in checks),
                            'critical': sum(c['level'] == 'critical' for c in checks)},
                'data': {'db_bytes': current.get('db_bytes'), 'wal_bytes': current.get('wal_bytes'), 'disk_free_bytes': free, 'disk_total_bytes': total,
                         'rss_bytes': current.get('rss_bytes'), 'load1': current.get('load1'), 'messages_total': current.get('messages_total'),
                         'messages_24h': messages_24h, 'growth_bytes_per_day': per_day, 'days_to_full': days_to_full,
                         'queue_depth': current.get('queue_depth'), 'queue_capacity': current.get('queue_capacity'), 'lag_ms': current.get('lag_ms'),
                         'mqtt_connected': current.get('mqtt_connected')},
                'devices': devices, 'checks': checks, 'caches': caches, 'components': self._components(health, outbox, gemini)}

    def _checks(self, now, current, health, outbox, gemini, devices, free, total, days_to_full):
        checks = []

        def add(identifier, label, level, detail):
            checks.append({'id': identifier, 'label': label, 'level': level, 'detail': detail})
        newest = devices[0] if devices else None
        if newest is None:
            add('data', "Dati dall'auto", 'info', 'Nessun dispositivo ha ancora inviato dati.')
        elif newest['age_ms'] <= LAST_DATA_IDLE_MS:
            add('data', "Dati dall'auto", 'ok', f"Ultimo dato {round(newest['age_ms'] / 1000)} s fa.")
        else:
            add('data', "Dati dall'auto", 'info', f"Nessun dato da {format_age(newest['age_ms'])}: normale con l'auto ferma e il quadro spento.")
        if not health.get('enabled'):
            add('mqtt', 'Collegamento MQTT', 'info', 'Non attivo in questa esecuzione.')
        else:
            down = not (health.get('connected') and health.get('subscribed') and health.get('network_running') and health.get('worker_alive', True))
            error = health.get('worker_error') or health.get('network_error')
            if down or error:
                add('mqtt', 'Collegamento MQTT', 'critical', str(error or health.get('last_disconnect_reason') or 'Non collegato al broker.')[:200])
            else:
                add('mqtt', 'Collegamento MQTT', 'ok', f"Collegato; {health.get('accepted', 0)} messaggi ricevuti da quando il backend è partito.")
            capacity, depth = health.get('queue_capacity') or 0, health.get('queue_depth') or 0
            slow = health.get('lag_ms', 0) > health.get('lag_budget_ms', float('inf'))
            if capacity and depth / capacity >= 0.8 or slow:
                add('queue', 'Coda di elaborazione', 'warning', f"Coda {depth}/{capacity}, ritardo {round(health.get('lag_ms', 0))} ms: l'elaborazione non tiene il passo.")
            else:
                add('queue', 'Coda di elaborazione', 'ok', f'Coda {depth}/{capacity}, ritardo {round(health.get("lag_ms", 0))} ms.')
            lost = (health.get('dropped_full') or 0) + (health.get('dropped_oversize') or 0) + (health.get('storage_errors') or 0)
            add('discards', 'Messaggi scartati', 'warning' if lost else 'ok',
                f'{lost} scartati o con errore di salvataggio da quando il backend è partito.' if lost else 'Nessuno scarto dall\'avvio.')
        if free is None or not total:
            add('disk', 'Spazio su disco', 'info', 'Non misurabile (database in memoria).')
        else:
            percent = free / total * 100
            level = 'critical' if percent < DISK_CRITICAL_PERCENT else 'warning' if percent < DISK_WARNING_PERCENT else 'ok'
            tail = f' Al ritmo attuale si riempie tra circa {round(days_to_full)} giorni.' if days_to_full is not None and days_to_full < 365 else ''
            add('disk', 'Spazio su disco', level, f'{percent:.0f} % libero ({format_bytes(free)} su {format_bytes(total)}).{tail}')
        analytics = self.analytics
        if analytics is not None:
            error = getattr(analytics, 'worker_error', None)
            alive = getattr(getattr(analytics, '_thread', None), 'is_alive', lambda: True)()
            if error or not alive:
                add('analytics', 'Analisi dei viaggi', 'critical' if not alive else 'warning', str(error or 'Il thread di analisi non è attivo.')[:200])
            else:
                add('analytics', 'Analisi dei viaggi', 'ok', 'In esecuzione.')
        if outbox:
            if not outbox.get('enabled'):
                add('telegram', 'Telegram', 'info', 'Non configurato.')
            elif outbox.get('failed'):
                add('telegram', 'Telegram', 'warning', f"{outbox['failed']} messaggi non consegnati; ultimo errore: {outbox.get('last_error') or 'n/d'}.")
            else:
                add('telegram', 'Telegram', 'ok', f"{outbox.get('pending', 0)} in coda, {outbox.get('sent', 0)} inviati in totale.")
        if gemini is not None:
            if not gemini.get('enabled'):
                add('assistant', 'Assistente (Gemini)', 'info', 'Spento: manca la chiave.')
            else:
                models = gemini.get('models') or []
                usable = [m for m in models if not m.get('disabled') and not m.get('exhausted')]
                if models and not usable:
                    add('assistant', 'Assistente (Gemini)', 'warning', 'Nessun modello utilizzabile oggi (quota esaurita o modelli disattivati).')
                else:
                    add('assistant', 'Assistente (Gemini)', 'ok', f"{len(usable)} modelli utilizzabili su {len(models)}.")
        return checks

    def _components(self, health, outbox, gemini):
        items = []
        if health.get('enabled'):
            items.append({'name': 'Ricezione MQTT', 'state': 'ok' if health.get('healthy') else 'warning',
                          'detail': f"{health.get('accepted', 0)} accettati, {health.get('duplicates', 0)} doppi, {health.get('rejected', 0)} rifiutati; "
                                    f"{health.get('reconnects', 0)} riconnessioni"})
        if self.analytics is not None:
            items.append({'name': 'Analisi dei viaggi', 'state': 'warning' if getattr(self.analytics, 'worker_error', None) else 'ok',
                          'detail': f"{getattr(self.analytics, 'worker_failures', 0)} errori del thread, {len(getattr(self.analytics, '_dirty_devices', []))} dispositivi in attesa"})
        if outbox:
            items.append({'name': 'Invio Telegram', 'state': 'warning' if outbox.get('failed') else 'ok',
                          'detail': f"{outbox.get('pending', 0)} in coda, {outbox.get('failed', 0)} falliti, {outbox.get('dropped', 0)} scartati"})
        if gemini is not None:
            items.append({'name': 'Assistente', 'state': 'ok' if gemini.get('enabled') else 'info',
                          'detail': f"{len(gemini.get('models') or [])} modelli in catena, {gemini.get('stored_insights', 0)} commenti salvati"})
        return items


def format_bytes(value):
    value = float(value)
    for unit in ('B', 'KB', 'MB', 'GB', 'TB'):
        if value < 1024 or unit == 'TB':
            return f'{value:.0f} {unit}' if unit == 'B' else f'{value:.1f} {unit}'.replace('.', ',')
        value /= 1024


def format_age(ms):
    minutes = round(ms / 60_000)
    if minutes < 60:
        return f'{max(1, minutes)} min'
    hours = minutes / 60
    return f'{hours:.0f} h' if hours < 48 else f'{hours / 24:.0f} giorni'
