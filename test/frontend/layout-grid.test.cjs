'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {normalize,settle,moveItem,resizeItem,cellAt,signature,COLS,MAX_ROWS,VERSION}=require('../../gui/wave/src/layout-grid.js');

const catalog=[{id:'a',x:0,y:0,w:12,h:2},{id:'b',x:0,y:2,w:6,h:3,minW:4,minH:2},{id:'c',x:6,y:2,w:6,h:3}];
const overlap=items=>items.some((p,i)=>items.some((q,j)=>i<j&&p.x<q.x+q.w&&q.x<p.x+p.w&&p.y<q.y+q.h&&q.y<p.y+p.h));
const at=(items,id)=>items.find(i=>i.id===id);

test('no saved layout, wrong version or corrupt data use the catalog defaults',()=>{
  const fresh=normalize(null,catalog);
  assert.deepEqual(at(fresh.items,'c'),{id:'c',x:6,y:2,w:6,h:3});assert.deepEqual(fresh.hidden,[]);
  assert.equal(signature(normalize({version:VERSION+1,items:[]},catalog).items),signature(fresh.items));
  assert.equal(signature(normalize({version:VERSION,items:'x'},catalog).items),signature(fresh.items));
});
test('saved layout keeps sizes, drops unknown ids and duplicates, and clamps bad values',()=>{
  const n=normalize({version:VERSION,items:[{id:'b',x:9,y:0,w:6,h:999},{id:'b',x:0,y:0,w:4,h:2},{id:'zzz',x:0,y:0,w:1,h:1},{id:'a',x:'x',y:9,w:1,h:0.5}],hidden:['c','c','nope']},catalog);
  assert.deepEqual(at(n.items,'b'),{id:'b',x:6,y:0,w:6,h:MAX_ROWS});
  assert.equal(at(n.items,'a').x,0);assert.equal(at(n.items,'a').w,2);assert.equal(at(n.items,'a').h,2);
  assert.deepEqual(n.hidden,['c']);assert.equal(at(n.items,'c'),undefined);assert.equal(overlap(n.items),false);
});
test('a section added to the catalog after saving appears at the bottom; hidden ones stay hidden',()=>{
  const n=normalize({version:VERSION,items:[{id:'a',x:0,y:0,w:12,h:2}],hidden:['b']},catalog);
  assert.deepEqual(n.hidden,['b']);assert.equal(at(n.items,'c').y,2);
});
test('sections marked off start hidden, also when added after a layout was saved',()=>{
  const cat=[...catalog,{id:'d',x:0,y:5,w:3,h:2,off:true}];
  const fresh=normalize(null,cat);assert.deepEqual(fresh.hidden,['d']);assert.equal(at(fresh.items,'d'),undefined);
  const saved=normalize({version:VERSION,items:[{id:'a',x:0,y:0,w:12,h:2}],hidden:[]},cat);assert.ok(saved.hidden.includes('d'));assert.equal(at(saved.items,'d'),undefined);
});
test('settling removes vertical holes, never overlaps, and is stable',()=>{
  const once=settle([{id:'a',x:0,y:5,w:6,h:2},{id:'b',x:3,y:6,w:6,h:2},{id:'c',x:9,y:20,w:3,h:1}]);
  assert.equal(at(once,'a').y,0);assert.equal(at(once,'b').y,2);assert.equal(at(once,'c').y,0);
  assert.equal(overlap(once),false);assert.equal(signature(settle(once)),signature(once));
});
test('moving onto a neighbour takes its place and pushes it down, within the columns',()=>{
  const {items}=normalize(null,catalog);
  const moved=moveItem(items,'c',0,0);
  assert.deepEqual([at(moved,'c').x,at(moved,'c').y],[0,0]);assert.equal(at(moved,'a').y,3);assert.equal(overlap(moved),false);
  assert.equal(at(moveItem(items,'c',50,-4),'c').x,COLS-6);
});
test('moving down past a neighbour swaps them',()=>{
  const {items}=normalize(null,catalog);
  const moved=moveItem(items,'a',0,3);
  assert.equal(at(moved,'b').y,0);assert.equal(at(moved,'a').y,3);
});
test('resizing respects minimums, the right edge and the height limit, and pushes neighbours',()=>{
  const {items}=normalize(null,catalog),limit=catalog[1];
  assert.equal(at(resizeItem(items,'b',1,1,limit),'b').w,4);assert.equal(at(resizeItem(items,'b',1,1,limit),'b').h,2);
  assert.equal(at(resizeItem(items,'c',12,3,{}),'c').w,6);
  assert.equal(at(resizeItem(items,'b',6,999,limit),'b').h,MAX_ROWS);
  const wide=resizeItem(items,'b',8,3,limit);assert.equal(at(wide,'b').w,8);assert.equal(overlap(wide),false);assert.equal(at(wide,'c').y,5);
});
test('pointer coordinates map to cells and stay inside the columns',()=>{
  const size={width:1220,gap:20,row:48};
  assert.deepEqual(cellAt(0,0,size),{col:0,row:0});
  assert.deepEqual(cellAt(1219,136,size),{col:11,row:2});
  assert.deepEqual(cellAt(-50,-50,size),{col:0,row:0});
  assert.equal(cellAt(5000,0,size).col,11);
});
test('resizing from the left edge moves the origin and keeps the right edge',()=>{
  const items=[{id:'a',x:4,y:0,w:4,h:3}],after=resizeItem(items,'a',6,3,{minW:2,minH:2},2,0)[0];
  assert.deepEqual([after.x,after.w],[2,6]);
});
