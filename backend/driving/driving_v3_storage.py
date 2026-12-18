"""Driving v3 (maneuvers): immutable packets plus rebuildable maneuver projections.

Raw DrivingPacket payloads are the source of truth (`maneuver_packets`); `maneuvers` is a
projection that can be recomputed from them. Nothing is ever deleted except duplicate
diagnostics past retention. uint64 values are stored/returned as strings.
"""
import hashlib
import json
import sqlite3
import time
from backend.driving.driving_v3_contract import (pb, validate, as_json, TYPES, SEVERITIES, FLAGS, DATA_INCOMPLETE,
    TRACE_CHANNELS, HEALTH_CHANNELS, MAX_PAYLOAD)
from backend.core.errors import IngestionError

PROJECTION_VERSION = 1


def migrate(c):
    statements = [
        '''CREATE TABLE maneuver_packets (
        id INTEGER PRIMARY KEY, device_id TEXT NOT NULL, boot_id TEXT NOT NULL,
        kind TEXT NOT NULL, maneuver_id TEXT, chunk_index INTEGER,
        packet_sequence TEXT NOT NULL, identity TEXT NOT NULL UNIQUE,
        payload BLOB NOT NULL, digest TEXT NOT NULL, config_hash TEXT NOT NULL,
        received_at_ms INTEGER NOT NULL)''',
        'CREATE UNIQUE INDEX maneuver_packet_sequence ON maneuver_packets(device_id,boot_id,packet_sequence)',
        'CREATE INDEX maneuver_packet_maneuver ON maneuver_packets(device_id,boot_id,maneuver_id,kind,chunk_index)',
        '''CREATE TABLE maneuvers (id INTEGER PRIMARY KEY, device_id TEXT NOT NULL, boot_id TEXT NOT NULL,
        maneuver_id TEXT NOT NULL, start_us TEXT NOT NULL, start_key TEXT NOT NULL, end_key TEXT NOT NULL,
        primary_type INTEGER NOT NULL, severity INTEGER NOT NULL, quality_flags INTEGER NOT NULL,
        config_hash TEXT NOT NULL, projection TEXT NOT NULL, updated_at_ms INTEGER NOT NULL,
        UNIQUE(device_id,boot_id,maneuver_id))''',
        'CREATE INDEX maneuver_time ON maneuvers(device_id,boot_id,start_key)',
        'CREATE INDEX maneuver_feed ON maneuvers(device_id,id)',
        '''CREATE TABLE maneuver_configs (device_id TEXT NOT NULL, config_hash TEXT NOT NULL,
        config TEXT NOT NULL, first_seen_ms INTEGER NOT NULL, last_seen_ms INTEGER NOT NULL,
        PRIMARY KEY(device_id,config_hash))''',
        '''CREATE TABLE maneuver_health (id INTEGER PRIMARY KEY, device_id TEXT NOT NULL, boot_id TEXT NOT NULL,
        packet_sequence TEXT NOT NULL, config_hash TEXT NOT NULL, received_at_ms INTEGER NOT NULL,
        health TEXT NOT NULL, UNIQUE(device_id,boot_id,packet_sequence))''',
        'CREATE INDEX maneuver_health_device ON maneuver_health(device_id,id)',
        '''CREATE TABLE maneuver_diagnostics (id INTEGER PRIMARY KEY, device_id TEXT, boot_id TEXT,
        kind TEXT NOT NULL, digest TEXT NOT NULL, payload BLOB NOT NULL, received_at_ms INTEGER NOT NULL,
        detail TEXT NOT NULL, UNIQUE(kind,digest))''',
        '''CREATE TABLE maneuver_streams (device_id TEXT NOT NULL, boot_id TEXT NOT NULL,
        first_sequence TEXT NOT NULL, last_sequence TEXT NOT NULL, late_arrivals INTEGER NOT NULL,
        PRIMARY KEY(device_id,boot_id))''',
        '''CREATE TABLE maneuver_sequence_gaps (device_id TEXT NOT NULL, boot_id TEXT NOT NULL,
        start_sequence TEXT NOT NULL, end_sequence TEXT NOT NULL,
        PRIMARY KEY(device_id,boot_id,start_sequence))''',
    ]
    for sql in statements:
        c.execute(sql.replace('CREATE TABLE ', 'CREATE TABLE IF NOT EXISTS ').replace(
            'CREATE UNIQUE INDEX ', 'CREATE UNIQUE INDEX IF NOT EXISTS ').replace(
            'CREATE INDEX ', 'CREATE INDEX IF NOT EXISTS '))


