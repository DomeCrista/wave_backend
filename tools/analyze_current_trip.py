"""Read-only current-trip evidence. Output contains no GPS or full payloads."""
import argparse
from collections import Counter
import json
from pathlib import Path
import sqlite3
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from backend.ingest.dbc_decoder import DbcRawDecoder
from backend.ingest.decoder import parse_wire_envelope

TRACKED = {0x38D: ('DISTANCE_ROUES',), 0x612: ('INFO_NIV_CARB','MODE_ECO','MODE_CONF_VEH'),
           0x572: ('DRIVER_SEATBELT','PASSENGER_SEATBELT')}

def audit(database, boot_id):
    decoder = DbcRawDecoder()
    c = sqlite3.connect(database.resolve().as_uri()+'?mode=ro', uri=True)
    c.row_factory = sqlite3.Row
    c.execute('PRAGMA query_only=ON'); c.execute('BEGIN')
    try:
        trips = c.execute('SELECT device_id,boot_id,trip_number,count(*) n FROM messages GROUP BY device_id,boot_id,trip_number ORDER BY max(received_at_ms) DESC LIMIT 50').fetchall()
        all_results, checks = [], 0
        for trip in trips:
            identity = (trip['device_id'],trip['boot_id'],trip['trip_number'])
            rows = c.execute('''SELECT m.id,m.sequence_number,m.uptime_ms,d.can_id,d.signal_name,s.value,s.quality,s.age_ms
                FROM messages m JOIN dbc_samples s ON s.message_id=m.id JOIN dbc_signal_definitions d ON d.id=s.definition_id
                WHERE m.device_id=? AND m.boot_id=? AND m.trip_number=? AND d.can_id IN (909,1554,1394)
                ORDER BY m.sequence_number,m.id''', identity).fetchall()
            signals = {}
            for row in rows:
                if row['signal_name'] not in TRACKED[row['can_id']]: continue
                key = f"{row['can_id']:03X}:{row['signal_name']}"
                signals.setdefault(key, []).append({k:row[k] for k in ('id','sequence_number','uptime_ms','value','quality','age_ms')})
            summaries = {}
            for key,samples in signals.items():
                valid = [s for s in samples if s['quality']==1]
                previous, transitions = None, []
                for s in samples:
                    if previous and previous['value'] != s['value']:
                        transitions.append({'before':previous,'after':s,'delta':round(s['value']-previous['value'],6)})
                    previous = s
                summaries[key] = {'samples':len(samples),'distribution':[] if key=='38D:DISTANCE_ROUES' else [{'value':v,'quality':q,'count':n} for (v,q),n in sorted(Counter((s['value'],s['quality']) for s in samples).items())],
                    'minimum':min(s['value'] for s in samples),'maximum':max(s['value'] for s in samples),
                    'first_valid': valid[0] if valid else None,'last_valid':valid[-1] if valid else None,
                    'age_min_ms':min(s['age_ms'] for s in samples),'age_max_ms':max(s['age_ms'] for s in samples),
                    'distinct_observation_times':len(set(s['uptime_ms']-s['age_ms'] for s in samples)),
                    'transitions':(transitions[:8]+transitions[-8:] if len(transitions)>16 else transitions) if key!='38D:DISTANCE_ROUES' else [t for t in transitions if t['delta']<0],
                    'transitions_truncated':key!='38D:DISTANCE_ROUES' and len(transitions)>16,
                    'increase_count':sum(t['delta']>0 for t in transitions),'decrease_count':sum(t['delta']<0 for t in transitions)}
                if key=='38D:DISTANCE_ROUES' and valid:
                    summaries[key]['positive_delta_sum_m'] = round(sum(max(0,b['value']-a['value']) for a,b in zip(valid,valid[1:])),6)
                    summaries[key]['modulo_delta_sum_m_hypothesis'] = round(sum((round(b['value']*10)-round(a['value']*10))%65536/10 for a,b in zip(valid,valid[1:])),6)
            if trip['boot_id']==boot_id:
                persisted = {s['id']:{} for entries in signals.values() for s in entries}
                for key,entries in signals.items():
                    for s in entries: persisted[s['id']][key]=(s['value'],s['quality'],s['age_ms'])
                for row in c.execute('SELECT id,raw_payload FROM messages WHERE device_id=? AND boot_id=? AND trip_number=? ORDER BY sequence_number,id',identity):
                    decoded = decoder.decode(parse_wire_envelope(bytes(row['raw_payload'])).raw_frames)
                    actual = {f'{s.can_id:03X}:{s.signal_name}':(s.value,s.quality,s.age_ms) for s in decoded.measurements if s.signal_name in TRACKED.get(s.can_id,())}
                    assert actual == persisted.get(row['id'],{}), f"Raw/persisted mismatch {row['id']}"
                    checks += len(actual)
            meta=c.execute('SELECT name FROM trip_metadata WHERE device_id=? AND boot_id=? AND trip_number=?',identity).fetchone()
            extent=c.execute('SELECT min(sequence_number) first_sequence,max(sequence_number) last_sequence,min(uptime_ms) first_uptime_ms,max(uptime_ms) last_uptime_ms FROM messages WHERE device_id=? AND boot_id=? AND trip_number=?',identity).fetchone()
            all_results.append({'device_id':trip['device_id'],'boot_id':trip['boot_id'],'trip_number':trip['trip_number'],'display_trip':trip['trip_number']+1,
                'trip_name_persisted':meta['name'] if meta else None,'publish_count':trip['n'],**dict(extent),'signals':summaries})
        layouts={f'{cid:03X}:{s.name}':{'start':s.start,'length':s.length,'scale':s.scale,'offset':s.offset,'minimum':s.minimum,'maximum':s.maximum,'unit':s.unit,'choices':s.choices}
            for cid,names in TRACKED.items() for s in decoder.messages[cid].signals if s.name in names}
        return {'source':'SQLite mode=ro, query_only=ON, consistent transaction; no storage constructor',
            'dbc_sha256':decoder.dbc_sha256,'tracked_layouts':layouts,'focus_boot_id':boot_id,'raw_persisted_comparisons':checks,'raw_persisted_result':'PASS',
            'trip_count':len(all_results),'trips':all_results}
    finally: c.close()

if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--database',type=Path,default=ROOT/'telemetry.sqlite3')
    p.add_argument('--boot-id',default='1362594815427645375')
    p.add_argument('--output',type=Path,required=True)
    a=p.parse_args()
    assert a.output.resolve() not in {a.database.resolve(),Path(str(a.database.resolve())+'-wal'),Path(str(a.database.resolve())+'-shm')}
    result=audit(a.database,a.boot_id)
    a.output.write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    print(f"{result['trip_count']} trips; {result['raw_persisted_comparisons']} raw/persisted comparisons PASS")
