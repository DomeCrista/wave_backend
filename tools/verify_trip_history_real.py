"""Verify trips104/105 on an explicitly isolated DB; refuse the operational path."""
import argparse
import hashlib
import json
from pathlib import Path
import sys
ROOT=Path(__file__).resolve().parents[1];sys.path.insert(0,str(ROOT))
from backend.core.storage import TelemetryStorage
from backend.ingest.service import IngestionService

def verify(path):
    path=path.resolve()
    if path.name=='telemetry.sqlite3' or not path.name.startswith(('real-trips-isolated','trip-history-test')):
        raise ValueError('use an explicitly named isolated SQLite backup, never telemetry.sqlite3')
    storage=TelemetryStorage(path);service=IngestionService(storage);c=storage.connection
    try:
        def digest():
            h=hashlib.sha256()
            for table,column in [('messages','raw_payload'),('driving_packets','payload')]:
                for row in c.execute('SELECT '+column+' FROM '+table+' ORDER BY id'):h.update(row[0])
            return h.hexdigest()
        before=digest();h=service.trip_history;r=service.trip_replay;report=[]
        device=c.execute('SELECT device_id FROM physical_trips WHERE id=105').fetchone()[0]
        for trip,expected in [(104,36),(105,37)]:
            d=h.detail(device,trip);events=r.events(device,trip)['items'];samples=[];cursor=None
            while True:
                page=r.samples(device,trip,0,d['statistics']['duration_ms'],31,cursor);samples+=page['items'];cursor=page['next_cursor']
                if not cursor:break
            assert len(events)==expected,(trip,len(events))
            assert len(samples)==len({p['message_id'] for p in samples})
            assert all(e['event'] and e['metric']['unit'] for e in events)
            assert all(not e['quality']['scoring_eligible'] for e in events)
            if trip==105:
                e=next(e for e in events if e['identity']['event_id']=='829')
                assert e['event']['type']==3 and e['metric']['unit']=='m/s²'
                assert not next(e for e in events if e['identity']['event_id']=='148')['transport_complete']
            report.append({'trip_id':trip,'samples':len(samples),'events':len(events),'orphan_same_boot':r.diagnostics(device,trip)['total'],
                'gps_samples':sum(s['gps'] is not None for s in samples),'duration_ms':d['statistics']['duration_ms']})
        original=h.detail(device,105)
        rename=h.preview(device,{'operation':'rename','trip_id':105,'expected_version':original['version'],'name':'Verifica isolata105'})
        h.apply(device,rename['preview_token']);assert before==digest()
        detail=h.detail(device,105)
        split=h.preview(device,{'operation':'split','trip_id':105,'expected_version':detail['version'],'boot_id':'12104334312170991635','at_us':'150000000'})
        result=h.apply(device,split['preview_token']);child=result['new_trip_ids'][0]
        detail=h.detail(device,105);other=h.detail(device,child)
        merge=h.preview(device,{'operation':'merge','trip_id':105,'expected_version':detail['version'],'source_trip_id':child,'source_expected_version':other['version']})
        merged=h.apply(device,merge['preview_token'])
        undo=h.preview(device,{'operation':'undo','operation_id':merged['operation_id']});h.apply(device,undo['preview_token'])
        assert digest()==before,'acquired bytes changed'
        return {'results':report,'rename_split_merge_undo':'PASS','acquired_sha256_before_after':before,'operational_database_modified':False}
    finally:service.analytics.close();storage.close()

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--database',type=Path,required=True);parser.add_argument('--output',type=Path)
    args=parser.parse_args();result=verify(args.database);text=json.dumps(result,indent=2)
    if args.output:args.output.write_text(text+'\n',encoding='utf-8')
    print(text)
