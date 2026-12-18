const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const M=require('../../backend/static/live-model.js');
const m=(value,quality=1,age_ms=0)=>({value,quality,age_ms});
const obs=(age='0',observed='1000')=>({has_observation:true,observed_uptime_ms:observed,age_ms:age,absence_reason:'AVAILABLE',attempt_status:'OK',invalidated:false});
function publish(sequence=0,value=0,boot='18446744073709551615'){
 return {schema_version:4,boot_id:boot,trip_number:37,sequence_number:sequence,received_at_ms:10000+sequence*500,
  measurements:[{signal_id:2,...m(value)},{signal_id:1,...m(1000)}],dbc_measurements:[],raw_frames:[]};
}
const snapshot=(sequence=0,value=0,boot)=>({online:true,age_ms:0,last_seen_ms:10000+sequence*500,boot_id:boot||'18446744073709551615',trip_number:37,sequence_number:sequence,publish:publish(sequence,value,boot)});

test('all qualities, zero, stale, out-of-range and malformed stay distinct',()=>{
 for(const value of [0,12]){
  assert.equal(M.quality(m(value)).fresh,true);
  assert.equal(M.quality(m(value,0)).value,null);
  assert.equal(M.quality(m(value,2)).value,value);
  assert.equal(M.quality(m(value,2)).fresh,false);
  assert.equal(M.quality(m(value,3)).value,null);
  assert.equal(M.quality(m(value,3)).raw,value);
 }
 for(const value of [NaN,Infinity,'0',null])assert.equal(M.quality(m(value)).value,null);
 assert.equal(M.quality(m(0),1999).fresh,true);assert.equal(M.quality(m(0),2000).fresh,false);
 assert.equal(M.quality(m(0),0,false).fresh,false);
 assert.equal(M.quality({...m(0),age_ms:null}).fresh,false);
});

