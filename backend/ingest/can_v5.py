"""V5 ingestion extension. SQLite owns reassembly; no unbounded RAM accumulator."""
import hashlib
from types import SimpleNamespace
from backend.core.errors import IngestionError
from backend.ingest.can_policy import retained
from backend.generated import telemetry_pb2 as _pb

MAX_PAYLOAD_BYTES = 4096
MAX_SNAPSHOT_FRAMES = 65534

def require(condition, message):
    if not condition:
        raise IngestionError("invalid_can_snapshot", message)

def validate_v5(e):
    n = e.snapshot_frame_count
    require(0 < e.snapshot_id <= 0xffffffffffffffff, "snapshot_id must be nonzero")
    require(0 <= n <= MAX_SNAPSHOT_FRAMES, "snapshot frame limit")
    require(e.ByteSize() <= MAX_PAYLOAD_BYTES, "payload exceeds firmware ceiling")
    require(1 <= e.part_count <= max(1,n), "part_count mismatch")
    require(e.part_index < e.part_count, "part index outside snapshot")
    require((n == 0 and e.part_count == 1 and not e.raw_frames) or
            (n > 0 and 1 <= len(e.raw_frames) <= n-e.part_count+1), "batch length mismatch")
    require(e.snapshot_uptime_ms <= e.uptime_ms <= 0x7fffffffffffffff, "future snapshot")
    require(e.HasField("can_health") and e.HasField("store_health"), "missing CAN health")
    require(e.can_snapshot_mode in _pb.CanSnapshotMode.values(), "unknown CAN snapshot mode")
    stored = e.store_health.stored_ids
    if e.can_snapshot_mode == _pb.CAN_SNAPSHOT_PARTIAL:  # only changed/always-sent IDs: never more than the store holds
        require(n <= stored <= e.store_health.capacity <= MAX_SNAPSHOT_FRAMES, "store count mismatch")
    else:
        require(n == stored <= e.store_health.capacity <= MAX_SNAPSHOT_FRAMES, "store count mismatch")
    keys = set()
    for f in e.raw_frames:
        require(f.can_id <= (0x1fffffff if f.extended else 0x7ff), "ID outside classic CAN range")
        require(f.dlc <= 8 and len(f.data) == (0 if f.rtr else f.dlc), "DLC/payload/RTR mismatch")
        require(f.last_seen_uptime_ms <= e.snapshot_uptime_ms, "sample newer than snapshot")
        key = (f.extended, f.can_id)
        require(key not in keys, "duplicate key in batch")
        keys.add(key)

def decoder_frames(e):
    return [SimpleNamespace(can_id=f.can_id, data=f.data, observed=True,
                            extended=f.extended, rtr=f.rtr,
                            age_ms=min(0xffffffff, e.uptime_ms - f.last_seen_uptime_ms))
            for f in e.raw_frames]

def frame_json(e):
    if e.schema_version != 5:
        return [dict(can_id=f.can_id, data_hex=bytes(f.data).hex().upper(), dlc=len(f.data),
                     age_ms=f.age_ms, observed=f.observed, extended=False, rtr=False)
                for f in e.raw_frames]
    return [dict(can_id=f.can_id, data_hex=bytes(f.data).hex().upper(), dlc=f.dlc,
                 age_ms=e.uptime_ms-f.last_seen_uptime_ms, observed=True,
                 extended=f.extended, rtr=f.rtr, last_seen_uptime_ms=str(f.last_seen_uptime_ms))
            for f in e.raw_frames]

def initialize(db):
    # Additive extension with its own explicit table names; core schema/trip migrations stay intact.
    sql = """
    CREATE TABLE IF NOT EXISTS can_snapshots_v5 (
      device TEXT NOT NULL, boot TEXT NOT NULL, snapshot TEXT NOT NULL,
      trip INTEGER NOT NULL, part_count INTEGER NOT NULL, frame_count INTEGER NOT NULL,
      metadata BLOB NOT NULL, PRIMARY KEY(device,boot,snapshot));
    CREATE TABLE IF NOT EXISTS can_snapshot_parts_v5 (
      device TEXT NOT NULL, boot TEXT NOT NULL, snapshot TEXT NOT NULL,
      part INTEGER NOT NULL, digest BLOB NOT NULL,
      message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      PRIMARY KEY(device,boot,snapshot,part),
      FOREIGN KEY(device,boot,snapshot) REFERENCES can_snapshots_v5(device,boot,snapshot));
    CREATE TABLE IF NOT EXISTS can_snapshot_frames_v5 (
      device TEXT NOT NULL, boot TEXT NOT NULL, snapshot TEXT NOT NULL, part INTEGER NOT NULL,
      extended INTEGER NOT NULL, can_id INTEGER NOT NULL, rtr INTEGER NOT NULL,
      dlc INTEGER NOT NULL, data BLOB NOT NULL, last_seen INTEGER NOT NULL,
      PRIMARY KEY(device,boot,snapshot,extended,can_id),
      FOREIGN KEY(device,boot,snapshot,part)
        REFERENCES can_snapshot_parts_v5(device,boot,snapshot,part) ON DELETE CASCADE);
    """
    for statement in sql.split(";"):
        if statement.strip(): db.execute(statement)

