const test=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const B=require('../../gui/wave/src/buildings.js');globalThis.WaveBuildings=B;
const C=require('../../gui/wave/src/city.js');
const asset=path.join(__dirname,'../../backend/static/gui/models/city.bin');
const near=(a,b,e=1e-6)=>assert.ok(Math.abs(a-b)<e,`${a} ≉ ${b}`);
// A small kit with the shapes of city.bin, so the layout rules are tested without the asset.
const kit=()=>C.catalog([
  ['road_a_02','road',12,10],['road_a_03','road',12,10],['road_a_04','road',12,10],['road_a_13','road',12,12],['supermarket_a','civic',35,20],
  ['shop1','shop',10,15],['shop2','shop',15,15],['tower1','tower',25,20],['tower2','tower',30,35],['civic1','civic',50,25],['kiosk1','kiosk',5,4.4],['park1','park',10,10],['parking1','parking',15,10],
  ['house1','house',20,15],['house2','house',15,15],['farm1','farm',15,17],['gas1','gas',30,30],
  ['factory1','factory',35,29],['factory2','factory',26,28],['tank1','tank',14,14],['tank2','tank',3,3],['truck','vehicle',3.3,12],['prop1','prop',2.9,2],
  ['fence_g001','fence',3.7,.3],['tree1','tree',5,4],['tree2','tree',2.5,2.5],
].map(([id,kind,w,d])=>({id,kind,size:[w,8,d]})));
const lib=kit();
// Half the width an item takes across the road once turned by its yaw.
const acrossHalf=(a,yaw)=>Math.abs(Math.cos(yaw))*a.w/2+Math.abs(Math.sin(yaw))*a.d/2;

test('layout: stesso isolato, stessa zona e stesso seme = stessa scena; seme diverso = altra scena',()=>{
  assert.deepEqual(C.generateBlock(3,'citta',7,lib),C.generateBlock(3,'citta',7,lib));
  assert.notDeepEqual(C.generateBlock(3,'citta',7,lib),C.generateBlock(3,'citta',8,lib));
  assert.notDeepEqual(C.generateBlock(3,'citta',7,lib),C.generateBlock(3,'strada',7,lib));
});

test('layout: nessun oggetto sulla carreggiata né sul marciapiede, in ogni zona',()=>{
  for(const zone of C.ZONES)for(let i=-20;i<40;i++)for(const p of C.generateBlock(i,zone,11,lib)){
    if(p.side===0){assert.equal(lib.byId[p.id].kind,'road',`${zone}: sulla strada solo pezzi di strada (${p.id})`);continue;}
    assert.ok(p.side===1||p.side===-1);
    // x = distance from the pavement edge to the centre: the near face must stay beyond the edge.
    assert.ok(p.x-acrossHalf(lib.byId[p.id],p.yaw)>=-1e-6,`${zone} isolato ${i}: ${p.id} a ${p.x.toFixed(2)} m dal bordo entra sul marciapiede`);
  }
});

test('layout: le vie laterali di un incrocio restano libere',()=>{
  let crossings=0;
  for(const zone of ['citta','periferia'])for(let i=0;i<60;i++){
    const items=C.generateBlock(i,zone,5,lib),start=i*C.BLOCK_M,cross=items.find(p=>p.id==='road_a_13');
    if(!cross)continue;crossings++;
    near(cross.u,start+C.CELL_M/2);
    for(const p of items){
      if(p.side===0||lib.byId[p.id].kind==='road')continue;
      const half=C.alongHalf(lib.byId[p.id],p.yaw);
      assert.ok(p.u-half>=start+C.CELL_M-1e-6,`${zone} ${i}: ${p.id} sulla via laterale`);
    }
  }
  assert.ok(crossings>20,'in città ogni isolato ha un incrocio, in periferia uno su due');
});