test('initial device follows received ordering instead of preferring a legacy device prefix',async()=>{
 const h=harness();h.requests.find(r=>r.url.startsWith('/devices?')).reply({items:[{device_id:'wc-current'},{device_id:'wave-legacy'}]});
 h.requests.find(r=>r.url==='/dbc-catalog').reply({items:[]});h.requests.find(r=>r.url==='/health').reply({status:'ok'});await flush();
 assert.equal(h.api.state.deviceId,'wc-current');assert.ok(h.requests.some(r=>r.url==='/devices/wc-current/live'));
});
test('semantic values take precedence without unsafe replacement of invalid data',()=>{
 const r={measurements:[{signal_id:2,...m(0,3)}],dbc_measurements:[{can_id:781,signal_name:'P263_VehV_VPsvValWhlFrtL',...m(70)}]};
 assert.equal(M.speed(r).quality,3);assert.equal(M.metric(r,'speed').value,0);
 r.measurements=[];assert.equal(M.speed(r).value,70);
 assert.equal(M.metric({measurements:[{signal_id:4,...m(0)}]},'gear').value,0);
 assert.equal(M.SEMANTIC[3],undefined);
});
test('interpolation is smooth, bounded and reaches exact endpoints',()=>{
 assert.equal(M.interpolate(0,100,0),0);assert.equal(M.interpolate(0,100,1),100);
 assert.equal(M.interpolate(0,100,.5),50);assert.ok(M.interpolate(0,100,.25)<25);
 assert.equal(M.interpolate(100,0,2),0);assert.equal(M.interpolate(0,100,-1),0);
});
test('two observation anchors are bounded and duplicate receives cannot renew freshness',()=>{
 const c=new M.ObservationClock(),power={observation:obs('14900')},connection={observation:obs('0','2000')};
 assert.equal(c.read(power,'A',15000,0,100,'power').fresh,true);
 assert.equal(c.read(connection,'A',15000,0,100,'connection').fresh,true);
 assert.equal(c.read(power,'A',15000,0,201,'power').fresh,false);
 assert.equal(c.read(connection,'A',15000,0,201,'connection').fresh,true);
 assert.equal(c.anchors.size,2);assert.equal(c.read(power,'A',15000,0,150,'power').fresh,false);
 assert.equal(c.read(power,'B',15000,0,202,'power').fresh,true);c.reset();assert.equal(c.anchors.size,0);
});
test('uint64 BigInt max accepted; malformed age is unavailable',()=>{
 assert.equal(M.uint('18446744073709551615'),18446744073709551615n);
 for(const s of ['18446744073709551616','-1','1.5','1e3',1,null])assert.throws(()=>M.uint(s));
 assert.equal(M.observation({observation:obs('18446744073709551615')}).fresh,false);
 assert.equal(M.observation({observation:obs('wat')}).malformed,true);
});
test('mobile absence, invalidation, independent TTL, limits and offline are explicit',()=>{
 const c=new M.ObservationClock();const render=n=>M.mobile({schema_version:4,mobile_network:n},c,'A',0,0,true);
 const n={present:true,ttl_ms:15000,power:{rssi_dbm:-73,relation:'EXACT',observation:obs()},connection:{technology:'4G',observation:obs()}};
 assert.equal(render(n).level,4);
 n.power.observation.age_ms='15000';assert.equal(render(n).power.fresh,false);assert.equal(render(n).connection.fresh,true);
 assert.equal(M.mobile({schema_version:3},c,'B',0,0,true).power.label,'assente nel trip v3');
 for(const reason of ['NEVER_OBSERVED','UNKNOWN_VALUE','NOT_REPORTED','NOT_SUPPORTED','NO_SERVICE']){
  n.power.observation={...obs(),invalidated:true,absence_reason:reason};const p=render(n).power;assert.equal(p.value,'—');assert.equal(p.fresh,false);
 }
 n.power={rssi_dbm:-113,relation:'AT_MOST',observation:obs()};c.reset();assert.equal(render(n).level,1);
 n.power={rssi_dbm:-51,relation:'AT_LEAST',observation:obs()};assert.equal(render(n).level,5);
 n.power={rssi_dbm:-73,relation:'AT_MOST',observation:obs()};assert.equal(render(n).level,0);
 assert.equal(M.mobile({mobile_network:n},c,'C',0,0,false).muted,true);
 // Tecnologia letta ogni ~60 s contro TTL 15 s: scaduta la tecnologia, le barre della potenza restano attive; scaduta la potenza, si attenuano.
 n.power={rssi_dbm:-55,relation:'EXACT',observation:obs()};n.connection.observation.age_ms='40000';c.reset();
 {const r=render(n);assert.equal(r.connection.fresh,false);assert.equal(r.power.fresh,true);assert.equal(r.muted,false);assert.equal(r.level,5);}
 n.power.observation.age_ms='15000';assert.equal(render(n).muted,true);
});
test('GPS accepts zero coordinates; mode, satellites and missing fix never become precision',()=>{
 for(const [sats,mode,level]of [[3,2,1],[4,3,2],[6,3,3],[8,3,4],[12,3,5]]){
  const g={fix_valid:true,fix_mode:mode,sats_total:sats,latitude:0,longitude:0,hdop:0};assert.equal(M.gps(g).level,level);assert.match(M.gps(g).detail,/non disponibile/);assert.equal(M.gps(g,false).muted,true);
 }
 for(const g of [null,{fix_valid:false},{fix_valid:true,fix_mode:3,sats_total:3,latitude:0,longitude:0},{fix_valid:true,fix_mode:2,sats_total:255,latitude:100,longitude:0}])assert.equal(M.gps(g).valid,false);
});
test('confirmed passenger polarity opens on 1, closes on 0; no invalid or driver/rear inference',()=>{
 const record=(value,quality=1,age_ms=0)=>({measurements:[{signal_id:2,...m(0)}],dbc_measurements:[
  {can_id:1042,signal_name:'PASSENGER_DOOR',...m(value,quality,age_ms)},
  {can_id:1042,signal_name:'DRIVER_DOOR',...m(1)}]});
 assert.equal(M.twin(record(1)).doors.passenger,true);assert.equal(M.twin(record(0)).doors.passenger,false);
 for(const r of [record(1,0),record(1,2),record(1,3),record(1,1,2000),record(2),{measurements:[{signal_id:2,...m(0)}]}])assert.equal(M.twin(r).doors.passenger,null);
 assert.equal(M.twin(record(1),2000).doors.passenger,null);assert.equal(M.twin(record(1),0,false).doors.passenger,null);
 assert.equal(M.twin(record(1)).doors.driver,null);assert.equal(M.twin(record(1)).doors.rear,null);
});