def validate_schema(c):
    required = {'maneuver_packets': {'identity', 'payload', 'digest', 'packet_sequence', 'kind', 'maneuver_id'},
        'maneuvers': {'projection', 'start_key', 'end_key', 'quality_flags', 'primary_type'},
        'maneuver_configs': {'config_hash', 'config'}, 'maneuver_health': {'health', 'packet_sequence'},
        'maneuver_diagnostics': {'payload', 'kind', 'detail'},
        'maneuver_streams': {'first_sequence', 'last_sequence'},
        'maneuver_sequence_gaps': {'start_sequence', 'end_sequence'}}
    for table, columns in required.items():
        found = {r[1] for r in c.execute('PRAGMA table_info(' + table + ')')}
        if not columns <= found:
            raise sqlite3.DatabaseError('invalid maneuver schema: ' + table)


def _key(value):
    return '%020d' % int(value)


def _count(c, device, name, value=None):
    c.execute('''INSERT INTO driving_ingest_stats VALUES(?,?,1,?) ON CONFLICT(device_id,name)
        DO UPDATE SET count=count+1,last_value=excluded.last_value''', (device, name, value))


def _sequence(c, device, boot, seq):
    key = (device, boot)
    stream = c.execute('SELECT * FROM maneuver_streams WHERE device_id=? AND boot_id=?', key).fetchone()
    if not stream:
        c.execute('INSERT INTO maneuver_streams VALUES(?,?,?,?,0)', (*key, str(seq), str(seq)))
        return
    low, high = int(stream['first_sequence']), int(stream['last_sequence'])

    def gap(a, z):
        if a <= z:
            c.execute('INSERT INTO maneuver_sequence_gaps VALUES(?,?,?,?)', (*key, _key(a), _key(z)))
    if seq > high:
        gap(high + 1, seq - 1)
    elif seq < low:
        gap(seq + 1, low - 1)
    else:
        old = c.execute('''SELECT * FROM maneuver_sequence_gaps WHERE device_id=? AND boot_id=?
            AND start_sequence<=? ORDER BY start_sequence DESC LIMIT 1''', (*key, _key(seq))).fetchone()
        if old and seq <= int(old['end_sequence']):
            c.execute('DELETE FROM maneuver_sequence_gaps WHERE device_id=? AND boot_id=? AND start_sequence=?',
                      (*key, old['start_sequence']))
            gap(int(old['start_sequence']), seq - 1)
            gap(seq + 1, int(old['end_sequence']))
    c.execute('UPDATE maneuver_streams SET first_sequence=?,last_sequence=?,late_arrivals=late_arrivals+? '
              'WHERE device_id=? AND boot_id=?', (str(min(low, seq)), str(max(high, seq)), int(seq < high), *key))


def trip_maneuvers(c, device, segments, limit=5000):
    """Maneuver projections whose start falls in a segment interval (same boot clock). Caller holds the lock."""
    rows = []
    for seg in segments:
        rows += c.execute('''SELECT id,start_key,projection FROM maneuvers WHERE device_id=? AND boot_id=?
            AND start_key>=? AND start_key<=? ORDER BY start_key LIMIT ?''',
            (device, seg['boot_id'], _key(seg['start_us']), _key(seg['end_us']), limit)).fetchall()
    rows.sort(key=lambda r: (r['start_key'], r['id']))
    seen, items = set(), []
    for r in rows:
        if r['id'] not in seen:  # overlapping segments must not count a maneuver twice
            seen.add(r['id'])
            items.append(dict(id=r['id'], **json.loads(r['projection'])))
    return items


def summarize(items):
    by_type = {name: {sev: 0 for sev in SEVERITIES.values()} for name in TYPES.values()}
    for it in items:
        by_type[it['type_name']][it['severity_name']] += 1
    return {'total': len(items), 'by_type': by_type,
        'data_incomplete': sum(1 for it in items if it['quality']['data_incomplete']),
        'missed_samples': sum(it['quality']['missed_samples'] for it in items),
        'trace_complete': sum(1 for it in items if it['trace']['status'] == 'complete'),
        'score': None, 'score_status': 'not_evaluated',
        'score_reason': 'counts only here; the score is in trip statistics (drive_score, ADR-0092)'}


