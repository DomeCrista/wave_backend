'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {normalize,moveTo,flip,VERSION}=require('../../gui/wave/src/tile-board.js');

const ids=['a','b','c','d'],defaults=['a','b','c'];

test('no saved layout falls back to the defaults, ignoring ids that left the catalog',()=>{
  assert.deepEqual(normalize(null,ids,defaults),{order:['a','b','c'],wide:[],plain:[]});
  assert.deepEqual(normalize(null,['a','c'],defaults).order,['a','c']);
});
test('saved layout keeps its order, drops unknown ids and duplicates, and options only for shown tiles',()=>{
  const saved={version:VERSION,order:['d','x','a','d'],wide:['a','b'],plain:['d','zzz']};
  assert.deepEqual(normalize(saved,ids,defaults),{order:['d','a'],wide:['a'],plain:['d']});
});
test('an empty saved layout is respected (every tile removed); a wrong version is ignored',()=>{
  assert.deepEqual(normalize({version:VERSION,order:[]},ids,defaults).order,[]);
  assert.deepEqual(normalize({version:99,order:['d']},ids,defaults).order,['a','b','c']);
  assert.deepEqual(normalize('garbage',ids,defaults).order,['a','b','c']);
});
test('moveTo reorders without mutating and clamps to the ends',()=>{
  const order=['a','b','c'];
  assert.deepEqual(moveTo(order,'a',2),['b','c','a']);
  assert.deepEqual(moveTo(order,'c',-5),['c','a','b']);
  assert.deepEqual(moveTo(order,'b',99),['a','c','b']);
  assert.deepEqual(moveTo(order,'zz',0),['a','b','c']);
  assert.deepEqual(order,['a','b','c']);
});
test('flip adds once and removes',()=>{
  assert.deepEqual(flip(['a'],'a',true),['a']);
  assert.deepEqual(flip(['a'],'b',true),['a','b']);
  assert.deepEqual(flip(['a','b'],'a',false),['b']);
});