function harness(){
 let now=0,next=0;const nodes=new Map(),requests=[],timeouts=new Map(),raf=new Map();
 function element(tag='div'){
  const classes=new Set(),events=new Map();const n={tagName:tag.toUpperCase(),children:[],dataset:{},style:{},textContent:'',value:'',checked:false,disabled:false,
   classList:{add:(...v)=>v.forEach(x=>classes.add(x)),remove:(...v)=>v.forEach(x=>classes.delete(x)),toggle:(v,on)=>on?classes.add(v):classes.delete(v),contains:v=>classes.has(v)},
   append(...v){this.children.push(...v);},replaceChildren(...v){this.children=v;},add(v){this.children.push(v);},
   setAttribute(k,v){this[k]=v;},removeAttribute(k){delete this[k];},closest(){return element();},focus(){},select(){},addEventListener(k,v){events.set(k,v);},dispatchEvent(e){events.get(e.type)?.(e);},
   querySelectorAll(selector){return this.children.flatMap(c=>[...(selector==='details'&&c.tagName==='DETAILS'?[c]:[]),...(c.querySelectorAll?.(selector)||[])]);},
   get selectedOptions(){return this.children.length?[this.children.find(c=>c.value===this.value)||this.children[0]]:[];}};return n;
 }
 const context={motion:{matches:false,addEventListener(_,fn){this.change=fn;}},console,Intl,Date,Math,JSON,BigInt,Map,Set,AbortController,URLSearchParams,LiveModel:M,
  performance:{now:()=>now},matchMedia:()=>context.motion,requestAnimationFrame:fn=>{raf.set(++next,fn);return next;},cancelAnimationFrame:id=>raf.delete(id),
  setTimeout:(fn,delay)=>{timeouts.set(++next,{fn,delay});return next;},clearTimeout:id=>timeouts.delete(id),setInterval:()=>0,
  Option:function(t,v){const e=element('option');e.textContent=t;e.value=v;return e;},
  document:{hidden:false,getElementById(id){if(!nodes.has(id))nodes.set(id,element());return nodes.get(id);},createElement:element,createElementNS:(_,tag)=>element(tag),addEventListener(){}},
  LiveTwin:{reset(){},update(){}},LiveMap:class{constructor(){this.route={segments:[]};}reset(){}setContext(){}update(){}destroy(){}},
  WaveCharts:require('../../gui/wave/src/chart.js'),
  WaveDashboard:{Customizer:class{constructor(){this.preferences={window:30,widgets:['rpm','temp','fuel','range','gear','mobile','gps'].map(n=>'builtin:'+n)};}update(){}destroy(){}resume(){}}},
  WaveTileBoard:{makeCard:()=>({card:element(),value:element(),unit:element(),sub:element()})},
  WaveLayoutGrid:{LayoutGrid:class{}},
  window:{events:new Map(),addEventListener(type,fn){this.events.set(type,fn);}},fetch(url,options){return new Promise((resolve,reject)=>requests.push({url,options,reject,reply(body,status=200){resolve({ok:status===200,status,json:async()=>body});}}));}};
 vm.runInNewContext(fs.readFileSync('backend/static/live.js','utf8'),context);
 const api=context.window.LiveDashboard;
 return {api,requests,nodes,timeouts,context,tick(value){now=value;},frame(){for(const [id,fn]of [...raf]){raf.delete(id);fn(now);}},
  async initialized(catalog={items:[]}){requests.find(r=>r.url.startsWith('/devices?')).reply({items:[{device_id:'A'},{device_id:'B'}]});requests.find(r=>r.url==='/dbc-catalog').reply(catalog);requests.find(r=>r.url==='/health').reply({status:'ok'});await flush();return this;}};
}

