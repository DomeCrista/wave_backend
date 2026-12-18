"""Read-only journey overview; user-supplied warm-engine fuel estimate.

The empirical raw-byte model is separate from DBC physical signal decoding.
No temperature correction, extrapolation across gaps or calibration claim.
"""
import logging

from backend.driving.brake_usage import MAX_FIX_AGE_US, BrakeUsage, pressure_bar
from backend.ingest.can_v5 import frame_json
from backend.ingest.decoder import parse_wire_envelope
from backend.driving.driving_v3_storage import summarize, trip_maneuvers
from backend.trips import signals as trip_signals

log = logging.getLogger(__name__)

MODEL = 'user_puretech_warm_v1'
PEAK_WINDOW_S = 30.   # picco di consumo: finestre di 30 s con almeno 150 m osservati
PEAK_MIN_KM = .15
RUNNING_RPM = 300     # below this the engine is not turning (rate 0 in fuel_rate)
FAST_KMH = 130.       # legal motorway limit: time above it is reported as such
AMBIENT_RANGE_C = (-40., 60.)  # 0x5B2 P146_Com_tEnvT (0.5 C/bit, -40 C); readings outside are a sensor fault
CORE_IDS = frozenset((0x208,0x38d,0x3cd,0x468,0x572,0x5b2))
SCAN_IDS = CORE_IDS | trip_signals.CAN_IDS   # frames kept while scanning (WI-163: plus the trip signal accumulators)


def fuel_rate(rpm, torque, pedal, air, speed):
    if rpm is None:return None
    if rpm < 300:return 0.0
    if torque is None or pedal is None:return None
    if pedal == 0 and torque <= 44 and rpm > 950:
        if speed is None:return None
        if speed > 10:return 0.0
    if air is None:return None
    return 0.22 + 0.00004936 * max(0, torque - 40) * rpm * (air / 64)


def frame_values(engine, wheels, load):
    """rpm, speed (km/h), wheel odometer (m) and fuel rate (L/h, estimate) from the raw 0x208, 0x38D and 0x468 payloads (None = missing)."""
    rpm=int.from_bytes(engine[:2],'big')/8 if engine else None
    if rpm is not None and rpm>8191.75:rpm=None
    speed=int.from_bytes(wheels[:2],'big')*.01 if wheels else None
    if speed is not None and speed>655.34:speed=None
    wheel=int.from_bytes(wheels[2:4],'big')*.1 if wheels else None
    return rpm,speed,wheel,fuel_rate(rpm,engine[2] if engine else None,engine[3] if engine else None,load[2] if load else None,speed)


def wheel_delta(a, b, dt, speed):
    if a is None or b is None:return None
    delta=b-a
    if delta < 0 and a > 5898 and b < 655:delta+=6553.6
    if 0 <= delta <= speed / 3.6 * dt + 20:return delta / 1000
    return None


