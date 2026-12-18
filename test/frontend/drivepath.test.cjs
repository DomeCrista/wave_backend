const test=require('node:test');const assert=require('node:assert/strict');
const D=require('../../gui/wave/src/drivepath.js');
const origin={lon:12.87,lat:41.12},kx=Math.PI/180*6378137*Math.cos(origin.lat*Math.PI/180),ky=Math.PI/180*6378137;
const ll=(e,n)=>({lon:origin.lon+e/kx,lat:origin.lat+n/ky});
const en=p=>[(p.lon-origin.lon)*kx,(p.lat-origin.lat)*ky];
// Deterministic noise in [-a, a].
const noise=seed=>{let s=seed>>>0;return a=>{s=Math.imul(s^s>>>15,2246822507)+1013904223>>>0;return (s/4294967296*2-1)*a;};};
// A drive: where(t seconds) -> [e, n], speed(t) -> m/s; fixes at 1 Hz with noise, wheel speed at 10 Hz.
function drive(where,speed,seconds,{gps=4,seed=7,wheel=true,key='a'}={}){
  const r=noise(seed),fixes=[],speeds=[];
  for(let t=0;t<=seconds;t++){const [e,n]=where(t);fixes.push({t_ms:t*1000,...ll(e+r(gps),n+r(gps)),key});}
  if(wheel)for(let t=0;t<=seconds*10;t++)speeds.push({t_ms:t*100,kmh:speed(t/10)*3.6});
  return {fixes,speeds};
}
const wrap=a=>((a%360)+540)%360-180;
const sample=(path,t0,t1,step=50)=>{const out=[];for(let ms=t0;ms<=t1;ms+=step)out.push({ms,p:path.at(ms)});return out;};

// GPS noise: ±2.5 m on each axis, independent at every fix (the real trips show a residual of about 1 m, 2–4 m at the 90th percentile).
test('rettilineo con GPS rumoroso: l’auto avanza sempre, resta in asse e alla velocità delle ruote',()=>{
  const path=D.build(drive(t=>[0,10*t],()=>10,60,{gps:2.5}));
  const pts=sample(path,2000,58000);let prev=null,sum=0;
  for(const {p} of pts){
    const [e,n]=en(p);sum+=Math.abs(e);assert.ok(Math.abs(e)<2,`scarto laterale ${e.toFixed(2)} m`);assert.ok(Math.abs(wrap(p.heading))<5,`direzione ${p.heading}`);
    if(prev){const step=n-prev;assert.ok(step>=-1e-9,'mai indietro');assert.ok(step<10*.05*1.3,`passo ${step.toFixed(3)} m in 50 ms`);}
    prev=n;near10(p.speed);
  }
  assert.ok(sum/pts.length<1,`scarto medio ${(sum/pts.length).toFixed(2)} m (GPS ±4 m)`);
  function near10(v){assert.ok(Math.abs(v-10)<.01,`velocità ${v}`);}
});

test('fermo al semaforo: il GPS che balla non muove l’auto',()=>{
  // 20 s of driving, 20 s standing at n=200, 20 s of driving.
  const where=t=>[0,t<20?10*t:t<40?200:200+10*(t-40)],speed=t=>t<20||t>=40?10:0;
  const path=D.build(drive(where,speed,60,{gps:3}));
  const still=sample(path,21000,39000,100).map(({p})=>en(p));
  for(const q of still){assert.ok(Math.hypot(q[0]-still[0][0],q[1]-still[0][1])<1e-6,'posizione ferma');}
  assert.ok(Math.abs(still[0][1]-200)<2.5,`fermo a ${still[0][1].toFixed(2)} m invece di 200`);
});

test('rotatoria (raggio 25 m): l’auto gira liscia sul cerchio',()=>{
  const R=25,w=8/R,where=t=>[R*Math.sin(w*t),R-R*Math.cos(w*t)];
  const path=D.build(drive(where,()=>8,40,{gps:3,seed:11}));
  let prev=null;
  for(const {p} of sample(path,3000,37000)){
    const [e,n]=en(p),r=Math.hypot(e,n-R);assert.ok(Math.abs(r-R)<2.5,`raggio ${r.toFixed(2)}`);
    if(prev!==null){const dh=Math.abs(wrap(p.heading-prev));assert.ok(dh<2,`salto di direzione ${dh.toFixed(2)}° in 50 ms`);}
    prev=p.heading;
  }
});

test('un fix sbagliato di 60 m non sposta il percorso',()=>{
  const d=drive(t=>[0,10*t],()=>10,40,{gps:2});d.fixes[20]={...d.fixes[20],...ll(60,200)};
  for(const {p} of sample(path(d),15000,25000,100)){const [e]=en(p);assert.ok(Math.abs(e)<1.5,`scarto ${e.toFixed(2)} m vicino al fix sbagliato`);}
  function path(x){return D.build(x);}
});

