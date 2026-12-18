"""Logical management of the existing physical_trips, with preview/atomic audit.

Acquired messages, packets, evidence and historical analytics are never mutated.
"""
import base64
import hashlib
import json
import math
import secrets
import time
import unicodedata
from contextlib import contextmanager


def now_ms():return time.time_ns()//1000000
def fingerprint(value):return hashlib.sha256(json.dumps(value,sort_keys=True,separators=(',',':')).encode()).hexdigest()
def encode_cursor(value):return base64.urlsafe_b64encode(json.dumps(value,separators=(',',':')).encode()).decode()
def decode_cursor(value):
    try:
        decoded=json.loads(base64.urlsafe_b64decode(value))
        if not isinstance(decoded,dict):raise ValueError('cursor must be an object')
        return decoded
    except (ValueError,TypeError):raise ValueError('invalid cursor')
def uint64(value):
    if isinstance(value,bool) or not isinstance(value,(int,str)) or not str(value).isascii() or not str(value).isdigit():
        raise ValueError('uint64 must be an exact integer or decimal string')
    value=int(value)
    if not 0<=value<2**64:raise ValueError('uint64 outside range')
    return value
def name_value(value):
    if value is None:return None
    if not isinstance(value,str):raise ValueError('name must be text or null')
    value=unicodedata.normalize('NFC',value).strip()
    if len(value)>160 or any(unicodedata.category(c).startswith('C') for c in value):raise ValueError('invalid name (max160, no control characters)')
    return value or None


def migrate(c):
    c.execute('''CREATE TABLE IF NOT EXISTS physical_trip_management (
        trip_id INTEGER PRIMARY KEY REFERENCES physical_trips(id), revision INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','archived','removed')),
        notes TEXT NOT NULL DEFAULT '', updated_at_ms INTEGER NOT NULL)''')
    c.execute('''CREATE TABLE IF NOT EXISTS physical_trip_operations (
        id INTEGER PRIMARY KEY AUTOINCREMENT, device_id TEXT NOT NULL, kind TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL, before_json TEXT NOT NULL, after_json TEXT NOT NULL,
        undo_of INTEGER REFERENCES physical_trip_operations(id), detail TEXT NOT NULL)''')
    c.execute('CREATE INDEX IF NOT EXISTS physical_operation_device ON physical_trip_operations(device_id,id)')
    c.execute('''CREATE TABLE IF NOT EXISTS physical_trip_previews (
        token TEXT PRIMARY KEY, device_id TEXT NOT NULL, created_at_ms INTEGER NOT NULL,
        expires_at_ms INTEGER NOT NULL, source_fingerprint TEXT NOT NULL, plan_json TEXT NOT NULL,
        operation_id INTEGER REFERENCES physical_trip_operations(id))''')
    c.execute('CREATE INDEX IF NOT EXISTS physical_preview_expiry ON physical_trip_previews(expires_at_ms)')
    c.execute('''CREATE TABLE IF NOT EXISTS trip_driving_style (
        trip_id INTEGER PRIMARY KEY REFERENCES physical_trips(id), device_id TEXT NOT NULL,
        style TEXT CHECK(style IN ('calm','normal','sporty')), note TEXT NOT NULL DEFAULT '',
        updated_at_ms INTEGER NOT NULL)''')
    # Dynamic title written by the assistant (ADR-0111): never the user's name, which always wins and keeps its undo history.
    c.execute('''CREATE TABLE IF NOT EXISTS trip_titles (
        trip_id INTEGER PRIMARY KEY REFERENCES physical_trips(id), title TEXT NOT NULL,
        source TEXT NOT NULL CHECK(source IN ('auto','ai')), created_at_ms INTEGER NOT NULL)''')
    # Starred trips (F6): one list for the whole site, kept in the database instead of in one browser.
    c.execute('''CREATE TABLE IF NOT EXISTS trip_favorites (
        trip_id INTEGER PRIMARY KEY REFERENCES physical_trips(id), created_at_ms INTEGER NOT NULL)''')


def validate_schema(c):
    for table,columns in {'physical_trip_management':{'trip_id','revision','status','notes'},
        'physical_trip_operations':{'before_json','after_json','undo_of'},
        'physical_trip_previews':{'token','source_fingerprint','plan_json','operation_id'},
        'trip_driving_style':{'trip_id','device_id','style','note'},'trip_titles':{'trip_id','title','source'},
        'trip_favorites':{'trip_id','created_at_ms'}}.items():
        if not columns<={r[1] for r in c.execute('PRAGMA table_info('+table+')')}:raise ValueError('invalid trip history schema: '+table)


