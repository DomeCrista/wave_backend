"""Exploratory raw fuel search; correlations never assign physical units."""
import argparse
from collections import Counter, defaultdict
import csv
import hashlib
import json
import math
from pathlib import Path
import sqlite3
import sys

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from backend.ingest.dbc_decoder import DbcRawDecoder
from backend.ingest.decoder import parse_wire_envelope


def corr(a,b):
    n=len(a)
    if n<3:return None
    sa=sum(a);sb=sum(b);aa=n*sum(x*x for x in a)-sa*sa;bb=n*sum(x*x for x in b)-sb*sb
    return None if aa<=0 or bb<=0 else (n*sum(x*y for x,y in zip(a,b))-sa*sb)/math.sqrt(aa*bb)


def refs(engine,speed):
    if not engine or speed is None:return None
    rpm,pedal,torque=engine
    group='off' if rpm==0 else 'load' if pedal>=10 else 'idle' if pedal<=2 and speed<=1 else 'coast' if pedal<=2 and speed>5 else 'other'
    return {'rpm':rpm,'pedal':pedal,'torque':torque,'speed':speed,'load_proxy':rpm*max(0,torque), 'group':group}


def decode_refs(decoder,cid,data):
    if cid not in (0x208,0x30D) or len(data)!=8:return None
    values=decoder.messages[cid].decode(data,decode_choices=False)
    if cid==0x208:return (values['P000_Com_nEng'],values['P002_Com_rAPP'],values['P003_Com_trqActOut'])
    return values['P263_VehV_VPsvValWhlFrtL']


def boot_frames(database,boot,decoder):
    connection=sqlite3.connect(database.resolve().as_uri()+'?mode=ro',uri=True);connection.row_factory=sqlite3.Row
    try:
        connection.execute('PRAGMA query_only=ON');connection.execute('BEGIN')
        identities=connection.execute('SELECT DISTINCT device_id,boot_id,trip_number FROM messages WHERE boot_id=?',(boot,)).fetchall()
        if len(identities)!=1:raise ValueError('Boot must identify exactly one session')
        identity=tuple(identities[0]);result=defaultdict(list);coverage=defaultdict(Counter);seen={};timeline=[];sequences=[]
        for row in connection.execute('SELECT sequence_number,uptime_ms,raw_payload FROM messages WHERE device_id=? AND boot_id=? AND trip_number=? ORDER BY sequence_number',identity):
            sequences.append(row['sequence_number'])
            frames=parse_wire_envelope(bytes(row['raw_payload'])).raw_frames
            by_id={frame.can_id:frame for frame in frames};engine=speed=None
            for cid in (0x208,0x30D):
                frame=by_id.get(cid)
                if frame and frame.observed and frame.age_ms<2000:
                    decoded=decode_refs(decoder,cid,frame.data)
                    if cid==0x208:engine=decoded
                    else:speed=decoded
            reference=refs(engine,speed)
            if reference:timeline.append({'loc':row['sequence_number'],'clock':row['uptime_ms'],**reference})
            for frame in frames:
                cid=frame.can_id;coverage[cid]['snapshots']+=1
                if not frame.observed or frame.age_ms>=2000 or not 1<=len(frame.data)<=8:
                    coverage[cid]['absent_stale_or_invalid']+=1;continue
                obs=row['uptime_ms']-frame.age_ms;key=(obs,bytes(frame.data))
                if seen.get(cid)==key:
                    coverage[cid]['duplicate_observation']+=1;continue
                seen[cid]=key;coverage[cid]['distinct_observations']+=1
                result[cid].append({'loc':row['sequence_number'],'clock':obs,'data':bytes(frame.data),'refs':reference})
        return result,{'identity':dict(identities[0]),'publish_count':len(sequences),
            'sequence_range':[min(sequences),max(sequences)],'missing_sequences':sorted(set(range(min(sequences),max(sequences)+1))-set(sequences)),
            'coverage':{f'{cid:03X}':dict(c) for cid,c in sorted(coverage.items())}},timeline
    finally:connection.close()


