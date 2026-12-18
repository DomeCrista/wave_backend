const test=require('node:test');const assert=require('node:assert/strict');
const B=require('../../gui/wave/src/buildings.js');globalThis.WaveBuildings=B;
globalThis.WaveRoadPlan=require('../../gui/wave/src/roadplan.js');
const C=require('../../gui/wave/src/city.js');
const W=require('../../gui/wave/src/world.js');
const near=(a,b,e=1e-6)=>assert.ok(Math.abs(a-b)<e,`${a} ≉ ${b}`);
const origin={lon:12.9,lat:41.1},m=B.metersPerDegree(origin.lat);
const at=(e,n)=>[origin.lon+e/m.east,origin.lat+n/m.north];
const road=(cls,pts,props={})=>({type:'Feature',properties:{class:cls,...props},geometry:{type:'LineString',coordinates:pts.map(([e,n])=>at(e,n))}});
const box=(e,n,w,d,props={},id)=>({id,type:'Feature',properties:props,geometry:{type:'Polygon',coordinates:[[at(e,n),at(e+w,n),at(e+w,n+d),at(e,n+d),at(e,n)]]}});
const ring=(ce,cn,r,n=24)=>road('tertiary',Array.from({length:n+1},(_,i)=>{const a=i/n*Math.PI*2;return [ce+Math.cos(a)*r,cn+Math.sin(a)*r];}),{oneway:1});
const lib=C.catalog([['house1','house',15,12],['shop1','shop',12,14],['tower1','tower',20,18],['factory1','factory',30,25],['tank1','tank',8,8],['tree1','tree',4,4],['gas1','gas',30,25],['supermarket_a','civic',30,20],['kiosk1','kiosk',5,4],['farm1','farm',15,15],['park1','park',10,10]].map(([id,kind,w,d])=>({id,kind,size:[w,8,d]})));
const opts=mode=>({buildings:mode,lib,classify:C.classifyZone,profiles:C.PROFILES});
// Distance from a point to the centre line of a road given in metres.
const distTo=(p,pts)=>{let best=Infinity;for(let i=0;i+1<pts.length;i++){const [a,b]=[pts[i],pts[i+1]],d=[b[0]-a[0],b[1]-a[1]],l2=d[0]*d[0]+d[1]*d[1],t=Math.max(0,Math.min(1,((p[0]-a[0])*d[0]+(p[1]-a[1])*d[1])/l2));best=Math.min(best,Math.hypot(p[0]-a[0]-d[0]*t,p[1]-a[1]-d[1]*t));}return best;};
const MAIN=[[0,-300],[0,300]],SIDE=[[0,40],[200,40]];
const town=()=>{const b=[];let id=1;for(let n=-280;n<=280;n+=24)for(const e of [-40,-26,14,28])if(Math.abs(n-40)>14||e<0)b.push(box(e,n,10,10,{render_height:12},id++));return b;};

test('strade: larghezza per classe e senso unico, gallerie escluse',()=>{
  const net=W.roadNetwork([road('minor',MAIN),road('primary',[[50,0],[50,100]],{oneway:1}),road('secondary',[[80,0],[80,100]],{brunnel:'tunnel'}),road('path',[[90,0],[90,50]])],origin);
  const by=c=>net.lines.find(l=>l.cls===c);
  near(by('minor').half,2*2.9/2+.1);assert.equal(by('minor').centre,false,'via urbana senza mezzeria');
  near(by('primary').half,2*3.4/2+.4);assert.equal(by('primary').separators,true);assert.equal(by('primary').centre,false);
  assert.equal(by('secondary'),undefined,'la galleria non si disegna');assert.equal(by('path'),undefined);
});

