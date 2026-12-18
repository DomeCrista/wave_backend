const {test}=require('node:test');
const assert=require('node:assert/strict');
const M=require('../../backend/static/live-model.js');
const obs=(age,extra={})=>({has_observation:true,age_ms:String(age),fresh:true,invalidated:false,attempt_status:'OK',...extra});
const record=()=>({firmware_version:'6793080-dirty',device_health:{present:true,ttl_ms:15000,
 esp:{cpu_freq_mhz:240,cpu_load_core0_pct:0,cpu_load_core1_pct:12.3,temperature_c:41.2,heap_free:120000,heap_total:300000,reset_reason:'RESET_PANIC'},
 modem:{supply:{observation:obs(1000),mv:4248,volts:4.248},temperature:{observation:obs(2000),celsius:31}}}});
test('values, firmware version and reset reason are exposed; a real 0 % load is kept',()=>{
 const h=M.deviceHealth(record());
 assert.equal(h.firmware,'6793080-dirty');assert.equal(h.esp.cpu_load_core0_pct,0);assert.equal(h.resetReason,'Errore (panic)');
 assert.equal(h.supply.value,4.248);assert.equal(h.temperature.value,31);assert.equal(h.supply.fresh,true);assert.equal(h.supply.label,'Valido');
});
test('SIM readings expire on their own TTL, ESP offline marks them last-known',()=>{
 const r=record();
 assert.equal(M.deviceHealth(r,13999).supply.fresh,true);assert.equal(M.deviceHealth(r,14000).supply.fresh,false);
 assert.equal(M.deviceHealth(r,14000).supply.label,'Scaduto');
 const off=M.deviceHealth(r,0,false);
 assert.equal(off.supply.fresh,false);assert.match(off.supply.label,/ESP offline/);assert.match(off.espLabel,/ESP offline/);
});
test('invalidated, never-read and absent component never show a value as valid',()=>{
 const r=record();r.device_health.modem.supply.observation.invalidated=true;r.device_health.modem.supply.observation.fresh=false;
 assert.match(M.deviceHealth(r).supply.label,/Invalidato/);
 const n=record();n.device_health.modem.temperature={observation:{has_observation:false,age_ms:null,fresh:false,attempt_status:'TIMEOUT'},celsius:null};
 assert.equal(M.deviceHealth(n).temperature.value,null);assert.match(M.deviceHealth(n).temperature.label,/Nessuna lettura · timeout/);
 const a=M.deviceHealth({device_health:{present:false}});
 assert.equal(a.present,false);assert.equal(a.esp,null);assert.equal(a.supply.value,null);assert.equal(a.supply.label,'Non disponibile');
 assert.equal(M.deviceHealth({}).firmware,null);
});