def calculate(history, device, trip_id):
    with history.storage.reader() as c:
        trip=history.snapshots(c, device).get(str(trip_id))
        if trip is None:raise ValueError('unknown physical trip')
        clock=history.clock(c,device,trip['segments'])
        rows=history.observation_rows(c,device,trip['segments'])
        # V5 parts are one acquisition, not successive elapsed intervals.
        groups={}
        for r in rows:groups.setdefault((r['boot_id'],r['acquired_us']),[]).append(r)
        groups=sorted(groups.values(),key=lambda rs:int(rs[0]['acquired_us'])+int(clock['offsets_us'][rs[0]['boot_id']]))
        cache={};scope=None;previous=None;speed_sum=rpm_sum=speed_seconds=rpm_seconds=0.
        liters=fuel_seconds=fuel_distance=0.;fuel_distance_seconds=0.
        paths=[];path=None;last_fix=None;last_fix_scope=None
        speed_max=rpm_max=peak_l100=None;win_l=win_d=win_t=0.
        eco={'idle_s':0.,'idle_l':0.,'stop_s':0.,'stops':0,'coast_s':0.,'fast_s':0.,'moving_s':0.}
        run_seen=False;off_run=0.;ambient=[]
        cabin_seen=in_stt=False;stt_s=0.;stt_count=0
        brakes=BrakeUsage();fix_pos=None   # 0x3CD master cylinder pressure (WI-151)
        scan=trip_signals.Scan()   # climate, tyres, grip, drive mode, coverage, elevation, speed limit (WI-163)
        for parts in groups:
            r=parts[0];t=int(r['acquired_us']);boot=r['boot_id']
            segment=next((s for s in trip['segments'] if s['boot_id']==boot and int(s['start_us'])<=t<=int(s['end_us'])),None)
            if not segment:continue
            key=(boot,segment['start_us'],segment['end_us'])
            if scope!=key:cache={};previous=None;scope=key;win_l=win_d=win_t=0.;brakes.new_scope();fix_pos=None;scan.new_scope()
            envelopes=[];received=None
            for part in parts:
                payload=c.execute('SELECT raw_payload,received_at_ms FROM messages WHERE id=?',(part['message_id'],)).fetchone()
                if not payload:continue
                if payload[1] is not None and (received is None or payload[1]>received):received=payload[1]
                e=parse_wire_envelope(payload[0]);envelopes.append(e)
                for f in frame_json(e):
                    acquired=t-f['age_ms']*1000
                    if (f['can_id'] not in SCAN_IDS or f['extended'] or f['rtr'] or not f['observed']
                        or not 0<=f['age_ms']<=2000 or acquired<int(segment['start_us'])):continue
                    old=cache.get(f['can_id'])
                    if old is None or acquired>=old[0]:cache[f['can_id']]=(acquired,bytes.fromhex(f['data_hex']))
            def frame(can_id, length):
                value=cache.get(can_id)
                return value[1] if value and 0<=t-value[0]<=2000000 and len(value[1])>=length else None
            engine=frame(0x208,8);wheels=frame(0x38d,8);load=frame(0x468,6)
            cabin=frame(0x572,1)
            cabin=(cabin[0]>>2)&3 if cabin else None   # POWERTRAIN_STATE_CABIN_SIDE: 3 = engine stopped by Stop&Start, 0 = engine off
            env=cache.get(0x5b2)
            if env and len(env[1])>=3:
                celsius=env[1][2]*.5-40
                if AMBIENT_RANGE_C[0]<=celsius<=AMBIENT_RANGE_C[1] and (not ambient or ambient[-1][0]!=env[0]):ambient.append((env[0],celsius))
            rpm,speed,wheel,rate=frame_values(engine,wheels,load)
            current={'t':t,'speed':speed,'rpm':rpm,'rate':rate,'wheel':wheel,'cabin':cabin}
            if previous:
                dt=(t-previous['t'])/1e6
                if 0<dt<=2:
                    if speed is not None and previous['speed'] is not None:
                        speed_sum+=(speed+previous['speed'])*.5*dt;speed_seconds+=dt
                        steady=min(speed,previous['speed']);speed_max=steady if speed_max is None else max(speed_max,steady)
                    if rpm is not None and previous['rpm'] is not None:
                        rpm_sum+=(rpm+previous['rpm'])*.5*dt;rpm_seconds+=dt
                        steady=min(rpm,previous['rpm']);rpm_max=steady if rpm_max is None else max(rpm_max,steady)
                    ps,pr=previous['speed'],previous['rpm']
                    pc=previous['cabin']
                    if pc is not None:
                        # The ECU itself says "engine stopped by Stop&Start": exact time, no inference from rpm.
                        cabin_seen=True
                        if pc==3 and (ps is None or ps<1):
                            stt_s+=dt
                            if not in_stt:stt_count+=1
                        in_stt=pc==3
                    if ps is not None and pr is not None:
                        if pr>=RUNNING_RPM and pc!=3:
                            if run_seen and off_run>=1:eco['stop_s']+=off_run;eco['stops']+=1
                            run_seen=True;off_run=0.
                            if ps<1:
                                eco['idle_s']+=dt;eco['idle_l']+=(previous['rate'] or 0)*dt/3600
                            else:
                                eco['moving_s']+=dt
                                if previous['rate']==0.0 and ps>10:eco['coast_s']+=dt
                                if ps>FAST_KMH:eco['fast_s']+=dt
                        elif run_seen and ps<1:off_run+=dt
                    if rate is not None and previous['rate'] is not None:
                        liters+=previous['rate']*dt/3600;fuel_seconds+=dt
                        if speed is not None and previous['speed'] is not None:
                            distance=wheel_delta(previous['wheel'],wheel,dt,max(speed,previous['speed']))
                            if distance is None:distance=(speed+previous['speed'])*.5*dt/3600
                            fuel_distance+=distance;fuel_distance_seconds+=dt
                            win_l+=previous['rate']*dt/3600;win_d+=distance;win_t+=dt
                            if win_t>=PEAK_WINDOW_S:
                                if win_d>=PEAK_MIN_KM:
                                    v=win_l/win_d*100;peak_l100=v if peak_l100 is None else max(peak_l100,v)
                                win_l=win_d=win_t=0.
            previous=current
            for part in parts:
                if part['latitude'] is None or part['longitude'] is None or part['gps_acquired_us'] is None:continue
                fix=int(part['gps_acquired_us']);lat=part['latitude'];lon=part['longitude']
                if not (0<=t-fix<=3000000 and int(segment['start_us'])<=fix<=int(segment['end_us']) and -85.05112878<=lat<=85.05112878 and -180<=lon<=180):continue
                if last_fix_scope==key and last_fix is not None and fix<=last_fix:continue
                if last_fix_scope!=key or last_fix is None or fix-last_fix>3000000:path=[];paths.append(path)
                path.append([lon,lat]);last_fix=fix;last_fix_scope=key;fix_pos=(lat,lon,fix)
            position=fix_pos[:2] if fix_pos and 0<=t-fix_pos[2]<=MAX_FIX_AGE_US else None
            brakes.add(t,pressure_bar(frame(0x3cd,7)),speed,position)
            scan.add(trip_signals.Sample(t,frame,cache,speed,rpm,rate,wheel,position,envelopes,received,
                (t+int(clock['offsets_us'][boot])-int(clock['origin_us']))/1000))
        duration=clock['duration_ms']/1000
        if stt_count:eco['stop_s']=stt_s;eco['stops']=stt_count   # ECU state when the car reports it, rpm inference otherwise
        if peak_l100 is None and win_d>=PEAK_MIN_KM:peak_l100=win_l/win_d*100   # viaggio più corto di una finestra
        # Ratio requires fuel and distance over the exact same observed time.
        comparable=fuel_seconds>0 and abs(fuel_distance_seconds-fuel_seconds)<1e-6
        return {'trip_id':trip_id,'version':history.etag(trip),
            'events_total':len(history.event_rows(c,device,trip['segments'])),
            'maneuvers_total':summarize(trip_maneuvers(c,device,trip['segments'])),
            'speed_mean_kmh':speed_sum/speed_seconds if speed_seconds else None,
            'rpm_mean':rpm_sum/rpm_seconds if rpm_seconds else None,
            'speed_observed_seconds':speed_seconds,'rpm_observed_seconds':rpm_seconds,
            'speed_max_kmh':speed_max,'rpm_max':rpm_max,'duration_seconds':duration,
            'fuel':{'model':MODEL,'status':'estimated' if fuel_seconds else 'unavailable',
                'liters':liters if fuel_seconds else None,
                'l_per_100km':liters/fuel_distance*100 if comparable and fuel_distance>0 else None,
                'peak_l_per_100km':peak_l100 if comparable else None,
                'distance_km':fuel_distance if comparable else None,'observed_seconds':fuel_seconds,
                'coverage_percent':min(100,fuel_seconds/duration*100) if duration else None,
                'temperature_correction':False,'calibration':'user_supplied_not_physically_validated'},
            'eco':eco,'brake':brakes.result(),'signals':scan.result(),
            'ambient_c':{'mean':sum(v for _,v in ambient)/len(ambient),'min':min(v for _,v in ambient),'max':max(v for _,v in ambient)} if ambient else None,
            'route':{'paths':paths,'points':sum(len(p) for p in paths),'scope':'observed_GNSS','gaps_preserved':True}}


