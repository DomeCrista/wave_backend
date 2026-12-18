const test=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const path=require('node:path');
const {parseModel,HINGE,solarPosition,dayPhase,skyAt,SKY_PRESETS,DEFAULT_QUALITY,QUALITY,SHOTS,driveMood,createDirector,shotPose,plateLabel,PLATE_SIZE,PLATE_MOUNTS}=require('../../gui/wave/src/car208.js');
const M=require('../../backend/static/live-model.js');
const snapshot=measurements=>({online:true,boot_id:'1',trip_number:2,publish:{dbc_measurements:measurements},current_trip:{boot_id:'1',trip_number:2,uptime_ms:'1000'}});
const asset=path.join(__dirname,'../../backend/static/gui/models/car208.bin');

test('parseModel legge intestazione e parti, e rifiuta file non validi',()=>{
 const header=Buffer.from(JSON.stringify({version:1,min:[0,0,0],scale:[1,1,1],parts:[{part:'trunk',material:'paint',vertices:1,indices:3,position:0,normal:8,index:16}]}));
 const pad=Buffer.alloc((4-(8+header.length)%4)%4,32),prefix=Buffer.alloc(8);prefix.writeUInt32LE(0x38303243,0);prefix.writeUInt32LE(header.length,4);
 const data=Buffer.alloc(28);data.writeUInt16LE(65535,0);data.writeInt16LE(32767,8);data.writeUInt32LE(0,16);
 const all=Buffer.concat([prefix,header,pad,data]),buffer=all.buffer.slice(all.byteOffset,all.byteOffset+all.length);
 const m=parseModel(buffer);
 assert.equal(m.parts[0].part,'trunk');assert.equal(m.parts[0].position[0],65535);assert.equal(m.parts[0].normal[0],32767);assert.equal(m.parts[0].index.length,3);
 assert.throws(()=>parseModel(new ArrayBuffer(16)),/non valido/);
});
test('le porte si aprono verso l’esterno su entrambi i lati',()=>{
 // A door's free edge sits rearward of its hinge: rotating by the sign must push it away from the centreline.
 for(const h of Object.values(HINGE)){const side=Math.sign(h.at[0]),angle=h.sign*1;assert.ok(-Math.sin(angle)*side>0,JSON.stringify(h));}
});
test('il modello convertito ha porte e portellone separati e la lunghezza della 208',{skip:!fs.existsSync(asset)&&'modello locale assente (git-ignored)'},()=>{
 const raw=fs.readFileSync(asset),m=parseModel(raw.buffer.slice(raw.byteOffset,raw.byteOffset+raw.length));
 const parts=new Set(m.parts.map(p=>p.part));
 for(const name of ['body','driver','passenger','rearLeft','rearRight','trunk'])assert.ok(parts.has(name),name);
 assert.ok(Math.abs(m.scale[2]-4.055)<.03,`lunghezza ${m.scale[2]}`);
 for(const p of m.parts)assert.ok(p.index.every(i=>i<p.position.length/3),p.part);
 assert.ok(m.parts.reduce((t,p)=>t+p.index.length/3,0)<350000);
});
test('carState traduce i testi dell’elenco nello stato del modello',()=>{
 const closed='Chiuso',open='Aperto';
 const s=M.carState({driverBelt:'Inserita',passengerBelt:'Non inserita · offline',doors:{driver:open,passenger:closed,rearLeft:closed,rearRight:open,trunk:'Non disponibile'}});
 assert.deepEqual(s.doors,{driver:'open',passenger:'closed',rearLeft:'closed',rearRight:'open',trunk:'unknown'});
 assert.deepEqual(s.belts,{driver:'on',passenger:'off',rear:'unknown'});
 assert.equal(s.stale,true);
 assert.match(s.label,/Aperti: porta guida, porta posteriore destra/);
 assert.equal(M.carState({driverBelt:'Non disponibile',passengerBelt:'Non disponibile',doors:{driver:'Non disponibile',passenger:'Non disponibile',rearLeft:'Non disponibile',rearRight:'Non disponibile',trunk:'Non disponibile'}}).label.includes('Stato sportelli non disponibile'),true);
});
test('DOORS_STATUS: ogni bit apre la sua porta, 0 è tutto chiuso, assente è N/D',()=>{
 const doors=value=>M.currentTrip(snapshot(value===null?[]:[{can_id:1042,signal_name:'DOORS_STATUS',value,quality:1,age_ms:0,unit:''}]),0,true).doors;
 const open=value=>Object.entries(doors(value)).filter(([,t])=>/^Aperto/.test(t)).map(([k])=>k);
 assert.deepEqual(open(0),[]);
 assert.deepEqual(open(1),['driver']);assert.deepEqual(open(2),['passenger']);assert.deepEqual(open(4),['rearLeft']);
 assert.deepEqual(open(8),['rearRight']);assert.deepEqual(open(16),['trunk']);
 assert.deepEqual(open(1|16),['driver','trunk']);
 assert.equal(doors(null).driver,'Non disponibile');
 assert.equal(M.carState({driverBelt:'',passengerBelt:'',doors:doors(16)}).doors.trunk,'open');
});
test('luci: i segnali arrivano allo stato del modello, e un dato non fresco non accende nulla',()=>{
 const m=(id,name,value,age_ms=0)=>({can_id:id,signal_name:name,value,quality:1,age_ms,unit:''});
 const state=(list,elapsed=0,online=true)=>M.carState(M.currentTrip(snapshot(list),elapsed,online)).lights;
 assert.deepEqual(state([m(1554,'ETAT_FEUX_CROIST',1),m(1554,'ETAT_FEUX_ROUTE',0),m(1042,'P013_MainBrake',1),m(1106,'TURN_SIGNAL_STATUS',2)]),{low:'on',high:'off',stop:'on',reverse:'unknown',left:true,right:false});
 assert.deepEqual(state([m(1106,'TURN_SIGNAL_STATUS',1)]),{low:'unknown',high:'unknown',stop:'unknown',reverse:'unknown',left:false,right:true});
 // Fonte primaria 0x612 (leva): 1 sinistra, 2 destra, 3 non valido; vince su 0x452.
 const stalk=c=>state([m(1554,'CDE_CLG_ET_HDC',c)]);
 assert.deepEqual([stalk(1).left,stalk(1).right,stalk(2).left,stalk(2).right,stalk(0).left||stalk(0).right,stalk(3).left||stalk(3).right],[true,false,false,true,false,false]);
 assert.equal(state([m(1554,'CDE_CLG_ET_HDC',2),m(1106,'TURN_SIGNAL_STATUS',2)]).right,true);
 const hazard=state([m(1106,'TURN_SIGNAL_STATUS',3)]);assert.equal(hazard.left&&hazard.right,true);
 const none=state([m(1106,'TURN_SIGNAL_STATUS',0)]);assert.equal(none.left||none.right,false);
 const stale=state([m(1554,'ETAT_FEUX_CROIST',1,5000),m(1042,'P013_MainBrake',1,5000),m(1106,'TURN_SIGNAL_STATUS',3,5000)]);
 assert.deepEqual(stale,{low:'unknown',high:'unknown',stop:'unknown',reverse:'unknown',left:false,right:false});
 const offline=state([m(1554,'ETAT_FEUX_CROIST',1),m(1106,'TURN_SIGNAL_STATUS',2)],0,false);
 assert.equal(offline.low,'unknown');assert.equal(offline.left,false);
});
test('linee di corsia: distanza dalla ruota, validità solo con dato fresco, assenza non è zero',()=>{
 const m=(id,name,value,quality=1,age_ms=0)=>({can_id:id,signal_name:name,value,quality,age_ms,unit:''});
 const full=[m(1067,'DISTANCE_TO_LEFT_LINE',1.75),m(1067,'LEFT_LINE_TYPE',2),m(1067,'LEFT_LINE_VALIDITY_LKA',1),m(1099,'DISTANCE_TO_RIGHT_LINE',-1.5),m(1099,'RIGHT_LINE_TYPE',1),m(1099,'RIGHT_LINE_VALIDITY_LKA',0)];
 const t=M.currentTrip(snapshot(full),0,true);
 assert.equal(t.lanes.left.distance,1.75);assert.equal(t.lanes.left.valid,true);assert.equal(t.lanes.left.text,'Tratteggiata · 0,90 m');
 assert.equal(t.lanes.right.distance,-1.5);assert.equal(t.lanes.right.valid,false);assert.match(t.lanes.right.text,/^Continua · 0,65 m/);
 assert.equal(t.lanes.leftOuter.distance,null);
 // Default della telecamera: fuori range, quindi nessuna distanza.
 const none=M.currentTrip(snapshot([m(1067,'DISTANCE_TO_LEFT_LINE',8.16,3),m(1067,'LEFT_LINE_VALIDITY_LKA',0)]),0,true).lanes.left;
 assert.equal(none.distance,null);assert.equal(none.valid,false);assert.equal(none.text,'Non disponibile');
 // Sopra la linea non si inventa una distanza negativa.
 assert.match(M.currentTrip(snapshot([m(1067,'DISTANCE_TO_LEFT_LINE',.5)]),0,true).lanes.left.text,/sulla linea/);
 const stale=M.currentTrip(snapshot(full),5000,true).lanes.left;assert.equal(stale.distance,null);assert.equal(stale.valid,false);
 const speed=[{can_id:781,signal_name:'P263_VehV_VPsvValWhlFrtL',value:90,quality:1,age_ms:0,unit:'km/h'}];
 assert.equal(M.carState(M.currentTrip(snapshot(speed),0,true)).speedKmh,90);
 assert.equal(M.carState(M.currentTrip(snapshot(speed),0,false)).speedKmh,null);
});
test('sole: altezza e direzione coerenti con data, ora e luogo',()=>{
 const rome=(iso)=>solarPosition(Date.parse(iso),41.9,12.5);
 const summer=rome('2026-06-21T11:10:00Z');assert.ok(summer.elevation>69&&summer.elevation<73,`estate ${summer.elevation}`);assert.ok(Math.abs(summer.azimuth-180)<8,`azimut ${summer.azimuth}`);
 const winter=rome('2026-12-21T11:10:00Z');assert.ok(winter.elevation>22&&winter.elevation<27,`inverno ${winter.elevation}`);
 assert.ok(rome('2026-11-06T22:00:00Z').elevation<-30);
 // A novembre alle 17 locali è già buio, a giugno no: l'ora da sola non basta.
 assert.ok(rome('2026-11-06T16:30:00Z').elevation<0);assert.ok(rome('2026-06-21T15:30:00Z').elevation>25);
 const morning=rome('2026-06-21T06:00:00Z'),evening=rome('2026-06-21T16:00:00Z');
 assert.ok(morning.azimuth>60&&morning.azimuth<110,`est ${morning.azimuth}`);assert.ok(evening.azimuth>250&&evening.azimuth<300,`ovest ${evening.azimuth}`);
 assert.ok(morning.hourAngle<0);assert.ok(evening.hourAngle>0);
});
test('fasi del giorno',()=>{
 assert.equal(dayPhase(-20,180),'Notte');assert.equal(dayPhase(2,-80),'Alba');assert.equal(dayPhase(2,80),'Sera');
 assert.equal(dayPhase(30,-50),'Mattina');assert.equal(dayPhase(60,5),'Giorno');assert.equal(dayPhase(30,50),'Pomeriggio');
});
test('la luce cambia in modo continuo, senza salti, e i fari contano di più di notte',()=>{
 let previous=skyAt(-30,.5),biggest=0;
 for(let e=-29.5;e<=70;e+=.5){const now=skyAt(e,.5);biggest=Math.max(biggest,Math.abs(now.sunI-previous.sunI),Math.abs(now.road-previous.road),Math.abs(now.hor[0]-previous.hor[0]));previous=now;}
 assert.ok(biggest<.13,`salto ${biggest}`);
 const night=skyAt(-25),noon=skyAt(60);
 assert.ok(night.sunI<noon.sunI/5);assert.ok(night.beam>noon.beam*3);assert.ok(night.top[2]<noon.top[2]/5);assert.ok(night.road<noon.road);assert.equal(noon.stars,0);
 // Stessa altezza del sole, luce diversa: il pomeriggio è più caldo della mattina.
 const am=skyAt(10,0),pm=skyAt(10,1);assert.ok(pm.sun[2]<am.sun[2]);
 for(const p of Object.values(SKY_PRESETS))assert.ok(Number.isFinite(skyAt(p.elevation,p.pm).sunI));
});
test('i valori predefiniti di qualità esistono nelle tabelle',()=>{for(const [k,v] of Object.entries(DEFAULT_QUALITY))assert.ok(v in QUALITY[k],k);});
test('cinematica: capisce cosa sta facendo l\u2019auto',()=>{
 const m=i=>driveMood(i).mood;
 assert.equal(m({speedKmh:0}),'parked');assert.equal(m({speedKmh:null}),'parked');assert.equal(m({speedKmh:1,stop:true}),'parked');
 assert.equal(m({speedKmh:80}),'cruising');assert.equal(m({speedKmh:60,accel:1.5}),'accelerating');
 assert.equal(m({speedKmh:60,stop:true}),'braking');assert.equal(m({speedKmh:60,accel:-3}),'braking');
 assert.deepEqual(driveMood({speedKmh:50,left:true}),{mood:'turning',side:'left'});assert.deepEqual(driveMood({speedKmh:50,right:true}),{mood:'turning',side:'right'});
 assert.equal(m({speedKmh:50,left:true,right:true}),'cruising','le quattro frecce non sono una svolta');
 assert.deepEqual(driveMood({speedKmh:0,doors:{rearRight:'open'}}),{mood:'door',side:'right'});assert.equal(m({speedKmh:0,doors:{trunk:'open'}}),'trunk');
 assert.equal(m({speedKmh:60,stop:true,doors:{driver:'open'}}),'door');
});
test('cinematica: il regista non cambia idea di continuo, ma non perde le cose importanti',()=>{
 const d=createDirector();
 assert.equal(d.step({speedKmh:80},0).mood,'cruising');
 const held=d.step({speedKmh:80,accel:1.5},1).mood;assert.equal(held,'accelerating','più importante: subito');
 assert.equal(d.step({speedKmh:80},2).mood,'accelerating','tiene almeno qualche secondo');
 assert.equal(d.step({speedKmh:80},5).mood,'cruising');
 assert.equal(d.step({speedKmh:80,stop:true},5.1).mood,'braking','la frenata interrompe');
 const a=createDirector();const first=a.step({speedKmh:0},0).shot;assert.equal(a.step({speedKmh:0},5).shot,first);assert.notEqual(a.step({speedKmh:0},12).shot,first,'cambia inquadratura col tempo');
});
test('cinematica: inquadrature sempre sopra il suolo e nei limiti dello zoom; il lato giusto si specchia',()=>{
 for(const list of Object.values(SHOTS))for(const s of list)for(const age of [0,5,30]){const p=shotPose(s,age);assert.ok(p.el>.05&&p.el<1.5);assert.ok(p.zoom>=.6&&p.zoom<=2.6);}
 const shot=SHOTS.turning[0],l=shotPose(shot,0,'left'),r=shotPose(shot,0,'right');
 assert.ok(Math.abs(Math.sin(l.az)+Math.sin(r.az))<1e-9,'specchiata rispetto all\u2019asse');
});
test('targa: formato italiano e posizione alle due estremità dell\u2019auto',()=>{
 assert.equal(plateLabel('AB123CD'),'AB 123 CD');
 assert.deepEqual(PLATE_SIZE,[.52,.11]);
 const [front,rear]=PLATE_MOUNTS;assert.ok(front.z>2&&front.facing===1);assert.ok(rear.z<-2&&rear.facing===-1);
 if(fs.existsSync(asset)){const raw=fs.readFileSync(asset),m=parseModel(raw.buffer.slice(raw.byteOffset,raw.byteOffset+raw.length));if(m.plate)assert.match(m.plate,/^[A-Z]{2}\d{3}[A-Z]{2}$/);}
});
const {bodyMotion,WHEEL_X,TYRE_X,wheelHardware,planPath,ackermann,wheelAngleFor,pathCurvature,STEER_LOCK_DEG,WHEEL_LOCK_DEG,PATH_CURVATURE_CAP,laneShape,laneOffset,normalizeSettings,lineColorKey,roadParams,fogAxes,fogMetric,fogAmount,roadSide,NO_FOG_M,SCENE_DEFAULTS,ROAD_RANGE_M,FOG_RANGE_M,LANE_REACH_M,ROAD_LENGTH_M,laneIsTyped,wheelTriangles,wheelRate,WHEEL_Y,WHEEL_Z,WHEEL_MAX_RATE}=require('../../gui/wave/src/car208.js');
test('ruote: i cerchi del modello si dividono in quattro attorno ai centri usati dalla scena',{skip:!fs.existsSync(asset)&&'modello non presente'},()=>{
  const b=fs.readFileSync(asset),model=parseModel(b.buffer.slice(b.byteOffset,b.byteOffset+b.length));
  const rim=model.parts.find(p=>p.part==='body'&&p.material==='rim');
  const split=wheelTriangles(rim,model);
  assert.deepEqual([...split.keys()].sort(),['LB','LF','RB','RF']);
  assert.equal([...split.values()].reduce((n,list)=>n+list.length,0),rim.index.length);
  for(const [key,list] of split){
    const range=axis=>{let lo=Infinity,hi=-Infinity;for(const v of list){const q=model.min[axis]+rim.position[v*3+axis]/65535*model.scale[axis];lo=Math.min(lo,q);hi=Math.max(hi,q);}return (lo+hi)/2;};
    assert.ok(Math.abs(range(1)-WHEEL_Y)<.003,`${key} y ${range(1)}`);
    assert.ok(Math.abs(range(2)-WHEEL_Z[key[1]])<.003,`${key} z ${range(2)}`);
    assert.equal(range(0)>0,key[0]==='L');
  }
});
test("ruote: l'opzione «ridotta» è accettata nelle impostazioni, il valore sconosciuto torna a «reale»",()=>{
  const {normalizeSettings}=require('../../gui/wave/src/car208.js');
  assert.equal(normalizeSettings({wheelSpin:'ridotta'}).wheelSpin,'ridotta');assert.equal(normalizeSettings({wheelSpin:'boh'}).wheelSpin,'reale');
});
test('ruote: giro esatto della strada (v / raggio), con la modalità limitata solo come opzione',()=>{
  const {wheelRate:rate,WHEEL_RADIUS:radius}=require('../../gui/wave/src/car208.js');
  assert.equal(rate(0),0);assert.equal(rate(-3),0);
  for(const kmh of [5,18,30,50,90,130,200])assert.equal(rate(kmh/3.6),kmh/3.6/radius,`${kmh} km/h: la ruota fa esattamente la strada che l'asfalto scorre`);
  // Un giro di ruota = una circonferenza di strada.
  assert.ok(Math.abs(rate(2*Math.PI*radius)-2*Math.PI)<1e-9);
  // Limitata: stessa partenza, poi un tetto (mezza razza per fotogramma a 30 fps), mai oltre il giro vero.
  let previous=0;for(const kmh of [5,20,50,90,130,200]){const limited=rate(kmh/3.6,true);assert.ok(limited>previous&&limited<WHEEL_MAX_RATE&&limited<=rate(kmh/3.6));previous=limited;}
  assert.ok(Math.abs(rate(.5,true)-rate(.5))/rate(.5)<.05,'da lenti le due modalità coincidono');
  assert.ok(WHEEL_MAX_RATE*.03<=(2*Math.PI/5)/2,'mai oltre mezza razza per fotogramma');
});
test('linee di corsia: senza tipo determinato non si disegnano',()=>{
  for(const type of [1,2,3,5,6])assert.equal(laneIsTyped({type,distance:1.4}),true,`tipo ${type}`);
  for(const type of [0,4,7,undefined,null])assert.equal(laneIsTyped({type,distance:1.4}),false,`tipo ${type}`);
  assert.equal(laneIsTyped(undefined),false);
});
test('forma delle linee: curvatura positiva verso sinistra, angolo positivo = auto verso sinistra, tutto limitato',()=>{
  const left=laneShape({curvature:.004}),right=laneShape({curvature:-.004});
  assert.ok(laneOffset(left,20)>0&&laneOffset(right,20)<0,'curva a sinistra: la linea si sposta verso +x (lato guida)');
  assert.ok(Math.abs(laneOffset(left,20)-.004*400/2)<1e-9,'a 20 m: curvatura*s²/2');
  assert.ok(laneOffset(laneShape({heading:3}),20)<0,'auto verso sinistra: la linea scivola verso destra');
  assert.ok(Math.abs(laneOffset(laneShape({heading:3}),20)+20*Math.tan(3*Math.PI/180))<1e-9);
  assert.ok(laneOffset(laneShape({curvatureRate:1e-5}),10)>0);
  for(const none of [undefined,{},{curvature:null,heading:null,curvatureRate:null},{curvature:NaN}])assert.equal(laneOffset(laneShape(none),25),0);
  assert.equal(laneOffset(laneShape({curvature:9}),25),laneOffset(laneShape({curvature:.05}),25),'oltre il campo documentato si limita');
  // Oltre la portata la linea prosegue lungo la tangente: nessun salto di posizione né di direzione (prima si congelava e la linea si spezzava).
  const bend=laneShape({curvature:.0067,curvatureRate:3e-5,heading:.8}),R=LANE_REACH_M,step=1e-3;
  const slopeAt=z=>(laneOffset(bend,z+step)-laneOffset(bend,z-step))/(2*step);
  assert.ok(Math.abs(laneOffset(bend,R+step)-laneOffset(bend,R-step))<.01,'posizione continua in '+R+' m');
  assert.ok(Math.abs(slopeAt(R)-(bend.slope+bend.curvature*R+.5*bend.rate*R*R))<1e-4,'direzione continua');
  assert.ok(Math.abs(slopeAt(R+40)-slopeAt(R+1))<1e-9,'oltre: dritta lungo la tangente');
  assert.ok(Number.isFinite(laneOffset(bend,1e4))&&laneOffset(bend,R+50)>laneOffset(bend,R),'e continua a curvare dalla stessa parte');
  assert.ok(Math.abs((slopeAt(R)-slopeAt(R-1))-(bend.curvature+bend.rate*(R-.5)))<1e-3,'dentro la portata la direzione cambia come dice la curvatura, senza scatti al confine');
  assert.equal(laneOffset(laneShape({curvature:.01,heading:2,curvatureRate:1e-5}),0),0,'all\'altezza dell\'auto la linea resta dov\'è la distanza');
});
test('linee di corsia: curvatura, derivata e angolo solo se freschi e nel campo; i codici predefinito e non valido diventano null',()=>{
 const m=(id,name,value,quality=1,age_ms=0)=>({can_id:id,signal_name:name,value,quality,age_ms,unit:''});
 const base=[m(1067,'DISTANCE_TO_LEFT_LINE',1.4),m(1067,'LEFT_LINE_TYPE',2),m(1067,'LEFT_LINE_VALIDITY_LKA',1)];
 const shape=[m(1067,'LEFT_LINE_ESTIMATED_CURVATURE',.0067),m(1067,'LEFT_LINE_CURVATURE_DERIVATIVE',3.02e-5),m(1067,'LEFT_LINE_HEADING_ANGLE',.78)];
 const fresh=M.currentTrip(snapshot([...base,...shape]),0,true).lanes.left;
 assert.deepEqual([fresh.curvature,fresh.curvatureRate,fresh.heading],[.0067,3e-5,.8]);
 const noLine=M.currentTrip(snapshot([m(1067,'DISTANCE_TO_LEFT_LINE',8.16,3),m(1067,'LEFT_LINE_ESTIMATED_CURVATURE',.065532,3),m(1067,'LEFT_LINE_HEADING_ANGLE',30.69,3)]),0,true).lanes.left;
 assert.deepEqual([noLine.distance,noLine.curvature,noLine.heading],[null,null,null]);
 const stale=M.currentTrip(snapshot([...base,...shape]),5000,true).lanes.left;assert.equal(stale.curvature,null);
 const outOfRange=M.currentTrip(snapshot([...base,m(1067,'LEFT_LINE_ESTIMATED_CURVATURE',.065532,3)]),0,true).lanes.left;assert.equal(outOfRange.curvature,null);
 const carLane=M.carState(M.currentTrip(snapshot([...base,...shape]),0,true)).lanes.left;
 assert.deepEqual(carLane,{distance:1.4,type:2,valid:true,curvature:.0067,curvatureRate:3e-5,heading:.8});
});
test('strada: abbastanza lunga da sfumare lontano, la camera la vede tutta',()=>{
  assert.ok(ROAD_LENGTH_M>=200);assert.ok(LANE_REACH_M>=50);
});
test('retromarcia: REVERSE_STATUS accende le luci solo con un dato fresco',()=>{
 const m=(id,name,value,age_ms=0)=>({can_id:id,signal_name:name,value,quality:1,age_ms,unit:''});
 const reverse=(list,elapsed=0,online=true)=>M.carState(M.currentTrip(snapshot(list),elapsed,online)).lights.reverse;
 assert.equal(reverse([m(1394,'REVERSE_STATUS',1)]),'on');assert.equal(reverse([m(1394,'REVERSE_STATUS',0)]),'off');
 assert.equal(reverse([]),'unknown');assert.equal(reverse([m(1394,'REVERSE_STATUS',1,5000)]),'unknown','dato scaduto: spenta');
 assert.equal(reverse([m(1394,'REVERSE_STATUS',1)],0,false),'unknown','ESP offline: spenta');
});
test('volante: angolo solo se fresco e nel campo; positivo = sinistra',()=>{
 const m=(id,name,value,quality=1,age_ms=0)=>({can_id:id,signal_name:name,value,quality,age_ms,unit:''});
 const steering=(list,elapsed=0,online=true)=>M.carState(M.currentTrip(snapshot(list),elapsed,online)).steering;
 assert.equal(steering([m(773,'ANGLE',123.4)]),123.5,'arrotondato a 0,5°');assert.equal(steering([m(773,'ANGLE',-504)]),-504);
 assert.equal(steering([m(773,'ANGLE',3276.7,3)]),null,'0x7FFF: il decoder lo segna fuori campo');
 assert.equal(steering([m(773,'ANGLE',10,1,5000)]),null,'dato scaduto');assert.equal(steering([]),null);
});
test('sterzo: 508° è il fondo scala (35° alle ruote), proporzionale e limitato',()=>{
 const deg=x=>x*180/Math.PI;
 assert.ok(Math.abs(deg(wheelAngleFor(STEER_LOCK_DEG))-WHEEL_LOCK_DEG)<1e-9);assert.ok(Math.abs(deg(wheelAngleFor(-STEER_LOCK_DEG))+WHEEL_LOCK_DEG)<1e-9);
 assert.ok(Math.abs(deg(wheelAngleFor(254))-WHEEL_LOCK_DEG/2)<1e-9,'a metà corsa, metà angolo');
 assert.equal(wheelAngleFor(0),0);assert.equal(wheelAngleFor(null),0);assert.equal(wheelAngleFor(NaN),0);
 assert.ok(Math.abs(deg(wheelAngleFor(780))-WHEEL_LOCK_DEG)<1e-9,'oltre il fondo scala non si va oltre le ruote');
});
test('sterzo: Ackermann, la ruota interna sterza di più e il segno segue la curva',()=>{
 const left=ackermann(.3),right=ackermann(-.3);
 assert.ok(left.left>.3&&left.right<.3&&left.right>0,'curva a sinistra: la ruota sinistra è interna');
 assert.ok(Math.abs(right.right+left.left)<1e-12&&Math.abs(right.left+left.right)<1e-12,'simmetrico');
 assert.deepEqual(ackermann(0),{left:0,right:0});
 const lock=ackermann(wheelAngleFor(STEER_LOCK_DEG));assert.ok(lock.left<45*Math.PI/180,'anche la ruota interna a fondo scala resta sotto i 45°');
});
test('sterzo: la traiettoria simulata cresce col volante, cala con la velocità e non diventa mai un cerchio',()=>{
 assert.equal(pathCurvature(0,50),0);assert.equal(pathCurvature(null,50),0);
 assert.ok(pathCurvature(90,20)>0&&pathCurvature(-90,20)<0,'positivo = sinistra');
 assert.equal(pathCurvature(90,20),-pathCurvature(-90,20));
 assert.ok(pathCurvature(90,10)>pathCurvature(90,50)&&pathCurvature(90,50)>pathCurvature(90,130),'a parità di volante, più veloce = curva più larga');
 assert.ok(pathCurvature(40,20)<pathCurvature(120,20),'più sterzo, più curva');
 assert.ok(Math.abs(pathCurvature(STEER_LOCK_DEG,0))<=PATH_CURVATURE_CAP&&Math.abs(pathCurvature(780,0))<=PATH_CURVATURE_CAP,'a fondo scala la curva è limitata');
 // Un grado di volante in autostrada: curva dolce (raggio di centinaia di metri), non un cerchio.
 assert.ok(1/pathCurvature(5,110)>500);
});
test('configurazione: un valore salvato sconosciuto o fuori campo torna al predefinito',()=>{
  assert.deepEqual(normalizeSettings(null),{...SCENE_DEFAULTS});assert.deepEqual(normalizeSettings({strano:1}),{...SCENE_DEFAULTS});
  const ok=normalizeSettings({fogSide:'75',fogShape:'circolare',reflections:'media',lights:'bassa',textures:'cemento',lineLkaDashed:'#FF0000',roadDistance:'200',fogDistance:'60',model:'altra-auto',time:'notte'});
  assert.deepEqual([ok.fogSide,ok.fogShape],['75','circolare']);
  assert.deepEqual([ok.reflections,ok.lights,ok.textures,ok.lineLkaDashed,ok.roadDistance,ok.fogDistance,ok.model,ok.time],['media','bassa','cemento','#ff0000','200','60','altra-auto','notte']);
  const bad=normalizeSettings({fogSide:'molto',fogShape:'stella',reflections:'ultra',textures:'toString',lineLkaSolid:'red',roadDistance:'abc',fogDistance:'',model:'../x',time:'mezzanotte'});
  for(const key of ['fogSide','fogShape','reflections','textures','lineLkaSolid','roadDistance','fogDistance','model','time'])assert.equal(bad[key],SCENE_DEFAULTS[key],key);
  assert.equal(normalizeSettings({roadDistance:'9999'}).roadDistance,String(ROAD_RANGE_M[1]));assert.equal(normalizeSettings({roadDistance:'1'}).roadDistance,String(ROAD_RANGE_M[0]));
  assert.equal(normalizeSettings({fogDistance:'1'}).fogDistance,String(FOG_RANGE_M[0]));
});
test('configurazione: il colore dipende dalla famiglia della linea e da LKA',()=>{
  assert.equal(lineColorKey(1,true),'lineLkaSolid');assert.equal(lineColorKey(2,true),'lineLkaDashed');assert.equal(lineColorKey(6,true),'lineLkaWall');
  assert.equal(lineColorKey(1,false),'lineNoLkaSolid');assert.equal(lineColorKey(2,false),'lineNoLkaDashed');assert.equal(lineColorKey(6,false),'lineNoLkaWall');
  assert.equal(lineColorKey(3,true),'lineLkaSolid','doppia = continua');assert.equal(lineColorKey(5,false),'lineNoLkaSolid','bordo = continua');
  for(const key of [lineColorKey(1,true),lineColorKey(6,false)])assert.ok(key in SCENE_DEFAULTS);
});
test('configurazione: distanza della strada e della nebbia, avanti e ai lati',()=>{
  assert.deepEqual(roadParams(120).fade,[60,120]);assert.deepEqual(roadParams(120).lineFade,[70,110]);assert.equal(roadParams(120).length,240);
  assert.ok(roadParams(300).far>roadParams(300).length,'la camera vede tutta la strada');
  assert.deepEqual(fogAxes(FOG_RANGE_M[1],FOG_RANGE_M[1]),{forward:NO_FOG_M,side:NO_FOG_M},'in cima alla scala niente nebbia');
  assert.deepEqual(fogAxes(60,200),{forward:60,side:200});assert.deepEqual(fogAxes(FOG_RANGE_M[1],80),{forward:NO_FOG_M,side:80});
  assert.equal(roadSide(FOG_RANGE_M[1]),12,'senza nebbia ai lati, la striscia di sempre');assert.equal(roadSide(80),80,'con la nebbia ai lati la strada arriva fin lì');
  assert.equal(SCENE_DEFAULTS.roadDistance,'120');assert.equal(Number(SCENE_DEFAULTS.fogDistance),FOG_RANGE_M[1]);assert.equal(Number(SCENE_DEFAULTS.fogSide),FOG_RANGE_M[1]);
});
test('nebbia: le tre forme, da metà distanza a piena',()=>{
  const axes=fogAxes(100,50);   // 100 m avanti e dietro, 50 m ai lati
  const at=(x,z,shape)=>fogMetric(x,z,axes,shape);
  assert.equal(at(0,0,'ellittica'),0);assert.ok(Math.abs(at(50,0,'ellittica')-1)<1e-9&&Math.abs(at(0,100,'ellittica')-1)<1e-9,'i due assi sono i semiassi');
  assert.ok(Math.abs(at(50/Math.SQRT2,100/Math.SQRT2,'ellittica')-1)<1e-9,'in diagonale resta sull\'ellisse');
  assert.ok(Math.abs(at(50,0,'circolare')-1)<1e-9&&Math.abs(at(0,50,'circolare')-1)<1e-9&&Math.abs(at(30,40,'circolare')-1)<1e-9,'circolare: un raggio, il più corto dei due');
  assert.equal(at(50,100,'rettangolare'),1);assert.equal(at(50,10,'rettangolare'),1);assert.equal(at(10,100,'rettangolare'),1);
  assert.ok(at(50,100,'ellittica')>at(50,100,'rettangolare'),'l\'angolo del rettangolo è più dentro dell\'ellisse');
  assert.equal(fogAmount(0),0);assert.equal(fogAmount(.5),0,'comincia a metà distanza');assert.equal(fogAmount(1),1,'piena alla distanza');assert.equal(fogAmount(3),1);
  assert.ok(fogAmount(.75)>0&&fogAmount(.75)<1&&Math.abs(fogAmount(.75)-.5)<1e-9);
  const none=fogAxes(FOG_RANGE_M[1],FOG_RANGE_M[1]);for(const shape of ['ellittica','circolare','rettangolare'])assert.equal(fogAmount(fogMetric(40,200,none,shape)),0,`senza nebbia (${shape})`);
  const sideOnly=fogAxes(FOG_RANGE_M[1],60);assert.equal(fogAmount(fogMetric(0,300,sideOnly,'ellittica')),0,'solo ai lati: avanti nessuna nebbia');assert.equal(fogAmount(fogMetric(60,0,sideOnly,'ellittica')),1);
});
const track=(points)=>points.map(([t_ms,steering,speedKmh])=>({t_ms,steering,speedKmh}));
const steady=(steering,speed,seconds=12)=>track(Array.from({length:seconds+1},(_,i)=>[i*1000,steering,speed]));
test('percorso previsto: sterzo costante = la curva di quello sterzo, rettilineo = niente',()=>{
  const left=planPath(steady(60,40)),straight=planPath(steady(0,40)),right=planPath(steady(-60,40));
  assert.ok(left.curvature>0&&right.curvature<0);assert.ok(Math.abs(left.curvature+right.curvature)<1e-9,'simmetrico');
  // Il polinomio segue l'arco vero entro mezzo metro per le curve normali, e entro 0,7 m anche con lo sterzo molto girato.
  const worst=(steering,speed)=>{const p=planPath(steady(steering,speed)),k=pathCurvature(steering,speed);let e=0;for(let z=2;z<=p.length;z+=2){const R=1/k;e=Math.max(e,Math.abs(R-Math.sqrt(R*R-z*z)-(p.curvature*z*z/2+p.rate*z*z*z/6)));}return e;};
  for(const [steering,speed] of [[20,40],[60,40],[60,100],[200,20]])assert.ok(worst(steering,speed)<.7,`sterzo ${steering} a ${speed} km/h: errore ${worst(steering,speed).toFixed(2)} m`);
  assert.ok(Math.abs(left.curvature-pathCurvature(60,40))/pathCurvature(60,40)<.15,'arco costante: curvatura quella dello sterzo');
  assert.equal(straight.curvature,0);assert.equal(straight.rate,0);assert.ok(left.length>=30);
});
test('percorso previsto: sa cosa viene dopo (volante che inverte, curva che si chiude)',()=>{
  // Sterzo a sinistra adesso, a destra tra due secondi: la curva attuale non basta, il percorso sì.
  const swing=planPath(track(Array.from({length:13},(_,i)=>[i*1000,i<2?80:-80,40]))),keepLeft=planPath(steady(80,40));
  const at=(p,z)=>p.curvature*z*z/2+p.rate*z*z*z/6;
  assert.ok(swing.rate<-1e-4,'la curvatura cala lungo il percorso');
  assert.ok(at(swing,30)>0&&at(swing,30)<at(keepLeft,30)/1.5,'prima a sinistra, poi si raddrizza: molto meno spostato che con lo sterzo fisso');
  // Rettilineo adesso, curva a sinistra tra due secondi: le linee si piegano già.
  const coming=planPath(track(Array.from({length:13},(_,i)=>[i*1000,i<2?0:90,40])));
  assert.ok(coming.curvature>0||coming.rate>0,'la curva in arrivo si vede prima');
  assert.ok(at(coming,30)>1,'a 30 m la linea è già spostata a sinistra');assert.ok(Math.abs(at(coming,10))<.5,'ma i primi metri restano dritti');
});
test('percorso previsto: la velocità conta, da fermo o senza dati non dice nulla',()=>{
  assert.ok(Math.abs(planPath(steady(60,15)).curvature)>Math.abs(planPath(steady(60,100)).curvature),'più veloce, curva più larga (sottosterzo)');
  assert.equal(planPath(steady(60,0)),null,'auto ferma');assert.equal(planPath(steady(60,1,3)),null,'meno di 5 m in totale');
  assert.equal(planPath(null),null);assert.equal(planPath([]),null);assert.equal(planPath(steady(60,40,0)),null,'un solo punto');
  const hole=planPath(track([[0,60,40],[1000,60,40],[9000,-60,40],[10000,-60,40]]));
  assert.ok(hole.length<40&&hole.curvature>0,'un buco nei dati chiude il piano: niente inventato oltre');
});
test('percorso previsto: limitato (curvatura massima, rate, portata e angolo di rotta)',()=>{
  const lock=planPath(steady(STEER_LOCK_DEG,10));assert.ok(lock.curvature<=PATH_CURVATURE_CAP&&lock.curvature>0);assert.ok(Math.abs(lock.rate)<=2e-3);
  assert.ok(lock.length<=34,'portata della linea');
  const fast=planPath(steady(30,120));assert.ok(fast.length<=34&&Number.isFinite(fast.curvature)&&Number.isFinite(fast.rate));
});
test('ruote: gomma, cerchio e asse di sterzo sono concentrici (a ruota girata il cerchio non esce dalla gomma)',{skip:!fs.existsSync(asset)&&'modello non presente'},()=>{
  const b=fs.readFileSync(asset),model=parseModel(b.buffer.slice(b.byteOffset,b.byteOffset+b.length));
  const extent=(material,key)=>{
    const part=model.parts.find(p=>p.part==='body'&&p.material===material),list=wheelTriangles(part,model).get(key);
    let lo=Infinity,hi=-Infinity;for(const v of list){const x=model.min[0]+part.position[v*3]/65535*model.scale[0];lo=Math.min(lo,x);hi=Math.max(hi,x);}return [lo,hi];
  };
  for(const key of ['LF','LB','RF','RB']){
    const sign=key[0]==='L'?1:-1;
    for(const material of ['rim','rimDark']){
      const [lo,hi]=extent(material,key),c=(lo+hi)/2-sign*TYRE_X;
      // Il battistrada è largo 0,22 m attorno al piano della ruota (±0,11): tutto il cerchio deve starci, altrimenti a ruota girata sporge.
      assert.ok(Math.abs(lo)>=TYRE_X-.115&&Math.abs(hi)<=TYRE_X+.115&&Math.abs(lo)<=TYRE_X+.115,`${key} ${material}: il cerchio va da ${lo.toFixed(3)} a ${hi.toFixed(3)} m, la gomma da ${(sign*(TYRE_X-.11)).toFixed(3)} a ${(sign*(TYRE_X+.11)).toFixed(3)} m (scarto del centro ${c.toFixed(3)})`);
    }
  }
  assert.ok(Math.abs(2*WHEEL_X-1.51)<.005,'la carreggiata della 208 è 1,51 m');
});

