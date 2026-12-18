"""Collettori delle metriche di stato (WI-148, ADR-0134): leggono servizi e DB solo in lettura al momento dello scrape.

Le letture costose hanno una cache (`ttl`): uno scrape ogni 15 s non deve pesare sulla connessione SQLite condivisa con l'ingest.
Una sorgente assente (servizio spento, test senza MQTT) non produce serie; una che fallisce è contata dal registro.
"""
import gc
import os
import shutil
import threading
import time
from pathlib import Path

from backend.core import version as backend_version
from backend.system.metrics import Family
from backend.system.system_status import process_rss_bytes

LIVE_RECENT_MS = 120_000      # oltre, l'auto è ferma: niente lettura della proiezione live
LEVELS_SECONDS = 1000.0


def now_ms():
    return time.time_ns() // 1_000_000


class cached:
    """Ricalcola `function()` al massimo ogni `ttl` secondi; l'errore non viene messo in cache."""

    def __init__(self, ttl, function, clock=time.monotonic):
        self.ttl, self.function, self.clock = ttl, function, clock
        self._value, self._at = None, None
        self._lock = threading.Lock()

    def __call__(self):
        with self._lock:
            now = self.clock()
            if self._at is None or now - self._at >= self.ttl:
                self._value = list(self.function() or ())
                self._at = now
            return self._value


def gauge(name, help_text, labels=()):
    return Family(name, 'gauge', help_text, labels)


def counter(name, help_text, labels=()):
    return Family(name, 'counter', help_text, labels)


# ---- processo -----------------------------------------------------------------------------------------------------
def process_families(started_s):
    times = os.times()
    fds = None
    try:
        fds = len(os.listdir('/proc/self/fd'))
    except OSError:
        pass
    families = [
        gauge('wave_build_info', 'Versione del backend in esecuzione', ('version', 'build')).add(
            1, version=backend_version.VERSION, build=backend_version.BUILD or ''),
        gauge('wave_process_start_time_seconds', 'Avvio del processo (epoch)').add(started_s),
        gauge('wave_process_resident_memory_bytes', 'Memoria residente del processo').add(process_rss_bytes()),
        counter('wave_process_cpu_seconds_total', 'CPU usata dal processo (utente + sistema)').add(times.user + times.system),
        gauge('wave_process_threads', 'Thread Python attivi').add(threading.active_count()),
        gauge('wave_process_open_fds', 'File descriptor aperti').add(fds),
    ]
    gc_family = counter('wave_python_gc_collections_total', 'Raccolte del garbage collector', ('generation',))
    for generation, stats in enumerate(gc.get_stats()):
        gc_family.add(stats.get('collections'), generation=generation)
    families.append(gc_family)
    try:
        load = os.getloadavg()
        load_family = gauge('wave_host_load_average', 'Load average della macchina', ('window',))
        for window, value in zip(('1m', '5m', '15m'), load):
            load_family.add(value, window=window)
        families.append(load_family)
    except (AttributeError, OSError):
        pass
    return families


# ---- MQTT ---------------------------------------------------------------------------------------------------------
MQTT_GAUGES = (('connected', 'wave_mqtt_connected', 'Collegato al broker (1/0)'),
               ('subscribed', 'wave_mqtt_subscribed', 'Iscritto al topic (1/0)'),
               ('healthy', 'wave_mqtt_healthy', 'Ricezione MQTT sana secondo /health (1/0)'),
               ('worker_alive', 'wave_mqtt_worker_alive', 'Thread di elaborazione vivo (1/0)'),
               ('queue_depth', 'wave_mqtt_queue_depth', 'Messaggi in coda di elaborazione'),
               ('queue_capacity', 'wave_mqtt_queue_capacity', 'Capacità della coda di elaborazione'),
               ('log_queue_depth', 'wave_mqtt_log_queue_depth', 'Righe in coda per il log MQTT'))
MQTT_COUNTERS = (('accepted', 'wave_mqtt_accepted_total', 'Messaggi MQTT accettati'),
                 ('duplicates', 'wave_mqtt_duplicates_total', 'Messaggi MQTT doppi'),
                 ('rejected', 'wave_mqtt_rejected_total', 'Messaggi MQTT rifiutati dalla validazione'),
                 ('storage_errors', 'wave_mqtt_storage_errors_total', 'Errori di salvataggio dei messaggi MQTT'),
                 ('connect_failures', 'wave_mqtt_connect_failures_total', 'Connessioni al broker fallite'),
                 ('disconnects', 'wave_mqtt_disconnects_total', 'Disconnessioni dal broker'),
                 ('reconnects', 'wave_mqtt_reconnects_total', 'Riconnessioni al broker'),
                 ('callback_count', 'wave_mqtt_callbacks_total', 'Callback di messaggio ricevute'),
                 ('log_dropped', 'wave_mqtt_log_dropped_total', 'Righe di log MQTT scartate'))


