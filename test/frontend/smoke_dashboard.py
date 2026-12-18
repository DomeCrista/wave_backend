"""Offline Edge smoke: temporary HTML/profile, synthetic telemetry, no backend/DB."""
import re
import subprocess
import tempfile
from pathlib import Path

root = Path(__file__).resolve().parents[2]
browser = Path('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')
html = (root / 'backend/static/index.html').read_text(encoding='utf-8')
html = re.sub(r'<script[^>]*src=[^>]*></script>', '', html)
html = re.sub(r'<link[^>]*>', '', html)
css = (root / 'backend/static/app.css').read_text(encoding='utf-8')
app = (root / 'backend/static/app.js').read_text(encoding='utf-8')
fixture = '''
window.addEventListener('error', event => document.body.setAttribute('data-error', event.message));
window.addEventListener('unhandledrejection', event => document.body.setAttribute('data-error', String(event.reason)));
const smokePublish = sequence => ({boot_id:'1',trip_number:0,sequence_number:sequence,uptime_ms:sequence*500,
 measurements:[{signal_id:2,value:0,quality:1,age_ms:0}, {signal_id:1,value:850,quality:2,age_ms:5000},
 {signal_id:4,value:0,quality:0,age_ms:0}],dbc_measurements:[
 {can_id:1458,signal_name:'P146_Com_tEnvT',value:500,quality:3,age_ms:7}]});
window.fetch = async url => ({ok:true,json:async () => {
 if (url === '/health') return {status:'degraded'};
 if (url === '/dbc-catalog') return {items:[]};
 if (url.startsWith('/devices?')) return {items:[{device_id:'fixture'}]};
 if (url.includes('/trips')) return {items:[{boot_id:'1',trip_number:0,message_count:21600,first_sequence:0,last_sequence:21599}]};
 if (url.includes('/live')) return {online:true,age_ms:0,boot_id:'1',trip_number:0,sequence_number:1,
 publish:smokePublish(1)};
 const params=new URL(url,'http://fixture').searchParams;
 if (url.includes('/messages') && params.has('sequence_number')) return {item:smokePublish(Number(params.get('sequence_number')))};
 if (url.includes('/messages')) {
   const offset=Number(params.get('offset')),limit=Number(params.get('limit'));
   return {items:Array.from({length:Math.min(limit,21600-offset)},(_,i)=>({sequence_number:offset+i,uptime_ms:(offset+i)*500}))};
 }
 if (url.includes('/track')) return {items:Array.from({length:100},()=>({fix_valid:false,latitude:null,longitude:null}))};
 return {items:[]};
}});
'''
checks = '''
setTimeout(async () => {
 const opened = state.index === 21599 && state.publishes.length === 100 && state.pageOffset === 21500;
 await moveIndex(10000);
 const select = document.getElementById('replay-speed');select.value='2';select.dispatchEvent(new Event('change'));
 const archivePass = opened && state.record.sequence_number === 10000 && state.pageOffset === 10000
   && state.replaySpeed === 2 && document.documentElement.scrollWidth <= innerWidth;
 document.body.setAttribute('data-archive',archivePass?'PASS':'FAIL');
 const selected=state.record;
 for(const [sats,mode,level] of [[3,2,1],[4,3,2],[6,3,3],[9,3,4],[12,3,5]]) {
   state.record={...selected,gps:{fix_valid:true,fix_mode:mode,sats_total:sats,latitude:0,longitude:0,hdop:1.2}};
   renderSummary();
   if(document.querySelectorAll('#summary-gps-indicator .is-lit').length!==level ||
      !document.getElementById('summary-gps-indicator').getAttribute('aria-label').includes(level+' tacche su 5'))
     throw Error('GPS bars/aria-label');
 }
 document.getElementById('summary-gps-guide').open=true;
 if(document.documentElement.scrollWidth>innerWidth)throw Error('GPS guide overflow');
 document.getElementById('summary-gps-guide').open=false;
 state.record={...selected,gps:{fix_valid:false}};renderSummary();
 if(document.querySelectorAll('#summary-gps-indicator .is-lit').length!==0)throw Error('NOFIX bars');
 const observation={has_observation:true,observed_uptime_ms:'1000',age_ms:'1000',absence_reason:'AVAILABLE',attempt_status:'OK'};
 const network={present:true,ttl_ms:15000,power:{rssi_dbm:-73,relation:'EXACT',observation:{...observation}},
   connection:{technology:'4G',observation:{...observation}}};
 let networkPass=true;
 const expect=(id,value)=>{networkPass=networkPass && document.getElementById(id).textContent===value;};
 for(const technology of ['2G','3G','4G']) {
   network.connection.technology=technology;state.record={...selected,schema_version:4,mobile_network:network};renderSummary();
   expect('summary-rssi','-73');expect('summary-technology',technology);
   expect('summary-rssi-strength','Buono');
   networkPass=networkPass && document.querySelectorAll('#summary-rssi-indicator .is-lit').length===4
     && document.getElementById('summary-rssi-indicator').getAttribute('aria-label').includes('4 tacche su 5');
 }
 document.getElementById('summary-rssi-guide').open=true;
 networkPass=networkPass && document.documentElement.scrollWidth<=innerWidth;
 document.getElementById('summary-rssi-guide').open=false;
 for(const [relation,value,text] of [['AT_MOST',-113,'≤-113'],['AT_LEAST',-51,'≥-51']]) {
   network.power.relation=relation;network.power.rssi_dbm=value;renderSummary();expect('summary-rssi',text);
 }
 network.power.rssi_dbm=null;network.power.observation.absence_reason='UNKNOWN_VALUE';renderSummary();
 expect('summary-rssi','—');expect('summary-rssi-quality','non disponibile');
 expect('summary-rssi-strength','Nessuna misura');
 network.power.rssi_dbm=-73;network.power.observation.absence_reason='AVAILABLE';network.power.observation.age_ms='15000';
 network.power.observation.attempt_status='TIMEOUT';renderSummary();expect('summary-rssi-quality','scaduto');
 expect('summary-rssi-attempt','Ultimo tentativo: timeout');
 network.power.observation.invalidated=true;network.power.observation.absence_reason='NO_SERVICE';renderSummary();
 expect('summary-rssi','—');expect('summary-rssi-quality','nessun servizio');
 network.connection.technology=null;network.connection.observation.absence_reason='NOT_SUPPORTED';renderSummary();
 expect('summary-technology','—');expect('summary-technology-quality','non supportato');
 state.record={...selected,schema_version:4};renderSummary();expect('summary-rssi-quality','non fornito');
 state.record={...selected,schema_version:3};renderSummary();expect('summary-rssi-quality','non presente nel trip');
 networkPass=networkPass && document.documentElement.scrollWidth<=innerWidth;
 document.body.setAttribute('data-network',networkPass?'PASS':'FAIL');state.record=selected;
 setView('live');
}, 100);
setTimeout(() => {
 const pass = document.getElementById('summary-speed').textContent === '0'
 && document.getElementById('summary-rpm-quality').textContent === 'non aggiornato'
 && document.getElementById('summary-temp-quality').textContent === 'fuori intervallo'
 && document.getElementById('summary-gear').textContent === '\u2014'
 && document.getElementById('live-status').textContent === 'ESP in linea'
 && document.body.getAttribute('data-archive') === 'PASS'
 && document.body.getAttribute('data-network') === 'PASS'
 && document.documentElement.scrollWidth <= window.innerWidth;
 document.body.setAttribute('data-smoke', pass ? 'PASS' : 'FAIL');
 document.body.setAttribute('data-viewport', window.innerWidth);
 document.body.setAttribute('data-values', JSON.stringify(['summary-speed','summary-rpm-quality','summary-temp-quality','summary-gear','live-status'].map(id => document.getElementById(id).textContent)));
 document.body.setAttribute('data-width', document.documentElement.scrollWidth);
 document.body.setAttribute('data-overflow', JSON.stringify([...document.querySelectorAll('body *')].filter(e => e.getBoundingClientRect().right > innerWidth + 1).slice(0,15).map(e => [e.tagName,e.className,e.id,e.getBoundingClientRect().right])));
}, 1000);
'''
with tempfile.TemporaryDirectory(prefix='wave-dashboard-') as temp:
    path = Path(temp)
    page = path / 'smoke.html'
    page.write_text(html.replace('</head>', '<style>' + css + '</style></head>').replace(
        '</body>', '<script>' + fixture + app + checks + '</script></body>'), encoding='utf-8')
    for width, height in [(1440, 1000), (390, 844)]:
        result = subprocess.run(['node', str(root / 'test/frontend/run_edge.cjs'), page.as_uri(),
            str(width), str(height), str(path / str(width)), 'data-smoke'],
            capture_output=True, text=True, encoding='utf-8', timeout=45,
            creationflags=subprocess.CREATE_NO_WINDOW)
        if 'data-smoke="PASS"' not in result.stdout:
            print(re.findall(r'<body[^>]*>', result.stdout)); print(result.stderr[-1500:])
            raise SystemExit(f'FAIL Edge {width}x{height}')
        viewport = re.search(r'data-viewport="(\d+)"', result.stdout).group(1)
        print(f'PASS Edge {width}x{height}; CSS viewport {viewport}px; bounded archive/seek/speed; quality/zero/live; no overflow')
