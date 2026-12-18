"""DEPRECATED (ADR-0090): Driving v2 tool.

Read-only offline v2 calculation; never instantiates storage or runs migrations.

Use --database with an isolated SQLite snapshot, --device and --trip. Output is
JSON on stdout, or a new --output file; no operational data is rewritten.
"""
import argparse
import json
import sqlite3
import sys
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from backend.driving.driving_score_v2 import build_episodes,evaluate

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--database',type=Path,required=True);p.add_argument('--device',required=True)
    p.add_argument('--trip',type=int,required=True);p.add_argument('--output',type=Path)
    a=p.parse_args()
    c=sqlite3.connect(a.database.resolve().as_uri()+'?mode=ro',uri=True)
    try:
        c.execute('PRAGMA query_only=ON')
        segments=c.execute('SELECT boot_id,start_us,end_us FROM physical_trip_segments WHERE device_id=? AND trip_id=?',(a.device,a.trip)).fetchall()
        if not segments:raise ValueError('unknown device/trip')
        events={}
        for boot,start,end in segments:
            for pk,projection in c.execute('SELECT id,projection FROM driving_events WHERE device_id=? AND boot_id=?',(a.device,boot)):
                item=json.loads(projection);e=item['event']
                if e and max(int(start),int(e['start_us']))<=min(int(end),int(e['end_us'])):events[pk]=dict(id=pk,**item)
        row=c.execute('SELECT result FROM driving_analytics WHERE trip_id=? ORDER BY calculated_at_ms DESC LIMIT 1',(a.trip,)).fetchone()
        previous=json.loads(row[0]) if row else {}
        episodes=build_episodes(list(events.values()))
        result={'trip_id':a.trip,'episodes':episodes,'score':evaluate(list(events.values()),episodes,previous.get('features',{}),previous.get('data_quality',{})),
            'source':'read-only snapshot; received projections only','legacy_results_modified':False}
        content=json.dumps(result,ensure_ascii=False,indent=2)
        if a.output:
            with a.output.open('x',encoding='utf-8') as f:f.write(content+'\n')
        else:print(content)
    finally:c.close()

if __name__=='__main__':main()