def csv_frames(path,decoder):
    result=defaultdict(list);coverage=Counter();engine=speed=None;engine_line=speed_line=None;timeline=[];rows=0
    with path.open(newline='',encoding='utf-8-sig') as stream:
        for line,row in enumerate(csv.DictReader(stream),2):
            rows+=1
            if row['Dir'].strip().lower()!='rx' or row['Extended'].strip().lower()!='false':continue
            cid=int(row['ID'],16);dlc=int(row['LEN'])
            if not 0<=dlc<=8:raise ValueError('Invalid DLC')
            data=bytes(int(row[f'D{i}'],16) for i in range(1,dlc+1));coverage[cid]+=1
            if cid==0x208:
                engine=decode_refs(decoder,cid,data);engine_line=line
            elif cid==0x30D:
                speed=decode_refs(decoder,cid,data);speed_line=line
            reference=refs(engine,speed) if engine_line and speed_line and max(line-engine_line,line-speed_line)<=256 else None
            if cid==0x30D and reference:timeline.append({'loc':line,'clock':int(row['Time Stamp']),**reference})
            if dlc:result[cid].append({'loc':line,'clock':line,'data':data,'refs':reference})
    return result,{'rows':rows,'capture_sha256':hashlib.sha256(path.read_bytes()).hexdigest(),
                   'coverage':{f'{cid:03X}':count for cid,count in sorted(coverage.items())},
                   'alignment':'last engine/speed within256 rows; no verified timestamp unit'},timeline


