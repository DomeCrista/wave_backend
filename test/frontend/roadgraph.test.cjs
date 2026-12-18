const test=require('node:test');const assert=require('node:assert/strict');
const B=require('../../gui/wave/src/buildings.js');globalThis.WaveBuildings=B;
globalThis.WaveRoadPlan=require('../../gui/wave/src/roadplan.js');
const G=require('../../gui/wave/src/roadgraph.js');globalThis.WaveRoadGraph=G;
require('../../gui/wave/src/city.js');const W=require('../../gui/wave/src/world.js');
const D=require('../../gui/wave/src/drivepath.js'),O=require('../../gui/wave/src/osmroads.js');
const origin={lon:12.9,lat:41.1},m=B.metersPerDegree(origin.lat),ll=(e,n)=>[origin.lon+e/m.east,origin.lat+n/m.north];
const len=v=>Math.hypot(v[0],v[1]),sub=(a,b)=>[a[0]-b[0],a[1]-b[1]];
// OSM-like data: nodes by id with their place in metres, ways as lists of node ids.
function osm(nodes,ways){
  return {ways:ways.map(([id,ids,tags])=>({id,nodes:ids,pts:ids.flatMap(n=>ll(...nodes[n])),tags})),nodes:[]};
}
const segDist=(p,pts)=>{let b=Infinity;for(let i=0;i+1<pts.length;i++){const a=pts[i],c=pts[i+1],d=sub(c,a),l2=d[0]*d[0]+d[1]*d[1]||1,t=Math.max(0,Math.min(1,((p[0]-a[0])*d[0]+(p[1]-a[1])*d[1])/l2));b=Math.min(b,len(sub(p,[a[0]+d[0]*t,a[1]+d[1]*t])));}return b;};

test('linea lisciata: angolo arrotondato entro il taglio della classe, estremi fermi',()=>{
  const pts=[[0,0],[0,50],[50,50]],s=G.smooth(pts,{cut:2,minRadius:0});
  assert.deepEqual(s[0],[0,0]);assert.deepEqual(s.at(-1),[50,50]);
  assert.ok(segDist([0,50],s)<=2.05&&segDist([0,50],s)>1.5,`distanza dal vertice ${segDist([0,50],s)}`);
  for(let i=1;i+1<s.length;i++){const a=sub(s[i],s[i-1]),b=sub(s[i+1],s[i]),ang=Math.abs(Math.atan2(a[0]*b[1]-a[1]*b[0],a[0]*b[0]+a[1]*b[1]));assert.ok(ang<5*Math.PI/180,`spigolo di ${(ang*180/Math.PI).toFixed(1)}°`);}
});

test('attributi dai tag: corsie, senso unico, gallerie e ponti, strade private',()=>{
  assert.equal(G.attrs({highway:'primary',tunnel:'yes'}),null);
  assert.equal(G.attrs({highway:'service',service:'driveway'}),null);
  assert.equal(G.attrs({highway:'footway'}),null);
  const a=G.attrs({highway:'secondary',lanes:'4'});assert.equal(a.lanes,4);assert.equal(a.oneway,0);assert.ok(a.centre);
  const b=G.attrs({highway:'residential',oneway:'-1'});assert.equal(b.oneway,1);assert.equal(b.reverse,true);
  const r=G.attrs({highway:'tertiary',junction:'roundabout'});assert.equal(r.ring,true);assert.equal(r.oneway,1);
  assert.equal(G.attrs({highway:'primary',bridge:'yes'}).layer,1);
});

test('incrocio a T: bracci tagliati, contorno chiuso, angoli curvi, una sola strada dove i tratti hanno lo stesso aspetto',()=>{
  const N={1:[0,-100],2:[0,0],3:[0,100],4:[100,0],5:[0,-50]};
  const g=G.build(osm(N,[[1,[1,5,2],{highway:'secondary'}],[2,[2,3],{highway:'secondary'}],[3,[2,4],{highway:'residential'}]]),origin);
  assert.equal(g.edges.length,3,'il nodo 5 non è un incrocio');
  const j=g.junctions.find(x=>x.arms.length===3);assert.ok(j,'incrocio a tre bracci');
  for(const a of j.arms)assert.ok(a.trim>=a.edge.half,`braccio tagliato di ${a.trim.toFixed(1)} m`);
  assert.ok(j.corners.filter(c=>!c.open&&c.pts.length>2).length>=2,'angoli raccordati');
  assert.ok(j.outline.length>6);
  // Dead ends get a round cap.
  assert.equal(g.junctions.filter(x=>x.deadEnd).length,3);
});