def calculate_cached(history, store, device, trip_id):
    """`calculate` con la panoramica salvata dei viaggi `COMPLETED` (WI-175, ADR-0160); `store=None` = comportamento di prima.

    Se manca o è obsoleta calcola, salva e restituisce. Un solo calcolo alla volta per viaggio. Un salvataggio che fallisce
    non toglie il risultato: l'errore va nel log."""
    if store is None:
        return calculate(history, device, trip_id)
    with history.storage.reader() as c:
        trip = history.snapshots(c, device).get(str(trip_id))
    if trip is None:
        raise ValueError('unknown physical trip')
    if trip['state'] != 'COMPLETED':
        return calculate(history, device, trip_id)   # in corso o parziale: mai salvato
    with store.trip_lock(trip['id']):
        found = store.get(history, device, trip)
        if found is not None:   # anche chi ha aspettato un altro calcolo arriva qui
            store.hits += 1
            return found
        try:
            overview = calculate(history, device, trip_id)
        except Exception:
            store.errors['compute'] += 1
            raise
        store.computed += 1
        try:
            store.put(device, trip, overview)
        except Exception:  # noqa: BLE001 - il risultato c'è: la pagina non deve dipendere dal salvataggio
            store.errors['save'] += 1
            log.exception('overview of trip %s not saved', trip_id)
        return overview
