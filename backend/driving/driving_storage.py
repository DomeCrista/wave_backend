"""Additive storage for immutable observations and derived event projections.

DEPRECATED (ADR-0090, 2026-11-04): Driving v2. Kept for stored data; not extended. Replacement: Driving v3 maneuvers (driving_v3_*.py).
"""
import hashlib
import json
import time
from backend.driving.driving_contract import (pb, validate, as_json, utc_us, PROFILE,
    CAPTURE_BAD, REASONS, SIGNAL_META, SUPPORTED_DETECTORS)
from backend.core.errors import IngestionError


def migrate(c):
    statements = [
        '''CREATE TABLE driving_packets (
        id INTEGER PRIMARY KEY, device_id TEXT NOT NULL, boot_id TEXT NOT NULL,
        session TEXT NOT NULL, event_id TEXT NOT NULL, revision INTEGER NOT NULL,
        chunk_index INTEGER NOT NULL, chunk_count INTEGER NOT NULL,
        batch_sequence TEXT NOT NULL, identity TEXT NOT NULL UNIQUE,
        payload BLOB NOT NULL, digest TEXT NOT NULL, received_at_ms INTEGER NOT NULL,
        persisted_at_ms INTEGER NOT NULL, detector_version INTEGER NOT NULL,
        configuration_hash TEXT NOT NULL, signal_profile TEXT NOT NULL)''',
        'CREATE INDEX driving_packet_event ON driving_packets(device_id,boot_id,session,event_id,revision,chunk_index)',
        'CREATE INDEX driving_packet_received ON driving_packets(device_id,id)',
        'CREATE UNIQUE INDEX driving_packet_sequence ON driving_packets(device_id,boot_id,batch_sequence)',
        '''CREATE TABLE driving_diagnostics (id INTEGER PRIMARY KEY,
        device_id TEXT, boot_id TEXT, kind TEXT NOT NULL, digest TEXT NOT NULL,
        payload BLOB NOT NULL, received_at_ms INTEGER NOT NULL, detail TEXT NOT NULL,
        UNIQUE(kind,digest))''',
        '''CREATE TABLE driving_events (id INTEGER PRIMARY KEY, device_id TEXT NOT NULL,
        boot_id TEXT NOT NULL, session TEXT NOT NULL, event_id TEXT NOT NULL,
        revision INTEGER NOT NULL, event_type INTEGER, severity INTEGER,
        start_us TEXT, end_us TEXT, utc_start_us TEXT, utc_end_us TEXT,
        projection TEXT NOT NULL, updated_at_ms INTEGER NOT NULL,
        UNIQUE(device_id,boot_id,session,event_id))''',
        'CREATE INDEX driving_event_time ON driving_events(device_id,boot_id,event_type,severity,id)',
        '''CREATE TABLE driving_evidence (packet_id INTEGER PRIMARY KEY REFERENCES driving_packets(id),
        context_json TEXT NOT NULL, frames_json TEXT NOT NULL)''',
        '''CREATE TABLE physical_trips (id INTEGER PRIMARY KEY, device_id TEXT NOT NULL,
        state TEXT NOT NULL, capture_status TEXT NOT NULL, name TEXT,
        boundary_version INTEGER NOT NULL DEFAULT 1, created_at_ms INTEGER NOT NULL)''',
        '''CREATE TABLE physical_trip_segments (id INTEGER PRIMARY KEY,
        trip_id INTEGER NOT NULL REFERENCES physical_trips(id), device_id TEXT NOT NULL,
        boot_id TEXT NOT NULL, start_us TEXT NOT NULL, end_us TEXT NOT NULL,
        legacy_trip_number INTEGER, origin TEXT NOT NULL,
        UNIQUE(device_id,boot_id,start_us))''',
        'CREATE INDEX physical_segment_boot ON physical_trip_segments(device_id,boot_id)',
        '''CREATE TABLE driving_analytics (trip_id INTEGER NOT NULL REFERENCES physical_trips(id),
        score_version TEXT NOT NULL, boundary_version INTEGER NOT NULL,
        calculated_at_ms INTEGER NOT NULL, result TEXT NOT NULL,
        PRIMARY KEY(trip_id,score_version))''',
        '''CREATE TABLE driving_jobs (id INTEGER PRIMARY KEY, device_id TEXT NOT NULL,
        trip_id INTEGER REFERENCES physical_trips(id), status TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL, finished_at_ms INTEGER, error TEXT)''',
        '''CREATE TABLE driving_fuel_references (id INTEGER PRIMARY KEY,
        trip_id INTEGER NOT NULL REFERENCES physical_trips(id), provenance TEXT NOT NULL,
        distance_km REAL NOT NULL, consumption_l100km REAL NOT NULL, fuel_l REAL,
        covers_capture INTEGER NOT NULL, source TEXT NOT NULL, created_at_ms INTEGER NOT NULL)'''
        ,'''CREATE TABLE driving_trip_observations (message_id INTEGER PRIMARY KEY
        REFERENCES messages(id) ON DELETE CASCADE, device_id TEXT NOT NULL,
        boot_id TEXT NOT NULL, legacy_trip_number INTEGER NOT NULL,
        acquired_us TEXT NOT NULL, utc_us TEXT, speed REAL, rpm REAL, wheel_m REAL,
        longitude REAL, latitude REAL, gps_acquired_us TEXT)'''
        ,'CREATE INDEX driving_observation_boot ON driving_trip_observations(device_id,boot_id,message_id)'
        ,'CREATE INDEX driving_observation_clock ON driving_trip_observations(device_id,boot_id,length(acquired_us),acquired_us)'
        ,'CREATE INDEX driving_observation_gps ON driving_trip_observations(device_id,boot_id,length(gps_acquired_us),gps_acquired_us)'
        ,'''CREATE TABLE driving_models (version TEXT PRIMARY KEY, configuration TEXT NOT NULL)'''
        ,'''CREATE TABLE driving_ingest_stats (device_id TEXT NOT NULL, name TEXT NOT NULL,
            count INTEGER NOT NULL, last_value REAL, PRIMARY KEY(device_id,name))'''
        ,'''CREATE TABLE driving_streams (device_id TEXT NOT NULL, boot_id TEXT NOT NULL,
            first_sequence TEXT NOT NULL, last_sequence TEXT NOT NULL, late_arrivals INTEGER NOT NULL,
            PRIMARY KEY(device_id,boot_id))'''
        ,'''CREATE TABLE driving_sequence_gaps (device_id TEXT NOT NULL, boot_id TEXT NOT NULL,
            start_sequence TEXT NOT NULL, end_sequence TEXT NOT NULL,
            PRIMARY KEY(device_id,boot_id,start_sequence))'''
        ,'''CREATE TABLE physical_trip_merges (source_trip_id INTEGER PRIMARY KEY REFERENCES physical_trips(id),
            target_trip_id INTEGER NOT NULL REFERENCES physical_trips(id), created_at_ms INTEGER NOT NULL)'''
    ]
    for sql in statements:
        c.execute(sql.replace('CREATE TABLE ', 'CREATE TABLE IF NOT EXISTS ').replace(
            'CREATE UNIQUE INDEX ', 'CREATE UNIQUE INDEX IF NOT EXISTS ').replace(
            'CREATE INDEX ', 'CREATE INDEX IF NOT EXISTS '))


