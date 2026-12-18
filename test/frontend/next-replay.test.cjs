'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const rm=require('../../gui/wave/src/next/replay-model.js');
const rl=require('../../gui/wave/src/next/replay-lanes.js');
const path=require('../../gui/wave/src/drivepath.js');

const row=(t,speed,extra={})=>({t_ms:t,boot_id:'1',segment_key:'a',signals:[{signal:1,value:speed,t_ms:t},{signal:2,value:speed===null?null:900+speed*30,t_ms:t}],...extra});
const series=(fn,n)=>{const t=[],v=[];for(let k=0;k<n;k++){t.push(k*1000);v.push(fn(k));}return {t,v};};

test('series come out sorted and deduplicated, with the recording gaps and no value across them',()=>{
  const rows=[row(3000,30),row(0,0),row(1000,10),row(2000,20),row(2000,20),row(20000,50)];
  const c=rm.collect(rows,30000);
  assert.deepEqual(c.series.speed.t,[0,1000,2000,3000,20000]);
  assert.deepEqual(c.gaps,[[3000,20000],[20000,30000]]);
  assert.deepEqual(rm.collect(rows.slice(0,5),3000).gaps,[],'the part of a very long trip that was not loaded is not a recording gap');
  assert.equal(rm.valueAt(c.series.speed,1500),15);
  assert.equal(rm.valueAt(c.series.speed,9000),null,'nothing is read inside a gap');
  assert.equal(rm.valueAt(c.series.speed,19000),null);
  assert.equal(rm.valueAt({t:[0,1000],v:[2,3]},900,{step:true}),2,'a gear does not move between samples');
  assert.equal(rm.valueAt({t:[0,1000],v:[2,null]},500),2);
  assert.equal(rm.valueAt({t:[0,1000],v:[null,4]},500),null,'a missing value stays missing');
});
test('the profile leaves the gaps empty and the odometer does not count them',()=>{
  const s={t:[0,1000,2000,60000,61000],v:[36,36,36,36,36]},p=rm.profile(s,0,61000,61);
  assert.ok(p[0]===36&&p[30]===null&&p[60]===36);
  const d=rm.odometer(s);
  assert.ok(Math.abs(d(2000)-.02)<1e-9);assert.ok(Math.abs(d(61000)-.03)<1e-9);assert.ok(Math.abs(d(500)-.005)<1e-9);
});
test('stops need time standing without a hole in the data',()=>{
  const s=series(k=>k<10?40:k<40?0:40,60);
  assert.deepEqual(rm.stops(s),[{from:10000,to:39000}]);
  assert.deepEqual(rm.stops({t:[0,1000,50000,51000],v:[0,0,0,0]}),[],'a gap is not a stop');
});
test('maneuvers take their place on the trip clock; the ones without a clock stay out',()=>{
  const list=rm.maneuvers([{id:2,type:3,severity:2,timeline:{start_ms:9000,end_ms:11000}},{id:1,type:1,severity:3,timeline:{start_ms:4000,end_ms:6000},components:[{type:1,peak:-4.2},{type:3,peak:9}]},{id:3,type:1,timeline:null}],60000);
  assert.deepEqual(list.map(m=>m.id),[1,2]);assert.equal(list[0].peak,4.2);
  const a=rm.around(list,5000);assert.equal(a.now.id,1);assert.equal(a.next.id,2);assert.equal(a.prev,null);
  const b=rm.around(list,8000);assert.equal(b.now,null);assert.equal(b.prev.id,1);assert.equal(b.next.id,2);
  assert.equal(rm.leadIn(list[0]),1000,'a maneuver is shown from three seconds before');
});
test('highlights: the top of each kind, in time order, with honest gaps and only the strongest lane changes',()=>{
  const sp=series(k=>k<100?60:k<200?0:k===400?112:70,900),rpm={t:sp.t,v:sp.v.map(v=>800+v*30)};
  const mans=rm.maneuvers([{id:1,type:1,severity:2,timeline:{start_ms:300000,end_ms:302000},peaks:{max_decel:3.4},components:[{type:1,peak:-3.4}]},{id:2,type:1,severity:3,timeline:{start_ms:500000,end_ms:502000},peaks:{max_decel:6.1},components:[{type:1,peak:-6.1}]}],900000);
  const changes=Array.from({length:9},(_,k)=>({t:210000+k*10000,from:209000,to:213000,dir:k%2?'left':'right',speed:10+k}));
  const h=rm.highlights({series:{speed:sp,rpm},mans,changes,gaps:[[600000,640000],[0,4000]],duration:900000});
  const ids=h.map(x=>x.id);
  assert.ok(h.every((x,i)=>!i||x.t>=h[i-1].t));
  assert.equal(h.find(x=>x.id==='vmax').detail,'112 km/h');assert.equal(h.find(x=>x.id==='vmax').t,400000);
  assert.equal(h.find(x=>x.id==='man-1').ref,2);assert.equal(h.find(x=>x.id==='man-1').detail,'forte, 6,1 m/s²');
  assert.equal(h.filter(x=>x.kind==='lane').length,6);
  assert.equal(h.find(x=>x.kind==='stop').detail,'1 min 39 s');
  assert.ok(ids.includes('run'));assert.equal(h.filter(x=>x.kind==='gap').length,1,'a gap at the start is not a moment');
  assert.deepEqual(rm.highlights({series:{speed:{t:[],v:[]},rpm:{t:[],v:[]}}}),[]);
});
test('only-the-moments playback jumps from one clip to the next and ends after the last',()=>{
  const clips=rm.reel([{t:10000,from:10000,to:12000},{t:14000,from:14000,to:15000},{t:60000,from:60000,to:61000},{t:5000,from:5000,to:90000,clip:false}],100000);
  assert.deepEqual(clips,[{from:7000,to:18500},{from:57000,to:64500}]);
  assert.deepEqual(rm.reelStep(clips,0),{ms:7000,jump:true,done:false});
  assert.deepEqual(rm.reelStep(clips,9000),{ms:9000,jump:false,done:false});
  assert.equal(rm.reelStep(clips,20000).ms,57000);assert.ok(rm.reelStep(clips,70000).done);assert.ok(rm.reelStep([],5).done);
});
test('clock and durations',()=>{
  assert.equal(rm.mmss(0),'0:00');assert.equal(rm.mmss(125999),'2:05');assert.equal(rm.mmss(3725000),'1:02:05');
  assert.equal(rm.wallClock({basis:'utc',origin_us:'1700000000000000'},1500),1700000001500);
  assert.equal(rm.wallClock({basis:'monotonic',origin_us:'5'},1500),null);
  assert.equal(rm.spoken(45000),'45 s');assert.equal(rm.spoken(130000),'2 min 10 s');assert.equal(rm.spoken(14*60000),'14 min');assert.equal(rm.spoken(65*60000),'1 h 5 min');
});

