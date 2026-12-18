const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const A=require('../../gui/wave/src/assistant.js');
const I=require('../../gui/wave/src/ai-insight.js');
const N=require('../../gui/wave/src/notifications.js');
const ML=require('../../gui/wave/src/model-label.js');
const page=name=>fs.readFileSync(path.join(__dirname,'../../backend/static',name),'utf8');

const model=(over={})=>({model:'gemini-3.5-flash',calls_today:4,daily_cap:16,daily_limit:20,per_minute:5,exhausted:false,disabled:null,remaining_today:12,...over});

test('meter: the bar is the daily limit, the marker is the cap the backend never exceeds',()=>{
  const ok=A.meter(model());
  assert.deepEqual([ok.usedPct,ok.capPct,ok.remaining,ok.state],[20,80,12,'ok']);
  assert.equal(A.meter(model({calls_today:16,remaining_today:0})).state,'capped');
  const exhausted=A.meter(model({exhausted:true,remaining_today:9}));
  assert.deepEqual([exhausted.state,exhausted.remaining],['exhausted',0]);              // nothing is left even if the counter says so
  const disabled=A.meter(model({disabled:'HTTP 404',remaining_today:9}));
  assert.deepEqual([disabled.state,disabled.remaining],['disabled',0]);
  assert.equal(A.meter(model({calls_today:99})).usedPct,100);                             // never over the bar
  assert.equal(A.meter(model({daily_limit:0})).usedPct,0);
  assert.match(A.STATE_TEXT.capped,/Tetto/);
});

test('thinking level in Italian',()=>{
  assert.deepEqual([A.thinkingLabel('low'),A.thinkingLabel('medium'),A.thinkingLabel('high'),A.thinkingLabel(null)],['basso','medio','alto','spento']);
});

test('reset countdown and history rows',()=>{
  const now=Date.UTC(2026,10,12,12,0);
  assert.equal(A.resetIn(now+25*60000,now),'tra 25 min');
  assert.equal(A.resetIn(now+(5*60+7)*60000,now),'tra 5 h 07 min');
  assert.equal(A.resetIn(now-1000,now),'tra 0 min');
  const history=[{day:'2026-11-12',calls:3,models:[{model:'a',calls:2},{model:'b',calls:1}]},{day:'2026-11-11',calls:1,models:[{model:'b',calls:1}]}];
  assert.deepEqual(A.historyRows(history,['a','b']),[{day:'2026-11-12',total:3,byModel:[2,1]},{day:'2026-11-11',total:1,byModel:[0,1]}]);
  assert.deepEqual(A.historyRows(null,['a']),[]);
});

test('comment card wording: tone, topic, confidence, footnote, requests left and failures',()=>{
  assert.equal(I.toneLabel('sportiva'),'Guida sportiva');
  assert.equal(I.toneLabel('boh'),'Stile non valutabile');
  assert.equal(I.toneClass('calma'),'status--approved');
  assert.equal(I.topicLabel('prossimo_viaggio'),'Per il prossimo viaggio');
  assert.equal(I.confidenceLabel('bassa'),'confidenza bassa');
  assert.equal(I.confidenceLabel('x'),'');
  const note=I.footnote({model:'gemini-3.5-flash',created_at_ms:Date.UTC(2026,10,12,12,0)});
  assert.match(note,/Scritto da Gemini 3\.5 Flash ·/);assert.match(note,/stime, non misure/);
  assert.equal(I.remainingToday({enabled:true,models:[{remaining_today:12},{remaining_today:300}]}),312);
  assert.equal(I.remainingToday({enabled:false,models:[{remaining_today:12}]}),0);
  assert.equal(I.remainingToday(null),0);
  assert.match(I.failureText({last_error:'gemini-3.5-flash: HTTP 429'}),/HTTP 429/);
  assert.match(I.failureText(null),/Riprova più tardi/);
});