def identity(e):
    return e.device_id, str(e.boot_id), str(e.snapshot_id)

def metadata(e):
    # GNSS/network/sequence are sampled per part, and intentionally vary.
    return hashlib.sha256(b"|".join((str(e.part_count).encode(), str(e.snapshot_frame_count).encode(),
        str(e.snapshot_uptime_ms).encode(), e.can_health.SerializeToString(deterministic=True),
        e.store_health.SerializeToString(deterministic=True)))).digest()

def digest(e):
    # Canonical length prefix prevents concatenation ambiguity.
    result = hashlib.sha256()
    for f in e.raw_frames:
        wire = f.SerializeToString(deterministic=True)
        result.update(len(wire).to_bytes(4, "big")); result.update(wire)
    return result.digest()

def check_part(db, e):
    key = identity(e)
    row = db.execute("SELECT metadata FROM can_snapshots_v5 WHERE device=? AND boot=? AND snapshot=?", key).fetchone()
    require(row is None or row[0] == metadata(e), "conflicting snapshot metadata")
    row = db.execute("SELECT digest FROM can_snapshot_parts_v5 WHERE device=? AND boot=? AND snapshot=? AND part=?", (*key,e.part_index)).fetchone()
    if row:
        require(row[0] == digest(e), "conflicting duplicate part")
        return True
    received = db.execute("SELECT COUNT(*) FROM can_snapshot_parts_v5 WHERE device=? AND boot=? AND snapshot=?",key).fetchone()[0]
    stored = db.execute("SELECT COUNT(*) FROM can_snapshot_frames_v5 WHERE device=? AND boot=? AND snapshot=?",key).fetchone()[0]
    require(stored+len(e.raw_frames) <= e.snapshot_frame_count, "too many samples across parts")
    if received+1 == e.part_count:
        require(stored+len(e.raw_frames) == e.snapshot_frame_count, "incomplete final part cardinality")
    for f in e.raw_frames:
        row = db.execute("SELECT 1 FROM can_snapshot_frames_v5 WHERE device=? AND boot=? AND snapshot=? AND extended=? AND can_id=?", (*key,int(f.extended),f.can_id)).fetchone()
        require(row is None, "same CAN key in different parts")
    return False

def save_part(db, e, message_id, trip):
    key = identity(e)
    db.execute("INSERT OR IGNORE INTO can_snapshots_v5 VALUES (?,?,?,?,?,?,?)", (*key,trip,e.part_count,e.snapshot_frame_count,metadata(e)))
    db.execute("INSERT INTO can_snapshot_parts_v5 VALUES (?,?,?,?,?,?)", (*key,e.part_index,digest(e),message_id))
    db.executemany("INSERT INTO can_snapshot_frames_v5 VALUES (?,?,?,?,?,?,?,?,?,?)",
        [(*key,e.part_index,int(f.extended),f.can_id,int(f.rtr),f.dlc,bytes(f.data),f.last_seen_uptime_ms) for f in e.raw_frames])

def snapshot_status(db, device, boot, snapshot):
    key = device,boot,snapshot
    header = db.execute("SELECT trip,part_count,frame_count FROM can_snapshots_v5 WHERE device=? AND boot=? AND snapshot=?",key).fetchone()
    if header is None: return None
    parts = {row[0] for row in db.execute("SELECT part FROM can_snapshot_parts_v5 WHERE device=? AND boot=? AND snapshot=?",key)}
    frames = [dict(row) for row in db.execute("SELECT extended,can_id,rtr,dlc,data,last_seen FROM can_snapshot_frames_v5 WHERE device=? AND boot=? AND snapshot=? ORDER BY extended,can_id",key)]
    missing = sorted(set(range(header[1])) - parts)
    return dict(snapshot_id=snapshot, trip_number=header[0], part_count=header[1],
                snapshot_frame_count=header[2], missing_parts=missing,
                complete=not missing and len(frames)==header[2],
                raw_frames=[dict(can_id=f['can_id'], extended=bool(f['extended']), rtr=bool(f['rtr']),
                                 dlc=f['dlc'], data_hex=bytes(f['data']).hex().upper(),
                                 last_seen_uptime_ms=str(f['last_seen'])) for f in frames])


