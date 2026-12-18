// Sezioni e ricerca globale di Next (GUI-072): registro unico, rotte con scheda, ricerca per nome e data.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'../..'),src=f=>fs.readFileSync(path.join(root,'gui/wave/src/next',f),'utf8');
const S=require(path.join(root,'gui/wave/src/next/sections.js'));

test('routes keep the open trip, the replay and the tab of a section',()=>{
  assert.deepEqual(S.parseRoute('#/guida/routes'),{name:'guida',id:null,tab:null,sec:null,sub:'routes'});
  assert.deepEqual(S.parseRoute('#notifications/zone'),{name:'notifications',id:null,tab:null,sec:null,sub:'zone'});
  assert.deepEqual(S.parseRoute('#/trips/12/replay/30'),{name:'trips',id:12,tab:'replay',sec:30,sub:null});
  assert.deepEqual(S.parseRoute('#trip/7'),{name:'trips',id:7,tab:null,sec:null,sub:null});
  assert.equal(S.parseRoute('#/guida/nope').sub,null);
  assert.equal(S.parseRoute('#/sconosciuta').name,'home');
  assert.equal(S.parseRoute('').name,'home');
  // indirizzi di prima del riordino: Costi e Manutenzione sono schede di Spese
  assert.deepEqual(S.parseRoute('#/costs'),{name:'spese',id:null,tab:null,sec:null,sub:'fuel'});
  assert.deepEqual(S.parseRoute('#maintenance'),{name:'spese',id:null,tab:null,sec:null,sub:'maint'});
  // il link «Modifica» di Telegram porta al rifornimento
  assert.deepEqual(S.parseRoute('#/spese/fuel/12'),{name:'spese',id:null,tab:null,sec:null,sub:'fuel',item:12});
  assert.equal(S.parseRoute('#/spese/fuel/x').item,undefined);
  assert.equal(S.parseRoute('#/spese/maint/12').item,undefined);
  assert.equal(S.petOf(S.parseRoute('#/spese/maint')),'maintenance');
  assert.equal(S.petOf(S.parseRoute('#spese')),'costs');
  assert.equal(S.petOf(S.parseRoute('#/guida/routes')),'coaching');
});

test('one registry: every section has a view in both shells and every tab exists in its page',()=>{
  const desk=src('desktop.js'),mob=src('mobile.js');
  const viewKeys=code=>new Set([...code.match(/const views=\{([\s\S]*?)\};/)[1].matchAll(/(\w+):/g)].map(m=>m[1]));
  const dk=viewKeys(desk),mk=viewKeys(mob);
  for(const s of S.SECTIONS){assert.ok(dk.has(s.key),`desktop: ${s.key}`);assert.ok(mk.has(s.key),`telefono: ${s.key}`);}
  assert.equal(new Set(S.SECTIONS.map(s=>s.key)).size,S.SECTIONS.length);
  assert.deepEqual(S.SECTIONS.filter(s=>s.tab).map(s=>s.key),['home','live','trips','spese','more'],'tab bar del telefono');
  const pages=src('pages-a.js')+src('pages-b.js')+src('trophies.js');
  for(const s of S.SECTIONS)for(const [k,label] of s.tabs||[])assert.ok(pages.includes(`['${k}','${label}'`),`${s.key}/${k}`);
  for(const s of S.SECTIONS)assert.ok(S.GROUPS.some(g=>g[0]===s.group),s.key);
  const build=fs.readFileSync(path.join(root,'gui/wave/build.mjs'),'utf8');
  for(const n of ['sections','search']){assert.ok(build.includes(`${n}:'${n}.js'`),n);assert.equal(build.split(`'${n}'`).length-1,2,`${n}: pagine e service worker`);}
});

test('text is compared without case or accents and every word must match',()=>{
  assert.equal(S.norm('  Città   Più '),'citta piu');
  assert.ok(S.matches('VIAGGIO  pom',S.norm('Viaggio pomeridiano')));
  assert.ok(!S.matches('viaggio sera',S.norm('Viaggio pomeridiano')));
  assert.ok(S.matches('',''));
});

