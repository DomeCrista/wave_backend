const {test}=require('node:test');
const assert=require('node:assert/strict');
const M=require('../../backend/static/live-model.js');
test('frames sent only on change stay valid while the ESP is online; the age is still reported',()=>{
  const m={quality:1,value:5,age_ms:8000,retained:true};
  const online=M.quality(m,3000,true);
  assert.equal(online.fresh,true);assert.equal(online.age,11000);assert.equal(online.value,5);
  const offline=M.quality(m,3000,false);
  assert.equal(offline.fresh,false);assert.match(offline.label,/ESP offline/);
});
test('always-sent IDs keep the 2 second staleness rule',()=>{
  const m={quality:1,value:5,age_ms:1500};
  assert.equal(M.quality(m,400,true).fresh,true);
  assert.equal(M.quality(m,600,true).fresh,false);
  assert.equal(M.quality({...m,retained:false,age_ms:9000},0,true).fresh,false);
});
