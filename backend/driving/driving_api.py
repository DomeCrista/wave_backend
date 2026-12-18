"""Driving REST routes; raw evidence always requires an explicit bounded request."""
import json
import re
from urllib.parse import unquote
from backend.driving.driving_contract import capabilities
from backend.driving.driving_v3_contract import capabilities as maneuver_capabilities


# Routes that only serve Driving v2 events or the Drive Score built on them (ADR-0090).
V2_ROUTES = re.compile(r'(feed|changes|events|live|quality|history|trends|comparison|route-comparison|segment-comparison|rescore|'
                       r'events/[0-9]+(?:/(?:context|raw|replay))?|trips/[0-9]+/(?:analytics|score|score-v2|episodes|breakdown|quality|insights|recommendations|events|track))')


class DrivingRoutes:
    def __init__(self,service):
        self.service=service
        from backend.trips.trip_api import TripRoutes
        self.trip_routes=TripRoutes(service)

    def get(self,path,query):
        trip_result=self.trip_routes.get(path,query)
        if trip_result is not None:return trip_result
        a=self.service.analytics
        if path=='/driving/capabilities': return 200,{**capabilities(),'maneuvers_v3':maneuver_capabilities()}
        if path=='/driving/scoring-versions':
            with self.service.storage.reader() as c:
                versions=[json.loads(r[0]) for r in c.execute('SELECT configuration FROM driving_models ORDER BY version')]
            return 200,{'items':versions,'active':a.engine.config.version}
        if path=='/driving/devices':
            from backend.core.device_visibility import hidden_device_ids
            hidden=hidden_device_ids()
            where=' WHERE device_id NOT IN ('+','.join('?' for _ in hidden)+')' if hidden else ''
            with self.service.storage.reader() as c:
                rows=c.execute('''SELECT device_id FROM (SELECT device_id FROM devices
                    UNION SELECT device_id FROM driving_packets UNION SELECT device_id FROM maneuver_packets)'''+where+' ORDER BY device_id LIMIT 500',hidden).fetchall()
            return 200,{'items':[r[0] for r in rows]}
        match=re.fullmatch(r'/driving/devices/([^/]+)/(.+)',path)
        if not match: return 404,{'error':'not_found'}
        device=unquote(match[1]);route=match[2]
        if V2_ROUTES.fullmatch(route):
            from backend.core.deprecation import warn_once
            warn_once('driving_v2_route', route)
        def val(name,default=None): return query.get(name,[default])[0]
        def num(name,default=None):
            v=val(name,default)
            return int(v) if v is not None else None
        limit=num('limit',100);offset=num('offset',0)
        m=self.maneuver_get(device,route,val,num,limit,offset)
        if m is not None:return m
        from backend.driving.driving_events_v2 import feed, changes, features
        if route in ('feed','changes'):
            if not features()['events_v2']: return 404,{'error':'feature_disabled'}
            filters={k:val(k) for k in ('type','severity','boot_id','trip_id','transport','analytics','group','q') if val(k) not in (None,'')}
            if 'type' in filters and not 1<=int(filters['type'])<=23: raise ValueError('invalid type')
            if 'severity' in filters and int(filters['severity']) not in (1,2,3): raise ValueError('invalid severity')
            result=feed(self.service.storage,device,filters,min(limit,100),val('cursor')) if route=='feed' else changes(self.service.storage,device,filters,num('after',0),min(limit,100))
            for entry in result['items']:
                item=entry.get('item') if route=='changes' else entry
                if item: item['location']=a.location(device,item)
            return 200,result
        version=val('score_version',a.engine.config.version)
        with self.service.storage._lock:
            if not self.service.storage.connection.execute('SELECT 1 FROM driving_models WHERE version=?',(version,)).fetchone():
                raise ValueError('unknown score_version')
        if not 1<=limit<=500 or not 0<=offset<=1000000: raise ValueError('invalid pagination')
        if route in ('events','live'):
            t=num('type');severity=num('severity')
            if t is not None and not 1<=t<=23: raise ValueError('event type must be 1..23')
            if severity is not None and severity not in (1,2,3): raise ValueError('severity must be 1..3')
            items=self.service.driving.list(device,limit,offset,t,severity,val('boot_id'))
            for item in items: item['location']=a.location(device,item)
            result={'items':items,'limit':limit,'offset':offset}
            if route=='live':
                result['health']=a.health(device)
                result['physical_trips']=a.trips(device,10)
            return 200,result
        if route=='quality':
            result=a.health(device)
            if val('boot_id') is not None:
                result.update(self.service.driving.health(device,val('boot_id'),min(limit,10000),offset))
            return 200,result
        if route=='trips': return 200,{'items':a.trips(device,limit,offset)}
        if route=='history' or route=='trends': return 200,{'items':a.history(device,min(limit,100),offset,val('score_version'))}
        if route in ('comparison','route-comparison','segment-comparison'):
            left=num('left');right=num('right')
            if left is None or right is None: raise ValueError('left and right physical trip IDs required')
            return 200,a.compare(device,left,right)
        event=re.fullmatch(r'events/([0-9]+)(?:/(context|raw|replay))?',route)
        if event:
            item=self.service.driving.detail(device,int(event[1]),bool(event[2]),min(limit,200),offset)
            if item is None: return 404,{'error':'not_found'}
            item['location']=a.location(device,item)
            if event[2]=='replay':
                current=[p['decoded'] for p in item['packets'] if p['revision']==item['revision']]
                frames=[f for p in current for f in p.get('source_frames',[])]
                context=[s for p in current for s in p.get('context',[])]
                frames.sort(key=lambda f:(int(f['acquisition_sequence']),int(f['acquired_us'])))
                context.sort(key=lambda s:(int(s['sample_us']),int(s['acquisition_sequence'])))
                item['observation_replay']={'source_frames':frames,'context':context,
                    'signal_profile':item['signal_profile'],'detector_version':item['detector_version'],
                    'page_covers_revision':len(current)==item['expected_chunks'],
                    'deterministic_detector_replay':False,
                    'limitation':item['replay_limitation'],'synthetic_samples':False}
            return 200,item
        trip=re.fullmatch(r'trips/([0-9]+)/(analytics|score|score-v2|episodes|breakdown|quality|insights|recommendations|fuel|events|track)',route)
        if trip:
            trip_id=int(trip[1]);kind=trip[2]
            if kind=='fuel': return 200,{'items':a.fuel_references(device,trip_id)}
            result=a.result(device,trip_id,kind=='events',kind=='track',val('score_version'))
            if result is None: return 202,{'status':'pending','message':'Request a background rescore job.'}
            if kind=='score-v2': return 200,result.get('score_v2',{'status':'unscorable','overall':None,'reasons':['v2_reprocessing_required']})
            if kind=='episodes': return 200,{'items':result.get('episodes_v2',[]),'version':'driving-episodes-2.1'}
            mapping={'score':'score','breakdown':'score','quality':'data_quality',
                'insights':'insights','recommendations':'insights'}
            if kind in mapping: return 200,{**result[mapping[kind]],'stale':result['stale']}
            if kind=='events':
                items=result['events']
                if num('type') is not None: items=[p for p in items if p['event']['type']==num('type')]
                if num('severity') is not None: items=[p for p in items if p['event']['severity']==num('severity')]
                return 200,{'items':items[offset:offset+limit],'total':len(items)}
            if kind=='track': return 200,{'items':result['track'][offset:offset+limit],
                'truncated':result['track_truncated'],'total':len(result['track'])}
            return 200,{k:v for k,v in result.items() if k not in ('events','track')}
        job=re.fullmatch(r'jobs/([0-9]+)',route)
        if job:
            with self.service.storage._lock:
                row=self.service.storage.connection.execute('SELECT * FROM driving_jobs WHERE device_id=? AND id=?',(device,int(job[1]))).fetchone()
            return (200,dict(row)) if row else (404,{'error':'not_found'})
        return 404,{'error':'not_found'}

    def maneuver_get(self,device,route,val,num,limit,offset):
        """Driving v3 (maneuvers) read routes. Returns None when the route is not a v3 one."""
        svc=self.service.maneuvers
        if route=='maneuvers':
            t=num('type');severity=num('severity')
            if t is not None and not 1<=t<=4:raise ValueError('maneuver type must be 1..4')
            if severity is not None and severity not in (1,2,3):raise ValueError('severity must be 1..3')
            return 200,{'items':svc.list(device,limit,offset,t,severity,val('boot_id')),'limit':limit,'offset':offset}
        if route=='maneuvers/health':
            return 200,svc.health(device,val('boot_id'),min(limit,10000),offset)
        m=re.fullmatch(r'maneuvers/([0-9]+)(?:/(trace))?',route)
        if m:
            item=svc.trace(device,int(m[1])) if m[2] else svc.detail(device,int(m[1]))
            return (200,item) if item is not None else (404,{'error':'not_found'})
        m=re.fullmatch(r'trips/([0-9]+)/maneuvers',route)
        if m:
            item=svc.for_trip(device,int(m[1]),limit,offset)
            return (200,item) if item is not None else (404,{'error':'not_found'})
        return None

    def post(self,path,data):
        trip_result=self.trip_routes.post(path,data)
        if trip_result is not None:return trip_result
        m=re.fullmatch(r'/driving/devices/([^/]+)/(rescore|trips/[0-9]+/(?:rescore|fuel|boundaries|merge))',path)
        if not m: return 404,{'error':'not_found'}
        if not isinstance(data,dict): raise ValueError('JSON object required')
        device=unquote(m[1]);route=m[2];a=self.service.analytics
        if route=='rescore': result={'job_id':a.submit(device),'status':'queued'}
        else:
            _,trip,kind=route.split('/');trip=int(trip)
            if kind in ('merge','boundaries'):
                return 409,{'error':'trip_preview_required','message':'Use Storico Viaggi and trip-operations/preview + apply; no acquired data changed.'}
            if kind=='fuel': result=a.add_fuel(device,trip,data)
            else: result={'job_id':a.submit(device,trip),'status':'queued'}
        # Lazy activation also supports API-only embedders; normal deployment starts in main.
        a.start()
        return 202,result
