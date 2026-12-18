"""Synthetic radio storage/query benchmark; never opens the real database."""
import argparse
from collections import deque
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import threading
import time
ROOT=Path(__file__).resolve().parents[1];sys.path.insert(0,str(ROOT))
from backend.core.storage import TelemetryStorage
from backend.ingest.service import IngestionService
from tools.generate_radio_golden import build_envelope
from tools.generate_golden_payload import build_envelope as snapshot
def stats(samples):
    values=sorted(samples)
    return {"samples":len(values), "p95_ms":values[int((len(values)-1)*.95)], "max_ms":values[-1]}

def main():
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--output',type=Path);args=parser.parse_args()
    with tempfile.TemporaryDirectory(prefix='wave-radio-budget-') as directory:
        storage=TelemetryStorage(Path(directory)/'radio.sqlite3');service=IngestionService(storage)
        snap=snapshot();snap.device_id='radio-test';snap.boot_id=77
        service.ingest_hex(snap.SerializeToString().hex())
        stop=threading.Event();errors=[];snapshot_costs=deque(maxlen=4096);count=[0]
        def concurrent():
            try:
                while not stop.wait(.02):
                    snap.sequence_number+=1;snap.uptime_ms+=500
                    start=time.perf_counter();service.ingest_hex(snap.SerializeToString().hex())
                    snapshot_costs.append((time.perf_counter()-start)*1000);count[0]+=1
            except Exception as exc:errors.append(str(exc));stop.set()
        worker=threading.Thread(target=concurrent);worker.start()
        costs=deque(maxlen=4096);start=time.perf_counter()
        try:
            e=build_envelope()
            for n in range(1,100001):
                if errors:raise RuntimeError(errors)
                e.diagnostic_id=e.health.diagnostic_attempts=n;e.created_uptime_ms=10000+n*5000
                e.rf.observed_uptime_ms=e.rf.attempt_uptime_ms=e.created_uptime_ms-100
                tick=time.perf_counter();service.ingest_radio_hex(e.SerializeToString(deterministic=True).hex())
                costs.append((time.perf_counter()-tick)*1000)
        finally:stop.set();worker.join()
        try:
            if errors:raise RuntimeError(errors)
            queries={}
            for label,options in [('first',{}),('filtered',{'from_uptime_ms':250000000})]:
                durations=[]
                for _ in range(30):
                    tick=time.perf_counter();page=service.query_radio('radio-test','77',0,limit=1000,**options)
                    durations.append((time.perf_counter()-tick)*1000);assert len(page['items'])==1000 and page['next_cursor']
                queries[label]=stats(durations)
            storage.connection.execute('PRAGMA wal_checkpoint(TRUNCATE)')
            size=storage.connection.execute('PRAGMA page_count').fetchone()[0]*storage.connection.execute('PRAGMA page_size').fetchone()[0]
            try:radio_bytes=storage.connection.execute("SELECT SUM(pgsize) FROM dbstat WHERE name IN ('radio_diagnostics','idx_radio_time')").fetchone()[0]
            except sqlite3.OperationalError:radio_bytes=None
            report={'sqlite_version':sqlite3.sqlite_version,'schema_version':4,'radio_count':100000,
                'snapshot_concurrent_commits':count[0],'seed_seconds':time.perf_counter()-start,
                'radio_ingest_last4096':stats(costs),'snapshot_ingest':stats(snapshot_costs),'queries':queries,
                'database_bytes':size,'radio_tables_and_index_bytes':radio_bytes,'durability':'WAL/FULL, individual commits',
                'budgets':{'query_p95_le50ms':all(x['p95_ms']<=50 for x in queries.values()),
                'radio_ingest_p95_le10ms':stats(costs)['p95_ms']<=10,'snapshot_ingest_p95_le10ms':stats(snapshot_costs)['p95_ms']<=10}}
            print(json.dumps(report,indent=2))
            if args.output:args.output.write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
            if not all(report['budgets'].values()):raise SystemExit('Radio budget exceeded')
        finally:storage.close()
if __name__=='__main__':main()
