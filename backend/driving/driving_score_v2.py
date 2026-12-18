"""Pure offline/reproducible research engine. Calibration is deliberately absent.

DEPRECATED (ADR-0090, 2026-11-04): Driving v2. Kept for stored data; not extended. Replacement: Driving v3 maneuvers (driving_v3_*.py).
"""
import hashlib
import json
from backend.driving.driving_contract import pb

VERSION='drive-score-2-experimental-1'
EPISODE_VERSION='driving-episodes-2.1'
DIMENSIONS={
    'longitudinal': {'signals':[3,29], 'types':[1,2,3,4,7]},
    'lateral': {'signals':[4,6,30,31], 'types':[5,6,8,11,12]},
    'regularity': {'signals':[1,3,4], 'types':[12,13,14,15]},
    'engine_transmission': {'signals':[2,9,10,11], 'types':[16,17,18,19,20,23]},
}
# Explicit reviewed relationships only; time overlap alone never merges unrelated events.
RELATIONS=[{1,2,7,9},{3,4,7,10,19},{5,6,8,11,12},{7,18}]


def build_episodes(events):
    observations=sorted((p for p in events if p.get('event')),key=lambda p:(
        p['identity']['device_id'],p['identity']['boot_id'],p['identity']['acquisition_session'],
        int(p['event']['start_us']),p['identity']['event_id']))
    parents=list(range(len(observations)))
    def find(i):
        while parents[i]!=i:
            parents[i]=parents[parents[i]];i=parents[i]
        return i
    def identity(p):
        return tuple(p['identity'][k] for k in ('device_id','boot_id','acquisition_session'))
    links=[]
    for i,p in enumerate(observations):
        e=p['event']
        for j in range(i):
            q=observations[j];f=q['event']
            if identity(p)!=identity(q): continue
            explicit=str(q['identity']['event_id']) in {str(x) for x in e.get('component_ids',[])} or str(p['identity']['event_id']) in {str(x) for x in f.get('component_ids',[])}
            overlap=max(int(e['start_us']),int(f['start_us']))<=min(int(e['end_us']),int(f['end_us']))
            related=any(e['type'] in pair and f['type'] in pair for pair in RELATIONS)
            # Compound references may reach back at most the firmware's five-second window.
            near=max(int(e['start_us']),int(f['start_us']))-min(int(e['end_us']),int(f['end_us']))<=5000000
            usable=p.get('analytics_usable',False) and q.get('analytics_usable',False)
            if explicit and near or overlap and related and usable:
                parents[find(i)]=find(j)
                links.append({'events':[p['identity']['event_id'],q['identity']['event_id']],
                    'reason':'explicit_component' if explicit else 'related_detector_overlap'})
    grouped={}
    for i,p in enumerate(observations): grouped.setdefault(find(i),[]).append(p)
    episodes=[]
    for members in grouped.values():
        keys=[p['identity'] for p in members]
        digest=hashlib.sha256(json.dumps([EPISODE_VERSION,keys],sort_keys=True).encode()).hexdigest()
        ids={p['identity']['event_id'] for p in members}
        episodes.append({'episode_id':digest,'version':EPISODE_VERSION,
            'identity_scope':dict(zip(('device_id','boot_id','acquisition_session'),identity(members[0]))),
            'start_us':str(min(int(p['event']['start_us']) for p in members)),
            'end_us':str(max(int(p['event']['end_us']) for p in members)),
            'members':keys,'links':[link for link in links if set(link['events'])<=ids],
            'types':sorted({p['event']['type'] for p in members}),
            'scoring_eligible':False,'confidence':'experimental_correlation'})
    return episodes


def evaluate(events, episodes, exposure, quality):
    fingerprint=hashlib.sha256(json.dumps([VERSION,events,exposure,quality],sort_keys=True).encode()).hexdigest()
    dimensions={}
    for name,requirements in DIMENSIONS.items():
        relevant=[ep for ep in episodes if set(ep['types'])&set(requirements['types'])]
        reasons=['model_not_calibrated','detectors_not_physically_validated','valid_signal_exposure_not_established']
        if not exposure.get('driving_seconds'): reasons.append('driving_exposure_unavailable')
        if quality.get('telemetry_coverage_percent') is None: reasons.append('trip_coverage_unknown')
        dimensions[name]={'score':None,'status':'unscorable','algorithm_version':VERSION,
            'required_signals':requirements['signals'],'required_detectors':requirements['types'],
            'minimum_requirements':'validated signals/detectors, measured valid exposure, calibrated normalization',
            'valid_exposure_seconds':None,'observed_driving_seconds':exposure.get('driving_seconds'),
            'observed_episode_ids':[ep['episode_id'] for ep in relevant], 'eligible_episode_ids':[],
            'normalized_metrics':None,'confidence':'insufficient','reasons':reasons}
    return {'version':VERSION,'status':'unscorable','label':'Non valutabile','overall':None,
        'calibrated':False,'dimensions':dimensions,'input_sha256':fingerprint,
        'episode_version':EPISODE_VERSION,'reasons':['model_not_calibrated'],
        'historical_scores_overwritten':False}


def health_intervals(c,device,boots):
    """Legacy cumulative counters provide no bounded healthy interval.

    New samples explicitly carry monotonic boundaries. Deltas recover after a
    historical error; reset/regression starts an unknown interval.
    """
    result=[]
    counters=('software_queue_drops','controller_overflow_observations','event_drops','serialization_failures','discontinuities')
    for boot in sorted(boots):
        previous={}
        for row in c.execute("SELECT payload FROM driving_packets WHERE device_id=? AND boot_id=? AND event_id='0' ORDER BY id",(device,boot)):
            b=pb.DrivingEventBatch.FromString(row[0]);h=b.health
            start=getattr(h,'interval_start_us',0);end=getattr(h,'observed_at_us',0)
            prior=previous.get(b.acquisition_session)
            delta={k:getattr(h,k)-getattr(prior,k) for k in counters} if prior else None
            bounded=bool(end and end>=start and prior and delta and min(delta.values())>=0 and start>=getattr(prior,'observed_at_us',0))
            result.append({'boot_id':boot,'acquisition_session':str(b.acquisition_session),
                'start_us':str(start) if end else None,'end_us':str(end) if end else None,
                'counter_deltas':delta,'status':'observed_no_counter_increase' if bounded and not any(delta.values()) else 'degraded' if bounded else 'unknown',
                'detector_coverage':'unknown; instantaneous capability mask is not interval exposure',
                'freshness_semantics':'repeated stale observations; never CAN loss'})
            previous[b.acquisition_session]=h
    return result
