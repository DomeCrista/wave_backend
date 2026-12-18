"""Versioned descriptive analytics. Scores are experimental behavior indicators.

DEPRECATED (ADR-0090, 2026-11-04): Driving v2. Kept for stored data; not extended. Replacement: Driving v3 maneuvers (driving_v3_*.py).
"""
import math
import statistics
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from backend.driving.driving_contract import EVENT_TYPES


@dataclass(frozen=True)
class ScoreConfiguration:
    version: str = 'drivescore-1.0.0'
    weights: dict = field(default_factory=lambda: {
        'smoothness':.30,'braking':.25,'cornering_stability':.20,
        'energy_efficiency':.15,'engine_drivetrain':.10})
    coefficients: dict = field(default_factory=lambda: {
        'smoothness':.08,'braking':.10,'cornering_stability':.08,
        'energy_efficiency':.05,'engine_drivetrain':.05})
    event_penalties: dict = field(default_factory=lambda: {
        1:1,2:.35,3:1,4:.35,5:1,6:.35,7:.7,8:.7,9:.5,10:.3,11:.8,
        12:1.2,13:1,14:.7,15:.3,16:.4,17:.8,18:.7,19:0,20:.5,21:0,22:0,23:.5})


GROUPS = {'smoothness':{1,2,7,8,9,10,11,13,14},'braking':{3,4,12},
    'cornering_stability':{5,6,21,22},'energy_efficiency':{15,16,23},
    'engine_drivetrain':{17,18,19,20}}


def normalized_events(events):
    """Keep raw counts; credit one severity per nested primitive/composite maneuver."""
    usable = [p for p in events if p['analytics_usable'] and p['event']]
    composites = {(*tuple(q['identity'][k] for k in ('device_id','boot_id','acquisition_session')),str(i))
                  for q in usable for i in q['event']['component_ids']}
    credited=[]
    for p in sorted(usable,key=lambda p:(-p['event']['severity'],p['id'])):
        e=p['event'];ident=p['identity']
        compound_key=tuple(ident[k] for k in ('device_id','boot_id','acquisition_session'))
        if (*compound_key,ident['event_id']) in composites:
            continue
        family=next((pair for pair in ({1,2},{3,4},{5,6}) if e['type'] in pair),{e['type']})
        if any(q['identity']['boot_id']==ident['boot_id'] and
               q['identity']['acquisition_session']==ident['acquisition_session'] and
               q['event']['type'] in family and
               max(int(e['start_us']),int(q['event']['start_us']))<=
               min(int(e['end_us']),int(q['event']['end_us'])) for q in credited):
            continue
        credited.append(p)
    return credited


class DriveScoreEngine:
    def __init__(self, config=None):
        self.config=config or ScoreConfiguration()
        object.__setattr__(self.config,'event_penalties',{int(k):v for k,v in self.config.event_penalties.items()})
        if set(self.config.weights)!=set(GROUPS) or abs(sum(self.config.weights.values())-1)>1e-9:
            raise ValueError('score weights must cover five components and sum to one')
        if set(self.config.event_penalties)!=set(range(1,24)) or set(self.config.coefficients)!=set(GROUPS) or not self.config.version or any(not math.isfinite(v) or v<0 for v in [*self.config.weights.values(),*self.config.coefficients.values(),*self.config.event_penalties.values()]):
            raise ValueError('invalid score parameters')

    def calculate(self, events, exposure_hours, available_types, quality, energy_validated=False):
        components={}; contributions=[]
        for group,types in GROUPS.items():
            supported=types & set(available_types)
            reason=None
            if not exposure_hours or exposure_hours<=0: reason='insufficient_valid_exposure'
            elif not supported: reason='detector_coverage_unavailable'
            elif not any(p['event']['type'] in supported and self.config.event_penalties[p['event']['type']]>0 for p in events): reason='no_confirmed_event_coverage'
            elif group=='energy_efficiency' and not energy_validated: reason='fuel_model_not_validated'
            rate=None if reason else sum(p['event']['severity']**2*self.config.event_penalties[p['event']['type']] for p in events
                if p['event']['type'] in supported)/exposure_hours
            score=None if rate is None else 100*math.exp(-self.config.coefficients[group]*rate)
            components[group]={'score':score,'weight':self.config.weights[group],
                'available_types':sorted(supported),'missing_types':sorted(types-supported),
                'severity_weighted_rate_per_hour':rate,'coefficient':self.config.coefficients[group],
                'event_penalties':{t:self.config.event_penalties[t] for t in sorted(types)},
                'reason':reason,'complete':False}
            if score is not None:
                contributions.append({'component':group,'weighted_points':score*self.config.weights[group],
                    'weighted_penalty':(100-score)*self.config.weights[group]})
        weight=sum(self.config.weights[g] for g,v in components.items() if v['score'] is not None)
        # An interval, rather than silently redistributing missing weights.
        lower=sum(v['weighted_points'] for v in contributions)
        return {'version':self.config.version,'overall':None,'status':'partial' if weight else 'unscorable',
            'overall_bounds':[lower,lower+100*(1-weight)] if weight else None,
            'available_weight':weight,'components':components,'contributions':contributions,
            'data_quality_score':quality,'confidence':'limited' if weight else 'insufficient',
            'complete':False,'reason':'QoS0 delivery coverage cannot prove a clean driving record',
            'model':'heuristic 100*exp(-coefficient*sum(category_penalty*severity²)/valid driving hour)',
            'validated_safety_risk_model':False}