// ---- corsie ----------------------------------------------------------------------------------------------------------------------------------
const v=(can_id,signal_name,value,t_ms,quality=1)=>({can_id,signal_name,value,t_ms,quality});
const cam=(t,left,right,{lt=2,rt=1,lka=1}={})=>({t_ms:t,vehicle:[
  ...(left===null?[v(1067,'DISTANCE_TO_LEFT_LINE',8.16,t,3)]:[v(1067,'DISTANCE_TO_LEFT_LINE',left,t),v(1067,'LEFT_LINE_TYPE',lt,t),v(1067,'LEFT_LINE_VALIDITY_LKA',lka,t)]),
  ...(right===null?[]:[v(1099,'DISTANCE_TO_RIGHT_LINE',right,t),v(1099,'RIGHT_LINE_TYPE',rt,t),v(1099,'RIGHT_LINE_VALIDITY_LKA',lka,t)])]});
// 72 km/h dritto: 20 m ogni secondo
const straight=n=>rl.fromSpeed(series(()=>72,n));

test('camera observations: one per line and instant, the no-data code and stale values are not lines',()=>{
  const o=rl.observations([cam(1000,1.6,-1.9),cam(2000,null,-1.8),{t_ms:3000,vehicle:[v(1067,'DISTANCE_TO_LEFT_LINE',1.5,3000,2)]},{t_ms:4000,vehicle:[v(1067,'DISTANCE_TO_LEFT_LINE',8.16,4000),v(1035,'SECONDARY_LEFT_LINE_DISTANCE',5.1,4000)]}]);
  assert.deepEqual(o.map(x=>[x.t,x.side,x.x,x.outer]),[[1000,'left',1.6,false],[1000,'right',-1.9,false],[2000,'right',-1.8,false],[4000,'left',5.1,true]]);
  assert.equal(o[0].type,2);assert.equal(o[0].lka,true);
});
test('a line keeps its identity along the road and changes kind where the camera saw it change',()=>{
  const rows=Array.from({length:20},(_,k)=>cam(k*1000,1.7,-1.8,{lt:k<10?2:1})),m=rl.build(rl.observations(rows),straight(30));
  assert.equal(m.lines.length,2);
  const left=m.lines.find(l=>l.pts[0].x>0);
  assert.equal(rl.at(left,100).type,2);assert.equal(rl.at(left,300).type,1);assert.equal(rl.at(left,189).type,2);assert.equal(rl.at(left,191).type,1);
  assert.equal(rl.at(left,380+10),null,'beyond the last observation there is no line');
  assert.ok(rl.at(left,382).a<1,'the end fades');
  assert.equal(m.changes.length,0);
  const q=m.now(5000);assert.ok(Math.abs(q.width-3.5)<1e-6);assert.ok(Math.abs(q.offset-.05)<1e-6);assert.ok(Math.abs(q.left.gap-(1.7-.8525))<1e-6);assert.equal(q.left.name,'Tratteggiata');
});
test('lane change: the line crossed is the same line, seen first on the left and then on the right',()=>{
  // da t=10 a t=14 l'auto va di 3,5 m a sinistra; la telecamera scambia i ruoli quando la linea passa sotto l'auto
  const rows=[];
  for(let k=0;k<30;k++){const y=k<10?0:k>14?3.5:(k-10)/4*3.5,l0=1.75-y,r0=-1.75-y;rows.push(l0>=0?cam(k*1000,l0,r0):cam(k*1000,l0+3.5,l0,{lt:1,rt:2}));}
  const m=rl.build(rl.observations(rows),straight(40));
  assert.equal(m.changes.length,1);assert.equal(m.changes[0].dir,'left');assert.ok(Math.abs(m.changes[0].t-12000)<900,String(m.changes[0].t));
  const crossed=m.lines.find(l=>l.pts[0].x>0&&l.pts[l.pts.length-1].x<0);
  assert.ok(crossed,'one line spans the whole change');assert.ok(crossed.pts.length>=26);
  // nessun salto: in un metro la linea si sposta di pochi centimetri
  let last=null;for(let s=0;s<560;s++){const q=rl.at(crossed,s);if(last!==null)assert.ok(Math.abs(q.x-last)<.12,`${s}: ${q.x-last}`);last=q.x;}
  const slow=rl.build(rl.observations(rows),rl.fromSpeed(series(()=>8,40)));assert.equal(slow.changes.length,0,'a parking manoeuvre is not a lane change');
});
test('one line only: the other is an estimate from the width measured nearby, never from a nominal one',()=>{
  const rows=Array.from({length:30},(_,k)=>cam(k*1000,k>=12&&k<15?null:1.6,-1.6)),m=rl.build(rl.observations(rows),straight(40));
  const q=m.now(13500);
  assert.equal(q.left.src,'est');assert.ok(Math.abs(q.left.x-1.6)<.02);assert.equal(q.left.name,null);assert.equal(q.width,null,'an estimated lane has no measured width');assert.equal(q.offset,null);
  assert.equal(m.now(5000).left.src,'measured');
  const alone=rl.build(rl.observations(Array.from({length:30},(_,k)=>cam(k*1000,1.6,null))),straight(40));
  assert.equal(alone.now(5000).right,null,'no width ever measured: nothing is invented');
  const far=rl.build(rl.observations(Array.from({length:30},(_,k)=>cam(k*1000,1.6,k<4?-1.6:null))),straight(40));
  assert.equal(far.now(3000).right.src,'measured');assert.equal(far.now(6000).right.src,'est');assert.equal(far.now(25000).right,null,'a width measured 400 m earlier is no longer valid');
});
test('a short dropout is bridged and marked as held; untyped lines are not drawn',()=>{
  const rows=Array.from({length:20},(_,k)=>k===9?{t_ms:9000,vehicle:[]}:cam(k*1000,1.7,-1.7)),m=rl.build(rl.observations(rows),straight(30));
  const left=m.lines.find(l=>l.pts[0].x>0);
  assert.equal(rl.at(left,180).src,'held');assert.equal(rl.at(left,100).src,'measured');
  const none=rl.build(rl.observations(Array.from({length:20},(_,k)=>cam(k*1000,1.7,-1.7,{lt:0}))),straight(30));
  const grid=Array.from({length:60},(_,k)=>100+k);
  assert.deepEqual(none.draw(0,grid).filter(l=>!l.est).map(l=>l.x[0]<0),[true]);
  assert.equal(m.draw(0,grid).length,2);
});
test('without GPS the road follows the bends the camera saw; with it, the recorded track',()=>{
  const bend=rl.fromSpeed(series(()=>36,60),Array.from({length:60},(_,k)=>({t:k*1000,k:.01})));
  const p=bend.pose(0,100);assert.ok(Math.abs(p.h+1)<.02,'100 m at 1/100 m to the left: one radian, counter-clockwise');assert.ok(p.e<0);
  const rows=Array.from({length:60},(_,k)=>({t_ms:k*1000,boot_id:'1',segment_key:'a',gps:{t_ms:k*1000,latitude:41.1+k*10/111320,longitude:12.8},signals:[{signal:1,value:36,t_ms:k*1000}]}));
  const track=path.build(rows),r=rl.fromTrack(track),q=r.at(30000),a=r.pose(q.i,q.s),b=r.pose(q.i,q.s+10);
  assert.ok(Math.abs(q.s-300)<2);assert.ok(Math.abs(b.n-a.n-10)<.2&&Math.abs(b.e-a.e)<.2);assert.ok(Math.abs(rm.yawRate(track,30000))<.02);
  assert.equal(r.at(999999),null);
});