test('layout: strada del kit continua in città e periferia, asfalto della scena fuori città',()=>{
  for(const zone of ['citta','periferia']){
    const tiles=C.generateBlock(2,zone,1,lib).filter(p=>p.side===0).sort((a,b)=>a.u-b.u);
    assert.equal(tiles.length,8);tiles.forEach((t,k)=>{near(t.u,2*C.BLOCK_M+k*C.CELL_M+C.CELL_M/2);near(lib.byId[t.id].d*t.sz,C.CELL_M);});
  }
  assert.equal(C.generateBlock(2,'strada',1,lib).filter(p=>lib.byId[p.id].kind==='road').length,0);
});

test('layout: città fitta di negozi e palazzi; strada extraurbana con pochi palazzi e molta industria',()=>{
  const count=zone=>{const n={};for(let i=0;i<40;i++)for(const p of C.generateBlock(i,zone,3,lib)){const k=lib.byId[p.id].kind;n[k]=(n[k]||0)+1;}return n;};
  const city=count('citta'),out=count('periferia'),road=count('strada');
  assert.ok(city.shop+city.tower>4*(city.house||0)+20,'città: negozi e palazzi');
  assert.ok(out.house>(out.tower||0)*3,'periferia: soprattutto case');
  const industrial=(road.factory||0)+(road.tank||0),residential=(road.tower||0)+(road.house||0);
  assert.ok(industrial>3*residential,`strada: industria ${industrial} contro palazzi/case ${residential}`);
  assert.ok(!road.shop&&!road.kiosk,'strada: niente negozi');
});

test('blocksAround: isolati da 100 m dietro a 260 m davanti',()=>{
  assert.deepEqual(C.blocksAround(0),[-2,-1,0,1,2]);
  assert.deepEqual(C.blocksAround(96*10+5),[9,10,11,12]);
  assert.deepEqual(C.blocksAround(-500),[-7,-6,-5,-4,-3]);
});

test('laneFit: mezzeria sulla linea sinistra, bordo sulla destra; senza linee 3,5 m; limiti',()=>{
  const fit=C.laneFit(1.9,-1.92);near(fit.offset,1.9);near(fit.scale,3.82/3.82);near(fit.half,6);
  const nominal=C.laneFit(null,undefined);near(nominal.offset,1.75);near(nominal.scale,3.5/3.82);
  near(C.laneFit(1,-.2).scale,.75);near(C.laneFit(4,-4).scale,1.3);
});

test('bend: stessa curva dell\'asfalto della scena (cerchio, parabola quasi in rettilineo)',()=>{
  let p=C.bend(0,0,.02);near(p.x,0);near(p.z,0);
  p=C.bend(0,30,.0002);near(p.x,.0002*900/2);near(p.z,30);
  for(const k of [.01,-.03]){
    const R=1/k;
    for(const [lat,ahead] of [[0,20],[5,40],[-8,15]]){
      const q=C.bend(lat,ahead,k);
      near(Math.hypot(q.x-R,q.z),Math.abs(R)-lat*Math.sign(R),1e-6);
      near(q.yaw,k*ahead,1e-9);
    }
  }
  // Continuity at the switch between parabola and circle, on the centre line (off it the asphalt's own shader has the same small step).
  const a=C.bend(0,40,.0004999),b=C.bend(0,40,.0005001);assert.ok(Math.hypot(a.x-b.x,a.z-b.z)<.02);
});

test('classifyZone: città, periferia, strada extraurbana, statale dai dati della mappa',()=>{
  assert.equal(C.classifyZone(null),null);
  assert.equal(C.classifyZone({buildings:80,coverage:.22,landuse:['residential']}),'citta');
  assert.equal(C.classifyZone({buildings:50,coverage:.05}),'citta');
  assert.equal(C.classifyZone({buildings:20,coverage:.05,landuse:['residential']}),'periferia');
  assert.equal(C.classifyZone({buildings:3,coverage:.004,landuse:['residential']}),'periferia');
  assert.equal(C.classifyZone({buildings:8,coverage:.04,landuse:['industrial']}),'strada');
  assert.equal(C.classifyZone({buildings:2,coverage:.003,landuse:[]}),'strada');
  assert.equal(C.classifyZone({buildings:2,coverage:.003,road:'primary'}),'statale','statale fuori città');
  assert.equal(C.classifyZone({buildings:2,coverage:.003,road:'trunk'}),'statale');
  assert.equal(C.classifyZone({buildings:60,coverage:.2,road:'primary'}),'citta','in città una primaria è città');
  assert.equal(C.classifyZone({buildings:20,coverage:.05,landuse:['residential'],road:'primary'}),'periferia');
  assert.equal(C.classifyZone({buildings:60,coverage:.2,road:'motorway'}),'statale','autostrada sempre');
});

