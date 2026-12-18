"""Manutenzione programmata, storico interventi, allegati e scadenze (WI-137, ADR-0115).

Le voci (olio, freni, gomme...) hanno un intervallo in km e/o in mesi. L'ultimo intervento è l'ultimo registro attivo della voce
(altrimenti la base inserita a mano). I km correnti sono l'odometro letto dal CAN (0x552 `P015_Com_lTotDst`) oppure, se manca, l'ultima
lettura manuale più i km dei viaggi successivi. Un intervento annullato non si cancella: resta nello storico con stato `voided`.
Gli allegati (foto, PDF) stanno su disco accanto al database; nel database restano solo i metadati."""
import calendar
import hashlib
import json
import logging
import os
import re
import threading
import time
from datetime import date, datetime, timezone

from backend.driving.brake_usage import wear_trend
from backend.costs.fuel_costs import GROUPS, bucket
from backend.notify.telegram import next_path

log = logging.getLogger('wave.maintenance')

ODOMETER_SIGNAL = (0x552, 'P015_Com_lTotDst')
ODOMETER_WINDOW_IDS = 1_000_000
ODOMETER_TTL_S = 60
DAY_MS = 86400_000
LEVELS = ('overdue', 'soon', 'ok', 'unknown', 'disabled')
LOG_KINDS = ('service', 'check', 'expense')
DEFAULT_SETTINGS = {'warn_km': 1000, 'warn_days': 30, 'registration_date': None, 'odometer_manual': None, 'notify': True}
RANGES = {'warn_km': (0, 20000), 'warn_days': (0, 180)}
MAX_ATTACHMENT_BYTES = 12 * 1024 * 1024
MAX_ATTACHMENTS_PER_LOG = 12
MAX_TOTAL_BYTES = 2 * 1024 ** 3
MAX_ITEMS = 200
MAX_COST = 1_000_000.0
CHECK_EVERY_S = 600
MIME_EXT = {'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic'}

SCHEMA = """
CREATE TABLE IF NOT EXISTS maintenance_items (
    id INTEGER PRIMARY KEY, device_id TEXT NOT NULL, code TEXT, name TEXT NOT NULL, part TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL DEFAULT 'service' CHECK(kind IN ('service','fixed')),
    interval_km INTEGER, interval_months INTEGER, first_months INTEGER, from_registration INTEGER NOT NULL DEFAULT 0,
    baseline_km REAL, baseline_ms INTEGER, enabled INTEGER NOT NULL DEFAULT 1, children TEXT NOT NULL DEFAULT '[]',
    info TEXT NOT NULL DEFAULT '', created_ms INTEGER NOT NULL, updated_ms INTEGER NOT NULL, UNIQUE(device_id, code));
CREATE TABLE IF NOT EXISTS maintenance_log (
    id INTEGER PRIMARY KEY, device_id TEXT NOT NULL, item_id INTEGER REFERENCES maintenance_items(id),
    title TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('service','check','expense')), occurred_ms INTEGER NOT NULL,
    km REAL, cost REAL, note TEXT NOT NULL DEFAULT '', group_id INTEGER,
    status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','voided')), created_ms INTEGER NOT NULL, updated_ms INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS maintenance_log_item ON maintenance_log(item_id, occurred_ms);
CREATE INDEX IF NOT EXISTS maintenance_log_time ON maintenance_log(device_id, occurred_ms);
CREATE TABLE IF NOT EXISTS maintenance_attachments (
    id INTEGER PRIMARY KEY, log_id INTEGER NOT NULL REFERENCES maintenance_log(id), filename TEXT NOT NULL, mime TEXT NOT NULL,
    size INTEGER NOT NULL, sha256 TEXT NOT NULL, stored_name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','voided')), created_ms INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS maintenance_attachment_log ON maintenance_attachments(log_id);
CREATE TABLE IF NOT EXISTS maintenance_state (name TEXT PRIMARY KEY, value TEXT NOT NULL);
"""