test('rotatoria: anello circolare vero, nodi sul cerchio, imbocchi raccordati, isola dentro, dare precedenza agli ingressi',()=>{
  const R=20,N={},ring=[];for(let i=0;i<12;i++){N[100+i]=[Math.cos(i/12*2*Math.PI)*R*(1+(i%2)*.02),Math.sin(i/12*2*Math.PI)*R];ring.push(100+i);}
  N[1]=[120,0];N[2]=[0,120];N[3]=[-120,0];N[4]=[0,-120];
  const ways=[[10,[...ring.slice(0,7)],{highway:'tertiary',junction:'roundabout'}],[11,[...ring.slice(6),100],{highway:'tertiary',junction:'roundabout'}],
    [1,[1,100],{highway:'secondary'}],[2,[2,103],{highway:'secondary'}],[3,[3,106],{highway:'secondary'}],[4,[109,4],{highway:'secondary',oneway:'yes'}]];
  const g=G.build(osm(N,ways),origin),r=g.rings[0];
  assert.equal(g.rings.length,1);assert.ok(r.loop&&r.circular,'anello chiuso e circolare');assert.ok(Math.abs(r.radius-R)<.6,`raggio ${r.radius}`);assert.equal(r.ccw,true);
  for(const nd of r.nodes)assert.ok(Math.abs(len(sub(nd.p,r.centre))-r.radius)<.01,'nodo sul cerchio');
  for(const e of r.edges)for(const p of e.pts)assert.ok(Math.abs(len(sub(p,r.centre))-r.radius)<.05,'tratto dell’anello sul cerchio');
  const throats=g.junctions.filter(j=>j.ring===r);assert.equal(throats.length,4);
  assert.equal(r.entries.length,3,'la strada in uscita a senso unico non ha dare precedenza');
  for(const p of r.island)assert.ok(len(sub(p,r.centre))<R-r.half,'isola dentro l’anello');
  for(const t of throats){const e=t.arms[0].edge;assert.ok(e.trim[t.arms[0].end]>0);}
});

test('rotatoria ovale: curva chiusa lisciata, non un cerchio',()=>{
  const N={},ring=[];for(let i=0;i<16;i++){N[200+i]=[Math.cos(i/16*2*Math.PI)*40,Math.sin(i/16*2*Math.PI)*15];ring.push(200+i);}
  N[1]=[150,0];const g=G.build(osm(N,[[20,[...ring,200],{highway:'secondary',junction:'roundabout'}],[1,[1,200],{highway:'secondary'}]]),origin),r=g.rings[0];
  assert.ok(r.loop&&!r.circular,'anello chiuso non circolare');assert.ok(r.island.length>10);
  assert.equal(g.junctions.filter(j=>j.ring===r).length,1);
});

test('rete per l’aggancio e mondo 3D dal grafo: strade, incroci, anello, isola, segnaletica',()=>{
  const R=20,N={},ring=[];for(let i=0;i<12;i++){N[100+i]=[Math.cos(i/12*2*Math.PI)*R,Math.sin(i/12*2*Math.PI)*R];ring.push(100+i);}
  N[1]=[150,0];N[3]=[-150,0];
  const g=G.build(osm(N,[[10,[...ring,100],{highway:'tertiary',junction:'roundabout'}],[1,[1,100],{highway:'primary'}],[3,[3,106],{highway:'primary'}]]),origin);
  const net=G.toNetwork(g);assert.equal(net.lines.length,g.edges.length);assert.ok(net.lines.some(l=>l.ring));
  const w=W.build({graph:g,buildings:[]},origin,{buildings:'osm'});
  assert.equal(w.source,'graph');assert.equal(w.rings.length,1);
  assert.ok(w.surfaces.polys.some(p=>p.kind==='asphalt'&&p.holes.length===1),'anello con il buco dell’isola');
  assert.ok(w.surfaces.polys.some(p=>p.kind==='island'));
  assert.ok(w.surfaces.marks.pos.length>0&&w.surfaces.asphalt.pos.length>0);
  const st=W.locate(w,[R,0.5],0);assert.ok(st&&st.s.line.ring,'aggancio sull’anello');
});

