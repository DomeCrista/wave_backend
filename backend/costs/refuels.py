"""Refuel detection from the fuel level, station and price from the GPS position, settings (WI-135, ADR-0113).

The level in litres (0x612 `INFO_NIV_CARB`, 0.5 L step) is compared across an ignition cycle: the last readings before the car was switched
off against the first stable readings after it was switched on again. A rise of at least the threshold (default 4 L, the float moves up to
about 1.5 L while driving) is a refuel. The position is the last GPS fix before the restart; the station is the nearest one in the local
copy of the official MIMIT prices and its price at that moment is the price of the refuel until the next refuel.
A refuel made with the ignition left on (one cycle, the level climbs in a few minutes) is found inside the cycle by comparing the median of
consecutive blocks of readings (the float swings by several litres while driving, medians much less)."""
import json
import logging
import statistics
import threading
import time

from backend.costs.fuel_prices import FUELS, now_ms
from backend.notify.telegram import next_path

log = logging.getLogger('wave.refuels')

DEFAULTS = {'threshold_l': 4.0, 'radius_m': 150, 'fuel': 'benzina', 'self_service': True, 'settle_ms': 1000, 'auto_detect': True}
RANGES = {'threshold_l': (1.0, 30.0), 'radius_m': (30, 1000), 'settle_ms': (0, 10000)}
BLOCK, HISTORY, STABLE_L = 30, 12, 1.5   # readings per block, blocks kept (about 6 minutes), litres within which a block is 'stable'
DETECTOR = '2'                # bump to rescan the whole history (the unique key makes the rescan idempotent)
FIRST, LAST = 3, 5            # readings that decide the level after the restart / before the switch-off
WINDOW_IDS = 200_000          # messages read per step: keeps every query short
SCAN_EVERY_S = 20
PRICE_MAX_AGE_MS = 3 * 86400_000   # an older refuel is not priced with today's files (the price may have changed): manual entry
NOTIFY_MAX_AGE_MS = 6 * 3600_000   # a refuel found while re-reading the history is not announced
MAX_LITRES = 70.0
TANK_L = 44.0
FUEL_SIGNAL = (0x612, 'INFO_NIV_CARB', 'L')

SCHEMA = """
CREATE TABLE IF NOT EXISTS fuel_refuels (
    id INTEGER PRIMARY KEY, device_id TEXT NOT NULL, boot_id TEXT, trip_number INTEGER,
    occurred_ms INTEGER NOT NULL, level_before_l REAL, level_after_l REAL, litres REAL NOT NULL,
    latitude REAL, longitude REAL, position_source TEXT,
    station_id TEXT, station_name TEXT NOT NULL DEFAULT '', brand TEXT NOT NULL DEFAULT '', address TEXT NOT NULL DEFAULT '',
    distance_m REAL, price_eur_l REAL, price_ms INTEGER, price_source TEXT CHECK(price_source IN ('mimit','manual')),
    origin TEXT NOT NULL CHECK(origin IN ('auto','manual')), confidence TEXT NOT NULL DEFAULT 'high' CHECK(confidence IN ('high','low')),
    status TEXT NOT NULL DEFAULT 'auto' CHECK(status IN ('auto','confirmed','dismissed')), locked INTEGER NOT NULL DEFAULT 0,
    note TEXT NOT NULL DEFAULT '', created_ms INTEGER NOT NULL, updated_ms INTEGER NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS fuel_refuel_cycle_time ON fuel_refuels(device_id, boot_id, trip_number, occurred_ms) WHERE boot_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS fuel_refuel_time ON fuel_refuels(device_id, occurred_ms);
"""


def parse_settings(data, current=None):
    """Validated settings (partial updates allowed). Raises ValueError with a message for the user."""
    if not isinstance(data, dict):
        raise ValueError('JSON object required')
    unknown = set(data) - set(DEFAULTS)
    if unknown:
        raise ValueError('unknown settings: ' + ', '.join(sorted(unknown)))
    result = dict(current or DEFAULTS)
    for name, value in data.items():
        if name in ('self_service', 'auto_detect'):
            if not isinstance(value, bool):
                raise ValueError(f'{name} must be true or false')
        elif name == 'fuel':
            if value not in FUELS:
                raise ValueError('fuel must be one of ' + ', '.join(FUELS))
        else:
            low, high = RANGES[name]
            if isinstance(value, bool) or not isinstance(value, (int, float)) or not low <= value <= high:
                raise ValueError(f'{name} must be a number {low}..{high}')
            value = float(value) if name == 'threshold_l' else int(value)
        result[name] = value
    return result