test('loading panel: bytes in short words, estimated total, speed of the last 2 s and time left (GUI-073)',()=>{
  assert.equal(rm.bytes(820),'820 B');assert.equal(rm.bytes(8400),'8,4 kB');assert.equal(rm.bytes(850000),'850 kB');assert.equal(rm.bytes(3.2e6),'3,2 MB');assert.equal(rm.bytes(12e6),'12 MB');assert.equal(rm.bytes(NaN),'—');
  const net={bytes:1.1e6,routeBytes:1e6,hist:[[1000,.1e6],[2000,1.1e6]]};
  assert.deepEqual(rm.transfer(net,.25,2100),{done:'1,1 MB',total:'4,1 MB',rate:'1,0 MB/s',waiting:false,eta:'circa 3 s'});
  // fermo da più di 1,5 s: niente velocità inventata, il server sta preparando
  assert.deepEqual(rm.transfer(net,.25,4000),{done:'1,1 MB',total:'4,1 MB',rate:null,waiting:true,eta:null});
  // sotto il 5 % il totale non si stima; senza byte non si aspetta nulla
  assert.equal(rm.transfer(net,.02,2100).total,null);
  assert.deepEqual(rm.transfer({bytes:0,routeBytes:0,hist:[]},0,0),{done:'0 B',total:null,rate:null,waiting:false,eta:null});
  assert.equal(rm.transfer({bytes:5e6,routeBytes:5e6,hist:[[0,0],[1000,1e5]]},.5,1000).eta,'circa 50 s');assert.equal(rm.transfer({bytes:5e6,routeBytes:5e6,hist:[[0,0],[1000,3e4]]},.5,1000).eta,'circa 3 min');
});