def metrics(events, distance_km, hours, available_types):
    credited=normalized_events(events)
    raw=Counter(p['event']['type'] for p in events if p['event'])
    count=Counter(p['event']['type'] for p in credited)
    categories=[]
    for t,name in EVENT_TYPES.items():
        subset=[p['event'] for p in credited if p['event']['type']==t]
        weighted=sum(e['severity']**2 for e in subset)
        categories.append({'type':t,'name':name,'available':t in available_types,
            'received_count':raw[t],'normalized_count':count[t],
            'severity_distribution':dict(Counter(e['severity'] for e in subset)),
            'rate_per_100km':count[t]*100/distance_km if distance_km and t in available_types else None,
            'rate_per_driving_hour':count[t]/hours if hours and t in available_types else None,
            'weighted_rate_per_hour':weighted/hours if hours and t in available_types else None,
            'observed_duration_s':sum(int(e['duration_us']) for e in subset)/1e6,
            'peak_distribution':{'min':min(e['peak_metric'] for e in subset),
                'max':max(e['peak_metric'] for e in subset),
                'mean':statistics.mean(e['peak_metric'] for e in subset)} if subset else None,
            'peak_unit':'detector-specific; not interchangeable across categories'})
    return {'categories':categories,'received_count':sum(raw.values()),'credited_count':len(credited),
        'event_rate_semantics':'observed lower bounds; lost QoS0 events are unknown',
        'excluded_overlap_or_unusable':len(events)-len(credited),
        'distance_km':distance_km,'driving_hours':hours,
        'wheel_stress_proxy':{'episodes':count[21], 'provenance':'wheel disagreement proxy',
            'actual_tire_wear':None,'friction':None},
        'efficiency_indicators':{'idling_s':sum(int(p['event']['duration_us'])/1e6
            for p in credited if p['event']['type']==16),'fuel_injection':None}},credited


ADVICE = {1:('progressive_acceleration','Applicare l’acceleratore con maggiore progressività quando le condizioni lo consentono.'),
    3:('progressive_braking','Anticipare l’osservazione del traffico e frenare progressivamente; la frenata di emergenza ha sempre priorità.'),
    5:('cornering_consistency','Adeguare la velocità prima delle curve alle condizioni della strada.'),
    7:('smoothness','Ridurre le variazioni brusche dei comandi quando sicuro.'),
    9:('accelerator_application','Applicare il pedale con maggiore gradualità quando appropriato.'),
    13:('acceleration_braking','Evitare accelerazioni non necessarie prima di rallentamenti prevedibili.'),
    15:('stop_go','Mantenere una distanza adeguata e seguire il traffico con progressività.'),
    16:('idling','Ridurre le soste a motore acceso evitabili quando consentito e sicuro.'),
    17:('high_rpm','Valutare un regime più moderato quando compatibile con traffico e necessità del motore.'),
    21:('wheel_disagreement','Verificare la qualità delle misure e valutare un controllo se il disaccordo si ripete; non è una misura di usura.')}