# Voci predefinite per la Peugeot 208 II GT 1.2 PureTech 100: intervalli tipici Stellantis, da controllare sul libretto [V].
# part = componente nel modello 3D (vedi gui/wave/src/maintenance3d.js).
PRESETS = [
    dict(code='service', name='Tagliando completo', part='engine', interval_km=20000, interval_months=12, children=['oil', 'cabin_filter'],
         info='Voce madre: registrandola si registrano anche olio motore e filtro abitacolo.'),
    dict(code='oil', name='Olio motore e filtro olio', part='engine', interval_km=15000, interval_months=12,
         info='Intervallo breve per scelta: la cinghia di distribuzione è a bagno d\'olio e teme l\'olio degradato. Specifica PSA B71 2312 (0W-30).'),
    dict(code='cabin_filter', name='Filtro abitacolo', part='cabin', interval_km=20000, interval_months=12),
    dict(code='air_filter', name='Filtro aria motore', part='engine', interval_km=40000, interval_months=36),
    dict(code='spark_plugs', name='Candele', part='engine', interval_km=60000, interval_months=60,
         info='Con motore turbo a bassi giri conviene non allungare l\'intervallo.'),
    dict(code='timing_belt', name='Cinghia di distribuzione (a bagno d\'olio)', part='engine', interval_km=100000, interval_months=72,
         first_months=72, from_registration=True, baseline_km=0,
         info='Intervallo prudente. Una cinghia degradata può intasare il filtro dell\'olio. Serve la data di immatricolazione nelle impostazioni.'),
    dict(code='brake_fluid', name='Liquido freni', part='brakes_front', interval_months=24),
    dict(code='brake_pads', name='Pastiglie freni (controllo)', part='brakes_front', interval_km=20000,
         info='Si registra «controllato» o «sostituito»: non c\'è un intervallo fisso di sostituzione.'),
    dict(code='brake_discs', name='Dischi freni (controllo)', part='brakes_rear', interval_km=40000),
    dict(code='tyres_front', name='Gomme anteriori', part='tyres_front', interval_km=40000, info='Sostituzione a ~40.000 km, secondo l\'usura.'),
    dict(code='tyres_rear', name='Gomme posteriori', part='tyres_rear', interval_km=40000, info='Sostituzione a ~40.000 km, secondo l\'usura.'),
    dict(code='tyre_rotation', name='Controllo e inversione gomme', part='tyres_front', interval_km=10000,
         info='Pressione, usura ed eventuale inversione degli assi.'),
    dict(code='battery', name='Batteria 12 V', part='battery', interval_months=60, info='Lo Stop&Start sollecita molto la batteria.'),
    dict(code='coolant', name='Liquido refrigerante', part='coolant', interval_km=100000, interval_months=60),
    dict(code='gearbox_oil', name='Olio cambio manuale', part='gearbox', enabled=False,
         info='Normalmente «a vita»: voce disattivata, da attivare se il tuo meccanico lo prevede.'),
    dict(code='inspection', name='Revisione', part='', kind='fixed', interval_months=24, first_months=48, from_registration=True,
         info='La prima a 4 anni dall\'immatricolazione, poi ogni 2 anni.'),
    dict(code='road_tax', name='Bollo', part='', kind='fixed', interval_months=12),
    dict(code='insurance', name='Assicurazione', part='', kind='fixed', interval_months=12),
]


def now_ms():
    return time.time_ns() // 1_000_000


def add_months(ms, months):
    moment = datetime.fromtimestamp(ms / 1000, timezone.utc)
    index = moment.month - 1 + months
    year, month = moment.year + index // 12, index % 12 + 1
    day = min(moment.day, calendar.monthrange(year, month)[1])
    return int(moment.replace(year=year, month=month, day=day).timestamp() * 1000)


def parse_date_ms(value):
    """'YYYY-MM-DD' (or ms) -> UTC ms at midday, so the day stays the same in every timezone."""
    if isinstance(value, bool):
        raise ValueError('invalid date')
    if isinstance(value, (int, float)):
        if not 0 < value < 4_102_444_800_000:
            raise ValueError('date out of range')
        return int(value)
    if not isinstance(value, str) or not re.fullmatch(r'\d{4}-\d{2}-\d{2}', value):
        raise ValueError('date must be YYYY-MM-DD')
    day = date.fromisoformat(value)
    if not 1990 <= day.year <= 2100:
        raise ValueError('date out of range')
    return int(datetime(day.year, day.month, day.day, 12, tzinfo=timezone.utc).timestamp() * 1000)


def _number(value, name, low, high, integer=False, allow_none=True):
    if value is None or value == '':
        if allow_none:
            return None
        raise ValueError(f'{name} is required')
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not low <= value <= high or value != value:
        raise ValueError(f'{name} must be a number {low}..{high}')
    return int(value) if integer else float(value)


def _text(value, name, limit, required=False):
    if value is None:
        value = ''
    if not isinstance(value, str):
        raise ValueError(f'{name} must be text')
    value = value.strip()
    if required and not value:
        raise ValueError(f'{name} is required')
    if len(value) > limit:
        raise ValueError(f'{name} is too long (max {limit})')
    return value