test('summary loading: many requests together, percent, exact total from the lengths, parts in order (GUI-074)',()=>{
  const order=['overview','detail','trends','ai'];
  const reqs=[{part:'overview',length:40000,bytes:40000,ended:true,ok:true},{part:'detail',length:20000,bytes:10000,ended:false},{part:'trends',length:null,bytes:0,ended:false},{part:'ai',length:1000,bytes:1000,ended:true,ok:false}];
  const st=rm.requests(reqs,order,[[0,0],[1000,51000]],1000);
  assert.equal(st.pct,(1+.5+0+1)/4);
  assert.equal(st.total,null,'una richiesta senza lunghezza: niente totale');
  assert.equal(st.done,'51 kB');assert.equal(st.rate,'51 kB/s');
  assert.deepEqual(st.parts.map(p=>[p.key,p.state,p.bytes]),[['overview','ok',40000],['detail','run',10000],['trends','run',0],['ai','off',1000]]);
  reqs[2].length=60000;
  const st2=rm.requests(reqs,order,[[0,0],[1000,51000]],1000);
  assert.equal(st2.total,'121 kB');assert.equal(st2.eta,'circa 2 s');
  assert.equal(st2.pct,51000/121000,'con il totale noto la percentuale segue i byte');
  assert.equal(rm.requests([],order,[],0).pct,null);
  assert.equal(rm.requests([{part:'x',length:null,bytes:0,ended:false}],order,[],5000).waiting,true);
});