def insights(result, history):
    recommendations=[]
    previous=[h for h in history if h.get('score',{}).get('version')==result['score']['version']]
    current_utc=result.get('features',{}).get('utc_start_us')
    if current_utc is not None:
        previous=[h for h in previous if h.get('features',{}).get('utc_start_us') is not None and
            int(h['features']['utc_start_us'])<int(current_utc)]
    for category in result['metrics']['categories']:
        t=category['type']; count=category['normalized_count']
        if t not in ADVICE or count<2: continue
        old=[next((c['rate_per_driving_hour'] for c in h['metrics']['categories'] if c['type']==t),None) for h in previous]
        old=[v for v in old if v is not None]
        rate=category['rate_per_driving_hour']
        recommendations.append({'type':ADVICE[t][0],'supporting_observations':{'event_type':t,'count':count,
            'event_ids':[p['id'] for p in result['events'] if p['event'] and p['event']['type']==t][:100]},
            'confidence':'limited' if len(old)<3 else 'descriptive_history',
            'trip_id':result['trip_id'],'scoring_version':result['score']['version'],
            'explanation':f'{count} episodi osservati; copertura acquisizione e consegna limitate.',
            'suggested_improvement':ADVICE[t][1],
            'historical_comparison':{'n':len(old),'mean_rate':statistics.mean(old),
                'delta_rate':rate-statistics.mean(old) if rate is not None else None} if old else None})
    trends=[]
    ordered=sorted(previous,key=lambda h:int(h.get('features',{}).get('utc_start_us') or h['trip_id']))+[result]
    order_uncertain=current_utc is None or any(h.get('data_quality',{}).get('time_uncertain',True) for h in ordered)
    for category in result['metrics']['categories']:
        rates=[(i,next((c['rate_per_driving_hour'] for c in h['metrics']['categories']
            if c['type']==category['type']),None)) for i,h in enumerate(ordered)]
        rates=[(i,v) for i,v in rates if v is not None]
        slope=None
        if len(rates)>=3 and not order_uncertain:
            xm=statistics.mean(x for x,y in rates);ym=statistics.mean(y for x,y in rates)
            denominator=sum((x-xm)**2 for x,y in rates)
            slope=sum((x-xm)*(y-ym) for x,y in rates)/denominator if denominator else None
        trends.append({'type':category['type'],'observations':len(rates),'slope_per_trip':slope,
            'direction':'order_uncertain' if order_uncertain else 'insufficient_history' if slope is None else 'improving' if slope<0 else 'regressing' if slope>0 else 'stable',
            'method':'descriptive least squares on valid exposure-normalized rates',
            'exclusions':'no causal or predictive accuracy claim; route, traffic and partial capture may differ'})
    route=result.get('features',{}).get('route',[])
    route_history=[h for h in previous if not h.get('features',{}).get('route_has_gaps',True)
        and not h.get('track_truncated',True)
        and h.get('physical_trip',{}).get('capture_status')!='partial'
        and route_similarity(route,h.get('features',{}).get('route',[]),float('inf'))['similar']]
    route_usable=(len(route)>=10 and not result.get('features',{}).get('route_has_gaps',True)
        and not result.get('track_truncated',True)
        and result.get('physical_trip',{}).get('capture_status')!='partial')
    route_trends=[]
    if route_usable:
        for c in result['metrics']['categories']:
            before=[next((x['rate_per_driving_hour'] for x in h['metrics']['categories'] if x['type']==c['type']),None) for h in route_history]
            before=[v for v in before if v is not None]
            if before and c['rate_per_driving_hour'] is not None:
                route_trends.append({'type':c['type'],'history_size':len(before),
                    'previous_mean_rate':statistics.mean(before),'current_rate':c['rate_per_driving_hour'],
                    'delta_rate':c['rate_per_driving_hour']-statistics.mean(before),
                    'confidence':'limited','exposure':'observed events per valid driving hour'})
    return {'feature_version':'driving-features-1','model_version':'rules-trends-1',
        'training_labels':None,'validated_predictive_accuracy':None,
        'history_size':len(previous),'recommendations':recommendations,'trends':trends,
        'route_trends':route_trends,'route_history_size':len(route_history) if route_usable else 0,
        'route_trend_limitation':None if route_usable and route_history else 'insufficient_comparable_complete_route_history',
        'fuel_savings':None,'safety_priority':True}


