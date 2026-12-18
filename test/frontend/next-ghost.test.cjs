'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const g=require('../../gui/wave/src/next/ghost.js');

const M_LAT=1/111320;   // gradi di latitudine per metro
// traccia diritta verso nord a velocità costante (m/s), un fix al secondo, partenza dopo `delay` secondi
const line=(speed,seconds,{delay=0,lat0=41,lon=16}={})=>{
  const pts=[];for(let s=0;s<=seconds;s++)pts.push([(delay+s)*1000,lat0+speed*s*M_LAT,lon,Math.round(speed*s),s===0?1:0]);return g.fromPoints(pts);
};
const fixes=(speed,seconds,{delay=0,key='a'}={})=>{const out=[];for(let s=0;s<=seconds;s++)out.push({t_ms:(delay+s)*1000,latitude:41+speed*s*M_LAT,longitude:16,segment_key:key,boot_id:'1'});return out;};

test('a track keeps rising times, drops garbage and always starts a line',()=>{
  const t=g.fromPoints([[0,41,16,0,0],[1000,41.0001,16,11,0],[1000,41.5,16,999,0],[500,41.5,16,999,0],[2000,null,16,20,0],['x',1,1,1,1],[3000,41.0003,16,33,1]]);
  assert.deepEqual(t.t,[0,1000,3000]);
  assert.deepEqual(t.brk,[1,0,1]);
  assert.equal(t.total,33);
  assert.equal(g.fromBody({}).n,0);
  assert.equal(g.fromBody(null).total,0);
});

test('the distance of the open trip follows the backend rule: straight along the fixes, a receiver jump adds nothing and starts a line',()=>{
  const own=g.fromFixes(fixes(10,100));
  assert.equal(own.n,101);
  assert.ok(Math.abs(own.total-1000)<3,`1 km at 10 m/s, got ${own.total}`);
  const jump=fixes(10,6);jump.splice(3,0,{t_ms:2500,latitude:41.1,longitude:16,segment_key:'a',boot_id:'1'});
  const j=g.fromFixes(jump);
  assert.ok(j.total<100,'the 11 km jump is not distance');
  assert.equal(j.brk.filter(Boolean).length,3,'the start, the jump and the return from it');
  const gap=g.fromFixes([...fixes(10,5),...fixes(10,5,{delay:40}).map(f=>({...f,latitude:f.latitude+50*10*M_LAT}))]);
  assert.ok(gap.total>400,'the straight line across a recording gap counts as driven');
  assert.equal(gap.brk.filter(Boolean).length,2);
  assert.equal(g.fromFixes([]).n,0);
});

test('position is interpolated in time, waits at the start and stays at the arrival',()=>{
  const t=line(10,60,{delay:5});
  assert.equal(g.at(t,0).state,'waiting');
  assert.equal(g.at(t,0).d,0);
  assert.equal(g.at(t,5000).d,0);
  const mid=g.at(t,35500);
  assert.equal(mid.state,'moving');
  assert.ok(Math.abs(mid.d-305)<1);
  assert.ok(Math.abs((mid.lat-41)/M_LAT-305)<1);
  const end=g.at(t,999999);
  assert.deepEqual([end.state,end.d],['arrived',600]);
  assert.equal(g.at(null,0),null);
});

test('inside a short hole the car keeps moving, after a long hole or a jump it waits',()=>{
  const t=g.fromPoints([[0,41,16,0,1],[10000,41+100*M_LAT,16,100,1],[60000,41+200*M_LAT,16,200,1],[61000,41.5,16,5000,1]]);
  assert.ok(Math.abs(g.at(t,5000).d-50)<1e-6,'a tunnel of 10 s');
  assert.equal(g.at(t,30000).d,100,'50 s without data: stays where it was');
  assert.equal(g.at(t,60500).d,200,'an impossible jump is not driven');
});

test('heading is the direction of travel, null when standing',()=>{
  const north=line(10,30);
  assert.ok(Math.abs(g.heading(north,10000)-0)<1);
  const east=g.fromPoints([[0,41,16,0,1],[10000,41,16+100/(111320*Math.cos(41*Math.PI/180)),100,0],[20000,41,16+200/(111320*Math.cos(41*Math.PI/180)),200,0]]);
  assert.ok(Math.abs(g.heading(east,10000)-90)<1);
  assert.equal(g.heading(line(0,30),10000),null);
});

