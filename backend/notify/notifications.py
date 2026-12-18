"""User-configured notification rules evaluated on every accepted telemetry message (WI-128).

Rules live in SQLite (additive tables, schema version unchanged). A rule fires on the
inactive -> active transition and, optionally, again every `cooldown_s` while it stays
active. Missing/stale/invalidated values never fire and never clear a rule.
"""
import math
import logging
import operator
import threading
from dataclasses import dataclass

from backend.ingest.battery import battery_summary
from backend.ingest.device_health import health_summary
from backend.ingest.mobile_network import network_summary

log = logging.getLogger(__name__)

MAX_RULES = 100
MAX_NOTIFICATIONS = 500
MIN_REFIRE_MS = 30_000  # a flapping value can never notify one rule more often than this
OPERATORS = {'>': (operator.gt, 'maggiore di'), '>=': (operator.ge, 'almeno'),
             '<': (operator.lt, 'minore di'), '<=': (operator.le, 'al massimo')}
SEVERITIES = ('info', 'warning', 'critical')
SEVERITY_ICON = {'info': 'ℹ️', 'warning': '⚠️', 'critical': '🚨'}
ABNORMAL_RESETS = {'RESET_PANIC', 'RESET_INT_WDT', 'RESET_TASK_WDT', 'RESET_WDT', 'RESET_BROWNOUT'}
QUALITY_VALID = 1
SEMANTIC_IDS = {'speed_kmh': 2, 'rpm': 1, 'throttle_pct': 3, 'pedal_pct': 5}

SCHEMA = """
CREATE TABLE IF NOT EXISTS notification_rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    metric TEXT NOT NULL,
    operator TEXT NOT NULL,
    threshold REAL NOT NULL,
    severity TEXT NOT NULL,
    device_id TEXT,
    cooldown_s INTEGER NOT NULL DEFAULT 0,
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS notification_rule_state (
    rule_id INTEGER NOT NULL REFERENCES notification_rules(id) ON DELETE CASCADE,
    device_id TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 0,
    last_fired_ms INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (rule_id, device_id)
);
CREATE TABLE IF NOT EXISTS notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    rule_id INTEGER,
    rule_name TEXT NOT NULL,
    device_id TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL,
    metric TEXT NOT NULL,
    value REAL NOT NULL,
    threshold REAL NOT NULL,
    operator TEXT NOT NULL,
    unit TEXT NOT NULL,
    severity TEXT NOT NULL,
    message TEXT NOT NULL,
    read_at_ms INTEGER
);
CREATE INDEX IF NOT EXISTS idx_notifications_unread ON notifications(read_at_ms, id);
"""


@dataclass(frozen=True)
class Context:
    health: dict
    battery: dict
    network: dict
    gps: object
    semantic: dict


@dataclass(frozen=True)
class Metric:
    id: str
    label: str
    unit: str
    group: str
    extract: object  # Context -> float | None
    hint: str = ''

    def public(self):
        return {'id': self.id, 'label': self.label, 'unit': self.unit, 'group': self.group, 'hint': self.hint}


def _esp(field, scale=1.0):
    def extract(c):
        value = c.health['esp'].get(field) if c.health.get('present') else None
        return None if value is None else value * scale
    return extract


def _modem(kind, key):
    def extract(c):
        if not c.health.get('present'):
            return None
        part = c.health['modem'][kind]
        return part[key] if part['observation']['fresh'] else None
    return extract


def _abnormal_reset(c):
    if not c.health.get('present'):
        return None
    return 1.0 if c.health['esp']['reset_reason'] in ABNORMAL_RESETS else 0.0


def _battery(key):
    def extract(c):
        b = c.battery
        return b.get(key) if b.get('present') and b.get('fresh') else None
    return extract


def _rssi(c):
    power = (c.network.get('power') or {}) if c.network.get('present') else {}
    return power.get('rssi_dbm') if (power.get('observation') or {}).get('fresh') else None


def _gps(field, valid_flag):
    def extract(c):
        g = c.gps
        return float(getattr(g, field)) if g.fix_valid and getattr(g, valid_flag) else None
    return extract


def _semantic(name):
    def extract(c):
        m = c.semantic.get(SEMANTIC_IDS[name])
        return float(m.value) if m is not None and m.quality == QUALITY_VALID and math.isfinite(m.value) else None
    return extract