test('assetto: frenata = muso giù, accelerazione = muso su, curva = rollio esterno e auto girata verso la curva',()=>{
  const brake=bodyMotion(-6,0,20,0),gas=bodyMotion(3,0,20,0),left=bodyMotion(0,0,15,.02),right=bodyMotion(0,0,15,-.02);
  assert.ok(brake.pitch>0&&gas.pitch<0,'beccheggio');assert.ok(Math.abs(brake.pitch)>Math.abs(gas.pitch));
  assert.ok(left.roll>0&&right.roll<0&&Math.abs(left.roll+right.roll)<1e-9,"rollio verso l'esterno, simmetrico");
  assert.ok(left.yaw>0&&right.yaw<0,'imbardata verso la curva');
  assert.ok(bodyMotion(0,-20,10,0).pitch>0,'il jerk dà un colpo al beccheggio');
  assert.deepEqual(bodyMotion(0,0,0,.05),{pitch:0,roll:0,yaw:0},'da fermo niente');
  assert.deepEqual(bodyMotion(null,undefined,NaN,NaN),{pitch:0,roll:0,yaw:0},'senza dati: livellata');
  const big=bodyMotion(-80,-900,60,.05);assert.ok(big.pitch<=.08&&big.roll<=.07&&big.yaw<=.3,'limitato');
});