class LiveProjection:
    """Latest value per CAN key of one trip, kept up to date incrementally.

    Same ranking as a full recomputation (sample time, then message id): only messages newer than
    the watermark are scanned and merged, so the cost no longer grows with the trip length."""
    TABLES = (("measurements", "signal_id", "signal_id,value,quality,source,age_ms"),
              ("dbc_measurements", "can_id,signal_name", "can_id,signal_name,unit,value,quality,age_ms"))

    def __init__(self):
        self.mark = 0
        self.frames = {}
        self.tables = {name: {} for name, _, _ in self.TABLES}

    def update(self, db, device, boot, trip):
        top = db.execute("SELECT COALESCE(MAX(id),0) FROM messages WHERE device_id=? AND boot_id=? AND trip_number=?",
                         (device, boot, trip)).fetchone()[0]
        if top <= self.mark:
            return
        low = self.mark
        for r in db.execute("""SELECT * FROM (
          SELECT f.*, m.uptime_ms AS m_uptime, m.id AS m_id,
            ROW_NUMBER() OVER (PARTITION BY f.extended,f.can_id
            ORDER BY f.last_seen DESC,m.uptime_ms DESC,m.id DESC) AS rank
          FROM can_snapshot_frames_v5 f JOIN can_snapshot_parts_v5 p
            ON p.device=f.device AND p.boot=f.boot AND p.snapshot=f.snapshot AND p.part=f.part
          JOIN messages m ON m.id=p.message_id
          WHERE f.device=? AND f.boot=? AND m.trip_number=? AND m.id>? AND m.id<=?) WHERE rank=1""",
                (device, boot, trip, low, top)).fetchall():
            key = (r['extended'], r['can_id'])
            rank = (r['last_seen'], r['m_uptime'], r['m_id'])
            old = self.frames.get(key)
            if old is None or rank > old[0]:
                self.frames[key] = (rank, dict(r))
        for table, key, _ in self.TABLES:
            cols = key.split(',')
            for r in db.execute(f"""SELECT * FROM (SELECT d.*,m.uptime_ms-d.age_ms AS sample_time,m.id AS m_id,
              ROW_NUMBER() OVER (PARTITION BY {','.join('d.'+k for k in cols)}
              ORDER BY m.uptime_ms-d.age_ms DESC,m.id DESC) AS rank
              FROM {table} d JOIN messages m ON m.id=d.message_id
              WHERE m.device_id=? AND m.boot_id=? AND m.trip_number=? AND m.id>? AND m.id<=?) WHERE rank=1""",
                    (device, boot, trip, low, top)).fetchall():
                k = tuple(r[c] for c in cols)
                rank = (r['sample_time'], r['m_id'])
                old = self.tables[table].get(k)
                if old is None or rank > old[0]:
                    self.tables[table][k] = (rank, dict(r))
        self.mark = top

    def render(self, uptime):
        raw = [dict(can_id=r['can_id'],extended=bool(r['extended']),rtr=bool(r['rtr']),
                    dlc=r['dlc'],data_hex=bytes(r['data']).hex().upper(),
                    last_seen_uptime_ms=str(r['last_seen']),age_ms=max(0,uptime-r['last_seen']),
                    retained=retained(r['can_id'],bool(r['extended']))) for _, r in self.frames.values()]
        result = dict(can_latest_frames=raw)
        for table, key, fields in self.TABLES:
            items = []
            for _, row in self.tables[table].values():
                item = {k: row[k] for k in fields.split(',')}
                item['age_ms'] = min(0xffffffff, max(0, uptime - row['sample_time']))
                if table == 'dbc_measurements' and retained(item['can_id']):
                    # Sent only when changed: valid while the ESP is alive (the client applies the online rule); the age stays truthful.
                    item['retained'] = True
                    if item['quality'] in (1, 2): item['quality'] = 1
                elif item['quality'] in (1, 2): item['quality'] = 2 if item['age_ms'] >= 2000 else 1
                items.append(item)
            result[table] = items
        return result


def live_projection(db, device, boot, trip, uptime):
    """Merge by sample time, so an older delayed part cannot renew a signal."""
    state = LiveProjection()
    state.update(db, device, boot, trip)
    return state.render(uptime)