test('buco breve in marcia (fix persi per 6 s, in curva): colmato senza salti',()=>{
  const R=60,w=12/R,d=drive(t=>[R*Math.sin(w*t),R-R*Math.cos(w*t)],()=>12,30,{gps:1.5});
  d.fixes=d.fixes.filter(f=>f.t_ms<12000||f.t_ms>17000);
  const path=D.build(d);assert.equal(path.stretches.length,1);
  let prev=null;
  for(const {p} of sample(path,8000,22000)){const [e,n]=en(p),r=Math.hypot(e,n-R);assert.ok(Math.abs(r-R)<4,`raggio ${r.toFixed(2)} nel buco`);
    if(prev){assert.ok(Math.hypot(e-prev[0],n-prev[1])<12*.05*1.4,'nessun salto');}prev=[e,n];}
});

test('buchi lunghi, salti impossibili e cambi di segmento: tratti separati, niente pose nel buco',()=>{
  const a=drive(t=>[0,10*t],()=>10,20),b=drive(t=>[0,10*t+500],()=>10,20,{seed:3});
  const shifted={fixes:[...a.fixes,...b.fixes.map(f=>({...f,t_ms:f.t_ms+60000}))],speeds:[...a.speeds,...b.speeds.map(s=>({...s,t_ms:s.t_ms+60000}))]};
  const path=D.build(shifted);
  assert.equal(path.stretches.length,2);assert.equal(path.at(40000),null,'nel buco');assert.ok(path.at(65000)&&path.at(10000));
  const far={fixes:[...a.fixes,...a.fixes.map(f=>({...f,t_ms:f.t_ms+22000,...ll(5000,0)}))],speeds:a.speeds};
  assert.equal(D.build(far).stretches.length,2,'5 km in 2 s: non è lo stesso tratto');
  const seg=D.build({fixes:[...a.fixes.slice(0,10),...a.fixes.slice(10).map(f=>({...f,key:'b'}))],speeds:a.speeds});
  assert.equal(seg.stretches.length,2,'nuovo segmento');
});

test('senza velocità delle ruote: avanza col GPS e da fermo non scivola',()=>{
  const where=t=>[0,t<20?10*t:200],path=D.build(drive(where,()=>0,40,{gps:.5,wheel:false}));
  const [,n10]=en(path.at(10000)),[,n15]=en(path.at(15000));assert.ok(n15-n10>40&&n15-n10<60,`avanzati ${n15-n10} m in 5 s`);
  const s1=en(path.at(28000)),s2=en(path.at(38000));assert.ok(Math.hypot(s2[0]-s1[0],s2[1]-s1[1])<.05,'fermo');
});

test('dalle righe del replay: un fix per istante e una velocità per istante',()=>{
  const g=(t,n)=>({t_ms:t,...(({lon,lat})=>({longitude:lon,latitude:lat}))(ll(0,n))});
  const rows=[{boot_id:1,segment_key:'s',gps:g(0,0),signals:[{signal:1,t_ms:0,value:36}]},{boot_id:1,segment_key:'s',gps:g(0,0),signals:[{signal:1,t_ms:0,value:36}]},
    {boot_id:1,segment_key:'s',gps:g(1000,10),signals:[{signal:1,t_ms:1000,value:36},{signal:7,t_ms:1000,value:3}]},{boot_id:1,segment_key:'s',gps:g(2000,20),signals:[]}];
  const {fixes,speeds}=D.fromRows(rows);assert.equal(fixes.length,3);assert.equal(speeds.length,2);
  const path=D.build(rows);assert.ok(path&&Math.abs(path.at(1000).speed-10)<.01);
  assert.equal(D.build([]),null);
});

// The scene's side (GUI-055): the replay clock and WaveWorld.follower, simulated at 60 frames a second with the replay cursor read 10 times a
// second (as trips.js does), on a synthetic road network.
const B=require('../../gui/wave/src/buildings.js');globalThis.WaveBuildings=B;
globalThis.WaveRoadPlan=require('../../gui/wave/src/roadplan.js');
const C=require('../../gui/wave/src/city.js');const W=require('../../gui/wave/src/world.js');
const road=(cls,pts,props={})=>({type:'Feature',properties:{class:cls,...props},geometry:{type:'LineString',coordinates:pts.map(([e,n])=>{const p=ll(e,n);return [p.lon,p.lat];})}});
function scene(path,world,t0,t1,{seekAt=null}={}){
  const clock=D.clock(),follow=W.follower(),frames=[],jitter=noise(13);let cursor=null,offset=0;
  for(let now=t0;now<=t1;now+=1000/60){
    // The cursor as trips.js sends it: its position when read, stamped by the scene's clock up to a frame later.
    if(seekAt!==null&&now>=seekAt&&!offset){offset=20000;cursor=null;}
    if(cursor===null||now-cursor.at>=100)cursor={ms:now+offset,playing:true,rate:1,at:now+jitter(8)+8};
    const rc=clock.step(cursor,now,1/60),P=path.at(rc.ms);if(!P)continue;
    const r=follow.step(world,{...P,p:en(P)},{dt:1/60,jump:rc.jump,now});frames.push({...r,jump:rc.jump,ms:rc.ms});
  }
  return frames;
}
const steps=frames=>frames.slice(1).map((f,i)=>{const p=frames[i],d=[f.e-p.e,f.n-p.n],h=p.h*Math.PI/180;return {len:Math.hypot(...d),along:d[0]*Math.sin(h)+d[1]*Math.cos(h),dh:Math.abs(wrap(f.h-p.h)),jump:f.jump};});

