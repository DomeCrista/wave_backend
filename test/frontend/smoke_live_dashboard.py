"""Offline production Live UI in Edge, exact CSS viewports, no real DB/service.

HTTP/CDN requests are blocked through CDP by default; fetch returns synthetic telemetry.
Optional --cartography permits the versioned CDN and public tiles with synthetic GPS.
Screenshots are examples from deterministic test data, never captured trips.
"""
import argparse
import json
from pathlib import Path
import re
import subprocess
import tempfile
import threading
from contextlib import contextmanager
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

ROOT = Path(__file__).resolve().parents[2]
FIXTURE = r'''
window.lifecycleToken=crypto.randomUUID();window.lifecycleEvents=[];window.addEventListener('pageshow',e=>{if(e.isTrusted)window.lifecycleEvents.push({persisted:e.persisted});});
window.testErrors=[];
window.addEventListener('error',e=>{if(e.message)testErrors.push(e.message);});
window.addEventListener('unhandledrejection',e=>testErrors.push(String(e.reason)));
const catalog=__CATALOG__;
const labelMetadata=__LABEL_METADATA__;
const observation={has_observation:true,observed_uptime_ms:'1000',age_ms:'0',absence_reason:'AVAILABLE',attempt_status:'OK',invalidated:false};
let sequence=0,liveFailure=false,holdLive=false,releaseLive,liveRequests=0;
function sample(seq=0,speed=72,boot='1362594815427645375') {
 const r={device_id:'wave-fixture',boot_id:boot,trip_number:37,sequence_number:seq,schema_version:4,uptime_ms:1000+seq*500,
  received_at_ms:Date.now(),utc_timestamp_ms:0,firmware_version:'test-fixture',dbc_sha256:'a'.repeat(64),decoder_dbc_sha256:'b'.repeat(64),
  measurements:[{signal_id:1,value:1800+(seq%7)*120,quality:1,source:1,age_ms:0},{signal_id:2,value:speed,quality:1,source:1,age_ms:0},{signal_id:4,value:0,quality:1,source:1,age_ms:0},{signal_id:5,value:18,quality:1,source:1,age_ms:0}],
  dbc_measurements:catalog.filter(c=>c.producer_raw_id).map(c=>({can_id:c.can_id,signal_name:c.signal_name,unit:c.unit,value:0,quality:1,age_ms:0})),
  gps:{fix_valid:true,fix_mode:3,latitude:45,longitude:9,altitude_m:125,speed_kmh:speed,course_deg:359,pdop:1.3,hdop:1.1,vdop:1.4,sats_gps:8,sats_glo:2,sats_bd:2,sats_gal:2,sats_total:seq===0?14:4+seq%11},
  can_health:{frames_received:123456789,read_errors:0,controller_overflows:0,queue_dropped:0,queue_high_watermark:3},
  battery:{present:true,has_observation:true,fresh:true,ttl_ms:15000,age_ms:"0",read_status:"BATTERY_READ_OK",voltage_v:4,state_of_charge_pct:50,rate_pct_per_hour:-2.08,trend:"discharging",low_soc_alert:false,alert_asserted:false,hibernate:false},
  network_health:{state:6,action_attempts:4,action_failures:0,publish_attempts:seq+1,publish_failures:0,last_publish_uptime_ms:1000,last_publish_latency_ms:24},
  mobile_network:{present:true,schema_version:2,ttl_ms:15000,power:{rssi_dbm:seq===0?-73:-85+(seq%7)*3,csq_code:20,relation:'EXACT',observation:{...observation}},connection:{technology:'4G',cops_act:7,observation:{...observation}}},
  raw_frames:__RAW_IDS__.map(id=>({can_id:parseInt(id,16),observed:true,data_hex:'0011223344556677',dlc:8,age_ms:0}))};
 for(const [id,name,value]of [[1390,'DRIVER_SELECTED_DRIVE_MODE',2],[1458,'P146_Com_tEnvT',21.5+(seq%5)*.2],[1554,'INFO_NIV_CARB',33],[1326,'AUTONOMY_KM',410-seq%9],[1010,'STATUS',2]]){const m=r.dbc_measurements.find(m=>m.can_id===id&&m.signal_name===name);if(m)m.value=value;}
 return {device_id:'wave-fixture',online:true,age_ms:0,last_seen_ms:Date.now(),boot_id:boot,trip_number:37,sequence_number:seq,publish:r,
  current_trip:{device_id:'wave-fixture',boot_id:boot,trip_number:37,title:'Trip laboratorio · tragitto in corso',loading:false,uptime_ms:String(r.uptime_ms),fuel_baseline:{value_L:boot==='2'?40:35},fuel_estimate:{model:'user_puretech_warm_v1',status:'estimated',liters:boot==='2'?7:2,rate_lh:.7136,observed_seconds:10,observation_uptime_ms:String(r.uptime_ms),l_per_100km:7.1},distance:{value_m:12345.6,status:'partial',omitted_intervals:1}}};
}
window.currentSample=sample();
const nativeFetch=window.fetch.bind(window);
window.fetch=async (url,options={})=>{if(String(typeof url==='string'?url:url.url).startsWith('https://'))return nativeFetch(url);if(url.endsWith('/live')){liveRequests++;if(holdLive)await new Promise((resolve,reject)=>{releaseLive=resolve;options.signal?.addEventListener('abort',()=>reject(new DOMException('aborted','AbortError')),{once:true});});}return {ok:!liveFailure,status:liveFailure?404:200,json:async()=>{
 if(url.startsWith('/devices?'))return {items:[{device_id:'wave-fixture'},{device_id:'wave-other'}]};
 if(url==='/dbc-catalog')return {items:catalog,...labelMetadata};if(url==='/health')return {status:'ok',http:{healthy:true},mqtt:{enabled:true,healthy:true,received:10,rejected:0}};
 if(url.includes('/track'))return {items:Array.from({length:25},(_,i)=>({fix_valid:i!==7,latitude:45+i*.0001,longitude:9+i*.0002,sequence_number:i+(i>=12?1:0),received_at_ms:10000+i*500+(i>=18?6000:0),course_deg:359,speed_kmh:72}))};
 if(url.endsWith('/live'))return currentSample;throw Error('Unexpected URL '+url);
}};};
'''
CHECKS = r'''
(async()=>{
 if(new URLSearchParams(location.search).has('reloadOnly'))return;
 const checks=[],assert=(condition,name)=>{if(!condition)throw Error(name);checks.push(name);};
 const wait=ms=>new Promise(r=>setTimeout(r,ms));
 for(let i=0;i<100&&!LiveDashboard.state.record;i++)await wait(20);
 const d=LiveDashboard,$=id=>document.getElementById(id);
 const waitingProbe=new LiveMap({container:document.createElement('div'),request:async()=>({items:[]}),controls:{waiting:$('map-waiting')}});
 waitingProbe.render();
 assert(!$('map-waiting').hidden&&$('map-waiting').querySelector('.btn-spinner')&&$('map-waiting').getAttribute('role')==='status','empty GPS shows CoolAdmin waiting spinner with accessible message');
 const loaderRect=$('map-waiting').getBoundingClientRect(),mapRect=document.querySelector('.map-viewport').getBoundingClientRect();
 assert(loaderRect.top>=mapRect.top+100&&loaderRect.right<=mapRect.right&&loaderRect.bottom<=mapRect.bottom,'waiting message fits below map controls');
 waitingProbe.destroy();d.route.render();
 assert($('map-waiting').hidden,'received position hides waiting spinner');
 assert(d.state.record?.boot_id==='1362594815427645375','uint64 boot exact');
 assert($('summary-speed').textContent==='72','initial speed');
 assert($('summary-battery_soc').textContent==='50','battery percent widget');
 assert($('summary-battery_voltage').textContent==='4','battery voltage widget');
 assert($('battery-state-value').textContent==='In scarica (stima)','battery trend estimated');
 assert($('battery-state-detail').textContent.includes('non rilevabile'),'battery source unknown');
 assert(d.sparks.get('battery_soc').chart.data.datasets[0].data.length===1,'battery chart sample');
 const batteryProbe=structuredClone(d.state.record);batteryProbe.battery.age_ms='15000';
 assert(!LiveModel.battery(batteryProbe).fresh&&LiveModel.battery(batteryProbe).trend==='Sconosciuto','battery stale no charge claim');
 assert(!LiveModel.battery(d.state.record,0,false).fresh,'battery offline muted');

 assert($('widget-rpm').querySelector('h2').textContent===labelMetadata.widget_labels.rpm,'configured builtin title');
 assert([...$('chart-signal').options].find(o=>o.value==='semantic:1').textContent===labelMetadata.semantic_labels['1']+' · giri/min','configured chart choice');
 assert(d.cards.get('semantic:1').label.textContent===labelMetadata.semantic_labels['1'],'configured signal card');
 assert(!$('request-status'),'poll status cannot shift layout');
 assert(Chart.getChart($('trend-chart'))===d.chart.chart,'real Chart.js instance');
 assert([...d.sparks.values()].every(s=>s.chart.data.datasets[0].cubicInterpolationMode==='monotone'&&s.chart.data.datasets[0].spanGaps),'smooth continuous widget curves');
 const cubicProbe=WaveCharts.continuous([{x:0,y:0},{x:1,y:null},{x:4,y:8}]);
 assert(cubicProbe[1].y===1.25,'nonlinear cubic missing widget sample');
 assert(d.sparks.size===9&&[...d.sparks.values()].every(s=>s.chart&&s.chart.options.animation===false&&s.chart.options.scales.x.display===false),'nine real CoolAdmin sparklines');
 assert(d.sparks.get('gps').chart.data.datasets[0].data.at(-1).y===14&&d.sparks.get('mobile').chart.data.datasets[0].data.at(-1).y===-73,'GNSS satellites and raw exact RSSI sources');
 $('spark-rpm-samples').open=true;await wait(20);assert($('spark-rpm-rows').children.length>0,'sparkline accessible sample table');$('spark-rpm-samples').open=false;await wait(20);
 assert(d.chart.chart.data.datasets[0].spanGaps===false&&d.chart.chart.options.animation===false,'chart keeps gaps and disables interpolation');
 assert([...document.querySelectorAll('[data-gui-icon]')].every(e=>e.getAttribute('aria-hidden')==='true'&&getComputedStyle(e,'::before').content!=='none'&&getComputedStyle(e,'::before').content!=='normal'),'included CoolAdmin icons render with decorative semantics');
 assert($('summary-gear').textContent==='codice 0','gear raw code zero');
 assert(!$('vehicle-twin'),'twin replaced by current trip');
 assert($('trip-title').textContent==='Trip laboratorio · tragitto in corso','assigned trip title');
 assert($('trip-consumption').textContent==='2','persisted estimated fuel total');
 assert($('trip-distance-quality').textContent.includes('parziale'),'CAN distance coverage');
 assert($('trip-duration').textContent.includes('second'),'ESP duration');
 assert($('trip-mode').textContent==='ECO','confirmed driver-selected mode');
 assert($('network-bars').querySelectorAll('.active').length===4,'RSSI bars');
 assert($('gps-bars').querySelectorAll('.active').length===5,'GPS bars');
 const overflowing=()=>document.documentElement.scrollWidth>innerWidth+1;
 assert(!overflowing(),'closed diagnostics no overflow');
 await document.fonts.ready;
 assert($('chart-title').querySelector('i').getBoundingClientRect().height<=28,'CoolAdmin chart icon remains compact');
 assert(document.fonts.check('900 16px "Font Awesome 7 Free"'),'local icon font loaded');
 assert(getComputedStyle(document.body).fontFamily.includes('Poppins'),'local Poppins selected');
 assert(document.querySelector('body.app.wave .menu-sidebar'),'CoolAdmin sidebar');
 assert(document.querySelectorAll('.wave-nav-placeholder:disabled').length===2,'undefined sections disabled');
 const toggle=$('menu-toggle'),sidebar=$('main-sidebar');
 if(innerWidth<992){
  assert(sidebar.inert,'closed drawer inert');toggle.focus();toggle.click();
  assert(document.body.classList.contains('sidebar-open')&&$('wave-page').inert,'drawer open isolates page');
  assert(sidebar.contains(document.activeElement),'drawer focus transferred');
  const last=sidebar.querySelector('a[href="/debug"]');last.focus();
  document.dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',bubbles:true,cancelable:true}));
  assert(document.activeElement===sidebar.querySelector('a'),'drawer focus wraps');
  document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  assert(sidebar.inert&&!$('wave-page').inert&&document.activeElement===toggle,'Escape restores focus');
  toggle.click();document.querySelector('.sidebar-backdrop').click();assert(sidebar.inert,'backdrop closes drawer');
 }else{
  toggle.click();assert(document.body.classList.contains('sidebar-collapsed'),'desktop sidebar collapses');
  const link=sidebar.querySelector('a[aria-label="Live"]'),tip=bootstrap.Tooltip.getInstance(link);
  tip.show();await wait(200);assert(document.querySelector('[role="tooltip"]'),'CoolAdmin tooltip');tip.hide();
  toggle.click();assert(!document.body.classList.contains('sidebar-collapsed'),'desktop sidebar expands');
 }
 $('diagnostics').open=true;assert(!overflowing(),'open diagnostics no overflow');
 const health=$('health-panel').textContent,identity=$('identity-panel').textContent;
 for(const token of ['Frame ricevuti','Errori lettura','Overflow controller','Frame scartati','Picco coda','Tentativi azione','Errori azione','Tentativi publish','Errori publish','Latenza publish','GNSS','hdop','sats total','RSSI','Tecnologia'])assert(health.includes(token),'diagnostic '+token);
 assert(identity.includes('1362594815427645375')&&identity.includes('test-fixture')&&identity.includes('a'.repeat(64)),'identity fields');
 assert($('raw-frames').children.length===20,'all raw IDs');
 $('show-missing').checked=true;$('show-missing').dispatchEvent(new Event('change'));
 assert(d.cards.size===180,'bounded 180 cards');$('signal-next').click();assert(d.cards.size===180,'page two');$('signal-next').click();assert(d.cards.size===d.sourceRows().length-360,'page three');
 $('signal-search').value='P000_Com_nEng';$('signal-search').dispatchEvent(new Event('input'));assert(d.cards.size===1,'search original DBC');
 $('signal-search').value='zzzz no metric';$('signal-search').dispatchEvent(new Event('input'));assert(d.cards.size===0&&$('signal-groups').textContent.includes('Nessun segnale'),'empty search');
 $('signal-search').value='';$('signal-search').dispatchEvent(new Event('input'));$('show-missing').checked=false;$('show-missing').dispatchEvent(new Event('change'));
 currentSample=sample(1,0);d.receive(currentSample);await wait(550);assert($('summary-speed').textContent==='0','valid zero');
 assert(d.chart.chart.data.datasets[0].data.at(-1).y===0,'chart real zero');
 currentSample=sample(2,100);d.receive(currentSample);await wait(220);
 const middle=Number($('summary-speed').dataset.value),reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
 assert(reduced?middle===100:middle>0&&middle<100,'numeric interpolation midpoint');await wait(350);assert(Number($('summary-speed').dataset.value)===100,'numeric interpolation final');
 currentSample=sample(8,10);d.receive(currentSample);assert(Number($('summary-speed').dataset.value)===10,'sequence gap snaps');assert(d.state.history.at(-1)._gap,'sequence gap chart');
 assert(d.chart.chart.data.datasets[0].data.at(-2).y===null,'chart breaks across sequence gap');
 const kept=d.state.history.length;d.receive(sample(7,0));assert(d.state.history.length===kept&&d.state.record.sequence_number===8,'late lower sequence ignored');
 const invalid=sample(9,0);invalid.publish.measurements[1].quality=3;currentSample=invalid;d.receive(invalid);
 assert($('summary-speed').textContent==='—'&&$('speed-quality').textContent.includes('fuori intervallo'),'invalid speed not zero');
 assert(d.chart.chart.data.datasets[0].data.at(-1).y===null,'invalid chart sample stays null');
 const stale=sample(10,12);stale.publish.measurements[1].quality=2;currentSample=stale;d.receive(stale);assert($('summary-speed').textContent==='12'&&$('speed-quality').textContent.includes('scaduto'),'stale last known');
 const off=sample(11,0);off.online=false;off.age_ms=1600;currentSample=off;d.receive(off);assert($('connection-status').textContent.includes('offline'),'offline');assert($('trip-duration-quality').textContent.includes('ultima durata nota'),'offline duration');
 currentSample=sample(21450,72);d.receive(currentSample);const latency=[];
 for(let i=21451;i<21601;i++){currentSample=sample(i,72);const start=performance.now();d.receive(currentSample);document.body.getBoundingClientRect();latency.push(performance.now()-start);}
 assert(d.state.record.uptime_ms>=10800000,'three-hour trip update window');latency.sort((a,b)=>a-b);const p95=latency[Math.ceil(latency.length*.95)-1];assert(p95<50,'render layout p95 budget');assert(d.state.history.length<=600&&d.state.history.length>=120,'history 600 bounded');assert(d.cards.size<=180,'cards still bounded');assert(d.route.points().length<=2000,'route bounded');
 assert($('chart-samples').children.length===30&&d.chart.chart.data.datasets[0].data.length<=60,'chart and accessible table bounded');
 assert([...d.sparks.values()].every(s=>s.chart.data.datasets[0].data.length<=60),'nine sparklines share bounded history');
 const changeWindow=n=>{$('graph-window').value=String(n);$('graph-window').dispatchEvent(new Event('change'));};
 changeWindow(60);assert($('chart-samples').children.length===60&&d.sparks.get('rpm').chart.data.datasets[0].data.length<=120,'60-sample selectable window');
 $('graph-window').value='custom';$('graph-window').dispatchEvent(new Event('change'));$('graph-custom').value='57';$('graph-apply').click();
 assert(d.customizer.preferences.window===57&&$('chart-samples').children.length===57,'custom graph window');
 $('graph-custom').value='601';$('graph-apply').click();assert(d.customizer.preferences.window===57,'invalid window preserves previous choice');changeWindow(30);
 const grid=document.querySelector('.widget-grid');
 $('widget-choice').value='semantic:5';$('widget-add').click();const added=[...grid.querySelectorAll('.custom-widget')].find(c=>c.dataset.widgetKey==='semantic:5');
 assert(added&&added.querySelector('strong').textContent.includes('18'),'add dynamic semantic measurement');
 const addedSpark=d.customizer.nodes.get('semantic:5').chart;assert(addedSpark.chart,'dynamic widget has real sparkline');
 const customSamples=added.querySelector('details');customSamples.open=true;await wait(20);assert(added.querySelector('tbody').children.length===30,'dynamic widget accessible raw samples');customSamples.open=false;await wait(20);
 added.querySelector('.widget-actions button').click();assert(d.customizer.preferences.widgets.at(-2)==='semantic:5','widget reorder persists');
 added.querySelectorAll('.widget-actions button')[2].click();assert(!added.isConnected&&!addedSpark.chart,'remove widget releases chart');
 $('widget-rpm').querySelectorAll('.widget-actions button')[2].click();assert($('widget-rpm').hidden&&!d.sparks.get('rpm').chart,'remove builtin widget releases chart');
 $('widget-choice').value='builtin:rpm';$('widget-add').click();assert(!$('widget-rpm').hidden&&d.sparks.get('rpm').chart,'restore builtin from chooser');
 $('widget-restore').click();assert(d.customizer.preferences.widgets.length===11,'restore default layout');
 $('widget-choice').value='dbc:1458:P146_Com_tEnvT';$('widget-add').click();
 assert(d.customizer.nodes.get('dbc:1458:P146_Com_tEnvT')?.chart.chart,'add dynamic DBC measurement');
 const verifyWidgetLayout=()=>{
  const cards=[...grid.querySelectorAll('article')].filter(c=>!c.hidden),near=(a,b)=>Math.abs(a-b)<1;
  for(const card of cards){
   const box=card.getBoundingClientRect(),actions=card.querySelector('.widget-actions').getBoundingClientRect();
   assert(near(box.bottom-actions.bottom,21)&&near(box.right-actions.right,21),'widget equal bottom/right inset '+(card.id||card.dataset.widgetKey));
   const trend=card.querySelector('.widget-trend');if(trend&&!trend.hidden)assert(trend.getBoundingClientRect().bottom<=actions.top-15,'widget trend and toolbar do not overlap');
   for(const button of card.querySelectorAll('.widget-actions button'))assert(button.querySelector('i[aria-hidden="true"]')&&getComputedStyle(button.querySelector('i'),'::before').content!=='none'&&button.getBoundingClientRect().width===44,'CoolAdmin action icon and touch target');
  }
  for(const a of cards)for(const b of cards)if(near(a.getBoundingClientRect().top,b.getBoundingClientRect().top))assert(near(a.querySelector('.widget-actions').getBoundingClientRect().top,b.querySelector('.widget-actions').getBoundingClientRect().top),'widget actions align across same row');
 };
 await wait(50);verifyWidgetLayout();
 const networkLegend=$('widget-mobile').querySelector('.indicator-legend');networkLegend.open=true;await wait(50);verifyWidgetLayout();networkLegend.open=false;await wait(50);
 const saved=new WaveDashboard.Preferences(localStorage);assert(saved.window===30&&saved.widgets.includes('dbc:1458:P146_Com_tEnvT'),'browser storage preserves layout and window');
 const switchedRat=sample(21601,72);switchedRat.publish.mobile_network.connection.technology='3G';currentSample=switchedRat;d.receive(switchedRat);assert(d.sparks.get('mobile').chart.data.datasets[0].data.at(-2).reconstructed===true,'RSSI RAT gap becomes reconstructed segment');
 assert($('retry-spinner').hidden&&!$('retry-button').disabled,'settled request clears spinner');
 const keptRecord=d.state.record,keptHistory=d.state.history.length;
 $('diagnostics').open=true;const group=document.querySelector('.signal-group');if(group)group.open=false;
 $('signal-search').focus({preventScroll:true});window.scrollTo({top:0,behavior:'instant'});await wait(100);holdLive=true;const requestsBefore=liveRequests,heroY=document.querySelector('.hero-grid').getBoundingClientRect().top;
 $('retry-button').click();await wait(20);
 assert($('retry-button').disabled&&!$('retry-spinner').hidden&&$('retry-label').textContent==='Riprovo\u2026','delayed manual request busy');
 assert(document.querySelector('.hero-grid').getBoundingClientRect().top===heroY,'pending poll keeps content position ('+heroY+' → '+document.querySelector('.hero-grid').getBoundingClientRect().top+', scroll '+scrollY+')');
 assert(d.state.record===keptRecord&&d.state.history.length===keptHistory,'retry retains last snapshot');
 assert(!$('summary-speed').classList.contains('skeleton-line'),'ordinary request avoids full skeleton');
 assert(document.activeElement===$('signal-search')&&$('diagnostics').open&&(!group||!group.open),'pending request preserves focus and disclosure');
 $('retry-button').click();assert(liveRequests===requestsBefore+1,'pending retry cannot duplicate requests');
 if(reduced)assert(getComputedStyle($('retry-spinner')).animationName==='none','reduced spinner stays static');
 holdLive=false;releaseLive();await wait(30);
 assert(!$('retry-button').disabled&&$('retry-spinner').hidden&&!$('retry-toast').hidden,'real response completes manual feedback');
 $('retry-toast-close').click();assert($('retry-toast').hidden&&document.activeElement===$('retry-button'),'toast closes with keyboard focus return');
 await d.poll();assert($('retry-toast').hidden,'ordinary identical poll creates no notification');
 if(group)group.open=true;
 liveFailure=true;await d.poll();assert(!$('error-status').hidden&&$('error-status').textContent.includes('404'),'visible 404 retry error');liveFailure=false;
 currentSample=sample(0,0,'2');d.receive(currentSample);assert(d.state.history.length===1,'boot change history reset');assert($('summary-speed').textContent==='0','boot change no blend');
 d.receive(sample(164,99));assert(d.state.record.boot_id==='2','retired boot ignored');
 currentSample=sample(1,72,'2');d.receive(currentSample);await wait(550);
 if(__CARTOGRAPHY__){
  for(let i=0;i<200&&!d.route.mapReady;i++)await wait(50);
  assert(d.route.mapReady,'real MapLibre loaded');assert(d.route.map.getPitch()===60,'real navigation pitch');
  assert(d.route.marker.getElement().classList.contains('wave-navigation-marker'),'directional GPS marker');
  const routeFeatures=d.route.route.geometry().features;
  assert(routeFeatures.filter(f=>f.properties.reconstructed).length===3,'no-fix sequence and time gaps reconstructed');
  assert(routeFeatures.filter(f=>f.properties.reconstructed).every(f=>f.geometry.coordinates.length===17),'cubic reconstructed bridges sampled');
  assert(routeFeatures.every((f,i)=>!i||JSON.stringify(routeFeatures[i-1].geometry.coordinates.at(-1))===JSON.stringify(f.geometry.coordinates[0])),'route connected from departure to arrival');
  assert(d.route.map.getPaintProperty('route-reconstructed','line-gradient').includes('#d63031'),'real red reconstruction gradient');
  assert(document.querySelector('.map-legend').textContent.includes('Gradiente rosso'),'map reconstruction legend');
  assert(d.route.map.getLayer('building-3d')?.type==='fill-extrusion','real building extrusion layer');
  for(let i=0;i<200&&!d.route.map.isSourceLoaded('openmaptiles')&&!d.route.buildingsUnavailable;i++)await wait(50);
  assert(!d.route.buildingsUnavailable&&d.route.map.isSourceLoaded('openmaptiles'),'real vector building tiles loaded');
  window.realBuildingPolygons=d.route.map.querySourceFeatures('openmaptiles',{sourceLayer:'building'}).length;
  assert(window.realBuildingPolygons>0,'real building polygons received');
  assert(d.route.map.getLayoutProperty('building-3d','visibility')==='visible','navigation buildings visible');
  $('map-follow').click();await wait(50);assert(d.route.mode==='overview'&&!$('map-follow').checked,'switch off shows overview');
  assert(d.route.map.getLayoutProperty('building-3d','visibility')==='none','overview buildings hidden');
  assert(d.route.map.getLayer('route-reconstructed').type==='line','overview reconstructed path preserved');
  $('map-follow').click();await wait(50);
  assert(d.route.map.getLayoutProperty('building-3d','visibility')==='visible','follow buildings restored');
  $('map-view').value='2d';$('map-view').dispatchEvent(new Event('change'));await wait(50);
  assert(d.route.map.getPitch()===0&&d.route.map.getBearing()===0,'2D north up');
  assert(d.route.map.getLayoutProperty('building-3d','visibility')==='none','2D hides buildings');
  $('map-view').value='3d';$('map-view').dispatchEvent(new Event('change'));await wait(50);
  assert(d.route.map.getPitch()===60,'3D pitch restored');
  d.route.map.fire('movestart',{originalEvent:new Event('pointerdown')});
  const cameraCenter=d.route.map.getCenter();d.route.render();
  assert(d.route.suspended&&!$('map-follow').checked&&$('map-follow').title.includes('riprendere'),'free exploration switches follow off and offers resume');
  assert(d.route.map.getCenter().lng===cameraCenter.lng,'free exploration keeps camera');
  $('map-center').click();assert(d.route.suspended,'center does not resume camera');
  $('map-follow').click();assert(!d.route.suspended&&$('map-follow').checked,'switch on resumes camera');
  assert(document.querySelector('.wave-start-marker').getAttribute('aria-label')==='Partenza'&&!document.querySelector('.wave-end-marker'),'map endpoints labeled');
 }else{
  for(let i=0;i<100&&!$('map-status').textContent.includes('schema GPS 2D');i++)await wait(20);
  assert($('map-status').textContent.includes('schema GPS 2D'),'blocked CDN explicit fallback');assert($('trip-map').querySelector('svg')?.getAttribute('aria-label').includes('2D'),'local route remains visible');
  assert($('trip-map').querySelectorAll('linearGradient').length===3,'fallback red gradients for three reconstructed gaps');
 }
 assert($('trip-consumption').textContent==='7','new boot model total isolated');
 const lower=sample(2,72,'2');lower.publish.dbc_measurements.find(m=>m.can_id===1554&&m.signal_name==='INFO_NIV_CARB').value=32;
 lower.current_trip.fuel_estimate.liters=8;currentSample=lower;d.receive(lower);await wait(700);assert($('trip-consumption').textContent==='8','new persisted total replaces previous estimate');
 assert($('trip-driver-seatbelt').textContent.includes('Non disponibile'),'belt without observation remains unavailable');
 const raised=sample(3,72,'2');raised.publish.dbc_measurements.find(m=>m.can_id===1554&&m.signal_name==='INFO_NIV_CARB').value=42;
 raised.current_trip.fuel_estimate.liters=8;currentSample=raised;d.receive(raised);assert($('trip-consumption').textContent==='8'&&$('trip-consumption-quality').textContent.includes('L/100 km'),'tank increase does not alter estimated fuel');
 currentSample=sample(4,72,'2');d.receive(currentSample);await wait(550);
 const nofix=sample(5,72,'2');nofix.publish.gps.fix_valid=false;currentSample=nofix;d.receive(nofix);
 assert($('gps-value').textContent==='Nessun fix'&&$('gps-bars').querySelectorAll('.active').length===0,'no-fix has no satellite strength');
 assert(d.sparks.get('gps').chart.data.datasets[0].data.at(-1).reconstructed===true&&d.sparks.get('gps').chart.data.datasets[0].data.at(-1).y!==null,'GNSS no-fix retains reconstructed endpoint');
 assert($('map-status').textContent.includes('nessun fix'),'no-fix keeps historical map explicit');
 assert($('map-badge').textContent==='Fix assente','map badge reports absent fix');
 assert($('map-age').textContent.startsWith('Ultima posizione: '),'map valid position age visible');
 const capped=sample(6,72,'2');capped.publish.mobile_network.power.rssi_dbm=-51;capped.publish.mobile_network.power.relation='AT_LEAST';currentSample=capped;d.receive(capped);
 const cappedPoint=d.sparks.get('mobile').chart.data.datasets[0].data.at(-1);
 assert(cappedPoint.y===-51&&cappedPoint.relation==='AT_LEAST','capped RSSI remains visible as lower bound');
 $('spark-mobile-samples').open=true;await wait(20);assert($('spark-mobile-rows').lastElementChild.textContent.includes('\u2265'),'RSSI table preserves inequality');$('spark-mobile-samples').open=false;
 const foreign=sample(6,99,'2');foreign.device_id='wave-other';d.receive(foreign);
 assert(d.state.record.sequence_number===6,'foreign device snapshot ignored');
 currentSample=sample(7,72,'2');currentSample.publish.mobile_network.power.rssi_dbm=-51;currentSample.publish.mobile_network.power.relation='AT_LEAST';d.receive(currentSample);await wait(100);
 $('diagnostics').open=false;assert(!overflowing(),'final no overflow');assert(testErrors.length===0,'no uncaught errors');
 function checkMapOverlay(){
  const viewport=document.querySelector('.map-viewport'),bounds=viewport.getBoundingClientRect();
  const view=$('map-view').closest('label').getBoundingClientRect(),full=$('map-expand').getBoundingClientRect(),center=$('map-center').getBoundingClientRect(),follow=$('map-follow').closest('label').getBoundingClientRect();
  const overlap=(a,b)=>a.left<b.right&&a.right>b.left&&a.top<b.bottom&&a.bottom>b.top;
  assert(Math.abs(view.left-bounds.left-12)<2&&Math.abs(view.top-bounds.top-12)<2,'2D/3D overlay top left');
  assert(Math.abs(bounds.right-full.right-12)<2&&Math.abs(full.top-bounds.top-12)<2,'fullscreen overlay top right');
  assert(Math.abs(center.right-full.right)<2&&Math.abs(center.top-full.bottom-8)<2,'center directly below fullscreen');
  assert(Math.abs((follow.left+follow.right)/2-(bounds.left+bounds.right)/2)<2&&Math.abs(follow.top-bounds.top-12)<2,'follow switch centered at top');
  const followControl=$('map-follow').closest('label');
  assert(!followControl.textContent.trim()&&followControl.querySelectorAll('[data-gui-icon]').length===2&&$('map-follow').getAttribute('aria-label')==='Segui posizione','follow switch icons only with accessible name');
  assert(!$('map-mode')&&$('map-follow').getAttribute('role')==='switch','single follow/route on off switch');
  assert($('map-status').classList.contains('visually-hidden'),'map status line hidden visually with accessible status retained');
  assert($('map-center').getAttribute('aria-label')==='Centra ultima posizione'&&!$('map-center').textContent.trim(),'center icon only with accessible name');
  const controls=[view,full,center,follow];
  assert(controls.every(r=>r.width>=44&&r.height>=44&&r.left>=bounds.left&&r.right<=bounds.right&&r.top>=bounds.top&&r.bottom<=bounds.bottom),'map overlay targets fit viewport and touch sizes');
  assert(controls.every((r,i)=>controls.slice(i+1).every(other=>!overlap(r,other))),'map overlay controls do not overlap: '+JSON.stringify(controls.map(r=>({x:r.x,y:r.y,width:r.width,height:r.height}))));
  const credits=[...$('trip-map').querySelectorAll('.maplibregl-ctrl-attrib')].map(e=>e.getBoundingClientRect());
  assert(credits.every(r=>controls.every(control=>!overlap(r,control))),'map overlays preserve visible attributions');
  if(credits.length){
   const attribution=$('trip-map').querySelector('.maplibregl-ctrl-attrib');
   assert(!attribution.classList.contains('maplibregl-compact-show'),'map credits initially collapsed');
   const toggle=attribution.querySelector('summary');toggle.click();
   assert(attribution.classList.contains('maplibregl-compact-show')&&attribution.textContent.includes('OpenStreetMap'),'map credits available from info button');
   toggle.click();
  }
 }
 checkMapOverlay();
 const panel=$('map-panel'),expand=$('map-expand'),priorOverflow=document.body.style.overflow;
 const nativeRequest=panel.requestFullscreen;panel.requestFullscreen=()=>Promise.reject(new Error('fixture: native unavailable'));
 expand.focus();expand.click();await wait(50);
 assert(d.route.expanded&&expand.getAttribute('aria-expanded')==='true','map expands when native fullscreen unavailable');
 assert(panel.getAttribute('role')==='dialog'&&panel.getAttribute('aria-modal')==='true','expanded map accessible dialog');
 const panelRect=panel.getBoundingClientRect();assert(panelRect.width===innerWidth&&panelRect.height===innerHeight,'expanded map fills viewport');
 checkMapOverlay();
 assert(document.querySelector('.current-trip-panel').inert,'expanded map background inert');
 const panelItems=[...panel.querySelectorAll('button:not(:disabled),select:not(:disabled),input:not(:disabled),summary,a[href],[tabindex="0"]')].filter(e=>e.getClientRects().length);
 panelItems[0].focus();document.dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',shiftKey:true,bubbles:true,cancelable:true}));
 assert(document.activeElement===panelItems.at(-1),'expanded map focus wraps backward');
 document.dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',bubbles:true,cancelable:true}));
 assert(document.activeElement===panelItems[0],'expanded map focus wraps forward');
 document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));await wait(50);
 assert(!d.route.expanded&&!document.querySelector('.current-trip-panel').inert&&document.body.style.overflow===priorOverflow&&document.activeElement===expand,'Escape restores map, background, scroll and focus');
 expand.click();await wait(20);expand.click();assert(!d.route.expanded,'expanded map closes by button');
 panel.requestFullscreen=nativeRequest;assert(!overflowing(),'map controls no overflow after collapse');
 if(reduced)assert(Number($('trip-consumption').dataset.value)===7,'reduced motion trip values');
 window.liveVerificationResult={pass:true,width:innerWidth,height:innerHeight,reduced,checks,p95_ms:p95,benchmark:{updates:150,first_sequence:21451,last_sequence:21600,uptime_ms:10801000},card_count:d.cards.size,history_count:d.state.history.length,route_points:d.route.points().length,network:__CARTOGRAPHY__?'Real CDN/OSM, synthetic GPS, mocked API':'HTTP/CDN blocked, mocked API',errors:testErrors};
})().catch(e=>{window.liveVerificationResult={pass:false,error:String(e),map_status:document.getElementById('map-status')?.textContent,errors:testErrors,overflow:[...document.querySelectorAll('body *')].filter(e=>e.getBoundingClientRect().right>innerWidth+1).slice(0,15).map(e=>[e.tagName,e.id,e.className,e.getBoundingClientRect().right])};});
'''


