'use strict';
// GUI-099: tendenze dai riassunti (Coach, Spese, scheda limiti del viaggio) e quota/pendenza della Live, profilo al cursore del Replay.
const test=require('node:test'),assert=require('node:assert/strict');
const T=require('../../gui/wave/src/next/sig-trends.js');
const E=require('../../gui/wave/src/next/sig-elevation.js');

const rows=[{start_ms:1,limit_over_share:.05,ac_percent:0,ambient_c:8},{start_ms:2,limit_over_share:null,ac_percent:null,ambient_c:20},
  {start_ms:3,limit_over_share:.12,ac_percent:60,ambient_c:26},{start_ms:4,limit_over_share:.1,ac_percent:80,ambient_c:28,climb_l100:8}];
test('oltre il limite per viaggio: servono 3 viaggi, i viaggi senza limite non sono zero',()=>{
  const s=T.limitSeries({items:rows,usual:{limit_over_share:.1}});
  assert.deepEqual(s.values,[5,12,10]);assert.equal(s.usual,10);assert.equal(s.trips,3);
  assert.equal(T.limitSeries({items:rows.slice(0,2)}),null);
});
test('clima per fascia di temperatura: media della quota, fasce vuote tolte',()=>{
  assert.deepEqual(T.climateBands({items:rows}).map(b=>[b.label,b.ac,b.trips]),[['sotto 10 °C',0,1],['24–30 °C',70,2]]);
  assert.deepEqual(T.climateBands(null),[]);
});
test('consumo per pendenza e frase del solito',()=>{
  const s=T.slopeRows({usual:{climb_l100:8,flat_l100:6,descent_l100:null},items:rows});
  assert.deepEqual(s.rows.map(r=>r.l100),[8,6,null]);assert.equal(s.climbExtra,33);
  assert.equal(T.slopeRows({usual:{}}).climbExtra,null);
  assert.equal(T.usualLimitText(.04,{items:rows,usual:{limit_over_share:.1}}),'Di solito oltre il limite il 10 % del tempo (3 viaggi): questa volta meno del solito.');
  assert.equal(T.usualLimitText(.105,{items:rows,usual:{limit_over_share:.1}}).endsWith('in linea con il solito.'),true);
  assert.equal(T.usualLimitText(null,{items:rows,usual:{limit_over_share:.1}}),null);
});
test('Live: pendenza sugli ultimi 150 m dalla quota GPS, salto che riparte',()=>{
  const buf=[],M=1/111195;
  for(let i=0;i<=20;i++)E.pushFix(buf,{lat:41+i*10*M,lon:12.8,alt:100+i*.5});     // 10 m per fix, +5 %
  assert.equal(E.slopeOf(buf),5);
  E.pushFix(buf,{lat:41+i0(),lon:12.8,alt:90});function i0(){return 2000*M;}
  assert.equal(buf.length,1);assert.equal(E.slopeOf(buf),null);
  assert.equal(E.pushFix([],{lat:1,lon:2,alt:NaN}).length,0);
});
test('Replay: quota e pendenza al km del cursore sul profilo',()=>{
  const p=[[0,100],[.1,102],[.2,104],[.3,106]];
  const x=E.profileAt(p,.25);assert.equal(Math.round(x.alt),105);assert.equal(x.slope,2);assert.equal(x.at,2.5);
  assert.equal(E.profileAt(p,.5),null);assert.equal(E.profileAt([],0),null);
});
