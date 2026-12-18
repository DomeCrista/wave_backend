const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const C=require('../../gui/wave/src/coaching.js'),L=require('../../gui/wave/src/loading.js');
const src=name=>fs.readFileSync(path.join(__dirname,'../../gui/wave/src',name),'utf8');
const page=name=>fs.readFileSync(path.join(__dirname,'../../backend/static',name),'utf8');

const habit=(area,over={})=>({area,label:{braking:'Frenate decise',idle:'Motore acceso da fermo',fast:'Tempo oltre 130 km/h'}[area],unit:'ogni 100 km',tip:`consiglio ${area}`,trips:8,
  worse_trips:3,better_trips:1,trend:'in peggioramento',usual:5,median:6,series:[{start_ms:Date.UTC(2026,10,2,8),value:5,usual:5,status:'ok'},{start_ms:Date.UTC(2026,10,3,8),value:15,usual:5,status:'worse'}],...over});
const overview=(over={})=>({device_id:'dev',kpis:{trips:12,judged:8,in_line_percent:62,streak:1,improving:1,worsening:1,focus_area:'braking'},mood:'neutro',
  goal:{area:'braking',text:'Frenate decise: tornare al tuo solito (5 ogni 100 km)'},habits:[habit('braking'),habit('idle',{trend:'in miglioramento',worse_trips:0,better_trips:4})],
  to_work_on:['braking'],strengths:['idle'],trips:[],timeline:[],...over});

test('WI-141: the six cards say the numbers in words',()=>{
  const k=C.kpiCards(overview());
  assert.deepEqual([k.trips.value,k.line.value,k.streak.value,k.improving.value,k.worsening.value,k.focus.value],['12','62 %','1','1','1','Frenate decise']);
  assert.equal(k.trips.note,'8 confrontati col tuo solito');
  assert.equal(k.streak.note,'viaggio senza correzioni');
  assert.equal(k.improving.note,'motore acceso da fermo');
  assert.equal(k.worsening.note,'frenate decise');
  assert.equal(k.focus.note,'Frenate decise: tornare al tuo solito (5 ogni 100 km)');
  const none=C.kpiCards(overview({kpis:{trips:2,judged:0,in_line_percent:null,streak:0,improving:0,worsening:0,focus_area:null},goal:null,habits:[]}));
  assert.deepEqual([none.line.value,none.focus.value,none.focus.note,none.improving.note],['—','—','nessuna abitudine da correggere','nessuna']);
});

test('WI-141: the coach picks a mood and a sentence from the data, honest when it knows little',()=>{
  assert.match(C.petMessage(overview({kpis:{trips:2,judged:0},to_work_on:[]})).text,/almeno 4/);
  const happy=C.petMessage(overview({mood:'contento',kpis:{trips:10,judged:8,in_line_percent:90,streak:5}}));
  assert.deepEqual([happy.mood,happy.text],['contento','Ottimo lavoro! Gli ultimi 5 viaggi sono in linea col tuo solito.']);
  assert.match(C.petMessage(overview({mood:'contento',kpis:{trips:10,judged:8,in_line_percent:75,streak:1}})).text,/75 %/);
  const worried=C.petMessage(overview({mood:'preoccupato',to_work_on:['braking','idle']}));
  assert.deepEqual([worried.mood,worried.text],['preoccupato','Ultimamente qualcosa è scappato: lavoriamo su frenate decise e motore acceso da fermo.']);
  assert.equal(C.petMessage(overview()).text,'Sei quasi in linea col tuo solito: occhio a frenate decise.');
  assert.match(C.petMessage(overview({to_work_on:[]})).text,/nessuna abitudine fuori/);
  assert.deepEqual(Object.keys(C.MOOD_ICON).sort(),['contento','neutro','preoccupato']);
});

test('WI-141: habit lists, bars and the trend line carry the backend numbers',()=>{
  const work=C.habitCard(habit('braking'),'work');
  assert.equal(work.line,'3 viaggi su 8 peggiori del solito · tuo solito 5 ogni 100 km');
  assert.equal(work.tip,'consiglio braking');
  assert.equal(work.trendClass,'status--denied');
  assert.equal(C.habitCard(habit('idle',{better_trips:1}),'strength').line.startsWith('1 viaggio su 8 migliori'),true);
  assert.equal(C.habitCard(habit('idle'),'strength').tip,'');
  const bars=C.habitsChart(overview());
  assert.deepEqual([bars.labels,bars.better,bars.worse,bars.ok],[['Frenate decise','Motore acceso da fermo'],[1,4],[3,0],[4,4]]);
  const trend=C.trendChart(habit('braking'));
  assert.deepEqual([trend.values,trend.usual,trend.colors],[[5,15],[5,5],['#4272d7','#dc2626']]);
});

test('WI-141: trips are bucketed by calendar week and by outcome',()=>{
  const day=Date.UTC(2026,10,2,12);                       // a Monday, noon UTC: the same local day in any Italian offset
  const timeline=[[day,0,0,1],[day+86400000,2,0,1],[day+8*86400000,0,1,1],[day+9*86400000,0,0,0]];
  const weeks=C.weeklyBuckets(timeline);
  assert.deepEqual([weeks.inLine,weeks.toFix],[[1,1],[1,0]]);
  assert.equal(weeks.labels.length,2);
  assert.deepEqual(C.outcomeBuckets(timeline),[2,1,1]);
  assert.deepEqual(C.weeklyBuckets([]),{labels:[],inLine:[],toFix:[]});
});