test('chart dropdown excludes uncollected signals while keeping complete diagnostic catalog',async()=>{
 const items=[{can_id:520,signal_name:'RPM',label:'Regime configurato',unit:'giri/min',collected:true},
  {can_id:114,signal_name:'ADC2',label:'Protocollo ADC2',unit:'V',collected:false}];
 const h=await harness().initialized({items});
 assert.equal(h.api.state.catalog.length,2);
 const choices=h.nodes.get('chart-signal').children.map(n=>n.value);
 assert.ok(choices.includes('520:RPM'));assert.ok(!choices.includes('114:ADC2'));
 assert.ok(choices.includes('semantic:1'));
});
const flush=async()=>{for(let i=0;i<12;i++)await Promise.resolve();};
test('configured semantic labels reach cards and chart choices without changing identity',async()=>{
 const label='Giri configurati <test>',h=await harness().initialized({items:[],semantic_labels:{1:label}});
 h.requests.find(r=>r.url==='/devices/A/live').reply(snapshot());await flush();
 assert.equal(h.api.cards.get('semantic:1').label.textContent,label);
 assert.equal(h.nodes.get('chart-signal').children.find(o=>o.value==='semantic:1').textContent,label+' · giri/min');
 const card=h.api.cards.get('semantic:1');h.api.state.semanticLabels[1]='Motore rinominato';h.api.render(true);
 assert.equal(h.api.cards.get('semantic:1'),card);assert.equal(card.label.textContent,'Motore rinominato');
});
test('late lower sequence, prior boot and foreign device cannot replace the current trip',async()=>{
 const h=await harness().initialized();h.requests.find(r=>r.url==='/devices/A/live').reply(snapshot(10,72));await flush();
 h.api.receive(snapshot(9,0));assert.equal(h.api.state.record.sequence_number,10);
 const foreign=snapshot(11,0);foreign.device_id='B';h.api.receive(foreign);assert.equal(h.api.state.record.sequence_number,10);
 h.api.receive(snapshot(0,20,'2'));h.api.receive(snapshot(11,0));assert.equal(h.api.state.record.boot_id,'2');
 assert.equal(h.api.state.history.length,1);
});
function tripSample(sequence=0,level=33,boot='18446744073709551615'){
 const s=snapshot(sequence,0,boot);s.device_id='A';
 s.current_trip={device_id:'A',boot_id:boot,trip_number:37,title:'Viaggio <laboratorio>',loading:false,uptime_ms:'1000',
  fuel_baseline:{value_L:35},fuel_estimate:{model:'user_puretech_warm_v1',status:'estimated',liters:2,rate_lh:.7136,observed_seconds:10,observation_uptime_ms:'1000',l_per_100km:7.1},distance:{value_m:12000,status:'partial',omitted_intervals:1}};
 s.publish.dbc_measurements=[{can_id:1554,signal_name:'INFO_NIV_CARB',...m(level)},
  {can_id:909,signal_name:'DISTANCE_ROUES',...m(100)},
  {can_id:1554,signal_name:'MODE_ECO',...m(1)},{can_id:1394,signal_name:'DRIVER_SEATBELT',...m(2)}];
 return s;
}
test('current trip consumption uses persisted model totals and ignores tank level changes',()=>{
 const s=tripSample();assert.equal(M.currentTrip(s).consumption,2);
 s.publish.dbc_measurements[0].value=32;assert.equal(M.currentTrip(s).consumption,2);
 s.publish.dbc_measurements[0].value=37;assert.equal(M.currentTrip(s).consumption,2);
 s.current_trip.fuel_estimate.liters=2.001;assert.equal(M.currentTrip(s).consumption,2.001);
 assert.equal(M.currentTrip(s).consumptionL100,7.1);assert.doesNotMatch(M.currentTrip(s).consumptionLabel,/non calcolabile/);
 delete s.current_trip.fuel_estimate.l_per_100km;assert.equal(M.currentTrip(s).consumptionL100,null);assert.match(M.currentTrip(s).consumptionLabel,/L\/100 km non calcolabile/);
 assert.equal(M.currentTrip(s,2001).fuelFresh,false);
});
test('current trip loading, wrong context, absent or invalid estimates cannot manufacture totals',()=>{
 const s=tripSample();s.current_trip.loading=true;assert.equal(M.currentTrip(s).consumption,null);
 s.current_trip.loading=false;s.current_trip.fuel_estimate=null;assert.equal(M.currentTrip(s).consumption,null);
 s.current_trip.fuel_estimate={model:'user_puretech_warm_v1',status:'estimated',liters:-1};assert.equal(M.currentTrip(s).consumption,null);
 s.current_trip.device_id='B';assert.equal(M.currentTrip(s).duration,'—');assert.match(M.currentTrip(s).title,/caricamento/);
});
test('uptime duration uses lossless strings, includes idle and stops on Live expiry',()=>{
 const s=tripSample();s.current_trip.uptime_ms='9007199254740993';
 const secs=9007199254740993n/1000n;
 assert.equal(M.currentTrip(s).duration,`${secs/3600n} h e ${secs/60n%60n} min`);
 s.current_trip.uptime_ms='3599500';assert.equal(M.currentTrip(s,1000).duration,'1 h e 0 min');
 assert.equal(M.currentTrip(s,999999,false).duration,'1 h e 0 min');
 s.online=false;assert.equal(M.currentTrip(s,999999,false).duration,'59 min e 59 secondi');
 s.current_trip.uptime_ms='1e3';assert.equal(M.currentTrip(s).duration,'—');
});
test('CAN mode stays unavailable without the dedicated signal; confirmed belt codes are mapped',()=>{
 const t=M.currentTrip(tripSample());assert.equal(t.mode,'Non disponibile');assert.match(t.modeLabel,/DRIVER_SELECTED_DRIVE_MODE/);
 assert.equal(t.driverBelt,'Inserita');assert.equal(t.passengerBelt,'Non disponibile');
});
test('both front belts use confirmed codes and preserve freshness, offline and invalid states',()=>{
 for(const [signal,field]of [['DRIVER_SEATBELT','driverBelt'],['PASSENGER_SEATBELT','passengerBelt']]){
  for(const [code,label]of [[1,'Non inserita'],[2,'Inserita']]){
   const s=tripSample();s.publish.dbc_measurements=s.publish.dbc_measurements.filter(x=>x.signal_name!==signal);
   const measure={can_id:1394,signal_name:signal,...m(code)};s.publish.dbc_measurements.push(measure);
   assert.equal(M.currentTrip(s)[field],label);
   assert.equal(M.currentTrip(s,2000)[field],`${label} · scaduto`);
   assert.equal(M.currentTrip(s,0,false)[field],`${label} · ultima lettura · ESP offline`);
   measure.quality=2;assert.equal(M.currentTrip(s)[field],`${label} · scaduto`);
   measure.quality=3;assert.match(M.currentTrip(s)[field],/^Non disponibile.*fuori intervallo/);
   measure.quality=0;assert.match(M.currentTrip(s)[field],/^Non disponibile/);
   measure.quality=1;measure.value=null;assert.equal(M.currentTrip(s)[field],'Non disponibile');
   for(const unknown of [0,3,-1,1.5]){
    measure.value=unknown;assert.match(M.currentTrip(s)[field],/^Non disponibile.*non definito/);
   }
  }
 }
});
test('controller renders confirmed front belt states and marks old readings',async()=>{
 const h=await harness().initialized(),s=tripSample();
 s.publish.dbc_measurements.push({can_id:1394,signal_name:'PASSENGER_SEATBELT',...m(1)});
 h.requests.find(r=>r.url==='/devices/A/live').reply(s);await flush();
 assert.equal(h.nodes.get('trip-driver-seatbelt').textContent,'Inserita');
 assert.equal(h.nodes.get('trip-passenger-seatbelt').textContent,'Non inserita');
 h.tick(2001);h.api.refreshStatus();
 assert.match(h.nodes.get('trip-driver-seatbelt').textContent,/offline/);
 assert.match(h.nodes.get('trip-passenger-seatbelt').textContent,/offline/);
});
test('driver-selected mode uses confirmed 56E codes and keeps missing and stale distinct',()=>{
 for(const [code,name]of [[0,'NORMAL'],[1,'SPORT'],[2,'ECO']]){
  const s=tripSample();s.publish.dbc_measurements.push({can_id:1390,signal_name:'DRIVER_SELECTED_DRIVE_MODE',...m(code)});
  assert.equal(M.currentTrip(s).mode,name);
  assert.match(M.currentTrip(s,2000).modeLabel,/scaduto/);
  assert.match(M.currentTrip(s,0,false).modeLabel,/offline/);
  s.publish.dbc_measurements.at(-1).quality=0;assert.equal(M.currentTrip(s).mode,'Non disponibile');
 }
 for(const code of [3,4,-1]){
  const s=tripSample();s.publish.dbc_measurements.push({can_id:1390,signal_name:'DRIVER_SELECTED_DRIVE_MODE',...m(code,3)});
  assert.equal(M.currentTrip(s).mode,'Non disponibile');
 }
});
test('trip title updates on duplicate publish and age follows the server; new boot totals never blend',async()=>{
 const h=await harness().initialized();h.requests.find(r=>r.url==='/devices/A/live').reply(tripSample());await flush();
 assert.equal(h.nodes.get('trip-consumption').textContent,'2');
 const duplicate=tripSample();duplicate.current_trip.title='Titolo rinominato';duplicate.age_ms=1000;h.tick(1000);h.api.receive(duplicate);
 assert.equal(h.nodes.get('trip-title').textContent,'Titolo rinominato');assert.equal(h.api.state.ageBase,1000);
 h.tick(2000);h.api.refreshStatus();assert.equal(h.nodes.get('trip-consumption').classList.contains('is-stale'),true);
 assert.equal(h.nodes.get('trip-distance').classList.contains('is-stale'),true);
 const next=tripSample(0,30,'2');next.current_trip.fuel_estimate.liters=10;h.api.receive(next);
 assert.equal(h.nodes.get('trip-consumption').textContent,'10');h.api.reset('B');assert.equal(h.nodes.get('trip-title').textContent,'In attesa di trip');
});
test('controller duplicate ages cannot renew online; history bounded and boot resets',async()=>{
 const h=await harness().initialized();h.requests.find(r=>r.url==='/devices/A/live').reply(snapshot());await flush();
 assert.equal(h.api.state.history.length,1);h.tick(2001);h.api.receive({...snapshot(),age_ms:2001});assert.equal(h.api.state.history.length,1);
 assert.match(h.nodes.get('connection-status').textContent,/offline/);
 for(let seq=1;seq<=650;seq++){h.tick(2001+seq);h.api.receive(snapshot(seq,seq));}
 assert.equal(h.api.state.history.length,600);h.api.receive(snapshot(0,0,'2'));assert.equal(h.api.state.history.length,1);
 assert.equal(h.nodes.get('summary-speed').textContent,'0');
});