test('mondo: edifici della mappa sulla carreggiata scartati, gli altri tenuti; nessun modello del kit su strade e marciapiedi',()=>{
  const roads=[road('secondary',MAIN),road('minor',SIDE)],buildings=[...town(),box(-2,100,4,8,{},999)];
  for(const mode of ['misto','osm','kit']){
    const w=W.build({roads,buildings},origin,opts(mode));
    assert.equal(w.counts.dropped,1,'quello a cavallo della strada');
    // Only the dome (RADIUS_M around the car) is built: the town's houses within it, less the one on the road.
    const inDome=town().filter(f=>f.geometry.coordinates[0].some(([lon,lat])=>Math.hypot((lon-origin.lon)*m.east,(lat-origin.lat)*m.north)<W.RADIUS_M+10)).length;
    assert.equal(w.buildings.length,mode==='kit'?0:inDome);
    if(mode==='osm')assert.equal(w.kit.length,0);
    for(const p of [...w.kit,...w.trees]){
      const a=lib.byId[p.id],f=[Math.sin(p.yaw),-Math.cos(p.yaw)],l=[-f[1],f[0]];
      // Corners and edge midpoints of the lot (w along the road, d across, street side = f): all beyond carriageway and pavement.
      const pts=[];for(const u of [-.5,0,.5])for(const v of [-.5,0,.5])pts.push([p.x+l[0]*u*a.w+f[0]*v*a.d,p.y+l[1]*u*a.w+f[1]*v*a.d]);
      for(const [line,axis] of [[w.net.lines.find(l=>l.cls==='secondary'),MAIN],[w.net.lines.find(l=>l.cls==='minor'),SIDE]]){
        if(p.id.startsWith('tree')){assert.ok(distTo([p.x,p.y],axis)>line.half,`${mode}: albero sulla strada`);continue;}
        for(const q of pts)assert.ok(distTo(q,axis)>=line.half+line.pavement-1e-6,`${mode}: ${p.id} a ${distTo(q,axis).toFixed(1)} m dall'asse`);
      }
    }
    if(mode!=='osm')assert.ok(w.kit.length>0,`${mode}: modelli lungo le strade`);
  }
  // Mixed: the kit stays 6 m from the map's buildings (no house in someone's front garden).
  const w=W.build({roads,buildings},origin,opts('misto'));
  const prints=w.buildings.map(b=>b.outer);
  for(const p of w.kit)for(const o of prints){const c=o.reduce((s,q)=>[s[0]+q[0]/o.length,s[1]+q[1]/o.length],[0,0]);assert.ok(Math.hypot(p.x-c[0],p.y-c[1])>8,'kit sopra un edificio reale');}
});

test('mondo: segnaletica interrotta all\'incrocio, marciapiedi in città, la strada a senso unico ha i separatori',()=>{
  const w=W.build({roads:[road('secondary',MAIN),road('minor',SIDE)],buildings:town()},origin,opts('osm'));
  const main=w.net.lines.find(l=>l.cls==='secondary');assert.equal(main.centre,true);assert.ok(main.pavement>0,'marciapiede in città');
  // Marking vertices: none inside the side road's carriageway (x > 0 near n = 40), the centre line is there elsewhere.
  const pos=w.surfaces.marks.pos,pts=[];for(let i=0;i<pos.length;i+=3)pts.push([pos[i],-pos[i+2]]);
  const side=w.net.lines.find(l=>l.cls==='minor');
  assert.ok(!pts.some(p=>p[0]>.5&&p[0]<main.half&&Math.abs(p[1]-40)<side.half-.6),'linea dentro la bocca dell\'incrocio');
  assert.ok(pts.some(p=>Math.abs(p[0])<.2&&p[1]>100),'mezzeria lungo la strada');
  const country=W.build({roads:[road('secondary',MAIN)],buildings:[]},origin,opts('osm'));
  assert.equal(country.net.lines[0].pavement,0,'fuori città niente marciapiede');
});

test('mondo: rotatoria con isola e alberi; edifici e modelli fuori dall\'anello',()=>{
  const w=W.build({roads:[road('secondary',[[0,-200],[0,100]]),ring(0,115,15),road('secondary',[[0,130],[0,300]]),road('minor',[[15,115],[150,115]])],buildings:town()},origin,opts('misto'));
  assert.equal(w.rings.length,1);near(w.rings[0].radius,15,.5);near(w.rings[0].island,15-3.6-.3,.5);
  assert.ok(w.net.lines.some(l=>l.ring),'anello marcato');
  const isle=w.trees.filter(t=>Math.hypot(t.x,t.y-115)<w.rings[0].island);assert.ok(isle.length>0&&isle.every(t=>t.y0===.15),'alberi sull\'isola');
  for(const p of w.kit)assert.ok(Math.hypot(p.x,p.y-115)>15+3.6+2,'niente lotti sull\'anello');
  assert.ok(w.surfaces.islands.pos.length>0);
});

test('auto sulla strada: aggancio con la direzione, avanzamento lungo la strada e la rotatoria, corsia dalle linee della telecamera',()=>{
  const w=W.build({roads:[road('secondary',[[0,-200],[0,100]]),ring(0,115,15),road('secondary',[[0,130],[0,300]]),road('primary',[[40,-200],[40,200]],{oneway:1})],buildings:[]},origin,opts('osm'));
  let st=W.locate(w,[3,0],0);assert.ok(st);near(st.q[0],0,1e-6);assert.equal(st.forward,true);
  assert.equal(W.locate(w,[120,0],0),null,'lontano da ogni strada: nessun aggancio');
  // One-way going north: heading south does not match it.
  assert.equal(W.locate(w,[41,0],180)?.s.line.cls??null,null);assert.equal(W.locate(w,[41,0],0).s.line.cls,'primary');
  assert.equal(W.locate(w,[3,0],null),null);
  // 80 m north along the road, then onto the roundabout (anticlockwise) and round it.
  let s2=W.advance(w,st,80);near(s2.q[1],80,1e-6);
  s2=W.advance(w,s2,40);const r=Math.hypot(s2.q[0],s2.q[1]-115);near(r,15,1);assert.ok(s2.s.line.ring);
  const back=W.advance(w,W.advance(w,st,50),-50);near(back.q[1],0,1e-6);
  // At a fork the preferred way is the one the GPS course points to; without preference, the straightest.
  near(W.heading(w,st),0,1e-6);
  const re=W.relocate(w,st);near(re.q[1],st.q[1],1e-6);assert.equal(re.forward,st.forward);
  // Lane: two-way, left line 1.8 m away -> 1.8 m right of the centre; one-way, rightmost lane; nothing known -> middle of the lane.
  let p=W.pose(st,{left:1.8,right:-1.7});near(p.e,1.8);near(p.heading,0);
  p=W.pose(st,{});near(p.e,st.s.line.lane/2);
  const one=W.locate(w,[41,0],0);p=W.pose(one,{left:1.7});const L=one.s.line;near(p.e,40+L.carriage/2-L.lane+1.7);
  p=W.pose(one,{right:-1.6});near(p.e,40+L.carriage/2-L.lane-1.6+L.lane);
  assert.equal(W.pose(null),null);
  const ahead=W.ahead(w,st);assert.ok(ahead.ring>90&&ahead.ring<110,`rotatoria a ${ahead.ring} m`);
});