const origin={lon:12.9,lat:40.96},m=B.metersPerDegree(origin.lat);
const at=(e,n)=>[origin.lon+e/m.east,origin.lat+n/m.north];
const square=(e,n,w,props={},id)=>({id,type:'Feature',properties:props,geometry:{type:'Polygon',coordinates:[[at(e,n),at(e+w,n),at(e+w,n+w),at(e,n+w),at(e,n)]]}});
const road=(cls,pts,props={})=>({type:'Feature',properties:{class:cls,...props},geometry:{type:'LineString',coordinates:pts.map(([e,n])=>at(e,n))}});
test('zoneStats: edifici entro 150 m e copertura, uso del suolo attorno all\'auto, strada più vicina',()=>{
  const buildings=[square(10,10,20,{},1),square(-40,5,10,{},2),square(400,0,30,{},3)];
  const landuse=[square(-100,-100,200,{class:'residential'}),square(30,30,10,{class:'industrial'}),square(500,500,10,{class:'retail'})];
  const roads=[road('secondary',[[-50,-3],[50,-3]]),road('motorway',[[-50,30],[50,30]])];
  const s=C.zoneStats({buildings,landuse,roads},origin);
  assert.equal(s.buildings,2);near(s.coverage,Math.round(500/(Math.PI*150*150)*1000)/1000,1e-9);
  assert.deepEqual(s.landuse,['industrial','residential'],'dentro il residenziale, vicino all\'industriale; il commerciale lontano no');
  assert.equal(s.road,'secondary');
  assert.equal(C.zoneStats({},null),null);
});

// A roundabout as OSM draws it: one closed one-way line, anticlockwise, with roads joining it.
const ring=(ce,cn,r,n=24)=>road('tertiary',Array.from({length:n+1},(_,i)=>{const a=i/n*Math.PI*2;return [ce+Math.cos(a)*r,cn+Math.sin(a)*r];}),{oneway:1});
const P=require('../../gui/wave/src/roadplan.js');
test('roadplan: strada sotto l\'auto, incroci a sinistra, a destra e da entrambi i lati, cammino oltre i bordi dei tile',()=>{
  // Main road northwards, cut in two pieces that overlap by 4 m (a tile border); side roads at 60 m (both sides), 140 m (left), 220 m (right).
  const roads=[road('primary',[[0,-150],[0,100]]),road('primary',[[0,96],[0,400]]),
    road('minor',[[-80,60],[0,60],[90,60]]),road('minor',[[0,140],[-70,145]]),road('service',[[0,220],[50,215]]),
    road('minor',[[5,300],[60,300]],{layer:1}),road('path',[[0,250],[-40,250]]),road('service',[[0,180],[30,180]],{service:'parking_aisle'})];
  const plan=P.plan({roads},{lon:origin.lon,lat:origin.lat,heading:2},C.classifyZone);
  assert.equal(plan.roadClass,'primary');assert.ok(plan.reach>=390,`percorso fino a ${plan.reach} m, oltre il bordo del tile`);
  assert.deepEqual(plan.junctions.map(j=>[Math.round(j.d),j.left,j.right]),[[60,true,true],[140,true,false],[220,false,true]],
    'il sentiero, il parcheggio e il ponte non sono incroci');
  assert.equal(plan.roundabout,null);
  // Driving south: the same side roads, mirrored, and the start of the road behind.
  const back=P.plan({roads},{lon:origin.lon+0/m.east,lat:origin.lat+200/m.north,heading:180},C.classifyZone);
  // Heading south east is on the left: the road west at 140 m north is on the right 60 m ahead; the one east at 220 m is 20 m behind, on the left.
  assert.deepEqual(back.junctions.map(j=>[Math.round(j.d),j.left,j.right]),[[-20,true,false],[60,false,true],[140,true,true]]);
  assert.equal(P.plan({roads},{lon:origin.lon,lat:origin.lat,heading:null}),null,'senza direzione nessun piano');
  assert.equal(P.plan({roads:[road('primary',[[200,0],[200,100]])]},{lon:origin.lon,lat:origin.lat,heading:0}),null,'nessuna strada sotto l\'auto');
});

