"""Audit unidentified 208/348 fields in capture order, without inventing units."""
import argparse
from collections import Counter
import csv
import hashlib
import json
import math
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from backend.ingest.dbc_decoder import DbcRawDecoder

FIELDS = {0x208: {'D5.bit5': (4,5,1), 'D6': (5,0,255), 'D7': (6,0,255)},
          0x348: {'D1.bits3_1': (0,1,7), 'D6.bits7_4': (5,4,15),
                  'D7.bit0': (6,0,1), 'D7.bit7': (6,7,1), 'D8.bit7': (7,7,1)}}


def correlation(a,b):
    if len(a)!=len(b) or len(a)<2:
        return None
    ma=sum(a)/len(a);mb=sum(b)/len(b)
    aa=sum((x-ma)**2 for x in a);bb=sum((y-mb)**2 for y in b)
    return None if not aa or not bb else sum((x-ma)*(y-mb) for x,y in zip(a,b))/math.sqrt(aa*bb)


def summarize(values,locations,maximum):
    transitions=[{'csv_line':locations[i]['csv_line'],'timestamp_raw':locations[i]['timestamp_raw'],
                  'before':values[i-1],'after':values[i]} for i in range(1,len(values)) if values[i]!=values[i-1]]
    deltas=[b-a for a,b in zip(values,values[1:])]
    return {'samples':len(values),'minimum':min(values) if values else None,'maximum':max(values) if values else None,
            'distinct':len(set(values)),'counts':dict(sorted(Counter(values).items())),
            'increases':sum(d>0 for d in deltas),'decreases':sum(d<0 for d in deltas),
            'unchanged':sum(d==0 for d in deltas), 'transition_count':len(transitions),
            'negative_steps':Counter(d for d in deltas if d<0).most_common(10),
            'modulo_steps':Counter(d%(maximum+1) for d in deltas).most_common(10),
            'transitions':transitions if len(transitions)<=50 else transitions[:10]+transitions[-10:],
            'transitions_truncated':len(transitions)>50,
            'examples': [dict(location,value=value) for location,value in zip(locations,values)][:3]}


