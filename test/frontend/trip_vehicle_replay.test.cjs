'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {vehicleRecord,dynamics,headingAt}=require('../../gui/wave/src/trip-replay-model.js');
const L=require('../../backend/static/live-model.js');
const v=(can_id,signal_name,value,t_ms,quality=1)=>({can_id,signal_name,value,quality,t_ms});
const car=(samples,ms)=>L.carState(L.vehicleSignals(vehicleRecord(samples,ms),0,true));
const doors=(t,value)=>({t_ms:t,vehicle:[v(1042,'DOORS_STATUS',value,t)],signals:[],gps:null});

test('the model reads the value recorded at the cursor, never a later one',()=>{
  const samples=[doors(0,0),doors(1000,1),doors(2000,0)];
  assert.equal(car(samples,500).doors.driver,'closed');
  assert.equal(car(samples,1000).doors.driver,'open');
  assert.equal(car(samples,1999).doors.driver,'open');
  assert.equal(car(samples,2000).doors.driver,'closed');
});
test('a value is held across samples that do not carry it, with its real age',()=>{
  const samples=[doors(0,16),{t_ms:500,vehicle:[v(1554,'ETAT_FEUX_CROIST',1,500)],signals:[],gps:null}];
  const record=vehicleRecord(samples,1500);
  assert.equal(record.dbc_measurements.find(m=>m.signal_name==='DOORS_STATUS').age_ms,1500);
  assert.equal(record.dbc_measurements.find(m=>m.signal_name==='ETAT_FEUX_CROIST').age_ms,1000);
  assert.equal(car(samples,1500).doors.trunk,'open');
  assert.equal(car(samples,1500).lights.low,'on');
});
test('the sample time decides between values of one signal, not the message order',()=>{
  const samples=[{t_ms:1000,vehicle:[v(1042,'DOORS_STATUS',1,900)],signals:[],gps:null},{t_ms:1100,vehicle:[v(1042,'DOORS_STATUS',0,300)],signals:[],gps:null}];
  assert.equal(car(samples,1200).doors.driver,'open');
});
test('same rule as the Live in a gap: lights go dark, doors stay as last known but stale',()=>{
  const samples=[{t_ms:0,vehicle:[v(1554,'ETAT_FEUX_CROIST',1,0),v(1042,'DOORS_STATUS',1,0)],signals:[],gps:null}];
  assert.equal(car(samples,1000).lights.low,'on');assert.equal(car(samples,1000).stale,false);
  const late=car(samples,5000);
  assert.equal(late.lights.low,'unknown');assert.equal(late.doors.driver,'open');assert.equal(late.stale,true);
});
test('signals not in the recording stay unknown, nothing is assumed',()=>{
  const state=car([{t_ms:0,vehicle:[],signals:[],gps:null}],0);
  assert.equal(state.doors.driver,'unknown');assert.equal(state.belts.driver,'unknown');assert.equal(state.lights.low,'unknown');
  assert.equal(state.lights.left,false);assert.equal(state.speedKmh,null);
  assert.equal(car([],0).doors.driver,'unknown');
});
test('speed comes from the replay signal, position from the observed GPS',()=>{
  const samples=[{t_ms:0,vehicle:[],signals:[{signal:1,value:50,t_ms:0}],gps:{latitude:45.12,longitude:9.14,t_ms:0}}];
  assert.equal(car(samples,500).speedKmh,50);
  assert.deepEqual(car(samples,500).position,{lat:45.1,lon:9.1});
  assert.equal(car(samples,2500).speedKmh,null);
  assert.equal(car(samples,3500).position,null);
  assert.equal(car([{t_ms:0,vehicle:[],signals:[{signal:1,value:null,t_ms:0}],gps:null}],0).speedKmh,null);
});
test('turn indicators and lanes use the Live labels',()=>{
  const samples=[{t_ms:0,vehicle:[v(1106,'TURN_SIGNAL_STATUS',2,0),v(1067,'DISTANCE_TO_LEFT_LINE',1.5,0),v(1067,'LEFT_LINE_TYPE',2,0),v(1067,'LEFT_LINE_VALIDITY_LKA',1,0)],signals:[],gps:null}];
  const state=car(samples,100);
  assert.equal(state.lights.left,true);assert.equal(state.lights.right,false);
  assert.deepEqual(state.lanes.left,{distance:1.5,type:2,valid:true,curvature:null,curvatureRate:null,heading:null});
});
const {futureTrack,smoothPoint,vehicleRecord:record}=require('../../gui/wave/src/trip-replay-model.js');
const sample=(t,{angle,speed,angleQuality=1}={})=>({t_ms:t,vehicle:angle===undefined?[]:[{can_id:773,signal_name:'ANGLE',value:angle,quality:angleQuality,t_ms:t}],signals:speed===undefined?[]:[{signal:1,value:speed,t_ms:t}],gps:null});
test('traccia futura: volante e velocità dei campioni dopo il cursore, il primo punto è lo stato al cursore',()=>{
  const samples=[0,1000,2000,3000,4000].map((t,i)=>sample(t,{angle:i*10,speed:30+i}));
  const out=futureTrack(samples,1500);
  assert.deepEqual(out.map(p=>p.t_ms),[1500,2000,3000,4000]);
  assert.deepEqual(out[0],{t_ms:1500,steering:10,speedKmh:31},'al cursore vale l\'ultimo registrato');
  assert.deepEqual(out.at(-1),{t_ms:4000,steering:40,speedKmh:34});
});
test('traccia futura: orizzonte, dati mancanti e non validi',()=>{
  const many=Array.from({length:40},(_,i)=>sample(i*1000,{angle:5,speed:50}));
  assert.equal(futureTrack(many,0,10000).at(-1).t_ms,10000,'oltre l\'orizzonte non si legge');
  assert.deepEqual(futureTrack([],0),[]);
  assert.deepEqual(futureTrack([sample(0,{speed:50})],0),[],'senza volante non c\'è traccia');
  const bad=futureTrack([sample(0,{angle:10,speed:50}),sample(1000,{angle:999,speed:50,angleQuality:3}),sample(2000,{angle:20,speed:50})],0);
  assert.deepEqual(bad.map(p=>p.steering),[10,10,20],'un valore non valido tiene l\'ultimo buono');
  const stale=futureTrack([sample(0,{angle:10,speed:50}),sample(5000,{speed:50}),sample(6000,{angle:30,speed:50})],0);
  assert.deepEqual(stale.map(p=>p.t_ms),[0],'oltre 2 s senza volante la traccia finisce');
});
const withVehicle=(t,{angle,speed,distance,type,quality=1,gap,lat,lon}={})=>({t_ms:t,boot_id:'b',segment_key:'s',gap_before:!!gap,
  vehicle:[...(angle===undefined?[]:[{can_id:773,signal_name:'ANGLE',value:angle,quality,t_ms:t}]),...(distance===undefined?[]:[{can_id:1067,signal_name:'DISTANCE_TO_LEFT_LINE',value:distance,quality,t_ms:t}]),
    ...(type===undefined?[]:[{can_id:1067,signal_name:'LEFT_LINE_TYPE',value:type,quality:1,t_ms:t}])],
  signals:speed===undefined?[]:[{signal:1,value:speed,t_ms:t}],gps:lat===undefined?null:{latitude:lat,longitude:lon,t_ms:t}});