test('ruote: disco, mozzo e dadi (nero e cromo dentro la gomma) girano con la ruota, il resto della scocca resta',{skip:!fs.existsSync(asset)&&'modello non presente'},()=>{
  const b=fs.readFileSync(asset),model=parseModel(b.buffer.slice(b.byteOffset,b.byteOffset+b.length));
  for(const material of ['black','chrome']){
    const part=model.parts.find(p=>p.part==='body'&&p.material===material),{wheels,rest}=wheelHardware(part,model);
    assert.deepEqual([...wheels.keys()].sort(),['LB','LF','RB','RF'],material+': tutte e quattro le ruote');
    const owned=[...wheels.values()].reduce((a,l)=>a+l.length,0);
    assert.equal(owned+rest.length,part.index.length,'nessun triangolo perso o duplicato');
    assert.ok(owned>0&&rest.length>owned/2,material+': la parte della ruota è una frazione, non tutta la scocca');
  }
});

test('garage floor: the car drives on it, straight, in a left bend and in reverse',()=>{
  const {floorStep,floorCurvature,FLOOR_PERIOD_M,FLOOR_SLAB_M,wheelAngleFor}=require('../../gui/wave/src/car208.js');
  const near=(a,b,eps=1e-6)=>assert.ok(Math.abs(a-b)<eps,`${a} != ${b}`);
  // straight: 10 m forward along +z, heading unchanged
  let p=floorStep({x:0,z:0,h:0},10,0);near(p.x,0);near(p.z,10);near(p.h,0);
  // left lock at walking pace: the heading grows (+ = left), the car ends up on its left (+x); a quarter turn covers pi/2 / k metres
  const k=floorCurvature(wheelAngleFor(508),1);assert.ok(k>.2&&k<.3,`full lock radius ${1/k}`);
  p={x:0,z:0,h:0};for(let i=0;i<100;i++)p=floorStep(p,Math.PI/2/k/100,k);
  near(p.h,Math.PI/2,1e-9);near(p.x,1/k,1e-6);near(p.z,1/k,1e-6);
  // reverse with left lock: the car goes back and its nose swings to the right
  p=floorStep({x:0,z:100,h:0},-2,k);assert.ok(p.h<0);assert.ok(p.z<100);assert.ok(p.x>0);
  // at speed the same angle bends less (understeer), no steering = no bend
  assert.ok(floorCurvature(.1,30)<floorCurvature(.1,3));assert.equal(floorCurvature(0,10),0);assert.equal(floorCurvature(NaN,10),0);
  // the pose wraps on a period of the slabs, and bad input does not move it
  assert.equal(FLOOR_PERIOD_M%FLOOR_SLAB_M,0);
  p=floorStep({x:0,z:FLOOR_PERIOD_M-1,h:0},3,0);near(p.z,2);
  assert.deepEqual(floorStep({x:1,z:2,h:.5},NaN,NaN),{x:1,z:2,h:.5});
});