test('progress and the time a track reaches a point',()=>{
  const t=line(10,100);
  assert.equal(g.progressAt(t,-5),0);
  assert.equal(g.progressAt(t,50000),0.5);
  assert.equal(g.progressAt(t,500000),1);
  assert.equal(g.timeAtProgress(t,0.25),25000);
  assert.equal(g.timeAtProgress(t,1),100000);
  assert.equal(g.progressAt(g.fromPoints([[0,41,16,0,1],[1000,41,16,0,0]]),500),null,'a track that did not move has no road');
  // fermo a un semaforo: si prende il primo istante in cui il punto è raggiunto
  const stop=g.fromPoints([[0,41,16,0,1],[10000,41,16,100,0],[40000,41,16,100,0],[50000,41,16,200,0]]);
  assert.equal(g.timeAtProgress(stop,0.5),10000);
  assert.equal(g.timeAtProgress(stop,0.75),45000);
});

test('the gap is measured at the same fraction of the route: positive = behind, negative = ahead',()=>{
  const ghost=line(10,100);                 // 1 km in 100 s
  const slow=g.fromFixes(fixes(8,125));     // 1 km in 125 s
  assert.equal(g.gap(slow,ghost,0).gap,0,'at the start both are at the start');
  const half=g.gap(slow,ghost,62500);       // 500 m for the slow car at 62.5 s, the ghost was there at 50 s
  assert.ok(Math.abs(half.gap-12500)<30,`got ${half.gap}`);
  assert.ok(Math.abs(half.p-0.5)<0.01);
  const end=g.gap(slow,ghost,200000);
  assert.ok(Math.abs(end.gap-(200000-100000))<30,'after the arrival the gap keeps growing: you are still late');
  const fast=g.fromFixes(fixes(12.5,80));   // 1 km in 80 s
  assert.ok(Math.abs(g.gap(fast,ghost,40000).gap+10000)<30,'ahead of the ghost by 10 s halfway');
  assert.equal(g.gap(g.fromFixes(fixes(10,50,{delay:20})),ghost,10000),null,'no fix yet, no comparison');
  assert.equal(g.gap(null,ghost,0),null);
});

test('routes that differ in length a little still arrive together',()=>{
  const ghost=line(10,100);                 // 1000 m
  const longer=g.fromFixes(fixes(10.5,100));// 1050 m in the same time (noisier GPS)
  assert.ok(Math.abs(g.gap(longer,ghost,100000).gap)<30);
});

test('the gap is formatted with sign and h:mm:ss over an hour',()=>{
  assert.equal(g.formatGap(42000),'+0:42');
  assert.equal(g.formatGap(-15000),'−0:15');
  assert.equal(g.formatGap(400),'0:00');
  assert.equal(g.formatGap(-754000),'−12:34');
  assert.equal(g.formatGap(3725000),'+1:02:05');
  assert.equal(g.mmss(61000),'1:01');
  assert.equal(g.gapWord(5000),'dietro');
  assert.equal(g.gapWord(-5000),'avanti');
  assert.equal(g.gapWord(0),'alla pari');
});

test('the ghost is the fastest by default, the thriftiest or a chosen trip; a missing one is null',()=>{
  const data={items:[{trip_id:3},{trip_id:2},{trip_id:1}],fastest_id:2,thriftiest_id:3};
  assert.equal(g.pick(data,'fast'),2);
  assert.equal(g.pick(data,'eco'),3);
  assert.equal(g.pick(data,'manual',1),1);
  assert.equal(g.pick(data,'manual',9),null);
  assert.equal(g.pick({...data,thriftiest_id:null},'eco'),null);
  assert.equal(g.pick({items:[],fastest_id:null},'fast'),null);
  assert.equal(g.pick(null,'fast'),null);
});

test('the final summary compares time and estimated consumption',()=>{
  const s=g.summary({curMs:1270000,ghostMs:1100000,curFuel:6.3,ghostFuel:6.0});
  assert.equal(s.timeText,'2:50 più lento');
  assert.equal(s.fuelPct,5);
  assert.equal(s.fuelText,'5% in più');
  const better=g.summary({curMs:1000000,ghostMs:1100000,curFuel:5.4,ghostFuel:6.0});
  assert.equal(better.timeText,'1:40 più veloce');
  assert.equal(better.fuelText,'10% in meno');
  assert.equal(g.summary({curMs:1000000,ghostMs:1000400,curFuel:6,ghostFuel:6}).timeText,'stesso tempo');
  assert.equal(g.summary({curMs:1000000,ghostMs:1000400,curFuel:6,ghostFuel:6}).fuelText,'stesso consumo');
  const none=g.summary({curMs:1000000,ghostMs:null,curFuel:null,ghostFuel:6});
  assert.deepEqual([none.timeText,none.fuelText,none.fuelDiff],['—','—',null]);
});

test('the ghost track is drawn in lines, broken where the GPS was',()=>{
  const t=g.fromPoints([[0,41,16,0,1],[1000,41.0001,16,11,0],[2000,41.0002,16,22,0],[9000,41.001,16,100,1],[10000,41.0011,16,111,0],[20000,41.5,16,111,1]]);
  assert.deepEqual(g.lines(t).map(l=>l.length),[3,2],'a line of one point is not drawn');
});