test('Live stays online through 2 seconds; polling duplicates cannot hide silence and new telemetry recovers',async()=>{
 const h=await harness().initialized();h.requests.find(r=>r.url==='/devices/A/live').reply(snapshot());await flush();
 for(const time of [1501,1999,2000]){h.tick(time);h.api.refreshStatus();assert.equal(h.nodes.get('connection-status').textContent,'ESP online');}
 h.tick(2001);h.api.refreshStatus();assert.equal(h.nodes.get('connection-status').textContent,'ESP offline');
 h.api.receive({...snapshot(),age_ms:2500});assert.equal(h.nodes.get('connection-status').textContent,'ESP offline');
 h.api.receive(snapshot());assert.equal(h.nodes.get('connection-status').textContent,'ESP online');
 h.tick(4100);h.api.refreshStatus();assert.equal(h.nodes.get('connection-status').textContent,'ESP offline');
 h.api.receive(snapshot(1));assert.equal(h.nodes.get('connection-status').textContent,'ESP online');
 assert.equal(M.LIVE_DEVICE_TIMEOUT_MS,Number(fs.readFileSync('backend/core/storage.py','utf8').match(/LIVE_DEVICE_TIMEOUT_MS = (\d+)/)[1]));
 assert.equal(M.LIVE_DEVICE_TIMEOUT_MS,Number(fs.readFileSync('backend/static/live-map.js','utf8').match(/LIVE_DEVICE_TIMEOUT_MS = (\d+)/)[1]));
});
test('controller continuous values interpolate; gap snaps and resets never leak prior device values',async()=>{
 const h=await harness().initialized();h.requests.find(r=>r.url==='/devices/A/live').reply(snapshot(0,0));await flush();
 h.api.receive(snapshot(1,100));h.tick(250);h.frame();assert.equal(Number(h.nodes.get('summary-speed').dataset.value),50);
 h.tick(500);h.frame();assert.equal(h.nodes.get('summary-speed').dataset.value,'100');
 h.api.receive(snapshot(4,10));assert.equal(h.api.state.history.at(-1)._gap,true);assert.equal(h.nodes.get('summary-speed').dataset.value,'10');
 h.api.reset('B');assert.equal(h.api.state.record,null);assert.equal(h.nodes.get('summary-speed').textContent,'—');
});
test('glide duration follows the interval between data, so slow feeds still move continuously',async()=>{
 const h=await harness().initialized();h.requests.find(r=>r.url==='/devices/A/live').reply(snapshot(0,0));await flush();
 h.tick(1000);h.api.receive(snapshot(1,100));h.tick(1500);h.frame();
 assert.equal(Number(h.nodes.get('summary-speed').dataset.value),50);
 h.tick(2000);h.frame();assert.equal(h.nodes.get('summary-speed').dataset.value,'100');
});
test('catalog pagination/search and unavailable data preserve bounded card count',async()=>{
 const h=await harness().initialized();h.requests.find(r=>r.url==='/devices/A/live').reply(snapshot());await flush();
 h.api.state.catalog=Array.from({length:404},(_,i)=>({can_id:i,signal_name:`signal${i}`,label:`Metric ${i}`,unit:'V',category:'All'}));
 h.api.state.showMissing=true;h.api.render();assert.equal(h.api.cards.size,180);
 h.nodes.get('signal-next').dispatchEvent({type:'click'});assert.equal(h.api.cards.size,180);
 h.nodes.get('signal-next').dispatchEvent({type:'click'});assert.equal(h.api.cards.size,46);
 h.nodes.get('signal-search').value='signal403';h.nodes.get('signal-search').dispatchEvent({type:'input'});assert.equal(h.api.cards.size,1);
});
test('aborted prior-device response cannot mutate a newer selection',async()=>{
 const h=await harness().initialized(),a=h.requests.find(r=>r.url==='/devices/A/live');
 h.nodes.get('device-select').value='B';h.nodes.get('device-select').dispatchEvent({type:'change'});
 const b=h.requests.find(r=>r.url==='/devices/B/live');assert.equal(a.options.signal.aborted,true);
 b.reply(snapshot(2,20));await flush();a.reply(snapshot(9,99));await flush();assert.equal(h.api.state.deviceId,'B');assert.equal(h.api.state.record.sequence_number,2);
});
test('404 and deadline failure are retryable while preserving observed data',async()=>{
 const h=await harness().initialized();h.requests.find(r=>r.url==='/devices/A/live').reply({},404);await flush();assert.match(h.nodes.get('error-status').textContent,/404/);
 assert.ok([...h.timeouts.values()].some(t=>t.delay===500));
 const p=h.api.poll();const request=h.requests.at(-1);const deadline=[...h.timeouts.values()].find(t=>t.delay===5000);deadline.fn();
 assert.equal(request.options.signal.aborted,true);const e=Error('aborted');e.name='AbortError';request.reject(e);await p;assert.match(h.nodes.get('error-status').textContent,/timeout/);
});
test('late prior-device health failure cannot overwrite newer backend status',async()=>{
 const h=await harness().initialized();h.tick(11000);h.requests.find(r=>r.url==='/devices/A/live').reply(snapshot());await flush();
 const staleHealth=h.requests.filter(r=>r.url==='/health').at(-1);assert.notEqual(staleHealth,h.requests.find(r=>r.url==='/health'));
 h.nodes.get('device-select').value='B';h.nodes.get('device-select').dispatchEvent({type:'change'});
 h.nodes.get('backend-status').textContent='Backend connesso';staleHealth.reject(Error('old request disconnected'));await flush();
 assert.equal(h.nodes.get('backend-status').textContent,'Backend connesso');
});
test('startup partial failures retain raw received metrics; empty devices stay retryable',async()=>{
 const h=harness();h.requests.find(r=>r.url.startsWith('/devices?')).reply({items:[{device_id:'A'}]});
 h.requests.find(r=>r.url==='/dbc-catalog').reject(Error('catalog unavailable'));
 h.requests.find(r=>r.url==='/health').reply({status:'degraded'});await flush();
 const s=snapshot();s.publish.dbc_measurements=[{can_id:999,signal_name:'Uncatalogued',unit:'V',...m(0)}];
 h.requests.find(r=>r.url==='/devices/A/live').reply(s);await flush();
 assert.equal(h.api.state.catalog.length,0);assert.ok(h.api.sourceRows().some(r=>r.key==='999:Uncatalogued'));
 const empty=harness();empty.requests.find(r=>r.url.startsWith('/devices?')).reply({items:[]});empty.requests.find(r=>r.url==='/dbc-catalog').reply({items:[]});empty.requests.find(r=>r.url==='/health').reply({status:'ok'});await flush();
 assert.equal(empty.api.state.deviceId,'');assert.match(empty.nodes.get('error-status').textContent,/Nessun dispositivo/);
 empty.nodes.get('retry-button').dispatchEvent({type:'click'});assert.equal(empty.requests.filter(r=>r.url.startsWith('/devices?')).length,2);
});
test('a new trip within the same boot resets history and animation origin',async()=>{
 const h=await harness().initialized();h.requests.find(r=>r.url==='/devices/A/live').reply(snapshot(5,70));await flush();
 const next=snapshot(0,0);next.trip_number=38;next.publish.trip_number=38;h.api.receive(next);
 assert.equal(h.api.state.history.length,1);assert.equal(h.nodes.get('summary-speed').textContent,'0');
});