const valueOf=(rec,name)=>rec.dbc_measurements.find(m=>m.signal_name===name)?.value;
test('replay dolce: i valori continui vanno dall\'uno all\'altro, quelli a gradini cambiano al campione',()=>{
  const samples=[withVehicle(0,{angle:0,speed:30,distance:1.0,type:1}),withVehicle(1000,{angle:100,speed:50,distance:2.0,type:2})];
  const mid=record(samples,250);
  assert.equal(valueOf(mid,'ANGLE'),25);assert.equal(valueOf(mid,'DISTANCE_TO_LEFT_LINE'),1.25);assert.equal(mid.measurements[0].value,35);
  assert.equal(valueOf(mid,'LEFT_LINE_TYPE'),1,'il tipo di linea non si interpola: resta quello registrato');
  assert.equal(valueOf(record(samples,0),'ANGLE'),0);assert.equal(valueOf(record(samples,1000),'ANGLE'),100);
  assert.equal(valueOf(record(samples,500),'ANGLE'),50,'a metà esatta, la media');
  assert.equal(record(samples,250).dbc_measurements.find(m=>m.signal_name==='ANGLE').age_ms,250,'l\'età resta quella dell\'ultimo dato vero');
});
test('replay dolce: niente interpolazione dove il dato non lo permette',()=>{
  assert.equal(valueOf(record([withVehicle(0,{angle:0}),withVehicle(5000,{angle:100})],2000),'ANGLE'),0,'dati lontani più di 2 s: si tiene l\'ultimo');
  assert.equal(valueOf(record([withVehicle(0,{angle:0}),withVehicle(1000,{angle:100,gap:true})],500),'ANGLE'),0,'dopo un buco o un cambio di segmento no');
  assert.equal(valueOf(record([withVehicle(0,{angle:0}),withVehicle(1000,{angle:100,quality:3})],500),'ANGLE'),0,'un valore successivo non valido non si mischia');
  assert.equal(valueOf(record([withVehicle(0,{angle:10})],500),'ANGLE'),10,'ultimo campione: nessun successivo');
  assert.equal(valueOf(record([withVehicle(0,{angle:10}),withVehicle(1000,{angle:20})],-5),'ANGLE'),undefined,'prima del primo dato non c\'è nulla');
  const other=withVehicle(1000,{angle:100});other.boot_id='altro';assert.equal(valueOf(record([withVehicle(0,{angle:0}),other],500),'ANGLE'),0,'boot diverso');
});
test('replay dolce: la voce «Valori al cursore» e il segnaposto sulla mappa si muovono tra i campioni',()=>{
  const a=withVehicle(0,{speed:30,lat:45,lon:9}),b=withVehicle(1000,{speed:50,lat:45.001,lon:9.002});
  const p=smoothPoint([a,b],250);
  assert.equal(p.signals[0].value,35);assert.ok(Math.abs(p.gps.latitude-45.00025)<1e-9&&Math.abs(p.gps.longitude-9.0005)<1e-9);
  assert.equal(p.t_ms,0,'resta il campione vero: l\'osservazione mostrata non cambia');
  assert.equal(smoothPoint([a,b],1000).signals[0].value,50);assert.equal(smoothPoint([a,b],0).signals[0].value,30);
  assert.equal(smoothPoint([a],500).signals[0].value,30,'senza successivo, il dato vero');
  assert.equal(smoothPoint([a,b],1000+1500).t_ms,1000,'entro 2 s l\'ultimo dato vero vale ancora');assert.equal(smoothPoint([a,b],3500),null,'oltre 2 s dall\'ultimo dato non c\'è un punto');
  const gap=withVehicle(1000,{speed:50,gap:true});assert.equal(smoothPoint([a,gap],500).signals[0].value,30);
  const empty={...a,signals:[{signal:1,value:null,t_ms:0}]};assert.equal(smoothPoint([empty,b],500).signals[0].value,null,'un valore assente resta assente');
});