test('progress: the real phase in words and the time used out of the maximum',()=>{
  const job={phase:'spacing',model:'gemini-3.5-flash',until_ms:20000,elapsed_s:18,step:2,steps:4};
  assert.match(I.phaseText(job,12000),/Pausa di 8 s/);
  assert.match(I.phaseText({phase:'limit',wait_s:22,model:'m'},0),/attendo 22 s/);
  assert.match(I.phaseText({phase:'asking',model:'gemini-3.5-flash'}),/Gemini sta scrivendo \(Gemini 3\.5 Flash\)/);
  assert.match(I.phaseText({phase:'fallback',model:'lite'}),/ripiego/);
  assert.match(I.phaseText({phase:'queued'}),/In coda/);
  assert.match(I.phaseText(null),/sta scrivendo/);
  assert.equal(I.progressPercent(job),25);
  assert.equal(I.progressPercent({step:9,steps:4}),100);
  assert.equal(I.progressPercent(null),0);
});

test('automatic settings: the assistant switches have their own words',()=>{
  assert.equal(N.switchLabel('trip_ai','enabled'),'Scrivi dopo ogni viaggio');
  assert.equal(N.switchLabel('trip_ai','telegram'),'Aggiungi a Telegram');
  assert.equal(N.switchLabel('trip_started','enabled'),'Attivo');
  assert.equal(N.switchLabel('trip_started','in_app'),'Sul sito');
});

test('generated pages: the assistant replaces the placeholder and loads its scripts',()=>{
  const assistant=page('assistant.html');
  assert.match(assistant,/<title>WAVE · Assistente<\/title>/);
  assert.match(assistant,/\/gui\/js\/assistant\.js/);
  assert.match(assistant,/<li class="active"><a href="\/assistant" aria-current="page"/);
  for(const id of ['ai-state','ai-models','ai-history-table','ai-recent','ai-refresh','ai-layout','ai-page-bar','ai-presets','ai-model-filter','ai-error-list',
    ...['requests','success','errors','latency','input','output','quota','reset'].map(k=>`ai-kpi-${k}`),
    ...['requests','errors','models','latency','input','output'].map(k=>`ai-${k}-canvas`)])assert.match(assistant,new RegExp(`id="${id}"`),id);
  const order=['/gui/js/layout-grid.js','/gui/js/model-label.js','/gui/js/assistant.js'].map(f=>assistant.indexOf(f));
  assert.ok(order.every(i=>i>0)&&order[0]<order[2]&&order[1]<order[2],'the grid and the labels load before the page script');
  assert.match(assistant,/chartjs\/chart\.umd/);
  for(const name of ['live.html','trips.html','trip.html','notifications.html','guide.html','assistant.html']){
    const html=page(name);
    assert.match(html,/href="\/assistant"/,name);
    assert.match(html,/href="\/assistant"[^>]*><i class="fa-solid fa-robot"/,name);                         // the role nav.assistant
    assert.doesNotMatch(html,/Sezione 03/,name);
  }
  const trips=page('trips.html');
  assert.ok(trips.indexOf('/gui/js/ai-insight.js')>0&&trips.indexOf('/gui/js/ai-insight.js')<trips.indexOf('/gui/js/trips.js'));  // the component loads first
  assert.ok(trips.indexOf('/gui/js/model-label.js')>0&&trips.indexOf('/gui/js/model-label.js')<trips.indexOf('/gui/js/ai-insight.js'));  // and its labels before it
  const live=page('live.html');                                                                   // the Live home shows the last trip's comment too (WI-132)
  const at=file=>live.indexOf(file);
  assert.ok(at('/gui/js/model-label.js')>0&&at('/gui/js/model-label.js')<at('/gui/js/ai-insight.js')&&at('/gui/js/ai-insight.js')<at('/gui/js/live-home.js'));
});

test('the Storico row mounts the comment inside the expanded details',()=>{
  const trips=fs.readFileSync(path.join(__dirname,'../../gui/wave/src/trips.js'),'utf8');
  assert.match(trips,/const aiPanel=node\('div',undefined,'trip-ai'\)/);
  assert.match(trips,/WaveAiInsight\?\.mount\(aiPanel,\{device:p\.device_id,trip:p\.id\}\)/);
  assert.match(trips,/content\.append\(overviewPanel,aiPanel,footer\)/);
});

