'use strict';
// Griglia dinamica di Next (GUI-068, ADR-0137): funzioni pure di next/grid.js e passi dei grafici.
const test=require('node:test');
const assert=require('node:assert/strict');
const grid=require('../../gui/wave/src/next/grid.js');
const charts=require('../../gui/wave/src/next/charts.js');

const STEP=71,COLS=16;
/** Scheda finta: altezza fissa (o funzione della larghezza) per ogni larghezza ammessa. */
function card(type,lo,ideal,max,h,flex=0){
  const m={type,lo,ideal,max,h:{}};
  for(let w=lo;w<=COLS;w++){const v=typeof h==='function'?h(w):h;m.h[w]={min:v-flex,pref:v,max:v+flex};}
  return m;
}
const PAGE={
  hero:card('full',16,16,16,480),fuel:card('tile',2,3,4,w=>w<4?150:130),park:card('tile',4,4,4,130),month:card('tile',3,3,4,150),maint:card('tile',3,3,4,150),
  dist:card('tile',3,3,4,130),time:card('tile',2,3,4,130),trip:card('list',5,6,8,140),list:card('list',4,5,10,250,60),gnss:card('stat',4,4,5,140),
  batt:card('kv',5,5,7,300),chart:card('chart',5,5,13,w=>120+w*18,60),map:card('map',5,7,16,320,220)};
const boxes=bands=>{
  const out=[];let y=0;
  for(const b of bands){let x=0;for(const c of b.cols){let yy=y;c.ids.forEach((id,k)=>{out.push({id,x,y:yy,w:c.w,h:c.hs[k]});yy+=c.hs[k];});x+=c.w;}y+=b.H;}
  return out;
};
const overlap=(a,b)=>a.x<b.x+b.w&&b.x<a.x+a.w&&a.y<b.y+b.h&&b.y<a.y+a.h;

test('file piene: every band is exactly as wide as the page and all its columns end together (no holes)',()=>{
  const order=Object.keys(PAGE),r=grid.fill(order,PAGE,COLS,STEP);
  assert.deepEqual([...r.bands.flatMap(b=>b.cols.flatMap(c=>c.ids))].sort(),[...order].sort(),'each card once');
  for(const b of r.bands){
    assert.equal(b.cols.reduce((a,c)=>a+c.w,0),COLS);
    for(const c of b.cols)assert.equal(c.hs.reduce((a,v)=>a+v,0),b.H);
  }
});

test('file piene: no card is narrower than its content or shorter than its minimum',()=>{
  const r=grid.fill(Object.keys(PAGE),PAGE,COLS,STEP);
  for(const b of r.bands)for(const c of b.cols)c.ids.forEach((id,k)=>{
    assert.ok(c.w>=PAGE[id].lo,`${id} width`);assert.ok(c.hs[k]>=PAGE[id].h[c.w].min,`${id} height`);});
});

test('file piene: stacked tiles side by side share the same row heights',()=>{
  const tiles=Object.fromEntries(['a','b','c','d','e','f','g','h'].map((k,i)=>[k,card('tile',3,4,4,i%3?130:160)]));
  const r=grid.fill(Object.keys(tiles),tiles,COLS,STEP);
  for(const b of r.bands)if(b.cols.length>1&&b.cols.every(c=>c.ids.length===b.cols[0].ids.length))for(const c of b.cols)assert.deepEqual(c.hs,b.cols[0].hs);
});

test('file piene: a card moves at most 3 places, and never when the user chose the order',()=>{
  const order=Object.keys(PAGE),r=grid.fill(order,PAGE,COLS,STEP);
  r.order.forEach((id,i)=>assert.ok(Math.abs(i-order.indexOf(id))<=3,id));
  assert.deepEqual(grid.fill(order,PAGE,COLS,STEP,true).order,order);
  assert.deepEqual(grid.fill(order,PAGE,COLS,STEP,true).bands.flatMap(b=>b.seq),order);
});

test('file piene: same input, same page',()=>{
  const a=grid.fill(Object.keys(PAGE),PAGE,COLS,STEP),b=grid.fill(Object.keys(PAGE),PAGE,COLS,STEP);
  assert.deepEqual(boxes(a.bands),boxes(b.bands));
});