test('feeder del mondo: mappa propria a zoom fisso, solo se richiesto, una lettura alla volta, di nuovo dopo 50 m o se non c\'erano strade',async()=>{
  let t=0,reads=0,features=[road('minor',MAIN)];const jumps=[];
  const fake={jumpTo:o=>jumps.push(o),once:(ev,cb)=>{if(ev==='idle')setTimeout(cb,0);},querySourceFeatures:(_,{sourceLayer})=>{if(sourceLayer==='transportation')reads++;return sourceLayer==='transportation'?features:[];}};
  const feed=W.createFeeder({now:()=>t,makeMap:async()=>fake}),calls=[];
  let st={wanted:true,roads:0};const car={worldState:()=>st,setWorldFeatures:(f,o)=>{calls.push(o);st={...st,roads:f.roads.length};}};
  const geo=n=>({lon:origin.lon,lat:origin.lat+n/m.north,heading:0});
  const settle=()=>new Promise(r=>setTimeout(r,5));
  assert.equal(feed({worldState:()=>({wanted:false})},null,geo(0)),false,'ambiente non «Dalla mappa»');
  assert.equal(feed(car,null,null),false);
  assert.equal(feed(car,null,geo(0)),true);assert.equal(feed(car,null,geo(0)),false,'lettura in corso');
  await settle();assert.equal(calls.length,1);assert.equal(jumps[0].zoom,15,'zoom fisso, tile più dettagliati');
  t=3000;assert.equal(feed(car,null,geo(30)),false,'meno di 50 m');
  t=6000;assert.equal(feed(car,null,geo(60)),true,'oltre 50 m');await settle();assert.equal(calls.length,2);
  features=[];st={...st,roads:0};t=9000;assert.equal(feed(car,null,geo(70)),true,'nessuna strada alla lettura prima: riprova');await settle();
  t=9500;assert.equal(feed(car,null,geo(70)),false,'non più di una ogni 2 s');
  const broken=W.createFeeder({now:()=>t,makeMap:async()=>{throw Error('offline');}});t=20000;assert.equal(broken(car,null,geo(0)),true);await settle();
  assert.equal(broken(car,null,geo(0)),false,'dopo un errore aspetta 2 s');t=23000;assert.equal(broken(car,null,geo(0)),true,'poi riprova');
});

test('impostazioni: ambiente «Dalla mappa» ed edifici misti di default',()=>{
  const {normalizeSettings,DEFAULT_QUALITY,QUALITY}=require('../../gui/wave/src/car208.js');
  assert.equal(DEFAULT_QUALITY.scenery,'mappa');assert.equal(DEFAULT_QUALITY.edifici,'misto');
  assert.deepEqual(Object.keys(QUALITY.edifici),['misto','osm','kit']);
  for(const v of ['osm','kit'])assert.equal(normalizeSettings({edifici:v}).edifici,v);
  assert.equal(normalizeSettings({edifici:'tutti'}).edifici,'misto');
  assert.equal(normalizeSettings({scenery:'auto'}).scenery,'auto');
});

test('incrocio: il ramo lo sceglie la rotta GPS, senza rotta il più dritto',()=>{
  const w=W.build({roads:[road('secondary',[[0,0],[0,50],[0,200]]),road('secondary',[[0,50],[100,150]])],buildings:[]},origin,opts('osm'));
  const st=W.locate(w,[0,5],0),east=[Math.sin(45*Math.PI/180),Math.cos(45*Math.PI/180)];
  const straight=W.advance(w,st,90);near(straight.q[0],0,1e-6);
  const turned=W.advance(w,st,90,d=>Math.acos(Math.max(-1,Math.min(1,d[0]*east[0]+d[1]*east[1]))));
  assert.ok(turned.q[0]>20&&Math.abs(turned.q[0]-(turned.q[1]-50))<1e-6,`sul ramo verso nord-est: ${turned.q}`);
});