test('map matching e tragitto: l’auto gira intorno all’isola sull’anello, mai dentro, e prende la strada giusta fra due parallele',()=>{
  const R=20,N={},ring=[];for(let i=0;i<24;i++){N[100+i]=[Math.cos(i/24*2*Math.PI)*R,Math.sin(i/24*2*Math.PI)*R];ring.push(100+i);}
  N[1]=[300,0];N[2]=[0,300];N[3]=[300,12];N[4]=[0,1000];
  // East arm, north arm; a parallel one-way road 12 m north of the east arm (the other way round), not connected.
  const g=G.build(osm(N,[[10,[...ring,100],{highway:'tertiary',junction:'roundabout'}],[1,[1,100],{highway:'secondary'}],[2,[106,2],{highway:'secondary'}],[5,[3,4],{highway:'residential',oneway:'yes'}]]),origin);
  // Driven: west along the east arm, a quarter round the ring (anticlockwise), north out of it; GPS noise ±3 m, 1 Hz, 9 m/s.
  const v=9,pts=[];for(let x=280;x>=R+1;x-=1)pts.push([x,-1.5]);for(let a=0;a<=Math.PI/2;a+=.02)pts.push([Math.cos(a)*(R-1.5),Math.sin(a)*(R-1.5)]);for(let y=R+1;y<=280;y+=1)pts.push([1.5,y]);
  const cum=[0];for(let i=1;i<pts.length;i++)cum.push(cum[i-1]+len(sub(pts[i],pts[i-1])));
  const where=d=>{let i=cum.findIndex(c=>c>=d);if(i<1)i=1;const f=(d-cum[i-1])/((cum[i]-cum[i-1])||1);return [pts[i-1][0]+(pts[i][0]-pts[i-1][0])*f,pts[i-1][1]+(pts[i][1]-pts[i-1][1])*f];};
  let s=7;const r=()=>{s=Math.imul(s^s>>>15,2246822507)+1013904223>>>0;return (s/4294967296*2-1)*3;};
  const fixes=[],speeds=[],T=Math.floor(cum.at(-1)/v);
  for(let t=0;t<=T;t++){const p=where(t*v),[lon,lat]=ll(p[0]+r(),p[1]+r());fixes.push({t_ms:t*1000,lon,lat,key:'a'});}
  for(let t=0;t<=T*10;t++)speeds.push({t_ms:t*100,kmh:v*3.6});
  const path=D.build({fixes,speeds}),net=G.toNetwork(g),P=(lon,lat)=>B.project(lon,lat,origin);
  const match=W.matchPath(net,g,path,P),route=W.replayRoute(net,g,path,P,match),rg=g.rings[0];
  let prev=null,ringSeen=false;
  for(let ms=2000;ms<=T*1000-2000;ms+=50){
    const q=path.at(ms),x=route.at(q.stretch,q.s);assert.ok(x,`tragitto a ${ms} ms`);
    assert.ok(len(sub(x.p,rg.centre))>rg.islandR+.5,`dentro l’isola a ${ms} ms`);
    assert.ok(Math.abs(x.p[1]-12)>3||x.p[0]<R+5,'mai sulla strada parallela');
    if(len(sub(x.p,rg.centre))<R+4)ringSeen=true;
    if(prev){const step=len(sub(x.p,prev.p));assert.ok(step<v*.05*1.6,`passo ${step.toFixed(2)} m in 50 ms a ${ms}`);const dh=Math.abs(((x.h-prev.h)+540)%360-180);assert.ok(dh<4,`sterzata di ${dh.toFixed(1)}° in 50 ms a ${ms}`);}
    prev=x;
  }
  assert.ok(ringSeen,'passa sull’anello');
});

test('strade OSM: celle lungo il tracciato, domanda, risposta divisa per cella, cache e mancanze',async()=>{
  const track=[[12.9,41.1],[12.91,41.1]],cells=O.cellsAlong(track);assert.ok(cells.length>=3&&cells.every(k=>/^15\/\d+\/\d+$/.test(k)));
  const q=O.query(cells);assert.ok(q.includes('[out:json]')&&q.includes('way["highway"'));
  const box=O.boundsOf(cells[0]),mid=[(box.west+box.east)/2,(box.south+box.north)/2];
  const answer={elements:[{type:'way',id:7,nodes:[1,2],geometry:[{lon:mid[0],lat:mid[1]},{lon:mid[0]+1e-4,lat:mid[1]}],tags:{highway:'residential',name:'Via X',note:'scartato'}},{type:'node',id:1,lon:mid[0],lat:mid[1],tags:{highway:'crossing'}}]};
  const parsed=O.parse(answer);assert.equal(parsed.ways.length,1);assert.equal(parsed.ways[0].tags.note,undefined);assert.equal(parsed.nodes[0].kind,'crossing');
  const store=new Map(),mem={get:async k=>store.get(k),set:async(k,v)=>{store.set(k,v);}};
  let asked=0;const fetch=async()=>{asked++;return {ok:true,json:async()=>answer};};
  const a=await O.load(track,{store:mem,fetch,endpoints:['x'],local:null});assert.equal(a.ways.length,1);assert.equal(a.missing.length,0);assert.ok(asked>=1);
  const before=asked,b=await O.load(track,{store:mem,fetch,endpoints:['x'],local:null});assert.equal(asked,before,'dalla cache');assert.equal(b.ways.length,1);
  const fail=await O.load([[10,45]],{store:mem,fetch:async()=>{throw Error('down');},endpoints:['x']});assert.ok(fail.missing.length>0);assert.equal(fail.ways.length,0);
});

