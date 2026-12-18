const test=require('node:test'),assert=require('node:assert/strict');
const M=require('../../backend/static/live-model.js');
const {clusterEvents}=require('../../backend/static/live-map.js');
const guide=require('../../gui/wave/src/guide.js');
const fuelRecord=(value,quality=1,age=100)=>({dbc_measurements:[{can_id:1554,signal_name:'INFO_NIV_CARB',value,quality,age_ms:age}]});

test('fuel level shows litres from the float and a percentage derived from the tank capacity',()=>{
 const level=M.fuelLevel(fuelRecord(25),0,true,50);
 assert.equal(level.liters,25);assert.equal(level.percent,50);assert.equal(level.fresh,true);
 assert.equal(M.fuelLevel(fuelRecord(37.5),0,true,50).percent,75);
 assert.equal(M.fuelLevel(fuelRecord(37.5),0,true,0).tank,M.DEFAULT_TANK_L);
});
test('fuel percentage comes from the vehicle 0x54E when valid, else from the float',()=>{
 const pct=(value,quality=1,age=100)=>({can_id:1358,signal_name:'FILTERED_FUEL_LEVEL',value,quality,age_ms:age});
 const rec=(liters,p)=>({dbc_measurements:[...fuelRecord(liters).dbc_measurements,p]});
 const level=M.fuelLevel(rec(19,pct(40)),0,true,44);
 assert.equal(level.percent,40);assert.equal(level.liters,19);assert.equal(level.measured,true);assert.match(level.label,/0x54E/);
 assert.equal(M.fuelLevel(rec(19,pct(255,3)),0,true,44).percent,43);
 assert.equal(M.fuelLevel({dbc_measurements:[pct(40)]},0,true,44).percent,40);
 assert.equal(M.fuelLevel(rec(19,pct(40,1,5000)),0,true,44).fresh,false);
});
test('fuel level keeps absence, staleness and over-capacity explicit',()=>{
 const missing=M.fuelLevel({dbc_measurements:[]},0,true,50);
 assert.equal(missing.liters,null);assert.equal(missing.percent,null);
 const stale=M.fuelLevel(fuelRecord(20,1,5000),0,true,50);
 assert.equal(stale.fresh,false);assert.equal(stale.percent,40);
 const over=M.fuelLevel(fuelRecord(60),0,true,50);
 assert.equal(over.percent,100);assert.equal(over.over,true);assert.match(over.label,/oltre la capacità/);
 assert.equal(M.fuelLevel(fuelRecord(30,3),0,true,50).liters,null);
});
test('default trip title follows the local time of departure',()=>{
 const at=hour=>new Date(2026,10,3,hour,15).getTime();
 for(const [hour,name] of [[5,'Mattutino'],[11,'Mattutino'],[12,'Pomeridiano'],[17,'Pomeridiano'],[18,'Serale'],[21,'Serale'],[22,'Notturno'],[0,'Notturno'],[4,'Notturno']])
  assert.equal(M.defaultTripTitle(at(hour)),`Percorso ${name}`,String(hour));
 assert.equal(M.defaultTripTitle(NaN),'Percorso');
});
test('unnamed current trip uses the automatic title, a saved name wins',()=>{
 const start=new Date(2026,10,3,20,0).getTime();
 const snapshot=name=>({device_id:'A',boot_id:'7',trip_number:0,last_seen_ms:start+60000,publish:{},
  current_trip:{device_id:'A',boot_id:'7',trip_number:0,trip_name:name,title:name||'Trip 1',loading:false,uptime_ms:'60000'}});
 const automatic=M.currentTrip(snapshot(null));
 assert.equal(automatic.title,'Percorso Serale');assert.equal(automatic.automatic,true);
 assert.deepEqual(automatic.titleRef,{deviceId:'A',bootId:'7',tripNumber:0});
 const named=M.currentTrip(snapshot('Casa → lavoro'));
 assert.equal(named.title,'Casa → lavoro');assert.equal(named.automatic,false);
});
test('event markers cluster by screen proximity and rank intensity Severa > Elevata > Moderata',()=>{
 const event=(id,severity,x)=>({id,event:{severity},location:{latitude:45,longitude:x}});
 const project=p=>({x:p.longitude*1000,y:0});
 const clusters=clusterEvents([event(1,2,9.0),event(2,3,9.01),event(3,1,9.5),event(4,2,9.001)],project);
 assert.equal(clusters.length,2);
 const near=clusters.find(c=>c.members.length===3);
 assert.equal(near.top.id,2);assert.equal(clusters.find(c=>c.members.length===1).top.id,3);
 assert.equal(clusterEvents([{id:9,event:{severity:1}}],project).length,0);
});
test('guide search ignores case and accents and hides empty groups',()=>{
 const item=text=>({textContent:text,hidden:false,querySelectorAll:()=>[]});
 const a=item('Intensità Livello interno'),b=item('Boot sessione');
 const group={hidden:false,querySelectorAll:()=>[b]},section={hidden:false,querySelectorAll:()=>[a,b]};
 assert.equal(guide.filter('INTENSITA',[a,b],[group],[section]),1);
 assert.equal(a.hidden,false);assert.equal(b.hidden,true);assert.equal(group.hidden,true);assert.equal(section.hidden,false);
 assert.equal(guide.filter('',[a,b],[group],[section]),2);assert.equal(group.hidden,false);
});

