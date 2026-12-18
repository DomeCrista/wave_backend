"""System notifications that are not value rules: trip started/finished, parking saved (WI-131, ADR-0106).

A monitor thread watches `physical_trips` (computed by the analytics thread, which wakes it as soon
as the states are up to date) and emits each event exactly once: `notified_events` is the dedup key, so recalculating a trip never repeats a message.
Every event kind is configurable: enabled, shown in the GUI, sent to Telegram.
"""
import json
import logging
import threading
import time

from backend.notify.telegram import next_path

log = logging.getLogger(__name__)

POLL_S = 5
START_MAX_AGE_MS = 15 * 60_000  # a trip noticed long after it began is not "just started"
MIN_REPORT_KM = 0.3  # shorter and under a minute: key-on noise, not a trip
MAX_TRIPS_PER_POLL = 3
GPS_LINE = '📍 Posizione GPS ottenuta'  # also the marker: the start message gets the line once
GPS_WAIT_MS = 30 * 60_000  # a first fix later than this is no longer added to the start message
AI_SETTLE_S = 30  # the assistant's text is saved once: the last maneuver packets of a trip get time to arrive before it is written

# kind -> label, description, severity, default params
KINDS = {
    'trip_started': ('Viaggio partito', 'Quando l\'auto si mette in moto e il viaggio inizia.', 'info', {}),
    'parking_saved': ('Parcheggio salvato', 'Ultima posizione GPS valida del viaggio, con link alla mappa.', 'info', {}),
    'geofence_enter': ('Arrivo in una zona', 'Quando l\'auto entra in una delle tue zone (Notifiche → Zone), se la zona avvisa per gli arrivi.', 'info', {}),
    'geofence_exit': ('Partenza da una zona', 'Quando l\'auto esce da una delle tue zone, se la zona avvisa per le partenze.', 'info', {}),
    'trip_finished': ('Viaggio finito', 'Report breve del viaggio con link al report completo nella GUI.', 'info', {}),
    'trip_ai': ("Commento dell'assistente", "Dopo ogni viaggio l'assistente (Gemini) scrive un commento breve e predittivo, salvato nel "
                "viaggio; con Telegram attivo lo aggiunge al messaggio di fine viaggio.", 'info', {}),
    'trip_achievements': ('Coppe del viaggio', 'Le coppe vinte con il viaggio appena finito (sezione Traguardi); con Telegram attivo '
                          'si aggiungono al messaggio di fine viaggio. I viaggi passati le ricevono solo nel sito, senza messaggi.', 'info', {}),
    'week_summary': ('Riepilogo settimanale', 'Ogni lunedì mattina: viaggi, km, consumo, spesa e stile di guida della settimana appena finita, '
                     'con il confronto con quella prima. Il lunedì alle ore indicate (ora italiana).', 'info', {'hour': 8}),
    'week_ai': ("Commento settimanale dell'assistente", "L'assistente (Gemini) scrive qualche riga sulla settimana, salvata nel database; con Telegram "
                "attivo la aggiunge al messaggio del riepilogo.", 'info', {}),
    'refuel_detected': ('Rifornimento rilevato', 'Quando il livello del serbatoio sale: litri, distributore e prezzo, con i tasti per confermare o '
                        'modificare nella pagina Costi.', 'info', {}),
    'esp_offline': ("ESP offline", "L'ESP non invia dati e il viaggio non risulta concluso: controlla l'auto.", 'critical',
                    {'silence_s': 120}),
    'esp_online': ("ESP di nuovo online", "L'ESP ha ripreso a inviare dati dopo un allarme di ESP offline.", 'info', {}),
    'mqtt_down': ("MQTT non funzionante", "Il backend non è connesso al broker MQTT (o non lo elabora) da troppo tempo.", 'critical',
                  {'grace_s': 60}),
    'maintenance_due': ("Manutenzione in scadenza", "Una voce di manutenzione (olio, freni, gomme, revisione...) è vicina alla scadenza o scaduta; "
                        "una notifica per voce e scadenza.", 'warning', {}),
    'tyres_check': ("Gomme da verificare (sperimentale)", "Una ruota gira più veloce delle altre rispetto alla taratura per 3 viaggi di fila: "
                    "forse una gomma è sgonfia. Stima indiretta non ancora validata sull'auto; spenta finché non la accendi.", 'warning', {}),
    'engine_lamp': ("Spia motore o service", "La spia motore (o la spia service) resta accesa a motore avviato oltre il tempo indicato, lampeggia, o si spegne; "
                    "con i chilometri e la posizione. Il test delle spie all'accensione non avvisa. Una notifica a ogni cambio di stato.", 'warning', {'lamp_s': 30}),
    'engine_fault': ("Guasto nel registro dell'auto", "L'auto scrive un codice guasto (DTC) nel suo registro: codice, area, chilometri e posizione. Una notifica per codice nuovo "
                     "(di nuovo dopo 30 giorni); i codici di comunicazione tra centraline (U) restano solo nella cronologia.", 'warning', {}),
    'disk_low': ("Spazio su disco in esaurimento", "Lo spazio libero dove sta il database scende sotto la soglia: con il disco pieno i dati dell'auto non si salvano più.",
                 'critical', {'free_percent': 10}),
    'release': ("Nuova versione del sito", "A ogni nuova versione del backend: numero di versione e cosa è cambiato rispetto alla precedente (release notes).", 'info', {}),
    'backend_overloaded': ("Backend sovraccarico", "Coda MQTT quasi piena o ritardo di elaborazione oltre il limite.", 'warning',
                           {'grace_s': 30}),
}
# Settings that are not notifications show only the switches that mean something for them.
DEFAULT_OFF = frozenset(('tyres_check',))   # sperimentali: si accendono a mano (WI-166)
SWITCHES = {'trip_ai': ('enabled', 'telegram'), 'week_ai': ('enabled', 'telegram'), 'trip_achievements': ('enabled', 'telegram')}
PARAM_RANGES = {'lamp_s': (10, 300), 'silence_s': (30, 3600), 'grace_s': (10, 3600), 'free_percent': (1, 50), 'hour': (0, 23)}
OFFLINE_MAX_AGE_MS = 6 * 3600_000  # a device silent for longer is parked, not newly lost
OVERLOAD_QUEUE_RATIO = 0.8

