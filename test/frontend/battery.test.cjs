const {test}=require('node:test');
const assert=require('node:assert/strict');
const M=require('../../backend/static/live-model.js');
const C=require('../../gui/wave/src/chart.js');
const {Preferences}=require('../../gui/wave/src/dashboard.js');
const record=()=>({received_at_ms:1000,battery:{present:true,has_observation:true,fresh:true,ttl_ms:15000,age_ms:'5000',read_status:'BATTERY_READ_OK',state_of_charge_pct:0,voltage_v:4,rate_pct_per_hour:0,trend:'steady'}});
test('battery zero is real; gauge TTL permits 5 second readings in charts',()=>{
 const r=record(),m=M.batteryMeasurement(r,'battery_soc');
 assert.equal(m.value,0);assert.equal(m.quality,1);assert.equal(C.series([r],x=>M.batteryMeasurement(x,'battery_soc')).count,1);
 assert.equal(M.battery(r,9999).fresh,true);assert.equal(M.battery(r,10000).fresh,false);
 assert.match(M.battery(r).trend,/sconosciuto/);
});
test('battery offline, error, stale and absent do not claim charging or source',()=>{
 const r=record();r.battery.trend='charging';assert.match(M.battery(r).trend,/stima/);
 assert.equal(M.battery(r,0,false).fresh,false);assert.equal(M.battery(r,0,false).trend,'Sconosciuto');
 r.battery.fresh=false;r.battery.read_status='BATTERY_READ_I2C_ERROR';
 assert.equal(C.series([r],x=>M.batteryMeasurement(x,'battery_soc')).count,0);
 assert.equal(M.batteryMeasurement(r,'battery_soc').value,0);assert.equal(M.battery(r).trend,'Sconosciuto');
 assert.equal(M.batteryMeasurement({},'battery_soc'),null);assert.equal(M.battery({}).label,'Non disponibile');
});
test('old dashboard migrates once, preserves choices and subsequent removal',()=>{
 const storage={value:JSON.stringify({version:1,window:60,widgets:['builtin:rpm','semantic:5']}),getItem(){return this.value;},setItem(k,v){this.value=v;}};
 const p=new Preferences(storage);assert.equal(p.window,60);assert.equal(p.widgets.length,6);assert.equal(p.widgets[1],'semantic:5');
 p.remove('builtin:battery_soc');assert.ok(!new Preferences(storage).widgets.includes('builtin:battery_soc'));
});