def analyze(path):
    decoder=DbcRawDecoder()
    samples={cid:[] for cid in FIELDS};bad=Counter();rows=0;last_engine=None
    for cid,fields in FIELDS.items():
        # Check that every selected bit really is outside the current DBC.
        covered=set()
        for signal in decoder.messages[cid].signals:
            bit=signal.start
            for _ in range(signal.length):
                covered.add(bit)
                bit=bit+1 if signal.byte_order=='little_endian' else bit+15 if bit%8==0 else bit-1
        chosen={byte*8+shift+bit for byte,shift,mask in fields.values() for bit in range(mask.bit_length()) if mask&(1<<bit)}
        if chosen!=set(range(64))-covered:
            raise ValueError('DBC coverage changed; review residual fields')
    with path.open(newline='',encoding='utf-8-sig') as stream:
        for line,row in enumerate(csv.DictReader(stream),2):
            rows+=1
            if row['Dir'].strip().lower()!='rx' or row['Extended'].strip().lower()!='false':continue
            cid=int(row['ID'],16)
            if cid not in samples:continue
            if int(row['LEN'])!=8:
                bad[cid]+=1;continue
            data=bytes(int(row[f'D{i}'],16) for i in range(1,9))
            decoded=decoder.messages[cid].decode(data,decode_choices=False)
            entry={'csv_line':line,'timestamp_raw':int(row['Time Stamp']),'frame_hex':data.hex(' ').upper(),
                   'values':{name:(data[byte]>>shift)&mask for name,(byte,shift,mask) in FIELDS[cid].items()}}
            if cid==0x208:
                entry['values'].update({'D6_D7_LE':data[5]+256*data[6], 'D6_D7_BE':256*data[5]+data[6]})
                entry['references']={'rpm':decoded['P000_Com_nEng'],'pedal_pct':decoded['P002_Com_rAPP'],
                    'actual_torque_Nm':decoded['P003_Com_trqActOut'],
                    'anticipated_torque_Nm':decoded['P198_ActMod_trqClthTraIntv'],
                    'D3_raw':data[2],'D8_raw':data[7]}
                last_engine=entry
            else:
                entry['known_states']={name:decoded[name] for name in ('P134_Com_stEng','P091_ConvCD_stDebVal',
                                                                      'P152_Gearbx_stGear')}
                if last_engine and line-last_engine['csv_line']<=128:
                    entry['nearby_engine']={'row_gap':line-last_engine['csv_line'],**last_engine['references']}
            samples[cid].append(entry)
    results={}
    for cid,entries in samples.items():
        fields={};names=list(FIELDS[cid])
        if cid==0x208:names+=['D6_D7_LE','D6_D7_BE']
        for name in names:
            values=[entry['values'][name] for entry in entries]
            maximum=65535 if name.startswith('D6_D7') else FIELDS[cid][name][2]
            stats=summarize(values,[{k:e[k] for k in ('csv_line','timestamp_raw','frame_hex')} for e in entries],maximum)
            if cid==0x208:
                stats['correlations']={ref:correlation(values,[e['references'][ref] for e in entries])
                                       for ref in ('rpm','pedal_pct','actual_torque_Nm','anticipated_torque_Nm')}
            fields[name]=stats
        if cid==0x348:
            per_bit={}
            for name,(byte,shift,mask) in FIELDS[cid].items():
                for bit in range(mask.bit_length()):
                    values=[(e['values'][name]>>bit)&1 for e in entries]
                    per_bit[f'D{byte+1}.bit{shift+bit}']={'counts':dict(Counter(values)),
                        'transitions':sum(a!=b for a,b in zip(values,values[1:]))}
            states={}
            for name in names:
                states[name]={}
                for value in sorted({e['values'][name] for e in entries}):
                    matching=[e for e in entries if e['values'][name]==value]
                    engines=[e['nearby_engine'] for e in matching if 'nearby_engine' in e]
                    states[name][str(value)]={'samples':len(matching),'paired_engine_samples':len(engines),
                        'rpm_range':[min(e['rpm'] for e in engines),max(e['rpm'] for e in engines)] if engines else None,
                        'pedal_range':[min(e['pedal_pct'] for e in engines),max(e['pedal_pct'] for e in engines)] if engines else None,
                        'known_states':{key:dict(Counter(e['known_states'][key] for e in matching))
                                        for key in ('P134_Com_stEng','P091_ConvCD_stDebVal','P152_Gearbx_stGear')},
                        'examples':matching[:3]}
            results['348']={'frames':len(entries),'invalid_dlc':bad[cid],'fields':fields,'per_bit':per_bit,
                            'state_context':states}
            continue
        results[f'{cid:03X}']={'frames':len(entries),'invalid_dlc':bad[cid],'fields':fields}
        if cid==0x208 and entries:
            results['208']['comparisons']={}
            for name in ('D6','D7'):
                values=[e['values'][name] for e in entries]
                for reference in ('D3_raw','D8_raw'):
                    refs=[e['references'][reference] for e in entries]
                    differences=[a-b for a,b in zip(values,refs)]
                    results['208']['comparisons'][f'{name}_vs_{reference}']={
                        'equal_fraction':sum(d==0 for d in differences)/len(differences),
                        'within_one_fraction':sum(abs(d)<=1 for d in differences)/len(differences),
                        'difference_range':[min(differences),max(differences)],
                        'difference_top':Counter(differences).most_common(8)}
            results['208']['D6_vs_D7_equal_fraction']=sum(e['values']['D6']==e['values']['D7'] for e in entries)/len(entries)
            results['208']['extreme_examples']={reference:max(entries,key=lambda e:e['references'][reference])
                                               for reference in ('rpm','pedal_pct','actual_torque_Nm')}
    return {'capture_sha256':hashlib.sha256(path.read_bytes()).hexdigest(),'dbc_sha256':decoder.dbc_sha256,
            'rows':rows,'timestamp_policy':'row order only; raw timestamp unit not verified',
            'results':results,'interpretation':'No new units or runtime mapping; correlations are not fuel calibration'}


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--capture',type=Path,default=ROOT/'test/data/test_log_completo.csv')
    parser.add_argument('--output',type=Path,required=True)
    args=parser.parse_args()
    if args.capture.resolve()==args.output.resolve():raise ValueError('Do not overwrite capture')
    result=analyze(args.capture)
    args.output.write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    print(f"{result['rows']} capture rows; 208={result['results']['208']['frames']},348={result['results']['348']['frames']}")