def haversine(a,b):
    lat1,lat2=map(math.radians,(a[1],b[1]));dl=math.radians(b[0]-a[0]);dt=lat2-lat1
    return 6371000*2*math.asin(min(1,math.sqrt(math.sin(dt/2)**2+math.cos(lat1)*math.cos(lat2)*math.sin(dl/2)**2)))


def route_similarity(a,b,max_gap_s=5):
    """Ordered path matching, both directions, with interior overlap and GNSS gaps."""
    if len(a)<10 or len(b)<10:
        return {'similar':False,'confidence':'insufficient','exclusions':['insufficient_gnss_track']}
    # Test the original sampling gaps, before reducing the geometry for comparisons.
    gap_a=max((max(0,(int(y[2])-int(x[2]))/1e6-max_gap_s)
        for track in (a,b) for x,y in zip(track,track[1:])),default=0)
    a=a[::max(1,math.ceil(len(a)/200))];b=b[::max(1,math.ceil(len(b)/200))]
    # Ordered nearest matches; reversing a route must not score as same-direction.
    matches=[];matched_pairs=[]
    for ai,p in enumerate(a):
        distance,index=min((haversine(p,q),i) for i,q in enumerate(b))
        if distance<=75:
            matches.append(index);matched_pairs.append((ai,index))
    overlap=len(matches)/len(a)
    forward=sum(y>=x for x,y in zip(matches,matches[1:]))/max(1,len(matches)-1)
    reverse=sum(y<=x for x,y in zip(matches,matches[1:]))/max(1,len(matches)-1)
    span=(max(matches)-min(matches)+1)/len(b) if matches else 0
    reasons=[]
    if overlap<.8 or span<.8: reasons.append('insufficient_interior_overlap_or_partial_route')
    if forward<.8: reasons.append('opposite_or_inconsistent_direction')
    if gap_a>max_gap_s: reasons.append('gnss_gaps')
    runs=[];run=[]
    for pair in matched_pairs:
        if run and (pair[0]!=run[-1][0]+1 or pair[1]<run[-1][1]):
            runs.append(run);run=[]
        run.append(pair)
    if run:runs.append(run)
    segments=[{'left_start_us':a[r[0][0]][2],'left_end_us':a[r[-1][0]][2],
        'right_start_us':b[r[0][1]][2],'right_end_us':b[r[-1][1]][2],
        'matched_samples':len(r),'direction':'forward',
        'confidence':'limited' if gap_a>max_gap_s else 'moderate'}
        for r in runs if len(r)>=3 and haversine(a[r[0][0]],a[r[-1][0]])>=50]
    return {'similar':not reasons,'overlap':overlap,'matched_target_fraction':span,
        'direction':'forward' if forward>=reverse else 'reverse',
        'confidence':'moderate' if not reasons else 'limited','exclusions':reasons,
        'method_version':'ordered-path-75m-v1','similar_segments':segments}


class FuelEnergyService:
    """Reference-calibrated experimental model, never candidate CAN volume as fuel flow."""
    version='reference-rate-1'

    def calculate(self, distance_km, references):
        usable=[r for r in references if r['covers_capture']]
        rates=[r['consumption_l100km'] for r in usable]
        # At least three matching references are needed even for a provisional estimate.
        estimate=statistics.mean(rates)*distance_km/100 if len(rates)>=3 and distance_km else None
        return {'provenance':'empirically_estimated' if estimate is not None else 'unavailable',
            'model_version':self.version,'fuel_l':estimate,'validated':False,
            'status':'experimental' if estimate is not None else 'insufficient_validation',
            'reference_count':len(rates),'references':references,
            'energy_score':None,'direct_measurement':None,
            'limitation':'full-route references excluded from partial CAN capture calibration'}
