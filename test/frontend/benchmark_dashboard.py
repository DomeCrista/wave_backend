"""Reproducible offline Edge benchmark, synthetic three-hour trip, no database.

Run from repository root. --baseline reads app.js from Git HEAD (read-only).
Leaflet is a counting adapter: map operations, not tile/network/raster timings.
"""
import argparse
import json
import re
import subprocess
import tempfile
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument('--baseline', action='store_true')
parser.add_argument('--output')
args = parser.parse_args()
root = Path(__file__).resolve().parents[2]
browser = Path('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')
html = (root / 'backend/static/index.html').read_text(encoding='utf-8')
html = re.sub(r'<script[^>]*src=[^>]*></script>', '', html)
html = re.sub(r'<link[^>]*>', '', html)
css = (root / 'backend/static/app.css').read_text(encoding='utf-8')
app = subprocess.check_output(['git','show','HEAD:backend/static/app.js'], cwd=root).decode('utf-8') if args.baseline else (
    root / 'backend/static/app.js').read_text(encoding='utf-8')
app = app.split('byId("refresh-button").addEventListener')[0]
fixture = r'''
const metrics = {requests:0,indexItems:0,trackItems:0,maxPage:0,bytes:0,
 fullRenders:0,lineCreates:0,lineAppends:0,lineReplaces:0};
const layer = () => ({addTo(){return this;},remove(){},getBounds(){return {};},
 addLatLng(){metrics.lineAppends++;},setLatLngs(){metrics.lineReplaces++;},setLatLng(){}});
window.L = {map:()=>({setView(){},fitBounds(){},panTo(){},invalidateSize(){}}),
 tileLayer:()=>({on(){return this;},addTo(){}}),polyline:()=>{metrics.lineCreates++;return layer();},circleMarker:layer};
const catalog = Array.from({length:404},(_,i)=>({can_id:520,signal_name:'fixture_'+i,
 label:'Segnale fixture '+i,message_name:'Fixture',category:'Motore e propulsione',unit:'',classification:'numerico'}));
const detail = seq => ({boot_id:'1',trip_number:0,sequence_number:seq,uptime_ms:seq*500,
 schema_version:4,mobile_network:{present:true,ttl_ms:15000,
 power:{rssi_dbm:-73,relation:'EXACT',observation:{has_observation:true,observed_uptime_ms:'0',age_ms:'1000',absence_reason:'AVAILABLE',attempt_status:'OK'}},
 connection:{technology:'4G',observation:{has_observation:true,observed_uptime_ms:'0',age_ms:'2000',absence_reason:'AVAILABLE',attempt_status:'OK'}}},
 utc_timestamp_ms:1700000000000+seq*500,received_at_ms:1700000000000+seq*500,
 gps:{fix_valid:true,fix_mode:3,sats_total:9,hdop:1.2,latitude:41.9+seq/1000000,longitude:12.5},
 dbc_measurements:catalog.map(item=>({can_id:item.can_id,signal_name:item.signal_name,value:0,quality:1,age_ms:0}))});
let liveSequence=1;
window.fetch = async path => {
 const url=new URL(path,'http://fixture'); metrics.requests++;
 let body;
 if(url.pathname.endsWith('/live')) body={boot_id:'1',trip_number:0,sequence_number:liveSequence,
 age_ms:0,online:true,publish:detail(liveSequence)};
 else if(url.searchParams.has('sequence_number')) body={item:detail(Number(url.searchParams.get('sequence_number')))};
 else {
  const offset=Number(url.searchParams.get('offset')||0),limit=Number(url.searchParams.get('limit')||1000);
  const length=Math.max(0,Math.min(limit,21600-offset));
  const track=url.pathname.endsWith('/track');
  body={items:Array.from({length},(_,i)=>track?({sequence_number:offset+i,fix_valid:true,
   latitude:41.9+(offset+i)/1000000,longitude:12.5}):({sequence_number:offset+i,uptime_ms:(offset+i)*500,
   utc_timestamp_ms:1700000000000+(offset+i)*500}))};
  metrics[track?'trackItems':'indexItems']+=length; metrics.maxPage=Math.max(metrics.maxPage,length);
 }
 metrics.bytes+=JSON.stringify(body).length;
 return {ok:true,json:async()=>body};
};
'''
checks = r'''
window.addEventListener('unhandledrejection', e=>document.body.setAttribute('data-error',String(e.reason)));
(async()=>{
 state.deviceId='fixture';state.devices=[{device_id:'fixture'}];state.catalog=catalog;state.catalogLoaded=true;
 const originalRender=renderCurrent;
 renderCurrent=()=>{metrics.fullRenders++;originalRender();};
 const trip={boot_id:'1',trip_number:0,message_count:21600,first_sequence:0,last_sequence:21599,started_at_ms:1700000000000};
 const start=performance.now(); await selectTrip(trip);
 metrics.openMs=performance.now()-start;metrics.openRequests=metrics.requests;
 metrics.openBytes=metrics.bytes;metrics.archiveIndexRetained=state.publishes.length;metrics.archiveTrackRetained=state.track.length;
 const layoutTimes=[];
 for(let i=0;i<100;i++){state.record=detail(i);const start=performance.now();renderSummary();
  document.getElementById('summary-technology').getBoundingClientRect();layoutTimes.push(performance.now()-start);}
 layoutTimes.sort((a,b)=>a-b);metrics.domLayoutP95Ms=layoutTimes[Math.floor(layoutTimes.length*.95)];
 state.view='live';state.track=[];state.trackRevision=(state.trackRevision||0)+1;state.mapTripKey='';state.liveTrackKey='';
 await pollLive();
 const renders=metrics.fullRenders,lines=metrics.lineCreates;
 const times=[];
 for(let i=0;i<60;i++){const start=performance.now();await pollLive();times.push(performance.now()-start);}
 times.sort((a,b)=>a-b);metrics.duplicatePollP95Ms=times[Math.floor(times.length*.95)];
 metrics.duplicateFullRenders=metrics.fullRenders-renders;metrics.duplicateLineCreates=metrics.lineCreates-lines;
 const geometryStart=performance.now();
 for(let i=2;i<=10001;i++){const item=detail(i);state.record=item;appendLiveTrackPoint(item);renderMap();}
 metrics.geometry10000Ms=performance.now()-geometryStart;metrics.liveTrackRetained=state.track.length;
 metrics.viewport=innerWidth;metrics.horizontalOverflow=document.documentElement.scrollWidth>innerWidth;
 const report=document.createElement('pre');report.id='benchmark-report';report.textContent=JSON.stringify(metrics);
 report.hidden=true;document.body.append(report);document.body.setAttribute('data-benchmark','PASS');
})();
'''
reports = []
with tempfile.TemporaryDirectory(prefix='wave-dashboard-budget-') as temp:
    path = Path(temp)
    page = path / 'benchmark.html'
    page.write_text(html.replace('</head>', '<style>' + css + '</style></head>').replace(
        '</body>', '<script>' + fixture + app + checks + '</script></body>'), encoding='utf-8')
    for width, height in [(1440,1000),(390,844)]:
        result = subprocess.run(['node', str(root / 'test/frontend/run_edge.cjs'), page.as_uri(),
            str(width),str(height),str(path / str(width)),'data-benchmark'],
            capture_output=True,text=True,encoding='utf-8',timeout=60,creationflags=subprocess.CREATE_NO_WINDOW)
        match = re.search(r'<pre id="benchmark-report" hidden="">(.*?)</pre>',result.stdout)
        if not match:
            print(re.findall(r'<body[^>]*>',result.stdout));print(result.stderr[-1000:])
            raise SystemExit('Browser benchmark failed')
        report=json.loads(match.group(1));report['window']=[width,height]
        if not args.baseline:
            assert report['openRequests']==3 and report['indexItems']==100 and report['trackItems']==100
            assert report['liveTrackRetained']<=1000 and report['duplicateFullRenders']==0
            assert not report['horizontalOverflow']
            assert report['domLayoutP95Ms']<=50
        reports.append(report)
result={'layout':'baseline HEAD' if args.baseline else 'WI-068','tripPublishCount':21600,
        'catalogSignals':404,'mapAdapter':'counting stub; no tile/raster measurements','reports':reports}
print(json.dumps(result,indent=2))
if args.output:
    Path(args.output).write_text(json.dumps(result,indent=2)+'\n',encoding='utf-8')