test('real request owns spinner/skeleton; retry preserves snapshot and cannot duplicate pending requests',async()=>{
 const h=harness();assert.equal(h.nodes.get('retry-button').disabled,true);
 assert.equal(h.nodes.get('summary-speed').classList.contains('skeleton-line'),true);
 await h.initialized();h.requests.find(r=>r.url==='/devices/A/live').reply(snapshot(0,72));await flush();
 const record=h.api.state.record,n=h.requests.length;
 h.nodes.get('retry-button').dispatchEvent({type:'click'});
 assert.equal(h.api.state.record,record);assert.equal(h.nodes.get('retry-label').textContent,'Riprovo\u2026');
 assert.equal(h.nodes.get('summary-speed').classList.contains('skeleton-line'),false);
 h.nodes.get('retry-button').dispatchEvent({type:'click'});assert.equal(h.requests.length,n+1);
 h.requests.at(-1).reply(snapshot(0,72));await flush();
 assert.equal(h.nodes.get('retry-button').disabled,false);assert.equal(h.nodes.get('retry-spinner').hidden,true);
 assert.equal(h.api.state.history.length,1);assert.equal(h.nodes.get('retry-toast').hidden,false);
});

test('HTTP failure releases busy without clearing data, and aggregates alone skeleton while metadata loads',async()=>{
 const h=await harness().initialized();h.requests.find(r=>r.url==='/devices/A/live').reply(tripSample());await flush();
 const before=h.api.state.record;h.nodes.get('retry-button').dispatchEvent({type:'click'});h.requests.at(-1).reply({},503);await flush();
 assert.equal(h.api.state.record,before);assert.equal(h.nodes.get('retry-button').disabled,false);
 assert.match(h.nodes.get('error-status').textContent,/503/);assert.equal(h.nodes.get('retry-toast').hidden,true);
 const loading=tripSample(1);loading.current_trip.loading=true;h.api.receive(loading);
 assert.equal(h.nodes.get('trip-consumption').classList.contains('skeleton-line'),true);
 assert.equal(h.nodes.get('summary-speed').classList.contains('skeleton-line'),false);
});

