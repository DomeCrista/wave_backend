"""Spia motore e guasti dell'auto (WI-165, ADR-0151): CAN passivo, nessuna richiesta OBD/UDS, solo frame trasmessi da soli.

Si valuta a ogni messaggio accettato, come le zone: tutto in memoria, il database si tocca solo quando qualcosa cambia.
- Spia motore (`0x348`, byte 6: bit 2 acceso, bit 3 lampeggiante) e spia service (`0x588`, byte 5 bit 7): all'accensione del quadro si
  accendono per 5-15 s (test delle spie, anche col motore già in moto). Un avviso parte solo se la spia resta accesa **a motore avviato
  (giri > 400) per `lamp_s` secondi** (30 di base) contati sul tempo dell'ESP; con la sosta dello Start&Stop il conteggio si ferma,
  non riparte. Si avvisa sulle transizioni (spenta → accesa/lampeggiante, → spenta dopo 10 s) e lo stato resta nel database: la stessa spia
  ancora accesa al riavvio non rimanda nulla.
- Registro guasti (`0x48A`, frame 1 di 2): codice a 3 byte letto come DTC SAE J2012/ISO 14229 (lettera + 4 cifre esadecimali + tipo di
  guasto). Un codice si avvisa la prima volta (e dopo 30 giorni se ritorna); i codici di rete (U), che nei dati reali compaiono a quasi ogni
  accensione, si registrano nella cronologia ma non si avvisano. Non si valuta mai la ripetizione dello stesso frame.
Il significato dei campi `0x768`, `0x788`, `0x4C8` non è abbastanza chiaro per avvisare: vedi ADR-0151.
"""
import json
import logging
import threading
import time

from backend.notify.geofence import usable_fix

log = logging.getLogger(__name__)

SCHEMA = """
CREATE TABLE IF NOT EXISTS engine_health_state (
  device_id TEXT NOT NULL,
  name TEXT NOT NULL,
  value TEXT NOT NULL,
  since_ms INTEGER NOT NULL,
  PRIMARY KEY (device_id, name)
);
CREATE TABLE IF NOT EXISTS engine_health_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('lamp_on','lamp_blink','lamp_off','fault')),
  lamp TEXT,
  code TEXT,
  detail TEXT,
  at_ms INTEGER NOT NULL,
  odometer_km REAL,
  latitude REAL,
  longitude REAL,
  notified INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS engine_health_faults (
  device_id TEXT NOT NULL,
  code TEXT NOT NULL,
  raw TEXT NOT NULL,
  first_ms INTEGER NOT NULL,
  last_ms INTEGER NOT NULL,
  count INTEGER NOT NULL DEFAULT 1,
  notified INTEGER NOT NULL DEFAULT 0,
  odometer_km REAL,
  PRIMARY KEY (device_id, code)
);
"""
TABLES = ('engine_health_state', 'engine_health_events', 'engine_health_faults')

WATCH = frozenset((0x208, 0x348, 0x48A, 0x552, 0x588))
RPM_ENGINE_ON = 400
LAMP_S = 30                   # secondi con spia accesa e motore avviato prima dell'avviso (parametro `lamp_s`)
BLINK_MS = 5_000              # lampeggio vero: l'accensione irregolare non si aspetta mezzo minuto
CLEAR_MS = 10_000             # spia spenta a motore avviato per tanto = «si è spenta»
HOLD_MS = 1_500               # una spia che lampeggia ha fasi spente: un buco più corto non interrompe il conteggio
GAP_MS = 3_000                # tra due campioni oltre questo tempo il conteggio non avanza
MAX_FRAME_AGE_MS = 3_000      # un frame «sempre inviato» più vecchio non dice più nulla
RENOTIFY_MS = 30 * 86_400_000
CHECK_WRITE_MS = 600_000      # «ultimo controllo» si salva al massimo ogni 10 minuti
MAX_EVENTS, MAX_FAULTS, MAX_DEVICES = 500, 200, 64
FIX_MAX_AGE_MS = 600_000
PARAM_CACHE_S = 60
LAMPS = ('mil', 'service')
AREAS = {'P': 'motore e trasmissione', 'C': 'telaio: freni, sterzo, sospensioni', 'B': 'carrozzeria e comfort', 'U': 'comunicazione tra centraline'}


def now_ms():
    return time.time_ns() // 1_000_000


# ---- decodifica (funzioni pure, provate con payload reali) -----------------------------------------------------------------------
def rpm_of(data):
    """P000_Com_nEng di 0x208 (byte 0-1, 0,125 giri/min), o None se il valore è «non valido» (0xFFFF)."""
    if data is None or len(data) < 2:
        return None
    raw = (data[0] << 8) | data[1]
    return None if raw == 0xFFFF else raw * 0.125


