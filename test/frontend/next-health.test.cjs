// Spia motore e guasti (WI-165): parte pura della scheda.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'../..'),H=require(path.join(root,'gui/wave/src/next/health.js'));
const NOW=new Date(2026,11,1,15,30).getTime();
const status=(mil='off',service='off',extra={})=>({level:'ok',lamps:{mil:{state:mil,since_ms:NOW-3600e3},service:{state:service,since_ms:null}},checked_ms:NOW,...extra});

test('overall status: nothing checked yet, all fine, lamp on, blinking, service',()=>{
  assert.equal(H.overall({level:'unknown',lamps:status().lamps}).level,'unknown');
  assert.equal(H.overall(null).level,'unknown');
  assert.equal(H.overall(status(),NOW).level,'ok');
  const on=H.overall(status('on'),NOW);assert.equal(on.level,'warn');assert.match(on.sub,/oggi alle 14:30/);assert.match(on.advice,/fai controllare/);
  assert.equal(H.overall(status('blink'),NOW).level,'bad');
  assert.equal(H.overall(status('off','on'),NOW).title,'Spia service accesa');
  assert.equal(H.overall(status('on','on'),NOW).title,'Spia motore accesa');   // la spia motore ha la precedenza
});

test('history lines: lamp, blink, off, notified fault and network fault',()=>{
  assert.deepEqual(H.eventLine({kind:'lamp_on',lamp:'mil',odometer_km:39389,latitude:41.1}),{title:'Spia motore accesa',sub:'39.389 km · con posizione',tone:'warn',icon:'bolt'});
  assert.equal(H.eventLine({kind:'lamp_blink',lamp:'mil'}).tone,'bad');
  assert.equal(H.eventLine({kind:'lamp_off',lamp:'service'}).title,'Spia service spenta');
  const f=H.eventLine({kind:'fault',code:'B1238-00',notified:true,odometer_km:39614});
  assert.equal(f.title,'Guasto B1238-00');assert.match(f.sub,/carrozzeria e comfort · 39\.614 km/);assert.equal(f.tone,'warn');
  const u=H.eventLine({kind:'fault',code:'U1213-81',notified:false});assert.match(u.sub,/comunicazione tra centraline · solo cronologia/);assert.equal(u.tone,null);
});

test('dates: today, yesterday, older',()=>{
  assert.equal(H.when(NOW-60e3,NOW),'oggi alle 15:29');
  assert.match(H.when(NOW-86400e3,NOW),/^ieri alle/);
  assert.match(H.when(NOW-5*86400e3,NOW),/^26 nov.* alle/);
  assert.equal(H.when(null,NOW),null);
});

test('the lamp-seconds range matches the server',()=>{
  const py=fs.readFileSync(path.join(root,'backend/notify/system_events.py'),'utf8').match(/'lamp_s': \((\d+), (\d+)\)/);
  const js=fs.readFileSync(path.join(root,'gui/wave/src/next/models.js'),'utf8').match(/lamp_s:\[(\d+),(\d+)\]/);
  assert.deepEqual(py.slice(1,3),js.slice(1,3));
});
