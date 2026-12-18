"""Paginated navigation of recorded data, with exact boot clocks and visible gaps."""
import csv
import io
import json
import math
import re
from types import SimpleNamespace
from backend.trips.trip_history import encode_cursor,decode_cursor,fingerprint
from backend.trips.trip_overview import frame_values
from backend.trips.speed_limit import decode_5f2
from backend.driving.driving_contract import PROFILE,SIGNAL_META,SUPPORTED_DETECTORS

# Signals of the 3D vehicle model on the replay: the same ones LiveModel.vehicleSignals reads (live-model.js).
VEHICLE_SIGNALS=frozenset({(1042,'DOORS_STATUS'),(1042,'P013_MainBrake'),(1394,'DRIVER_SEATBELT'),(1394,'PASSENGER_SEATBELT'),
    (1554,'ETAT_FEUX_CROIST'),(1554,'ETAT_FEUX_ROUTE'),(1106,'TURN_SIGNAL_STATUS'),(1554,'CDE_CLG_ET_HDC'),(781,'P263_VehV_VPsvValWhlFrtL'),
    (1067,'DISTANCE_TO_LEFT_LINE'),(1067,'LEFT_LINE_TYPE'),(1067,'LEFT_LINE_VALIDITY_LKA'),
    (1067,'LEFT_LINE_ESTIMATED_CURVATURE'),(1067,'LEFT_LINE_CURVATURE_DERIVATIVE'),(1067,'LEFT_LINE_HEADING_ANGLE'),
    (1099,'DISTANCE_TO_RIGHT_LINE'),(1099,'RIGHT_LINE_TYPE'),(1099,'RIGHT_LINE_VALIDITY_LKA'),
    (1099,'RIGHT_LINE_ESTIMATED_CURVATURE'),(1099,'RIGHT_LINE_CURVATURE_DERIVATIVE'),(1099,'RIGHT_LINE_HEADING_ANGLE'),
    (773,'ANGLE'),(1394,'REVERSE_STATUS'),(909,'ACCEL_LONGI_ROUES'),(973,'BRAKE_PRESSURE'),
    (781,'P264_VehV_VPsvValWhlFrtR'),(781,'P265_VehV_VPsvValWhlBckL'),(781,'P266_VehV_VPsvValWhlBckR'),
    (845,'P147_Com_bESPIntvActv'),(845,'P353_StbIntv_bESPExclvIntvActv'),(845,'P352_StbIntv_bTCSIntvActv'),(1293,'P351_Com_bABSIntvActv'),
    (1035,'SECONDARY_LEFT_LINE_DISTANCE'),(1035,'SECONDARY_LEFT_LINE_TYPE'),(1035,'SECONDARY_LEFT_LINE_LKA_STATUS'),
    (1035,'SECONDARY_RIGHT_LINE_DISTANCE'),(1035,'SECONDARY_RIGHT_LINE_TYPE'),(1035,'SECONDARY_RIGHT_LINE_LKA_STATUS')})
VEHICLE_CAN_IDS=tuple(sorted({can_id for can_id,_ in VEHICLE_SIGNALS}))
# Raw frames of the fuel-rate estimate (trip_overview.frame_values): engine 0x208, wheels 0x38D, load 0x468. Not sent as signals.
FUEL_CAN_IDS=(0x208,0x38d,0x468)
# Speed limit read by the front camera (WI-173): 0x5F2, held from the last frame of the trip (PARTIAL snapshots send it only when it changes).
LIMIT_CAN_ID=0x5f2
MAX_LIMIT_CHANGES=5000