test('changing reduced motion settles a running numeric animation immediately',async()=>{
 const h=await harness().initialized();h.requests.find(r=>r.url==='/devices/A/live').reply(snapshot(0,0));await flush();
 h.api.receive(snapshot(1,72));assert.ok(h.api.animations.size);
 h.context.motion.matches=true;h.context.motion.change();
 assert.equal(h.api.animations.size,0);assert.equal(h.nodes.get('summary-speed').textContent,'72');
});


test('pagehide aborts initial requests and stale startup cannot release restored startup',async()=>{
 const h=harness(),old=[...h.requests];
 h.context.window.events.get('pagehide')();assert.ok(old.every(r=>r.options.signal.aborted));
 h.context.window.events.get('pageshow')();assert.equal(h.requests.length,6);
 for(const r of old)r.reject(Object.assign(Error('aborted'),{name:'AbortError'}));await flush();
 assert.equal(h.nodes.get('retry-button').disabled,true);
 const fresh=h.requests.slice(3);fresh[0].reply({items:[]});fresh[1].reply({items:[]});fresh[2].reply({status:'ok'});await flush();
 assert.equal(h.nodes.get('retry-button').disabled,false);assert.equal(h.nodes.get('device-select').disabled,true);
});

test('catalog failure stays local after successful Live and manual retry can recover metadata',async()=>{
 const h=harness();h.requests[0].reply({items:[{device_id:'A'}]});h.requests[1].reject(Error('catalog'));h.requests[2].reply({status:'ok'});await flush();
 h.requests.at(-1).reply(snapshot());await flush();assert.match(h.nodes.get('catalog-status').textContent,/Catalogo non disponibile/);
 const record=h.api.state.record;h.nodes.get('retry-button').dispatchEvent({type:'click'});
 const fresh=h.requests.slice(-3);fresh[0].reply({items:[{device_id:'A'}]});fresh[1].reply({items:[]});fresh[2].reply({status:'ok'});await flush();
 assert.equal(h.nodes.get('catalog-status').textContent,'');assert.equal(h.api.state.record,record);
 h.requests.at(-1).reply(snapshot());await flush();assert.equal(h.nodes.get('retry-button').disabled,false);
});