def validate_schema(c):
    import sqlite3
    required={'driving_packets':{'identity','payload','digest','batch_sequence','persisted_at_ms'},
        'driving_event_feed':{'first_received_at_ms','first_packet_id','last_received_at_ms','change_seq'},
        'driving_event_changes':{'event_pk','changed_at_ms'},
        'driving_v2_runs':{'trip_id','boundary_version','input_sha256','result'},
        'driving_events':{'projection','revision','utc_start_us'},
        'driving_evidence':{'packet_id','context_json','frames_json'},
        'driving_models':{'version','configuration'},'driving_jobs':{'status','error'},
        'driving_streams':{'first_sequence','last_sequence'},
        'driving_sequence_gaps':{'start_sequence','end_sequence'},
        'physical_trips':{'boundary_version','state'},
        'physical_trip_segments':{'trip_id','boot_id','start_us','end_us'},
        'physical_trip_merges':{'source_trip_id','target_trip_id'},
        'driving_ingest_stats':{'device_id','count','name'},
        'driving_analytics':{'trip_id','score_version','result'},
        'driving_fuel_references':{'trip_id','covers_capture','provenance'},
        'driving_diagnostics':{'payload','kind','detail'},
        'driving_trip_observations':{'message_id','acquired_us','gps_acquired_us'}}
    for table,columns in required.items():
        found={r[1] for r in c.execute('PRAGMA table_info('+table+')')}
        if not columns<=found:raise sqlite3.DatabaseError('invalid driving schema: '+table)


