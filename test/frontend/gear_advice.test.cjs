const {test}=require('node:test');
const assert=require('node:assert/strict');
const M=require('../../backend/static/live-model.js');
test('marcia consigliata dedotta da giri e velocità',()=>{
 assert.deepEqual(M.gearAdvice(3,3000,60),{gear:3,advised:4,arrow:'up'});
 assert.deepEqual(M.gearAdvice(4,1000,50),{gear:4,advised:3,arrow:'down'});
 assert.deepEqual(M.gearAdvice(3,2000,50),{gear:3,advised:3,arrow:null});
 assert.equal(M.gearAdvice(6,4000,120).arrow,null);
 assert.equal(M.gearAdvice(1,900,15).arrow,null);
 assert.equal(M.gearAdvice(3,1000,5).arrow,null);
 assert.deepEqual(M.gearAdvice(0,3000,60),{gear:null,advised:null,arrow:null});
 assert.deepEqual(M.gearAdvice(3,null,60),{gear:3,advised:3,arrow:null});
});
