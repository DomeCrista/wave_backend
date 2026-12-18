const test=require('node:test'),assert=require('node:assert/strict');
const G=require('../../gui/wave/src/gauges.js');

test('frazione limitata alla scala, assente resta null',()=>{
  assert.equal(G.fraction(110,G.PRESETS.speed),0.5);
  assert.equal(G.fraction(300,G.PRESETS.speed),1);
  assert.equal(G.fraction(-5,G.PRESETS.speed),0);
  assert.equal(G.fraction(null,G.PRESETS.speed),null);
  assert.equal(G.fraction(NaN,G.PRESETS.rpm),null);
});
test('zone di presentazione',()=>{
  assert.equal(G.zoneOf(null,G.PRESETS.rpm),'none');
  assert.equal(G.zoneOf(3000,G.PRESETS.rpm),'normal');
  assert.equal(G.zoneOf(5200,G.PRESETS.rpm),'warn');
  assert.equal(G.zoneOf(6000,G.PRESETS.rpm),'red');
  assert.equal(G.zoneOf(140,G.PRESETS.speed),'warn');
  assert.equal(G.zoneOf(250,G.PRESETS.speed),'warn');
});
test('spie di cambiata solo per il contagiri',()=>{
  assert.deepEqual(G.shiftLights(4000,G.PRESETS.rpm),{lit:0,flash:false});
  assert.deepEqual(G.shiftLights(4600,G.PRESETS.rpm),{lit:1,flash:false});
  assert.deepEqual(G.shiftLights(6100,G.PRESETS.rpm),{lit:7,flash:true});
  assert.deepEqual(G.shiftLights(200,G.PRESETS.speed),{lit:0,flash:false});
  assert.deepEqual(G.shiftLights(null,G.PRESETS.rpm),{lit:0,flash:false});
});
test('tacche ed etichette di scala',()=>{
  const rpm=G.ticks(G.PRESETS.rpm);
  assert.equal(rpm.length,15);
  assert.deepEqual(rpm.filter(t=>t.major).map(t=>t.label),['0','1','2','3','4','5','6','7']);
  const speed=G.ticks(G.PRESETS.speed);
  assert.equal(speed.filter(t=>t.major).length,12);
  assert.equal(speed.at(-1).f,1);
});
test('geometria degli archi',()=>{
  assert.deepEqual(G.polar(100,100,50,0),[100,50]);
  assert.deepEqual(G.polar(100,100,50,90),[150,100]);
  assert.match(G.arcPath(100,100,50,-90,90),/^M50 100A50 50 0 0 1 150 100$/);
  assert.match(G.arcPath(100,100,50,-135,135),/ 0 1 1 /);
  assert.match(G.arcPath(100,100,50,120,-120),/ 0 1 0 /);
});
test('stili e lettura',()=>{
  assert.equal(G.STYLES.length,6);
  for(const kind of ['speed','rpm'])assert.ok(G.STYLES.some(s=>s.id===G.DEFAULT_STYLE[kind]));
  assert.equal(G.readout(87.6),'88');
  assert.equal(G.readout(null),'—');
});