class EventReassemblyService:
    def __init__(self, storage, timeout_ms=300000, diagnostic_retention_ms=2592000000,
                 orphan_retention_ms=604800000):
        self.storage = storage
        self.timeout_ms = timeout_ms
        self.diagnostic_retention_ms = diagnostic_retention_ms
        self.orphan_retention_ms = orphan_retention_ms

    def diagnostic(self, c, raw, b, kind, detail, received):
        c.execute('''INSERT OR IGNORE INTO driving_diagnostics
            (device_id,boot_id,kind,digest,payload,received_at_ms,detail) VALUES(?,?,?,?,?,?,?)''',
            (b.device_id if b else None, str(b.boot_id) if b else None, kind,
             hashlib.sha256(raw).hexdigest(), raw, received, detail))

    @staticmethod
    def count(c,device,name,value=None):
        c.execute('''INSERT INTO driving_ingest_stats VALUES(?,?,1,?) ON CONFLICT(device_id,name)
            DO UPDATE SET count=count+1,last_value=excluded.last_value''',(device,name,value))

    @staticmethod
    def sequence(c,b):
        key=(b.device_id,str(b.boot_id));seq=b.batch_sequence
        stream=c.execute('SELECT * FROM driving_streams WHERE device_id=? AND boot_id=?',key).fetchone()
        if not stream:
            c.execute('INSERT INTO driving_streams VALUES(?,?,?,?,0)',(*key,str(seq),str(seq)))
            return
        low,high=int(stream['first_sequence']),int(stream['last_sequence'])
        def gap(a,z):
            if a<=z:c.execute('INSERT INTO driving_sequence_gaps VALUES(?,?,?,?)',(*key,f'{a:020d}',f'{z:020d}'))
        if seq>high:gap(high+1,seq-1)
        elif seq<low:gap(seq+1,low-1)
        else:
            old=c.execute('''SELECT * FROM driving_sequence_gaps WHERE device_id=? AND boot_id=?
                AND start_sequence<=? ORDER BY start_sequence DESC LIMIT 1''',(*key,f'{seq:020d}')).fetchone()
            if old and seq<=int(old['end_sequence']):
                c.execute('DELETE FROM driving_sequence_gaps WHERE device_id=? AND boot_id=? AND start_sequence=?',(*key,old['start_sequence']))
                gap(int(old['start_sequence']),seq-1);gap(seq+1,int(old['end_sequence']))
        c.execute('''UPDATE driving_streams SET first_sequence=?,last_sequence=?,late_arrivals=late_arrivals+?
            WHERE device_id=? AND boot_id=?''',(str(min(low,seq)),str(max(high,seq)),int(seq<high),*key))

    def ingest(self, raw, topic=None, received_at_ms=None):
        from backend.core.deprecation import warn_once
        warn_once('driving_v1_ingest', 'DrivingEventBatch on driving/events; firmware >= Driving v3 publishes maneuvers')
        started=time.monotonic()
        received = time.time_ns()//1000000 if received_at_ms is None else received_at_ms
        s = self.storage
        try:
            b = validate(raw, topic)
        except IngestionError as exc:
            if isinstance(raw, bytes) and len(raw)<=1100:
                try: observed = pb.DrivingEventBatch.FromString(raw)
                except Exception: observed = None
                with s._lock, s.connection:
                    self.diagnostic(s.connection, raw, observed, exc.code, str(exc), received)
                    self.count(s.connection,observed.device_id if observed else '', 'invalid')
            raise
        key = (b.device_id, str(b.boot_id), str(b.acquisition_session), str(b.event_id))
        identity = json.dumps([*key, b.revision, b.chunk_index] if b.event_id else
                              [b.device_id, str(b.boot_id), 'health', str(b.batch_sequence)])
        digest = hashlib.sha256(raw).hexdigest()
        with s._lock, s.connection:
            c = s.connection
            prior = c.execute('''SELECT digest FROM driving_packets WHERE identity=? OR
                (device_id=? AND boot_id=? AND batch_sequence=?)''',
                (identity,b.device_id,str(b.boot_id),str(b.batch_sequence))).fetchall()
            status = 'accepted'
            if prior:
                status = 'duplicate' if all(p[0]==digest for p in prior) else 'conflict'
                self.diagnostic(c, raw, b, status, identity, received)
                if status=='conflict' and b.event_id and c.execute('''SELECT 1 FROM driving_packets
                    WHERE device_id=? AND boot_id=? AND session=? AND event_id=? LIMIT 1''',key).fetchone():
                    self.reassemble(c, key, received)
            else:
                c.execute('''INSERT INTO driving_packets
                    (device_id,boot_id,session,event_id,revision,chunk_index,chunk_count,batch_sequence,
                    identity,payload,digest,received_at_ms,persisted_at_ms,detector_version,
                    configuration_hash,signal_profile) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)''',
                    (*key,b.revision,b.chunk_index,b.chunk_count,str(b.batch_sequence),identity,
                     raw,digest,received,time.time_ns()//1000000,b.detector_version,
                     str(b.configuration_hash),b.signal_profile))
                packet_id = c.execute('SELECT last_insert_rowid()').fetchone()[0]
                self.sequence(c,b)
                c.execute('INSERT INTO driving_evidence VALUES(?,?,?)',
                    (packet_id,json.dumps([as_json(v) for v in b.context]),
                     json.dumps([as_json(v) for v in b.source_frames])))
                if b.event_id:
                    self.reassemble(c, key, received)
            result = {'status':status, 'device_id':b.device_id, 'boot_id':str(b.boot_id),
                'event_id':str(b.event_id), 'sequence_number':str(b.batch_sequence),
                'trip_number':None, 'stream':'driving_v1'}
            self.count(c,b.device_id,status,(time.monotonic()-started)*1000)
        return result, b

    def reassemble(self, c, key, now):
        rows = c.execute('''SELECT * FROM driving_packets WHERE device_id=? AND boot_id=?
            AND session=? AND event_id=? ORDER BY revision DESC,chunk_index''',key).fetchall()
        # A higher orphan revision cannot erase the useful lower-revision summary.
        summaries = [r for r in rows if r['chunk_index']==0]
        rev = summaries[0]['revision'] if summaries else rows[0]['revision']
        parts = [pb.DrivingEventBatch.FromString(r['payload']) for r in rows if r['revision']==rev]
        first = parts[0]
        summary = next((p for p in parts if p.chunk_index==0), None)
        coherent = all((p.chunk_count,p.detector_version,p.configuration_hash,p.signal_profile)==
            (first.chunk_count,first.detector_version,first.configuration_hash,first.signal_profile)
            for p in parts)
        transport = coherent and len(parts)==first.chunk_count
        event = summary.event if summary else None
        contexts = sum(len(p.context) for p in parts)
        frames = sum(len(p.source_frames) for p in parts)
        counts = bool(event and contexts==event.expected_context_samples and frames==event.expected_source_frames)
        context_keys={(s.sample_us,s.acquisition_sequence) for p in parts for s in p.context}
        frame_keys={(f.acquisition_sequence,f.can_id) for p in parts for f in p.source_frames}
        evidence_unique=len(context_keys)==contexts and len(frame_keys)==frames
        counts=counts and evidence_unique
        capture_reasons=event.reasons if event else 0
        for p in parts:
            for sample in p.context:capture_reasons |= sample.reasons
        capture = bool(transport and counts and (contexts or frames) and not capture_reasons & CAPTURE_BAD)
        supported = first.detector_version in SUPPORTED_DETECTORS and first.signal_profile==PROFILE
        conflicted=any(c.execute("SELECT 1 FROM driving_diagnostics WHERE kind='conflict' AND detail=? LIMIT 1",
            (r['identity'],)).fetchone() for r in rows)
        usable = bool(event and coherent and not conflicted and supported and rev==2 and not event.reasons & (1|2|4|8|16|256|512|1024))
        raw_valid = all(f.dlc==len(f.data) and f.dlc<=8 and not f.flags for p in parts for f in p.source_frames)
        # Compatible historical detector executor is not bundled with this backend.
        replay = False
        reason = [name for bit,name in REASONS.items() if event and event.reasons & bit]
        if not transport or not counts: reason.append('REASSEMBLY_INCOMPLETE')
        if not coherent: reason.append('METADATA_CONFLICT')
        if conflicted: reason.append('CONFLICTING_PAYLOAD')
        if not supported: reason.append('UNSUPPORTED_PROFILE_OR_DETECTOR')
        result = {'identity':dict(zip(('device_id','boot_id','acquisition_session','event_id'),key)),
            'revision':rev,'event':as_json(event) if event else None,
            'detector_version':first.detector_version,'signal_profile':first.signal_profile,
            'configuration_hash':str(first.configuration_hash),
            'expected_chunks':first.chunk_count,'received_chunks':len(parts),
            'missing_chunks':[i for i in range(first.chunk_count) if i not in {p.chunk_index for p in parts}],
            'context_samples':contexts,'source_frames':frames,'transport_complete':transport,
            'capture_complete':capture,'evidence_complete':capture,'replay_possible':replay,
            'raw_replay_evidence_available':bool(capture and frames and raw_valid),
            'replay_limitation':'compatible versioned firmware detector executor required',
            'analytics_usable':usable,'reasons':reason,
            'status':'complete' if capture else 'pending' if now-min(r['received_at_ms'] for r in rows)<self.timeout_ms else 'incomplete',
            'time_uncertainty':'device UTC reference' if first.utc_valid else 'boot monotonic only',
            'utc_start_us':str(utc_us(first,event.start_us)) if event and first.utc_valid else None,
            'utc_end_us':str(utc_us(first,event.end_us)) if event and first.utc_valid else None}
        c.execute('''INSERT INTO driving_events(device_id,boot_id,session,event_id,revision,
            event_type,severity,start_us,end_us,utc_start_us,utc_end_us,projection,updated_at_ms)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(device_id,boot_id,session,event_id)
            DO UPDATE SET revision=excluded.revision,event_type=excluded.event_type,
            severity=excluded.severity,start_us=excluded.start_us,end_us=excluded.end_us,
            utc_start_us=excluded.utc_start_us,utc_end_us=excluded.utc_end_us,
            projection=excluded.projection,updated_at_ms=excluded.updated_at_ms''',
            (*key,rev,event.type if event else None,event.severity if event else None,
             str(event.start_us) if event else None,str(event.end_us) if event else None,
             result['utc_start_us'],result['utc_end_us'],json.dumps(result),now))
        from backend.driving.driving_events_v2 import record_change
        record_change(c, key, now)

    def cleanup(self, now=None, limit=100):
        now = time.time_ns()//1000000 if now is None else now
        s = self.storage
        with s._lock, s.connection:
            c = s.connection
            rows = c.execute('''SELECT device_id,boot_id,session,event_id FROM driving_events
                WHERE updated_at_ms<? AND json_extract(projection,'$.status')='pending' LIMIT ?''',
                (now-self.timeout_ms,limit)).fetchall()
            for row in rows: self.reassemble(c,tuple(row),now)
            # Keep orphan payloads too: late summaries must still reconstruct them.
            # Expiry changes assembly status, never deletes received event evidence.
            c.execute('''DELETE FROM driving_diagnostics WHERE id IN
                (SELECT id FROM driving_diagnostics WHERE kind='duplicate' AND received_at_ms<? LIMIT ?)''',
                (now-self.diagnostic_retention_ms,limit))
            c.execute('''DELETE FROM driving_jobs WHERE id IN (SELECT id FROM driving_jobs
                WHERE status IN ('done','failed') AND finished_at_ms<? LIMIT ?)''',
                (now-self.diagnostic_retention_ms,limit))

    def list(self, device, limit=100, offset=0, event_type=None, severity=None, boot=None):
        if not 1<=limit<=500 or not 0<=offset<=1000000:
            raise ValueError('limit 1..500 and offset 0..1000000 required')
        where,params = ['device_id=?'],[device]
        for col,value in [('event_type',event_type),('severity',severity),('boot_id',boot)]:
            if value is not None:
                where.append(col+'=?');params.append(value)
        with self.storage.reader() as c:
            rows = c.execute('SELECT id,projection FROM driving_events WHERE '+
                ' AND '.join(where)+' ORDER BY id DESC LIMIT ? OFFSET ?',(*params,limit,offset)).fetchall()
            return [dict(id=r['id'],**json.loads(r['projection'])) for r in rows]

    def detail(self, device, event_pk, evidence=False, limit=100, offset=0):
        if not 1<=limit<=200 or not 0<=offset<=1000000: raise ValueError('invalid evidence pagination')
        with self.storage.reader() as c:
            row=c.execute('SELECT * FROM driving_events WHERE id=? AND device_id=?',(event_pk,device)).fetchone()
            if not row: return None
            result=dict(id=row['id'],**json.loads(row['projection']))
            from backend.driving.driving_events_v2 import normalize
            result=normalize(c,row)
            if evidence:
                packets=c.execute('''SELECT p.* FROM driving_packets p WHERE device_id=? AND boot_id=?
                    AND session=? AND event_id=? ORDER BY revision DESC,chunk_index LIMIT ? OFFSET ?''',
                    (device,row['boot_id'],row['session'],row['event_id'],limit,offset)).fetchall()
                result['packets']=[self.packet_json(r) for r in packets]
                result['signal_metadata']=list(SIGNAL_META.values())
            return result

    @staticmethod
    def packet_json(row):
        b=pb.DrivingEventBatch.FromString(row['payload']);decoded=as_json(b)
        for projected,frame in zip(decoded['source_frames'],b.source_frames):
            projected['data_hex']=frame.data.hex()
            projected['classification']=('standard_data' if not frame.flags and frame.can_id<=0x7ff
                and frame.dlc==len(frame.data)<=8 else 'special_or_rejected_observation')
        samples=list(decoded['context'])
        if 'event' in decoded:
            samples += [decoded['event'][name] for name in ('before','after') if name in decoded['event']]
            samples += [{'values':decoded['event'].get('peak_values',[])}]
        for sample in samples:
            for value in sample['values']:
                meta=SIGNAL_META[value['signal']]
                value['signal_profile']=b.signal_profile
                value['unit']=meta['unit'] if b.signal_profile==PROFILE else None
                value['validity']=('unsupported_profile' if b.signal_profile!=PROFILE else 'candidate'
                    if meta['candidate'] or value['quality']==2 else
                    {0:'missing',1:'valid',3:'invalid',4:'stale',5:'discontinuous'}.get(value['quality'],'unsupported'))
        return {'id':row['id'],'revision':row['revision'],'chunk_index':row['chunk_index'],
            'sha256':row['digest'],'raw_hex':row['payload'].hex(),'received_at_ms':row['received_at_ms'],
            'persisted_at_ms':row['persisted_at_ms'],'decoded':decoded}

    def health(self, device, boot=None, gap_limit=100, gap_offset=0):
        if gap_limit is not None and not 1<=gap_limit<=10000: raise ValueError('invalid gap limit')
        if gap_offset<0: raise ValueError('invalid gap offset')
        with self.storage.reader() as c:
            counts={r[0]:r[1] for r in c.execute('SELECT kind,COUNT(*) FROM driving_diagnostics WHERE device_id=? GROUP BY kind',(device,))}
            n=c.execute('SELECT COUNT(*) FROM driving_packets WHERE device_id=?',(device,)).fetchone()[0]
            stats={r['name']:{'count':r['count'],'last_processing_ms':r['last_value']} for r in
                c.execute('SELECT * FROM driving_ingest_stats WHERE device_id=?',(device,))}
            events=c.execute('''SELECT COUNT(*),SUM(NOT json_extract(projection,'$.transport_complete')),
                SUM(NOT json_extract(projection,'$.analytics_usable')) FROM driving_events WHERE device_id=?''',(device,)).fetchone()
            scope='device_id=?'+(' AND boot_id=?' if boot is not None else '')
            params=(device,str(boot)) if boot is not None else (device,)
            gap_total=c.execute('SELECT COUNT(*) FROM driving_sequence_gaps WHERE '+scope,params).fetchone()[0]
            gaps=[{'boot_id':r['boot_id'],'from':str(int(r['start_sequence'])),'to':str(int(r['end_sequence']))}
                for r in c.execute('SELECT * FROM driving_sequence_gaps WHERE '+scope+
                    ' ORDER BY boot_id,start_sequence LIMIT ? OFFSET ?',(*params,gap_limit if gap_limit is not None else -1,gap_offset))]
            streams=[dict(r) for r in c.execute('SELECT * FROM driving_streams WHERE device_id=? LIMIT 100',(device,))]
            return {'persisted_packets':n,'events':events[0],'missing_chunks_events':events[1] or 0,
                'ingestion':stats,
                'streams':streams,'initial_prefix_coverage':'unknown before first received sequence',
                'unusable_events':events[2] or 0,'diagnostics':counts,'sequence_gaps':gaps,
                'sequence_gaps_total':gap_total,'sequence_gaps_truncated':gap_offset+len(gaps)<gap_total,
                'sequence_gap_semantics':'unobserved sequence values; not proven MQTT message loss',
                'delivery_coverage':None,'coverage_reason':'QoS0 cannot prove absence of entirely lost events'}
