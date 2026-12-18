"""Official Italian fuel prices (MIMIT open data, IODL 2.0) kept locally, with a station lookup by GPS position (WI-135, ADR-0113).

Two pipe-separated files are published every day: the station registry (with coordinates) and the prices of the day (`isSelf` tells self
service from served). Only the prices that change are stored, so the table keeps a price history that MIMIT itself does not offer.
Nothing about the user leaves the backend: the lookup is done on the local copy."""
import logging
import math
import threading
import time
import urllib.request
from datetime import datetime, timedelta

log = logging.getLogger('wave.fuel_prices')

BASE_URL = 'https://www.mimit.gov.it/images/exportCSV/'
PRICES_FILE, STATIONS_FILE = 'prezzo_alle_8.csv', 'anagrafica_impianti_attivi.csv'
MAX_FILE_BYTES = 60 * 1024 * 1024
FUELS = {'benzina': 'Benzina', 'gasolio': 'Gasolio', 'gpl': 'GPL', 'metano': 'Metano'}  # fuels kept: the ones a user can choose
KEEP_DAYS = 120          # history kept, always together with the latest price of every station
PRICE_RANGE = (0.5, 5.0)  # EUR/L outside this range is a typing error of the station manager
CHECK_EVERY_S = 6 * 3600
RETRY_AFTER_S = 3600

SCHEMA = """
CREATE TABLE IF NOT EXISTS fuel_stations (
    station_id TEXT PRIMARY KEY, brand TEXT NOT NULL DEFAULT '', name TEXT NOT NULL DEFAULT '',
    address TEXT NOT NULL DEFAULT '', city TEXT NOT NULL DEFAULT '', province TEXT NOT NULL DEFAULT '',
    latitude REAL NOT NULL, longitude REAL NOT NULL, updated_ms INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS fuel_station_position ON fuel_stations(latitude, longitude);
CREATE TABLE IF NOT EXISTS fuel_prices (
    station_id TEXT NOT NULL, fuel TEXT NOT NULL, is_self INTEGER NOT NULL, price REAL NOT NULL,
    communicated_ms INTEGER NOT NULL, imported_ms INTEGER NOT NULL,
    PRIMARY KEY (station_id, fuel, is_self, communicated_ms));
CREATE TABLE IF NOT EXISTS cost_state (name TEXT PRIMARY KEY, value TEXT NOT NULL);
"""


def now_ms():
    return time.time_ns() // 1_000_000


def _last_sunday(year, month):
    day = datetime(year, month, 31)
    return day - timedelta(days=(day.weekday() + 1) % 7)


def rome_to_utc_ms(text):
    """`GG/MM/AAAA hh:mm:ss` (Italian local time, as published) -> epoch ms. CEST from the last Sunday of March to the last of October."""
    local = datetime.strptime(text.strip(), '%d/%m/%Y %H:%M:%S')
    summer = _last_sunday(local.year, 3).replace(hour=2) <= local < _last_sunday(local.year, 10).replace(hour=3)
    utc = local - timedelta(hours=2 if summer else 1)
    return int((utc - datetime(1970, 1, 1)).total_seconds() * 1000)


def distance_m(lat1, lon1, lat2, lon2):
    p1, p2 = math.radians(lat1), math.radians(lat2)
    a = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lon2 - lon1) / 2) ** 2
    return 12742000 * math.asin(min(1.0, math.sqrt(a)))


def _rows(text, header):
    """Rows of a MIMIT file as dicts. The first lines (extraction date) are skipped up to the header."""
    lines = iter(text.splitlines())
    names = None
    for line in lines:
        if line.startswith(header):
            names = line.strip().split('|')
            break
    if names is None:
        raise ValueError(f'unexpected file: header {header!r} not found')
    for line in lines:
        parts = line.rstrip('\r').split('|')
        if len(parts) == len(names):
            yield dict(zip(names, parts))


def _number(text):
    try:
        value = float(text.replace(',', '.'))
    except ValueError:
        return None
    return value if math.isfinite(value) else None


def parse_prices(text):
    """-> [(station_id, fuel, is_self, price, communicated_ms)], only the known fuels with a plausible price."""
    wanted = {name.lower(): key for key, name in FUELS.items()}
    result = []
    for row in _rows(text, 'idImpianto'):
        fuel = wanted.get(row.get('descCarburante', '').strip().lower())
        price = _number(row.get('prezzo', ''))
        if fuel is None or price is None or not PRICE_RANGE[0] <= price <= PRICE_RANGE[1] or row.get('isSelf') not in ('0', '1'):
            continue
        try:
            when = rome_to_utc_ms(row['dtComu'])
        except (ValueError, KeyError):
            continue
        result.append((row['idImpianto'].strip(), fuel, int(row['isSelf']), price, when))
    return result