def odometer_of(data):
    """P015_Com_lTotDst di 0x552 (byte 4-6, km), o None (non valido o zero)."""
    if data is None or len(data) < 7:
        return None
    raw = (data[4] << 16) | (data[5] << 8) | data[6]
    return float(raw) if 0 < raw < 0xFFFFFF else None


def mil_bits(data):
    """(spia motore accesa, lampeggiante, errore OBD) di 0x348: P344 bit 50, P345 bit 51, P343 bit 49 (byte 6, bit 2, 3 e 1)."""
    if data is None or len(data) < 7:
        return None
    b = data[6]
    return bool(b & 0x04), bool(b & 0x08), bool(b & 0x02)


def service_lamp(data):
    """P288_Com_bSVSLmp di 0x588: bit 47 (byte 5, bit 7)."""
    if data is None or len(data) < 6:
        return None
    return bool(data[5] & 0x80)


def dtc_text(b1, b2):
    """Lettera e quattro cifre di un codice a due byte secondo SAE J2012: 0xC073 → U0073."""
    return f"{'PCBU'[b1 >> 6]}{(b1 >> 4) & 3}{b1 & 15:X}{b2:02X}"


def parse_fault(data):
    """Frame 0x48A «frame 1»: {'code': 'U0073-88', 'letter', 'permanent', 'raw'} o None.
    Intestazione (byte 1): bit 7-6 numero di frame, 5-4 frame corrente, 3 stato (1 = permanente, 0 = passato a transitorio).
    Nel frame 1 i byte 2-4 sono il codice (due byte J2012 + tipo di guasto); nel frame 2 sono il contachilometri e non si leggono."""
    if data is None or len(data) < 4:
        return None
    head = data[0]
    if (head >> 4) & 3 != 1:
        return None
    raw = (data[1] << 16) | (data[2] << 8) | data[3]
    if raw in (0, 0xFFFFFF):
        return None
    return {'code': f'{dtc_text(data[1], data[2])}-{data[3]:02X}', 'letter': 'PCBU'[data[1] >> 6], 'permanent': bool(head & 0x08), 'raw': bytes(data[1:4]).hex().upper()}


# ---- stato in memoria ------------------------------------------------------------------------------------------------------------
class _Lamp:
    __slots__ = ('state', 'since_ms', 'at', 'last_lit', 'lit_ms', 'blink_ms', 'clear_ms')

    def __init__(self, state='off', since_ms=None):
        self.state, self.since_ms = state, since_ms
        self.restart()

    def restart(self):
        self.at = self.last_lit = None
        self.lit_ms = self.blink_ms = self.clear_ms = 0


class _Device:
    def __init__(self):
        self.boot = None
        self.rpm = self.rpm_at = None
        self.km = None
        self.fix = None            # (lat, lon, ricevuto_ms)
        self.fault_data = None
        self.faults = {}           # codice -> ultimo evento (ms)
        self.lamps = {name: _Lamp() for name in LAMPS}
        self.seen_ms = self.checked_ms = self.checked_saved = None
        self.obd_error = False


def step(lamp, lit_raw, blink_raw, engine, at, lamp_ms):
    """Aggiorna i contatori di una spia con un campione e dice la transizione da fare ('on', 'blink', 'off') o None. Funzione pura sul `_Lamp`."""
    dt = at - lamp.at if lamp.at is not None and 0 < at - lamp.at <= GAP_MS else 0
    lamp.at = at
    if lit_raw:
        lamp.last_lit = at
    if lit_raw or (lamp.last_lit is not None and at - lamp.last_lit <= HOLD_MS):
        lamp.clear_ms = 0
        if engine:
            lamp.lit_ms += dt
            lamp.blink_ms = lamp.blink_ms + dt if blink_raw else 0
    else:
        lamp.lit_ms = lamp.blink_ms = 0
        if engine:
            lamp.clear_ms += dt
    if lamp.blink_ms >= BLINK_MS and lamp.state != 'blink':
        return 'blink'
    if lamp.state == 'off' and lamp.lit_ms >= lamp_ms:
        return 'on'
    if lamp.state != 'off' and lamp.clear_ms >= CLEAR_MS:
        return 'off'
    return None