class Tracker:
    """Follows the fuel level of one device through its ignition cycles (a cycle = a legacy trip: boot + trip number).

    Samples arrive in message order; only valid readings are fed. The level before the switch-off is the median of the last readings of the
    previous cycle; the level after the restart is the median of the first readings once `settle_ms` have passed since the cycle began (the
    car needs about half a second to publish fresh values)."""

    def __init__(self, state=None):
        state = state or {}
        self.prev, self.cur = state.get('prev'), state.get('cur')

    def to_state(self):
        return {'prev': self.prev, 'cur': self.cur}

    def feed(self, sample, threshold, settle_ms, cycle_start):
        """sample: {id, boot, trip, uptime, ms, value}; cycle_start(boot, trip) -> uptime of the first message of the cycle or None."""
        events, key = [], [sample['boot'], sample['trip']]
        if self.cur is None or self.cur['key'] != key:
            events += self._close(threshold)
            start = cycle_start(*key)
            self.cur = {'key': key, 't0': sample['uptime'] if start is None else start, 'first_id': sample['id'], 'first_ms': sample['ms'],
                        'first': [], 'last': [], 'last_id': sample['id'], 'last_ms': sample['ms'], 'done': False}
        cur = self.cur
        cur['last'] = (cur['last'] + [sample['value']])[-LAST:]
        cur['last_id'], cur['last_ms'] = sample['id'], sample['ms']
        if sample['uptime'] - cur['t0'] >= settle_ms:
            if len(cur['first']) < FIRST:
                cur['first'].append(sample['value'])
            cur.setdefault('buf', []).append([sample['value'], sample['id'], sample['ms']])
            if len(cur['buf']) >= BLOCK:
                events += self._block(threshold)
        if not cur['done'] and len(cur['first']) >= FIRST:
            events += self._evaluate(threshold, cur['first'])
        return events

    def _evaluate(self, threshold, readings):
        cur, prev = self.cur, self.prev
        cur['done'] = True
        if not prev or not readings:
            return []
        after = statistics.median(readings)
        if after - prev['level'] < threshold:
            return []
        return [{'before': prev['level'], 'after': after, 'litres': after - prev['level'], 'key': cur['key'], 'first_id': cur['first_id'],
                 'first_ms': cur['first_ms'], 'prev_key': prev['key'], 'prev_last_id': prev['last_id'], 'prev_end_ms': prev['end_ms']}]

    def _block(self, threshold):
        """A block of readings is complete: a rise of its median over the lowest recent one, then stable, is a refuel with the ignition on."""
        cur, buf = self.cur, self.cur['buf']
        block = [statistics.median(v[0] for v in buf), buf[0][1], buf[0][2], buf[-1][1]]   # median, first id, first ms, last id
        cur['buf'] = []
        blocks, pending = cur.setdefault('blocks', []), cur.get('pending')
        if pending is None:
            if len(blocks) >= 3:   # the baseline is the median of the recent blocks: a short dip of the signal does not move it
                base = statistics.median(b[0] for b in blocks)
                if block[0] - base >= threshold:
                    cur['pending'] = {'before': base, 'before_last_id': blocks[-1][3], 'start_id': block[1], 'start_ms': block[2], 'after': block[0]}
        elif block[0] - pending['after'] > STABLE_L:
            pending['after'] = block[0]
        elif block[0] - pending['before'] < threshold:
            cur['pending'] = None
        else:
            pending['after'] = block[0]
            return self._emit_pending([block])
        blocks.append(block)
        cur['blocks'] = blocks[-HISTORY:]
        return []

    def _emit_pending(self, blocks=None):
        cur = self.cur
        pending, cur['pending'] = cur.get('pending'), None
        if blocks is not None:
            cur['blocks'] = blocks
        if not pending:
            return []
        return [{'before': pending['before'], 'after': pending['after'], 'litres': pending['after'] - pending['before'], 'key': cur['key'],
                 'first_id': pending['start_id'], 'first_ms': pending['start_ms'], 'prev_key': cur['key'],
                 'prev_last_id': pending['before_last_id'], 'prev_end_ms': pending['start_ms']}]

    def _close(self, threshold):
        cur, events = self.cur, []
        if cur is None:
            return events
        if cur.get('pending'):   # the cycle ended while the level was still rising: what was reached counts
            events += self._emit_pending()
        if not cur['done']:  # a short cycle: decide with what it has (settled readings, else the first ones)
            events += self._evaluate(threshold, cur['first'] or cur['last'][:FIRST])
        if cur['last']:
            self.prev = {'level': statistics.median(cur['last']), 'key': cur['key'], 'last_id': cur['last_id'], 'end_ms': cur['last_ms']}
        self.cur = None
        return events