TRIP_KINDS = ('trip_started', 'trip_finished', 'parking_saved')  # the ones deduplicated per trip
ICONS = {'refuel_detected': '⛽', 'trip_started': '🚗', 'parking_saved': '🅿️', 'trip_finished': '🏁', 'esp_offline': '📡', 'esp_online': '✅',
         'mqtt_down': '🔌', 'backend_overloaded': '🐢', 'maintenance_due': '🔧', 'tyres_check': '🛞', 'disk_low': '💾', 'week_summary': '📅', 'release': '🚀', 'geofence_enter': '📍', 'geofence_exit': '↗️', 'engine_lamp': '🚨', 'engine_fault': '⚠️'}

SCHEMA = """
CREATE TABLE IF NOT EXISTS notification_settings (
    kind TEXT PRIMARY KEY,
    enabled INTEGER NOT NULL DEFAULT 1,
    in_app INTEGER NOT NULL DEFAULT 1,
    telegram INTEGER NOT NULL DEFAULT 1,
    params TEXT NOT NULL DEFAULT '{}',
    push INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS notified_events (
    kind TEXT NOT NULL,
    event_key TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL,
    delivery_id INTEGER,
    PRIMARY KEY (kind, event_key)
);
CREATE TABLE IF NOT EXISTS system_event_state (
    name TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
"""


def now_ms():
    return time.time_ns() // 1_000_000


def maps_link(latitude, longitude):
    return f'https://www.google.com/maps?q={latitude:.6f},{longitude:.6f}'


def gps_fix_line(uptime_us):
    seconds = round(uptime_us / 1_000_000)
    after = f'{seconds // 60} min {seconds % 60:02d} s' if seconds >= 60 else f'{seconds} s'
    return f"{GPS_LINE} dopo {after} dall'avvio dell'ESP"


def format_duration(ms):
    minutes = round((ms or 0) / 60000)
    return f'{minutes // 60} h {minutes % 60:02d} min' if minutes >= 60 else f'{minutes} min'


STYLE_CODES = {'c': 'calm', 'n': 'normal', 's': 'sporty'}
STYLE_TEXT = {'calm': 'Calmo', 'normal': 'Normale', 'sporty': 'Sportivo'}
STYLE_ICON = {'calm': '😌', 'normal': '🙂', 'sporty': '🏎️'}


def style_buttons(trip_id, selected=None):
    """Inline keyboard under the end-of-trip message: the user rates the trip in one tap (callback `st:<trip>:<c|n|s>`)."""
    return [[{'text': ('✅ ' if style == selected else f'{STYLE_ICON[style]} ') + STYLE_TEXT[style],
              'callback_data': f'st:{trip_id}:{code}'} for code, style in STYLE_CODES.items()]]