test('WI-141: the chat shows each outcome of the question in plain words',()=>{
  assert.deepEqual(C.askOutcome(200,{status:'ok',answer:'Obiettivo: …'}),{kind:'ok',text:'Obiettivo: …'});
  assert.equal(C.askOutcome(200,{status:'empty',answer:'Servono più viaggi.'}).kind,'soft');
  assert.match(C.askOutcome(409,null).text,/spento/);
  assert.equal(C.askOutcome(503,null).kind,'error');
  assert.match(C.askOutcome(400,null).text,/3 e 300/);
  assert.equal(C.askOutcome(0,null).kind,'error');
  assert.ok(C.SUGGESTIONS.length>=4&&C.SUGGESTIONS.every(q=>q.length>=3&&q.length<=300));
});

test('WI-141: the generated page has the coach, the cards, the charts and the lists, and the menu leads to it',()=>{
  const html=page('coaching.html');
  assert.match(html,/<title>WAVE · Coaching<\/title>/);
  assert.match(html,/\/gui\/js\/coaching\.js/);
  assert.match(html,/<li class="active"><a href="\/coaching" aria-current="page"><i class="fa-solid fa-bullseye"/);
  const body=src('coaching-content.html'),js=src('coaching.js');
  const els=[...js.matchAll(/el:'(co-[a-z-]+)'/g)].map(m=>m[1]);
  assert.ok(els.length>=15);
  for(const el of els)assert.match(body,new RegExp(`id="${el}"`),el);                                       // no catalog entry points at nothing
  for(const section of body.match(/<(?:section|article) id="co-[a-z-]+"(?=[^>]*layout-card|[^>]*stat-card)/g))assert.ok(els.includes(section.match(/id="([^"]+)"/)[1]),section);
  for(const id of ['co-habits-canvas','co-trend-canvas','co-timeline-canvas','co-outcome-canvas','co-pet-fab','co-chat','co-chat-form','co-habit-select'])assert.match(html,new RegExp(`id="${id}"`),id);
  assert.match(js,/fetch\(`\/api\/insights\/coaching\?/);
  assert.match(js,/fetch\('\/api\/insights\/ask'/);
  for(const name of ['live.html','trips.html','assistant.html','costs.html','settings.html','guide.html','system.html'])assert.match(page(name),/href="\/coaching"/,name);
});

test('WI-141: skeletons and chart motion are loaded on every page and used by the dashboards',()=>{
  for(const name of ['live.html','trips.html','assistant.html','coaching.html','costs.html','maintenance.html','system.html','notifications.html','settings.html']){
    const html=page(name);
    assert.ok(html.indexOf('/gui/js/chart.umd')<0||html.indexOf('chartjs/chart.umd')<html.indexOf('/gui/js/loading.js'),name);   // Chart.js first, so its defaults can be set
    assert.match(html,/\/gui\/js\/loading\.js/,name);
  }
  for(const file of ['assistant.js','costs.js','system.js','coaching.js'])assert.match(src(file),/WaveLoading/,file);
  assert.match(src('maintenance.js'),/WaveLoading\.kpi/);
  for(const file of ['assistant-content.html','costs-content.html','system-content.html','maintenance-content.html','notifications-content.html','coaching-content.html'])
    assert.match(src(file),/data-skeleton-rows="\d"/,file);
});

test('WI-141: every chart animates (except live streaming and zoom), unless the user asks for less motion',()=>{
  assert.deepEqual(L.chartAnimation(false),{duration:700,easing:'easeOutQuart'});
  assert.equal(L.chartAnimation(true),false);
  for(const file of ['assistant.js','costs.js','system.js','coaching.js','driving.js','maneuvers.js','trips.js','live-home.js'])assert.doesNotMatch(src(file),/animation:\s*false/,file);
  assert.match(src('chart.js'),/animation:false/);                   // the live streaming charts stay instant
});

test('WI-141: the standard layout has no overlaps or gaps, fills the 12 columns row by row, and the grid CSS knows the page',()=>{
  const G=require('../../gui/wave/src/layout-grid.js'),js=src('coaching.js');
  const catalog=Function(`return ${js.match(/const LAYOUT=(\[[\s\S]*?\]);/)[1]}`)();
  const items=G.normalize(null,catalog).items;
  for(const t of catalog){const placed=items.find(i=>i.id===t.id);assert.deepEqual([placed.x,placed.y,placed.w,placed.h],[t.x,t.y,t.w,t.h],t.id);}   // gravity moved nothing: no overlaps, no holes above a card
  const rows=new Map();
  for(const t of catalog)rows.set(t.y,(rows.get(t.y)||0)+t.w);
  for(const [y,width] of rows)assert.equal(width,12,`row at y=${y} fills the 12 columns`);
  assert.deepEqual(catalog.slice(0,2).map(t=>t.id),['hero','filters']);                                 // coach first
  assert.equal(catalog.filter(t=>t.id.startsWith('kpi-')).length,6);
  const scss=src('wave.scss');
  assert.match(scss,/#sys-layout, #co-layout\) \{ display: grid; grid-template-columns: repeat\(12/);   // without this the sections stack in one column even on a desktop
});
