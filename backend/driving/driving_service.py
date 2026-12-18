"""Physical journeys, background analytics jobs and bounded API projections."""
import json
import dataclasses
import math
import threading
import time
from collections import Counter
from collections import OrderedDict
from backend.driving.driving_contract import pb, PROFILE, SUPPORTED_DETECTORS
from backend.driving.driving_analytics import (DriveScoreEngine, FuelEnergyService, metrics,
    insights, route_similarity, ScoreConfiguration)


# Engine-off with ignition on (Start&Stop, traffic light) must not end a journey before this.
STOP_CLOSE_US=900000000
# ECU-reported ignition (0x348): 0 = off, -1 = on. Fresh samples only, as in backfill.
IGNITION_SQL='''(SELECT d.value FROM dbc_samples d WHERE d.message_id=o.message_id AND d.quality=1 AND d.age_ms<2000
    AND d.definition_id=(SELECT id FROM dbc_signal_definitions WHERE can_id=840 AND signal_name='P372_T15_st'))'''


# While data keeps arriving a device gets one analytics job per interval; a sample that changes a trip state skips the wait.
JOB_INTERVAL_S=30


def now_ms(): return time.time_ns()//1000000


class DrivingAnalyticsService:
    def __init__(self, storage, reassembly, score_config=None):
        self.storage=storage; self.reassembly=reassembly
        self._stop=threading.Event(); self._wake=threading.Event()
        self._thread=None; self._thread_lock=threading.Lock()
        self.engine=DriveScoreEngine(ScoreConfiguration(**score_config) if score_config else None)
        model=json.dumps(dataclasses.asdict(self.engine.config),sort_keys=True)
        with storage._lock,storage.connection:
            old=storage.connection.execute('SELECT configuration FROM driving_models WHERE version=?',(self.engine.config.version,)).fetchone()
            if old and old[0]!=model:raise ValueError('changed score parameters require a new model version')
            if not old:storage.connection.execute('INSERT INTO driving_models VALUES(?,?)',(self.engine.config.version,model))
        self.enabled=False
        self._last_notification=OrderedDict()
        self._dirty_devices=OrderedDict()
        self.job_backpressure=0
        self._notification_generation=0
        self.worker_error=None
        self.worker_failures=0
        self.on_refresh=None        # called as soon as trip states are up to date (set by the service: system notifications)
        self._edges=OrderedDict()   # device -> [boot, samples with engine or movement, uptime_us the stop began]
        self._urgent=OrderedDict()  # devices whose trip state is about to change: refreshed ahead of any recalculation

    def start(self):
        with self._thread_lock:
            if self._thread and self._thread.is_alive(): return
            self.enabled=True; self._stop.clear()
            with self.storage._lock, self.storage.connection:
                self.storage.connection.execute("UPDATE driving_jobs SET status='queued' WHERE status='running'")
            self._thread=threading.Thread(target=self._work,name='driving-analytics',daemon=True)
            self._thread.start()

    def close(self):
        self.enabled=False; self._stop.set(); self._wake.set()
        if self._thread: self._thread.join(timeout=15)
        if self._thread and self._thread.is_alive():
            raise RuntimeError('driving analytics still active; storage must remain open')

    def submit(self, device, trip_id=None):
        if not isinstance(device,str) or not 3<=len(device)<=31: raise ValueError('invalid device')
        with self.storage._lock, self.storage.connection:
            c=self.storage.connection
            if trip_id is not None and not c.execute('SELECT 1 FROM physical_trips WHERE id=? AND device_id=?',(trip_id,device)).fetchone():
                raise ValueError('unknown physical trip')
            old=c.execute("SELECT id FROM driving_jobs WHERE device_id=? AND trip_id IS ? AND status='queued'",(device,trip_id)).fetchone()
            if old: return old[0]
            if c.execute("SELECT COUNT(*) FROM driving_jobs WHERE status IN ('queued','running')").fetchone()[0]>=128:
                raise ValueError('analytics queue is full (128 jobs)')
            cursor=c.execute('''INSERT INTO driving_jobs(device_id,trip_id,status,created_at_ms)
                VALUES(?,?,'queued',?)''',(device,trip_id,now_ms()))
            job=cursor.lastrowid
        self._wake.set()
        return job

    def observe(self, envelope, decoded):
        """True on the sample that changes a trip state, with the same criteria as `sessionize`: the second one with engine
        running or car moving (IN_PROGRESS), then ignition off or the end of a 15 min stop (COMPLETED)."""
        values={m.signal_id:m.value for m in decoded.semantic_measurements if m.quality==1 and m.age_ms<2000}
        speed,rpm=values.get(2),values.get(1)
        ignition=next((m.value for m in decoded.measurements if m.can_id==840 and m.signal_name=='P372_T15_st'
            and m.quality==1 and m.age_ms<2000),None)
        moving=speed is not None and speed>1
        t=envelope.uptime_ms*1000
        with self._thread_lock:
            edge=self._edges.get(envelope.device_id)
            if edge is None or edge[0]!=envelope.boot_id:
                edge=self._edges[envelope.device_id]=[envelope.boot_id,0,None]
                while len(self._edges)>128:self._edges.popitem(last=False)
            if ignition==0 and not moving:
                changed=edge[1]>0;edge[1:]=[0,None]
                return changed
            if moving or (rpm is not None and rpm>0):
                edge[1]=min(edge[1]+1,3);edge[2]=None
                return edge[1]==2
            if rpm!=0 or speed is None or not edge[1]:
                edge[2]=None
                return False
            if edge[2] is None:edge[2]=t
            if t-edge[2]<STOP_CLOSE_US:return False
            edge[1:]=[0,None]
            return True

    def notify(self, device, urgent=False):
        if not self.enabled:return
        with self._thread_lock:
            if urgent:
                self._last_notification.pop(device,None)
                self._urgent[device]=True
                while len(self._urgent)>128:self._urgent.popitem(last=False)
            self._notification_generation+=1
            self._dirty_devices[device]=self._notification_generation
            self._dirty_devices.move_to_end(device)
            while len(self._dirty_devices)>128:
                self._dirty_devices.popitem(last=False);self.job_backpressure+=1
        self._schedule_dirty()
        if urgent:self._wake.set()  # also when a job was already queued

    def _schedule_dirty(self):
        with self._thread_lock:
            due=[(device,generation) for device,generation in self._dirty_devices.items()
                if time.monotonic()-self._last_notification.get(device,float('-inf'))>=JOB_INTERVAL_S]
        for device,generation in due:
            try:self.submit(device)
            except ValueError:
                self.job_backpressure+=1
                continue
            with self._thread_lock:
                self._last_notification[device]=time.monotonic()
                self._last_notification.move_to_end(device)
                while len(self._last_notification)>128:self._last_notification.popitem(last=False)
                if self._dirty_devices.get(device)==generation:self._dirty_devices.pop(device,None)

    def _work(self):
        while not self._stop.is_set():
            self._wake.wait(2);self._wake.clear()
            try:
                self.run_next()
                self._schedule_dirty()
                self.reassembly.cleanup()
                if getattr(self,'extra_cleanup',None):self.extra_cleanup()
                self.worker_error=None
            except Exception as exc:
                # A per-job failure is persisted by run_next. Keep the worker available.
                self.worker_error=type(exc).__name__
                self.worker_failures+=1

    def refresh(self,device):
        """Trip boundaries and states only, which is what the notifications read; the analytics of the trips come after."""
        with self._thread_lock:self._urgent.pop(device,None)
        self.backfill(device)
        self.sessionize(device)
        if self.on_refresh:self.on_refresh()

    def _refresh_urgent(self):
        """Called between two trips of a long recalculation, on the same thread: a state change does not wait for its end."""
        while not self._stop.is_set():
            with self._thread_lock:device=next(iter(self._urgent),None)
            if device is None:return
            self.refresh(device)

    def run_next(self):
        with self.storage._lock, self.storage.connection:
            c=self.storage.connection
            row=c.execute("SELECT * FROM driving_jobs WHERE status='queued' ORDER BY id LIMIT 1").fetchone()
            if not row: return False
            c.execute("UPDATE driving_jobs SET status='running' WHERE id=?",(row['id'],))
        try:
            self.refresh(row['device_id'])
            offset=0
            while not self._stop.is_set():
                trips=self.trips(row['device_id'],100,offset,ascending=True)
                for trip in trips:
                    self._refresh_urgent()
                    if row['trip_id'] is None or trip['id']==row['trip_id']:
                        self.calculate(row['device_id'],trip['id'])
                if len(trips)<100:break
                offset+=len(trips)
            with self.storage._lock,self.storage.connection:
                self.storage.connection.execute('UPDATE driving_jobs SET status=?,finished_at_ms=? WHERE id=?',
                    ('queued' if self._stop.is_set() else 'done',None if self._stop.is_set() else now_ms(),row['id']))
        except Exception as exc:
            with self.storage._lock,self.storage.connection:
                self.storage.connection.execute("UPDATE driving_jobs SET status='failed',finished_at_ms=?,error=? WHERE id=?",(now_ms(),type(exc).__name__+': '+str(exc)[:300],row['id']))
            raise
        return True

    def backfill(self,device):
        from backend.ingest.decoder import parse_wire_envelope
        cursor=0
        while not self._stop.is_set():
            with self.storage._lock:
                rows=self.storage.connection.execute('''SELECT m.* FROM messages m
                    LEFT JOIN driving_trip_observations o ON o.message_id=m.id
                    WHERE m.device_id=? AND m.id>? AND o.message_id IS NULL ORDER BY m.id LIMIT 250''',(device,cursor)).fetchall()
            if not rows: break
            for r in rows:
                e=parse_wire_envelope(r['raw_payload'])
                with self.storage._lock:
                    measures=self.storage.connection.execute('SELECT signal_id,value,quality,age_ms FROM measurements WHERE message_id=?',(r['id'],)).fetchall()
                    wheel=self.storage.connection.execute('''SELECT value FROM dbc_measurements
                        WHERE message_id=? AND can_id=909 AND signal_name='DISTANCE_ROUES' AND unit='m'
                        AND quality=1 AND age_ms<2000''',(r['id'],)).fetchone()
                values={m['signal_id']:m['value'] for m in measures if m['quality']==1 and m['age_ms']<2000}
                gps=e.gps if e.HasField('gps') else None
                valid=bool(gps and gps.fix_valid and not gps.stale and gps.age_ms<=3000)
                acquired=e.uptime_ms*1000
                with self.storage._lock,self.storage.connection:
                    self.storage.connection.execute('''INSERT OR IGNORE INTO driving_trip_observations
                        VALUES(?,?,?,?,?,?,?,?,?,?,?,?)''',
                        (r['id'],device,str(e.boot_id),r['trip_number'],str(acquired),
                         str(e.utc_timestamp_ms*1000) if e.utc_valid else None,
                         values.get(2),values.get(1),wheel[0] if wheel else None,
                         gps.longitude if valid else None,gps.latitude if valid else None,
                         str(acquired-gps.age_ms*1000) if valid else None))
                cursor=r['id']

    def observations(self, device, boot):
        """Keyset pages release SQLite between batches; uint64 ordering stays exact."""
        cursor=None
        while not self._stop.is_set():
            with self.storage.reader() as c:
                where='' if cursor is None else ' AND (length(acquired_us)>? OR (length(acquired_us)=? AND acquired_us>?))'
                params=[device,boot]
                if cursor is not None: params.extend((len(cursor),len(cursor),cursor))
                rows=c.execute('SELECT o.*,'+IGNITION_SQL+' AS ignition FROM driving_trip_observations o WHERE device_id=? AND boot_id=?'+where+
                    ' ORDER BY length(acquired_us),acquired_us LIMIT 250',params).fetchall()
            if not rows: return
            yield from rows
            cursor=rows[-1]['acquired_us']

    def sessionize(self,device):
        """Ignition off, or 15 min of observed stop, closes a journey; gaps leave it partial.

        Boot/session identities never define physical boundaries. Valid UTC and
        movement continuity can bridge a reboot; manual boundaries take priority.
        COMPLETED journeys are final: rerunning never reopens or merges them.
        Detection runs outside write transactions, one segment is saved at a time.
        """
        with self.storage._lock:
            boots=[r[0] for r in self.storage.connection.execute('''SELECT boot_id FROM driving_trip_observations
                WHERE device_id=? GROUP BY boot_id ORDER BY MIN(message_id)''',(device,))]
        previous=None
        for boot in boots:
            with self.storage._lock:
                manual=[dict(r) for r in self.storage.connection.execute('''SELECT * FROM physical_trip_segments
                    WHERE device_id=? AND boot_id=? AND origin='manual' ''',(device,boot))]
                final=[(int(r[0]),int(r[1])) for r in self.storage.connection.execute('''SELECT s.start_us,s.end_us
                    FROM physical_trip_segments s JOIN physical_trips t ON t.id=s.trip_id
                    WHERE s.device_id=? AND s.boot_id=? AND s.origin='automatic' AND t.state='COMPLETED' ''',(device,boot))]
            current=None;stop_at=None;last=None;used=set();closed=False
            for row in self.observations(device,boot):
                t=int(row['acquired_us'])
                moving=row['speed'] is not None and row['speed']>1
                running=row['rpm'] is not None and row['rpm']>0
                stopped=row['rpm']==0 and row['speed'] is not None and row['speed']<=1
                if any(int(s['start_us'])<=t<=int(s['end_us']) for s in manual):
                    if current: previous=self._save_segment(device,boot,current,previous,used)
                    current=None;stop_at=None;last=None
                    continue
                if any(a<=t<=b for a,b in final):
                    if current: self._save_segment(device,boot,current,previous,used)
                    current=None;stop_at=None;last=None;closed=True;previous=None
                    continue
                if row['ignition']==0 and not moving:
                    # Also covers key-on before cranking: no activity, no journey.
                    if current and current['activity']:
                        current['end']=t;current['last_utc']=int(row['utc_us']) if row['utc_us'] else None
                        current['last_moving']=False;current['state']='COMPLETED'
                        previous=self._save_segment(device,boot,current,previous,used)
                    current=None;stop_at=None;last=None;closed=True
                    continue
                if current is None:
                    if closed and not moving and not running: continue
                    current={'start':t,'end':t,'first_utc':int(row['utc_us']) if row['utc_us'] else None,
                        'last_utc':None,'first_moving':moving,'last_moving':moving,
                        'legacy_trip_number':row['legacy_trip_number'], 'state':'UNKNOWN',
                        'partial':not (stopped and t==0),'activity':0}
                    closed=False
                if last and t-int(last['acquired_us'])>5000000:
                    current['partial']=True
                    # A gap cannot count toward the observed engine-off debounce.
                    stop_at=None
                current['end']=t;current['last_utc']=int(row['utc_us']) if row['utc_us'] else None
                current['last_moving']=moving
                if stopped:
                    if stop_at is None:stop_at=t
                    current['state']='STOP_CANDIDATE'
                else:
                    stop_at=None
                    if moving or running:current['activity']+=1
                    current['state']=('IN_PROGRESS' if current['activity']>1 else 'START_CANDIDATE') if moving or running else 'PARTIAL'
                if stop_at is not None and t-stop_at>=STOP_CLOSE_US:
                    # The wait is not driving: the journey ended when the stop began.
                    current['end']=stop_at;current['state']='COMPLETED'
                    previous=self._save_segment(device,boot,current,previous,used)
                    current=None;stop_at=None;closed=True
                last=row
            if current:previous=self._save_segment(device,boot,current,previous,used)

    def _save_segment(self,device,boot,candidate,previous,used):
        a,b=candidate['start'],candidate['end']
        with self.storage._lock,self.storage.connection:
            c=self.storage.connection
            existing=next((r for r in c.execute('''SELECT * FROM physical_trip_segments
                WHERE device_id=? AND boot_id=? AND origin='automatic' ORDER BY id''',(device,boot))
                if r['id'] not in used and max(a,int(r['start_us']))<=min(b,int(r['end_us']))),None)
            continuous=bool(previous and previous['boot']!=boot and previous['trip_id'] and
                candidate['first_utc'] is not None and previous['last_utc'] is not None and
                0<=candidate['first_utc']-previous['last_utc']<=120000000 and
                previous['last_moving'] and candidate['first_moving'])
            if existing:
                trip=existing['trip_id'];segment=existing['id']
                if (existing['start_us'],existing['end_us'])!=(str(a),str(b)):
                    c.execute('UPDATE physical_trip_segments SET start_us=?,end_us=? WHERE id=?',(str(a),str(b),segment))
                    c.execute('UPDATE physical_trips SET boundary_version=boundary_version+1 WHERE id=?',(trip,))
            else:
                trip=previous['trip_id'] if continuous else c.execute('''INSERT INTO physical_trips
                    (device_id,state,capture_status,created_at_ms) VALUES(?,'UNKNOWN','partial',?)''',(device,now_ms())).lastrowid
                segment=c.execute('''INSERT INTO physical_trip_segments(trip_id,device_id,boot_id,start_us,end_us,
                    legacy_trip_number,origin) VALUES(?,?,?,?,?,?,'automatic')''',
                    (trip,device,boot,str(a),str(b),candidate['legacy_trip_number'])).lastrowid
            used.add(segment)
            c.execute('UPDATE physical_trips SET state=?,capture_status=? WHERE id=?',
                (candidate['state'],'partial' if candidate['partial'] else 'observed',trip))
        return {'trip_id':trip,'boot':boot,'last_utc':candidate['last_utc'],'last_moving':candidate['last_moving']}

    def trips(self,device,limit=100,offset=0,ascending=False):
        if not 1<=limit<=500 or not 0<=offset<=1000000: raise ValueError('invalid trip pagination')
        with self.storage.reader() as c:
            rows=c.execute('''SELECT * FROM physical_trips WHERE device_id=?
                AND NOT EXISTS(SELECT 1 FROM physical_trip_merges WHERE source_trip_id=physical_trips.id)
                AND NOT EXISTS(SELECT 1 FROM physical_trip_management WHERE trip_id=physical_trips.id AND status='removed')
                ORDER BY id '''+('ASC' if ascending else 'DESC')+' LIMIT ? OFFSET ?',(device,limit,offset)).fetchall()
            result=[]
            for r in rows:
                segments=[dict(v) for v in c.execute('SELECT * FROM physical_trip_segments WHERE trip_id=? ORDER BY id',(r['id'],))]
                result.append(dict(r,segments=segments))
            return result

    def correct(self,device,trip_id,data):
        segments=data.get('segments')
        state=data.get('state','PARTIAL')
        if state not in ('UNKNOWN','START_CANDIDATE','IN_PROGRESS','STOP_CANDIDATE','COMPLETED','PARTIAL'):
            raise ValueError('invalid physical trip state')
        if not isinstance(segments,list) or not 1<=len(segments)<=100: raise ValueError('1..100 segments required')
        parsed=[]
        for s in segments:
            for key in ('boot_id','start_us','end_us'):
                if isinstance(s[key],bool) or not isinstance(s[key],(str,int)):
                    raise ValueError('uint64 boundaries require decimal strings or exact integers')
            boot=str(int(s['boot_id']));a=int(s['start_us']);b=int(s['end_us'])
            if not boot.isdecimal() or not 0<int(boot)<2**64 or not 0<=a<=b<2**64:
                raise ValueError('invalid segment bounds')
            if any(boot==bb and max(a,aa)<=min(b,zz) for bb,aa,zz in parsed): raise ValueError('segments overlap')
            parsed.append((boot,a,b))
        with self.storage._lock,self.storage.connection:
            c=self.storage.connection
            if not c.execute('SELECT 1 FROM physical_trips WHERE device_id=? AND id=?',(device,trip_id)).fetchone():
                raise ValueError('unknown physical trip')
            for boot,a,b in parsed:
                for r in c.execute('SELECT * FROM physical_trip_segments WHERE device_id=? AND boot_id=? AND trip_id<>?',(device,boot,trip_id)):
                    if max(a,int(r['start_us']))<=min(b,int(r['end_us'])):
                        raise ValueError('boundaries overlap another physical trip; correct it first')
            c.execute('DELETE FROM physical_trip_segments WHERE trip_id=?',(trip_id,))
            for boot,a,b in parsed:
                c.execute('''INSERT INTO physical_trip_segments(trip_id,device_id,boot_id,start_us,end_us,origin)
                    VALUES(?,?,?,?,?,'manual')''',(trip_id,device,boot,str(a),str(b)))
            name=data.get('name')
            if name is not None and (not isinstance(name,str) or len(name)>160): raise ValueError('invalid name')
            c.execute('UPDATE physical_trips SET state=?,name=?,boundary_version=boundary_version+1 WHERE id=?',(state,name,trip_id))
        return {'job_id':self.submit(device,trip_id),'status':'queued'}

    def merge(self,device,target,source):
        """Explicit user continuity decision; preserve old IDs, names and analytical history."""
        if target==source:raise ValueError('two different physical trips required')
        with self.storage._lock,self.storage.connection:
            c=self.storage.connection
            for trip in (target,source):
                if not c.execute('''SELECT 1 FROM physical_trips WHERE id=? AND device_id=? AND NOT EXISTS
                    (SELECT 1 FROM physical_trip_merges WHERE source_trip_id=physical_trips.id)''',(trip,device)).fetchone():
                    raise ValueError('unknown or already merged physical trip')
            c.execute("UPDATE physical_trip_segments SET trip_id=?,origin='manual' WHERE trip_id IN (?,?)",(target,target,source))
            c.execute('INSERT INTO physical_trip_merges VALUES(?,?,?)',(source,target,now_ms()))
            c.execute("UPDATE physical_trips SET boundary_version=boundary_version+1,state='PARTIAL',capture_status='partial' WHERE id IN (?,?)",(target,source))
            c.execute('UPDATE driving_fuel_references SET covers_capture=0 WHERE trip_id IN (?,?)',(target,source))
        return {'job_id':self.submit(device,target),'status':'queued','preserved_source_trip_id':source}

    def calculate(self,device,trip_id):
        source_revision=self.source_revision(device)
        with self.storage._lock:
            c=self.storage.connection
            trip=c.execute('SELECT * FROM physical_trips WHERE device_id=? AND id=?',(device,trip_id)).fetchone()
            if not trip: raise ValueError('unknown physical trip')
            segments=c.execute('SELECT * FROM physical_trip_segments WHERE trip_id=?',(trip_id,)).fetchall()
        events=[];points=[];driving_s=0.;observed_s=0.;span_s=0.;distance=0.;distance_valid=False
        events_truncated=False
        first_utc=None;unknown_clock=False
        rpms=Counter();speeds=Counter(); available=set();total_health=0;good_health=0;event_ids=set()
        for segment in segments:
            start,end=int(segment['start_us']),int(segment['end_us']);span_s+=(end-start)/1e6
            previous=None
            for row in self.observations(device,segment['boot_id']):
                t=int(row['acquired_us'])
                if not start<=t<=end: continue
                if row['utc_us'] is None:unknown_clock=True
                else:first_utc=min(first_utc,int(row['utc_us'])) if first_utc is not None else int(row['utc_us'])
                if row['longitude'] is not None and row['gps_acquired_us'] and len(points)<10000:
                    points.append([row['longitude'],row['latitude'],row['gps_acquired_us']])
                if previous:
                    dt=(t-int(previous['acquired_us']))/1e6
                    if 0<dt<=2 and row['speed'] is not None and previous['speed'] is not None:
                        observed_s+=dt
                        speeds[str(int((row['speed']+previous['speed'])/2//20)*20)]+=dt
                        if max(row['speed'],previous['speed'])>1: driving_s+=dt
                        if row['rpm'] is not None: rpms[str(int(row['rpm']//500)*500)]+=dt
                        if row['wheel_m'] is not None and previous['wheel_m'] is not None:
                            delta=row['wheel_m']-previous['wheel_m']
                            if delta<0 and previous['wheel_m']>5898 and row['wheel_m']<655: delta+=6553.6
                            if 0<=delta<=max(row['speed'],previous['speed'])/3.6*dt+20:
                                distance+=delta/1000;distance_valid=True
                previous=row
            with self.storage._lock:
                c=self.storage.connection
                for row in c.execute('SELECT id,projection,start_us FROM driving_events WHERE device_id=? AND boot_id=?',(device,segment['boot_id'])):
                    projection=json.loads(row['projection'])
                    if row['start_us'] is not None and max(start,int(row['start_us']))<=min(end,int(projection['event']['end_us'])) and row['id'] not in event_ids:
                        if len(events)>=10000:
                            events_truncated=True;break
                        events.append(dict(id=row['id'],**json.loads(row['projection'])));event_ids.add(row['id'])
                for row in c.execute("SELECT payload FROM driving_packets WHERE device_id=? AND boot_id=? AND event_id='0'",(device,segment['boot_id'])):
                    b=pb.DrivingEventBatch.FromString(row[0]);h=b.health
                    # Health itself has no sample timestamp; session_first_observation_us is a lower bound.
                    if b.detector_version not in SUPPORTED_DETECTORS or b.signal_profile!=PROFILE: continue
                    if h.session_first_observation_us>end: continue
                    total_health+=1
                    if not any((h.software_queue_drops,h.controller_overflow_observations,h.event_drops,
                                h.serialization_failures,h.discontinuities,h.freshness_failures)):
                        good_health+=1
                        types={t for t in range(1,24) if h.available_event_mask & (1<<(t-1))}
                        available = types if good_health==1 else available & types
        trip_boots={s['boot_id'] for s in segments}
        gaps=[g for boot in sorted(trip_boots) for g in self.reassembly.health(device,boot,gap_limit=None)['sequence_gaps']]
        if events_truncated: available=set()
        coverage=observed_s/span_s if span_s else None
        evidence_fraction=sum(p['received_chunks']/p['expected_chunks'] for p in events)/len(events) if events else None
        quality=(100*min(1,coverage)*(good_health/total_health)*(evidence_fraction if evidence_fraction is not None else 1)
            if coverage is not None and total_health else None)
        metric,credited=metrics(events,distance if distance_valid else None,driving_s/3600 if observed_s else None,available)
        references=self.fuel_references(device,trip_id)
        fuel=FuelEnergyService().calculate(metric['distance_km'],references)
        score=self.engine.calculate(credited,driving_s/3600,available,quality)
        result={'trip_id':trip_id,'physical_trip':dict(trip),'events':events,
            'metrics':metric,'score':score,'fuel':fuel,'rpm_distribution_seconds':dict(rpms),
            'events_truncated':events_truncated,
            'features':{'version':'driving-features-1',
                'event_rates_per_hour':{str(c['type']):c['rate_per_driving_hour'] for c in metric['categories']},
                'rpm_distribution_seconds':dict(rpms),'observed_seconds':observed_s,
                'speed_distribution_seconds':dict(speeds),
                'span_seconds':span_s,'driving_seconds':driving_s},
            'data_quality':{'telemetry_coverage_percent':100*coverage if coverage is not None else None,
                'event_delivery_coverage_percent':None,'capture_status':trip['capture_status'],
                'available_types':sorted(available),'health_observations':total_health,
                'health_limitation':'health mask is an observed capability, not interval coverage',
                'quality_score':quality,'sequence_gaps':gaps,
                'transport_chunk_fraction':evidence_fraction,
                'quality_scope':'received observations only; total QoS0 delivery coverage unknown',
                'event_evidence_complete':sum(p['capture_complete'] for p in events),
                'time_uncertain':unknown_clock or first_utc is None or any(p['utc_start_us'] is None for p in events)},
            'track':points,'track_truncated':len(points)>=10000,'calculated_at_ms':now_ms(),
            'feature_version':'driving-features-1'}
        result['source_revision']=source_revision
        from backend.driving.driving_score_v2 import evaluate, build_episodes, health_intervals
        result['episodes_v2']=build_episodes(events)
        with self.storage._lock:
            result['data_quality']['health_intervals_v2']=health_intervals(self.storage.connection,device,trip_boots)
        result['score_v2']=evaluate(events, result['episodes_v2'], result['features'], result['data_quality'])
        result['features']['utc_start_us']=str(first_utc) if first_utc is not None else None
        result['features']['route'] = points[::max(1,math.ceil(len(points)/200))]
        result['features']['route_has_gaps']=any(int(b[2])-int(a[2])>5000000 or int(b[2])<int(a[2]) for a,b in zip(points,points[1:]))
        with self.storage._lock:
            history=[json.loads(r[0]) for r in self.storage.connection.execute('''SELECT json_remove(a.result,'$.events','$.track')
                FROM driving_analytics a JOIN physical_trips t ON t.id=a.trip_id WHERE t.device_id=?
                AND t.id<>? AND a.score_version=? ORDER BY t.id DESC LIMIT 20''',(device,trip_id,self.engine.config.version))]
        result['insights']=insights(result,history)
        # Event location is only associated to a fresh observed fix of the SAME boot.
        for event in events:
            event['location']=self.location(device,event)
        with self.storage._lock,self.storage.connection:
            from backend.driving.driving_events_v2 import features
            if features()['score_v2']:
                self.storage.connection.execute('''INSERT INTO driving_v2_runs
                    (trip_id,boundary_version,calculated_at_ms,input_sha256,result) VALUES(?,?,?,?,?)''',
                    (trip_id,trip['boundary_version'],now_ms(),result['score_v2']['input_sha256'],json.dumps(result)))
                from backend.driving.driving_events_v2 import prune_runs
                prune_runs(self.storage.connection,trip_id)
                return result
            self.storage.connection.execute('''INSERT INTO driving_analytics VALUES(?,?,?,?,?)
                ON CONFLICT(trip_id,score_version) DO UPDATE SET boundary_version=excluded.boundary_version,
                calculated_at_ms=excluded.calculated_at_ms,result=excluded.result''',
                (trip_id,self.engine.config.version,trip['boundary_version'],now_ms(),json.dumps(result)))
        return result

    def location(self,device,event):
        e=event['event']
        if not e: return None
        t=int(e['start_us']); boot=event['identity']['boot_id']
        # uptime of telemetry fits signed SQLite; compare in Python for uint64 event clocks.
        with self.storage.reader() as c:
            row=c.execute('''SELECT * FROM driving_trip_observations WHERE device_id=?
                AND boot_id=? AND longitude IS NOT NULL AND (length(gps_acquired_us)<? OR
                    (length(gps_acquired_us)=? AND gps_acquired_us<=?))
                ORDER BY length(gps_acquired_us) DESC,gps_acquired_us DESC LIMIT 1''',
                (device,boot,len(str(t)),len(str(t)),str(t))).fetchone()
        if row and 0<=t-int(row['gps_acquired_us'])<=3000000:
            return {'longitude':row['longitude'],'latitude':row['latitude'],
                'age_us':str(t-int(row['gps_acquired_us'])),'source':'timestamped_telemetry_gnss'}
        return None

    def result(self,device,trip_id,include_events=True,include_track=True,score_version=None):
        removed=[]
        if not include_events:removed.append("'$.events'")
        if not include_track:removed.append("'$.track'")
        projection='json_remove(a.result,'+','.join(removed)+')' if removed else 'a.result'
        with self.storage.reader() as c:
            from backend.driving.driving_events_v2 import features
            if score_version is None and features()['score_v2']:
                row=c.execute('''SELECT a.boundary_version,'''+projection+''' AS result,t.boundary_version AS current_boundary
                    FROM driving_v2_runs a JOIN physical_trips t ON t.id=a.trip_id
                    WHERE t.device_id=? AND a.trip_id=? ORDER BY a.id DESC LIMIT 1''',(device,trip_id)).fetchone()
                if row:
                    result=json.loads(row['result']);result['stale']=(row['boundary_version']!=row['current_boundary'] or result.get('source_revision')!=self.source_revision(device))
                    return result
            row=c.execute('''SELECT a.boundary_version,'''+projection+''' AS result,t.boundary_version AS current_boundary
                FROM driving_analytics a JOIN physical_trips t ON t.id=a.trip_id
                WHERE t.device_id=? AND a.trip_id=? AND a.score_version=?''',
                (device,trip_id,score_version or self.engine.config.version)).fetchone()
            if not row: return None
            result=json.loads(row['result']);result['stale']=(row['boundary_version']!=row['current_boundary'] or
                result.get('source_revision')!=self.source_revision(device))
            return result

    def source_revision(self,device):
        with self.storage.reader() as c:
            return [c.execute('SELECT COALESCE(MAX(id),0) FROM '+table+' WHERE device_id=?',(device,)).fetchone()[0]
                for table in ('messages','driving_packets','driving_diagnostics')]

    def fuel_references(self,device,trip):
        with self.storage.reader() as c:
            return [dict(r) for r in c.execute('''SELECT f.* FROM driving_fuel_references f
                JOIN physical_trips t ON t.id=f.trip_id WHERE t.device_id=? AND t.id=? ORDER BY f.id''',(device,trip))]

    def add_fuel(self,device,trip,data):
        distance=float(data['distance_km']);rate=float(data['consumption_l100km'])
        fuel=data.get('fuel_l');fuel=float(fuel) if fuel is not None else None
        if not all(math.isfinite(v) and v>0 for v in (distance,rate)) or (fuel is not None and (not math.isfinite(fuel) or fuel<0)):
            raise ValueError('invalid fuel reference')
        if not isinstance(data.get('covers_capture'),bool): raise ValueError('covers_capture must be explicit boolean')
        source=data.get('source','MyPeugeot')
        if not isinstance(source,str) or not 1<=len(source)<=160: raise ValueError('invalid reference source')
        with self.storage._lock,self.storage.connection:
            c=self.storage.connection
            if not c.execute('SELECT 1 FROM physical_trips WHERE device_id=? AND id=?',(device,trip)).fetchone(): raise ValueError('unknown trip')
            c.execute('''INSERT INTO driving_fuel_references(trip_id,provenance,distance_km,
                consumption_l100km,fuel_l,covers_capture,source,created_at_ms) VALUES(?,'externally_reported',?,?,?,?,?,?)''',
                (trip,distance,rate,fuel,int(data['covers_capture']),source,now_ms()))
        return {'status':'accepted','job_id':self.submit(device,trip)}

    def history(self,device,limit=100,offset=0,score_version=None):
        if not 1<=limit<=100 or not 0<=offset<=1000000: raise ValueError('invalid history pagination')
        with self.storage.reader() as c:
            rows=c.execute('''SELECT json_remove(a.result,'$.events','$.track') FROM driving_analytics a
                JOIN physical_trips t ON t.id=a.trip_id WHERE t.device_id=? AND a.score_version=?
                ORDER BY t.id DESC LIMIT ? OFFSET ?''',(device,score_version or self.engine.config.version,limit,offset)).fetchall()
        results=[json.loads(r[0]) for r in rows]
        results=[{'trip_id':r['trip_id'],'score':r['score'],'metrics':r['metrics'],
            'data_quality':r['data_quality'],'insights':r['insights'],
            'rpm_distribution_seconds':r['rpm_distribution_seconds'],'fuel':r['fuel']} for r in results]
        from backend.driving.driving_events_v2 import features
        if features()['score_v2'] and score_version is None:
            with self.storage.reader() as c:
                rows=c.execute('''SELECT json_remove(a.result,'$.events','$.track') FROM driving_v2_runs a
                    JOIN physical_trips t ON t.id=a.trip_id WHERE t.device_id=? AND a.id=(SELECT MAX(b.id) FROM driving_v2_runs b WHERE b.trip_id=a.trip_id)
                    ORDER BY a.trip_id DESC LIMIT ? OFFSET ?''',(device,limit,offset)).fetchall()
            if rows:
                return [{k:r[k] for k in ('trip_id','score','score_v2','metrics','data_quality','insights','rpm_distribution_seconds','fuel')}
                    for r in (json.loads(row[0]) for row in rows)]
        return results

    def compare(self,device,a,b):
        left=self.result(device,a,False,True);right=self.result(device,b,False,True)
        if not left or not right: raise ValueError('analytics not calculated for both trips')
        route=route_similarity(left['track'],right['track'])
        reasons=list(route['exclusions'])
        if left['physical_trip']['capture_status']=='partial' or right['physical_trip']['capture_status']=='partial':
            reasons.append('partial_acquisition')
        if left['stale'] or right['stale']: reasons.append('stale_analytics')
        if left['track_truncated'] or right['track_truncated']:reasons.append('track_truncated')
        profiles=[r.get('features',{}).get('speed_distribution_seconds',{}) for r in (left,right)]
        totals=[sum(p.values()) for p in profiles]
        speed_difference=None
        if all(t>0 for t in totals):
            speed_difference=sum(abs(profiles[0].get(k,0)/totals[0]-profiles[1].get(k,0)/totals[1])
                for k in set(profiles[0])|set(profiles[1]))/2
            if speed_difference>.35:reasons.append('different_speed_profile')
        else:reasons.append('speed_profile_unavailable')
        changes=[]
        for x,y in zip(left['metrics']['categories'],right['metrics']['categories']):
            before=x['rate_per_driving_hour'];after=y['rate_per_driving_hour']
            delta=after-before if before is not None and after is not None else None
            changes.append({'type':x['type'],'before':before,'after':after,'delta':delta,
                'trend':'unavailable' if delta is None else 'improved' if delta<0 else 'regressed' if delta>0 else 'stable'})
        return {'left':a,'right':b,'route':route,'comparable':not reasons,
            'exclusions':reasons,'confidence':'moderate' if not reasons else 'limited',
            'changes':changes,'score_version':self.engine.config.version,
            'exposure_hours':[left['metrics']['driving_hours'],right['metrics']['driving_hours']],
            'duration_seconds':[r.get('features',{}).get('span_seconds') for r in (left,right)],
            'speed_distribution_seconds':profiles,'speed_profile_difference':speed_difference,
            'data_quality':[left['data_quality'],right['data_quality']],
            'energy':[left['fuel'],right['fuel']]}

    def health(self,device):
        result=self.reassembly.health(device)
        with self.storage.reader() as c:
            result['jobs']=[dict(r) for r in c.execute('SELECT * FROM driving_jobs WHERE device_id=? ORDER BY id DESC LIMIT 30',(device,))]
        result['worker_alive']=bool(self._thread and self._thread.is_alive())
        result['analytics_worker_error']=self.worker_error
        result['analytics_worker_failures']=self.worker_failures
        result['job_backpressure']=self.job_backpressure
        result['dirty_devices_pending']=len(self._dirty_devices)
        return result
