// Zone (WI-150): parte pura della scheda «Zone».
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'../..'),Z=require(path.join(root,'gui/wave/src/next/zones.js'));

test('the radius slider is logarithmic, round, bounded like the server and goes back to the same place',()=>{
  assert.equal(Z.radiusOf(0),100);assert.equal(Z.radiusOf(100),20000);assert.equal(Z.radiusOf(-5),100);assert.equal(Z.radiusOf(500),20000);
  let last=0;for(let p=0;p<=100;p++){const r=Z.radiusOf(p);assert.ok(r>=last,`crescente a ${p}`);last=r;}
  for(const r of [100,200,250,500,1000,5000,20000])assert.ok(Math.abs(Z.radiusOf(Z.posOf(r))-r)/r<.06,String(r));
  const py=fs.readFileSync(path.join(root,'backend/notify/geofence.py'),'utf8').match(/RADIUS_M = \((\d+), ([\d_]+)\)/);
  assert.deepEqual([Number(py[1]),Number(py[2].replace('_',''))],[Z.radiusOf(0),Z.radiusOf(100)]);
});

test('wording of zones and passages',()=>{
  assert.equal(Z.meters(250),'250 m');assert.equal(Z.meters(1500),'1,5 km');assert.equal(Z.meters(20000),'20 km');
  const z={enabled:true,notify_enter:true,notify_exit:true};
  assert.equal(Z.alerts(z),'avvisa ad arrivo e partenza');
  assert.equal(Z.alerts({...z,notify_exit:false}),'avvisa all’arrivo');
  assert.equal(Z.alerts({...z,notify_enter:false}),'avvisa alla partenza');
  assert.equal(Z.alerts({...z,notify_enter:false,notify_exit:false}),'nessun avviso, solo cronologia');
  assert.equal(Z.alerts({...z,enabled:false}),'in pausa');
  assert.equal(Z.passage({kind:'enter',stay_ms:null}),'Arrivo');
  assert.equal(Z.passage({kind:'exit',stay_ms:29_700_000}),'Partenza dopo 8 h 15 min');
  assert.equal(Z.passage({kind:'exit',stay_ms:null}),'Partenza');
});
