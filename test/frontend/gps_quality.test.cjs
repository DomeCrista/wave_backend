const {test}=require('node:test');
const assert=require('node:assert/strict');
const M=require('../../backend/static/live-model.js');
const H=require('../../gui/wave/src/live-home.js');
// Valori reali ricevuti dal firmware (screenshot del pannello GNSS).
const real=()=>({fix_valid:true,stale:false,fix_mode:3,fix_mode_valid:true,latitude:40.96,longitude:12.91,
  hdop:0.6800000071525574,pdop:0.9700000286102295,hdop_valid:true,pdop_valid:true,
  sats_gps:11,sats_glo:7,sats_bd:15,sats_gal:9,sats_total:24,sats_gps_valid:true,sats_glo_valid:true,sats_bd_valid:true,sats_gal_valid:true,age_ms:1000});
const meter=g=>H.healthMeters({hasSnapshot:true,online:true,elapsed:0,settled:true,backend:{status:'ok',mqtt:{enabled:true,healthy:true}},
  gps:M.gps(g,true),network:{level:5,muted:false,strength:'Forte',label:'4G'},quality:{fresh:5,total:5}}).gps;

test('a real 3D fix with 24 satellites, HDOP 0.68 and four constellations is full quality',()=>{
  const g=M.gps(real());
  assert.equal(g.valid,true);assert.equal(g.score,100);assert.equal(g.word,'Ottimo');
  const m=meter(real());
  assert.equal(m.pct,100);assert.equal(m.tone,'ok');assert.equal(m.value,'Fix 3D · Ottimo');
  assert.match(m.detail,/^24 satelliti usati · HDOP 0,68 · PDOP 0,97$/);   // niente 0.5699999928474426
});
test('quality combines several indicators: poor HDOP lowers a fix that has many satellites',()=>{
  const good=M.gps(real()).score;
  const hdop=M.gps({...real(),hdop:6,hdop_valid:true});
  assert.ok(hdop.score<good&&hdop.score>=40&&hdop.score<70,String(hdop.score));
  assert.equal(meter({...real(),hdop:6}).tone,'warn');
  assert.match(meter({...real(),hdop:6}).detail,/limite: HDOP alto/);
  const few=M.gps({...real(),sats_total:4,sats_gps:4,sats_glo:0,sats_bd:0,sats_gal:0,hdop:3,pdop:5});
  assert.ok(few.score<good);assert.ok(few.score<60);
  const flat=M.gps({...real(),fix_mode:2});assert.ok(flat.score<good);
  assert.match(M.gps({...real(),fix_mode:2,hdop:6,pdop:8}).detail,/limite: [HP]DOP alto/);
});
test('single-constellation fix scores below a multi-constellation one',()=>{
  const single=M.gps({...real(),sats_glo:0,sats_bd:0,sats_gal:0}).score;
  assert.ok(single<M.gps(real()).score);
});
test('old fix is penalised progressively and stale/absent fix is zero',()=>{
  const fresh=M.gps(real()).score,aged=M.gps({...real(),age_ms:3500}).score,old=M.gps({...real(),age_ms:5000}).score;
  assert.ok(fresh>aged&&aged>old);assert.match(M.gps({...real(),age_ms:5000}).detail,/fix non recente/);
  const stale=meter({...real(),stale:true});assert.equal(stale.pct,0);assert.equal(stale.value,'Fix GPS scaduto');
  const none=meter({fix_valid:false,sats_total:15});assert.equal(none.pct,0);assert.equal(none.tone,'bad');assert.equal(none.value,'Nessun fix');
});
test('missing indicators leave the average instead of counting as zero; ESP offline mutes the bar',()=>{
  const bare={fix_valid:true,fix_mode:3,sats_total:12,latitude:0,longitude:0,hdop:0};  // niente HDOP/PDOP/costellazioni
  const g=M.gps(bare);assert.ok(g.score>=90,String(g.score));assert.match(g.detail,/HDOP non disponibile/);
  const offline=H.healthMeters({hasSnapshot:true,online:false,elapsed:60000,settled:true,backend:{status:'ok',mqtt:{enabled:true,healthy:true}},
    gps:M.gps(real(),false),network:null,quality:{fresh:0,total:5}}).gps;
  assert.equal(offline.tone,'muted');assert.equal(offline.pct,100);
});
