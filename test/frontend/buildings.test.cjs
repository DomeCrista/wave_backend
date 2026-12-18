const test=require('node:test');const assert=require('node:assert/strict');
const B=require('../../gui/wave/src/buildings.js');
const origin={lon:12.9,lat:40.96};
const m=B.metersPerDegree(origin.lat);
// A rectangle of w×h metres whose south-west corner is dE, dN metres from the origin, as GeoJSON (lon/lat, closed ring).
const rect=(dE,dN,w,h,props={},id)=>{
  const p=(e,n)=>[origin.lon+e/m.east,origin.lat+n/m.north];
  return {id,type:'Feature',properties:props,geometry:{type:'Polygon',coordinates:[[p(dE,dN),p(dE+w,dN),p(dE+w,dN+h),p(dE,dN+h),p(dE,dN)]]}};
};
const near=(a,b,e=1e-6)=>assert.ok(Math.abs(a-b)<e,`${a} ≉ ${b}`);

test('collect: metri dall\'origine, altezza della mappa, orientamento antiorario',()=>{
  const [b]=B.collect([rect(10,20,8,6,{render_height:12,render_min_height:2})],origin);
  assert.equal(b.outer.length,4,'anello aperto');
  const xs=b.outer.map(p=>p[0]),ys=b.outer.map(p=>p[1]);
  near(Math.min(...xs),10,.01);near(Math.max(...xs),18,.01);near(Math.min(...ys),20,.01);near(Math.max(...ys),26,.01);
  assert.equal(b.height,10,'altezza − quota di base');assert.equal(b.base,2);
  // Anello in senso orario in ingresso: viene rigirato.
  const cw=rect(0,0,5,5);cw.geometry.coordinates[0].reverse();
  const area=r=>{let a=0;for(let i=0;i<r.length;i++){const [x1,y1]=r[i],[x2,y2]=r[(i+1)%r.length];a+=x1*y2-x2*y1;}return a/2;};
  assert.ok(area(B.collect([cw],origin)[0].outer)>0);
});

test('collect: senza altezza 6 m [D]; doppioni dei tile, fuori raggio, degeneri e dati non validi',()=>{
  assert.equal(B.collect([rect(0,0,5,5)],origin)[0].height,6);
  assert.equal(B.collect([rect(0,0,5,5,{render_height:'boh'})],origin)[0].height,6);
  assert.equal(B.collect([rect(0,0,5,5,{render_height:9999})],origin)[0].height,300,'tetto massimo');
  assert.equal(B.collect([rect(0,0,5,5,{},7),rect(0,0,5,5,{},7)],origin).length,1,'stesso id = un edificio');
  assert.equal(B.collect([rect(0,0,5,5),rect(0,0,5,5)],origin).length,1,'senza id: stesso primo vertice e altezza');
  assert.equal(B.collect([rect(500,0,5,5)],origin,{radius:150}).length,0);
  assert.equal(B.collect([rect(0,0,.5,.5)],origin).length,0,'area sotto 1 m²');
  assert.deepEqual(B.collect(null,origin),[]);assert.deepEqual(B.collect([rect(0,0,5,5)],null),[]);assert.deepEqual(B.collect([{geometry:null},{}],origin),[]);
  const many=Array.from({length:10},(_,i)=>rect(i*10,0,4,4,{},i));
  const cut=B.collect(many,origin,{max:3});assert.equal(cut.length,3);assert.ok(cut[0].distance<=cut[1].distance&&cut[1].distance<=cut[2].distance,'i più vicini');
});

test('collect: MultiPolygon e buchi',()=>{
  const a=rect(0,0,20,20),hole=rect(5,5,5,5).geometry.coordinates[0];
  const f={type:'Feature',properties:{render_height:10},geometry:{type:'MultiPolygon',coordinates:[[a.geometry.coordinates[0],hole],rect(40,0,6,6).geometry.coordinates]}};
  const r=B.collect([f],origin);assert.equal(r.length,2);
  const withHole=r.find(b=>b.holes.length);assert.equal(withHole.holes.length,1);
});

