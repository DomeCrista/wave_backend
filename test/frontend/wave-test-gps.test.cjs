const {test}=require('node:test');
const assert=require('node:assert/strict');
const M=require('../../backend/static/live-model.js');
const MapModel=require('../../backend/static/live-map.js');
test('wave_test stale GPS is excluded from valid positions',()=>{
  const g={fix_valid:true,fix_mode:3,sats_total:8,latitude:45,longitude:9,stale:true};
  assert.equal(M.validGps(g),false);
  assert.equal(MapModel.validPoint(g),false);
  assert.equal(M.gps(g).valid,false);
  assert.equal(M.gps(g).label,'Fix GPS scaduto');
});
test('wave_test fix without mode is explicit',()=>{
  const g={fix_valid:true,fix_mode:0,fix_mode_valid:false,latitude:45,longitude:9,age_ms:100};
  assert.equal(M.validGps(g),true);
  assert.match(M.gps(g).label,/qualita non disponibile/);
});
