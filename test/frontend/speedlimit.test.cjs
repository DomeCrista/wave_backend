'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const S=require('../../gui/wave/src/next/speedlimit.js');

test('cartello: limite, fine limite, nessun cartello, telecamera ferma, niente dato',()=>{
  assert.deepEqual(S.signOf({kmh:50,state:'limit'}),{kind:'limit',text:'50',label:'Limite 50 km/h letto dalla telecamera'});
  assert.equal(S.signOf({kmh:null,state:'end'}).kind,'end');
  assert.equal(S.signOf({kmh:null,state:'none'}).kind,'none');
  assert.equal(S.signOf({kmh:null,state:'fault'}).kind,'fault');
  assert.equal(S.signOf(null).kind,'off');
  assert.equal(S.signOf({kmh:null,state:'limit'}).kind,'none');
});
test('replay: limite al cursore, tenuto fino a 10 s dall’ultima riga',()=>{
  const rows=[{t_ms:0,speed_limit:{kmh:90,state:'limit'}},{t_ms:1000},{t_ms:2000,speed_limit:{kmh:40,state:'limit'}},{t_ms:3000,speed_limit:null}];
  assert.equal(S.at(rows,1500).kmh,90);
  assert.equal(S.at(rows,2500).kmh,40);
  assert.equal(S.at(rows,3500),null);              // la riga dice esplicitamente «nessun limite»
  assert.equal(S.at(rows.slice(0,2),20000),null);  // troppo lontano dall'ultima riga
  assert.equal(S.at([],0),null);
});
test('scheda: fasce con quota, limiti in ordine, frase e riga di un tratto senza coordinate',()=>{
  const sl={status:'ok',known_seconds:600,over_seconds:120,over_share:.2,
    bands:{up_to_10:{seconds:30,km:.6},'10_40':{seconds:90,km:2},over_40:{seconds:0,km:0}},
    by_limit:{'90':{seconds:300,km:7,over_seconds:20},'50':{seconds:300,km:4,over_seconds:100}}};
  assert.deepEqual(S.bandRows(sl).map(b=>[b.key,b.share]),[['up_to_10',.25],['10_40',.75]]);
  assert.deepEqual(S.limitRows(sl).map(r=>r.kmh),[50,90]);
  assert.equal(S.verdict(sl),'Oltre il limite per il 20 % del tempo in cui era noto.');
  assert.equal(S.verdict({...sl,over_seconds:0}),'Sempre entro il limite letto dalla telecamera.');
  assert.equal(S.verdict({...sl,known_seconds:30}),null);
  const t=S.pointText({lat:41.1,lon:12.87,limit_kmh:50,speed_kmh:78.4,seconds:12});
  assert.equal(t,'Limite 50 · fino a 78 km/h · 12 s');assert.ok(!/41|16,8/.test(t));
});

// ---- GUI-099: Live e Replay ---------------------------------------------------------------------------------------------------------------
test('margine: nei limiti, tolleranza, ambra fino a +10 oltre la tolleranza, rosso oltre, limite incerto, niente dato',()=>{
  const L=kmh=>({kmh,state:'limit'});
  assert.deepEqual(S.margin(42,L(50)),{level:'ok',delta:-8,text:'−8 km/h nei limiti'});
  assert.equal(S.margin(50,L(50)).text,'0 km/h nei limiti');
  assert.deepEqual(S.margin(54,L(50)),{level:'ok',delta:4,text:'+4 km/h, nella tolleranza'});
  assert.equal(S.margin(62,L(50)).level,'warn');
  assert.deepEqual(S.margin(66,L(50)),{level:'bad',delta:16,text:'+16 km/h oltre'});
  assert.equal(S.margin(136,L(130)).level,'ok');          // 5 % oltre i 100
  assert.equal(S.margin(60,L(20)).level,'doubt');
  assert.equal(S.margin(null,L(50)).level,'none');
  assert.equal(S.margin(70,{kmh:null,state:'end'}).level,'none');
  assert.equal(S.margin(70,null).text,'');
});
test('linea dei limiti: limite al cursore, prossimo cambio con i metri dalla distanza percorsa',()=>{
  const tl=S.timeline([{t_ms:5000,kmh:90,state:'limit'},{t_ms:1000,kmh:50,state:'limit'},{t_ms:9000,kmh:90,state:'limit'},{t_ms:12000,kmh:null,state:'end'},{t_ms:'x'}]);
  assert.deepEqual(tl.map(x=>x.t),[1000,5000,9000,12000]);
  assert.equal(S.limitAt(tl,500),null);
  assert.equal(S.limitAt(tl,6000).kmh,90);
  const odo=ms=>ms/1000*.02;                              // 20 m al secondo
  const n=S.nextChange(tl,2000,odo);
  assert.equal(n.kmh,90);assert.equal(Math.round(n.meters),60);assert.equal(n.inMs,3000);
  assert.equal(S.nextChange(tl,6000,odo).state,'end');   // 90 → 90 non è un cambio
  assert.equal(S.nextChange(tl,13000,odo),null);
  assert.equal(S.nextText({kmh:50,state:'limit',meters:384}),'50 tra 380 m');
  assert.equal(S.nextText({kmh:null,state:'end',meters:1240}),'fine del limite tra 1,2 km');
  assert.equal(S.nextText({kmh:50,state:'limit',meters:null,inMs:30000}),'50 tra 30 s');
  assert.equal(S.nextText(null),'');
});
test('limite appreso: sempre come stima, niente testo senza dati',()=>{
  assert.equal(S.learnedText({kmh:50,distance_m:400,trips:3}),'probabile 50 tra ~400 m (da 3 viaggi)');
  assert.equal(S.learnedShort({kmh:50,distance_m:1500,trips:3}),'50 tra ~1,5 km');
  assert.equal(S.learnedText(null),'');assert.equal(S.learnedText({kmh:50}),'');
});
test('tratti oltre il limite dalla serie della velocità, fasce, limiti bassi esclusi, profilo per i grafici',()=>{
  const tl=S.timeline([{t_ms:0,kmh:50,state:'limit'},{t_ms:10000,kmh:20,state:'limit'},{t_ms:20000,kmh:90,state:'limit'}]);
  const t=[],v=[];for(let s=0;s<30;s++){t.push(s*1000);v.push(s<3?40:s<6?62:s<8?95:60);}
  t.push(31000);v.push(null);
  const runs=S.overRuns(tl,{t,v});
  assert.deepEqual(runs.map(r=>[r.from,r.to,r.kmh,r.band]),[[3000,9000,50,'over_40']]);   // il 20 non conta
  assert.deepEqual(S.profile(tl,0,30000,3),[50,20,90]);
  assert.deepEqual(S.totals(tl,runs,30000),{knownMs:30000,overMs:6000,runs:1});
  assert.deepEqual(S.overRuns([],{t,v}),[]);
});