test("dinamica: accelerazione del veicolo se c'è, altrimenti pendenza della velocità; jerk dalla sua variazione",()=>{
  const speed=(t,kmh)=>({t_ms:t,vehicle:[v(781,'P263_VehV_VPsvValWhlFrtL',kmh,t)],signals:[],gps:null});
  const read=rec=>{const s=L.vehicleSignals(rec,0,true);return {speedKmh:s.speedKmh,accel:s.accelMs2};};
  // 72 km/h → 36 km/h in 2 s: -5 m/s2
  const braking=[speed(0,72),speed(1000,54),speed(2000,36),speed(3000,36)];
  const d=dynamics(braking,1000,read);assert.ok(Math.abs(d.accel+5)<.3,'frenata derivata dalla velocità: '+d.accel);
  const own=[0,1000,2000].map(t=>({t_ms:t,vehicle:[v(781,'P263_VehV_VPsvValWhlFrtL',50,t),v(909,'ACCEL_LONGI_ROUES',t<1000?0:-4,t)],signals:[],gps:null}));
  const o=dynamics(own,500,read);assert.equal(o.accel,-2,'usa il valore del veicolo (interpolato)');assert.ok(o.jerk<0,'jerk negativo mentre la frenata cresce: '+o.jerk);
  assert.equal(L.vehicleSignals(vehicleRecord([{t_ms:0,vehicle:[v(909,'ACCEL_LONGI_ROUES',6.32,0)],signals:[],gps:null}],0),0,true).accelMs2,null,'6,32 = non disponibile');
  assert.deepEqual(dynamics([],0,read),{accel:null,jerk:null});
});

