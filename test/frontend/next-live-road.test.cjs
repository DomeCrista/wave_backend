'use strict';
// Strada della Live per la scena del Replay (GUI-082): curvatura, arco, linee, avanzamento. Funzioni pure di next/live-road.js.
const test=require('node:test');
const assert=require('node:assert/strict');
const R=require('../../gui/wave/src/next/live-road.js');

const near=(a,b,eps=1e-6)=>assert.ok(Math.abs(a-b)<=eps,`${a} ≠ ${b}`);

test('curvatura: dalle linee della telecamera (media), positiva verso sinistra',()=>{
  near(R.curvature({lanes:{left:{distance:1.7,curvature:.004},right:{distance:-1.8,curvature:.002}},steerDeg:-200,speedKmh:50}),.003);
  near(R.curvature({lanes:{left:{distance:1.7,curvature:-.01},right:null}}),-.01);
});
test('curvatura: senza linee dallo sterzo, solo in movimento, mai sotto il raggio minimo',()=>{
  const k=R.curvature({steerDeg:90,speedKmh:30});
  near(k,Math.tan(90/R.STEER_RATIO*Math.PI/180)/R.WHEELBASE_M);assert.ok(k>0,'sterzo a sinistra = curva a sinistra');
  assert.equal(R.curvature({steerDeg:400,speedKmh:0}),0,'da fermi il volante girato non fa una curva');
  assert.equal(R.curvature({steerDeg:400,speedKmh:R.STEER_MIN_KMH-1}),0);
  near(R.curvature({steerDeg:540,speedKmh:20}),1/R.MIN_RADIUS_M);near(R.curvature({steerDeg:-540,speedKmh:20}),-1/R.MIN_RADIUS_M);
  assert.equal(R.curvature({}),0);
});
test('arco: dritto senza curvatura; a sinistra va verso ovest e la direzione diminuisce',()=>{
  assert.deepEqual(R.arc(10,0,5),{e:0,n:15,h:0});
  const p=R.arc(10,.01,0);assert.ok(p.e<0&&p.h<0&&p.n>9.9&&p.n<10);
  const q=R.arc(10,-.01,0);assert.ok(q.e>0&&q.h>0);
  near(R.arc(0,.05,7).n,7);near(R.arc(0,.05,7).e,0);
});
test('linee: distanza più angolo davanti, ferme dietro l’auto',()=>{
  near(R.lineAt({distance:1.7,heading:0},30),1.7);
  near(R.lineAt({distance:1.7,heading:1},10),1.7+Math.tan(Math.PI/180)*10);
  near(R.lineAt({distance:1.7,heading:5},-10),1.7);
});
test('strada: avanza con la velocità, la curvatura scorre, le linee seguono la strada',()=>{
  const r=R.create();
  r.set({speedKmh:36,lanes:{left:{distance:1.7,type:2,valid:true,curvature:.01,heading:0},right:null},steerDeg:0});
  r.advance(1);const st=r.state();
  near(st.s,10);assert.ok(st.k>0&&st.k<.01,'la curvatura non salta');
  near(r.path.pose(0,st.s).n,10);near(r.path.pose(0,st.s).e,0);assert.equal(r.path.at().s,10);
  for(let i=0;i<20;i++)r.advance(.5);near(r.state().k,.01,1e-4);
  const s=r.state().s,lines=r.lanes.draw(0,new Float64Array([s,s+10,s+20,s+80]));
  assert.equal(lines.length,1);assert.equal(lines[0].type[1],2);assert.equal(lines[0].lka[1],1);assert.equal(lines[0].a[3],0,'oltre 60 m non si disegna');
  r.set({speedKmh:0});assert.equal(r.lanes.draw(0,new Float64Array([0])).length,0);
});