test('roadplan: rotatoria riconosciuta dalla forma, con uscite; un isolato a sensi unici non lo è',()=>{
  // Approach from the south, ring of 15 m centred 115 m ahead, exits east, north and west.
  const roads=[road('secondary',[[0,-50],[0,100]]),ring(0,115,15),road('secondary',[[15,115],[120,115]]),road('secondary',[[0,130],[0,250]]),road('minor',[[-15,115],[-90,115]])];
  const plan=P.plan({roads},{lon:origin.lon,lat:origin.lat,heading:0},C.classifyZone);
  assert.ok(plan.roundabout,'rotatoria');near(plan.roundabout.d,100,1.5);near(plan.roundabout.radius,15,.5);
  near(plan.roundabout.centre.x,0,1);near(plan.roundabout.centre.z,15,1);
  // Exits in the frame of arrival (x left, z ahead): right = angle pi (x<0), ahead = pi/2, left = 0. The road of arrival is not one.
  const exits=plan.roundabout.exits.map(a=>Math.round(((a*180/Math.PI)+360)%360)).sort((a,b)=>a-b);
  assert.deepEqual(exits,[0,90,180]);
  assert.ok(plan.reach>=plan.roundabout.d+30);
  // A block of one-way streets closing anticlockwise: square corners, not a roundabout.
  const block=road('minor',[[0,100],[60,100],[60,160],[0,160],[0,100]],{oneway:-1});
  const city=P.plan({roads:[road('minor',[[0,-50],[0,100]]),block,road('minor',[[0,160],[0,300]])]},{lon:origin.lon,lat:origin.lat,heading:0},C.classifyZone);
  assert.equal(city.roundabout,null);
  // Clockwise ring (left-hand traffic): not ours.
  const cw=road('tertiary',Array.from({length:25},(_,i)=>{const a=-i/24*Math.PI*2;return [Math.cos(a)*15,115+Math.sin(a)*15];}),{oneway:1});
  assert.equal(P.plan({roads:[road('secondary',[[0,-50],[0,100]]),cw]},{lon:origin.lon,lat:origin.lat,heading:0}).roundabout,null);
});

test('roadplan: tipo di luogo lungo il percorso (città più avanti, statale fuori)',()=>{
  const roads=[road('primary',[[0,-150],[0,450]])];
  // Town from 250 m ahead: a grid of buildings on both sides.
  const buildings=[];for(let n=250;n<=450;n+=20)for(const e of [-60,-40,-20,12,32,52])buildings.push(square(e,n,14,{},buildings.length+1));
  const plan=P.plan({roads,buildings},{lon:origin.lon,lat:origin.lat,heading:0},C.classifyZone);
  const zoneAt=d=>plan.zones.find(z=>z.d0<=d&&d<z.d1)?.zone;
  assert.equal(zoneAt(0),'statale');assert.equal(zoneAt(350),'citta');
});