def mqtt_families(health):
    if not health or not health.get('enabled'):
        return [gauge('wave_mqtt_enabled', 'Ricezione MQTT attiva in questa esecuzione (1/0)').add(0)]
    families = [gauge('wave_mqtt_enabled', 'Ricezione MQTT attiva in questa esecuzione (1/0)').add(1)]
    for key, name, text in MQTT_GAUGES:
        families.append(gauge(name, text).add(health.get(key)))
    for key, name, text in MQTT_COUNTERS:
        families.append(counter(name, text).add(health.get(key)))
    dropped = counter('wave_mqtt_dropped_total', 'Messaggi MQTT scartati prima della elaborazione', ('reason',))
    for reason in ('full', 'stopped', 'oversize'):
        dropped.add(health.get(f'dropped_{reason}'), reason=reason)
    families.append(dropped)
    lag = gauge('wave_mqtt_lag_seconds', 'Ritardo di elaborazione MQTT', ('kind',))
    for kind, key in (('current', 'lag_ms'), ('last', 'lag_last_ms'), ('budget', 'lag_budget_ms')):
        if health.get(key) is not None:
            lag.add(health[key] / LEVELS_SECONDS, kind=kind)
    timing = gauge('wave_mqtt_processing_seconds', 'Tempi della callback e della elaborazione MQTT', ('kind',))
    for kind in ('callback_last', 'callback_max', 'processing_last', 'processing_max'):
        if health.get(f'{kind}_ms') is not None:
            timing.add(health[f'{kind}_ms'] / LEVELS_SECONDS, kind=kind)
    families += [lag, timing]
    return families