test('sceneTransform: auto all\'origine, davanti +z, sinistra +x',()=>{
  const at=(e,n,h,pe,pn)=>{const t=B.sceneTransform(e,n,h),px=pe,pz=-pn,c=Math.cos(t.yaw),s=Math.sin(t.yaw);return {x:px*c+pz*s+t.x,z:-px*s+pz*c+t.z};};
  // Verso nord: un punto 10 m a nord è davanti, uno 5 m a est è a destra (x negativo).
  let p=at(0,0,0,0,10);near(p.x,0);near(p.z,10);
  p=at(0,0,0,5,0);near(p.x,-5);near(p.z,0);
  p=at(0,0,0,-5,0);near(p.x,5,1e-9);
  // Verso est (90°): il nord è a sinistra, l'est davanti.
  p=at(0,0,90,0,10);near(p.x,10);near(p.z,0);
  p=at(0,0,90,10,0);near(p.x,0);near(p.z,10);
  // L'auto in (100,200) verso sud (180°): il punto dell'auto cade nell'origine; 10 m più a sud è davanti.
  p=at(100,200,180,100,200);near(p.x,0);near(p.z,0);
  p=at(100,200,180,100,190);near(p.x,0);near(p.z,10);
  assert.equal(B.sceneTransform(0,0,undefined).yaw,Math.PI,'direzione mancante = nord');
});

test('LiveModel: posizione esatta per gli edifici solo con fix valido e online',()=>{
  const M=require('../../backend/static/live-model.js');
  const r={gps:{fix_valid:true,latitude:40.96123,longitude:12.90456,course_deg:372.5}};
  assert.deepEqual(M.vehicleSignals(r,0,true).geo,{lon:12.90456,lat:40.96123,heading:null},'rotta fuori campo = nessuna direzione');
  assert.equal(M.vehicleSignals({gps:{...r.gps,course_deg:90}},0,true).geo.heading,90);
  assert.equal(M.vehicleSignals({gps:{...r.gps,course_deg:360}},0,true).geo.heading,0,'360 = nord');
  assert.equal(M.vehicleSignals(r,0,false).geo,null,'offline');
  assert.equal(M.vehicleSignals({gps:{...r.gps,stale:true}},0,true).geo,null,'GPS scaduto');
  assert.equal(M.vehicleSignals({gps:{...r.gps,fix_valid:false}},0,true).geo,null,'senza fix');
  assert.equal(M.vehicleSignals({},0,true).geo,null);
  assert.deepEqual(M.carState(M.vehicleSignals(r,0,true)).geo.lat,40.96123);
});

test('mappa a terra: parte solo con «Asfalto: Mappa», e un errore la spegne senza rumore',async()=>{
  globalThis.WaveBuildings=B;
  const G=require('../../gui/wave/src/groundmap.js'),car=(wanted,origin=null,size=0)=>({groundMapState:()=>({wanted,origin,size}),setGroundMap(){throw Error('non deve arrivare qui');}});
  const geo={lon:origin.lon,lat:origin.lat,heading:0};
  let feed=G.createFeeder();
  assert.equal(feed(car(false),geo),false,'impostazione non «Mappa»');assert.equal(feed(null,geo),false);assert.equal(feed(car(true),null),false,'senza posizione');
  assert.equal(feed(car(true),geo),false,'senza il caricatore delle mappe');
  globalThis.loadWaveMapLibrary=()=>Promise.reject(new Error('offline'));globalThis.document={createElement:()=>({}),body:{append(){}}};
  feed=G.createFeeder();
  assert.equal(feed(car(true),geo),true,'prima richiesta');
  await new Promise(r=>setTimeout(r,10));
  assert.equal(feed(car(true),geo),false,'dopo un errore non riprova');
  delete globalThis.loadWaveMapLibrary;delete globalThis.document;delete globalThis.WaveBuildings;
});
