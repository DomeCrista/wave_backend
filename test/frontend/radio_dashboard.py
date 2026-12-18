"""Offline Edge radio smoke and bounded DOM benchmark; no database."""
import argparse
import html as html_module
import json
from pathlib import Path
import re
import subprocess
import tempfile

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--output', type=Path)
args = parser.parse_args()
root = Path(__file__).resolve().parents[2]
html = (root / 'backend/static/index.html').read_text(encoding='utf-8')
html = re.sub(r'<script[^>]*src=[^>]*></script>', '', html)
html = re.sub(r'<link[^>]*>', '', html)
css = (root / 'backend/static/app.css').read_text(encoding='utf-8')
app = (root / 'backend/static/app.js').read_text(encoding='utf-8')
fixture = r'''

let legacyRadio=false;
const metrics={requests:0,maxPage:0,maxRetained:0,pagedRecords:0};
const fixtureRecord=()=>({boot_id:'1',trip_number:0,sequence_number:0,uptime_ms:1000000,
 measurements:[],dbc_measurements:[],gps:{fix_valid:false}});
const rf=(code,at)=>({has_observation:true,observed_uptime_ms:String(at),rssi_code:code,
 ber_code:99,ber_interval:null,rssi_dbm:code===99?null:-113+2*code,
 rssi_relation:code===99?null:code===0?'AT_MOST':code===31?'AT_LEAST':'EXACT',age_ms:'0',quality:code===99?'UNAVAILABLE':'VALID'});
const radioRecord=n=>({schema_version:1,device_id:'fixture',boot_id:'1',diagnostic_id:String(n+1),created_uptime_ms:String(n*10),
 rf:rf(n%17===1?99:n%32,n*10),registration:{has_observation:true,status:1,observed_uptime_ms:'0',age_ms:String(n*10)},
 last_loss:{loss_id:String(Math.floor(n/1000)+1),observed_uptime_ms:String(Math.floor(n/1000)*10000),kind:'MQTT',
  rf_before_loss:rf(0,Math.floor(n/1000)*10000)}});
window.fetch=async path=>{
 const url=new URL(path,'http://fixture'),q=url.searchParams;let body;
 if(url.pathname==='/health')body={status:'ok'};
 else if(url.pathname==='/dbc-catalog')body={items:[]};
 else if(url.pathname==='/devices')body={items:[{device_id:'fixture'}]};
 else if(url.pathname.endsWith('/trips'))body={items:[{boot_id:'1',trip_number:0,message_count:1,first_sequence:0,last_sequence:0}]};
 else if(url.pathname.endsWith('/live'))body={boot_id:'1',trip_number:0,sequence_number:0,age_ms:0,online:true,publish:fixtureRecord()};
 else if(url.pathname.endsWith('/messages'))body=q.has('sequence_number')?{item:fixtureRecord()}:{items:[{sequence_number:0,uptime_ms:1000000}]};
 else if(url.pathname.endsWith('/radio')) {
  metrics.requests++;const from=Number(q.get('from_uptime_ms')),to=Number(q.get('to_uptime_ms'));
  const start=q.has('cursor')?Number(JSON.parse(q.get('cursor'))[1]):Math.ceil(from/10);
  const count=legacyRadio?0:Math.max(0,Math.min(Number(q.get('limit')),Math.floor(to/10)-start+1,100000-start));
  const items=Array.from({length:count},(_,i)=>radioRecord(start+i));metrics.maxPage=Math.max(metrics.maxPage,count);
  body={items,latest:legacyRadio?null:radioRecord(99999),next_cursor:count&&start+count<100000&&((start+count)*10<=to)?JSON.stringify([String((start+count-1)*10),String(start+count)]):null};
 } else body={items:[]};
 return {ok:true,json:async()=>body};
};
window.addEventListener('error',e=>document.body.setAttribute('data-error',e.message));
window.addEventListener('unhandledrejection',e=>document.body.setAttribute('data-error',String(e.reason)));
'''
checks = r'''

(async()=>{
 const wait=()=>new Promise(r=>setTimeout(r,1));
 const ready=async()=>{while(radio.loading)await wait();};
 await new Promise(r=>setTimeout(r,150));
 if(metrics.requests!==0)throw Error('Closed panel requested radio');
 document.getElementById('radio-toggle').click();await ready();
 document.getElementById('radio-from').value='0';document.getElementById('radio-to').value='1000000';
 document.getElementById('radio-apply').click();await ready();
 if(radio.rows.length!==500)throw Error('Wrong initial page');
 if(!document.getElementById('radio-rows').textContent.includes('<= -113'))throw Error('CSQ0 limit not visible');
 if(!document.getElementById('radio-rows').textContent.includes('non disponibile'))throw Error('Unknown RF not visible');
 const durations=[];
 for(let i=0;i<30;i++) {const t=performance.now();renderRadio();void document.getElementById('radio-content').offsetHeight;durations.push(performance.now()-t);}
 durations.sort((a,b)=>a-b);metrics.renderLayoutP95Ms=durations[28];
 metrics.plotElements=document.getElementById('radio-chart').children.length;
 metrics.tableRows=document.getElementById('radio-rows').children.length;
 let pages=0;
 do {
  pages++;metrics.pagedRecords+=radio.rows.length;metrics.maxRetained=Math.max(metrics.maxRetained,radio.rows.length);
  if(radio.cursor){document.getElementById('radio-next').click();await ready();}else break;
 } while(pages<201);
 if(metrics.pagedRecords!==100000||metrics.maxRetained>500||metrics.maxPage>500||metrics.plotElements>256)throw Error('Pagination/cap incorrect');
 metrics.pages=pages;
 legacyRadio=true;document.getElementById('radio-apply').click();await ready();
 if(!document.getElementById('radio-current').textContent.includes('non significa potenza zero'))throw Error('Legacy missing state');
 legacyRadio=false;setView('live');await new Promise(r=>setTimeout(r,30));await ready();
 metrics.liveReady=state.view==='live'&&!!radio.summary;
 radio.seenAt=performance.now()-16000;renderRadio();
 if(!document.getElementById('radio-current').textContent.includes('STALE'))throw Error('Live TTL did not expire');
 if(!document.getElementById('radio-current').textContent.includes('Nessuna nuova diagnostica'))throw Error('Missing receive age');
 metrics.horizontalOverflow=document.documentElement.scrollWidth>innerWidth;metrics.viewport=innerWidth;
 if(!metrics.liveReady||metrics.horizontalOverflow||document.body.hasAttribute('data-error')||metrics.renderLayoutP95Ms>50)throw Error('Live/layout/budget failed');
 document.getElementById('radio-toggle').click();const before=metrics.requests;syncRadio();
 if(before!==metrics.requests)throw Error('Closing requests radio');
 const report=document.createElement('pre');report.id='radio-report';report.hidden=true;report.textContent=JSON.stringify(metrics);document.body.append(report);
 document.body.setAttribute('data-radio-smoke','PASS');
})().catch(e=>{document.body.setAttribute('data-error',String(e));document.body.setAttribute('data-radio-smoke','FAIL');});
'''
reports=[]
with tempfile.TemporaryDirectory(prefix='wave-radio-dashboard-') as directory:
    path=Path(directory); page=path/'radio.html'
    page.write_text(html.replace('</head>','<style>'+css+'</style></head>').replace('</body>',
        '<script>'+fixture+app+checks+'</script></body>'),encoding='utf-8')
    for width,height in ((1440,1000),(390,844)):
        result=subprocess.run(['node',str(root/'test/frontend/run_edge.cjs'),page.as_uri(),str(width),str(height),
            str(path/str(width)),'data-radio-smoke'],capture_output=True,text=True,encoding='utf-8',timeout=60,
            creationflags=subprocess.CREATE_NO_WINDOW)
        match=re.search(r'<pre id="radio-report" hidden="">(.*?)</pre>',result.stdout)
        if 'data-radio-smoke="PASS"' not in result.stdout or not match:
            print(re.findall(r'<body[^>]*>',result.stdout));print(result.stderr[-1200:]);raise SystemExit(f'FAIL radio Edge {width}')
        report=json.loads(html_module.unescape(match.group(1)));report['window']=[width,height];reports.append(report)
        print(f'PASS radio Edge {width}x{height}; retained {report["maxRetained"]}; render+layout p95 {report["renderLayoutP95Ms"]:.2f}ms')
if args.output:args.output.write_text(json.dumps({'reports':reports,'mode':'offline synthetic API, DOM+layout; no HTTP/SQLite/CAN'},indent=2)+'\n',encoding='utf-8')