class EngineHealthService:
    def __init__(self, storage, clock=now_ms):
        self.storage, self._clock = storage, clock
        self.events = None   # SystemEvents, impostato dal servizio
        self._guard = threading.Lock()
        self._devices = {}
        self._param = (0.0, LAMP_S)
        with storage._lock:
            ready = storage.connection.execute(
                f"SELECT COUNT(*) FROM sqlite_master WHERE name IN ({','.join('?' * len(TABLES))})", TABLES).fetchone()[0] == len(TABLES)
        if not ready:
            with storage._lock, storage.connection:
                storage.connection.executescript(SCHEMA)

    # ---- parametri ------------------------------------------------------------------------------------------------------------
    def lamp_seconds(self):
        """`lamp_s` delle impostazioni di notifica, riletto al massimo una volta al minuto (il valore serve a ogni messaggio)."""
        at, value = self._param
        if time.monotonic() - at < PARAM_CACHE_S:
            return value
        try:
            value = int(self.events._setting('engine_lamp')['params'].get('lamp_s', LAMP_S)) if self.events is not None else LAMP_S
        except Exception:  # noqa: BLE001
            value = LAMP_S
        self._param = (time.monotonic(), value)
        return value

    # ---- stato salvato ----------------------------------------------------------------------------------------------------------
    def _load(self, device):
        dev = _Device()
        with self.storage._lock:
            c = self.storage.connection
            for r in c.execute('SELECT name,value,since_ms FROM engine_health_state WHERE device_id=?', (device,)):
                if r['name'] in dev.lamps and r['value'] in ('on', 'blink', 'off'):
                    dev.lamps[r['name']] = _Lamp(r['value'], r['since_ms'])
                elif r['name'] == 'checked_ms':
                    dev.checked_ms = dev.checked_saved = r['since_ms']
            dev.faults = {r['code']: r['last_ms'] for r in c.execute('SELECT code,last_ms FROM engine_health_faults WHERE device_id=?', (device,))}
        return dev

    def _save_state(self, device, name, value, since_ms):
        with self.storage._lock, self.storage.connection:
            self.storage.connection.execute(
                'INSERT INTO engine_health_state(device_id,name,value,since_ms) VALUES (?,?,?,?) '
                'ON CONFLICT(device_id,name) DO UPDATE SET value=excluded.value,since_ms=excluded.since_ms', (device, name, value, since_ms))

    # ---- valutazione ------------------------------------------------------------------------------------------------------------
    def evaluate(self, envelope, received_at_ms):
        """Non solleva mai: il controllo della spia non deve poter fermare l'ingest. Restituisce gli eventi registrati."""
        try:
            return self._evaluate(envelope, received_at_ms)
        except Exception:  # noqa: BLE001
            log.exception('engine health evaluation failed')
            return []

    @staticmethod
    def _frames(envelope):
        """I frame osservati che interessano (id → dati) con un'età accettabile; assenti o vecchi non dicono né acceso né spento."""
        out = {}
        v5 = envelope.schema_version == 5
        for f in envelope.raw_frames:
            can_id = f.can_id
            if can_id not in WATCH or getattr(f, 'extended', False) or getattr(f, 'rtr', False) or not getattr(f, 'observed', True):
                continue
            age = envelope.uptime_ms - f.last_seen_uptime_ms if v5 else f.age_ms
            if can_id == 0x48A:
                out[can_id] = bytes(f.data)       # registro guasti: trasmesso solo quando cambia, il frame resta valido
            elif age <= MAX_FRAME_AGE_MS:
                out[can_id] = bytes(f.data)
        return out

    def _evaluate(self, envelope, now):
        frames = self._frames(envelope)
        device = envelope.device_id
        dev = self._devices.get(device)
        if dev is None:
            if len(self._devices) >= MAX_DEVICES:
                return []
            loaded = self._load(device)
            dev = self._devices.setdefault(device, loaded)
        fix = usable_fix(envelope.gps) if envelope.HasField('gps') else None
        at, boot = envelope.uptime_ms, envelope.boot_id
        todo = []
        with self._guard:
            if dev.boot != boot:
                dev.boot, dev.rpm, dev.rpm_at, dev.fault_data = boot, None, None, None
                for lamp in dev.lamps.values():
                    lamp.restart()
            dev.seen_ms = now
            if fix is not None:
                dev.fix = (fix[0], fix[1], now)
            if 0x208 in frames:
                dev.rpm, dev.rpm_at = rpm_of(frames[0x208]), at
            if 0x552 in frames:
                dev.km = odometer_of(frames[0x552]) or dev.km
            engine = dev.rpm is not None and dev.rpm > RPM_ENGINE_ON and dev.rpm_at is not None and 0 <= at - dev.rpm_at <= MAX_FRAME_AGE_MS
            lamp_ms = self.lamp_seconds() * 1000
            bits = mil_bits(frames.get(0x348))
            if bits is not None:
                dev.obd_error = bits[2]
                lamp = dev.lamps['mil']
                result = step(lamp, bits[0] or bits[1], bits[1], engine, at, lamp_ms)
                if result:
                    todo.append(('lamp', 'mil', result, lamp.state, lamp.since_ms))
                    lamp.state, lamp.since_ms = result, now if result != 'off' else None
                if engine:
                    dev.checked_ms = now
            service = service_lamp(frames.get(0x588))
            if service is not None:
                lamp = dev.lamps['service']
                result = step(lamp, service, False, engine, at, lamp_ms)
                if result in ('on', 'off'):
                    todo.append(('lamp', 'service', result, lamp.state, lamp.since_ms))
                    lamp.state, lamp.since_ms = result, now if result != 'off' else None
            data = frames.get(0x48A)
            if data is not None and data != dev.fault_data:
                dev.fault_data = data
                fault = parse_fault(data)
                if fault is not None and fault['permanent']:
                    last = dev.faults.get(fault['code'])
                    if last is None or now - last >= RENOTIFY_MS:
                        dev.faults[fault['code']] = now
                        todo.append(('fault', fault))
            save_check = dev.checked_ms is not None and (dev.checked_saved is None or dev.checked_ms - dev.checked_saved >= CHECK_WRITE_MS)
            if save_check:
                dev.checked_saved = dev.checked_ms
            context = {'km': dev.km, 'fix': dev.fix if dev.fix and now - dev.fix[2] <= FIX_MAX_AGE_MS else None, 'checked_ms': dev.checked_ms}
        if save_check:
            self._save_state(device, 'checked_ms', 'ok', context['checked_ms'])
        return [self._record(device, item, now, context) for item in todo]

    # ---- eventi -----------------------------------------------------------------------------------------------------------------
    def _record(self, device, item, now, context):
        km, fix = context['km'], context['fix']
        lat, lon = (fix[0], fix[1]) if fix else (None, None)
        if item[0] == 'lamp':
            _, lamp, state, before, since = item
            kind = {'on': 'lamp_on', 'blink': 'lamp_blink', 'off': 'lamp_off'}[state]
            self._save_state(device, lamp, state, now)
            code, detail, notified = None, json.dumps({'before': before, 'since_ms': since}), 1
        else:
            fault = item[1]
            kind, lamp, code = 'fault', None, fault['code']
            detail, notified = json.dumps({'raw': fault['raw'], 'letter': fault['letter']}), int(fault['letter'] != 'U')
            self._save_fault(device, fault, now, km, notified)
        with self.storage._lock, self.storage.connection:
            c = self.storage.connection
            event_id = c.execute('INSERT INTO engine_health_events(device_id,kind,lamp,code,detail,at_ms,odometer_km,latitude,longitude,notified) VALUES (?,?,?,?,?,?,?,?,?,?)',
                                 (device, kind, lamp, code, detail, now, km, lat, lon, notified)).lastrowid
            c.execute('DELETE FROM engine_health_events WHERE id<=?', (event_id - MAX_EVENTS,))
        if notified:
            self._emit(device, kind, lamp, item, event_id, now, km, lat, lon)
        return {'id': event_id, 'kind': kind, 'lamp': lamp, 'code': code}

    def _save_fault(self, device, fault, now, km, notified):
        with self.storage._lock, self.storage.connection:
            c = self.storage.connection
            c.execute('INSERT INTO engine_health_faults(device_id,code,raw,first_ms,last_ms,count,notified,odometer_km) VALUES (?,?,?,?,?,1,?,?) '
                      'ON CONFLICT(device_id,code) DO UPDATE SET last_ms=excluded.last_ms,count=count+1,notified=excluded.notified,odometer_km=excluded.odometer_km',
                      (device, fault['code'], fault['raw'], now, now, notified, km))
            c.execute('DELETE FROM engine_health_faults WHERE rowid IN (SELECT rowid FROM engine_health_faults ORDER BY last_ms DESC LIMIT -1 OFFSET ?)', (MAX_FAULTS,))

    def _emit(self, device, kind, lamp, item, event_id, now, km, lat, lon):
        if self.events is None:
            return
        from backend.notify.system_events import format_duration, maps_link
        from backend.notify.telegram import next_path
        if kind == 'fault':
            fault = item[1]
            area = AREAS[fault['letter']]
            event_kind, title = 'engine_fault', f"Guasto registrato: {fault['code']}"
            text = (f"L'auto ha scritto un guasto nel suo registro: {fault['code']} (area: {area}). Il codice è letto secondo lo standard SAE J2012, "
                    f"dato grezzo {fault['raw']}: i codici specifici del costruttore possono non essere nelle tabelle generiche. "
                    "Non è detto che sia grave: fai leggere il registro con una diagnosi.")
        else:
            event_kind = 'engine_lamp'
            name = 'motore' if lamp == 'mil' else 'service'
            if kind == 'lamp_off':
                since = item[4]
                title = f'Spia {name} spenta'
                text = (f"La spia {name} si è spenta" + (f" (era accesa da {format_duration(now - since)})." if since else '.') +
                        " Il guasto potrebbe essersi risolto da solo: resta scritto nel registro dell'auto, fallo controllare alla prossima occasione.")
            elif kind == 'lamp_blink':
                title = 'Spia motore lampeggiante'
                text = ("La spia motore lampeggia a motore avviato. Di solito indica accensioni irregolari che possono danneggiare il catalizzatore: "
                        "fermati appena puoi in sicurezza e non proseguire il viaggio, poi fai controllare l'auto.")
            elif lamp == 'mil':
                title = 'Spia motore accesa'
                text = (f"La spia motore è accesa da più di {self.lamp_seconds()} secondi a motore avviato: indica un guasto al motore o alle emissioni. "
                        "Fai controllare l'auto; se la spia lampeggia, fermati appena puoi in sicurezza.")
            else:
                title = 'Spia service accesa'
                text = ("La spia service (la chiave inglese) è accesa a motore avviato: l'auto segnala un'anomalia o una manutenzione da fare. "
                        "Controlla la scheda Manutenzione e, se non c'è una scadenza, fai leggere il registro guasti.")
        lines = [text]
        if km is not None:
            lines.append(f"Contachilometri: {round(km):,} km".replace(',', '.'))
        if lat is not None:
            lines.append(maps_link(lat, lon))
        config = self.events.config
        lines.extend(config.links(next_path('spese/maint')) if hasattr(config, 'links') else [])
        self.events.emit(event_kind, f'{device}:{event_id}', '\n'.join(lines), device, now, title=title)

    # ---- lettura (GET /api/engine-health) ---------------------------------------------------------------------------------------
    def list(self, device=None, limit=30):
        limit = max(1, min(100, limit))
        with self.storage.reader() as c:
            if device is None:
                row = c.execute('SELECT device_id FROM engine_health_state ORDER BY since_ms DESC LIMIT 1').fetchone()
                device = row[0] if row else None
            events, faults, saved = [], [], {}
            if device is not None:
                for r in c.execute('SELECT * FROM engine_health_events WHERE device_id=? ORDER BY id DESC LIMIT ?', (device, limit)):
                    e = dict(r)
                    e['notified'] = bool(e['notified'])
                    e['detail'] = json.loads(e['detail']) if e['detail'] else None
                    e['area'] = AREAS.get((e['detail'] or {}).get('letter'))
                    events.append(e)
                faults = [dict(r, notified=bool(r['notified']), area=AREAS[r['code'][0]])
                          for r in c.execute('SELECT * FROM engine_health_faults WHERE device_id=? ORDER BY last_ms DESC LIMIT 20', (device,))]
                saved = {r['name']: (r['value'], r['since_ms']) for r in c.execute('SELECT name,value,since_ms FROM engine_health_state WHERE device_id=?', (device,))}
        with self._guard:
            dev = self._devices.get(device)
            lamps = {name: {'state': lamp.state, 'since_ms': lamp.since_ms} for name, lamp in dev.lamps.items()} if dev else \
                {name: {'state': saved[name][0] if name in saved else 'off', 'since_ms': saved[name][1] if name in saved and saved[name][0] != 'off' else None} for name in LAMPS}
            checked = dev.checked_ms if dev and dev.checked_ms else (saved['checked_ms'][1] if 'checked_ms' in saved else None)
            seen, km, obd = (dev.seen_ms, dev.km, dev.obd_error) if dev else (None, None, False)
        level = ('unknown' if checked is None else 'bad' if lamps['mil']['state'] == 'blink' else
                 'warn' if any(v['state'] != 'off' for v in lamps.values()) else 'ok')
        return {'device_id': device, 'status': {'level': level, 'lamps': lamps, 'checked_ms': checked, 'seen_ms': seen, 'odometer_km': km, 'obd_error': obd},
                'faults': faults, 'events': events, 'params': {'lamp_s': self.lamp_seconds()}}
