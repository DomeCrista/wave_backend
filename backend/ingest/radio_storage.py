"""Atomic radio records, indexed by lossless producer uptime and identity."""
import json
from backend.core.errors import IngestionError
from backend.ingest.radio import record_json
from backend.generated import radio_diagnostics_pb2 as pb

def key(n):
    return f"{n:020d}"

def migrate(db):
    db.execute('''CREATE TABLE radio_diagnostics (
      device_id TEXT NOT NULL, boot_id TEXT NOT NULL, trip_number INTEGER NOT NULL,
      diagnostic_id TEXT NOT NULL, created TEXT NOT NULL, raw_payload BLOB NOT NULL,
      received_at_ms INTEGER NOT NULL,
      PRIMARY KEY(device_id,boot_id,diagnostic_id),
      FOREIGN KEY(device_id,boot_id,trip_number) REFERENCES trip_stats ON DELETE CASCADE
    ) WITHOUT ROWID''')
    db.execute('CREATE INDEX idx_radio_time ON radio_diagnostics(device_id,boot_id,trip_number,created,diagnostic_id)')

def ingest(storage,e,raw,received_at_ms):
    if type(received_at_ms) is not int or not 0<=received_at_ms<=2**63-1:
        raise IngestionError('invalid_timestamp','receive time must fit SQLite')
    with storage._lock,storage.connection:
        db=storage.connection;identity=(e.device_id,str(e.boot_id))
        trip=db.execute('SELECT trip_number FROM trip_stats WHERE device_id=? AND boot_id=? ORDER BY trip_number DESC LIMIT 1',identity).fetchone()
        if trip is None: raise IngestionError('unknown_trip','snapshot must establish boot first')
        previous=db.execute('SELECT raw_payload FROM radio_diagnostics WHERE device_id=? AND boot_id=? AND diagnostic_id=?',identity+(key(e.diagnostic_id),)).fetchone()
        if previous:
            if previous[0]!=raw: raise IngestionError('identity_conflict','radio identity differs')
            return {'status':'duplicate','trip_number':trip[0]}
        db.execute('INSERT INTO radio_diagnostics VALUES(?,?,?,?,?,?,?)',identity+(trip[0],key(e.diagnostic_id),key(e.created_uptime_ms),raw,received_at_ms))
        return {'status':'accepted','trip_number':trip[0]}

def query(storage,device,boot,trip,*,from_uptime_ms=None,to_uptime_ms=None,limit=100,cursor=None):
    def decimal(s):
        return isinstance(s,str) and s.isascii() and s.isdigit() and len(s)<=20 and str(int(s))==s and int(s)<=2**64-1
    if not decimal(boot) or int(boot)==0 or type(trip) is not int or not 0<=trip<=2**63-1 or type(limit) is not int or not 1<=limit<=1000:
        raise ValueError('invalid radio identity/page')
    for t in (from_uptime_ms,to_uptime_ms):
        if t is not None and (type(t) is not int or not 0<=t<=2**64-1): raise ValueError('invalid uptime')
    if from_uptime_ms is not None and to_uptime_ms is not None and from_uptime_ms>to_uptime_ms: raise ValueError('inverted range')
    where=['device_id=?','boot_id=?','trip_number=?'];args=[device,boot,trip]
    for t,op in ((from_uptime_ms,'>='),(to_uptime_ms,'<=')):
        if t is not None: where.append('created'+op+'?');args.append(key(t))
    if cursor is not None:
        try:
            if not isinstance(cursor,str) or len(cursor)>100: raise ValueError()
            parsed=json.loads(cursor)
            if not isinstance(parsed,list) or len(parsed)!=2: raise ValueError()
            t,rid=parsed
            if not decimal(t) or not decimal(rid) or int(rid)==0: raise ValueError()
        except (ValueError,TypeError): raise ValueError('invalid radio cursor') from None
        where.append('(created,diagnostic_id)>(?,?)');args.extend((key(int(t)),key(int(rid))))
    with storage._lock:
        rows=storage.connection.execute("SELECT raw_payload,received_at_ms,created,diagnostic_id FROM radio_diagnostics WHERE "+' AND '.join(where)+' ORDER BY created,diagnostic_id LIMIT ?',args+[limit+1]).fetchall()
        latest=storage.connection.execute('SELECT raw_payload,received_at_ms FROM radio_diagnostics WHERE device_id=? AND boot_id=? AND trip_number=? ORDER BY created DESC,diagnostic_id DESC LIMIT 1',(device,boot,trip)).fetchone()
    page=rows[:limit]
    def unpack(row): return record_json(pb.RadioDiagnosticsEnvelope.FromString(row['raw_payload']),row['received_at_ms'])
    return {'items':[unpack(row) for row in page],
        'next_cursor':json.dumps([str(int(page[-1]['created'])),str(int(page[-1]['diagnostic_id']))],separators=(',',':')) if len(rows)>limit else None,
        'latest':unpack(latest) if latest else None}