test('trips are found by name and by date written in many ways',()=>{
  const at=(y,m,d,hh,mm)=>new Date(y,m-1,d,hh,mm).getTime(),now=at(2026,11,27,9,0);
  const t={trip_id:1,title:'Viaggio pomeridiano',start_ms:at(2026,11,26,18,21),duration_min:43};
  const text=S.tripText(t,now);
  for(const q of ['pomeridiano','giovedì','26 novembre','26 nov','novembre 2026','26/11','26/11/2026','2026-11-26','18:21','ieri','viaggio 26 novembre'])assert.ok(S.matches(q,text),q);
  for(const q of ['27 novembre','oggi','dicembre','sera','6 novembre','1 novembre','20 novembre','21'])assert.ok(!S.matches(q,text),q);
  // un numero non si trova dentro l'anno, il mese o i minuti di un altro giorno
  const t25=S.tripText({start_ms:at(2026,11,25,18,26)},now);
  for(const q of ['26 novembre','26','2 novembre'])assert.ok(!S.matches(q,t25),q);
  for(const q of ['25 novembre','2026','11','18:26'])assert.ok(S.matches(q,t25),q);
  assert.ok(S.matches('oggi',S.tripText({start_ms:at(2026,11,27,8,0)},now)));
  const trips=[t,{trip_id:2,title:'Al mare',start_ms:at(2026,8,3,10,5)},{trip_id:3,title:'Lavoro',start_ms:at(2026,11,25,8,0)},{...t}];
  assert.deepEqual(S.findTrips('',trips,{now}).items.map(x=>x.trip_id),[1,3,2],'dal più recente, senza doppioni');
  assert.deepEqual(S.findTrips('agosto',trips,{now}).items.map(x=>x.trip_id),[2]);
  const many=Array.from({length:80},(_,i)=>({trip_id:i,title:'Giro',start_ms:at(2026,1,1,0,0)+i*60000}));
  const r=S.findTrips('giro',many,{limit:30,now});assert.equal(r.items.length,30);assert.equal(r.total,80);assert.equal(r.items[0].trip_id,79);
});

test('the trip date fits one line',()=>{
  const at=(y,m,d,hh,mm)=>new Date(y,m-1,d,hh,mm).getTime(),now=at(2026,11,27,9,0);
  assert.equal(S.tripWhen(at(2026,11,26,18,21),43,now),'Giovedì 26 novembre, 18:21–19:04');
  assert.equal(S.tripWhen(at(2026,11,26,18,21),null,now),'Giovedì 26 novembre, 18:21');
  assert.equal(S.tripWhen(at(2025,3,2,7,5),10,now),'Domenica 2 marzo 2025, 07:05–07:15');
  assert.equal(S.tripWhen(undefined),'');
});

test('pages and their tabs are found by name and by what they do',()=>{
  const first=q=>S.findPages(q)[0]?.route;
  assert.equal(first('percorsi'),'guida/routes');
  assert.equal(first('zone'),'notifications/zone');
  assert.equal(first('rifornimento'),'spese/fuel');
  assert.equal(first('tagliando'),'spese/maint');
  assert.equal(first('costi'),'spese');
  // sul sito «Altro» contiene solo le impostazioni e si chiama così
  const wide=S.findPages('impostazioni',S.pageEntries({wide:true}))[0];assert.equal(wide.route,'more');assert.equal(wide.label,'Impostazioni');
  assert.equal(S.findPages('altro')[0].label,'Altro');
  assert.equal(first('glossario'),'help');
  assert.equal(first('telegram'),'notifications/canali');
  assert.ok(S.findPages('').every(e=>!e.parent),'senza ricerca: solo le pagine principali');
  assert.equal(S.findPages('').length,S.SECTIONS.length);
  assert.deepEqual(S.findPages('qwertyuiop'),[]);
});