class ManeuverService:
    def __init__(self, storage, timeout_ms=300000, diagnostic_retention_ms=2592000000):
        self.storage = storage
        self.timeout_ms = timeout_ms
        self.diagnostic_retention_ms = diagnostic_retention_ms

    # ---- ingest -----------------------------------------------------------------------------

    @staticmethod
    def _diagnostic(c, raw, p, kind, detail, received):
        c.execute('''INSERT OR IGNORE INTO maneuver_diagnostics
            (device_id,boot_id,kind,digest,payload,received_at_ms,detail) VALUES(?,?,?,?,?,?,?)''',
            (p.device_id if p else None, str(p.boot_id) if p else None, kind,
             hashlib.sha256(raw).hexdigest(), raw, received, detail))

    def ingest(self, raw, topic=None, received_at_ms=None):
        started = time.monotonic()
        received = time.time_ns() // 1000000 if received_at_ms is None else received_at_ms
        s = self.storage
        try:
            p = validate(raw, topic)
        except IngestionError as exc:
            if isinstance(raw, bytes) and len(raw) <= MAX_PAYLOAD:
                try:
                    observed = pb.DrivingPacket.FromString(raw)
                except Exception:
                    observed = None
                with s._lock, s.connection:
                    self._diagnostic(s.connection, raw, observed, exc.code, str(exc), received)
                    _count(s.connection, observed.device_id if observed else '', 'v3_invalid')
            raise
        kind = p.WhichOneof('body')
        device, boot = p.device_id, str(p.boot_id)
        maneuver_id = str(getattr(p, kind).maneuver_id) if kind != 'health' else None
        chunk = p.trace.chunk_index if kind == 'trace' else None
        identity = json.dumps([device, boot, kind, maneuver_id if maneuver_id else str(p.packet_sequence), chunk])
        digest = hashlib.sha256(raw).hexdigest()
        with s._lock, s.connection:
            c = s.connection
            prior = c.execute('''SELECT digest FROM maneuver_packets WHERE identity=? OR
                (device_id=? AND boot_id=? AND packet_sequence=?)''',
                (identity, device, boot, str(p.packet_sequence))).fetchall()
            status = 'accepted'
            if prior:
                status = 'duplicate' if all(r[0] == digest for r in prior) else 'conflict'
                self._diagnostic(c, raw, p, status, identity, received)
            else:
                c.execute('''INSERT INTO maneuver_packets (device_id,boot_id,kind,maneuver_id,chunk_index,
                    packet_sequence,identity,payload,digest,config_hash,received_at_ms)
                    VALUES(?,?,?,?,?,?,?,?,?,?,?)''',
                    (device, boot, kind, maneuver_id, chunk, str(p.packet_sequence), identity, raw, digest,
                     str(p.config_hash), received))
                _sequence(c, device, boot, p.packet_sequence)
                if kind == 'health':
                    self._store_health(c, p, received)
                else:
                    self.reassemble(c, device, boot, maneuver_id, received)
            result = {'status': status, 'device_id': device, 'boot_id': boot, 'kind': kind,
                'maneuver_id': maneuver_id, 'sequence_number': str(p.packet_sequence),
                'trip_number': None, 'stream': 'driving_v3'}
            _count(c, device, 'v3_' + status, (time.monotonic() - started) * 1000)
        return result, p

    @staticmethod
    def _store_health(c, p, received):
        h = p.health
        c.execute('''INSERT INTO maneuver_health(device_id,boot_id,packet_sequence,config_hash,received_at_ms,health)
            VALUES(?,?,?,?,?,?)''', (p.device_id, str(p.boot_id), str(p.packet_sequence), str(p.config_hash),
                                     received, json.dumps(as_json(h))))
        if not h.config_invalid:
            c.execute('''INSERT INTO maneuver_configs VALUES(?,?,?,?,?) ON CONFLICT(device_id,config_hash)
                DO UPDATE SET last_seen_ms=excluded.last_seen_ms''',
                (p.device_id, str(p.config_hash), json.dumps(as_json(h.config)), received, received))

    # ---- projection -------------------------------------------------------------------------

    def reassemble(self, c, device, boot, maneuver_id, now):
        rows = c.execute('''SELECT * FROM maneuver_packets WHERE device_id=? AND boot_id=? AND maneuver_id=?
            ORDER BY kind DESC, chunk_index''', (device, boot, maneuver_id)).fetchall()
        head = next((r for r in rows if r['kind'] == 'maneuver'), None)
        if head is None:
            return  # chunks are kept; the projection appears when the summary arrives
        p = pb.DrivingPacket.FromString(head['payload'])
        m = p.maneuver
        chunks = {}
        for r in rows:
            if r['kind'] == 'trace':
                chunks[r['chunk_index']] = pb.DrivingPacket.FromString(r['payload']).trace
        expected = m.trace_chunk_count
        coherent = all(t.chunk_count == expected for t in chunks.values())
        present = sorted(i for i in chunks if i < expected)
        missing = [i for i in range(expected) if i not in chunks]
        samples = sum(chunks[i].sample_count for i in present)
        contiguous = True
        cursor = 0
        for i in present:
            contiguous = contiguous and chunks[i].first_sample == cursor
            cursor += chunks[i].sample_count
        if expected == 0:
            status = 'absent'
        elif coherent and not missing and contiguous and samples == m.trace_sample_count:
            status = 'complete'
        elif not coherent or (not missing and (not contiguous or samples != m.trace_sample_count)):
            status = 'inconsistent'
        elif now - head['received_at_ms'] < self.timeout_ms:
            status = 'pending'
        else:
            status = 'incomplete'
        projection = self._project(p, head, status, expected, present, missing, samples)
        c.execute('''INSERT INTO maneuvers(device_id,boot_id,maneuver_id,start_us,start_key,end_key,primary_type,
            severity,quality_flags,config_hash,projection,updated_at_ms) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(device_id,boot_id,maneuver_id) DO UPDATE SET start_us=excluded.start_us,
            start_key=excluded.start_key,end_key=excluded.end_key,primary_type=excluded.primary_type,
            severity=excluded.severity,quality_flags=excluded.quality_flags,config_hash=excluded.config_hash,
            projection=excluded.projection,updated_at_ms=excluded.updated_at_ms''',
            (device, boot, maneuver_id, str(m.start_us), _key(m.start_us), _key(m.start_us + m.duration_ms * 1000),
             m.primary_type, m.severity, m.quality_flags, str(p.config_hash), json.dumps(projection), now))

    @staticmethod
    def _flag_names(bits):
        return [name for bit, name in FLAGS.items() if bits & bit]

    def _project(self, p, head, status, expected, present, missing, samples):
        m = p.maneuver
        body = as_json(m)
        for component in body.get('components', []):
            component['type_name'] = TYPES.get(component['type'])
            component['severity_name'] = SEVERITIES.get(component['severity'])
        utc = str(m.start_utc_ms) if m.HasField('start_utc_ms') else None
        return {'projection_version': PROJECTION_VERSION,
            'identity': {'device_id': p.device_id, 'boot_id': str(p.boot_id), 'maneuver_id': str(m.maneuver_id)},
            'type': m.primary_type, 'type_name': TYPES[m.primary_type],
            'severity': m.severity, 'severity_name': SEVERITIES[m.severity],
            'start_us': str(m.start_us), 'duration_ms': m.duration_ms, 'utc_start_ms': utc,
            'start_position': body.get('start_position'), 'end_position': body.get('end_position'),
            'components': body.get('components', []), 'peaks': body.get('peaks'),
            'continues_maneuver_id': str(m.continues_maneuver_id) if m.HasField('continues_maneuver_id') else None,
            'quality': {'flags': m.quality_flags, 'flag_names': self._flag_names(m.quality_flags),
                'data_incomplete': bool(m.quality_flags & DATA_INCOMPLETE), 'missed_samples': m.missed_samples},
            'trace': {'status': status, 'expected_chunks': expected, 'received_chunks': len(present),
                'missing_chunks': missing, 'expected_samples': m.trace_sample_count, 'received_samples': samples,
                'period_ms': m.trace_period_ms, 'pre_ms': m.trace_pre_ms},
            'detector_version': p.detector_version, 'config_hash': str(p.config_hash),
            'packet_sequence': str(p.packet_sequence), 'received_at_ms': head['received_at_ms']}

    def cleanup(self, now=None, limit=100):
        now = time.time_ns() // 1000000 if now is None else now
        s = self.storage
        with s._lock, s.connection:
            c = s.connection
            rows = c.execute('''SELECT device_id,boot_id,maneuver_id FROM maneuvers WHERE updated_at_ms<?
                AND json_extract(projection,'$.trace.status')='pending' LIMIT ?''',
                (now - self.timeout_ms, limit)).fetchall()
            for r in rows:
                self.reassemble(c, r['device_id'], r['boot_id'], r['maneuver_id'], now)
            c.execute('''DELETE FROM maneuver_diagnostics WHERE id IN (SELECT id FROM maneuver_diagnostics
                WHERE kind='duplicate' AND received_at_ms<? LIMIT ?)''', (now - self.diagnostic_retention_ms, limit))

    # ---- queries ----------------------------------------------------------------------------

    def list(self, device, limit=100, offset=0, maneuver_type=None, severity=None, boot=None):
        if not 1 <= limit <= 500 or not 0 <= offset <= 1000000:
            raise ValueError('limit 1..500 and offset 0..1000000 required')
        where, params = ['device_id=?'], [device]
        for column, value in (('primary_type', maneuver_type), ('severity', severity), ('boot_id', boot)):
            if value is not None:
                where.append(column + '=?')
                params.append(value)
        with self.storage.reader() as c:
            rows = c.execute('SELECT id,projection FROM maneuvers WHERE ' + ' AND '.join(where) +
                ' ORDER BY id DESC LIMIT ? OFFSET ?', (*params, limit, offset)).fetchall()
        return [dict(id=r['id'], **json.loads(r['projection'])) for r in rows]

    def detail(self, device, pk):
        with self.storage.reader() as c:
            row = c.execute('SELECT id,projection FROM maneuvers WHERE id=? AND device_id=?',
                                                  (pk, device)).fetchone()
        return dict(id=row['id'], **json.loads(row['projection'])) if row else None

    def trace(self, device, pk):
        """Decode the delta-coded trace to physical units. Missing/invalid samples are null."""
        with self.storage.reader() as c:
            row = c.execute('SELECT * FROM maneuvers WHERE id=? AND device_id=?', (pk, device)).fetchone()
            if not row:
                return None
            packets = c.execute('''SELECT payload FROM maneuver_packets WHERE device_id=? AND boot_id=?
                AND maneuver_id=? AND kind='trace' ORDER BY chunk_index''',
                (device, row['boot_id'], row['maneuver_id'])).fetchall()
        info = json.loads(row['projection'])
        trace = info['trace']
        total = trace['expected_samples']
        channels = {name: [None] * total for name, _u, _s in TRACE_CHANNELS}
        valid = [False] * total
        for r in packets:
            t = pb.DrivingPacket.FromString(r['payload']).trace
            if t.chunk_index >= trace['expected_chunks']:
                continue
            running = {}
            for j in range(t.sample_count):
                k = t.first_sample + j
                if k >= total:
                    break
                mask = t.invalid_mask[j] if t.invalid_mask else 0
                for index, (name, _unit, step) in enumerate(TRACE_CHANNELS):
                    delta = getattr(t, name)[j]
                    running[name] = delta if j == 0 else running[name] + delta
                    if not mask >> index & 1:
                        channels[name][k] = round(running[name] * step, 4)
                valid[k] = True
        period, pre = trace['period_ms'], trace['pre_ms']
        return {'id': pk, 'identity': info['identity'], 'status': trace['status'],
            'period_ms': period, 'pre_ms': pre, 'samples': total,
            't_ms': [k * period - pre for k in range(total)], 'present': valid,
            'channels': {name: {'unit': unit, 'values': channels[name]} for name, unit, _s in TRACE_CHANNELS},
            'missing_chunks': trace['missing_chunks'],
            'note': 't_ms is relative to the maneuver start; null = sample invalid or chunk missing'}

    def health(self, device, boot=None, gap_limit=100, gap_offset=0):
        if not 1 <= gap_limit <= 10000 or gap_offset < 0:
            raise ValueError('invalid gap pagination')
        scope, params = 'device_id=?' + (' AND boot_id=?' if boot is not None else ''), \
            ((device, str(boot)) if boot is not None else (device,))
        with self.storage.reader() as c:
            last = c.execute('SELECT * FROM maneuver_health WHERE ' + scope + ' ORDER BY id DESC LIMIT 1', params).fetchone()
            kinds = {r[0]: r[1] for r in c.execute('SELECT kind,COUNT(*) FROM maneuver_packets WHERE ' + scope +
                                                   ' GROUP BY kind', params)}
            diagnostics = {r[0]: r[1] for r in c.execute('SELECT kind,COUNT(*) FROM maneuver_diagnostics WHERE device_id=? '
                'GROUP BY kind', (device,))}
            stats = {r['name']: {'count': r['count'], 'last_processing_ms': r['last_value']} for r in
                c.execute("SELECT * FROM driving_ingest_stats WHERE device_id=? AND name LIKE 'v3\\_%' ESCAPE '\\'", (device,))}
            totals = c.execute('''SELECT COUNT(*), SUM(json_extract(projection,'$.trace.status')='complete'),
                SUM(json_extract(projection,'$.quality.data_incomplete')) FROM maneuvers WHERE ''' + scope, params).fetchone()
            gap_total = c.execute('SELECT COUNT(*) FROM maneuver_sequence_gaps WHERE ' + scope, params).fetchone()[0]
            gaps = [{'boot_id': r['boot_id'], 'from': str(int(r['start_sequence'])), 'to': str(int(r['end_sequence']))}
                for r in c.execute('SELECT * FROM maneuver_sequence_gaps WHERE ' + scope +
                    ' ORDER BY boot_id,start_sequence LIMIT ? OFFSET ?', (*params, gap_limit, gap_offset))]
            configs = [{'config_hash': r['config_hash'], 'first_seen_ms': r['first_seen_ms'],
                'last_seen_ms': r['last_seen_ms'], 'config': json.loads(r['config'])}
                for r in c.execute('SELECT * FROM maneuver_configs WHERE device_id=? ORDER BY last_seen_ms DESC LIMIT 10', (device,))]
            streams = [dict(r) for r in c.execute('SELECT * FROM maneuver_streams WHERE ' + scope + ' LIMIT 100', params)]
        latest = None
        if last:
            latest = json.loads(last['health'])
            for entry in latest.get('signals', []):
                entry['channel_name'] = HEALTH_CHANNELS[entry['channel']] if entry['channel'] < len(HEALTH_CHANNELS) else None
            latest = {'boot_id': last['boot_id'], 'packet_sequence': last['packet_sequence'],
                'received_at_ms': last['received_at_ms'], 'config_hash': last['config_hash'], 'health': latest}
        return {'packets': kinds, 'maneuvers': totals[0], 'trace_complete': totals[1] or 0,
            'data_incomplete': totals[2] or 0, 'latest_health': latest, 'configs': configs,
            'ingestion': stats, 'diagnostics': diagnostics, 'streams': streams, 'sequence_gaps': gaps,
            'sequence_gaps_total': gap_total, 'sequence_gaps_truncated': gap_offset + len(gaps) < gap_total,
            'sequence_gap_semantics': 'unobserved packet_sequence values; not proven MQTT message loss',
            'delivery_coverage': None, 'coverage_reason': 'QoS0 cannot prove absence of entirely lost maneuvers'}

    def for_trip(self, device, trip_id, limit=100, offset=0):
        """Maneuvers recorded inside a physical trip (boot-clock interval of each segment)."""
        if not 1 <= limit <= 500 or not 0 <= offset <= 1000000:
            raise ValueError('limit 1..500 and offset 0..1000000 required')
        with self.storage.reader() as c:
            segments = c.execute('''SELECT s.boot_id,s.start_us,s.end_us FROM physical_trip_segments s
                JOIN physical_trips t ON t.id=s.trip_id WHERE s.trip_id=? AND t.device_id=?''',
                (trip_id, device)).fetchall()
            if not segments and not c.execute('SELECT 1 FROM physical_trips WHERE id=? AND device_id=?',
                                              (trip_id, device)).fetchone():
                return None
            items = trip_maneuvers(c, device, segments)
        return {'items': items[offset:offset + limit], 'summary': summarize(items), 'limit': limit, 'offset': offset}