test('spread: extra height goes to what uses it (charts) and never below the minimum',()=>{
  const hs=grid.spread(['tile','chart'],[{min:130,pref:130,max:130},{min:100,pref:200,max:260}],500);
  assert.equal(hs[0]+hs[1],500);assert.ok(hs[0]>=130&&hs[1]>hs[0]*1.5);
});

test('posizione libera: passing from the bands keeps every card, in half cells × rows, without overlaps',()=>{
  const free=grid.toFree(grid.fill(Object.keys(PAGE),PAGE,COLS,STEP).bands);
  assert.equal(free.length,Object.keys(PAGE).length);
  for(const i of free){for(const k of ['x','y','w','h'])assert.ok(Number.isInteger(i[k]),`${i.id}.${k}`);assert.ok(i.w>=2&&i.h>=4&&i.x+i.w<=COLS);}
  free.forEach((a,i)=>free.slice(i+1).forEach(b=>assert.ok(!overlap(a,b),`${a.id}/${b.id}`)));
});

test('posizione libera: layouts saved in half cells become rows; same shape, no overlaps, never under the minimum',()=>{
  const old=[];for(let k=0;k<30;k++)old.push({id:`a${k}`,x:0,y:k*2,w:2,h:2},{id:`b${k}`,x:2,y:k*2,w:2,h:2});
  for(let step=30;step<=140;step+=.7){
    const now=grid.toRows(old,step);
    for(let k=0;k<30;k++){
      const a=now[2*k],b=now[2*k+1];
      assert.deepEqual([a.y,a.h],[b.y,b.h],`${step}: aligned cards stay aligned`);assert.ok(a.h>=4,`${step}: ${a.h}`);
      if(k)assert.equal(a.y,now[2*k-2].y+now[2*k-2].h,`${step}: touching cards still touch`);
      if(step>=48)assert.ok(Math.abs(a.h*24-2*step)<=24,`${step}: about the same height`);
    }
  }
});

test('posizione libera: a 1×1 card keeps its exact cell and the holes stay',()=>{
  const items=[{id:'a',x:0,y:0,w:2,h:2},{id:'b',x:10,y:8,w:2,h:2}],r=grid.resolve(items.map(i=>({...i})),'b');
  assert.deepEqual(r,items);
  assert.deepEqual(grid.resolve(r.map(i=>({...i}))),items,'a second pass changes nothing');
});

test('posizione libera: the dropped card keeps its place and only the covered cards move down',()=>{
  const r=grid.resolve([{id:'a',x:0,y:0,w:4,h:2},{id:'b',x:0,y:2,w:4,h:2},{id:'far',x:8,y:0,w:4,h:2},{id:'new',x:2,y:1,w:4,h:2}],'new');
  const by=Object.fromEntries(r.map(i=>[i.id,i]));
  assert.deepEqual([by.new.x,by.new.y],[2,1]);
  assert.deepEqual([by.far.x,by.far.y],[8,0],'not covered, not moved');
  assert.equal(by.a.y,3);assert.ok(by.b.y>=by.a.y+by.a.h);
  r.forEach((a,i)=>r.slice(i+1).forEach(b=>assert.ok(!overlap(a,b))));
});

test('posizione libera: a new card takes the first free place',()=>{
  assert.deepEqual(grid.slot([{x:0,y:0,w:6,h:2},{x:8,y:0,w:8,h:2}],2,2,COLS),{x:6,y:0});
  assert.deepEqual(grid.slot([{x:0,y:0,w:16,h:3}],4,2,COLS),{x:0,y:3});
});

test('charts: labels and ticks follow the real size of the chart',()=>{
  assert.equal(charts.labelEvery(24,320),6);
  assert.equal(charts.labelEvery(24,900),2);
  assert.equal(charts.labelEvery(5,900),1);
  assert.deepEqual([charts.ticksFor(90),charts.ticksFor(130),charts.ticksFor(200),charts.ticksFor(200,5)],[2,3,4,5]);
});