def parse_settings(data, current=None):
    if not isinstance(data, dict):
        raise ValueError('JSON object required')
    unknown = set(data) - set(DEFAULT_SETTINGS)
    if unknown:
        raise ValueError('unknown settings: ' + ', '.join(sorted(unknown)))
    result = dict(current or DEFAULT_SETTINGS)
    for name, value in data.items():
        if name == 'notify':
            if not isinstance(value, bool):
                raise ValueError('notify must be true or false')
        elif name == 'registration_date':
            if value is not None:
                parse_date_ms(value)
                value = value if isinstance(value, str) else datetime.fromtimestamp(value / 1000, timezone.utc).date().isoformat()
        elif name == 'odometer_manual':
            if value is not None:
                if not isinstance(value, dict) or set(value) - {'km', 'at_ms'}:
                    raise ValueError('odometer_manual must be {km, at_ms}')
                value = {'km': _number(value.get('km'), 'km', 0, 2_000_000, allow_none=False),
                         'at_ms': _number(value.get('at_ms'), 'at_ms', 1, 4_102_444_800_000, integer=True, allow_none=False)}
        else:
            low, high = RANGES[name]
            value = _number(value, name, low, high, integer=True, allow_none=False)
        result[name] = value
    return result


# ---- pure evaluation -----------------------------------------------------------------------------------
def evaluate(item, last, odometer_km, now, km_per_day, warn_km, warn_days, registration_ms=None):
    """Status of one item. `last` = {'km','ms'} of the last intervention (or the base), values may be None."""
    out = {'level': 'unknown', 'due_km': None, 'remaining_km': None, 'due_ms': None, 'remaining_days': None, 'forecast_ms': None,
           'progress': None, 'basis': None, 'notes': []}
    if not item['enabled']:
        out['level'] = 'disabled'
        return out
    interval_km, interval_months = item['interval_km'], item['interval_months']
    last_km, last_ms = last.get('km'), last.get('ms')
    progress = []
    candidates = []
    if interval_km:
        if odometer_km is None:
            out['notes'].append('odometer_missing')
        elif last_km is not None:
            out['due_km'] = last_km + interval_km
            out['remaining_km'] = out['due_km'] - odometer_km
            progress.append((max(0.0, (odometer_km - last_km) / interval_km), 'km'))
            if out['remaining_km'] > 0 and km_per_day:
                candidates.append(now + int(out['remaining_km'] / km_per_day * DAY_MS))
    if interval_months:
        if last_ms is not None:
            out['due_ms'] = add_months(last_ms, interval_months)
        elif item['from_registration'] and registration_ms is not None:
            out['due_ms'] = add_months(registration_ms, item['first_months'] or interval_months)
            last_ms = registration_ms
        elif item['from_registration']:
            out['notes'].append('registration_missing')
        if out['due_ms'] is not None:
            out['remaining_days'] = (out['due_ms'] - now) // DAY_MS
            total = max(1, out['due_ms'] - last_ms) if last_ms is not None else None
            if total:
                progress.append((max(0.0, (now - last_ms) / total), 'time'))
            if out['due_ms'] > now:
                candidates.append(out['due_ms'])
    if not progress and out['remaining_km'] is None and out['remaining_days'] is None:
        return out
    if candidates:
        out['forecast_ms'] = min(candidates)
    if progress:
        out['progress'], out['basis'] = max(progress)
        out['progress'] = round(out['progress'], 3)
    overdue = (out['remaining_km'] is not None and out['remaining_km'] <= 0) or (
        out['remaining_days'] is not None and out['remaining_days'] <= 0)
    soon = (out['remaining_km'] is not None and out['remaining_km'] <= warn_km) or (
        out['remaining_days'] is not None and out['remaining_days'] <= warn_days)
    out['level'] = 'overdue' if overdue else 'soon' if soon else 'ok'
    return out


