"""Integrated physical-trip routes; modifications always use a server preview."""
import re
import sqlite3
from urllib.parse import unquote

from backend.core.response_cache import ResponseCache

CACHED_KINDS=('detail','overview','charts','replay','ghosts','ghost-track','speed-limits')

def without_charts(overview):
    """Panoramica senza le serie della scheda Grafici (GUI-100): il Riepilogo non le scarica. Copia: la panoramica salvata resta intatta."""
    signals=overview.get('signals') or {}
    if 'charts' not in signals:return overview
    return {**overview,'signals':{k:v for k,v in signals.items() if k!='charts'}}


def chart_series(overview):
    """Serie della scheda Grafici (GUI-100, ADR-0162) dalla panoramica: `status` ok/empty/error, mai posizioni."""
    item=(overview.get('signals') or {}).get('charts')
    base={'trip_id':overview.get('trip_id'),'version':overview.get('version'),'duration_ms':round((overview.get('duration_seconds') or 0)*1000)}
    if item is None:return {**base,'status':'empty'}
    if item.get('status')!='ok':return {**base,'status':'error'}
    return {**base,'status':'ok',**item['series']}


class TripRoutes:
    def __init__(self,service):
        self.service=service
        self.cache=None
        self.ghost=None

    def get(self,path,query):
        # Liste e letture pesanti: cache esatta, valida finché il DB non riceve un commit (ADR-0125).
        if path=='/driving/trips' or re.fullmatch(r'/driving/devices/[^/]+/trips/[0-9]+/('+'|'.join(CACHED_KINDS)+')',path):
            if self.cache is None:self.cache=ResponseCache(self.service.trip_history.storage,name='trips')
            key=(path,tuple(sorted((k,tuple(v)) for k,v in query.items())))
            return self.cache.get_or_compute(key,lambda:self._get(path,query))
        return self._get(path,query)

    def _get(self,path,query):
        h=self.service.trip_history;r=self.service.trip_replay
        def val(k,default=None):return query.get(k,[default])[0]
        def num(k,default):return int(val(k,default))
        if path=='/driving/trips':
            filters={k:val(k) for k in ('device_id','name','status','order','with_events','from_utc_ms','to_utc_ms','data_category','favorite_ids','favorites') if val(k) not in (None,'')}
            return 200,h.list(filters,num('limit',25),val('cursor'))
        if path=='/driving/trip-favorites':return 200,h.favorites()
        boot=re.fullmatch(r'/driving/devices/([^/]+)/boot-merge',path)
        if boot:
            raw=val('max_gap_minutes')
            return 200,self.service.boot_merge.plan(unquote(boot[1]),None if raw in (None,'') else float(raw))
        m=re.fullmatch(r'/driving/devices/([^/]+)/(captures|trip-operations|score-calibration|trips/([0-9]+)/(detail|overview|charts|replay|replay-events|replay-signals|replay-diagnostics|export|can-frames|maneuvers|style|ghosts|ghost-track|speed-limits))',path)
        if not m:return None
        device=unquote(m[1]);route=m[2]
        if not 1<=num('limit',500)<=2000 or not 0<=num('offset',0)<=1000000:raise ValueError('invalid trip pagination')
        if route=='captures':return 200,h.captures(device)
        if route=='score-calibration':return 200,h.score_calibration(device)
        if route=='trip-operations':
            with h.storage.reader() as c:
                where='device_id=?';params=[device]
                if val('trip_id') is not None:
                    trip_id=num('trip_id',0)
                    if not 0<trip_id<2**63:raise ValueError('invalid trip ID')
                    where+=" AND EXISTS(SELECT 1 FROM json_each(json_extract(detail,'$.trip_ids')) WHERE value=?)";params.append(str(trip_id))
                rows=c.execute('SELECT id,kind,created_at_ms,undo_of,detail FROM physical_trip_operations WHERE '+where+' ORDER BY id DESC LIMIT ? OFFSET ?',
                    (*params,min(100,num('limit',25)),num('offset',0))).fetchall()
                return 200,{'items':[dict(row) for row in rows]}
        trip=int(m[3]);kind=m[4];limit=num('limit',500)
        if not 0<trip<2**63:raise ValueError('invalid trip ID')
        if kind in ('ghosts','ghost-track'):
            # Fantasma del replay (WI-171, ADR-0157): candidati dai riassunti, traccia dalle sole osservazioni GPS (nessun frame CAN).
            if self.ghost is None:
                from backend.trips.ghost import GhostService
                self.ghost=GhostService(h,self.service.digests)
            if not self.service.digests.known_device(device):return 404,{'error':'unknown_device'}
            return 200,(self.ghost.candidates(device,trip) if kind=='ghosts' else self.ghost.track(device,trip))
        if kind=='detail':return 200,h.detail(device,trip)
        if kind=='style':
            with h.storage.reader() as c:return 200,h.style(c,device,trip)
        if kind in ('overview','charts'):
            from backend.trips.trip_overview import calculate_cached
            overview=calculate_cached(h,getattr(self.service,'overviews',None),device,trip)
            return 200,(chart_series(overview) if kind=='charts' else without_charts(overview))
        if kind=='replay':return 200,r.samples(device,trip,float(val('from_ms',0)),float(val('to_ms')) if val('to_ms') is not None else None,limit,val('cursor'),val('vehicle')=='1')
        if kind=='replay-events':return 200,r.events(device,trip,min(limit,500),val('cursor'))
        if kind=='speed-limits':return 200,r.limit_timeline(device,trip)   # linea dei limiti del Replay (GUI-099): solo i cambi
        if kind=='maneuvers':
            page=r.maneuvers(device,trip,min(limit,500),num('offset',0))
            return (200,page) if page is not None else (404,{'error':'not_found'})
        if kind=='replay-diagnostics':return 200,r.diagnostics(device,trip,min(limit,500),num('offset',0))
        if kind=='replay-signals':return 200,r.evidence_signals(device,trip,float(val('from_ms',0)),float(val('to_ms',30000)),limit,val('cursor'))
        if kind=='can-frames':return 200,r.can_frames(device,trip,val('source','snapshot'),val('can_id'),min(limit,1000),val('cursor'))
        if kind=='export':return 200,r.export(device,trip,val('format','metadata'),limit,val('cursor'))

    def post(self,path,data):
        if path=='/driving/trip-favorites':return 200,self.service.trip_history.set_favorites(data)
        s=re.fullmatch(r'/driving/devices/([^/]+)/trips/([0-9]+)/style',path)
        if s:
            trip=int(s[2])
            if not 0<trip<2**63:raise ValueError('invalid trip ID')
            return 200,self.service.trip_history.set_style(unquote(s[1]),trip,data)
        boot=re.fullmatch(r'/driving/devices/([^/]+)/boot-merge',path)
        if boot:
            if not isinstance(data,dict):raise ValueError('JSON object required')
            targets=data.get('target_ids');gap=data.get('max_gap_minutes')
            if targets is not None and (not isinstance(targets,list) or len(targets)>200 or any(isinstance(x,bool) or not isinstance(x,int) for x in targets)):raise ValueError('target_ids must be a list of trip ids')
            if gap is not None and (isinstance(gap,bool) or not isinstance(gap,(int,float))):raise ValueError('max_gap_minutes must be a number')
            return 200,self.service.boot_merge.apply(unquote(boot[1]),targets,gap)
        m=re.fullmatch(r'/driving/devices/([^/]+)/trip-operations/(preview|apply)',path)
        if not m:return None
        if not isinstance(data,dict):raise ValueError('operation JSON object required')
        device=unquote(m[1]);h=self.service.trip_history
        try:
            if m[2]=='preview':return 200,h.preview(device,data)
            return 200,h.apply(device,data['preview_token'])
        except ValueError as exc:
            if 'conflict' in str(exc) or 'expired' in str(exc) or 'later modifications' in str(exc):return 409,{'error':'trip_conflict','message':str(exc)}
            raise
        except sqlite3.OperationalError:
            return 503,{'error':'trip_storage_busy','message':'Trip operation unavailable; retry with the same preview token. No partial logical change was committed.'}