METRICS = (
    Metric('esp_temp_c', 'Temperatura ESP32', '°C', 'ESP32', _esp('temperature_c'), 'Sensore interno del chip'),
    Metric('cpu_core0_pct', 'CPU ESP32 · core 0', '%', 'ESP32', _esp('cpu_load_core0_pct')),
    Metric('cpu_core1_pct', 'CPU ESP32 · core 1', '%', 'ESP32', _esp('cpu_load_core1_pct')),
    Metric('heap_used_pct', 'RAM ESP32 usata', '%', 'ESP32', _esp('heap_used_pct')),
    Metric('heap_min_free_kb', 'RAM ESP32 · minimo storico libero', 'KB', 'ESP32', _esp('heap_min_free', 1 / 1024),
           'Si abbassa fino a un minimo dall’avvio: soglia «minore di»'),
    Metric('psram_used_pct', 'PSRAM usata', '%', 'ESP32', _esp('psram_used_pct')),
    Metric('flash_app_used_pct', 'Flash · partizione firmware occupata', '%', 'ESP32', _esp('flash_app_used_pct')),
    Metric('abnormal_reset', 'Riavvio anomalo ESP32', '', 'ESP32', _abnormal_reset,
           '1 = ultimo riavvio per panic, watchdog o brownout; usa «almeno 1»'),
    Metric('modem_supply_v', 'Tensione modulo SIM', 'V', 'Modulo SIM', _modem('supply', 'volts'), 'Solo letture recenti'),
    Metric('modem_temp_c', 'Temperatura modulo SIM', '°C', 'Modulo SIM', _modem('temperature', 'celsius'), 'Solo letture recenti'),
    Metric('battery_soc_pct', 'Batteria ESP · carica', '%', 'Batteria ESP', _battery('state_of_charge_pct')),
    Metric('battery_voltage_v', 'Batteria ESP · tensione', 'V', 'Batteria ESP', _battery('voltage_v')),
    Metric('rssi_dbm', 'Segnale mobile (RSSI)', 'dBm', 'Rete e GNSS', _rssi, 'Più negativo = più debole'),
    Metric('gps_sats_total', 'Satelliti GNSS usati', '', 'Rete e GNSS', _gps('sats_total', 'sats_total_valid'), 'Solo con fix valido'),
    Metric('gps_hdop', 'HDOP GNSS', '', 'Rete e GNSS', _gps('hdop', 'hdop_valid'), 'Solo con fix valido; più alto = peggio'),
    Metric('speed_kmh', 'Velocità', 'km/h', 'Veicolo', _semantic('speed_kmh'), 'Solo misure valide'),
    Metric('rpm', 'Regime motore', 'giri/min', 'Veicolo', _semantic('rpm'), 'Solo misure valide'),
    Metric('throttle_pct', 'Posizione farfalla', '%', 'Veicolo', _semantic('throttle_pct'), 'Solo misure valide'),
    Metric('pedal_pct', 'Pedale acceleratore', '%', 'Veicolo', _semantic('pedal_pct'), 'Solo misure valide'),
)
METRIC_BY_ID = {m.id: m for m in METRICS}