# ---- database e disco ---------------------------------------------------------------------------------------------
def storage_families(storage, cache_sizes=None):
    families = []
    path = getattr(storage, '_path', '') or ''
    if path and path != ':memory:' and not path.startswith('file::memory:'):
        db = Path(path)
        files = gauge('wave_db_file_bytes', 'Dimensione dei file del database', ('file',))
        for name, suffix in (('db', ''), ('wal', '-wal'), ('shm', '-shm')):
            try:
                files.add(Path(str(db) + suffix).stat().st_size, file=name)
            except OSError:
                pass
        families.append(files)
        try:
            usage = shutil.disk_usage(db.parent)
            families.append(gauge('wave_disk_free_bytes', 'Spazio libero sul volume dei dati').add(usage.free))
            families.append(gauge('wave_disk_total_bytes', 'Spazio totale del volume dei dati').add(usage.total))
        except OSError:
            pass
    if cache_sizes:
        caches = gauge('wave_cache_dir_bytes', 'Dimensione delle cartelle di cache e allegati', ('cache',))
        for item in cache_sizes():
            caches.add(item.get('bytes'), cache=item.get('name'))
        families.append(caches)
    rows = gauge('wave_db_table_rows', 'Righe stimate per tabella (MAX(rowid): righe inserite, tolte le cancellate in coda)', ('table',))
    with storage.reader() as c:
        tables = [r[0] for r in c.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")]
        for table in tables:
            try:
                rows.add(c.execute(f'SELECT COALESCE(MAX(rowid),0) FROM "{table}"').fetchone()[0], table=table)
            except Exception:  # noqa: BLE001 - tabelle WITHOUT ROWID
                continue
        page = c.execute('PRAGMA page_count').fetchone()[0], c.execute('PRAGMA freelist_count').fetchone()[0]
    families.append(rows)
    families.append(gauge('wave_db_pages', 'Pagine del database', ('kind',)).add(page[0], kind='total').add(page[1], kind='free'))
    return families


# ---- dispositivi e auto -------------------------------------------------------------------------------------------
def device_rows(storage):
    with storage.reader() as c:
        return [dict(r) for r in c.execute('SELECT device_id,last_seen_ms FROM devices ORDER BY last_seen_ms DESC LIMIT 20')]


def device_families(storage, clock=now_ms):
    now = clock()
    seen = gauge('wave_device_last_seen_timestamp_seconds', "Ultimo dato ricevuto dall'ESP (epoch)", ('device',))
    age = gauge('wave_device_last_seen_age_seconds', "Secondi dall'ultimo dato dell'ESP", ('device',))
    for row in device_rows(storage):
        if row['last_seen_ms'] is not None:
            seen.add(row['last_seen_ms'] / 1000, device=row['device_id'])
            age.add(max(0, now - row['last_seen_ms']) / 1000, device=row['device_id'])
    return [seen, age]


def vehicle_families(storage, clock=now_ms):
    """Segnali live dell'auto (DBC e semantici) per gli ESP attivi negli ultimi 2 minuti; solo valori con qualità valida."""
    now = clock()
    online = gauge('wave_vehicle_online', 'ESP online secondo la regola della Live (1/0)', ('device',))
    dbc = gauge('wave_vehicle_dbc_signal', 'Ultimo valore valido di un segnale DBC', ('device', 'can_id', 'signal', 'unit'))
    dbc_age = gauge('wave_vehicle_dbc_signal_age_seconds', 'Età del valore di un segnale DBC', ('device', 'signal'))
    semantic = gauge('wave_vehicle_signal', 'Ultimo valore valido di un segnale semantico del firmware', ('device', 'signal_id', 'source'))
    trip = gauge('wave_vehicle_trip_number', 'Numero del viaggio legacy in corso', ('device',))
    for row in device_rows(storage):
        if row['last_seen_ms'] is None or now - row['last_seen_ms'] > LIVE_RECENT_MS:
            continue
        device = row['device_id']
        snapshot = storage.get_live_snapshot(device, now)
        if snapshot is None:
            continue
        online.add(1 if snapshot.get('online') else 0, device=device)
        trip.add(snapshot.get('trip_number'), device=device)
        if not snapshot.get('online'):
            continue
        publish = snapshot.get('publish') or {}
        for item in publish.get('dbc_measurements') or ():
            if item.get('quality') == 1 and isinstance(item.get('value'), (int, float)):
                dbc.add(item['value'], device=device, can_id=f"0x{int(item.get('can_id') or 0):03X}",
                        signal=item.get('signal_name') or '', unit=item.get('unit') or '')
                dbc_age.add((item.get('age_ms') or 0) / 1000, device=device, signal=item.get('signal_name') or '')
        for item in publish.get('measurements') or ():
            if item.get('quality') == 1 and isinstance(item.get('value'), (int, float)):
                semantic.add(item['value'], device=device, signal_id=item.get('signal_id'), source=item.get('source') or '')
    return [online, trip, dbc, dbc_age, semantic]


# ---- viaggi, carburante, manutenzione -----------------------------------------------------------------------------
def trip_families(storage, digests):
    trips = gauge('wave_trips', 'Viaggi completati', ('device',))
    km = gauge('wave_trips_distance_km', 'Km totali dei viaggi completati', ('device',))
    minutes = gauge('wave_trips_duration_minutes', 'Minuti totali dei viaggi completati', ('device',))
    litres = gauge('wave_trips_fuel_litres', 'Litri stimati dal modello carburante (somma dei viaggi)', ('device',))
    maneuvers = gauge('wave_trips_maneuvers', 'Manovre v3 nei viaggi completati', ('device', 'type'))
    last = gauge('wave_last_trip', "Valori dell'ultimo viaggio completato", ('device', 'field'))
    last_at = gauge('wave_last_trip_start_timestamp_seconds', "Partenza dell'ultimo viaggio completato (epoch)", ('device',))
    states = gauge('wave_physical_trips', 'Viaggi fisici per stato', ('state',))
    with storage.reader() as c:
        for r in c.execute('SELECT state,COUNT(*) AS n FROM physical_trips GROUP BY state'):
            states.add(r['n'], state=r['state'])
    for row in device_rows(storage):
        device = row['device_id']
        items = digests.digests(device)
        if not items:
            continue
        trips.add(len(items), device=device)
        km.add(sum(d.get('distance_km') or 0 for d in items), device=device)
        minutes.add(sum(d.get('duration_min') or 0 for d in items), device=device)
        litres.add(sum((d.get('fuel') or {}).get('liters') or 0 for d in items), device=device)
        by_type = {}
        for d in items:
            for name, n in ((d.get('maneuvers') or {}).get('by_type') or {}).items():
                by_type[name] = by_type.get(name, 0) + (n or 0)
        for name, n in by_type.items():
            maneuvers.add(n, device=device, type=name)
        latest = items[-1]
        last_at.add(latest['start_ms'] / 1000, device=device)
        for field, value in (('distance_km', latest.get('distance_km')), ('duration_min', latest.get('duration_min')),
                             ('speed_mean_kmh', latest.get('speed_mean_kmh')), ('speed_max_kmh', latest.get('speed_max_kmh')),
                             ('fuel_l_per_100km', (latest.get('fuel') or {}).get('l_per_100km')),
                             ('fuel_litres', (latest.get('fuel') or {}).get('liters')),
                             ('drive_score', (latest.get('score') or {}).get('value')),
                             ('maneuvers', (latest.get('maneuvers') or {}).get('total'))):
            last.add(value, device=device, field=field)
    return [states, trips, km, minutes, litres, maneuvers, last, last_at]


def refuel_families(storage):
    count = gauge('wave_refuels', 'Rifornimenti registrati (non scartati)', ('device', 'origin'))
    litres = gauge('wave_refuels_litres', 'Litri riforniti (non scartati)', ('device',))
    spent = gauge('wave_refuels_spent_eur', 'Spesa dei rifornimenti con prezzo noto', ('device',))
    price = gauge('wave_refuel_last_price_eur_per_litre', "Prezzo dell'ultimo rifornimento con prezzo", ('device',))
    with storage.reader() as c:
        for r in c.execute("""SELECT device_id,origin,COUNT(*) AS n FROM fuel_refuels WHERE status!='dismissed'
                              GROUP BY device_id,origin"""):
            count.add(r['n'], device=r['device_id'], origin=r['origin'])
        for r in c.execute("""SELECT device_id,SUM(litres) AS l,SUM(CASE WHEN price_eur_l IS NOT NULL THEN litres*price_eur_l END) AS eur
                              FROM fuel_refuels WHERE status!='dismissed' GROUP BY device_id"""):
            litres.add(r['l'], device=r['device_id'])
            spent.add(r['eur'], device=r['device_id'])
        for r in c.execute("""SELECT device_id,price_eur_l FROM fuel_refuels f WHERE status!='dismissed' AND price_eur_l IS NOT NULL
                              AND occurred_ms=(SELECT MAX(occurred_ms) FROM fuel_refuels g WHERE g.device_id=f.device_id
                                               AND g.status!='dismissed' AND g.price_eur_l IS NOT NULL)"""):
            price.add(r['price_eur_l'], device=r['device_id'])
    return [count, litres, spent, price]


def maintenance_families(storage, maintenance):
    items = gauge('wave_maintenance_items', 'Voci di manutenzione per livello', ('device', 'level'))
    odometer = gauge('wave_odometer_km', 'Contachilometri (CAN o lettura manuale più i km fatti)', ('device', 'source'))
    per_day = gauge('wave_km_per_day', 'Km medi al giorno usati per le scadenze', ('device',))
    for row in device_rows(storage):
        status = maintenance.status(row['device_id'])
        for level, n in (status.get('counts') or {}).items():
            items.add(n, device=row['device_id'], level=level)
        odo = status.get('odometer') or {}
        odometer.add(odo.get('km'), device=row['device_id'], source=odo.get('source') or '')
        per_day.add(status.get('km_per_day'), device=row['device_id'])
    return [items, odometer, per_day]


def fuel_price_families(fuel_prices):
    status = fuel_prices.status()
    return [gauge('wave_fuel_price_stations', 'Distributori MIMIT importati').add(status.get('stations')),
            gauge('wave_fuel_price_rows', 'Prezzi MIMIT importati').add(status.get('prices')),
            gauge('wave_fuel_price_last_import_timestamp_seconds', 'Ultimo import MIMIT riuscito (epoch)').add(
                (status.get('last_import_ms') or 0) / 1000 or None),
            gauge('wave_fuel_price_import_error', "L'ultimo import MIMIT è fallito (1/0)").add(1 if status.get('last_error') else 0)]


# ---- code, notifiche, assistente, analisi, accesso ----------------------------------------------------------------
def outbox_families(outbox):
    status = outbox.status()
    deliveries = gauge('wave_telegram_deliveries', 'Messaggi Telegram per stato', ('status',))
    for key in ('pending', 'sent', 'failed'):
        deliveries.add(status.get(key), status=key)
    return [gauge('wave_telegram_enabled', 'Telegram configurato (1/0)').add(1 if status.get('enabled') else 0), deliveries,
            counter('wave_telegram_dropped_total', 'Messaggi Telegram scartati (coda piena)').add(status.get('dropped')),
            gauge('wave_telegram_last_sent_timestamp_seconds', 'Ultimo messaggio Telegram inviato (epoch)').add(
                (status.get('last_sent_ms') or 0) / 1000 or None)]


def push_families(push):
    status = push.status()
    return [gauge('wave_push_enabled', 'Notifiche push disponibili (1/0)').add(1 if status.get('enabled') else 0),
            gauge('wave_push_subscriptions', 'Dispositivi iscritti alle notifiche push').add(len(status.get('subscriptions') or ())),
            gauge('wave_push_pending', 'Notifiche push in coda').add(status.get('pending')),
            counter('wave_push_sent_total', 'Notifiche push inviate').add(status.get('sent')),
            counter('wave_push_failed_total', 'Notifiche push fallite').add(status.get('failed')),
            counter('wave_push_dropped_total', 'Notifiche push scartate').add(status.get('dropped'))]


def ai_families(ai):
    status = ai.status()
    calls = gauge('wave_gemini_calls_today', 'Chiamate Gemini di oggi (giorno del Pacifico)', ('model',))
    cap = gauge('wave_gemini_daily_cap', 'Tetto giornaliero di chiamate', ('model',))
    usable = gauge('wave_gemini_model_usable', 'Modello utilizzabile oggi (1/0)', ('model',))
    for model in status.get('models') or ():
        name = model.get('model') or model.get('name') or ''
        calls.add(model.get('calls_today'), model=name)
        cap.add(model.get('daily_cap'), model=name)
        usable.add(0 if model.get('exhausted') or model.get('disabled') else 1, model=name)
    return [gauge('wave_gemini_enabled', 'Assistente Gemini acceso (1/0)').add(1 if status.get('enabled') else 0),
            gauge('wave_gemini_stored_insights', 'Commenti dell\'assistente salvati').add(status.get('stored_insights')),
            gauge('wave_gemini_last_error', "L'ultima chiamata Gemini è fallita (1/0)").add(1 if status.get('last_error') else 0),
            calls, cap, usable]


def analytics_families(analytics):
    thread = getattr(analytics, '_thread', None)
    return [gauge('wave_analytics_alive', 'Thread di analisi dei viaggi vivo (1/0)').add(1 if thread is not None and thread.is_alive() else 0),
            gauge('wave_analytics_error', "Il thread di analisi ha un errore (1/0)").add(1 if getattr(analytics, 'worker_error', None) else 0),
            counter('wave_analytics_failures_total', 'Errori del thread di analisi').add(getattr(analytics, 'worker_failures', 0)),
            gauge('wave_analytics_pending_devices', 'Dispositivi in attesa di analisi').add(len(getattr(analytics, '_dirty_devices', ()) or ())),
            counter('wave_analytics_backpressure_total', 'Lavori di analisi scartati per coda piena').add(
                getattr(analytics, 'job_backpressure', 0))]


def overview_families(store):
    """Panoramiche dei viaggi su disco (WI-175, ADR-0160): calcolate, lette dal disco, errori, viaggi ancora da preparare."""
    families = [counter('wave_overview_computed_total', 'Panoramiche calcolate dal grezzo (viaggi chiusi, poi salvate)').add(store.computed),
                counter('wave_overview_store_hits_total', 'Panoramiche servite dal disco senza ricalcolo').add(store.hits),
                gauge('wave_overview_store_bytes', 'Byte compressi della tabella trip_overviews').add(store.table_bytes())]
    errors = counter('wave_overview_errors_total', 'Errori nella preparazione delle panoramiche', ('kind',))
    for kind, value in sorted(store.errors.items()):
        errors.add(value, kind=kind)
    families.append(errors)
    if store.missing_trips is not None:
        families.append(gauge('wave_overview_missing_trips', 'Viaggi chiusi senza panoramica o riassunto aggiornati (ultima scansione del backfill)').add(store.missing_trips))
    return families


def live_families(service):
    bus = getattr(service, 'live_bus', None)
    families = [gauge('wave_decode_cache_entries', 'Decodifiche DBC in cache').add(len(getattr(service, '_decoded_cache', ()) or ())),
                counter('wave_radio_unknown_trip_total', 'Diagnostica radio rifiutata per viaggio sconosciuto').add(
                    getattr(service, 'unknown_radio_trips', 0))]
    if bus is not None:
        families.append(gauge('wave_live_streams', 'Stream SSE della Live aperti').add(getattr(bus, '_streams', None)))
        families.append(gauge('wave_live_streams_max', 'Stream SSE della Live consentiti').add(getattr(bus, '_max_streams', None)))
    return families


def auth_families(storage, clock=now_ms):
    now = clock()
    sessions = gauge('wave_auth_sessions_active', 'Sessioni di accesso non scadute', ('remember',))
    with storage.reader() as c:
        users = c.execute('SELECT COUNT(*) FROM auth_users').fetchone()[0]
        for r in c.execute('SELECT remember,COUNT(*) AS n FROM auth_sessions WHERE expires_at_ms>? GROUP BY remember', (now,)):
            sessions.add(r['n'], remember='yes' if r['remember'] else 'no')
        recent = c.execute('SELECT COUNT(DISTINCT user_id) FROM auth_sessions WHERE last_seen_ms>?', (now - 900_000,)).fetchone()[0]
    return [gauge('wave_auth_users', 'Utenti registrati').add(users), sessions,
            gauge('wave_auth_users_active_15m', 'Utenti con una richiesta negli ultimi 15 minuti').add(recent)]


def notification_families(storage):
    family = gauge('wave_notifications', 'Notifiche registrate per grandezza e severità', ('metric', 'severity'))
    with storage.reader() as c:
        for r in c.execute('SELECT metric,severity,COUNT(*) AS n FROM notifications GROUP BY metric,severity LIMIT 200'):
            family.add(r['n'], metric=r['metric'], severity=r['severity'])
        unread = c.execute('SELECT COUNT(*) FROM notifications WHERE read_at_ms IS NULL').fetchone()[0]
    return [family, gauge('wave_notifications_unread', 'Notifiche non lette').add(unread)]


def response_cache_families():
    """Cache delle risposte (ADR-0125): se `hit` resta a zero in produzione la cache non serve."""
    from backend.core.response_cache import INSTANCES
    lookups = counter('wave_response_cache_lookups_total', 'Richieste servite dalla cache delle risposte per esito', ('cache', 'outcome'))
    entries = gauge('wave_response_cache_entries', 'Voci nella cache delle risposte', ('cache',))
    size = gauge('wave_response_cache_bytes', 'Byte serializzati nella cache delle risposte', ('cache',))
    for name, cache in sorted(INSTANCES.items()):
        for outcome in ('hit', 'miss', 'shared'):
            lookups.add(getattr(cache, {'hit': 'hits', 'miss': 'misses', 'shared': 'shared'}[outcome]), cache=name, outcome=outcome)
        count, total = cache.size()
        entries.add(count, cache=name)
        size.add(total, cache=name)
    return [lookups, entries, size]


def install(registry, service, mqtt_health=None):
    """Registra tutti i collettori sul servizio del backend."""
    started_s = time.time()
    storage = service.storage
    registry.add_collector('process', lambda: process_families(started_s))
    registry.add_collector('mqtt', lambda: mqtt_families(mqtt_health() if mqtt_health else None))
    monitor = getattr(service, 'system_monitor', None)
    cache_sizes = (lambda: monitor._cache_sizes(now_ms())) if monitor is not None and monitor.cache_dirs else None
    registry.add_collector('storage', cached(60, lambda: storage_families(storage, cache_sizes)))
    registry.add_collector('devices', lambda: device_families(storage))
    registry.add_collector('vehicle', cached(10, lambda: vehicle_families(storage)))
    registry.add_collector('live', lambda: live_families(service))
    registry.add_collector('auth', cached(60, lambda: auth_families(storage)))
    for name, attribute, ttl, build in (
            ('trips', 'digests', 300, lambda s: trip_families(storage, s)),
            ('maintenance', 'maintenance', 300, lambda s: maintenance_families(storage, s)),
            ('fuel_prices', 'fuel_prices', 600, fuel_price_families),
            ('telegram', 'outbox', 60, outbox_families),
            ('push', 'push', 30, push_families),
            ('gemini', 'ai', 120, ai_families),
            ('analytics', 'analytics', 15, analytics_families),
            ('overviews', 'overviews', 30, overview_families)):
        source = getattr(service, attribute, None)
        if source is not None:
            registry.add_collector(name, cached(ttl, lambda build=build, source=source: build(source)))
    registry.add_collector('response_cache', response_cache_families)
    registry.add_collector('refuels', cached(300, lambda: refuel_families(storage)))
    registry.add_collector('notifications', cached(300, lambda: notification_families(storage)))