def layouts(length):
    # Cover every bit and nibble, all bytes, and adjacent 16/24/32-bit words.
    for start in range(length*8):yield (start,1,'little')
    for start in range(0,length*8,4):yield (start,4,'little')
    for width in (8,16,24,32):
        for byte in range(length-width//8+1):
            yield (byte*8,width,'little')
            if width>8:yield (byte*8,width,'big')


def field_values(entries,start,width,endian):
    byte=start//8;shift=start%8
    if width<8:return [(e['data'][byte]>>shift)&((1<<width)-1) for e in entries]
    return [int.from_bytes(e['data'][byte:byte+width//8],endian) for e in entries]


def covered_by(message,start,width,endian):
    selected=set(range(start,start+width));overlap=[]
    if message:
        for signal in message.signals:
            bit=signal.start;bits=set()
            for _ in range(signal.length):
                bits.add(bit);bit=bit+1 if signal.byte_order=='little_endian' else bit+15 if bit%8==0 else bit-1
            if bits&selected:overlap.append(signal.name)
    return overlap


def starts(timeline):
    events=[]
    for i in range(1,len(timeline)-2):
        before=timeline[max(0,i-3):i];after=timeline[i:i+3]
        if max(x['speed'] for x in before)<=1 and min(x['speed'] for x in after)>=3 and max(x['pedal'] for x in after)>=5:
            if not events or timeline[i]['loc']-events[-1]['loc']>6:
                events.append(dict(timeline[i],before=before,after=after))
    # Also identify slow departure ramps crossing3 after a stopped observation.
    stopped=None
    for i,p in enumerate(timeline):
        if p['speed']<=1:stopped=i
        elif stopped is not None and p['speed']>=3 and i+2<len(timeline) and all(x['speed']>=3 for x in timeline[i:i+3]):
            segment=timeline[stopped:i+3]
            if len(segment)<=40 and max(x['pedal'] for x in segment)>=5 and not any(e['loc']==p['loc'] for e in events):
                events.append(dict(p,before=timeline[max(0,stopped-2):stopped+1],after=timeline[i:i+3]))
            stopped=None
    return sorted(events,key=lambda e:e['loc'])


def scan(frames,decoder,source):
    candidates=[];counters=[];constants=0;total=0;id_summary={}
    for cid,all_entries in sorted(frames.items()):
        lengths=Counter(len(e['data']) for e in all_entries);id_summary[f'{cid:03X}']={'frames':len(all_entries),'dlcs':dict(lengths)}
        for length in sorted(lengths):
            entries=[e for e in all_entries if len(e['data'])==length];valid=[i for i,e in enumerate(entries) if e['refs']]
            if len(entries)<20:continue
            for start,width,endian in layouts(length):
                total+=1;values=field_values(entries,start,width,endian);distinct=len(set(values))
                if distinct==1:constants+=1;continue
                paired=[values[i] for i in valid];reference=[entries[i]['refs'] for i in valid]
                if len(paired)<20:continue
                correlations={name:corr(paired,[r[name] for r in reference]) for name in ('pedal','rpm','torque','speed','load_proxy')}
                groups={}
                for group in ('off','idle','coast','load'):
                    vv=[v for v,r in zip(paired,reference) if r['group']==group]
                    if vv:groups[group]={'count':len(vv),'mean':sum(vv)/len(vv),'min':min(vv),'max':max(vv)}
                differentials=[];pedal_delta=[];load_delta=[];speed_delta=[];rate_groups=defaultdict(list);steps=[];modsteps=[]
                for a,b,va,vb in zip(entries,entries[1:],values,values[1:]):
                    delta=vb-va;steps.append(delta);mod=delta%(1<<width);modsteps.append(mod)
                    if not a['refs'] or not b['refs']:continue
                    elapsed=b['clock']-a['clock']
                    if elapsed<=0 or (source=='boot' and elapsed>2000):continue
                    differentials.append(delta);pedal_delta.append(b['refs']['pedal']-a['refs']['pedal'])
                    load_delta.append(b['refs']['load_proxy']-a['refs']['load_proxy']);speed_delta.append(b['refs']['speed']-a['refs']['speed'])
                    rate=mod/(elapsed/1000 if source=='boot' else elapsed)
                    rate_groups[b['refs']['group']].append(rate)
                score=max(abs(correlations['pedal'] or 0),abs(correlations['load_proxy'] or 0))
                item={'id':f'{cid:03X}','dlc':length,'start_bit_linear':start,'width':width,'endian':endian,
                      'field':f'D{start//8+1}'+(f'.bit{start%8}' if width==1 else f'.nibble{start%8}' if width==4 else f'..D{start//8+width//8}' if width>8 else ''),
                      'samples':len(entries),'paired_samples':len(paired),'distinct':distinct,'min':min(values),'max':max(values),
                      'dbc_overlap':covered_by(decoder.messages.get(cid),start,width,endian),
                      'correlations':correlations,'difference_correlations':{'pedal':corr(differentials,pedal_delta),'load_proxy':corr(differentials,load_delta),'speed':corr(differentials,speed_delta)},
                      'groups':groups,'increases':sum(s>0 for s in steps),'decreases':sum(s<0 for s in steps),
                      'score':score,'steps_top':Counter(steps).most_common(6),'modulo_steps_top':Counter(modsteps).most_common(6)}
                if width>=8 and distinct>=8 and score>=0.35:candidates.append(item)
                # Plausible accumulator: mostly small modulo steps, engine-off/idle contrasts reviewed later.
                if width>=8 and distinct>=16 and sum(s!=0 for s in steps)>=10:
                    positive_mod=[s for s in modsteps if s]
                    small_fraction=sum(s<=(1<<width)*0.05 for s in positive_mod)/len(positive_mod)
                    if small_fraction>=0.95:
                        item=dict(item,small_modulo_fraction=small_fraction,
                            rate_groups={g:{'count':len(v),'mean':sum(v)/len(v)} for g,v in rate_groups.items()},
                            rate_unit='raw per second' if source=='boot' else 'raw per capture row')
                        counters.append(item)
    candidates.sort(key=lambda c:c['score'],reverse=True)
    counters.sort(key=lambda c:(not c['dbc_overlap'],-c['small_modulo_fraction']),reverse=True)
    return {'field_tests':total,'constant_fields':constants,'id_summary':id_summary,
            'continuous_candidates':candidates[:160],'counter_candidates':counters[:160],
            'unknown_continuous_candidates':[c for c in candidates if not c['dbc_overlap']][:80],
            'counter_candidate_count':len(counters),'continuous_candidate_count':len(candidates)}


def event_evidence(frames,candidates,events,source):
    result=[]
    for event in events[:20]:
        e={'loc':event['loc'],'clock':event['clock'],'rpm':event['rpm'],'pedal':event['pedal'],'speed':event['speed'],'fields':[]}
        for candidate in candidates:
            cid=int(candidate['id'],16);entries=[p for p in frames[cid] if len(p['data'])==candidate['dlc']]
            index=next((i for i,p in enumerate(entries) if p['loc']>=event['loc']),len(entries))
            near=entries[max(0,index-3):index+4]
            values=field_values(near,candidate['start_bit_linear'],candidate['width'],candidate['endian'])
            e['fields'].append({'id':candidate['id'],'field':candidate['field'],'width':candidate['width'],'endian':candidate['endian'],
                'samples':[{'loc':p['loc'],'clock':p['clock'],'raw':v,'hex':p['data'].hex(' ').upper(),
                            'pedal':p['refs']['pedal'] if p['refs'] else None,'speed':p['refs']['speed'] if p['refs'] else None}
                           for p,v in zip(near,values)]})
        result.append(e)
    return result


def motion_counter_check(frames):
    """Sensitivity check for the two 15-bit counters in the ABS frame."""
    entries=[e for e in frames.get(0x50D,[]) if len(e['data'])>=5]
    result={}
    for byte in (1,3):
        values=[int.from_bytes(e['data'][byte:byte+2],'big')&32767 for e in entries]
        rates=[];speeds=[];groups=defaultdict(list)
        for a,b,va,vb in zip(entries,entries[1:],values,values[1:]):
            elapsed=(b['clock']-a['clock'])/1000
            if not b['refs'] or not 0<elapsed<=2:continue
            rate=((vb-va)%32768)/elapsed
            rates.append(rate);speeds.append(b['refs']['speed']);groups[b['refs']['group']].append(rate)
        result[f'D{byte+1}..D{byte+2}']={'assumption':'big-endian15-bit,modulo32768; no physical scale assigned',
            'rate_speed_correlation':corr(rates,speeds),
            'rate_groups':{g:{'count':len(v),'mean':sum(v)/len(v),'max':max(v)} for g,v in groups.items()}}
    return result


def csv_followup_checks(frames,timeline):
    """Preserve evidence for load-related fields and false accumulator matches."""
    entries=frames.get(0x468,[])
    transitions=[]
    for i,p in enumerate(entries):
        if i==0 or p['data'][2]!=entries[i-1]['data'][2]:
            transitions.append({'line':p['loc'],'hex':p['data'].hex(' ').upper(),
                                'raw_D3':p['data'][2],'refs':p['refs']})
    rates={}
    for cid,byte,width in ((0x40D,1,16),(0x40D,3,16),(0x2ED,4,8),(0x3CE,5,8)):
        groups=defaultdict(list);values=[];speeds=[];pedals=[]
        for a,b in zip(frames.get(cid,[]),frames.get(cid,[])[1:]):
            if not b['refs']:continue
            va=int.from_bytes(a['data'][byte:byte+width//8],'big')
            vb=int.from_bytes(b['data'][byte:byte+width//8],'big')
            rate=((vb-va)%(1<<width))/(b['loc']-a['loc'])
            values.append(rate);speeds.append(b['refs']['speed']);pedals.append(b['refs']['pedal'])
            groups[b['refs']['group']].append(rate)
        rates[f'{cid:03X}.D{byte+1}'+(f'..D{byte+width//8}' if width>8 else '')]={
            'assumption':f'unsigned{width}, big endian, modulo; raw per capture row',
            'rate_speed_correlation':corr(values,speeds),'rate_pedal_correlation':corr(values,pedals),
            'groups':{g:{'count':len(v),'mean':sum(v)/len(v)} for g,v in groups.items()}}
    return {'468_D3_transitions':transitions,'counter_checks':rates,
            'movement_crossings_1_kmh':[p for i,p in enumerate(timeline)
                                      if i and timeline[i-1]['speed']<=1<p['speed']],
            '468_release_window':[{'line':p['loc'],'hex':p['data'].hex(' ').upper(),'refs':p['refs']}
                                  for p in entries if 179500<=p['loc']<=183200]}


def main():
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--source',choices=('boot','csv'),required=True)
    parser.add_argument('--database',type=Path,default=ROOT/'telemetry.sqlite3');parser.add_argument('--boot',default='13904615439449945677')
    parser.add_argument('--capture',type=Path,default=ROOT/'test/data/test_log_completo.csv');parser.add_argument('--output',type=Path,required=True)
    args=parser.parse_args();protected={args.database.resolve(),Path(str(args.database.resolve())+'-wal'),Path(str(args.database.resolve())+'-shm'),args.capture.resolve()}
    if args.output.resolve() in protected:raise ValueError('Do not overwrite data sources')
    decoder=DbcRawDecoder();frames,metadata,timeline=boot_frames(args.database,args.boot,decoder) if args.source=='boot' else csv_frames(args.capture,decoder)
    result={'source':args.source,'metadata':metadata,'dbc_sha256':decoder.dbc_sha256,'reference_groups':dict(Counter(p['group'] for p in timeline)),
            'scan':scan(frames,decoder,args.source),'departures':starts(timeline),
            'limits':'Raw candidates only; no units/scales promoted. Multi-byte words tested at byte boundaries; no verified CSV time unit.'}
    selected=result['scan']['unknown_continuous_candidates'][:8]
    result['departure_evidence']=event_evidence(frames,selected,result['departures'],args.source)
    if args.source=='boot':result['motion_counter_check']=motion_counter_check(frames)
    else:result['followup_checks']=csv_followup_checks(frames,timeline)
    args.output.write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    print(json.dumps({'source':args.source,'ids':len(frames),'tests':result['scan']['field_tests'],'departures':len(result['departures']),
                      'unknown_candidates':len(result['scan']['unknown_continuous_candidates']),'counters':result['scan']['counter_candidate_count']}))


if __name__=='__main__':main()