test('model labels: readable names for any id, with a role in the chain',()=>{
  assert.equal(ML.label('gemini-4-hydrogen'),'Gemini 4 Hydrogen');
  assert.equal(ML.label('gemini-3.1-flash-lite'),'Gemini 3.1 Flash Lite');
  assert.equal(ML.label('gemini-3-flash-preview'),'Gemini 3 Flash Preview');
  assert.equal(ML.label('gemma-4-26b-a4b-it'),'Gemma 4 26B A4B IT');
  assert.equal(ML.label(''),'');assert.equal(ML.label(null),'');
  assert.equal(A.label('gemini-3.8-flash'),'Gemini 3.8 Flash');
  assert.deepEqual([0,1,2,3].map(i=>A.roleOf(i,4)),['Principale','Alternativo','Alternativo','Ripiego']);
  assert.deepEqual([A.roleOf(0,1),A.roleOf(0,2),A.roleOf(1,2)],['Principale','Principale','Ripiego']);
});

test('dashboard formats: tokens, durations, rates and error kinds in Italian',()=>{
  assert.deepEqual([A.tokens(0),A.tokens(950),A.tokens(1250),A.tokens(2400000),A.tokens(null)],['0','950','1,3 K','2,4 M','—']);
  assert.deepEqual([A.duration(820),A.duration(1500),A.duration(null)],['820 ms','1,5 s','—']);
  assert.deepEqual([A.percent(0.75),A.percent(1),A.percent(null)],['75 %','100 %','—']);
  assert.equal(A.outcomeLabel('retry'),'Servizio non disponibile');
  assert.equal(A.outcomeLabel('nuovo'),'nuovo');                                          // an unknown kind is shown as it is
});

const stats=(over={})=>({range:'24h',bucket_ms:3600000,models:['a','b'],totals:{requests:4,ok:3,errors:1,input_tokens:350,output_tokens:100,success_rate:0.75,avg_latency_ms:1500},
  errors_by_kind:{retry:1},recent_errors:[],series:[
    {t:Date.UTC(2026,10,13,8),requests:3,ok:2,errors:1,latency_ms:1200,by_model:{a:{requests:2,input_tokens:200,output_tokens:60},b:{requests:1,input_tokens:50,output_tokens:10}},by_error:{retry:1}},
    {t:Date.UTC(2026,10,13,9),requests:0,ok:0,errors:0,latency_ms:null,by_model:{},by_error:{}},
    {t:Date.UTC(2026,10,13,10),requests:1,ok:1,errors:0,latency_ms:2500,by_model:{a:{requests:1,input_tokens:100,output_tokens:30}},by_error:{}}],...over});

test('dashboard charts: successes, errors by kind, per-model stacks and latency',()=>{
  const s=stats(),req=A.requestsChart(s);
  assert.deepEqual([req.ok,req.errors,req.rate],[[2,0,1],[1,0,0],[67,null,100]]);                // an empty hour has no rate, not 0 %
  const err=A.errorsChart(s);
  assert.deepEqual(err.kinds.map(k=>[k.kind,k.label,k.data]),[['retry','Servizio non disponibile',[1,0,0]]]);
  const calls=A.modelChart(s,'requests');
  assert.deepEqual(calls.sets.map(x=>[x.model,x.label,x.index,x.data]),[['a','A',0,[2,0,1]],['b','B',1,[1,0,0]]]);
  assert.deepEqual(A.modelChart(s,'input_tokens').sets[0].data,[200,0,100]);
  assert.deepEqual(A.modelChart(stats({series:[]}),'requests').sets,[]);                       // a model that never answered has no stack
  assert.deepEqual(A.latencyChart(s).data,[1200,null,2500]);
  assert.equal(req.labels.length,3);
  assert.match(A.bucketLabel(Date.UTC(2026,10,13,8),'30d'),/^\d\d\/11$/);
  assert.match(A.bucketLabel(Date.UTC(2026,10,13,8),'7d'),/^\d\d\/11 \d\d:00$/);
  assert.match(A.bucketLabel(Date.UTC(2026,10,13,8),'1h'),/^\d\d:\d\d$/);
});

test('dashboard cards: totals of the range plus today\'s quota',()=>{
  const now=Date.UTC(2026,10,13,12,0),status={resets_at_ms:now+(5*60+7)*60000,models:[{remaining_today:12,daily_cap:16},{remaining_today:4,daily_cap:16}]};
  const k=A.kpis(stats(),status,now);
  assert.deepEqual([k.requests.value,k.success.value,k.errors.value,k.input.value,k.output.value,k.latency.value],['4','75 %','1','350','100','1,5 s']);
  assert.equal(k.errors.note,'Servizio non disponibile: 1');
  assert.deepEqual([k.quota.value,k.quota.note,k.reset.value],['16','su 32 consentite oggi','tra 5 h 07 min']);
  const empty=A.kpis(stats({totals:{requests:0,ok:0,errors:0,input_tokens:0,output_tokens:0,success_rate:null,avg_latency_ms:null},errors_by_kind:{}}),null,now);
  assert.deepEqual([empty.success.value,empty.latency.value,empty.errors.note,empty.quota.value],['—','—','Nessun errore nel periodo','—']);
});