test('duration presentation switches at whole-second/minute/hour boundaries without losing uint64',()=>{
 for(const [ms,label] of [[0,'0 secondi'],[1999,'1 secondo'],[59999,'59 secondi'],[60000,'1 min e 0 secondi'],[70000,'1 min e 10 secondi'],[3599999,'59 min e 59 secondi'],[3600000,'1 h e 0 min'],[4200000,'1 h e 10 min'],[86400000,'24 h e 0 min']])assert.equal(M.formatDuration(ms),label);
 const max=18446744073709551615n;assert.equal(M.formatDuration(String(max)),`${max/3600000n} h e ${max/60000n%60n} min`);
 for(const invalid of [null,undefined,NaN,Infinity,-1,'-1','1e3'])assert.equal(M.formatDuration(invalid),'\u2014');
});

test('ages across Live widgets and catalog use compact units and no request-status node is authored',async()=>{
 const h=await harness().initialized();h.requests.find(r=>r.url==='/devices/A/live').reply(snapshot(0,72));await flush();
 h.tick(70000);h.api.refreshStatus();assert.match(h.nodes.get('last-publish').textContent,/1 min e 10 secondi fa/);
 assert.match(h.nodes.get('speed-quality').textContent,/1 min e 10 secondi/);
 h.tick(4200000);h.api.refreshStatus();assert.match(h.nodes.get('last-publish').textContent,/1 h e 10 min fa/);
 assert.ok([...h.api.cards.values()].every(c=>c.badge.textContent.includes('1 h e 10 min')));
 assert.ok(!fs.readFileSync('gui/wave/src/live-content.html','utf8').includes('id="request-status"'));
});