test('feeder: piano della strada sempre, zona solo in «Automatico» con due letture concordi, salto = ricostruzione',()=>{
  let t=0;const feed=C.createFeeder(()=>t),zones=[],plans=[];
  const car=(mode='auto')=>({cityState:()=>({mode,zone:'periferia'}),setCityZone:(zone,o)=>zones.push([zone,o.reset]),setCityPlan:(plan,o)=>plans.push([plan,o.reset])});
  let features={building:[],landuse:[],transportation:[road('minor',[[0,-200],[0,1200]])]};
  const map={getSource:id=>id==='openmaptiles'?{}:null,getZoom:()=>15,querySourceFeatures:(_,{sourceLayer})=>features[sourceLayer]};
  const geo=(n=0,heading=0)=>({lon:origin.lon,lat:origin.lat+n/m.north,heading});
  assert.equal(feed(car('off'),map,geo()),false,'spento');
  assert.equal(feed(car(),{...map,getZoom:()=>11},geo()),false,'mappa troppo lontana: nessun edificio nei tile');
  assert.equal(feed(car(),map,null),false);
  assert.equal(feed(car(),map,geo()),true,'prima lettura: subito, con ricostruzione');assert.deepEqual(zones.pop(),['strada',true]);
  assert.equal(plans.length,1);assert.ok(plans[0][0].reach>400);
  features.building=Array.from({length:300},(_,i)=>square(-150+(i%15)*24,-60+Math.floor(i/15)*24,14,{},i+1));
  t=1000;assert.equal(feed(car(),map,geo(80)),false,'meno di 3 s');
  t=4000;feed(car(),map,geo(90));assert.equal(zones.length,0,'prima lettura diversa: in attesa');assert.equal(plans.length,2,'il piano arriva comunque');
  t=8000;assert.equal(feed(car(),map,geo(150)),true);assert.deepEqual(zones.pop(),['citta',false],'confermata');
  t=9000;assert.equal(feed(car(),map,geo(152)),false,'meno di 3 s');
  t=12000;assert.equal(feed(car(),map,geo(155)),false,'fermo (meno di 15 m) e meno di 20 s');
  t=13000;feed(car('citta'),map,geo(400));assert.equal(zones.length,0,'zona scelta a mano: la mappa non la cambia');assert.equal(plans.length,4);
  features.building=[];t=17000;assert.equal(feed(car(),map,geo(1100)),true,'salto (seek): subito, con ricostruzione');assert.deepEqual(zones.pop(),['strada',true]);assert.equal(plans.pop()[1],true);
  t=21000;feed(car(),map,{...geo(1050),heading:null});assert.equal(plans.length,4,'senza direzione nessun piano nuovo');
  const broken={...map,querySourceFeatures(){throw Error('x');}};t=30000;assert.equal(C.createFeeder(()=>t)(car(),broken,geo()),false);
});

test('layout col piano della mappa: incroci dove sono davvero, T dal lato giusto, rotatoria fuori dalla carreggiata',()=>{
  const plan={reach:400,back:-100,junctions:[{d:40,left:true,right:false},{d:110,left:true,right:true},{d:170,left:false,right:true}],
    roundabout:{d:260,radius:16,centre:{x:14,z:4},exits:[0,1.57]},zones:[{d0:-100,d1:400,zone:'citta'}]};
  const ctx=C.absolutePlan(plan,1000),all=[];
  for(let i=Math.floor(900/C.BLOCK_M);i<=Math.floor(1400/C.BLOCK_M);i++)all.push(...C.generateBlock(i,'citta',4,lib,ctx));
  const tees=all.filter(p=>p.id==='road_a_04').map(p=>[Math.round(p.u),Math.round(p.yaw*100)/100]),cross=all.filter(p=>p.id==='road_a_13').map(p=>Math.round(p.u));
  assert.deepEqual(tees,[[1040,0],[1170,3.14]],'T a sinistra aperta su +x, a destra girata di mezzo giro');assert.deepEqual(cross,[1110]);
  assert.equal(all.filter(p=>p.id==='road_a_13'||p.id==='road_a_04').length,3,'nessun incrocio inventato dove arriva il piano');
  // Road pieces cover the whole stretch without gaps or overlaps.
  const pieces=all.filter(p=>p.side===0&&!p.rigid&&lib.byId[p.id].kind==='road').map(p=>[p.u-lib.byId[p.id].d*p.sz/2,p.u+lib.byId[p.id].d*p.sz/2]).sort((a,b)=>a[0]-b[0]);
  for(let k=1;k<pieces.length;k++)near(pieces[k][0],pieces[k-1][1],1e-6);
  // Side streets only on the sides of each junction, and no lot across them.
  const streets=all.filter(p=>p.side!==0&&p.id==='road_a_02').map(p=>`${Math.round(p.u)}${p.side>0?'L':'R'}`);
  assert.deepEqual([...new Set(streets)].sort(),['1040L','1110L','1110R','1170R']);
  for(const p of all){
    if(p.side===0||lib.byId[p.id]?.kind==='road')continue;
    const half=C.alongHalf(lib.byId[p.id],p.yaw);
    for(const j of ctx.junctions)if(p.side>0?j.left:j.right)assert.ok(p.u+half<=j.u-6.99||p.u-half>=j.u+6.99,`${p.id} sulla via laterale a ${j.u}`);
  }
  // Roundabout: ring centred 16 m left of the road (its radius) at the map's place; island edge clear of both lanes; nothing else around it.
  const r=all.find(p=>p.id==='@ring');assert.ok(r&&r.rigid);near(r.x,16);near(r.u,1264);
  assert.ok(r.x-r.ring.inner>=4,'l\'isola resta oltre la corsia opposta');
  for(const p of all.filter(p=>p.rigid&&p.id!=='@ring'))assert.ok(Math.hypot(...p.rigid)+Math.hypot(lib.byId[p.id].w,lib.byId[p.id].d)/2<=r.ring.inner+.01,'alberi sull\'isola');
  for(const p of all)if(p.side!==0&&lib.byId[p.id]?.kind!=='road'){const half=C.alongHalf(lib.byId[p.id],p.yaw);assert.ok(p.u+half<=r.u-r.ring.outer-6+1e-6||p.u-half>=r.u+r.ring.outer+6-1e-6,`${p.id} sulla rotatoria`);}
  // Outside the plan (behind its start) the structure is invented again.
  assert.equal(C.absolutePlan(null,0),null);
  assert.deepEqual(C.absolutePlan({junctions:[{d:5,left:true}],zones:[]},100).junctions,[{u:105,left:true,right:false,cls:undefined}]);
});

