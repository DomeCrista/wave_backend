'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const D=require('../../gui/wave/src/next/sig-drive.js');

test('aderenza: righe in ordine di gravità e solo i tipi con interventi',()=>{
  const rows=D.gripRows({by_type:{tcs:{count:2,seconds:3,cold_count:1},esp:{count:1,seconds:.7,cold_count:0},msr:{count:0,seconds:0},abs:{count:0}}});
  assert.deepEqual(rows.map(r=>r.kind),['esp','tcs']);
  assert.equal(rows[1].cold,1);assert.deepEqual(D.gripRows(null),[]);
});
test('aderenza: testo di un punto senza coordinate',()=>{
  const t=D.gripPointText({lat:40.9,lon:12.9,kind:'tcs',speed_kmh:21.6,temp_c:10.5});
  assert.equal(t,'Controllo di trazione · 22 km/h · 10,5 °C');assert.ok(!/40|16\.9/.test(t));
  assert.equal(D.gripPointText({kind:'abs',speed_kmh:null,temp_c:null}),'ABS');
});
test('modalità: litri/100 km solo con strada e tempo sufficienti',()=>{
  assert.ok(Math.abs(D.modeL100({km:10,liters:.7,compared_seconds:600})-7)<1e-9);
  assert.equal(D.modeL100({km:.1,liters:.01,compared_seconds:600}),null);
  assert.equal(D.modeL100({km:10,liters:.7,compared_seconds:20}),null);
});
test('modalità: ordine fisso, quote e confronto Eco/Normale',()=>{
  const rows=D.modeRows({modes:{SPORT:{seconds:100,km:2,liters:.2,compared_seconds:100},ECO:{seconds:300,km:5,liters:.25,compared_seconds:300},NORMAL:{seconds:600,km:10,liters:.8,compared_seconds:600}}});
  assert.deepEqual(rows.map(r=>r.mode),['ECO','NORMAL','SPORT']);
  assert.equal(Math.round(rows[1].share*100),60);
  assert.equal(D.modeVerdict(rows),'In Eco consumi il 38 % in meno che in Normale.');
  assert.equal(D.modeVerdict([{mode:'ECO',l100:5}]),null);
});
test('durata leggibile',()=>{assert.equal(D.duration(45),'45 s');assert.equal(D.duration(300),'5,0 min');assert.equal(D.duration(7200),'2,0 h');});