def parse_stations(text):
    """-> {station_id: dict} with plausible coordinates in Italy."""
    result = {}
    for row in _rows(text, 'idImpianto'):
        lat, lon = _number(row.get('Latitudine', '')), _number(row.get('Longitudine', ''))
        if lat is None or lon is None or not (35.0 <= lat <= 48.0 and 6.0 <= lon <= 19.5):
            continue
        result[row['idImpianto'].strip()] = {
            'brand': row.get('Bandiera', '').strip(), 'name': row.get('Nome Impianto', '').strip(),
            'address': row.get('Indirizzo', '').strip(), 'city': row.get('Comune', '').strip(),
            'province': row.get('Provincia', '').strip(), 'latitude': lat, 'longitude': lon}
    return result


def download(name, timeout=90):
    request = urllib.request.Request(BASE_URL + name, headers={'User-Agent': 'wave-telemetry/1.0'})
    with urllib.request.urlopen(request, timeout=timeout) as response:  # noqa: S310 - fixed https URL
        body = response.read(MAX_FILE_BYTES + 1)
    if len(body) > MAX_FILE_BYTES:
        raise ValueError(f'{name} is larger than {MAX_FILE_BYTES} bytes')
    return body.decode('utf-8', errors='replace')


def local_date(ms):
    from backend.trips.trip_digest import local_time
    return local_time(ms).strftime('%Y-%m-%d')