test('direzione di marcia dalla traccia: nord, est, sud, ovest; ferma o senza GPS = nessuna direzione',()=>{
  const fix=(t,lat,lon)=>({t_ms:t,vehicle:[],signals:[],gps:{latitude:lat,longitude:lon,t_ms:t}});
  const track=(dLat,dLon)=>[0,1000,2000,3000,4000].map((t,i)=>fix(t,45+i*dLat,9+i*dLon));
  const near=(a,b)=>a!==null&&Math.abs(((a-b+540)%360)-180)<1;
  assert.ok(near(headingAt(track(.0001,0),2000),0),'nord');
  assert.ok(near(headingAt(track(0,.0001),2000),90),'est');
  assert.ok(near(headingAt(track(-.0001,0),2000),180),'sud');
  assert.ok(near(headingAt(track(0,-.0001),2000),270),'ovest');
  assert.equal(headingAt(track(0,0),2000),null,'ferma');assert.equal(headingAt([],0),null);
  assert.equal(headingAt([{t_ms:0,vehicle:[],signals:[],gps:null},{t_ms:1000,vehicle:[],signals:[],gps:null}],500),null,'senza GPS');
});

test('GPS: la posizione scorre tra un fix e il successivo, non tra campioni che ripetono lo stesso fix',()=>{
  const {gpsFixes,gpsAt}=require('../../gui/wave/src/trip-replay-model.js');
  // Campioni ogni 250 ms, ma il fix GPS cambia solo ogni secondo (t_ms del fix = 0, 1000, 2000).
  const rows=[];for(let t=0;t<=2000;t+=250){const fixT=Math.floor(t/1000)*1000;rows.push({t_ms:t,segment_key:'a',boot_id:1,gps:{latitude:45+fixT*1e-7,longitude:9,t_ms:fixT}});}
  const fixes=gpsFixes(rows);assert.equal(fixes.length,3);
  const lat=ms=>gpsAt(fixes,ms).latitude;
  assert.ok(Math.abs(lat(500)-(45+500*1e-7))<1e-9,'a metà tra due fix sta a metà strada');
  assert.ok(lat(250)<lat(500)&&lat(500)<lat(750),'cresce di continuo, non a scatti');
  assert.equal(gpsAt(fixes,2000+3500),null,'dopo un buco non si inventa la posizione');
  const split=[{t_ms:0,segment_key:'a',boot_id:1,gps:{latitude:45,longitude:9,t_ms:0}},{t_ms:1000,segment_key:'b',boot_id:1,gps:{latitude:46,longitude:9,t_ms:1000}}];
  assert.equal(gpsAt(gpsFixes(split),500).latitude,45,'nessuna interpolazione tra segmenti diversi');
});

test('pressione del freno: fra due campioni vicini scorre, non scatta (GUI-081)',()=>{
  const s=(t,value)=>({t_ms:t,vehicle:[{can_id:973,signal_name:'BRAKE_PRESSURE',value,quality:1,t_ms:t}],signals:[],gps:null});
  const at=ms=>vehicleRecord([s(0,100),s(1000,500)],ms).dbc_measurements.find(m=>m.can_id===973).value;
  assert.equal(at(0),100);assert.equal(at(500),300);assert.equal(at(1000),500);
  assert.equal(vehicleRecord([s(0,100),s(5000,500)],2500).dbc_measurements.find(m=>m.can_id===973).value,100,'oltre 2 s di buco resta il valore tenuto');
});