test('strade OSM dal sito (WI-130): prima l’estratto locale, Overpass solo fuori copertura, senza estratto come prima',async()=>{
  const track=[[12.9,41.1],[12.91,41.1]],cells=O.cellsAlong(track),inside=new Set(cells.slice(0,-2));
  const way={id:9,nodes:[1,2],pts:[12.9,41.1,12.901,41.1],tags:{highway:'primary'}};
  const overpassWay={type:'way',id:8,nodes:[3,4],geometry:[{lon:12.91,lat:41.1},{lon:12.911,lat:41.1}],tags:{highway:'residential'}};
  const store=new Map(),mem={get:async k=>store.get(k),set:async(k,v)=>{store.set(k,v);}};
  const calls=[];
  const fetch=async(url,opts)=>{calls.push(url);
    if(url.startsWith('/osm/roads?cells=')){const keys=decodeURIComponent(url.split('=')[1]).split(',');
      return {ok:true,json:async()=>({source:{name:'Provincia di Torino'},cells:Object.fromEntries(keys.filter(k=>inside.has(k)).map(k=>[k,{ways:[way],nodes:[]}])),outside:keys.filter(k=>!inside.has(k))})};}
    return {ok:true,json:async()=>({elements:[overpassWay]})};};
  const r=await O.load(track,{store:mem,fetch,endpoints:['op']});
  assert.deepEqual(r.ways.map(w=>w.id),[8,9]);assert.equal(r.source.name,'Provincia di Torino');assert.equal(r.missing.length,0);
  assert.equal(calls.filter(u=>u==='op').length,1,'una domanda a Overpass per le 2 celle fuori');
  assert.deepEqual([...store.keys()].sort(),cells.slice(-2).sort(),'nella cache del browser solo le celle di Overpass');
  // Every cell covered: Overpass is never asked.
  calls.length=0;cells.forEach(k=>inside.add(k));const all=await O.load(track,{store:null,fetch,endpoints:['op']});
  assert.equal(calls.filter(u=>u==='op').length,0);assert.deepEqual(all.ways.map(w=>w.id),[9]);
  // No extract on the site (404): Overpass as before.
  calls.length=0;const none=await O.load(track,{store:null,fetch:async(u,o)=>u.startsWith('/osm/')?{ok:false,status:404}:fetch(u,o),endpoints:['op']});
  assert.equal(none.source,null);assert.deepEqual(none.ways.map(w=>w.id),[8]);
  // Batches of 64 cells at most.
  const many=[];for(let i=0;i<70;i++)many.push([12.9+i*.012,41.1]);calls.length=0;
  await O.fromSite(O.cellsAlong(many,10),{fetch});assert.ok(calls.every(u=>decodeURIComponent(u.split('=')[1]).split(',').length<=64)&&calls.length>=2);
});

test('acqua: lago e fiume disegnati, niente modelli né alberi sopra',()=>{
  const C=require('../../gui/wave/src/city.js');
  const lib=C.catalog([['house1','house',15,12],['shop1','shop',12,14],['tree1','tree',4,4],['farm1','farm',15,15]].map(([id,kind,w,d])=>({id,kind,size:[w,8,d]})));
  const poly=(pts,props)=>({type:'Feature',properties:props,geometry:{type:'Polygon',coordinates:[[...pts,pts[0]].map(p=>ll(...p))]}});
  const line=(pts,props)=>({type:'Feature',properties:props,geometry:{type:'LineString',coordinates:pts.map(p=>ll(...p))}});
  const lake=[[8,-60],[60,-60],[60,60],[8,60]];
  const features={roads:[line([[0,-150],[0,150]],{class:'minor'})],buildings:[],landcover:[poly([[-80,-100],[80,-100],[80,100],[-80,100]],{class:'grass',subclass:'park'})],
    water:[poly(lake,{class:'lake'})],waterway:[line([[-100,90],[-30,90],[-30,140]],{class:'river'}),line([[-100,0],[-50,0]],{class:'stream',brunnel:'tunnel'})]};
  const w=W.build(features,origin,{buildings:'kit',lib,classify:C.classifyZone,profiles:C.PROFILES});
  assert.equal(w.water.length,1);assert.equal(w.counts.water,2,'il tratto coperto non si disegna');assert.ok(w.streams.pos.length>0);
  assert.ok(w.trees.length>0,'alberi nel parco');
  const inLake=p=>p.x>8&&p.x<60&&p.y>-60&&p.y<60;
  assert.equal([...w.kit,...w.trees].filter(inLake).length,0,'niente nel lago');
  assert.equal([...w.kit,...w.trees].filter(p=>p.y>84&&p.y<96&&p.x<-30&&p.x>-100).length,0,'niente nel fiume');
});