const tiles=require('../../gui/wave/src/driving-tile.js');
const ev=(id,type,start,before,after,metric)=>({id,identity:{event_id:String(id),boot_id:'1'},severity_label:'Moderata',metric,
 event:{type,severity:2,start_us:String(start*1000000),end_us:String((start+2)*1000000),
  before:{values:[{signal:1,value:before,quality:1}]},after:{values:[{signal:1,value:after,quality:1}]}}});
test('acceleration and braking lead with start → end speed, other categories with their own peak',()=>{
 const acc=tiles.eventStats(ev(1,1,10,12,41.5,{value:3.2,unit:'m/s²'}));
 assert.match(acc[0].label,/Velocità/);assert.equal(acc[0].value,'12 → 41,5 km/h');assert.equal(acc[1].label,'Picco accelerazione');
 const brake=tiles.eventStats(ev(2,3,10,50,20,{value:5,unit:'m/s²'}));assert.equal(brake[0].value,'50 → 20 km/h');assert.equal(brake[1].label,'Picco decelerazione');
 const jerk=tiles.eventStats(ev(3,8,10,16.3,13,{value:7.93,unit:'m/s³'}));
 assert.equal(jerk[0].label,'Picco variazione spinta laterale');assert.match(jerk[1].label,/Velocità/);
 assert.equal(acc.length,4);assert.equal(acc[2].value,'2 s');assert.equal(acc[3].value,'Moderata');
});
test('speed stat never invents a missing sample',()=>{
 const none=tiles.eventStats({...ev(4,1,10,0,0,null),event:{type:1,severity:2,start_us:'1000000',end_us:'2000000'}});
 assert.equal(none[0].value,'Non disponibile');
});
test('grouped occurrences are ordered chronologically and tied by id',()=>{
 const ids=tiles.chronological([ev(3,8,30,1,1),ev(2,1,10,1,1),ev(1,3,10,1,1)]).map(e=>e.id);
 assert.deepEqual(ids,[1,2,3]);
 const stats=tiles.groupStats([ev(1,1,10,1,1),ev(2,3,12,1,1)]);
 assert.equal(stats[0].value,'2');assert.equal(stats[1].value,'4 s');
});

test('steering direction follows the user-confirmed convention: positive = right (clockwise)',()=>{
 const steer=(value)=>({...ev(9,11,10,17,17,{value:Math.abs(value),unit:'°/s'}),event:{...ev(9,11,10,17,17).event,peak_values:[{signal:31,value,quality:1}]}});
 const neg=tiles.directionStat(steer(-213.5)),pos=tiles.directionStat(steer(241.7));
 assert.equal(pos.value,'Destra');assert.equal(neg.value,'Sinistra');assert.match(pos.icon,/rotate-right/);assert.match(neg.icon,/rotate-left/);
 assert.equal(tiles.directionStat(ev(1,1,10,1,1)),null);
 const none=tiles.directionStat(ev(8,11,10,1,1));assert.equal(none.value,'Non disponibile');
 const cards=tiles.eventStats(steer(-213.5));assert.equal(cards.length,6);assert.match(cards[3].label,/Accelerazione laterale/);
});
test('real clock time is used when the device UTC reference is valid, otherwise time since boot',()=>{
 const base=ev(1,1,13*60+7,1,1);
 assert.match(tiles.momentText(base),/dall’avvio/);
 const utc=new Date();utc.setHours(18,5,9,0);
 const withUtc={...base,utc_start_us:String(BigInt(utc.getTime())*1000n)};
 assert.equal(tiles.momentText(withUtc),utc.toLocaleTimeString('it-IT',{hour:'2-digit',minute:'2-digit',second:'2-digit'}));
 assert.doesNotMatch(tiles.momentText({...base,utc_start_us:'abc'}),/^\d\d:\d\d:\d\d$/);
});