test('impostazione «Ambiente intorno»: «Dalla mappa» di default, scena generata come scelta, valori sconosciuti ignorati',()=>{
  const {normalizeSettings,DEFAULT_QUALITY,QUALITY}=require('../../gui/wave/src/car208.js');
  assert.equal(DEFAULT_QUALITY.scenery,'mappa');assert.equal(normalizeSettings({}).scenery,'mappa');
  for(const v of ['off','auto','citta','periferia','strada','statale'])assert.equal(normalizeSettings({scenery:v}).scenery,v);
  assert.equal(normalizeSettings({scenery:'alta'}).scenery,'mappa');
  assert.deepEqual(Object.keys(QUALITY.scenery),['off','mappa','auto',...C.ZONES]);
  assert.equal(normalizeSettings({buildings:'alta'}).buildings,undefined,'la vecchia impostazione degli edifici GPS non esiste più');
});

test('city.bin: tutti i tipi che la disposizione usa, pezzi di strada con le misure del kit',{skip:!fs.existsSync(asset)&&'city.bin assente'},()=>{
  const b=fs.readFileSync(asset),data=C.parse(b.buffer.slice(b.byteOffset,b.byteOffset+b.length)),real=C.catalog(data.assets);
  for(const kind of ['road','shop','tower','civic','kiosk','park','parking','house','farm','gas','factory','tank','vehicle','prop','fence','tree'])assert.ok(real.byKind[kind]?.length,`manca ${kind}`);
  for(const id of ['road_a_02','road_a_03','road_a_04','road_a_13','fence_g001','truck'])assert.ok(real.byId[id],id);
  near(real.byId.road_a_02.w,12,1e-3);near(real.byId.road_a_02.d,10,1e-3);near(real.byId.road_a_13.d,12,1e-3);
  for(const a of data.assets){assert.equal(a.position.length,a.vertices*3);assert.ok(Math.max(...a.index)<a.vertices,a.id);}
  // Road pieces: asphalt at y = 0 (the wheels), markings 1 cm above.
  const road=data.assets.find(a=>a.id==='road_a_02');near(road.min[1],-.1,.01);near(road.min[1]+road.size[1],.011,.002);
  for(const zone of C.ZONES)assert.ok(C.generateBlock(1,zone,9,real).every(p=>real.byId[p.id]));
});
