// Freno nel cruscotto (WI-155): pressione 0x3CD in bar e percentuale, con le stesse soglie del backend.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'../..'),LM=require(path.join(root,'backend/static/live-model.js'));

test('raw 0x3CD becomes bar with the PSA-RE scale; invalid and absurd codes are no data',()=>{
  assert.equal(LM.brakePressureBar(0x226),0);          // valore predefinito PSA-RE = 0 bar
  assert.equal(LM.brakePressureBar(670),12);
  assert.equal(LM.brakePressureBar(973),42.3);
  assert.equal(LM.brakePressureBar(548),0,'sotto zero è il riposo del sensore');
  assert.equal(LM.brakePressureBar(0xFFF),null);
  assert.equal(LM.brakePressureBar(null),null);
  assert.equal(LM.brakePressureBar(4094),354.4);
});

test('percent and level: released, gentle, firm, hard; full scale clamps at 100 %',()=>{
  assert.equal(LM.brakeReading(null),null);
  assert.deepEqual(LM.brakeReading(0),{bar:0,percent:0,level:'off'});
  assert.deepEqual(LM.brakeReading(1.5),{bar:1.5,percent:3,level:'off'});
  assert.deepEqual(LM.brakeReading(9),{bar:9,percent:18,level:'gentle'});
  assert.deepEqual(LM.brakeReading(12),{bar:12,percent:24,level:'firm'});
  assert.deepEqual(LM.brakeReading(25),{bar:25,percent:50,level:'hard'});
  assert.equal(LM.brakeReading(80).percent,100);
});

test('thresholds and scale are the ones of backend/driving/brake_usage.py',()=>{
  const py=fs.readFileSync(path.join(root,'backend/driving/brake_usage.py'),'utf8');
  const num=re=>Number(py.match(re)[1]);
  assert.equal(LM.BRAKE.onBar,num(/ON_BAR, OFF_BAR = ([\d.]+),/));
  assert.equal(LM.BRAKE.gentleBar,num(/GENTLE_BAR, HARD_BAR = ([\d.]+),/));
  assert.equal(LM.BRAKE.hardBar,num(/GENTLE_BAR, HARD_BAR = [\d.]+, ([\d.]+)/));
  assert.equal(LM.BRAKE.maxBar,num(/PRESSURE_RANGE = \(-55\.0, ([\d.]+)\)/));
  assert.equal(LM.BRAKE.invalidRaw,Number(py.match(/INVALID_RAW = (0x[0-9A-F]+)/)[1]));
  assert.match(py,/raw \* 0\.1 - 55\.0/);
});

test('the vehicle state carries the brake pressure from the 0x3CD measurement',()=>{
  const r={dbc_measurements:[{can_id:973,signal_name:'BRAKE_PRESSURE',value:670,quality:1,age_ms:100}]};
  assert.equal(LM.vehicleSignals(r).brakeBar,12);
  assert.equal(LM.vehicleSignals({dbc_measurements:[]}).brakeBar,null);
  const replay=fs.readFileSync(path.join(root,'backend/trips/trip_replay.py'),'utf8');
  assert.match(replay,/\(973,'BRAKE_PRESSURE'\)/,'il replay deve chiedere la pressione al backend');
});