class MaintenanceService:
    def __init__(self, storage, digests, attachments_dir=None, clock=now_ms):
        self.storage, self.digests, self._clock = storage, digests, clock
        self.attachments_dir = attachments_dir
        self.events = None   # SystemEvents, impostato dal servizio
        self.tyres = None    # TyreCheckService (WI-166), impostato dal servizio
        self._odo_cache = {}
        self._stop = threading.Event()
        self._thread = None
        with storage._lock:
            ready = storage.connection.execute(
                "SELECT COUNT(*) FROM sqlite_master WHERE name IN ('maintenance_items','maintenance_log','maintenance_attachments','maintenance_state')"
            ).fetchone()[0] == 4
        if not ready:
            with storage._lock, storage.connection:
                storage.connection.executescript(SCHEMA)

    # ---- settings ------------------------------------------------------------------------------------
    def _state(self, name, default=None):
        with self.storage._lock:
            row = self.storage.connection.execute('SELECT value FROM maintenance_state WHERE name=?', (name,)).fetchone()
        return row[0] if row else default

    def _set_state(self, name, value):
        with self.storage._lock, self.storage.connection:
            self.storage.connection.execute(
                'INSERT INTO maintenance_state(name,value) VALUES(?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value', (name, value))

    def settings(self):
        try:
            stored = json.loads(self._state('settings', '{}'))
        except ValueError:
            stored = {}
        return parse_settings({k: v for k, v in stored.items() if k in DEFAULT_SETTINGS})

    def update_settings(self, data):
        merged = parse_settings(data, self.settings())
        self._set_state('settings', json.dumps(merged))
        self._odo_cache.clear()
        return merged

    # ---- odometer and usage ----------------------------------------------------------------------------
    def _can_odometer(self, device):
        with self.storage.reader() as conn:
            definition = conn.execute('SELECT id FROM dbc_signal_definitions WHERE can_id=? AND signal_name=?', ODOMETER_SIGNAL).fetchone()
            if definition is None:
                return None
            top = conn.execute('SELECT MAX(id) FROM messages').fetchone()[0] or 0
            row = conn.execute(
                """SELECT m.received_at_ms, s.value FROM dbc_samples s JOIN messages m ON m.id=s.message_id
                   WHERE s.definition_id=? AND s.message_id>? AND m.device_id=? AND s.quality=1 AND s.value>0
                   ORDER BY s.message_id DESC LIMIT 1""", (definition[0], top - ODOMETER_WINDOW_IDS, device)).fetchone()
        return {'km': float(row[1]), 'at_ms': row[0], 'source': 'can'} if row else None

    def odometer(self, device):
        """{'km','source','at_ms'}: CAN first, otherwise the manual reading plus the km driven since."""
        now = self._clock()
        cached = self._odo_cache.get(device)
        if cached and now - cached[0] < ODOMETER_TTL_S * 1000:
            return cached[1]
        result = self._can_odometer(device)
        if result is None:
            manual = self.settings()['odometer_manual']
            if manual:
                since = sum(d['distance_km'] or 0 for d in self.digests.digests(device) if d['start_ms'] > manual['at_ms'])
                result = {'km': round(manual['km'] + since, 1), 'at_ms': manual['at_ms'], 'source': 'manual'}
        result = result or {'km': None, 'at_ms': None, 'source': None}
        self._odo_cache[device] = (now, result)
        return result

    def km_per_day(self, device, days=90):
        now = self._clock()
        trips = [d for d in self.digests.digests(device) if d['start_ms'] >= now - days * DAY_MS and d['distance_km']]
        if not trips:
            return None
        span = max(7, min(days, (now - min(d['start_ms'] for d in trips)) / DAY_MS))
        return sum(d['distance_km'] for d in trips) / span

    # ---- items -----------------------------------------------------------------------------------------
    @staticmethod
    def _item(row):
        item = dict(row)
        item['enabled'] = bool(item['enabled'])
        item['from_registration'] = bool(item['from_registration'])
        item['children'] = json.loads(item['children'])
        return item

    def ensure_items(self, device):
        with self.storage._lock:
            have = self.storage.connection.execute('SELECT COUNT(*) FROM maintenance_items WHERE device_id=?', (device,)).fetchone()[0]
        if have:
            return
        now = self._clock()
        with self.storage._lock, self.storage.connection as c:
            for preset in PRESETS:
                c.execute(
                    """INSERT OR IGNORE INTO maintenance_items(device_id,code,name,part,kind,interval_km,interval_months,first_months,from_registration,
                       baseline_km,enabled,children,info,created_ms,updated_ms) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                    (device, preset['code'], preset['name'], preset['part'], preset.get('kind', 'service'), preset.get('interval_km'),
                     preset.get('interval_months'), preset.get('first_months'), int(preset.get('from_registration', False)),
                     preset.get('baseline_km'), int(preset.get('enabled', True)), json.dumps(preset.get('children', [])),
                     preset.get('info', ''), now, now))

    def _items(self, device):
        self.ensure_items(device)
        with self.storage._lock:
            rows = self.storage.connection.execute('SELECT * FROM maintenance_items WHERE device_id=? ORDER BY id', (device,)).fetchall()
        return [self._item(r) for r in rows]

    def _last_logs(self, device):
        with self.storage._lock:
            rows = self.storage.connection.execute(
                """SELECT item_id, id, occurred_ms, km FROM maintenance_log WHERE device_id=? AND status='active' AND item_id IS NOT NULL
                   ORDER BY occurred_ms, id""", (device,)).fetchall()
        last = {}
        for r in rows:   # the latest occurrence wins; an older km does not erase a newer reading
            last[r['item_id']] = {'log_id': r['id'], 'ms': r['occurred_ms'], 'km': r['km']}
        return last

    def status(self, device):
        settings = self.settings()
        odo = self.odometer(device)
        rate = self.km_per_day(device)
        now = self._clock()
        registration = parse_date_ms(settings['registration_date']) if settings['registration_date'] else None
        logs = self._last_logs(device)
        items = []
        for item in self._items(device):
            last = logs.get(item['id'])
            if last is None:
                last = {'log_id': None, 'ms': item['baseline_ms'], 'km': item['baseline_km']}
            result = evaluate(item, last, odo['km'], now, rate, settings['warn_km'], settings['warn_days'], registration)
            items.append({**item, 'last': last, **result})
        counts = {level: sum(1 for i in items if i['level'] == level) for level in LEVELS}
        order = {level: n for n, level in enumerate(LEVELS)}
        upcoming = sorted((i for i in items if i['level'] in ('overdue', 'soon', 'ok') and i['progress'] is not None),
                          key=lambda i: (order[i['level']], -(i['progress'] or 0)))
        return {'device_id': device, 'now_ms': now, 'odometer': odo, 'km_per_day': None if rate is None else round(rate, 1),
                'settings': settings, 'items': items, 'counts': counts, 'next': upcoming[0]['id'] if upcoming else None,
                'brake_use': wear_trend(self.digests.digests(device), now),   # WI-151: shown on the brake items, never changes a due date
                'attachments_enabled': self.attachments_dir is not None}

    def create_item(self, device, data):
        self.ensure_items(device)
        fields = self._item_fields(data, creating=True)
        now = self._clock()
        with self.storage._lock:
            count = self.storage.connection.execute('SELECT COUNT(*) FROM maintenance_items WHERE device_id=?', (device,)).fetchone()[0]
        if count >= MAX_ITEMS:
            raise ValueError('too many items')
        with self.storage._lock, self.storage.connection as c:
            cursor = c.execute(
                """INSERT INTO maintenance_items(device_id,code,name,part,kind,interval_km,interval_months,first_months,from_registration,baseline_km,
                   baseline_ms,enabled,children,info,created_ms,updated_ms) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (device, None, fields['name'], fields.get('part', ''), fields.get('kind', 'service'), fields.get('interval_km'),
                 fields.get('interval_months'), None, 0, fields.get('baseline_km'), fields.get('baseline_ms'),
                 int(fields.get('enabled', True)), '[]', fields.get('info', ''), now, now))
        return self.item(cursor.lastrowid)

    def item(self, item_id):
        with self.storage._lock:
            row = self.storage.connection.execute('SELECT * FROM maintenance_items WHERE id=?', (item_id,)).fetchone()
        return self._item(row) if row else None

    def _item_fields(self, data, creating=False):
        if not isinstance(data, dict):
            raise ValueError('JSON object required')
        allowed = {'name', 'interval_km', 'interval_months', 'enabled', 'baseline_km', 'baseline_date', 'info', 'part', 'kind'}
        unknown = set(data) - allowed
        if unknown:
            raise ValueError('unknown fields: ' + ', '.join(sorted(unknown)))
        out = {}
        if 'name' in data or creating:
            out['name'] = _text(data.get('name'), 'name', 80, required=True)
        if 'info' in data:
            out['info'] = _text(data['info'], 'info', 400)
        if 'part' in data:
            out['part'] = _text(data['part'], 'part', 32)
        if 'kind' in data:
            if data['kind'] not in ('service', 'fixed'):
                raise ValueError('kind must be service or fixed')
            out['kind'] = data['kind']
        for name, high in (('interval_km', 1_000_000), ('interval_months', 600)):
            if name in data:
                out[name] = _number(data[name], name, 1, high, integer=True)
        if creating and out.get('interval_km') is None and out.get('interval_months') is None:
            raise ValueError('an interval in km or months is required')
        if 'baseline_km' in data:
            out['baseline_km'] = _number(data['baseline_km'], 'baseline_km', 0, 2_000_000)
        if 'baseline_date' in data:
            out['baseline_ms'] = None if data['baseline_date'] in (None, '') else parse_date_ms(data['baseline_date'])
        if 'enabled' in data:
            if not isinstance(data['enabled'], bool):
                raise ValueError('enabled must be true or false')
            out['enabled'] = data['enabled']
        return out

    def update_item(self, item_id, data):
        if self.item(item_id) is None:
            return None
        fields = self._item_fields(data)
        if not fields:
            return self.item(item_id)
        columns = ', '.join(f'{k}=?' for k in fields)
        values = [int(v) if isinstance(v, bool) else v for v in fields.values()]
        with self.storage._lock, self.storage.connection as c:
            c.execute(f'UPDATE maintenance_items SET {columns}, updated_ms=? WHERE id=?', (*values, self._clock(), item_id))
        return self.item(item_id)

    # ---- log -----------------------------------------------------------------------------------------
    def _log_fields(self, data):
        allowed = {'item_id', 'title', 'kind', 'date', 'occurred_ms', 'km', 'cost', 'note', 'include_children'}
        if not isinstance(data, dict):
            raise ValueError('JSON object required')
        unknown = set(data) - allowed
        if unknown:
            raise ValueError('unknown fields: ' + ', '.join(sorted(unknown)))
        return data

    def create_log(self, device, data):
        data = self._log_fields(data)
        self.ensure_items(device)
        now = self._clock()
        item = None
        if data.get('item_id') is not None:
            item = self.item(_number(data['item_id'], 'item_id', 1, 2**53, integer=True))
            if item is None or item['device_id'] != device:
                raise ValueError('unknown item_id')
        kind = data.get('kind') or ('expense' if item is None else 'service')
        if kind not in LOG_KINDS:
            raise ValueError('kind must be one of ' + ', '.join(LOG_KINDS))
        title = _text(data.get('title') if data.get('title') else (item['name'] if item else None), 'title', 120, required=True)
        occurred = parse_date_ms(data['date'] if data.get('date') else data['occurred_ms']) if (data.get('date') or data.get('occurred_ms')) else now
        if occurred > now + DAY_MS:
            raise ValueError('the date cannot be in the future')
        km = _number(data.get('km'), 'km', 0, 2_000_000)
        if km is None and item is not None and item['interval_km'] and abs(now - occurred) <= DAY_MS:
            km = self.odometer(device)['km']   # registered today: the odometer is the reading
        cost = _number(data.get('cost'), 'cost', 0, MAX_COST)
        note = _text(data.get('note'), 'note', 1000)
        include = data.get('include_children', True)
        if not isinstance(include, bool):
            raise ValueError('include_children must be true or false')
        with self.storage._lock, self.storage.connection as c:
            cursor = c.execute(
                """INSERT INTO maintenance_log(device_id,item_id,title,kind,occurred_ms,km,cost,note,status,created_ms,updated_ms)
                   VALUES(?,?,?,?,?,?,?,?, 'active',?,?)""",
                (device, item['id'] if item else None, title, kind, occurred, km, None if cost is None else round(cost, 2), note, now, now))
            log_id = cursor.lastrowid
            if item and item['children'] and include and kind != 'expense':
                c.execute('UPDATE maintenance_log SET group_id=? WHERE id=?', (log_id, log_id))
                for code in item['children']:
                    child = c.execute('SELECT id,name FROM maintenance_items WHERE device_id=? AND code=?', (device, code)).fetchone()
                    if child:   # the cost stays on the parent row: never counted twice
                        c.execute(
                            """INSERT INTO maintenance_log(device_id,item_id,title,kind,occurred_ms,km,cost,note,group_id,status,created_ms,updated_ms)
                               VALUES(?,?,?,?,?,?,NULL,?,?, 'active',?,?)""",
                            (device, child['id'], child['name'], kind, occurred, km, note, log_id, now, now))
        return self.log_entry(log_id)

    def log_entry(self, log_id):
        with self.storage._lock:
            row = self.storage.connection.execute('SELECT * FROM maintenance_log WHERE id=?', (log_id,)).fetchone()
            files = self.storage.connection.execute(
                "SELECT id,filename,mime,size,created_ms FROM maintenance_attachments WHERE log_id=? AND status='active' ORDER BY id", (log_id,)).fetchall()
        if row is None:
            return None
        return {**dict(row), 'attachments': [dict(f) for f in files]}

    def list_logs(self, device, from_ms=None, to_ms=None, item_id=None, include_voided=False, limit=200):
        sql = 'SELECT id FROM maintenance_log WHERE device_id=?'
        args = [device]
        if not include_voided:
            sql += " AND status='active'"
        if from_ms is not None:
            sql += ' AND occurred_ms>=?'
            args.append(from_ms)
        if to_ms is not None:
            sql += ' AND occurred_ms<=?'
            args.append(to_ms)
        if item_id is not None:
            sql += ' AND item_id=?'
            args.append(item_id)
        sql += ' ORDER BY occurred_ms DESC, id DESC LIMIT ?'
        args.append(max(1, min(limit, 500)))
        with self.storage._lock:
            ids = [r[0] for r in self.storage.connection.execute(sql, args).fetchall()]
        return [self.log_entry(i) for i in ids]

    def update_log(self, log_id, data):
        current = self.log_entry(log_id)
        if current is None:
            return None
        data = self._log_fields(data)
        data = {k: v for k, v in data.items() if k in ('title', 'date', 'km', 'cost', 'note', 'kind')}
        sets, values = [], []
        if 'title' in data:
            sets.append('title=?'); values.append(_text(data['title'], 'title', 120, required=True))
        if 'date' in data:
            occurred = parse_date_ms(data['date'])
            if occurred > self._clock() + DAY_MS:
                raise ValueError('the date cannot be in the future')
            sets.append('occurred_ms=?'); values.append(occurred)
        if 'km' in data:
            sets.append('km=?'); values.append(_number(data['km'], 'km', 0, 2_000_000))
        if 'cost' in data:
            cost = _number(data['cost'], 'cost', 0, MAX_COST)
            sets.append('cost=?'); values.append(None if cost is None else round(cost, 2))
        if 'note' in data:
            sets.append('note=?'); values.append(_text(data['note'], 'note', 1000))
        if 'kind' in data:
            if data['kind'] not in LOG_KINDS:
                raise ValueError('kind must be one of ' + ', '.join(LOG_KINDS))
            sets.append('kind=?'); values.append(data['kind'])
        if sets:
            with self.storage._lock, self.storage.connection as c:
                c.execute(f'UPDATE maintenance_log SET {", ".join(sets)}, updated_ms=? WHERE id=?', (*values, self._clock(), log_id))
        return self.log_entry(log_id)

    def void_log(self, log_id, voided=True):
        """Annulla (o ripristina) un intervento e, se è un tagliando raggruppato, anche le voci figlie."""
        entry = self.log_entry(log_id)
        if entry is None:
            return None
        status = 'voided' if voided else 'active'
        group = entry['group_id']
        with self.storage._lock, self.storage.connection as c:
            if group is not None:
                c.execute('UPDATE maintenance_log SET status=?, updated_ms=? WHERE group_id=?', (status, self._clock(), group))
            else:
                c.execute('UPDATE maintenance_log SET status=?, updated_ms=? WHERE id=?', (status, self._clock(), log_id))
        return self.log_entry(log_id)

    # ---- attachments -----------------------------------------------------------------------------------
    @staticmethod
    def sniff(data):
        if data[:5] == b'%PDF-':
            return 'application/pdf'
        if data[:3] == b'\xff\xd8\xff':
            return 'image/jpeg'
        if data[:8] == b'\x89PNG\r\n\x1a\n':
            return 'image/png'
        if data[:4] == b'RIFF' and data[8:12] == b'WEBP':
            return 'image/webp'
        if data[4:8] == b'ftyp' and data[8:12] in (b'heic', b'heix', b'mif1', b'msf1', b'heim', b'heis'):
            return 'image/heic'
        return None

    def add_attachment(self, log_id, filename, data):
        if self.attachments_dir is None:
            raise AttachmentsDisabled()
        if self.log_entry(log_id) is None:
            return None
        if not data or len(data) > MAX_ATTACHMENT_BYTES:
            raise ValueError(f'the file must be 1 byte..{MAX_ATTACHMENT_BYTES // 1024 // 1024} MB')
        mime = self.sniff(data)
        if mime is None:
            raise ValueError('only PDF, JPEG, PNG, WebP and HEIC files are accepted')
        filename = re.sub(r'[\x00-\x1f\\/:*?"<>|]', '_', _text(filename, 'filename', 120)) or 'allegato'
        with self.storage._lock:
            count = self.storage.connection.execute(
                "SELECT COUNT(*) FROM maintenance_attachments WHERE log_id=? AND status='active'", (log_id,)).fetchone()[0]
            total = self.storage.connection.execute('SELECT COALESCE(SUM(size),0) FROM maintenance_attachments').fetchone()[0]
        if count >= MAX_ATTACHMENTS_PER_LOG:
            raise ValueError(f'at most {MAX_ATTACHMENTS_PER_LOG} files per entry')
        if total + len(data) > MAX_TOTAL_BYTES:
            raise ValueError('attachment storage is full')
        digest = hashlib.sha256(data).hexdigest()
        stored = f'{digest[:24]}.{MIME_EXT[mime]}'
        os.makedirs(self.attachments_dir, exist_ok=True)
        target = os.path.join(self.attachments_dir, stored)
        if not os.path.exists(target):   # identical content is stored once
            partial = target + f'.{threading.get_ident()}.part'
            with open(partial, 'wb') as handle:
                handle.write(data)
            os.replace(partial, target)
        with self.storage._lock, self.storage.connection as c:
            cursor = c.execute(
                'INSERT INTO maintenance_attachments(log_id,filename,mime,size,sha256,stored_name,created_ms) VALUES(?,?,?,?,?,?,?)',
                (log_id, filename, mime, len(data), digest, stored, self._clock()))
        return {'id': cursor.lastrowid, 'log_id': log_id, 'filename': filename, 'mime': mime, 'size': len(data)}

    def attachment(self, attachment_id):
        """(metadata, bytes) of an active attachment, or None."""
        if self.attachments_dir is None:
            raise AttachmentsDisabled()
        with self.storage._lock:
            row = self.storage.connection.execute(
                "SELECT * FROM maintenance_attachments WHERE id=? AND status='active'", (attachment_id,)).fetchone()
        if row is None or not re.fullmatch(r'[0-9a-f]{24}\.(pdf|jpg|png|webp|heic)', row['stored_name']):
            return None
        try:
            with open(os.path.join(self.attachments_dir, row['stored_name']), 'rb') as handle:
                return dict(row), handle.read()
        except FileNotFoundError:
            return None

    def void_attachment(self, attachment_id):
        with self.storage._lock, self.storage.connection as c:
            changed = c.execute("UPDATE maintenance_attachments SET status='voided' WHERE id=? AND status='active'", (attachment_id,)).rowcount
        return bool(changed)

    # ---- costs section (WI-135 page) -------------------------------------------------------------------
    def cost_summary(self, device, from_ms, to_ms, group, local_time):
        if group not in GROUPS:
            raise ValueError('group must be one of ' + ', '.join(GROUPS))
        logs = [e for e in self.list_logs(device, from_ms, to_ms, limit=500) if e['cost'] is not None]
        series, by_title = {}, {}
        for e in logs:
            period = bucket(local_time(e['occurred_ms']), group)
            series[period] = round(series.get(period, 0.0) + e['cost'], 2)
            by_title[e['title']] = round(by_title.get(e['title'], 0.0) + e['cost'], 2)
        return {'total': round(sum(e['cost'] for e in logs), 2), 'count': len(logs),
                'series': [{'period': k, 'cost': series[k]} for k in sorted(series)],
                'by_item': sorted(({'title': k, 'cost': v} for k, v in by_title.items()), key=lambda x: -x['cost']),
                'entries': logs[:100], 'without_cost': sum(1 for e in self.list_logs(device, from_ms, to_ms, limit=500) if e['cost'] is None)}

    # ---- notifications ---------------------------------------------------------------------------------
    def check(self, device):
        """Notifica una volta per voce e scadenza. Ritorna il numero di notifiche create."""
        if self.events is None or not self.settings()['notify']:
            return 0
        sent = 0
        status = self.status(device)
        for item in status['items']:
            if item['level'] not in ('soon', 'overdue'):
                continue
            marker = item['last']['log_id'] or 'base'
            key = f"{device}:{item['id']}:{marker}:{item['level']}"
            if item['level'] == 'overdue':
                title = f"Manutenzione scaduta: {item['name']}"
            else:
                title = f"Manutenzione in scadenza: {item['name']}"
            parts = []
            if item['remaining_km'] is not None:
                parts.append(f"{abs(round(item['remaining_km'])):,} km {'oltre la scadenza' if item['remaining_km'] <= 0 else 'rimanenti'}".replace(',', '.'))
            if item['remaining_days'] is not None:
                days = item['remaining_days']
                parts.append(f"{abs(days)} giorni {'di ritardo' if days <= 0 else 'rimanenti'}")
            message = ' · '.join(parts) or 'Controlla la voce nella pagina Manutenzione.'
            links = self.events.config.links(next_path('spese/maint')) if hasattr(self.events.config, 'links') else []
            known = self.events._seen('maintenance_due', key)
            self.events.emit('maintenance_due', key, '\n'.join([message, *links]), device, self._clock(), title=title)
            sent += int(not known)
        return sent

    def check_all(self):
        total = 0
        for device in self.storage.list_devices(1000, 0):
            try:
                total += self.check(device['device_id'])
                if self.tyres is not None:   # WI-166: gomme da verificare (sperimentale, notifica spenta di default)
                    total += self.tyres.check(device['device_id'])
            except Exception:  # noqa: BLE001 - un errore non ferma il controllo degli altri veicoli
                log.exception('maintenance check failed for %s', device['device_id'])
        return total

    def start(self):
        if self._thread is None:
            self._thread = threading.Thread(target=self._run, name='maintenance', daemon=True)
            self._thread.start()

    def _run(self):
        while not self._stop.wait(CHECK_EVERY_S):
            self.check_all()

    def close(self):
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout=5)


class AttachmentsDisabled(Exception):
    """The attachments directory is not configured (in-memory database)."""