test('scena: sulla strada, nella corsia, a ogni fotogramma un passo avanti uguale',()=>{
  const world=W.build({roads:[road('minor',[[0,-300],[0,400]])],buildings:[]},origin,{buildings:'osm'});
  const path=D.build(drive(t=>[0,-250+10*t],()=>10,50,{gps:2.5,seed:5}));
  const frames=scene(path,world,8000,45000);
  assert.ok(frames.every(f=>f.snapped),'sempre sulla strada');
  for(const f of frames)assert.ok(Math.abs(f.e-2.9/2)<.05&&Math.abs(wrap(f.h))<.5,`fuori corsia: e=${f.e.toFixed(2)} h=${f.h.toFixed(2)}`);
  const s=steps(frames),dt=1/60;
  // The speed shown follows the fit of the GPS within a few per cent; what the eye sees, a jerk from one frame to the next, stays under 2% (the curve is sampled every metre).
  s.forEach((x,i)=>{assert.ok(x.along>=-1e-6,'mai indietro');assert.ok(Math.abs(x.len-10*dt)<10*dt*.08,`passo ${x.len.toFixed(4)} m invece di ${(10*dt).toFixed(4)}`);
    if(i)assert.ok(Math.abs(x.len-s[i-1].len)<10*dt*.02,`strappo: ${s[i-1].len.toFixed(4)} → ${x.len.toFixed(4)} m`);});
});

test('scena: svolta a destra all’incrocio, cambio di strada sfumato senza salti',()=>{
  const world=W.build({roads:[road('minor',[[0,-300],[0,300]]),road('minor',[[0,100],[300,100]])],buildings:[]},origin,{buildings:'osm'});
  // North at 8 m/s, a right turn of radius 10 m at the junction (0,100), then east.
  const R=10,v=8,straight=(100-R+200)/v,arc=Math.PI/2*R/v;
  const where=t=>t<straight?[0,-200+v*t]:t<straight+arc?(a=>[R-R*Math.cos(a),100-R+R*Math.sin(a)])((t-straight)*v/R):[R+v*(t-straight-arc),100];
  const path=D.build(drive(where,()=>v,60,{gps:2,seed:9}));
  const frames=scene(path,world,3000,55000),s=steps(frames);
  assert.ok(frames.some(f=>f.event&&f.event.startsWith('road')),'cambio di strada riconosciuto');
  const end=frames.at(-1);assert.ok(end.snapped&&Math.abs(wrap(end.h-90))<1,`alla fine verso est sulla traversa: h=${end.h.toFixed(1)}`);
  for(const x of s){assert.ok(x.along>-1e-3,'mai indietro');assert.ok(x.len<v/60*2.5,`salto di ${x.len.toFixed(3)} m in un fotogramma`);assert.ok(x.dh<2.5,`girata di ${x.dh.toFixed(2)}° in un fotogramma`);}
});

test('scena: un salto del cursore (ricerca) riposiziona subito, il resto no',()=>{
  const world=W.build({roads:[road('minor',[[0,-300],[0,700]])],buildings:[]},origin,{buildings:'osm'});
  const path=D.build(drive(t=>[0,-250+10*t],()=>10,80,{gps:2,seed:4}));
  const frames=scene(path,world,3000,30000,{seekAt:10000}),s=steps(frames);
  const jumps=s.filter(x=>x.jump);assert.equal(jumps.length,1,'una sola ricerca');assert.ok(jumps[0].len>150,'riposizionata subito');
  assert.ok(s.filter(x=>!x.jump).every(x=>x.len<10/60*1.5),'nessun altro salto');
  const clock=D.clock(),paused={ms:5000,playing:false,rate:1,at:0};
  assert.deepEqual([clock.step(paused,0,0).ms,clock.step(paused,500,.5).ms],[5000,5000],'in pausa resta al cursore');
});