def _number(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError('threshold must be a finite number')
    if abs(value) > 1e9:
        raise ValueError('threshold out of range')
    return float(value)


def fmt(value):
    return f'{value:.2f}'.rstrip('0').rstrip('.').replace('.', ',') if value % 1 else str(int(value))


def describe(metric, op, threshold):
    unit = f' {metric.unit}' if metric.unit else ''
    return f'{metric.label} {OPERATORS[op][1]} {fmt(threshold)}{unit}'


class NotificationService:
    def __init__(self, storage):
        self.storage = storage
        self._rules = None  # cache of enabled rules, dropped on every rule change
        self._state = {}
        self._guard = threading.Lock()
        self.outbox = None  # external channel (WI-131), set by the service; optional
        self.push = None    # phone notifications (WI-145), set by the service; optional
        # Additive tables, created once; an already prepared database is opened without any write statement.
        with storage._lock:
            missing = storage.connection.execute(
                "SELECT COUNT(*) FROM sqlite_master WHERE name IN ('notification_rules','notification_rule_state','notifications')"
            ).fetchone()[0] != 3
        if missing:
            with storage._lock, storage.connection:
                storage.connection.executescript(SCHEMA)
        with storage._lock:
            has_telegram = any(r[1] == 'telegram' for r in storage.connection.execute('PRAGMA table_info(notification_rules)'))
        if not has_telegram:  # WI-131: additive column; existing rules stay in-app only
            with storage._lock, storage.connection:
                storage.connection.execute('ALTER TABLE notification_rules ADD COLUMN telegram INTEGER NOT NULL DEFAULT 0')
        with storage._lock:
            has_push = any(r[1] == 'push' for r in storage.connection.execute('PRAGMA table_info(notification_rules)'))
        if not has_push:  # WI-145: additive column; existing rules do not start pushing to the phone by themselves
            with storage._lock, storage.connection:
                storage.connection.execute('ALTER TABLE notification_rules ADD COLUMN push INTEGER NOT NULL DEFAULT 0')

    # ---- catalogue and rules -------------------------------------------------
    @staticmethod
    def catalog():
        return {'items': [m.public() for m in METRICS],
                'operators': [{'id': k, 'label': v[1]} for k, v in OPERATORS.items()],
                'severities': list(SEVERITIES)}

    def _row(self, row):
        data = dict(row)
        data['enabled'] = bool(data['enabled'])
        data['telegram'] = bool(data.get('telegram'))
        data['push'] = bool(data.get('push'))
        metric = METRIC_BY_ID.get(data['metric'])
        data['unit'] = metric.unit if metric else ''
        data['metric_label'] = metric.label if metric else data['metric']
        return data

    def list_rules(self):
        with self.storage._lock:
            rows = self.storage.connection.execute('SELECT * FROM notification_rules ORDER BY id').fetchall()
        return {'items': [self._row(r) for r in rows]}

    def _validated(self, data, current=None):
        if not isinstance(data, dict):
            raise ValueError('JSON object required')
        merged = dict(current or {'operator': '>', 'severity': 'warning', 'device_id': None, 'cooldown_s': 0,
                                  'enabled': True, 'name': '', 'telegram': False, 'push': False})
        merged.update({k: v for k, v in data.items() if k in
                       ('name', 'metric', 'operator', 'threshold', 'severity', 'device_id', 'cooldown_s', 'enabled',
                        'telegram', 'push')})
        metric = METRIC_BY_ID.get(merged.get('metric'))
        if metric is None:
            raise ValueError('unknown metric')
        if merged['operator'] not in OPERATORS:
            raise ValueError('unknown operator')
        if merged['severity'] not in SEVERITIES:
            raise ValueError('unknown severity')
        merged['threshold'] = _number(merged.get('threshold'))
        cooldown = merged['cooldown_s']
        if isinstance(cooldown, bool) or not isinstance(cooldown, int) or not 0 <= cooldown <= 86400:
            raise ValueError('cooldown_s must be an integer 0..86400')
        device = merged['device_id']
        if device in ('', None):
            merged['device_id'] = None
        elif not isinstance(device, str) or len(device) > 64:
            raise ValueError('device_id must be a string up to 64 characters')
        if not isinstance(merged['enabled'], bool):
            raise ValueError('enabled must be boolean')
        if not isinstance(merged['telegram'], bool):
            raise ValueError('telegram must be boolean')
        if not isinstance(merged['push'], bool):
            raise ValueError('push must be boolean')
        name = merged.get('name')
        if name is not None and not isinstance(name, str):
            raise ValueError('name must be text')
        name = (name or '').strip()
        if len(name) > 60:
            raise ValueError('name is limited to 60 characters')
        merged['name'] = name or describe(metric, merged['operator'], merged['threshold'])
        return merged

    def create_rule(self, data, now_ms):
        rule = self._validated(data)
        with self.storage._lock, self.storage.connection:
            count = self.storage.connection.execute('SELECT COUNT(*) FROM notification_rules').fetchone()[0]
            if count >= MAX_RULES:
                raise ValueError(f'rule limit reached ({MAX_RULES})')
            cursor = self.storage.connection.execute(
                """INSERT INTO notification_rules(name,metric,operator,threshold,severity,device_id,cooldown_s,enabled,telegram,push,created_at_ms)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?)""",
                (rule['name'], rule['metric'], rule['operator'], rule['threshold'], rule['severity'],
                 rule['device_id'], rule['cooldown_s'], int(rule['enabled']), int(rule['telegram']), int(rule['push']), now_ms))
            rule_id = cursor.lastrowid
        self._invalidate()
        return self.get_rule(rule_id)

    def get_rule(self, rule_id):
        with self.storage._lock:
            row = self.storage.connection.execute('SELECT * FROM notification_rules WHERE id=?', (rule_id,)).fetchone()
        return None if row is None else self._row(row)

    def update_rule(self, rule_id, data):
        current = self.get_rule(rule_id)
        if current is None:
            return None
        # Changing what the rule watches or compares restarts its life cycle (and regenerates an automatic name).
        auto_name = current['name'] == describe(METRIC_BY_ID[current['metric']], current['operator'], current['threshold']) \
            if current['metric'] in METRIC_BY_ID else False
        if auto_name and 'name' not in data:
            current = {**current, 'name': ''}
        rule = self._validated(data, current)
        with self.storage._lock, self.storage.connection:
            self.storage.connection.execute(
                """UPDATE notification_rules SET name=?,metric=?,operator=?,threshold=?,severity=?,device_id=?,
                   cooldown_s=?,enabled=?,telegram=?,push=? WHERE id=?""",
                (rule['name'], rule['metric'], rule['operator'], rule['threshold'], rule['severity'],
                 rule['device_id'], rule['cooldown_s'], int(rule['enabled']), int(rule['telegram']), int(rule['push']), rule_id))
            self.storage.connection.execute('DELETE FROM notification_rule_state WHERE rule_id=?', (rule_id,))
        self._invalidate()
        return self.get_rule(rule_id)

    def delete_rule(self, rule_id):
        with self.storage._lock, self.storage.connection:
            cursor = self.storage.connection.execute('DELETE FROM notification_rules WHERE id=?', (rule_id,))
        self._invalidate()
        return cursor.rowcount > 0

    def _invalidate(self):
        with self._guard:
            self._rules = None
            self._state = {}

    # ---- notifications ------------------------------------------------------
    def list(self, limit=50, after_id=None, unread_only=False):
        if not 1 <= limit <= 200:
            raise ValueError('limit must be 1..200')
        where, params = [], []
        if after_id is not None:
            where.append('id>?')
            params.append(after_id)
        if unread_only:
            where.append('read_at_ms IS NULL')
        with self.storage.reader() as c:
            # Un'unica transazione di lettura: items, unread e last_id coerenti (serve ad after_id).
            in_tx = c.in_transaction
            if not in_tx:
                c.execute('BEGIN')
            try:
                rows = c.execute(
                    'SELECT * FROM notifications' + (' WHERE ' + ' AND '.join(where) if where else '') +
                    ' ORDER BY id DESC LIMIT ?', (*params, limit)).fetchall()
                unread = c.execute(
                    'SELECT COUNT(*) FROM notifications WHERE read_at_ms IS NULL').fetchone()[0]
                last_id = c.execute('SELECT COALESCE(MAX(id),0) FROM notifications').fetchone()[0]
            finally:
                if not in_tx:
                    c.execute('ROLLBACK')
        return {'items': [dict(r) for r in rows], 'unread_count': unread, 'last_id': last_id}

    def mark_read(self, data, now_ms):
        if not isinstance(data, dict):
            raise ValueError('JSON object required')
        with self.storage._lock, self.storage.connection:
            if data.get('all') is True:
                self.storage.connection.execute('UPDATE notifications SET read_at_ms=? WHERE read_at_ms IS NULL', (now_ms,))
            else:
                ids = data.get('ids')
                if not isinstance(ids, list) or not 1 <= len(ids) <= 200 or \
                        any(isinstance(i, bool) or not isinstance(i, int) for i in ids):
                    raise ValueError('ids must be a list of 1..200 integers, or {"all": true}')
                self.storage.connection.executemany(
                    'UPDATE notifications SET read_at_ms=? WHERE id=? AND read_at_ms IS NULL', [(now_ms, i) for i in ids])
        return {'unread_count': self.list(1)['unread_count']}

    # ---- evaluation -----------------------------------------------------------
    def _enabled_rules(self):
        with self._guard:
            if self._rules is None:
                with self.storage._lock:
                    self._rules = [dict(r) for r in self.storage.connection.execute(
                        'SELECT * FROM notification_rules WHERE enabled=1 ORDER BY id')]
            return self._rules

    def _state_of(self, rule_id, device_id):
        key = (rule_id, device_id)
        with self._guard:
            state = self._state.get(key)
        if state is None:
            with self.storage._lock:
                row = self.storage.connection.execute(
                    'SELECT active,last_fired_ms FROM notification_rule_state WHERE rule_id=? AND device_id=?',
                    key).fetchone()
            state = {'active': bool(row['active']), 'last_fired_ms': row['last_fired_ms']} if row else \
                {'active': False, 'last_fired_ms': 0}
            with self._guard:
                self._state[key] = state
        return state

    def evaluate(self, envelope, decoded, now_ms):
        """Never raises: notifications must not be able to break ingestion."""
        try:
            rules = self._enabled_rules()
            if not rules:
                return 0
            ctx = Context(health_summary(envelope), battery_summary(envelope), network_summary(envelope),
                          envelope.gps, {m.signal_id: m for m in decoded.semantic_measurements})
            return sum(self._evaluate_rule(rule, ctx, envelope.device_id, now_ms) for rule in rules)
        except Exception:  # noqa: BLE001
            log.exception('notification evaluation failed')
            return 0

    def _evaluate_rule(self, rule, ctx, device_id, now_ms):
        if rule['device_id'] and rule['device_id'] != device_id:
            return 0
        metric = METRIC_BY_ID.get(rule['metric'])
        value = metric.extract(ctx) if metric else None
        if value is None or not math.isfinite(value):
            return 0
        met = OPERATORS[rule['operator']][0](value, rule['threshold'])
        state = self._state_of(rule['id'], device_id)
        fire = False
        if met and not state['active']:
            fire = now_ms - state['last_fired_ms'] >= MIN_REFIRE_MS
        elif met and rule['cooldown_s'] > 0:
            fire = now_ms - state['last_fired_ms'] >= max(rule['cooldown_s'] * 1000, MIN_REFIRE_MS)
        elif not met and state['active']:
            state['active'] = False
            self._save_state(rule['id'], device_id, state)
            return 0
        if not fire:
            return 0
        unit = f' {metric.unit}' if metric.unit else ''
        message = f'{metric.label}: {fmt(round(value, 2))}{unit} ({OPERATORS[rule["operator"]][1]} {fmt(rule["threshold"])}{unit})'
        with self.storage._lock, self.storage.connection:
            notification_id = self.storage.connection.execute(
                """INSERT INTO notifications(rule_id,rule_name,device_id,created_at_ms,metric,value,threshold,operator,unit,severity,message)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?)""",
                (rule['id'], rule['name'], device_id, now_ms, metric.id, value, rule['threshold'], rule['operator'],
                 metric.unit, rule['severity'], message)).lastrowid
            self.storage.connection.execute(
                'DELETE FROM notifications WHERE id <= (SELECT MAX(id) FROM notifications) - ?', (MAX_NOTIFICATIONS,))
        state['active'], state['last_fired_ms'] = True, now_ms
        self._save_state(rule['id'], device_id, state)
        if rule.get('telegram') and self.outbox is not None:
            self.outbox.enqueue('rule', f'{SEVERITY_ICON[rule["severity"]]} {rule["name"]}\n{message}')
        if rule.get('push') and self.push is not None:
            self.push.send(rule['name'], message, '/app#notifiche', f'rule-{rule["id"]}', rule['severity'])
        return 1

    def _save_state(self, rule_id, device_id, state):
        with self.storage._lock, self.storage.connection:
            self.storage.connection.execute(
                """INSERT INTO notification_rule_state(rule_id,device_id,active,last_fired_ms) VALUES(?,?,?,?)
                   ON CONFLICT(rule_id,device_id) DO UPDATE SET active=excluded.active,last_fired_ms=excluded.last_fired_ms""",
                (rule_id, device_id, int(state['active']), state['last_fired_ms']))