test('instant fuel: L/100 km from walking pace up, L/h below, nothing without an estimate (GUI-076)', () => {
  const live = require('node:fs').readFileSync(require('node:path').join(__dirname, '../../backend/static/live.js'), 'utf8');
  assert.equal(rm.MIN_L100_KMH, Number(/MIN_L100_SPEED_KMH=(\d+)/.exec(live)[1]), 'same threshold as the classic Live');
  assert.deepEqual(rm.instantFuel(3, 50), {value: 6, unit: 'L/100 km'});
  assert.deepEqual(rm.instantFuel(0.8, 2), {value: 0.8, unit: 'L/h'});
  assert.deepEqual(rm.instantFuel(0.8, null), {value: 0.8, unit: 'L/h'});
  assert.equal(rm.instantFuel(0.8, 2, true), null);
  assert.equal(rm.instantFuel(0.8, null, true), null);
  assert.deepEqual(rm.instantFuel(3, 50, true), {value: 6, unit: 'L/100 km'});
  assert.equal(rm.instantFuel(null, 50), null);
  assert.equal(rm.instantFuel(-1, 50), null);
});

test('fuel at the cursor: the latest estimate up to 2 s old, never one from the future', () => {
  const rows = [{t_ms: 0, fuel_rate_lh: 1}, {t_ms: 1000, fuel_rate_lh: null}, {t_ms: 2000, fuel_rate_lh: 2.5}, {t_ms: 6000, fuel_rate_lh: 4}];
  assert.equal(rm.fuelAt(rows, 1500), 1);
  assert.equal(rm.fuelAt(rows, 3900), 2.5);
  assert.equal(rm.fuelAt(rows, 4500), null, 'older than 2 s');
  assert.equal(rm.fuelAt(rows, -10), null);
  assert.equal(rm.fuelAt([], 0), null);
});