class FuelPrices:
    def __init__(self, storage, fetch=download, clock=now_ms):
        self.storage, self.fetch, self._clock = storage, fetch, clock
        self._import_lock = threading.Lock()
        self._stop = threading.Event()
        self._thread = None
        self.on_imported = None  # callable run after a successful import (re-prices the recent refuels)
        with storage._lock:  # additive tables: created once, a normal start only reads (like the other services)
            ready = storage.connection.execute(
                "SELECT COUNT(*) FROM sqlite_master WHERE name IN ('fuel_stations','fuel_prices','cost_state')").fetchone()[0] == 3
        if not ready:
            with storage._lock, storage.connection:
                storage.connection.executescript(SCHEMA)

    # ---- state ---------------------------------------------------------------------
    def state(self, name, default=None):
        with self.storage._lock:
            row = self.storage.connection.execute('SELECT value FROM cost_state WHERE name=?', (name,)).fetchone()
        return row[0] if row else default

    def set_state(self, name, value):
        with self.storage._lock, self.storage.connection:
            self.storage.connection.execute(
                'INSERT INTO cost_state(name,value) VALUES(?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value', (name, str(value)))

    def status(self):
        with self.storage._lock:
            stations = self.storage.connection.execute('SELECT COUNT(*) FROM fuel_stations').fetchone()[0]
            prices = self.storage.connection.execute('SELECT COUNT(*) FROM fuel_prices').fetchone()[0]
        return {'source': 'MIMIT · Osservatorio prezzi carburanti (IODL 2.0)', 'stations': stations, 'prices': prices,
                'last_import_ms': int(self.state('last_import_ms', 0)) or None, 'last_import_day': self.state('last_import_day'),
                'extraction': self.state('extraction'), 'last_error': self.state('last_error') or None,
                'importing': self._import_lock.locked()}

    # ---- import ----------------------------------------------------------------------
    def import_now(self):
        """Download and store the two files. Only one import at a time; returns the counts. Errors are remembered and re-raised."""
        if not self._import_lock.acquire(blocking=False):
            raise RuntimeError('import already running')
        try:
            try:
                stations = parse_stations(self.fetch(STATIONS_FILE))
                prices_text = self.fetch(PRICES_FILE)
                prices = parse_prices(prices_text)
                if not stations or not prices:
                    raise ValueError('empty MIMIT files')
            except Exception as exc:
                self.set_state('last_error', f'{type(exc).__name__}: {exc}'[:300])
                raise
            now = self._clock()
            known = [p for p in prices if p[0] in stations]
            used = {p[0] for p in known}
            extraction = next((line.split()[-1] for line in prices_text.splitlines()[:5] if line.startswith('Estrazione')), '')
            with self.storage._lock, self.storage.connection as c:
                c.executemany(
                    """INSERT INTO fuel_stations(station_id,brand,name,address,city,province,latitude,longitude,updated_ms)
                       VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(station_id) DO UPDATE SET brand=excluded.brand,name=excluded.name,
                       address=excluded.address,city=excluded.city,province=excluded.province,latitude=excluded.latitude,
                       longitude=excluded.longitude,updated_ms=excluded.updated_ms""",
                    [(sid, s['brand'], s['name'], s['address'], s['city'], s['province'], s['latitude'], s['longitude'], now)
                     for sid, s in stations.items() if sid in used])
                before = c.total_changes
                c.executemany('INSERT OR IGNORE INTO fuel_prices(station_id,fuel,is_self,price,communicated_ms,imported_ms) VALUES(?,?,?,?,?,?)',
                              [(*p, now) for p in known])
                added = c.total_changes - before
                cutoff = now - KEEP_DAYS * 86400_000
                c.execute("""DELETE FROM fuel_prices WHERE communicated_ms<? AND EXISTS (SELECT 1 FROM fuel_prices n
                             WHERE n.station_id=fuel_prices.station_id AND n.fuel=fuel_prices.fuel AND n.is_self=fuel_prices.is_self
                             AND n.communicated_ms>fuel_prices.communicated_ms)""", (cutoff,))
            self.set_state('last_import_ms', now)
            self.set_state('last_import_day', local_date(now))
            self.set_state('extraction', extraction)
            self.set_state('last_error', '')
            log.info('MIMIT import: %d stations, %d prices (%d new)', len(used), len(known), added)
        finally:
            self._import_lock.release()
        if self.on_imported:
            try:
                self.on_imported()
            except Exception:  # noqa: BLE001
                log.exception('re-pricing after import failed')
        return {'stations': len(used), 'prices': len(known), 'new_prices': added}

    # ---- lookup ----------------------------------------------------------------------
    def candidates(self, latitude, longitude, fuel, is_self, at_ms, radius_m, limit=5):
        """Stations around a point with the price they had at `at_ms` (the last communicated before it; the first after it when there
        is none: `price_known_before=False`). Nearest first."""
        dlat = radius_m / 111_320
        dlon = radius_m / (111_320 * max(0.2, math.cos(math.radians(latitude))))
        with self.storage._lock:
            rows = self.storage.connection.execute(
                """SELECT * FROM fuel_stations WHERE latitude BETWEEN ? AND ? AND longitude BETWEEN ? AND ?""",
                (latitude - dlat, latitude + dlat, longitude - dlon, longitude + dlon)).fetchall()
            found = []
            for row in rows:
                dist = distance_m(latitude, longitude, row['latitude'], row['longitude'])
                if dist > radius_m:
                    continue
                price = self.storage.connection.execute(
                    """SELECT price,communicated_ms FROM fuel_prices WHERE station_id=? AND fuel=? AND is_self=? AND communicated_ms<=?
                       ORDER BY communicated_ms DESC LIMIT 1""", (row['station_id'], fuel, int(is_self), at_ms)).fetchone()
                before = price is not None
                if price is None:
                    price = self.storage.connection.execute(
                        """SELECT price,communicated_ms FROM fuel_prices WHERE station_id=? AND fuel=? AND is_self=?
                           ORDER BY communicated_ms ASC LIMIT 1""", (row['station_id'], fuel, int(is_self))).fetchone()
                if price is None:
                    continue
                found.append({'station_id': row['station_id'], 'brand': row['brand'], 'name': row['name'], 'address': row['address'],
                              'city': row['city'], 'distance_m': round(dist), 'price_eur_l': price['price'],
                              'price_ms': price['communicated_ms'], 'price_known_before': before})
        return sorted(found, key=lambda item: item['distance_m'])[:limit]

    def station_price(self, station_id, fuel, is_self, at_ms):
        with self.storage._lock:
            station = self.storage.connection.execute('SELECT * FROM fuel_stations WHERE station_id=?', (station_id,)).fetchone()
            price = self.storage.connection.execute(
                """SELECT price,communicated_ms FROM fuel_prices WHERE station_id=? AND fuel=? AND is_self=? AND communicated_ms<=?
                   ORDER BY communicated_ms DESC LIMIT 1""", (station_id, fuel, int(is_self), at_ms)).fetchone()
        if station is None:
            return None
        return {'station_id': station_id, 'brand': station['brand'], 'name': station['name'], 'address': station['address'],
                'city': station['city'], 'price_eur_l': price['price'] if price else None,
                'price_ms': price['communicated_ms'] if price else None}

    # ---- daily job ---------------------------------------------------------------------
    def start(self):
        self._thread = threading.Thread(target=self._loop, name='fuel-prices', daemon=True)
        self._thread.start()

    def close(self):
        self._stop.set()
        if self._thread:
            self._thread.join(timeout=5)

    def due(self, now):
        return self.state('last_import_day') != local_date(now)

    def _loop(self):
        wait = 30.0  # lets the backend finish starting before the first download
        while not self._stop.wait(wait):
            wait = CHECK_EVERY_S
            if not self.due(self._clock()):
                continue
            try:
                self.import_now()
            except Exception as exc:  # noqa: BLE001 - network or format error: try again later, the last good data stays
                log.warning('MIMIT import failed: %s', exc)
                wait = RETRY_AFTER_S