test('the assistant page has a customizable grid like the other pages, with every section in the catalog',()=>{
  const source=fs.readFileSync(path.join(__dirname,'../../gui/wave/src/assistant.js'),'utf8'),html=fs.readFileSync(path.join(__dirname,'../../gui/wave/src/assistant-content.html'),'utf8');
  assert.match(source,/new root\.WaveLayoutGrid\.LayoutGrid\(\{key:'assistant',container:\$\('ai-layout'\),catalog:LAYOUT,barHost:\$\('ai-page-bar'\)\}\)/);
  const els=[...source.matchAll(/el:'([a-z-]+)'/g)].map(m=>m[1]);
  assert.ok(els.length>=19);
  for(const el of els)assert.match(html,new RegExp(`id="${el}"`),el);                           // no catalog entry points at nothing
  for(const section of html.match(/<(?:section|article) id="ai-[a-z-]+"/g))assert.ok(els.includes(section.match(/id="([^"]+)"/)[1]),section);   // and no section is left out
});

test('WI-132: the assistant has a card in the trip detail and in the Live home, both in the customizable grids',()=>{
  const src=name=>fs.readFileSync(path.join(__dirname,'../../gui/wave/src',name),'utf8');
  const trips=src('trips.js'),tripsHtml=src('trips-content.html'),home=src('live-home.js'),liveHtml=src('live-content.html');
  assert.match(tripsHtml,/<section id="trip-ai-card"[^>]*>[\s\S]*?<div id="trip-ai-host" class="trip-ai"><\/div>/);
  assert.match(trips,/\{id:'ai',el:'trip-ai-card',label:"Commento dell'assistente"/);                    // in the catalog, so it can be moved or hidden
  assert.match(trips,/host\.replaceChildren\(\);delete host\.dataset\.aiMounted;\s*root\.WaveAiInsight\?\.mount\(host,\{device,trip:id\}\)/);   // one trip after another: emptied first
  assert.ok(trips.indexOf('mountAssistant(device,id);')<trips.indexOf('state.detail=detail;'));
  assert.match(liveHtml,/<section id="lt-ai-card"[\s\S]*?<div id="lt-ai-host" class="trip-ai"><\/div>/);
  assert.match(home,/\{id: 'assistant', el: 'lt-ai-card', label: "Commento dell'assistente"/);
  assert.match(home,/host\.dataset\.trip === String\(trip\.id\)\) return;/);                                // refilled only when the last trip changes
  for(const name of ['trip.html','trips.html'])assert.match(page(name),/id="trip-ai-card"/,name);
  assert.match(page('live.html'),/id="lt-ai-card"/);
  assert.doesNotMatch(tripsHtml+src('guide-content.html'),/salvati (solo )?in questo browser/);            // the stars live in the database now
});

test('WI-140: coaching rows show each habit against the driver\'s own usual, worst first, then the strength',()=>{
  const coaching={status:'ok',baseline_trips:8,goal:{area:'braking',text:'Frenate decise: restare sotto 5 ogni 100 km'},
    focus:[{area:'braking',label:'Frenate decise',unit:'ogni 100 km',value:15,usual:5,percent:200,trend:'in peggioramento'}],
    strengths:[{area:'idle',label:'Motore acceso da fermo',unit:'% del viaggio',value:0.5,usual:4.25,percent:88,trend:null}]};
  const rows=I.coachRows(coaching);
  assert.deepEqual(rows.map(r=>r.kind),['focus','strength']);
  assert.deepEqual(rows[0],{kind:'focus',label:'Frenate decise',value:'15 ogni 100 km',usual:'5',change:'+200 %',trend:'sta peggiorando'});
  assert.deepEqual([rows[1].value,rows[1].usual,rows[1].change,rows[1].trend],['0,5 % del viaggio','4,3','−88 %','']);
  assert.deepEqual(I.coachRows({status:'few_trips',focus:[],strengths:[]}),[]);
  assert.deepEqual(I.coachRows(null),[]);
});

test('WI-140: the coach says why it has nothing to compare, or that the trip was in line',()=>{
  assert.match(I.coachNote({status:'few_trips',focus:[],strengths:[]}),/almeno 3 viaggi/);
  assert.match(I.coachNote({status:'too_short',focus:[],strengths:[]}),/troppo breve/);
  assert.match(I.coachNote({status:'ok',focus:[],strengths:[]}),/in linea con il tuo solito/);
  assert.equal(I.coachNote({status:'ok',focus:[{}],strengths:[]}),'');
  assert.equal(I.coachNote(null),'');
});

test('WI-140: the comment card asks the coaching route (no model) and ignores a stale render',()=>{
  const src=fs.readFileSync(path.join(__dirname,'../../gui/wave/src/ai-insight.js'),'utf8');
  assert.match(src,/\/trips\/\$\{ctx\.trip\}\/coaching/);
  assert.equal((src.match(/host\.dataset\.renderId=String\(\+\+renderSeq\)/g)||[]).length,3);   // insight, empty and waiting each invalidate a pending coach
  assert.match(src,/host\.dataset\.renderId!==mine/);
});

test('WI-139: the page asks the backend and shows each outcome in plain words',()=>{
  assert.deepEqual(A.askOutcome(200,{status:'ok',answer:'Hai speso 112,40 €.'}),{kind:'ok',text:'Hai speso 112,40 €.'});
  assert.deepEqual(A.askOutcome(200,{status:'empty',answer:'Non ho viaggi questo mese.'}),{kind:'soft',text:'Non ho viaggi questo mese.'});
  assert.deepEqual(A.askOutcome(200,{status:'unsupported',answer:''}),{kind:'soft',text:'Non ho trovato una risposta.'});
  assert.equal(A.askOutcome(409,{error:'ai_disabled'}).kind,'error');
  assert.match(A.askOutcome(409,null).text,/spento/);
  assert.equal(A.askOutcome(503,{status:'unavailable',answer:'Riprova tra poco.'}).text,'Riprova tra poco.');
  assert.match(A.askOutcome(400,null).text,/3 e 300/);
  assert.match(A.askOutcome(404,null).text,/dispositivo/);
  assert.equal(A.askOutcome(0,null).kind,'error');                                              // network down
  assert.ok(A.ASK_EXAMPLES.length>=5&&A.ASK_EXAMPLES.every(q=>q.length>=3&&q.length<=300));
});

test('WI-139: the question log is newest first, bounded, and an answer replaces its pending line',()=>{
  let log=[];
  for(let i=1;i<=14;i++)log=A.askLog(log,{id:i,question:`q${i}`});
  assert.equal(log.length,12);
  assert.equal(log[0].id,14);
  const done=A.askLog(log,{id:14,question:'q14',text:'risposta'});
  assert.equal(done.length,12);
  assert.equal(done[0].text,'risposta');
});

test('WI-139: the ask card is on the page, first in the grid, and posts to /api/insights/ask',()=>{
  const source=fs.readFileSync(path.join(__dirname,'../../gui/wave/src/assistant.js'),'utf8'),html=fs.readFileSync(path.join(__dirname,'../../gui/wave/src/assistant-content.html'),'utf8');
  for(const id of ['ai-ask','ai-ask-form','ai-ask-input','ai-ask-send','ai-ask-chips','ai-ask-log'])assert.match(html,new RegExp(`id="${id}"`),id);
  assert.match(html,/maxlength="300"/);
  assert.match(source,/fetch\('\/api\/insights\/ask'/);
  assert.match(source,/\{id:'ask',el:'ai-ask'[^}]*x:0,y:0,w:12/);
});

test('test mode: a row says what worked and why the rest did not',()=>{
  assert.equal(A.testOutcome({ok:true,latency_ms:2500,output_tokens:40}).text,'Funziona · 2,5 s · 40 token scritti');
  assert.deepEqual(A.testOutcome({ok:false,outcome:'gone',detail:'HTTP 404'}),{kind:'error',text:'Modello non trovato · HTTP 404'});
  assert.equal(A.testOutcome({ok:false,outcome:'budget'}).text,'Tetto giornaliero raggiunto');
  assert.equal(A.testOutcome(null).kind,'error');
});