class TripReplayService:
    def __init__(self,history,decoder=None):self.history=history;self.storage=history.storage;self.decoder=decoder

    @staticmethod
    def time_ms(clock,boot,acquired_us):
        return (int(acquired_us)+int(clock['offsets_us'][boot])-int(clock['origin_us']))/1000

    def context(self,c,device,trip_id):
        p=self.history.snapshots(c,device).get(str(trip_id))
        if not p:raise ValueError('unknown physical trip')
        return p,self.history.clock(c,device,p['segments'])

    def samples(self,device,trip_id,from_ms=0,to_ms=None,limit=500,cursor=None,vehicle=False):
        if not 1<=limit<=2000:raise ValueError('replay limit1..2000')
        if not isinstance(from_ms,(int,float)) or not math.isfinite(from_ms) or from_ms<0:raise ValueError('invalid replay start')
        with self.storage.reader() as c:
            p,clock=self.context(c,device,trip_id)
            to_ms=min(clock['duration_ms'],from_ms+30000) if to_ms is None else to_ms
            if not isinstance(to_ms,(int,float)) or not math.isfinite(to_ms) or to_ms<from_ms:raise ValueError('invalid replay end')
            scope=[device,trip_id,self.history.etag(p),from_ms,to_ms];anchor=None
            watermark=c.execute('SELECT COALESCE(MAX(id),0) FROM messages WHERE device_id=?',(device,)).fetchone()[0]
            if cursor:
                token=decode_cursor(cursor)
                if token.get('scope')!=scope:raise ValueError('replay cursor scope/version conflict')
                anchor=token.get('anchor');watermark=token.get('watermark')
                if not isinstance(anchor,list) or len(anchor)!=2 or any(type(v) is not int for v in anchor) or type(watermark) is not int or not 0<=watermark<2**63:raise ValueError('invalid replay cursor anchor')
            rows={}
            for s in clock['segments']:
                offset=int(clock['offsets_us'][s['boot_id']]);origin=int(clock['origin_us'])
                a=max(int(s['start_us']),origin+math.ceil(from_ms*1000)-offset)
                b=min(int(s['end_us']),origin+math.floor(to_ms*1000)-offset)
                if anchor is not None:a=max(a,int(anchor[0])+origin-offset)
                if a>b:continue
                candidates=c.execute('''SELECT o.* FROM driving_trip_observations o WHERE o.device_id=? AND o.boot_id=? AND o.message_id<=?
                    AND (length(acquired_us)>? OR (length(acquired_us)=? AND acquired_us>=?))
                    AND (length(acquired_us)<? OR (length(acquired_us)=? AND acquired_us<=?))
                    ORDER BY length(acquired_us),acquired_us,message_id LIMIT ?''',
                    (device,s['boot_id'],watermark,len(str(a)),len(str(a)),str(a),len(str(b)),len(str(b)),str(b),limit+2)).fetchall()
                for row in candidates:
                    r=dict(row);relative=int(r['acquired_us'])+offset-origin
                    key=[relative,r['message_id']]
                    if anchor is not None and key<=anchor:continue
                    r.update(t_ms=relative/1000,relative_us=str(relative),segment_key=f"{s['boot_id']}:{s['start_us']}:{s['end_us']}")
                    rows[r['message_id']]=r
            ordered=sorted(rows.values(),key=lambda r:(int(r['relative_us']),r['message_id']))
            vehicle_by_message={};fuel_by_message={};limit_by_message={}
            if vehicle:
                for boot in {r['boot_id'] for r in ordered[:limit]}:
                    mine=[r for r in ordered[:limit] if r['boot_id']==boot]
                    vehicle_by_message.update(self.vehicle_frames(c,device,boot,mine,p,clock))
                    fuel_by_message.update(self.fuel_rates(c,device,boot,mine))
                    limit_by_message.update(self.speed_limits(c,device,boot,mine,p))
            result=[]
            for r in ordered[:limit]:
                measured=[]
                metadata=c.execute('SELECT decoder_dbc_sha256 FROM messages WHERE id=?',(r['message_id'],)).fetchone()
                for v in c.execute('SELECT signal_id,value,quality,source,age_ms FROM measurements WHERE message_id=?',(r['message_id'],)):
                    wire={1:2,2:1,4:9,5:7}.get(v['signal_id'])
                    if wire is None:continue
                    acquired=int(r['acquired_us'])-int(v['age_ms'])*1000
                    if acquired<0:continue
                    if not any(s['boot_id']==r['boot_id'] and int(s['start_us'])<=acquired<=int(s['end_us']) for s in p['segments']):continue
                    mapping=next((key for key,signal_id in self.decoder.semantic_mappings.items() if signal_id==v['signal_id']),None) if self.decoder and metadata and metadata[0]==self.decoder.dbc_sha256 else None
                    measured.append({'signal':wire,'value':v['value'] if v['quality']==1 and v['age_ms']<=2000 else None,
                        'unit':SIGNAL_META[wire]['unit'],'quality':v['quality'],'age_ms':v['age_ms'],'acquired_us':str(acquired),
                        't_ms':self.time_ms(clock,r['boot_id'],acquired),'source':'persisted_semantic_measurement','physical_validation':'pending',
                        'source_can_id':mapping[0] if mapping else None,'dbc_signal':mapping[1] if mapping else None,
                        'source_mapping':'verified decoder hash' if mapping else 'historical semantic source; exact mapping not established',
                        'semantic_note':'backend vehicle-speed may be front-left wheel proxy; distinct from firmware direct speed' if wire==1 else None})
                gps=None
                if r['longitude'] is not None and r['latitude'] is not None and r['gps_acquired_us'] is not None:
                    age=int(r['acquired_us'])-int(r['gps_acquired_us'])
                    if 0<=age<=3000000 and -90<=r['latitude']<=90 and -180<=r['longitude']<=180:
                        gps={'longitude':r['longitude'],'latitude':r['latitude'],'acquired_us':r['gps_acquired_us'],
                            't_ms':self.time_ms(clock,r['boot_id'],r['gps_acquired_us']),'age_us':str(age),'source':'recorded_GNSS_same_boot'}
                item={'message_id':r['message_id'],'boot_id':r['boot_id'],'acquired_us':r['acquired_us'],
                    'utc_us':r['utc_us'],'t_ms':r['t_ms'],'segment_key':r['segment_key'],'gps':gps,'signals':measured,
                    'gap_before':bool(result and (r['segment_key']!=result[-1]['segment_key'] or r['t_ms']-result[-1]['t_ms']>2000))}
                if vehicle:
                    item['vehicle']=vehicle_by_message.get(r['message_id'],[]);item['fuel_rate_lh']=fuel_by_message.get(r['message_id'])
                    item['speed_limit']=limit_by_message.get(r['message_id'])
                result.append(item)
            more=len(ordered)>limit;last=ordered[limit-1] if more else None
            return {'items':result,'next_cursor':encode_cursor({'scope':scope,'anchor':[int(last['relative_us']),last['message_id']],'watermark':watermark}) if last else None,
                'clock':clock,'version':self.history.etag(p),'from_ms':from_ms,'to_ms':to_ms,
                'interpolation':False,'gap_limit_ms':2000,'source_watermark':watermark}

    def vehicle_frames(self,c,device,boot,messages,p,clock):
        """Vehicle values of the messages of one boot: decoded now from the CAN snapshot frames, then whatever dbc_measurements adds.

        The frames come first: dbc_measurements only has what the decoder knew when the trip was recorded, so older trips miss doors and lanes
        there. Messages without snapshots (schema before v5) have their values only in that table. The page applies the Live rule to all of them."""
        if not messages:return {}
        found={}
        in_trip=lambda acquired:any(s['boot_id']==boot and int(s['start_us'])<=acquired<=int(s['end_us']) for s in p['segments'])
        message_ids=[m['message_id'] for m in messages]
        marks=','.join('?'*len(VEHICLE_CAN_IDS))
        rows=[] if not self.decoder else c.execute(f'''SELECT p.message_id,f.can_id,f.data,f.last_seen FROM can_snapshot_parts_v5 p
            JOIN can_snapshot_frames_v5 f ON f.device=p.device AND f.boot=p.boot AND f.snapshot=p.snapshot AND f.part=p.part
            WHERE p.device=? AND p.boot=? AND p.message_id BETWEEN ? AND ? AND f.extended=0 AND f.rtr=0 AND f.can_id IN ({marks})''',
            (device,boot,min(message_ids),max(message_ids),*VEHICLE_CAN_IDS)).fetchall()
        wanted=set(message_ids)
        for row in rows:
            if row['message_id'] not in wanted:continue
            acquired=int(row['last_seen'])*1000
            if not in_trip(acquired):continue
            frame=SimpleNamespace(can_id=row['can_id'],data=bytes(row['data']),observed=True,rtr=False,extended=False,age_ms=0)
            for m in self.decoder.decode([frame]).measurements:
                if (row['can_id'],m.signal_name) in VEHICLE_SIGNALS:
                    found.setdefault(row['message_id'],[]).append({'can_id':row['can_id'],'signal_name':m.signal_name,'value':m.value,
                        'quality':m.quality,'t_ms':self.time_ms(clock,boot,acquired)})
        for m in messages:
            have={v['signal_name'] for v in found.get(m['message_id'],[])}
            for v in c.execute(f'SELECT can_id,signal_name,value,quality,age_ms FROM dbc_measurements WHERE message_id=? AND can_id IN ({marks})',(m['message_id'],*VEHICLE_CAN_IDS)):
                if (v['can_id'],v['signal_name']) not in VEHICLE_SIGNALS or v['signal_name'] in have:continue
                acquired=int(m['acquired_us'])-int(v['age_ms'])*1000
                if acquired<0 or not in_trip(acquired):continue
                found.setdefault(m['message_id'],[]).append({'can_id':v['can_id'],'signal_name':v['signal_name'],'value':v['value'],
                    'quality':v['quality'],'t_ms':self.time_ms(clock,boot,acquired)})
        return found

    def speed_limits(self,c,device,boot,messages,p):
        """Camera speed limit held at each message (WI-173): {kmh, state, robust} from the last 0x5F2 frame of the trip up to that message.

        Frames before the page count too (one scan of the boot's 0x5F2 frames, ~40 ms on a long boot), so a page that starts
        mid-stretch keeps its limit. No frame yet = no key."""
        if not messages:return {}
        ids=sorted(m['message_id'] for m in messages)
        in_trip=lambda seen:any(s['boot_id']==boot and int(s['start_us'])<=int(seen)*1000<=int(s['end_us']) for s in p['segments'])
        rows=c.execute('''SELECT p.message_id,f.data,f.last_seen FROM can_snapshot_parts_v5 p
            JOIN can_snapshot_frames_v5 f ON f.device=p.device AND f.boot=p.boot AND f.snapshot=p.snapshot AND f.part=p.part
            WHERE p.device=? AND p.boot=? AND f.extended=0 AND f.rtr=0 AND f.can_id=? AND p.message_id<=? ORDER BY p.message_id''',
            (device,boot,LIMIT_CAN_ID,ids[-1])).fetchall()
        out={};held=None;k=0
        for mid in ids:
            while k<len(rows) and rows[k]['message_id']<=mid:
                if in_trip(rows[k]['last_seen']):
                    f=decode_5f2(bytes(rows[k]['data']))
                    if f:held={'kmh':f['limit_kmh'],'state':f['state'],'robust':f['robust']}
                k+=1
            if held:out[mid]=held
        return out

    def limit_timeline(self,device,trip_id,max_items=MAX_LIMIT_CHANGES):
        """Camera speed limit of the whole trip as its changes (GUI-099): [{t_ms, kmh, state, robust}] on the replay clock, one scan of
        the 0x5F2 frames of each boot (PARTIAL snapshots send the frame only when it changes). Bounded: at most `max_items` changes;
        `truncated` says when the tail is missing. Positions are never included."""
        with self.storage.reader() as c:
            p,clock=self.context(c,device,trip_id)
            items=[];truncated=False
            for boot in dict.fromkeys(s['boot_id'] for s in clock['segments']):
                segs=[(int(s['start_us']),int(s['end_us'])) for s in p['segments'] if s['boot_id']==boot]
                rows=c.execute('''SELECT f.data,f.last_seen FROM can_snapshot_parts_v5 p
                    JOIN can_snapshot_frames_v5 f ON f.device=p.device AND f.boot=p.boot AND f.snapshot=p.snapshot AND f.part=p.part
                    WHERE p.device=? AND p.boot=? AND f.extended=0 AND f.rtr=0 AND f.can_id=? ORDER BY f.last_seen,p.message_id''',
                    (device,boot,LIMIT_CAN_ID)).fetchall()
                last=None
                for row in rows:
                    seen=int(row['last_seen'])*1000
                    if not any(a<=seen<=b for a,b in segs):continue
                    f=decode_5f2(bytes(row['data']))
                    if not f:continue
                    key=(f['limit_kmh'],f['state'])
                    if key==last:continue
                    last=key
                    if len(items)>=max_items:truncated=True;break
                    items.append({'t_ms':round(self.time_ms(clock,boot,seen),1),'kmh':f['limit_kmh'],'state':f['state'],'robust':f['robust']})
            items.sort(key=lambda x:x['t_ms'])
            return {'items':items,'truncated':truncated,'source':'camera','version':self.history.etag(p),'duration_ms':clock['duration_ms']}

    def fuel_rates(self,c,device,boot,messages):
        """Fuel rate (L/h, estimate of trip_overview.fuel_rate) of each message from the 0x208/0x38D/0x468 frames of its CAN snapshot.

        A frame counts only if it was seen within 2 s before the message, as in the trip overview. No snapshot (schema before v5) = no value."""
        if not messages:return {}
        acquired={m['message_id']:int(m['acquired_us']) for m in messages};frames={}
        rows=c.execute(f'''SELECT p.message_id,f.can_id,f.data,f.last_seen FROM can_snapshot_parts_v5 p
            JOIN can_snapshot_frames_v5 f ON f.device=p.device AND f.boot=p.boot AND f.snapshot=p.snapshot AND f.part=p.part
            WHERE p.device=? AND p.boot=? AND p.message_id BETWEEN ? AND ? AND f.extended=0 AND f.rtr=0 AND f.can_id IN ({','.join('?'*len(FUEL_CAN_IDS))})''',
            (device,boot,min(acquired),max(acquired),*FUEL_CAN_IDS)).fetchall()
        for row in rows:
            t=acquired.get(row['message_id'])
            if t is None or not 0<=t-int(row['last_seen'])*1000<=2000000:continue
            frames.setdefault(row['message_id'],{})[row['can_id']]=bytes(row['data'])
        out={}
        for mid,f in frames.items():
            engine,wheels,load=f.get(0x208),f.get(0x38d),f.get(0x468)
            rate=frame_values(engine if engine and len(engine)>=8 else None,wheels if wheels and len(wheels)>=8 else None,load if load and len(load)>=6 else None)[3]
            if rate is not None:out[mid]=round(rate,3)
        return out

    def events(self,device,trip_id,limit=100,cursor=None):
        if not 1<=limit<=500:raise ValueError('event limit1..500')
        with self.storage.reader() as c:
            p,clock=self.context(c,device,trip_id)
            scope=[device,trip_id,self.history.etag(p)];anchor=None
            if cursor:
                token=decode_cursor(cursor)
                if token.get('scope')!=scope:raise ValueError('event cursor scope/version conflict')
                anchor=token.get('anchor')
                if not isinstance(anchor,list) or len(anchor)!=2 or not isinstance(anchor[0],(int,float)) or not math.isfinite(anchor[0]) or type(anchor[1]) is not int:raise ValueError('invalid event cursor anchor')
            events=self.history.event_rows(c,device,p['segments'])
            for e in events:
                boot=e['identity']['boot_id'];summary=e['event']
                e['timeline']={'start_ms':self.time_ms(clock,boot,summary['start_us']),
                    'end_ms':self.time_ms(clock,boot,summary['end_us']),
                    'peak_ms':self.time_ms(clock,boot,summary['peak_us']) if 'peak_us' in summary else None}
                e['location']=self.history.analytics.location(device,e)
            events.sort(key=lambda e:(e['timeline']['start_ms'],e['id']))
            if anchor is not None:events=[e for e in events if [e['timeline']['start_ms'],e['id']]>anchor]
            page=events[:limit]
            return {'items':page,'next_cursor':encode_cursor({'scope':scope,'anchor':[page[-1]['timeline']['start_ms'],page[-1]['id']]}) if len(events)>limit else None,
                'ordering':'acquisition_time','clock':clock,'version':self.history.etag(p)}

    def maneuvers(self,device,trip_id,limit=200,offset=0):
        """Driving v3 maneuvers of a physical trip, placed on the replay clock. None if the trip does not exist."""
        if not 1<=limit<=500 or not 0<=offset<=1000000:raise ValueError('limit 1..500 and offset 0..1000000 required')
        from backend.driving.driving_v3_storage import trip_maneuvers,summarize
        with self.storage.reader() as c:
            p=self.history.snapshots(c,device).get(str(trip_id))
            if not p:return None
            clock=self.history.clock(c,device,p['segments']);items=trip_maneuvers(c,device,p['segments']);version=self.history.etag(p)
        for item in items:
            boot=item['identity']['boot_id'];start=int(item['start_us'])
            item['timeline']={'start_ms':self.time_ms(clock,boot,start),
                'end_ms':self.time_ms(clock,boot,start+item['duration_ms']*1000)} if boot in clock['offsets_us'] else None
        return {'items':items[offset:offset+limit],'summary':summarize(items),'clock':clock,'version':version,'limit':limit,'offset':offset}

    def diagnostics(self,device,trip_id,limit=100,offset=0):
        if not 1<=limit<=500 or offset<0:raise ValueError('invalid diagnostics page')
        with self.storage.reader() as c:
            p,_=self.context(c,device,trip_id);boots={s['boot_id'] for s in p['segments']}
            rows=[]
            for boot in boots:
                rows.extend(dict(id=r['id'],**json.loads(r['projection'])) for r in c.execute('SELECT id,projection FROM driving_events WHERE device_id=? AND boot_id=? AND start_us IS NULL ORDER BY id',(device,boot)))
            rows.sort(key=lambda r:r['id'])
            return {'items':rows[offset:offset+limit],'total':len(rows),
                'association':'same boot only; unknown event time, not assigned to the trip timeline'}

    def evidence_signals(self,device,trip_id,from_ms,to_ms,limit=1000,cursor=None):
        if not 1<=limit<=2000 or not all(math.isfinite(v) for v in (from_ms,to_ms)) or from_ms<0 or to_ms<from_ms:raise ValueError('invalid evidence window')
        with self.storage.reader() as c:
            p,clock=self.context(c,device,trip_id)
            scope=[device,trip_id,self.history.etag(p),from_ms,to_ms];anchor=None
            if cursor:
                token=decode_cursor(cursor)
                if token.get('scope')!=scope:raise ValueError('signal cursor scope/version conflict')
                anchor=token.get('anchor')
                if not isinstance(anchor,list) or len(anchor)!=5 or not isinstance(anchor[0],(int,float)) or not math.isfinite(anchor[0]) or not all(isinstance(anchor[i],str) for i in (1,2)) or not all(type(anchor[i]) is int for i in (3,4)):raise ValueError('invalid signal cursor anchor')
            output={}
            for row in self.history.event_rows(c,device,p['segments']):
                e=row['event'];boot=row['identity']['boot_id']
                for packet in c.execute('SELECT * FROM driving_packets WHERE device_id=? AND boot_id=? AND session=? AND event_id=? AND revision=? ORDER BY chunk_index',
                        (device,boot,row['identity']['acquisition_session'],row['identity']['event_id'],row['revision'])):
                    decoded=self.history.reassembly.packet_json(packet)['decoded']
                    if decoded['signal_profile']!=PROFILE or decoded['detector_version'] not in SUPPORTED_DETECTORS:continue
                    samples=list(decoded.get('context',[]))
                    if 'event' in decoded:
                        samples += [decoded['event'][k] for k in ('before','after') if k in decoded['event']]
                        samples += [{'values':decoded['event'].get('peak_values',[])}]
                    for sample in samples:
                        for value in sample['values']:
                            t=self.time_ms(clock,boot,value['acquired_us']);signal=value['signal']
                            if not from_ms<=t<=to_ms:continue
                            segment=next((s for s in p['segments'] if s['boot_id']==boot and int(s['start_us'])<=int(value['acquired_us'])<=int(s['end_us'])),None)
                            if segment is None:continue
                            key=[t,boot,value['acquired_us'],signal,value['source_can_id']]
                            if anchor is not None and key<=anchor:continue
                            valid=value['validity']=='valid'
                            output[tuple(key)]={**value,'value':value['value'] if valid else None,'recorded_value':value['value'],
                                't_ms':t,'boot_id':boot,'source':'driving_context_or_peak','physical_validation':'experimental',
                                'segment_key':f"{boot}:{segment['start_us']}:{segment['end_us']}",
                                'valid_for_plot':valid,'event_id':row['identity']['event_id']}
            ordered=sorted(output);page=ordered[:limit]
            return {'items':[output[k] for k in page],'next_cursor':encode_cursor({'scope':scope,'anchor':list(page[-1])}) if len(ordered)>limit else None,
                'interpolation':False,'capture':'selected/decimated event evidence, not continuous bus','clock':clock,'version':self.history.etag(p)}

    def export(self,device,trip_id,kind,limit=1000,cursor=None):
        if not 1<=limit<=2000:raise ValueError('export limit1..2000')
        detail=self.history.detail(device,trip_id)
        if kind=='metadata':return {'filename':f'trip-{trip_id}.json','content_type':'application/json','content':json.dumps(detail,ensure_ascii=False,indent=2),'next_cursor':None,'scope':'logical_metadata_and_observed_statistics'}
        if kind in ('events-json','events-csv'):
            page=self.events(device,trip_id,min(limit,500),cursor)
            if kind=='events-json':content=json.dumps(page['items'],ensure_ascii=False,indent=2);mime='application/json';ext='json'
            else:
                fields=['event_id','boot_id','acquisition_session','type','severity','start_us','end_us','peak_metric','unit','received_chunks','expected_chunks','reasons']
                rows=[dict(event_id=e['identity']['event_id'],boot_id=e['identity']['boot_id'],acquisition_session=e['identity']['acquisition_session'],
                    **{k:e['event'][k] for k in ('type','severity','start_us','end_us','peak_metric')},unit=e['metric']['unit'],received_chunks=e['received_chunks'],expected_chunks=e['expected_chunks'],reasons='|'.join(e['reasons'])) for e in page['items']]
                content=self.csv(fields,rows,not cursor);mime='text/csv';ext='csv'
            return {'filename':f'trip-{trip_id}-events.{ext}','content_type':mime,'content':content,'next_cursor':page['next_cursor'],'scope':'received_event_summaries'}
        if kind=='track-geojson':
            page=self.samples(device,trip_id,0,detail['statistics']['duration_ms'],limit,cursor)
            features=[];part=[];prev=None
            def flush():
                if part:features.append({'type':'Feature','properties':{'source':'recorded_GNSS','interpolated':False},'geometry':{'type':'LineString' if len(part)>1 else 'Point','coordinates':list(part) if len(part)>1 else part[0]}})
            for s in page['items']:
                if not s['gps'] or prev is not None and (s['segment_key']!=prev['segment_key'] or s['t_ms']-prev['t_ms']>3000 or prev['gps'] and (s['gps']['t_ms']<prev['gps']['t_ms'] or s['gps']['t_ms']-prev['gps']['t_ms']>3000)):flush();part=[]
                if s['gps']:part.append([s['gps']['longitude'],s['gps']['latitude']])
                prev=s
            flush()
            return {'filename':f'trip-{trip_id}-track.geojson','content_type':'application/geo+json',
                'content':json.dumps({'type':'FeatureCollection','features':features}), 'next_cursor':page['next_cursor'],'scope':'observed_GPS_page; gaps and page boundaries disconnected'}
        if kind=='signals-csv':
            scope=['signals',device,trip_id,self.history.etag(detail)];token=decode_cursor(cursor) if cursor else {'phase':'telemetry','cursor':None,'scope':scope}
            if token.get('scope')!=scope:raise ValueError('signal export cursor conflict')
            if token.get('phase') not in ('telemetry','evidence') or 'cursor' not in token or token['cursor'] is not None and not isinstance(token['cursor'],str):raise ValueError('invalid signal export cursor')
            fields=['boot_id','acquired_us','t_ms','signal','value','unit','quality','source']
            if token['phase']=='telemetry':
                page=self.samples(device,trip_id,0,detail['statistics']['duration_ms'],min(limit,500),token['cursor'])
                rows=[{**v,'boot_id':s['boot_id']} for s in page['items'] for v in s['signals']]
                next_token={'scope':scope,'phase':'telemetry','cursor':page['next_cursor']} if page['next_cursor'] else {'scope':scope,'phase':'evidence','cursor':None}
            else:
                page=self.evidence_signals(device,trip_id,0,detail['statistics']['duration_ms'],limit,token['cursor']);rows=page['items']
                next_token={'scope':scope,'phase':'evidence','cursor':page['next_cursor']} if page['next_cursor'] else None
            return {'filename':f'trip-{trip_id}-signals.csv','content_type':'text/csv','content':self.csv(fields,rows,not cursor),
                'next_cursor':encode_cursor(next_token) if next_token else None,'scope':'persisted semantic observations plus selected event evidence; not continuous signals'}
        if kind in ('can-snapshot-csv','can-evidence-csv'):return self.export_can(device,trip_id,kind,detail,limit,cursor)
        raise ValueError('unsupported export format')

    @staticmethod
    def csv(fields,rows,header=True):
        stream=io.StringIO(newline='');writer=csv.DictWriter(stream,fieldnames=fields,extrasaction='ignore',lineterminator='\n')
        if header:writer.writeheader()
        writer.writerows(rows);return stream.getvalue()

    def collect_can(self,c,device,kind,detail):
        """Deduplicated CAN frames of a trip: latest-frame snapshots or event evidence."""
        from backend.ingest.decoder import parse_wire_envelope
        from backend.ingest.can_v5 import frame_json
        frames={};skipped=0
        if kind=='can-snapshot-csv':
            samples=self.history.observation_rows(c,device,detail['segments'])
            for sample in samples:
                row=c.execute('SELECT raw_payload,uptime_ms FROM messages WHERE id=?',(sample['message_id'],)).fetchone()
                if not row:continue
                for f in frame_json(parse_wire_envelope(row['raw_payload'])):
                    acquired=int(f.get('last_seen_uptime_ms',row['uptime_ms']-f['age_ms']))*1000
                    if not any(s['boot_id']==sample['boot_id'] and int(s['start_us'])<=acquired<=int(s['end_us']) for s in detail['segments']):continue
                    if f.get('rtr') or len(bytes.fromhex(f['data_hex']))!=f['dlc']:skipped+=1;continue
                    frames[(sample['boot_id'],acquired,f['can_id'],bool(f.get('extended')),f['data_hex'])]=f
        else:
            for event in self.history.event_rows(c,device,detail['segments']):
                for row in c.execute('SELECT payload FROM driving_packets WHERE device_id=? AND boot_id=? AND session=? AND event_id=? AND revision=?',
                    (device,event['identity']['boot_id'],event['identity']['acquisition_session'],event['identity']['event_id'],event['revision'])):
                    from backend.driving.driving_contract import pb
                    for f in pb.DrivingEventBatch.FromString(row[0]).source_frames:
                        boot=event['identity']['boot_id']
                        if not any(s['boot_id']==boot and int(s['start_us'])<=f.acquired_us<=int(s['end_us']) for s in detail['segments']):continue
                        if f.flags&6 or f.dlc!=len(f.data) or f.dlc>8:skipped+=1;continue
                        frames[(boot,f.acquired_us,f.can_id,bool(f.flags&1),f.data.hex())]={'dlc':f.dlc,'data_hex':f.data.hex()}
        return frames,skipped

    def export_can(self,device,trip_id,kind,detail,limit,cursor):
        scope=[device,trip_id,self.history.etag(detail),kind];anchor=None
        if cursor:
            token=decode_cursor(cursor)
            if token.get('scope')!=scope:raise ValueError('CAN export cursor conflict')
            anchor=token.get('anchor')
            if not isinstance(anchor,list) or len(anchor)!=5 or not isinstance(anchor[0],str) or not all(type(anchor[i]) is int for i in (1,2)) or type(anchor[3]) is not bool or not isinstance(anchor[4],str):raise ValueError('invalid CAN cursor anchor')
        with self.storage.reader() as c:
            frames,skipped=self.collect_can(c,device,kind,detail)
            # Multi-boot exports use one file per boot: SavvyCAN has no boot identity column.
            ordered=sorted(frames,key=lambda k:(k[0],k[1],k[2],k[3],k[4]))
            if anchor is not None:ordered=[key for key in ordered if list(key)>anchor]
            page=ordered[:limit]
            if page:
                boot=page[0][0];page=[key for key in page if key[0]==boot]
            else:boot=None
            rows=[]
            for key in page:
                f=frames[key];data=bytes.fromhex(f['data_hex'])
                rows.append({'Time Stamp':key[1],'ID':f'{key[2]:08X}','Extended':str(key[3]).lower(),'Dir':'Rx','Bus':0,'LEN':f['dlc'],**{f'D{i}':f'{byte:02X}' for i,byte in enumerate(data)}})
            more=len(ordered)>len(page)
            return {'filename':f'trip-{trip_id}-boot-{boot or "none"}-{kind}.csv','content_type':'text/csv',
                'content':self.csv(['Time Stamp','ID','Extended','Dir','Bus','LEN']+[f'D{i}' for i in range(8)],rows,True),
                'next_cursor':encode_cursor({'scope':scope,'anchor':list(page[-1])}) if more and page else None,
                'scope':'latest-frame snapshots' if kind=='can-snapshot-csv' else 'selected event evidence',
                'complete_bus_capture':False,'skipped_unrepresentable':skipped,'boot_id':boot,
                'page_boundary':'Each page is an independent valid GVRET CSV with header; never combines boot clocks.'}

    def can_frames(self,device,trip_id,source='snapshot',can_id=None,limit=200,cursor=None):
        """Read-only raw CAN frames of a trip for debugging; same sources and limits as the CAN exports."""
        if source not in ('snapshot','evidence'):raise ValueError('CAN source must be snapshot or evidence')
        if not 1<=limit<=1000:raise ValueError('CAN frame limit 1..1000')
        if can_id not in (None,''):
            if not isinstance(can_id,str) or not re.fullmatch(r'(0[xX])?[0-9a-fA-F]{1,8}',can_id):raise ValueError('invalid CAN ID filter')
            can_id=int(can_id,16)
        else:can_id=None
        kind='can-snapshot-csv' if source=='snapshot' else 'can-evidence-csv'
        with self.storage.reader() as c:
            p,clock=self.context(c,device,trip_id);detail=self.history.detail(device,trip_id)
            scope=['canframes',device,trip_id,self.history.etag(detail),source,can_id];anchor=None
            if cursor:
                token=decode_cursor(cursor)
                if token.get('scope')!=scope:raise ValueError('CAN cursor scope/version conflict')
                anchor=token.get('anchor')
                if not isinstance(anchor,list) or len(anchor)!=5 or not isinstance(anchor[0],str) or not all(type(anchor[i]) is int for i in (1,2)) or type(anchor[3]) is not bool or not isinstance(anchor[4],str):raise ValueError('invalid CAN cursor anchor')
            frames,skipped=self.collect_can(c,device,kind,detail)
            ordered=sorted((k for k in frames if can_id is None or k[2]==can_id),key=lambda k:(self.time_ms(clock,k[0],k[1]),k[0],k[1],k[2],k[3],k[4]))
            if anchor is not None:
                position=next((i for i,k in enumerate(ordered) if list(k)==anchor),None)
                if position is None:raise ValueError('CAN cursor anchor no longer available')
                ordered=ordered[position+1:]
            page=ordered[:limit];messages=getattr(self.decoder,'messages',{}) if self.decoder else {}
            items=[]
            for boot,acquired,cid,extended,data_hex in page:
                message=None if extended else messages.get(cid)
                items.append({'boot_id':boot,'acquired_us':str(acquired),'t_ms':self.time_ms(clock,boot,acquired),
                    'can_id':cid,'can_id_hex':f'{cid:08X}' if extended else f'{cid:03X}','extended':extended,
                    'dlc':len(data_hex)//2,'data_hex':data_hex,'message':message.name if message else None})
            return {'items':items,'next_cursor':encode_cursor({'scope':scope,'anchor':list(page[-1])}) if len(ordered)>limit and page else None,
                'source':source,'total_matching':len(frames) if can_id is None else sum(1 for k in frames if k[2]==can_id),
                'skipped_unrepresentable':skipped,'complete_bus_capture':False,
                'scope':'latest-frame snapshots' if source=='snapshot' else 'selected event evidence',
                'message_names':'current DBC, informative only','clock':clock,'version':self.history.etag(p)}