class TripHistoryService:
    def __init__(self,storage,analytics,reassembly):
        self.storage=storage;self.analytics=analytics;self.reassembly=reassembly

    @contextmanager
    def transaction(self):
        # The reservation precedes the version/fingerprint check, protecting
        # against other SQLite connections/processes, not just this server lock.
        with self.storage._lock:
            c=self.storage.connection
            if c.in_transaction:raise ValueError('trip operation requires its own transaction')
            c.execute('BEGIN IMMEDIATE')
            try:
                yield c
                c.commit()
            except Exception:
                c.rollback();raise

    def snapshots(self,c,device):
        result={}
        for row in c.execute('SELECT * FROM physical_trips WHERE device_id=? ORDER BY id',(device,)):
            p=dict(row);meta=c.execute('SELECT * FROM physical_trip_management WHERE trip_id=?',(p['id'],)).fetchone()
            p['management']=dict(meta) if meta else {'trip_id':p['id'],'revision':1,'status':'active','notes':'','updated_at_ms':p['created_at_ms']}
            p['segments']=[dict(s) for s in c.execute('SELECT * FROM physical_trip_segments WHERE trip_id=? ORDER BY id',(p['id'],))]
            merge=c.execute('SELECT target_trip_id FROM physical_trip_merges WHERE source_trip_id=?',(p['id'],)).fetchone()
            p['merged_into']=merge[0] if merge else None
            if merge and meta is None:p['management']['status']='removed'
            result[str(p['id'])]=p
        return result

    @staticmethod
    def etag(p):return str(p['boundary_version'])+':'+str(p['management']['revision'])

    def source_fingerprint(self,c,device,plan):
        # Scope to the edited ownership/data. New telemetry in an unrelated trip
        # must not make editing historic journeys impossible on a live device.
        segments=[s for p in [*plan['before'].values(),*plan['after'].values()] for s in p['segments']]
        selected={}
        for key,p in self.snapshots(c,device).items():
            overlaps=any(a['boot_id']==b['boot_id'] and max(int(a['start_us']),int(b['start_us']))<=min(int(a['end_us']),int(b['end_us'])) for a in p['segments'] for b in segments)
            if key in plan['before'] or overlaps:selected[key]=p
        observations=sorted(self.observation_rows(c,device,segments),key=lambda r:r['message_id'])
        events={}
        for s in segments:
            for r in c.execute('SELECT id,revision,projection FROM driving_events WHERE device_id=? AND boot_id=? AND start_us IS NOT NULL',(device,s['boot_id'])):
                e=json.loads(r['projection'])['event']
                if e and max(int(s['start_us']),int(e['start_us']))<=min(int(s['end_us']),int(e['end_us'])):events[r['id']]=dict(r)
        return fingerprint([selected,observations,events,self.clock(c,device,segments)])

    def observation_rows(self,c,device,segments):
        rows={}
        for s in segments:
            a,b=int(s['start_us']),int(s['end_us'])
            for r in c.execute('''SELECT * FROM driving_trip_observations WHERE device_id=? AND boot_id=?
                AND (length(acquired_us)>? OR (length(acquired_us)=? AND acquired_us>=?))
                AND (length(acquired_us)<? OR (length(acquired_us)=? AND acquired_us<=?))
                ORDER BY length(acquired_us),acquired_us,message_id''',
                (device,s['boot_id'],len(str(a)),len(str(a)),str(a),len(str(b)),len(str(b)),str(b))):
                rows[r['message_id']]=dict(r)
        return list(rows.values())

    def clock(self,c,device,segments):
        boots={s['boot_id'] for s in segments};references={}
        for boot in boots:
            offsets=[]
            for r in c.execute('SELECT acquired_us,utc_us FROM driving_trip_observations WHERE device_id=? AND boot_id=? AND utc_us IS NOT NULL',(device,boot)):
                offsets.append(int(r['utc_us'])-int(r['acquired_us']))
            offsets.sort()
            references[boot]=offsets[len(offsets)//2] if len(offsets)>=2 and offsets[-1]-offsets[0]<=5000000 else None
        if len(boots)>1 and any(references[b] is None for b in boots):raise ValueError('multiple boots require stable observed UTC references for every boot')
        mode='utc' if boots and all(references[b] is not None for b in boots) else 'boot_monotonic'
        offsets={b:(references[b] if mode=='utc' else 0) for b in boots}
        ordered=sorted(segments,key=lambda s:int(s['start_us'])+offsets[s['boot_id']])
        for a,b in zip(ordered,ordered[1:]):
            if a['boot_id']!=b['boot_id'] and int(a['end_us'])+offsets[a['boot_id']]>=int(b['start_us'])+offsets[b['boot_id']]:
                raise ValueError('boot intervals overlap or clocks disagree')
        origin=min((int(s['start_us'])+offsets[s['boot_id']] for s in ordered),default=0)
        end=max((int(s['end_us'])+offsets[s['boot_id']] for s in ordered),default=origin)
        if end-origin>2**53:raise ValueError('trip span exceeds exact replay clock range')
        return {'basis':mode,'origin_us':str(origin),'offsets_us':{b:str(v) for b,v in offsets.items()},
            'duration_ms':(end-origin)/1000,'utc_start_us':str(origin) if mode=='utc' else None,
            'utc_end_us':str(end) if mode=='utc' else None,
            'reliability':'observed UTC offsets, spread <=5s' if mode=='utc' else 'single boot monotonic; absolute date unavailable',
            'segments':ordered}

    def event_rows(self,c,device,segments):
        from backend.driving.driving_events_v2 import normalize
        events={}
        for s in segments:
            for row in c.execute('SELECT * FROM driving_events WHERE device_id=? AND boot_id=? AND start_us IS NOT NULL',(device,s['boot_id'])):
                p=json.loads(row['projection']);e=p['event']
                if e and max(int(e['start_us']),int(s['start_us']))<=min(int(e['end_us']),int(s['end_us'])):
                    events[row['id']]=normalize(c,row)
        return list(events.values())

    @staticmethod
    def observed_motion(rows,segments):
        """(observed seconds, km or None, max speed or None) from ordered observations: wheel counter, only between close samples of one segment."""
        observed=0.;distance=0.;distance_seen=False;previous=None;maximum=None
        for r in rows:
            if r['speed'] is not None:maximum=max(maximum or 0,r['speed'])
            if previous and r['boot_id']==previous['boot_id']:
                dt=(int(r['acquired_us'])-int(previous['acquired_us']))/1e6
                same_segment=any(s['boot_id']==r['boot_id'] and int(s['start_us'])<=int(previous['acquired_us'])<=int(r['acquired_us'])<=int(s['end_us']) for s in segments)
                if same_segment and 0<dt<=2 and r['speed'] is not None and previous['speed'] is not None:
                    observed+=dt
                    if r['wheel_m'] is not None and previous['wheel_m'] is not None:
                        delta=r['wheel_m']-previous['wheel_m']
                        if delta<0 and previous['wheel_m']>5898 and r['wheel_m']<655:delta+=6553.6
                        if 0<=delta<=max(r['speed'],previous['speed'])/3.6*dt+20:distance+=delta/1000;distance_seen=True
            previous=r
        return observed,distance if distance_seen else None,maximum

    def stats(self,c,device,segments,clock=None,episodes=True):
        """`clock` avoids recomputing it when the caller has it; `episodes=False` skips the Driving v2 episode count (deprecated, ADR-0090),
        which was most of the cost per trip in the list and that no page reads."""
        from backend.driving.driving_score_v2 import build_episodes
        clock=clock or self.clock(c,device,segments)
        rows=self.observation_rows(c,device,segments)
        rows.sort(key=lambda r:(int(r['acquired_us'])+int(clock['offsets_us'][r['boot_id']]),r['message_id']))
        observed,distance,maximum=self.observed_motion(rows,segments)
        events=self.event_rows(c,device,segments)
        from backend.driving.driving_v3_storage import trip_maneuvers,summarize
        maneuver_items=trip_maneuvers(c,device,segments);maneuvers=summarize(maneuver_items)
        from backend.driving.driving_score_v3 import evaluate,MODEL_11,SPEED_THRESHOLDS,exposure_seconds
        boots={str(s['boot_id']) for s in segments}
        stream=bool(boots) and all(c.execute('SELECT 1 FROM maneuver_streams WHERE device_id=? AND boot_id=?',(device,b)).fetchone() for b in boots)
        score_v3=evaluate(maneuver_items,distance,clock['duration_ms'],stream,MODEL_11,exposure_seconds(rows,SPEED_THRESHOLDS))
        maneuvers['score']=score_v3['score'];maneuvers['score_status']=score_v3['status'];maneuvers['score_reason']=score_v3.get('reason')
        # Require fresh, observed CAN payload inside the selected trip, rather
        # than inferring validity from GPS, health counters or a driving score.
        from backend.ingest.decoder import parse_wire_envelope
        from backend.ingest.can_v5 import frame_json
        has_can=False
        for r in rows:
            payload=c.execute('SELECT raw_payload FROM messages WHERE id=?',(r['message_id'],)).fetchone()
            if payload:
                frames=frame_json(parse_wire_envelope(payload[0]))
                if any(f['observed'] and not f['rtr'] and f['data_hex'] and 0<=f['age_ms']<=2000
                       and any(s['boot_id']==r['boot_id'] and int(s['start_us'])<=int(r['acquired_us'])-f['age_ms']*1000<=int(s['end_us']) for s in segments)
                       for f in frames):
                    has_can=True;break
        return {'duration_ms':clock['duration_ms'],'distance_km':distance,
            'has_can':has_can,'data_category':'with_can' if has_can else 'incomplete',
            'distance_status':'partial_observed_CAN' if distance is not None else 'unavailable','speed_max_kmh':maximum,
            'observations':len(rows),'events':len(events),'maneuvers':maneuvers,'episodes':len(build_episodes(events)) if episodes else None,
            'observed_seconds':observed,'coverage_percent':min(100,observed/(clock['duration_ms']/1000)*100) if clock['duration_ms'] else None,
            'capture_status':'partial_or_unknown','drive_score':score_v3,'score_v2':{'overall':None,'status':'unscorable','label':'Non valutabile'},'clock':clock}

    @staticmethod
    def legacy_name(c,device,segments):
        # Nome scelto dalla Live (trip_metadata) usato solo se il viaggio fisico non ha un nome proprio.
        boots=sorted({str(s['boot_id']) for s in segments})
        if not boots:return None
        row=c.execute('SELECT name FROM trip_metadata WHERE device_id=? AND boot_id IN (%s) ORDER BY trip_number LIMIT 1'%','.join('?'*len(boots)),(device,*boots)).fetchone()
        return row[0] if row else None

    @staticmethod
    def titles(c):
        """{trip_id: title} written by the assistant; one query for a whole list."""
        return {r[0]:r[1] for r in c.execute('SELECT trip_id,title FROM trip_titles')}

    @staticmethod
    def favorite_ids(c):
        return {r[0] for r in c.execute('SELECT trip_id FROM trip_favorites')}

    def favorites(self):
        with self.storage.reader() as c:return {'ids':sorted(self.favorite_ids(c))}

    def set_favorites(self,data):
        """Stars and un-stars trips in one call: {"add":[ids],"remove":[ids]}. Unknown ids are ignored (a browser may carry old ones)."""
        if not isinstance(data,dict):raise ValueError('JSON object with add/remove lists required')
        lists={}
        for key in ('add','remove'):
            value=data.get(key,[])
            if not isinstance(value,list) or len(value)>500 or any(isinstance(v,bool) or not isinstance(v,int) or not 0<v<2**63 for v in value):
                raise ValueError(f'{key} must be a list of at most 500 trip ids')
            lists[key]=sorted(set(value))
        with self.storage._lock,self.storage.connection:
            c=self.storage.connection
            known={r[0] for r in c.execute('SELECT id FROM physical_trips WHERE id IN ('+','.join('?'*len(lists['add']))+')',lists['add'])} if lists['add'] else set()
            for trip in lists['add']:
                if trip in known:c.execute('INSERT OR IGNORE INTO trip_favorites(trip_id,created_at_ms) VALUES(?,?)',(trip,now_ms()))
            for trip in lists['remove']:c.execute('DELETE FROM trip_favorites WHERE trip_id=?',(trip,))
            return {'ids':sorted(self.favorite_ids(c)),'ignored':len(lists['add'])-len(known)}

    def style(self,c,device,trip_id):
        row=c.execute('SELECT style,note,updated_at_ms FROM trip_driving_style WHERE trip_id=? AND device_id=?',(trip_id,device)).fetchone()
        return {'style':row['style'],'note':row['note'],'updated_at_ms':row['updated_at_ms']} if row else {'style':None,'note':'','updated_at_ms':None}

    def set_style(self,device,trip_id,data):
        """User rating of a trip (calm/normal/sporty or null). Not a trip edit: acquired data is untouched."""
        from backend.driving.driving_score_v3 import STYLES
        if not isinstance(data,dict) or 'style' not in data:raise ValueError('style required (calm, normal, sporty or null)')
        style=data['style']
        if style is not None and style not in STYLES:raise ValueError('style must be calm, normal, sporty or null')
        note=data.get('note','')
        if not isinstance(note,str) or len(note)>500 or any(unicodedata.category(ch).startswith('C') and ch!=chr(10) for ch in note):
            raise ValueError('invalid note (max 500 characters, no control characters)')
        with self.storage._lock,self.storage.connection:
            c=self.storage.connection
            if not c.execute('SELECT 1 FROM physical_trips WHERE id=? AND device_id=?',(trip_id,device)).fetchone():raise ValueError('unknown physical trip')
            c.execute('''INSERT INTO trip_driving_style(trip_id,device_id,style,note,updated_at_ms) VALUES(?,?,?,?,?)
                ON CONFLICT(trip_id) DO UPDATE SET style=excluded.style,note=excluded.note,updated_at_ms=excluded.updated_at_ms''',
                (trip_id,device,style,unicodedata.normalize('NFC',note).strip(),now_ms()))
            return self.style(c,device,trip_id)

    def score_calibration(self,device):
        """Rated trips with their score, for tuning the model: per-style summary plus one row per trip."""
        with self.storage.reader() as c:
            snaps=self.snapshots(c,device);rows=[]
            for r in c.execute('SELECT trip_id,style,note FROM trip_driving_style WHERE device_id=? AND style IS NOT NULL ORDER BY trip_id',(device,)).fetchall():
                p=snaps.get(str(r['trip_id']))
                if not p:continue
                rows.append((r,p))
            items=[]
            for r,p in rows:
                st=self.stats(c,device,p['segments']);d=st['drive_score']
                items.append({'trip_id':r['trip_id'],'style':r['style'],'note':r['note'],'score':d['score'],'status':d['status'],
                    'rate_per_100km':d.get('rate_per_100km'),'categories':d.get('categories'),'distance_km':st['distance_km'],'maneuvers':st['maneuvers']['total']})
        summary={}
        for style in ('calm','normal','sporty'):
            scores=sorted(i['score'] for i in items if i['style']==style and i['score'] is not None)
            summary[style]={'trips':sum(1 for i in items if i['style']==style),'scored':len(scores),
                'min':scores[0] if scores else None,'median':scores[len(scores)//2] if scores else None,'max':scores[-1] if scores else None}
        order=[summary[s]['median'] for s in ('sporty','normal','calm')]
        known=[v for v in order if v is not None]
        from backend.driving.driving_score_v3 import MODEL_VERSION_11
        return {'model':MODEL_VERSION_11,'items':items,'by_style':summary,
            'monotonic':all(a<=b for a,b in zip(known,known[1:])) if len(known)>1 else None,
            'note':'monotonic=true se la mediana cresce da sportivo a calmo; con pochi viaggi non è significativo'}

    def detail(self,device,trip_id):
        with self.storage.reader() as c:
            p=self.snapshots(c,device).get(str(trip_id))
            if not p:raise ValueError('unknown physical trip')
            title=self.titles(c).get(p['id'])
            result={**p,'version':self.etag(p),'display_name':p['name'] or self.legacy_name(c,device,p['segments']) or title or f'Viaggio {p["id"]}',
                'automatic_name':title or f'Viaggio {p["id"]}','statistics':self.stats(c,device,p['segments'])}
            result['driving_style']=self.style(c,device,trip_id)
            result['operations']=[dict(r) for r in c.execute('''SELECT id,kind,created_at_ms,undo_of,detail FROM physical_trip_operations
                WHERE device_id=? AND EXISTS(SELECT 1 FROM json_each(json_extract(detail,'$.trip_ids')) WHERE value=?)
                ORDER BY id DESC LIMIT 50''',(device,str(trip_id)))]
            result['operations_total']=c.execute('''SELECT COUNT(*) FROM physical_trip_operations WHERE device_id=?
                AND EXISTS(SELECT 1 FROM json_each(json_extract(detail,'$.trip_ids')) WHERE value=?)''',(device,str(trip_id))).fetchone()[0]
            return result

    def list(self,filters,limit=25,cursor=None):
        if not 1<=limit<=100:raise ValueError('limit 1..100')
        status=filters.get('status','active');order=filters.get('order','recent')
        if status not in ('active','archived','removed','all') or order not in ('recent','old'):raise ValueError('invalid trip filter')
        if filters.get('with_events') not in (None,'true','false'):raise ValueError('invalid events filter')
        if filters.get('favorites') not in (None,'true','false'):raise ValueError('invalid favorites filter')
        if filters.get('data_category','all') not in ('all','with_can','incomplete'):raise ValueError('invalid data category')
        favorite_ids=None
        if 'favorite_ids' in filters:
            try:
                favorite_ids={int(v) for v in filters['favorite_ids'].split(',')}
                if any(v<0 or v>=2**63 for v in favorite_ids):raise ValueError()
            except (ValueError,AttributeError):raise ValueError('invalid favorite IDs')
        if filters.get('from_utc_ms') is not None and filters.get('to_utc_ms') is not None and int(filters['from_utc_ms'])>int(filters['to_utc_ms']):raise ValueError('invalid date range')
        anchor=None;scope=filters
        if cursor:
            token=decode_cursor(cursor)
            if token.get('scope')!=scope:raise ValueError('cursor filter scope mismatch')
            anchor=token.get('anchor')
            if not isinstance(anchor,list) or len(anchor)!=2 or any(type(v) is not int for v in anchor):raise ValueError('invalid trip cursor anchor')
        with self.storage.reader() as c:
            items=[];titles=self.titles(c);clocks={};starred=self.favorite_ids(c)
            # The clock is enough to sort and to filter by date; the costly statistics are needed for every trip only when a filter reads them,
            # otherwise just for the page that is returned.
            needs_stats=filters.get('data_category','all')!='all' or filters.get('with_events') is not None
            devices=[r[0] for r in c.execute('SELECT DISTINCT device_id FROM physical_trips ORDER BY device_id')]
            for device in devices:
                if filters.get('device_id') and device!=filters['device_id']:continue
                for p in self.snapshots(c,device).values():
                    if favorite_ids is not None and p['id'] not in favorite_ids:continue
                    if filters.get('favorites')=='true' and p['id'] not in starred:continue
                    if filters.get('favorites')=='false' and p['id'] in starred:continue
                    if status!='all' and p['management']['status']!=status:continue
                    label=p['name'] or self.legacy_name(c,device,p['segments']) or titles.get(p['id']) or f'Viaggio {p["id"]}'
                    if filters.get('name') and filters['name'].casefold() not in label.casefold():continue
                    clock=self.clock(c,device,p['segments']);utc=clock['utc_start_us']
                    if any(filters.get(k) is not None and (utc is None or (int(utc)//1000<int(filters[k]) if k=='from_utc_ms' else int(utc)//1000>int(filters[k]))) for k in ('from_utc_ms','to_utc_ms')):continue
                    stat=None
                    if needs_stats:
                        stat=self.stats(c,device,p['segments'],clock,episodes=False)
                        if filters.get('data_category','all') not in ('all',stat['data_category']):continue
                        # Driving v2 is set aside (ADR-0089): "with events" means with v3 maneuvers.
                        if filters.get('with_events')=='true' and not stat['maneuvers']['total']:continue
                        if filters.get('with_events')=='false' and stat['maneuvers']['total']:continue
                    key=[int(utc)//1000 if utc else p['created_at_ms'],p['id']]
                    clocks[(device,p['id'])]=clock
                    items.append({**p,'display_name':label,'favorite':p['id'] in starred,'version':self.etag(p),'statistics':stat,'sort_key':key,
                        'sort_basis':'observed_utc' if utc else 'logical_creation_fallback'})
            items.sort(key=lambda p:p['sort_key'],reverse=order=='recent')
            total=len(items)
            if anchor is not None:items=[p for p in items if (p['sort_key']<anchor if order=='recent' else p['sort_key']>anchor)]
            page=items[:limit]
            for item in page:
                if item['statistics'] is None:
                    item['statistics']=self.stats(c,item['device_id'],item['segments'],clocks[(item['device_id'],item['id'])],episodes=False)
            return {'items':page,'total':total,'next_cursor':encode_cursor({'scope':scope,'anchor':page[-1]['sort_key']}) if len(items)>limit else None,
                'chronology':'observed acquisition UTC where reliable; explicit logical-creation fallback otherwise'}

    def captures(self,device):
        with self.storage.reader() as c:
            boots=[]
            for r in c.execute('SELECT boot_id,COUNT(*) AS n FROM driving_trip_observations WHERE device_id=? GROUP BY boot_id',(device,)):
                times=[int(x[0]) for x in c.execute('SELECT acquired_us FROM driving_trip_observations WHERE device_id=? AND boot_id=?',(device,r['boot_id']))]
                boots.append({'boot_id':r['boot_id'],'start_us':str(min(times)),'end_us':str(max(times)),'observations':r['n']})
            return {'items':boots,'trips':[{'id':p['id'],'name':p['name'],'version':self.etag(p),'segments':p['segments'],'status':p['management']['status']} for p in self.snapshots(c,device).values()]}

    def parse_segments(self,c,device,raw):
        if not isinstance(raw,list) or not 1<=len(raw)<=100:raise ValueError('1..100 observed segments required')
        segments=[]
        for item in raw:
            boot=str(uint64(item['boot_id']));a=uint64(item['start_us']);b=uint64(item['end_us'])
            if not int(boot) or a>b:raise ValueError('invalid segment interval')
            s={'device_id':device,'boot_id':boot,'start_us':str(a),'end_us':str(b),'origin':'manual','legacy_trip_number':None}
            if not self.observation_rows(c,device,[s]):raise ValueError('selected interval contains no recorded observations')
            if any(x['boot_id']==boot and max(a,int(x['start_us']))<=min(b,int(x['end_us'])) for x in segments):raise ValueError('segments overlap')
            segments.append(s)
        self.clock(c,device,segments)
        return segments

    def preview(self,device,data):
        if not isinstance(data,dict):raise ValueError('operation object required')
        kind=data.get('operation');trip_id=data.get('trip_id')
        allowed=('create','rename','metadata','boundaries','split','merge','archive','restore','remove','undo')
        if kind not in allowed:raise ValueError('unknown trip operation')
        with self.transaction() as c:
            all_trips=self.snapshots(c,device);before={};after={}
            def take(key):
                key=str(key)
                if key not in all_trips:raise ValueError('unknown physical trip')
                if key not in before:
                    before[key]=all_trips[key];after[key]=json.loads(json.dumps(before[key]))
                return after[key]
            if kind!='create' and kind!='undo':
                p=take(trip_id)
                if data.get('expected_version')!=self.etag(p):raise ValueError('trip version conflict; reload before editing')
                if p['merged_into'] is not None:raise ValueError('merged trip must be undone before editing')
            if kind in ('rename','metadata'):
                if 'name' in data:p['name']=name_value(data['name'])
                if 'notes' in data:
                    notes=data['notes']
                    if not isinstance(notes,str) or len(notes)>2000 or any(ord(x)<32 and x not in '\n\t' for x in notes):raise ValueError('invalid notes')
                    p['management']['notes']=notes
            elif kind in ('archive','restore','remove'):
                if kind=='restore' and not p['segments']:raise ValueError('empty transferred trip: undo the transfer operation to restore ownership')
                p['management']['status']={'archive':'archived','restore':'active','remove':'removed'}[kind]
            elif kind in ('boundaries','create'):
                segments=self.parse_segments(c,device,data['segments'])
                if kind=='create':
                    p={'id':'new','device_id':device,'state':'PARTIAL','capture_status':'partial','name':name_value(data.get('name')),
                        'boundary_version':1,'created_at_ms':now_ms(),'management':{'revision':1,'status':'active','notes':'','updated_at_ms':now_ms()},'segments':segments,'merged_into':None}
                    after['new']=p
                else:p['segments']=segments
                raw_transfers=data.get('transfer_from_trip_ids',[])
                if not isinstance(raw_transfers,list) or len(raw_transfers)>100:raise ValueError('transfer trip IDs must be a bounded list')
                transfers={str(uint64(v)) for v in raw_transfers}
                if not transfers<=set(all_trips):raise ValueError('unknown transfer trip')
                for key,original in all_trips.items():
                    if key==str(trip_id) or original['merged_into'] is not None:continue
                    overlaps=[(s,n) for s in original['segments'] for n in segments if s['boot_id']==n['boot_id'] and max(int(s['start_us']),int(n['start_us']))<=min(int(s['end_us']),int(n['end_us']))]
                    if not overlaps:continue
                    if kind!='create' or key not in transfers:raise ValueError('interval already assigned to trip '+key+'; split it or explicitly transfer ownership')
                    source=take(key);remaining=[]
                    for s in source['segments']:
                        pieces=[(int(s['start_us']),int(s['end_us']))]
                        for n in segments:
                            if n['boot_id']!=s['boot_id']:continue
                            a,b=int(n['start_us']),int(n['end_us']);cut=[]
                            for x,y in pieces:
                                if y<a or x>b:cut.append((x,y));continue
                                if x<a:cut.append((x,a-1))
                                if y>b:cut.append((b+1,y))
                            pieces=cut
                        for x,y in pieces:
                            piece=dict(s,start_us=str(x),end_us=str(y),origin='manual')
                            if self.observation_rows(c,device,[piece]):remaining.append(piece)
                    source['segments']=remaining
                    if not remaining:source['management']['status']='removed'
            elif kind=='split':
                boot=str(uint64(data['boot_id']));cut=uint64(data['at_us']);left=[];right=[]
                clock=self.clock(c,device,p['segments']);position=cut+int(clock['offsets_us'].get(boot,0))
                if boot not in clock['offsets_us']:raise ValueError('split boot outside trip')
                for s in p['segments']:
                    a,b=int(s['start_us']),int(s['end_us']);offset=int(clock['offsets_us'][s['boot_id']])
                    if b+offset<position:left.append(dict(s,origin='manual'))
                    elif a+offset>=position:right.append(dict(s,origin='manual'))
                    else:
                        local=position-offset
                        if local>a:left.append(dict(s,end_us=str(local-1),origin='manual'))
                        right.append(dict(s,start_us=str(local),origin='manual'))
                if not self.observation_rows(c,device,left) or not self.observation_rows(c,device,right):raise ValueError('split requires observed data on both sides')
                p['segments']=left
                child=json.loads(json.dumps(p));child.update(id='new',name=name_value(data.get('name')),segments=right,boundary_version=1,created_at_ms=now_ms())
                child['management'].update(revision=1,status='active');after['new']=child
            elif kind=='merge':
                source=take(data['source_trip_id'])
                if str(source['id'])==str(p['id']) or source['merged_into'] is not None:raise ValueError('different unmerged trips required')
                if data.get('source_expected_version')!=self.etag(source):raise ValueError('source trip version conflict')
                segments=[dict(s,origin='manual') for s in p['segments']+source['segments']]
                p['segments']=self.parse_segments(c,device,segments)
                source['segments']=[];source['merged_into']=p['id'];source['management']['status']='removed'
            elif kind=='undo':
                operation_id=uint64(data['operation_id'])
                if not 0<operation_id<2**63:raise ValueError('invalid operation ID')
                row=c.execute('SELECT * FROM physical_trip_operations WHERE id=? AND device_id=?',(operation_id,device)).fetchone()
                if not row:raise ValueError('unknown operation')
                expected=json.loads(row['after_json']);saved=json.loads(row['before_json'])
                for key,previous in expected.items():
                    current=all_trips.get(key)
                    if not current or fingerprint(current)!=fingerprint(previous):raise ValueError('cannot undo after later modifications')
                    take(key)
                    if key in saved:after[key]=saved[key]
                    else:after[key]['management']['status']='removed';after[key]['segments']=[];after[key]['merged_into']=None
            boundary_change=kind in ('create','boundaries','split','merge','undo')
            for key,p in after.items():
                if key in before:
                    p['management']['revision']=before[key]['management']['revision']+1
                    p['boundary_version']=before[key]['boundary_version']+int(boundary_change)
                p['management']['updated_at_ms']=now_ms()
                if boundary_change:
                    for s in p['segments']:s['origin']='manual'
                    p['capture_status']='partial'
            impact=[]
            for key,p in after.items():
                impact.append({'trip_id':key,'before':self.stats(c,device,before[key]['segments']) if key in before else None,
                    'after':self.stats(c,device,p['segments']),'status_after':p['management']['status'],
                    'name_after':p['name'],'version_before':self.etag(before[key]) if key in before else None})
            plan={'kind':kind,'before':before,'after':after,'boundary_change':boundary_change,
                'undo_of':int(data['operation_id']) if kind=='undo' else None,'impact':impact}
            token=secrets.token_hex(24)
            c.execute('INSERT INTO physical_trip_previews VALUES(?,?,?,?,?,?,NULL)',(token,device,now_ms(),now_ms()+600000,self.source_fingerprint(c,device,plan),json.dumps(plan)))
            c.execute('DELETE FROM physical_trip_previews WHERE expires_at_ms<? AND operation_id IS NULL',(now_ms()-86400000,))
            return {'preview_token':token,'expires_in_seconds':600,'operation':kind,'impact':impact,
                'warning':'Only logical ownership/metadata changes; acquired data and historical runs remain unchanged.'}

    def apply(self,device,token):
        with self.transaction() as c:
            preview=c.execute('SELECT * FROM physical_trip_previews WHERE token=? AND device_id=?',(token,device)).fetchone()
            if not preview:raise ValueError('unknown preview')
            if preview['operation_id'] is not None:return {'operation_id':preview['operation_id'],'status':'already_applied'}
            if preview['expires_at_ms']<now_ms():raise ValueError('preview expired')
            plan=json.loads(preview['plan_json'])
            if preview['source_fingerprint']!=self.source_fingerprint(c,device,plan):raise ValueError('preview conflict: data or trip changed; preview again')
            after=plan['after'];new_ids={}
            for key,p in list(after.items()):
                if key=='new':
                    pk=c.execute('INSERT INTO physical_trips(device_id,state,capture_status,name,boundary_version,created_at_ms) VALUES(?,?,?,?,?,?)',
                        (device,p['state'],p['capture_status'],p['name'],1,p['created_at_ms'])).lastrowid
                    new_ids[key]=pk;p['id']=pk;after[str(pk)]=after.pop(key)
            # Current segment projections are replaced only for boundary operations.
            # Immutable provenance remains in the append-only before/after audit.
            if plan['boundary_change']:
                for key in after:c.execute('DELETE FROM physical_trip_segments WHERE trip_id=?',(int(key),))
            for key,p in after.items():
                pk=int(key);p['management']['trip_id']=pk
                c.execute('UPDATE physical_trips SET name=?,state=?,capture_status=?,boundary_version=? WHERE id=? AND device_id=?',
                    (p['name'],p['state'],p['capture_status'],p['boundary_version'],pk,device))
                c.execute('''INSERT INTO physical_trip_management VALUES(?,?,?,?,?) ON CONFLICT(trip_id) DO UPDATE SET
                    revision=excluded.revision,status=excluded.status,notes=excluded.notes,updated_at_ms=excluded.updated_at_ms''',
                    (pk,p['management']['revision'],p['management']['status'],p['management']['notes'],p['management']['updated_at_ms']))
                if plan['boundary_change']:
                    for s in p['segments']:
                        c.execute('INSERT INTO physical_trip_segments(trip_id,device_id,boot_id,start_us,end_us,legacy_trip_number,origin) VALUES(?,?,?,?,?,?,?)',
                            (pk,device,s['boot_id'],s['start_us'],s['end_us'],s.get('legacy_trip_number'),'manual'))
                    c.execute('DELETE FROM physical_trip_merges WHERE source_trip_id=?',(pk,))
                    if p['merged_into'] is not None:c.execute('INSERT INTO physical_trip_merges VALUES(?,?,?)',(pk,p['merged_into'],now_ms()))
                    c.execute('UPDATE driving_fuel_references SET covers_capture=0 WHERE trip_id=?',(pk,))
                    if p['segments'] and p['merged_into'] is None:
                        if c.execute("SELECT COUNT(*) FROM driving_jobs WHERE status IN ('queued','running')").fetchone()[0]>=128:raise ValueError('analytics queue full; no changes applied')
                        if not c.execute("SELECT 1 FROM driving_jobs WHERE trip_id=? AND status='queued'",(pk,)).fetchone():
                            c.execute("INSERT INTO driving_jobs(device_id,trip_id,status,created_at_ms) VALUES(?,?,'queued',?)",(device,pk,now_ms()))
            if plan['boundary_change']:
                boots={s['boot_id'] for p in [*plan['before'].values(),*after.values()] for s in p['segments']}
                for boot in boots:
                    for row in c.execute('SELECT id FROM driving_events WHERE device_id=? AND boot_id=?',(device,boot)).fetchall():
                        seq=c.execute('INSERT INTO driving_event_changes(event_pk,changed_at_ms) VALUES(?,?)',(row[0],now_ms())).lastrowid
                        c.execute('UPDATE driving_event_feed SET change_seq=? WHERE event_pk=?',(seq,row[0]))
            actual={key:p for key,p in self.snapshots(c,device).items() if key in after}
            detail={'trip_ids':list(actual),'new_trip_ids':list(new_ids.values()),'impact':plan['impact']}
            op=c.execute('INSERT INTO physical_trip_operations(device_id,kind,created_at_ms,before_json,after_json,undo_of,detail) VALUES(?,?,?,?,?,?,?)',
                (device,plan['kind'],now_ms(),json.dumps(plan['before']),json.dumps(actual),plan['undo_of'],json.dumps(detail))).lastrowid
            c.execute('UPDATE physical_trip_previews SET operation_id=? WHERE token=?',(op,token))
        self.analytics._wake.set()
        return {'status':'applied','operation_id':op,'trip_ids':[int(x) for x in actual],
            'new_trip_ids':list(new_ids.values()),'historical_runs_preserved':True,'acquired_data_modified':False}