def trip_report(statistics):
    """Short numeric report of a finished trip (the Gemini comment is added later, WI-131 D18)."""
    km = statistics.get('distance_km')
    lines = [f'Distanza: {km:.1f} km'.replace('.', ',') if km is not None else 'Distanza: non disponibile',
             f'Durata: {format_duration(statistics.get("duration_ms"))}']
    if statistics.get('speed_max_kmh') is not None:
        lines.append(f'Velocità massima: {round(statistics["speed_max_kmh"])} km/h')
    score = (statistics.get('drive_score') or {}).get('score')
    lines.append(f'Punteggio guida: {round(score)}/100 (provvisorio)' if isinstance(score, (int, float))
                 else 'Punteggio guida: non valutabile')
    maneuvers = (statistics.get('maneuvers') or {}).get('total')
    if maneuvers is not None:
        lines.append(f'Manovre rilevate: {maneuvers}')
    return lines


class SystemEvents:
    def __init__(self, storage, notifications, outbox, config, trip_history, clock=now_ms):
        self.storage, self.notifications, self.outbox = storage, notifications, outbox
        self.config, self.trip_history, self._clock = config, trip_history, clock
        self._stop = threading.Event()
        self._wake = threading.Event()
        self._thread = None
        self.mqtt_health = None  # callable set by main when MQTT is enabled
        self.ai = None           # AiInsights, set by the service (WI-132 phase 4)
        self.monitor = None      # SystemMonitor, set by the service (ADR-0123)
        self.weekly = None       # WeeklySummary, set by the service (WI-132 D4, ADR-0124)
        self.push = None         # PushService, set by the service (WI-145)
        self.shares = None       # ShareService, set by the service (WI-149)
        self.achievements = None # AchievementService, set by the service (WI-161)
        self.overviews = None    # OverviewStore, set by the service (WI-175)
        self.digests = None      # TripDigestService, set by the service (WI-175)
        self.ai_settle_s = AI_SETTLE_S
        self._started_ms = clock()
        self._episodes = {}
        with storage._lock:
            ready = storage.connection.execute(
                "SELECT COUNT(*) FROM sqlite_master WHERE name IN ('notification_settings','notified_events','system_event_state')"
            ).fetchone()[0] == 3
        if not ready:
            with storage._lock, storage.connection:
                storage.connection.executescript(SCHEMA)
        with storage._lock:
            has_push = any(r[1] == 'push' for r in storage.connection.execute('PRAGMA table_info(notification_settings)'))
        if not has_push:  # WI-145: phone notifications, on by default (they only reach a phone that subscribed)
            with storage._lock, storage.connection:
                storage.connection.execute('ALTER TABLE notification_settings ADD COLUMN push INTEGER NOT NULL DEFAULT 1')

    # ---- settings ----------------------------------------------------------------
    def _setting(self, kind):
        with self.storage._lock:
            row = self.storage.connection.execute('SELECT * FROM notification_settings WHERE kind=?', (kind,)).fetchone()
        label, description, severity, defaults = KINDS[kind]
        params = dict(defaults)
        if row:
            params.update(json.loads(row['params']))
        return {'kind': kind, 'label': label, 'description': description, 'severity': severity,
                'enabled': bool(row['enabled']) if row else kind not in DEFAULT_OFF, 'in_app': bool(row['in_app']) if row else True,
                'telegram': bool(row['telegram']) if row else True, 'push': bool(row['push']) if row else True, 'params': params,
                'switches': list(SWITCHES.get(kind, ('enabled', 'in_app', 'telegram', 'push')))}

    def list_settings(self):
        return {'items': [self._setting(kind) for kind in KINDS]}

    def update_setting(self, kind, data):
        if kind not in KINDS:
            return None
        if not isinstance(data, dict):
            raise ValueError('JSON object required')
        current = self._setting(kind)
        for flag in ('enabled', 'in_app', 'telegram', 'push'):
            if flag in data:
                if not isinstance(data[flag], bool):
                    raise ValueError(f'{flag} must be boolean')
                current[flag] = data[flag]
        if 'params' in data:
            if not isinstance(data['params'], dict) or set(data['params']) - set(KINDS[kind][3]):
                raise ValueError('unknown params')
            current['params'].update(self._params(kind, data['params']))
        with self.storage._lock, self.storage.connection:
            self.storage.connection.execute(
                """INSERT INTO notification_settings(kind,enabled,in_app,telegram,params,push) VALUES(?,?,?,?,?,?)
                   ON CONFLICT(kind) DO UPDATE SET enabled=excluded.enabled,in_app=excluded.in_app,
                   telegram=excluded.telegram,params=excluded.params,push=excluded.push""",
                (kind, int(current['enabled']), int(current['in_app']), int(current['telegram']),
                 json.dumps(current['params']), int(current['push'])))
        return self._setting(kind)

    @staticmethod
    def _params(kind, values):
        for name, value in values.items():
            low, high = PARAM_RANGES[name]
            if isinstance(value, bool) or not isinstance(value, int) or not low <= value <= high:
                raise ValueError(f'{name} must be an integer {low}..{high}')
        return values

    # ---- emission ----------------------------------------------------------------
    def emit(self, kind, key, message, device_id, now_ms_, title=None, buttons=None):
        """Emit once per (kind, key). Returns the Telegram delivery id, or None."""
        setting = self._setting(kind)
        with self.storage._lock, self.storage.connection:
            fresh = self.storage.connection.execute(
                'INSERT OR IGNORE INTO notified_events(kind,event_key,created_at_ms) VALUES(?,?,?)',
                (kind, str(key), now_ms_)).rowcount
        if not fresh or not setting['enabled']:
            return None
        title = title or setting['label']
        if setting['in_app']:
            with self.storage._lock, self.storage.connection:
                self.storage.connection.execute(
                    """INSERT INTO notifications(rule_id,rule_name,device_id,created_at_ms,metric,value,threshold,operator,unit,severity,message)
                       VALUES(NULL,?,?,?,?,0,0,'=','',?,?)""",
                    (title, device_id, now_ms_, f'system.{kind}', setting['severity'], message.split('\n')[0][:200]))
                self.storage.connection.execute(
                    'DELETE FROM notifications WHERE id <= (SELECT MAX(id) FROM notifications) - 500')
        if setting['push'] and self.push is not None:
            from backend.notify.web_push import app_link, next_route
            self.push.send(title, message, app_link(kind, key), f'{kind}-{key}', setting['severity'], route=next_route(kind, key))
        delivery = None
        if setting['telegram'] and self.outbox is not None:
            delivery = self.outbox.enqueue(kind, f'{ICONS.get(kind, "ℹ️")} {title}\n{message}', buttons)
            if delivery is not None:
                with self.storage._lock, self.storage.connection:
                    self.storage.connection.execute(
                        'UPDATE notified_events SET delivery_id=? WHERE kind=? AND event_key=?', (delivery, kind, str(key)))
        return delivery

    def _seen(self, kind, key):
        with self.storage._lock:
            return self.storage.connection.execute(
                'SELECT 1 FROM notified_events WHERE kind=? AND event_key=?', (kind, str(key))).fetchone() is not None

    def _mark_silent(self, kind, key, now_ms_):
        with self.storage._lock, self.storage.connection:
            self.storage.connection.execute(
                'INSERT OR IGNORE INTO notified_events(kind,event_key,created_at_ms) VALUES(?,?,?)', (kind, str(key), now_ms_))

    # ---- trips -------------------------------------------------------------------
    def _state(self, name):
        with self.storage._lock:
            row = self.storage.connection.execute('SELECT value FROM system_event_state WHERE name=?', (name,)).fetchone()
        return row[0] if row else None

    def _set_state(self, name, value):
        with self.storage._lock, self.storage.connection:
            self.storage.connection.execute(
                'INSERT INTO system_event_state(name,value) VALUES(?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value',
                (name, str(value)))

    def _delete_state(self, name):
        with self.storage._lock, self.storage.connection:
            self.storage.connection.execute('DELETE FROM system_event_state WHERE name=?', (name,))

    def _baseline(self, now_ms_):
        """First run: existing trips are history, not news. Mark them as already notified, silently."""
        if self._state('trips_baseline') is not None:
            return
        with self.storage._lock:
            ids = [r[0] for r in self.storage.connection.execute('SELECT id FROM physical_trips')]
        for trip_id in ids:
            for kind in TRIP_KINDS:
                self._mark_silent(kind, trip_id, now_ms_)
        self._set_state('trips_baseline', now_ms_)

    def last_position(self, trip_id):
        with self.storage._lock:
            rows = self.storage.connection.execute(
                'SELECT device_id,boot_id,start_us,end_us FROM physical_trip_segments WHERE trip_id=?', (trip_id,)).fetchall()
            best = None
            for s in rows:
                found = self.storage.connection.execute(
                    """SELECT latitude,longitude,acquired_us FROM driving_trip_observations
                       WHERE device_id=? AND boot_id=? AND latitude IS NOT NULL AND longitude IS NOT NULL
                       AND (length(acquired_us)>length(?) OR (length(acquired_us)=length(?) AND acquired_us>=?))
                       AND (length(acquired_us)<length(?) OR (length(acquired_us)=length(?) AND acquired_us<=?))
                       ORDER BY length(acquired_us) DESC, acquired_us DESC LIMIT 1""",
                    (s['device_id'], s['boot_id'], s['start_us'], s['start_us'], s['start_us'],
                     s['end_us'], s['end_us'], s['end_us'])).fetchone()
                if found and (best is None or (len(found['acquired_us']), found['acquired_us']) > best[0]):
                    best = ((len(found['acquired_us']), found['acquired_us']), found['latitude'], found['longitude'])
        return (best[1], best[2]) if best else None

    def first_fix_us(self, trip_id):
        """ESP uptime (µs) of the first valid GPS fix of the boot the trip started in, or None."""
        with self.storage._lock:
            segment = self.storage.connection.execute(
                'SELECT device_id,boot_id FROM physical_trip_segments WHERE trip_id=? ORDER BY length(start_us),start_us LIMIT 1',
                (trip_id,)).fetchone()
            if segment is None:
                return None
            found = self.storage.connection.execute(
                """SELECT gps_acquired_us FROM driving_trip_observations
                   WHERE device_id=? AND boot_id=? AND latitude IS NOT NULL AND gps_acquired_us IS NOT NULL
                   ORDER BY length(gps_acquired_us),gps_acquired_us LIMIT 1""",
                (segment['device_id'], segment['boot_id'])).fetchone()
        return int(found[0]) if found else None

    def _add_late_fix(self, trip_id):
        """The start message left before the first fix: the line is added to the same Telegram message when it comes."""
        if self.outbox is None:
            return
        with self.storage._lock:
            row = self.storage.connection.execute(
                "SELECT delivery_id FROM notified_events WHERE kind='trip_started' AND event_key=?", (str(trip_id),)).fetchone()
        base = self.outbox.text_of(row[0]) if row and row[0] is not None else None
        if not base or GPS_LINE in base:
            return
        fix = self.first_fix_us(trip_id)
        if fix is None:
            return
        lines = base.split('\n')
        lines.insert(min(2, len(lines)), gps_fix_line(fix))  # under «Il viaggio è iniziato.», above the links
        self.outbox.edit(row[0], '\n'.join(lines))

    def poll_trips(self, now_ms_):
        self._baseline(now_ms_)
        with self.storage._lock:
            trips = [dict(r) for r in self.storage.connection.execute(
                "SELECT id,device_id,state,created_at_ms FROM physical_trips WHERE state IN ('IN_PROGRESS','COMPLETED') ORDER BY id")]
        handled = 0
        for trip in trips:
            tid, device = trip['id'], trip['device_id']
            if not self._seen('trip_started', tid):
                if now_ms_ - trip['created_at_ms'] <= START_MAX_AGE_MS:
                    fix = self.first_fix_us(tid)
                    self.emit('trip_started', tid, '\n'.join(['Il viaggio è iniziato.', *([gps_fix_line(fix)] if fix is not None else []),
                                                               *self.config.links(next_path('live'))]), device, now_ms_)
                else:
                    self._mark_silent('trip_started', tid, now_ms_)
            elif trip['state'] == 'IN_PROGRESS' and now_ms_ - trip['created_at_ms'] <= GPS_WAIT_MS:
                self._add_late_fix(tid)
            if trip['state'] == 'COMPLETED' and not self._seen('trip_finished', tid) and handled < MAX_TRIPS_PER_POLL:
                handled += 1
                self._finish(trip, now_ms_)

    def _finish(self, trip, now_ms_):
        tid, device = trip['id'], trip['device_id']
        try:
            statistics = self.trip_history.detail(device, tid)['statistics']
        except ValueError:  # merged or removed by the user
            self._mark_silent('trip_finished', tid, now_ms_)
            self._mark_silent('parking_saved', tid, now_ms_)
            return
        km = statistics.get('distance_km')
        if (km is None or km < MIN_REPORT_KM) and (statistics.get('duration_ms') or 0) < 60_000:
            self._mark_silent('trip_finished', tid, now_ms_)
            self._mark_silent('parking_saved', tid, now_ms_)
            return
        link = self.config.links(next_path(f'trips/{tid}'))
        report = [*trip_report(statistics), *(['Report completo:', *link] if link else [])]
        delivery = self.emit('trip_finished', tid, '\n'.join(report), device, now_ms_, title=f'Viaggio {tid} concluso',
                             buttons=style_buttons(tid))
        self._schedule_ai(device, tid, delivery)
        position = self.last_position(tid)
        if position:
            self.emit('parking_saved', tid, maps_link(*position), device, now_ms_)
        else:
            self._mark_silent('parking_saved', tid, now_ms_)

    # ---- the assistant after a finished trip ---------------------------------------------------------------
    def _spawn(self, function, *args):
        threading.Thread(target=function, args=args, name='ai-trip-report', daemon=True).start()

    def _schedule_ai(self, device, trip_id, delivery_id):
        """The numeric report goes out first; trophies and the model's text arrive later and are added to the same Telegram message."""
        if self.ai is None and self.achievements is None and self.digests is None:
            return
        self._spawn(self._ai_later, device, trip_id, delivery_id)

    def _ai_later(self, device, trip_id, delivery_id):
        if not self._stop.wait(self.ai_settle_s):  # closing: the storage is about to go away
            self._prepare_job(device, trip_id)
            if not self._stop.is_set():
                self._ai_job(device, trip_id, delivery_id)

    def _prepare_job(self, device, trip_id):
        """Overview and digest of the trip just finished (WI-175): saved now, so the page, the trophies and the assistant find them
        ready. Runs after the settle time (the last maneuver packets are in) and the numeric report, off the ingest thread."""
        try:
            from backend.trips.trip_overview import calculate_cached
            calculate_cached(self.trip_history, self.overviews, device, trip_id)
            if self.digests is not None and not self._stop.is_set():
                self.digests.digest(device, trip_id)
        except Exception:  # noqa: BLE001 - the report is out; the page falls back to computing on request
            log.exception('overview of trip %s not prepared', trip_id)

    def _trophies_job(self, device, trip_id, delivery_id):
        """The trophies of the trip just finished, added to its Telegram message before the assistant's text (which may cite them)."""
        if self.achievements is None:
            return
        from backend.trips.achievements import telegram_block as trophies_block
        try:
            setting = self._setting('trip_achievements')
            if not setting['enabled']:
                return
            items = self.achievements.for_new_trip(device, trip_id)
            if not items or not setting['telegram'] or delivery_id is None or self.outbox is None:
                return
            base = self.outbox.text_of(delivery_id)
            if base and '\U0001F3C6 Coppe del viaggio' not in base and '\U0001F916 Assistente' not in base:
                self.outbox.edit(delivery_id, f'{base}\n\n{trophies_block(items)}')
        except Exception:  # noqa: BLE001 - the numeric report is already out; the trophies are a bonus
            log.exception('trophies for trip %s failed', trip_id)

    def _ai_job(self, device, trip_id, delivery_id):
        from backend.assistant.ai_insights import telegram_block
        if self.ai is not None:
            try:
                self.ai.ensure_title(device, trip_id)  # the dynamic title needs no model call
            except Exception:  # noqa: BLE001
                log.exception('title for trip %s failed', trip_id)
        self._trophies_job(device, trip_id, delivery_id)
        if self.ai is None:
            return
        try:
            if not self.ai.enabled or not self._setting('trip_ai')['enabled']:
                return
            result = self.ai.trip_report(device, trip_id)  # saved in the database: the site reads it, nothing is regenerated
            if not result:
                return
            if self._setting('trip_ai')['telegram'] and delivery_id is not None and self.outbox is not None:
                base = self.outbox.text_of(delivery_id)
                if base and '\U0001F916 Assistente' not in base:
                    title = result['output'].get('title')
                    if title:  # the header «Viaggio 18 concluso» becomes the trip's title
                        base = base.replace(f'Viaggio {trip_id} concluso', f'{title} · concluso', 1)
                    self.outbox.edit(delivery_id, f'{base}\n\n{telegram_block(result["output"], result.get("model", ""))}')
        except Exception:  # noqa: BLE001 - the numeric report is already out; the assistant is a bonus
            log.exception('assistant text for trip %s failed', trip_id)

    # ---- watchdog ----------------------------------------------------------------
    def check_esp(self, now_ms_):
        """ESP silent for `silence_s` while its last trip is not COMPLETED (a normal key-off completes it)."""
        silence_ms = self._setting('esp_offline')['params']['silence_s'] * 1000
        if now_ms_ - self._started_ms < silence_ms:  # right after a restart the ESP may not have reconnected yet
            return
        with self.storage._lock:
            devices = []
            for r in self.storage.connection.execute('SELECT device_id,last_seen_ms FROM devices').fetchall():
                trip = self.storage.connection.execute(
                    'SELECT state FROM physical_trips WHERE device_id=? ORDER BY id DESC LIMIT 1', (r['device_id'],)).fetchone()
                devices.append((r['device_id'], r['last_seen_ms'], trip[0] if trip else None))
        for device, last_seen, trip_state in devices:
            state_name = f'esp_offline:{device}'
            alerted = self._state(state_name)
            if alerted is not None:
                if last_seen > int(alerted):
                    self._delete_state(state_name)
                    self.emit('esp_online', f'{device}:{last_seen}', "L'ESP sta di nuovo inviando dati.", device, now_ms_)
                continue
            silent_ms = now_ms_ - last_seen
            if silent_ms < silence_ms or silent_ms > OFFLINE_MAX_AGE_MS or trip_state in (None, 'COMPLETED'):
                continue
            self._set_state(state_name, last_seen)
            self.emit('esp_offline', f'{device}:{last_seen}',
                      f"Nessun dato dall'ESP da {max(1, round(silent_ms / 60000))} min e il viaggio non risulta concluso. "
                      "Controlla l'auto e il dispositivo.", device, now_ms_)

    def _episode(self, kind, active, now_ms_, grace_s, bad_text, ok_title, ok_text):
        episode = self._episodes.setdefault(kind, {'since': None, 'open': False})
        if active:
            if episode['since'] is None:
                episode['since'] = now_ms_
            if not episode['open'] and now_ms_ - episode['since'] >= grace_s * 1000:
                episode['open'] = True
                self.emit(kind, str(episode['since']), bad_text, '', now_ms_)
        else:
            if episode['open']:
                self.emit(kind, f"ok-{episode['since']}", ok_text, '', now_ms_, title=ok_title)
            episode['since'], episode['open'] = None, False

    def check_health(self, now_ms_):
        if self.mqtt_health is None:
            return
        health = self.mqtt_health()
        enabled = bool(health.get('enabled'))
        down = enabled and (not (health.get('connected') and health.get('subscribed') and health.get('network_running')
                                 and health.get('worker_alive', True))
                            or bool(health.get('worker_error') or health.get('network_error')))
        capacity = health.get('queue_capacity') or 0
        overloaded = enabled and not down and (
            (capacity > 0 and health.get('queue_depth', 0) / capacity >= OVERLOAD_QUEUE_RATIO)
            or health.get('lag_ms', 0) > health.get('lag_budget_ms', float('inf')))
        self._episode('mqtt_down', down, now_ms_, self._setting('mqtt_down')['params']['grace_s'],
                      "Il backend non è connesso al broker MQTT o non elabora i messaggi: i dati dell'auto non arrivano.",
                      'MQTT ripristinato', 'La connessione al broker MQTT funziona di nuovo.')
        self._episode('backend_overloaded', overloaded, now_ms_, self._setting('backend_overloaded')['params']['grace_s'],
                      f"Coda MQTT {health.get('queue_depth', 0)}/{capacity}, ritardo {round(health.get('lag_ms', 0))} ms: "
                      "l'elaborazione non tiene il passo.",
                      'Backend tornato normale', 'La coda MQTT e il ritardo sono rientrati nei limiti.')

    # ---- release notes (WI-143) -----------------------------------------------------------------------------
    def check_release(self, now_ms_):
        """Once per backend version: the version and what changed since the one this database saw last. A first run only announces the current one."""
        from backend.core import version
        if not version.RELEASES:
            return
        last = self._state('release_version')
        if last == version.VERSION:
            return
        message = version.release_message(version.releases_since(last), last, version.BUILD)
        self.emit('release', version.VERSION, message, 'sistema', now_ms_, title=f'Nuova versione {version.VERSION}')
        self._set_state('release_version', version.VERSION)

    # ---- the weekly summary (WI-132 D4) --------------------------------------------------------------------
    def _week_devices(self):
        with self.storage._lock:
            return [r[0] for r in self.storage.connection.execute('SELECT DISTINCT device_id FROM physical_trips ORDER BY device_id')]

    def check_week(self, now_ms_):
        """From Monday at the chosen hour (Italian time) the week just ended is summarised once; a backend that was off then catches up."""
        if self.weekly is None:
            return
        from backend.assistant.weekly_summary import telegram_text, week_bounds, week_label
        start, end, monday = week_bounds(now_ms_)
        if now_ms_ < end + self._setting('week_summary')['params']['hour'] * 3_600_000:
            return
        for device in self._week_devices():
            key = f'{device}:{monday.date().isoformat()}'
            if self._seen('week_summary', key):
                continue
            try:
                week = self.weekly.build(device, start, end)
            except Exception:  # noqa: BLE001 - a week that cannot be built is skipped, never retried every five seconds
                log.exception('weekly summary of %s failed', device)
                self._mark_silent('week_summary', key, now_ms_)
                continue
            if not week['week']['trips']:
                self._mark_silent('week_summary', key, now_ms_)   # nothing to say about a week without trips
                continue
            label = week_label(monday)
            delivery = self.emit('week_summary', key, telegram_text(week, label, self.config.links(next_path('trips'))), device, now_ms_, title=f'Settimana {label}')
            if self.ai is not None:
                self._spawn(self._week_ai_job, device, week, label, delivery)

    def _week_ai_job(self, device, week, label, delivery_id):
        from backend.assistant.weekly_summary import week_block
        try:
            if not self.ai.enabled or not self._setting('week_ai')['enabled']:
                return
            result = self.ai.week_report(device, week, label)       # saved in the database whether or not Telegram carries it
            if result and self._setting('week_ai')['telegram'] and delivery_id is not None and self.outbox is not None:
                base = self.outbox.text_of(delivery_id)
                if base and '\U0001F916 Assistente' not in base:
                    self.outbox.edit(delivery_id, f'{base}\n\n{week_block(result["output"], result.get("model", ""))}')
        except Exception:  # noqa: BLE001 - the numbers are already out; the assistant is a bonus
            log.exception('weekly assistant text failed')

    def week_text(self):
        """The week in progress, for the /settimana command: same numbers, no comparison (the week is not over)."""
        if self.weekly is None:
            return 'Il riepilogo settimanale non è disponibile.'
        from backend.assistant.weekly_summary import telegram_text, week_bounds, week_label
        start, end, monday = week_bounds(self._clock(), completed=False)
        parts = []
        for device in self._week_devices():
            week = self.weekly.build(device, start, end)
            week['changes'] = None
            if week['week']['trips']:
                parts.append(telegram_text(week, f'{week_label(monday)} (finora)', self.config.links(next_path('trips'))))
        return '\n\n'.join(parts) or 'Nessun viaggio questa settimana.'

    def check_disk(self, now_ms_):
        """Free space under the threshold for five minutes: one alert, one message when it recovers."""
        sample = getattr(self.monitor, 'latest', None) if self.monitor is not None else None
        free, total = (sample or {}).get('disk_free_bytes'), (sample or {}).get('disk_total_bytes')
        if not free or not total:
            return
        limit = self._setting('disk_low')['params']['free_percent']
        percent = free / total * 100
        self._episode('disk_low', percent < limit, now_ms_, 300,
                      f'Resta il {percent:.0f} % di spazio libero ({free / 2**30:.1f} GB): sotto la soglia del {limit} %. '
                      'Libera spazio o sposta i dati prima che il database non possa più scrivere.',
                      'Spazio su disco di nuovo sufficiente', f'Spazio libero {percent:.0f} %, sopra la soglia del {limit} %.')

    def sweep_shares(self, now_ms_):
        """Links to a finished live session are closed here even if nobody opens them: first in the cycle, and never blocked by the rest."""
        if self.shares is None:
            return
        try:
            self.shares.sweep(now_ms_)
        except Exception:  # noqa: BLE001
            log.exception('share links sweep failed')

    # ---- thread ------------------------------------------------------------------
    def poll(self):
        now = self._clock()
        self.sweep_shares(now)
        self.poll_trips(now)
        self.check_esp(now)
        self.check_health(now)
        self.check_disk(now)
        self.check_week(now)
        self.check_release(now)

    def wake(self):
        """Poll now instead of at the next interval (any thread; the poll itself stays on the monitor thread)."""
        self._wake.set()

    def _work(self):
        while not self._stop.is_set():
            self._wake.wait(POLL_S)
            self._wake.clear()
            if self._stop.is_set():
                return
            try:
                self.poll()
            except Exception:  # noqa: BLE001 - monitoring must never die
                log.exception('system events poll failed')

    def start(self):
        if self._thread is None:
            self._thread = threading.Thread(target=self._work, name='system-events', daemon=True)
            self._thread.start()

    def close(self):
        self._stop.set()
        self._wake.set()
        if self._thread is not None:
            self._thread.join(5)