test('jerk events distinguish accelerating from braking phases using the measured signs only',()=>{
 const base=ev(7,7,10,20,20,{value:12,unit:'m/s³'});
 const withSignals=(a3,b3,jerk)=>({...base,event:{...base.event,peak_values:[{signal:29,value:jerk,quality:1}],
  before:{values:[{signal:3,value:a3,quality:1},{signal:7,value:24,quality:1},{signal:8,value:0,quality:1}]},
  after:{values:[{signal:3,value:b3,quality:1},{signal:7,value:0,quality:1},{signal:8,value:2.4,quality:1}]}}});
 const e=withSignals(1.2,-2.1,-12);
 assert.equal(tiles.phaseStat(e).value,'Accelerazione → Decelerazione');
 assert.match(tiles.phaseStat(e).note,/\+1,2 → −2,1 m\/s²/);
 assert.equal(tiles.pedalsStat(e).value,'Acceleratore 24 → 0 %');assert.match(tiles.pedalsStat(e).note,/0 → 2,4 bar/);
 assert.equal(tiles.jerkStat(e).value,'Accelerazione in diminuzione');assert.equal(tiles.jerkStat(withSignals(1,1,9)).value,'Accelerazione in aumento');
 assert.equal(tiles.eventStats(e).length,6);
 assert.equal(tiles.phaseStat(withSignals(0.004,-0.003,5)).value,'Velocità costante → Velocità costante');
 assert.equal(tiles.phaseStat(base).value,'Non disponibile');
 assert.equal(tiles.jerkStat(ev(1,1,10,1,1)),null);
});
test('inferred gear change shows only measured codes, never an invented gear',()=>{
 const base=ev(18,18,10,30,31,{value:16.7,unit:'m/s³'});
 const e={...base,event:{...base.event,peak_values:[{signal:9,value:0,quality:1},{signal:10,value:1,quality:1},{signal:29,value:-16.7,quality:1}],
  before:{values:[{signal:1,value:30,quality:1},{signal:2,value:3100,quality:1}]},after:{values:[{signal:1,value:31,quality:1},{signal:2,value:2400,quality:1}]}}};
 const g=tiles.gearStat(e);assert.equal(g.value,'Indice marcia 0');assert.match(g.note,/frizione 1/);assert.match(g.note,/non tradotti/);
 const cards=tiles.eventStats(e);assert.equal(cards.length,6);assert.equal(cards[2].value,'3100 → 2400 giri/min');
 assert.equal(tiles.gearStat(base).value,'Marcia non disponibile');
});

test('service status separates a working HTTP backend from an unreachable MQTT broker',()=>{
 assert.equal(M.backendStatus(null),'Backend non raggiungibile');
 assert.equal(M.backendStatus({status:'ok'}),'Backend connesso');
 assert.equal(M.backendStatus({status:'ok',mqtt:{enabled:false}}),'Backend connesso · MQTT disattivato');
 assert.equal(M.backendStatus({status:'ok',mqtt:{enabled:true,connected:true,healthy:true}}),'Backend connesso · MQTT attivo');
 assert.equal(M.backendStatus({status:'degraded',mqtt:{enabled:true,connected:false,healthy:false,connect_failures:6}}),'Backend attivo · broker MQTT non raggiungibile (6 tentativi falliti)');
 assert.equal(M.backendStatus({status:'degraded',mqtt:{enabled:true,connected:false,connect_failures:0}}),'Backend attivo · connessione al broker MQTT in corso');
 assert.equal(M.backendStatus({status:'degraded',mqtt:{enabled:true,connected:true,healthy:false}}),'Backend degradato · MQTT connesso con anomalie');
});