@contextmanager
def navigation_origin(directory, enabled):
    if not enabled:
        yield (directory / 'smoke.html').as_uri()
        return
    class Handler(SimpleHTTPRequestHandler):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=str(directory), **kwargs)
        def log_message(self, *args):
            pass
    server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f'http://127.0.0.1:{server.server_port}/smoke.html'
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=ROOT / 'docs/development')
    parser.add_argument('--viewport', help='Run only WIDTHxHEIGHT')
    parser.add_argument('--navigation', action='store_true', help='Navigate away/back over temporary loopback HTTP')
    parser.add_argument('--cartography', action='store_true', help='Permit actual MapLibre CDN/OSM with synthetic GPS')
    parser.add_argument('--no-screenshots', action='store_true', help='Run DOM/interaction checks without image captures')
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    inventory = json.loads((ROOT / 'docs/telemetry/live-data-inventory.json').read_text(encoding='utf-8'))
    html = (ROOT / 'backend/static/live.html').read_text(encoding='utf-8')
    # Execute the generated page's actual asset stack, with local font URLs.
    styles = re.findall(r'<link[^>]+href="([^"]+)"', html)
    script_urls = re.findall(r'<script[^>]+src="([^"]+)"', html)
    css_parts = []
    font_assets = {}
    for url in styles:
        asset = ROOT / 'backend/static' / url.lstrip('/')
        text = asset.read_text(encoding='utf-8')
        def font_url(match):
            target = match.group(1).strip('\'"')
            if target.startswith(('data:', 'http:', 'https:', '#')):
                return match.group(0)
            filename, _, fragment = target.partition('#')
            filename = filename.split('?', 1)[0]
            font_path = (asset.parent / filename).resolve()
            uri = font_path.as_uri()
            if args.navigation:
                font_assets[font_path.name] = font_path
                uri = 'fonts/' + font_path.name
            return 'url("' + uri + ('#' + fragment if fragment else '') + '")'
        css_parts.append(re.sub(r'url\(([^)]+)\)', font_url, text))
    css = '\n'.join(css_parts)
    scripts = '\n'.join((ROOT / 'backend/static' / url.lstrip('/')).read_text(encoding='utf-8')
                        for url in script_urls)
    html = re.sub(r'<script[^>]*src=[^>]*></script>', '', html)
    html = re.sub(r'<link[^>]*>', '', html)
    labels = json.loads((ROOT / 'config/frontend-labels.json').read_text(encoding='utf-8'))
    metadata = {'semantic_labels': labels['semantic'], 'widget_labels': labels['widgets']}
    fixture = FIXTURE.replace('__CATALOG__', json.dumps(inventory['dbc_catalog'], ensure_ascii=False)).replace('__RAW_IDS__', json.dumps(inventory['raw_can_ids'])).replace('__LABEL_METADATA__', json.dumps(metadata, ensure_ascii=False))
    page_content = html.replace('</head>', '<style>' + css + '</style></head>').replace('</body>', '<script>' + fixture + scripts + CHECKS.replace('__CARTOGRAPHY__', str(args.cartography).lower()) + '</script></body>')
    viewports = [(1440, 1000, False), (768, 1024, False), (390, 844, False), (320, 740, False), (844, 390, False), (390, 844, True)]
    if args.viewport:
        width, height = map(int, args.viewport.split('x'))
        viewports = [(width, height, False)]
    results = []
    with tempfile.TemporaryDirectory(prefix='wave-live-ui-') as temp:
        temp_path = Path(temp)
        if args.navigation:
            (temp_path / 'fonts').mkdir()
            for name, source in font_assets.items():
                (temp_path / 'fonts' / name).write_bytes(source.read_bytes())
        page = temp_path / 'smoke.html'
        page.write_text(page_content, encoding='utf-8')
        (temp_path / 'away.html').write_text('<!doctype html><title>Navigation fixture</title><p>Temporary page</p>', encoding='utf-8')
        with navigation_origin(temp_path, args.navigation) as origin:
            for width, height, reduced in viewports:
                name = f'live-dashboard-verification-{width}x{height}' + ('-reduced' if reduced else '') + ('-cartography' if args.cartography else '')
                result = subprocess.run(['node', str(ROOT / 'test/frontend/live-browser.cjs'), origin,
                    str(width), str(height), str(temp_path / name), '' if args.no_screenshots else str(args.output / (name + '.png')), str(reduced).lower(), str(args.cartography).lower(), str(args.navigation).lower()],
                    capture_output=True, text=True, encoding='utf-8', timeout=60, creationflags=subprocess.CREATE_NO_WINDOW)
                if result.returncode:
                    print(result.stdout[-3000:]); print(result.stderr[-2000:]); raise SystemExit(f'FAIL Edge {name}')
                report = json.loads(result.stdout)
                results.append(report)
                print(f"PASS Edge {width}x{height} reduced={reduced}; {len(report['checks'])} checks; p95={report['p95_ms']:.2f}ms")
    report_name = 'live-dashboard-cartography-results.json' if args.cartography else 'live-dashboard-verification-results.json'
    if (args.cartography or args.viewport) and (args.output / report_name).exists():
        previous = json.loads((args.output / report_name).read_text(encoding='utf-8'))
        keys = {(r['width'], r['height'], r['reduced']) for r in results}
        results = [r for r in previous if (r['width'], r['height'], r['reduced']) not in keys] + results
    (args.output / report_name).write_text(json.dumps(results, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')


if __name__ == '__main__':
    main()