def refuel_buttons(refuel_id, url, confirmed=False):
    """Inline keyboard of the Telegram message: confirm in one tap (callback `rf:<id>:ok`) or edit on the site (URL button)."""
    row = [{'text': '✅ Confermato' if confirmed else '✅ Conferma', 'callback_data': f'rf:{refuel_id}:ok'}]
    if url:
        row.append({'text': '✏️ Modifica', 'url': url})
    return [row]


def _it(value, digits=1):
    return f'{value:.{digits}f}'.replace('.', ',')


class RefuelService:
    def __init__(self, storage, prices, clock=now_ms):
        self.storage, self.prices, self._clock = storage, prices, clock
        self.events = None    # SystemEvents: set by the service to announce a refuel on Telegram
        self._trackers = {}
        self._stop = threading.Event()
        self._thread = None
        with storage._lock:
            ready = storage.connection.execute("SELECT 1 FROM sqlite_master WHERE name='fuel_refuels'").fetchone()
        if not ready:
            with storage._lock, storage.connection:
                storage.connection.executescript(SCHEMA)
        else:   # one refuel per cycle became one per cycle and moment (several refuels in the same ignition cycle)
            with storage._lock:   # writes only when the index is not already migrated (startup of a current DB writes nothing)
                names = {r[0] for r in storage.connection.execute(
                    "SELECT name FROM sqlite_master WHERE type='index' AND name IN ('fuel_refuel_cycle','fuel_refuel_cycle_time')")}
            if 'fuel_refuel_cycle' in names or 'fuel_refuel_cycle_time' not in names:
                with storage._lock, storage.connection as c:
                    c.execute('DROP INDEX IF EXISTS fuel_refuel_cycle')
                    c.execute('CREATE UNIQUE INDEX IF NOT EXISTS fuel_refuel_cycle_time ON fuel_refuels(device_id, boot_id, trip_number, occurred_ms) '
                              'WHERE boot_id IS NOT NULL')
        if prices.state('detector', '') != DETECTOR:   # new detection rules: read the history again from the start
            with storage._lock, storage.connection as c:
                c.execute("DELETE FROM cost_state WHERE name LIKE 'tracker:%'")
            prices.set_state('scan_cursor', 0)
            prices.set_state('detector', DETECTOR)
        prices.on_imported = self.reprice_recent

    # ---- settings ------------------------------------------------------------------
    def settings(self):
        try:
            stored = json.loads(self.prices.state('settings', '{}'))
        except ValueError:
            stored = {}
        return parse_settings({k: v for k, v in stored.items() if k in DEFAULTS})

    def update_settings(self, data):
        merged = parse_settings(data, self.settings())
        self.prices.set_state('settings', json.dumps(merged))
        return merged

    # ---- detection -------------------------------------------------------------------
    def _definition(self, conn):
        row = conn.execute('SELECT id FROM dbc_signal_definitions WHERE can_id=? AND signal_name=? AND unit=?', FUEL_SIGNAL).fetchone()
        return row[0] if row else None

    def scan(self, windows=1):
        """Read the next message window(s) after the saved cursor. Returns the number of refuels found."""
        settings = self.settings()
        if not settings['auto_detect']:
            return 0
        found = 0
        for _ in range(windows):
            cursor = int(self.prices.state('scan_cursor', 0))
            with self.storage.reader() as conn:
                top = conn.execute('SELECT MAX(id) FROM messages').fetchone()[0] or 0
                definition = self._definition(conn)
                if cursor >= top or definition is None:
                    return found
                end = min(top, cursor + WINDOW_IDS)
                rows = conn.execute(
                    """SELECT m.id,m.device_id,m.boot_id,m.trip_number,m.uptime_ms,m.received_at_ms,s.value
                       FROM messages m JOIN dbc_samples s ON s.message_id=m.id AND s.definition_id=?
                       WHERE m.id>? AND m.id<=? AND s.quality=1 AND s.value>0 AND s.value<=127 ORDER BY m.id""",
                    (definition, cursor, end)).fetchall()
                events = []
                touched = set()

                def cycle_start(device):
                    def read(boot, trip):
                        row = conn.execute('SELECT uptime_ms FROM messages WHERE device_id=? AND boot_id=? AND trip_number=? '
                                           'ORDER BY sequence_number LIMIT 1', (device, boot, trip)).fetchone()
                        return row[0] if row else None
                    return read
                for row in rows:
                    device = row['device_id']
                    tracker = self._tracker(device)
                    touched.add(device)
                    sample = {'id': row['id'], 'boot': row['boot_id'], 'trip': row['trip_number'], 'uptime': row['uptime_ms'],
                              'ms': row['received_at_ms'], 'value': row['value']}
                    for event in tracker.feed(sample, settings['threshold_l'], settings['settle_ms'], cycle_start(device)):
                        events.append((device, event, self._context(conn, device, event)))
            for device, event, context in events:
                found += int(self._record(device, event, context, settings))
            with self.storage._lock, self.storage.connection as c:
                for device in touched:
                    c.execute('INSERT INTO cost_state(name,value) VALUES(?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value',
                              ('tracker:' + device, json.dumps(self._trackers[device].to_state())))
                c.execute('INSERT INTO cost_state(name,value) VALUES(?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value',
                          ('scan_cursor', str(end)))
        return found

    def _tracker(self, device):
        if device not in self._trackers:
            try:
                state = json.loads(self.prices.state('tracker:' + device, 'null'))
            except ValueError:
                state = None
            self._trackers[device] = Tracker(state)
        return self._trackers[device]

    @staticmethod
    def _context(conn, device, event):
        """GPS fix near the restart and whether other cycles lie between the two readings (then the refuel place is less certain)."""
        first_id, prev_last = event['first_id'], event['prev_last_id']
        fix = conn.execute(
            """SELECT o.latitude,o.longitude FROM driving_trip_observations o WHERE o.device_id=? AND o.message_id<? AND o.message_id>?
               AND o.latitude IS NOT NULL AND o.longitude IS NOT NULL ORDER BY o.message_id DESC LIMIT 1""",
            (device, first_id, prev_last - WINDOW_IDS)).fetchone()
        source = 'before_restart'
        if fix is None:
            fix = conn.execute(
                """SELECT o.latitude,o.longitude FROM driving_trip_observations o WHERE o.device_id=? AND o.message_id>=? AND o.message_id<?
                   AND o.latitude IS NOT NULL AND o.longitude IS NOT NULL ORDER BY o.message_id ASC LIMIT 1""",
                (device, first_id, first_id + WINDOW_IDS)).fetchone()
            source = 'after_restart'
        between = conn.execute(
            """SELECT 1 FROM messages WHERE device_id=? AND id>? AND id<? AND NOT (boot_id=? AND trip_number=?)
               AND NOT (boot_id=? AND trip_number=?) LIMIT 1""",
            (device, prev_last, first_id, *event['prev_key'], *event['key'])).fetchone()
        return {'latitude': fix[0] if fix else None, 'longitude': fix[1] if fix else None, 'source': source if fix else None,
                'gap': between is not None}

    def _record(self, device, event, context, settings):
        litres = round(event['litres'] * 2) / 2
        now = self._clock()
        row = {'device_id': device, 'boot_id': event['key'][0], 'trip_number': event['key'][1], 'occurred_ms': event['first_ms'],
               'level_before_l': event['before'], 'level_after_l': event['after'], 'litres': litres, 'latitude': context['latitude'],
               'longitude': context['longitude'], 'position_source': context['source'], 'origin': 'auto',
               'confidence': 'low' if context['gap'] or context['latitude'] is None else 'high', 'created_ms': now, 'updated_ms': now}
        with self.storage._lock, self.storage.connection as c:
            cur = c.execute(
                """INSERT OR IGNORE INTO fuel_refuels(device_id,boot_id,trip_number,occurred_ms,level_before_l,level_after_l,litres,latitude,
                   longitude,position_source,origin,confidence,created_ms,updated_ms)
                   VALUES(:device_id,:boot_id,:trip_number,:occurred_ms,:level_before_l,:level_after_l,:litres,:latitude,:longitude,
                   :position_source,:origin,:confidence,:created_ms,:updated_ms)""", row)
            new_id = cur.lastrowid if cur.rowcount else None
        if new_id is None:
            return False
        log.info('refuel detected for %s: +%.1f L (%.1f -> %.1f)', device, litres, event['before'], event['after'])
        self._price(new_id, settings, now)
        try:
            self._announce(new_id, device, now)
        except Exception:  # noqa: BLE001 - the refuel is saved: a failed message must not stop the scan
            log.exception('refuel notification failed')
        return True

    def edit_url(self, refuel_id, device):
        config = self.events.config if self.events else None
        return config.link(next_path(f'spese/fuel/{refuel_id}')) if config else None

    def _announce(self, refuel_id, device, now):
        item = self.get(refuel_id)
        if self.events is None or item is None or now - item['occurred_ms'] > NOTIFY_MAX_AGE_MS:
            return
        lines = [f'+{_it(item["litres"])} L' + (f' (da {_it(item["level_before_l"])} a {_it(item["level_after_l"])} L)'
                                               if item['level_before_l'] is not None else '')]
        station = ' · '.join(x for x in (item['brand'], item['station_name']) if x)
        lines.append(station or 'Distributore non trovato')
        if item['price_eur_l'] is not None:
            lines.append(f'Prezzo {_it(item["price_eur_l"], 3)} €/L · costo {_it(item["cost"], 2)} €')
        else:
            lines.append('Prezzo non disponibile')
        if item['confidence'] == 'low':
            lines.append('Posizione incerta: controlla il distributore.')
        lines.append('Era un pieno? Conferma o correggi i dati.')
        self.events.emit('refuel_detected', refuel_id, '\n'.join(lines), device, now, title='Rifornimento rilevato',
                         buttons=refuel_buttons(refuel_id, self.edit_url(refuel_id, device)))

    # ---- price --------------------------------------------------------------------------
    def _price(self, refuel_id, settings=None, now=None):
        settings, now = settings or self.settings(), now or self._clock()
        with self.storage._lock:
            row = self.storage.connection.execute('SELECT * FROM fuel_refuels WHERE id=?', (refuel_id,)).fetchone()
        if row is None or row['locked'] or row['status'] == 'dismissed' or row['latitude'] is None:
            return
        if now - row['occurred_ms'] > PRICE_MAX_AGE_MS:
            return
        found = self.prices.candidates(row['latitude'], row['longitude'], settings['fuel'], settings['self_service'], row['occurred_ms'],
                                       settings['radius_m'], limit=1)
        if not found:
            return
        best = found[0]
        with self.storage._lock, self.storage.connection as c:
            c.execute("""UPDATE fuel_refuels SET station_id=?,station_name=?,brand=?,address=?,distance_m=?,price_eur_l=?,price_ms=?,
                         price_source='mimit',updated_ms=? WHERE id=? AND locked=0""",
                      (best['station_id'], best['name'], best['brand'], f"{best['address']}, {best['city']}".strip(', '), best['distance_m'],
                       best['price_eur_l'], best['price_ms'], now, refuel_id))

    def reprice_recent(self):
        """After a new MIMIT import: refuels of the last days that nobody edited get the price valid at their time."""
        settings, now = self.settings(), self._clock()
        with self.storage._lock:
            ids = [r[0] for r in self.storage.connection.execute(
                "SELECT id FROM fuel_refuels WHERE locked=0 AND status<>'dismissed' AND occurred_ms>?", (now - PRICE_MAX_AGE_MS,))]
        for refuel_id in ids:
            self._price(refuel_id, settings, now)

    # ---- records ---------------------------------------------------------------------------
    @staticmethod
    def public(row):
        keys = ('id', 'device_id', 'occurred_ms', 'level_before_l', 'level_after_l', 'litres', 'latitude', 'longitude', 'position_source',
                'station_id', 'station_name', 'brand', 'address', 'distance_m', 'price_eur_l', 'price_ms', 'price_source', 'origin',
                'confidence', 'status', 'locked', 'note')
        item = {k: row[k] for k in keys}
        item['locked'] = bool(item['locked'])
        item['cost'] = round(row['litres'] * row['price_eur_l'], 2) if row['price_eur_l'] is not None else None
        return item

    def list(self, device, from_ms=None, to_ms=None, dismissed=False):
        sql, args = 'SELECT * FROM fuel_refuels WHERE device_id=?', [device]
        if not dismissed:
            sql += " AND status<>'dismissed'"
        if from_ms is not None:
            sql, args = sql + ' AND occurred_ms>=?', args + [from_ms]
        if to_ms is not None:
            sql, args = sql + ' AND occurred_ms<=?', args + [to_ms]
        with self.storage._lock:
            rows = self.storage.connection.execute(sql + ' ORDER BY occurred_ms,id', args).fetchall()
        return [self.public(r) for r in rows]

    def get(self, refuel_id):
        with self.storage._lock:
            row = self.storage.connection.execute('SELECT * FROM fuel_refuels WHERE id=?', (refuel_id,)).fetchone()
        return self.public(row) if row else None

    @staticmethod
    def _number(data, name, low, high):
        value = data[name]
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not low <= value <= high:
            raise ValueError(f'{name} must be a number {low}..{high}')
        return float(value)

    def create(self, device, data):
        """A refuel the detector did not see (or one made with the engine on): date, litres and price entered by hand."""
        if not isinstance(data, dict):
            raise ValueError('JSON object required')
        now = self._clock()
        litres = self._number(data, 'litres', 0.5, MAX_LITRES)
        occurred = int(self._number(data, 'occurred_ms', 1_000_000_000_000, now + 86400_000))
        price = self._number(data, 'price_eur_l', 0.5, 5.0) if data.get('price_eur_l') is not None else None
        with self.storage._lock, self.storage.connection as c:
            cur = c.execute(
                """INSERT INTO fuel_refuels(device_id,occurred_ms,litres,price_eur_l,price_source,station_name,origin,confidence,status,locked,
                   note,created_ms,updated_ms) VALUES(?,?,?,?,?,?,'manual','high','confirmed',1,?,?,?)""",
                (device, occurred, litres, price, 'manual' if price is not None else None, str(data.get('station_name') or '')[:120],
                 str(data.get('note') or '')[:300], now, now))
            new_id = cur.lastrowid
        return self.get(new_id)

    def update(self, refuel_id, data):
        if not isinstance(data, dict):
            raise ValueError('JSON object required')
        current = self.get(refuel_id)
        if current is None:
            return None
        fields, now, settings = {}, self._clock(), self.settings()
        if 'litres' in data:
            fields['litres'] = self._number(data, 'litres', 0.5, MAX_LITRES)
        if data.get('price_eur_l') is not None:
            fields['price_eur_l'] = self._number(data, 'price_eur_l', 0.5, 5.0)
            fields.update(price_source='manual', price_ms=None)
        if 'station_id' in data and data['station_id']:
            station = self.prices.station_price(str(data['station_id']), settings['fuel'], settings['self_service'], current['occurred_ms'])
            if station is None:
                raise ValueError('unknown station')
            fields.update(station_id=station['station_id'], station_name=station['name'], brand=station['brand'],
                          address=f"{station['address']}, {station['city']}".strip(', '))
            if 'price_eur_l' not in fields and station['price_eur_l'] is not None:
                fields.update(price_eur_l=station['price_eur_l'], price_source='mimit', price_ms=station['price_ms'])
        if 'station_name' in data:
            fields['station_name'] = str(data['station_name'] or '')[:120]
        if 'note' in data:
            fields['note'] = str(data['note'] or '')[:300]
        if 'status' in data:
            if data['status'] not in ('auto', 'confirmed', 'dismissed'):
                raise ValueError('status must be auto, confirmed or dismissed')
            fields['status'] = data['status']
        if any(k in fields for k in ('litres', 'price_eur_l', 'station_id', 'station_name')):
            fields['locked'] = 1
            if fields.get('status', current['status']) == 'auto':
                fields['status'] = 'confirmed'
        if fields:
            fields['updated_ms'] = now
            with self.storage._lock, self.storage.connection as c:
                c.execute('UPDATE fuel_refuels SET ' + ','.join(f'{k}=?' for k in fields) + ' WHERE id=?', (*fields.values(), refuel_id))
        return self.get(refuel_id)

    # ---- thread ---------------------------------------------------------------------------------
    def start(self):
        self._thread = threading.Thread(target=self._loop, name='refuel-scan', daemon=True)
        self._thread.start()

    def close(self):
        self._stop.set()
        if self._thread:
            self._thread.join(timeout=5)

    def _loop(self):
        while not self._stop.wait(SCAN_EVERY_S):
            try:
                with self.storage.reader() as conn:
                    behind = (conn.execute('SELECT MAX(id) FROM messages').fetchone()[0] or 0) - int(self.prices.state('scan_cursor', 0))
                # the first run catches up with the whole history in steps; later runs find almost nothing to do
                self.scan(windows=10 if behind > WINDOW_IDS else 1)
            except Exception:  # noqa: BLE001 - never stop the loop, the next tick retries from the saved cursor
                log.exception('refuel scan failed')
                time.sleep(1)
