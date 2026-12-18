const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const S=require('../../gui/wave/src/system.js');
const page=name=>fs.readFileSync(path.join(__dirname,'../../backend/static',name),'utf8');
const GB=2**30,MIN=60000;

const status=(over={})=>({generated_ms:0,uptime_ms:3*3600000,overall:{level:'ok',warnings:0,critical:0},
  data:{db_bytes:10*GB,wal_bytes:GB/2,disk_free_bytes:40*GB,disk_total_bytes:100*GB,rss_bytes:200*2**20,load1:0.42,messages_24h:1234,growth_bytes_per_day:GB/10,days_to_full:400,
    queue_depth:2,queue_capacity:64,lag_ms:12},devices:[{device_id:'dev-1',last_seen_ms:1,age_ms:5000}],checks:[],caches:[],components:[],...over});

test('formats: sizes, spans and durations in Italian',()=>{
  assert.deepEqual([S.bytes(512),S.bytes(1536),S.bytes(5*GB),S.bytes(250*2**20),S.bytes(null),S.bytes(-2048)],['512 B','1,5 KB','5,0 GB','250 MB','—','-2,0 KB']);
  assert.deepEqual([S.span(12000),S.span(5*MIN),S.span(3*3600000),S.span(5*86400000),S.span(null)],['12 s','5 min','3 h','5 giorni','—']);
  assert.deepEqual([S.duration(12),S.duration(1500),S.duration(null)],['12 ms','1,5 s','—']);
  assert.deepEqual([S.levelText('ok'),S.levelText('warning'),S.levelText('critical'),S.levelText('x')],['In regola','Attenzione','Problema','x']);
});

test('cards: the eight numbers of the system with their notes',()=>{
  const k=S.kpis(status());
  assert.deepEqual([k.overall.value,k.data.value,k.ingest.value,k.db.value,k.disk.value,k.queue.value,k.memory.value,k.uptime.value],
    ['Tutto a posto','5 s fa','1234','10,5 GB','40 % libero','2/64','200 MB','3 h']);
  assert.equal(k.db.note,'+102 MB al giorno');
  assert.equal(k.disk.note,'40,0 GB liberi');                                          // 400 days away is not worth saying
  assert.equal(k.queue.note,'ritardo 12 ms');
  assert.match(k.memory.note,/0,42/);
  const bad=S.kpis(status({overall:{level:'critical',warnings:2,critical:1},data:{...status().data,days_to_full:20,growth_bytes_per_day:null,messages_24h:null,
    queue_capacity:0,rss_bytes:null,load1:null},devices:[{device_id:'dev-1',last_seen_ms:1,age_ms:6*3600000}]}));
  assert.deepEqual([bad.overall.value,bad.overall.note],['1 problema','e 2 avvisi']);
  assert.match(bad.disk.note,/pieno tra circa 20 giorni/);
  assert.equal(bad.db.note,'Crescita non ancora misurabile');
  assert.deepEqual([bad.ingest.value,bad.queue.value,bad.memory.value],['—','—','—']);
  assert.deepEqual([bad.data.value,bad.data.note],['6 h fa',"L'auto è ferma: normale"]);
  assert.equal(S.kpis(status({overall:{level:'warning',warnings:1,critical:0}})).overall.value,'1 avviso');
  assert.equal(S.kpis(status({devices:[]})).data.value,'—');
  assert.equal(S.kpis(status({devices:[{device_id:'d',last_seen_ms:1,age_ms:500}]})).data.value,'adesso');
});

const history=(over={})=>({range:'24h',first_sample_ms:1,bucket_ms:900000,series:[
  {t:Date.UTC(2026,10,13,8),messages_per_min:12,db_bytes:100,wal_bytes:5,disk_free_bytes:900,rss_bytes:50,queue_max:3,lag_max_ms:20,dropped:1,rejected:0,storage_errors:0,connected_pct:100},
  {t:Date.UTC(2026,10,13,9),messages_per_min:null,db_bytes:null,wal_bytes:null,disk_free_bytes:null,rss_bytes:null,queue_max:null,lag_max_ms:null,dropped:0,rejected:0,storage_errors:0,connected_pct:null}],...over});

test('charts: one series per metric, gaps stay gaps, and a chart knows when it has nothing to draw',()=>{
  const h=history();
  assert.deepEqual(S.ingestChart(h).data,[12,null]);
  assert.deepEqual([S.dbChart(h).db,S.dbChart(h).wal],[[100,null],[5,null]]);
  assert.deepEqual([S.diskChart(h).data,S.memoryChart(h).data],[[900,null],[50,null]]);
  assert.deepEqual([S.queueChart(h).queue,S.queueChart(h).lag],[[3,null],[20,null]]);
  const m=S.mqttChart(h);
  assert.deepEqual([m.up,m.dropped,m.rejected,m.errors],[[100,null],[1,0],[0,0],[0,0]]);
  assert.equal(S.ingestChart(h).labels.length,2);
  assert.equal(S.has([null,undefined]),false);assert.equal(S.has([null,0]),true);                // zero is a reading, null is not
  assert.match(S.bucketLabel(Date.UTC(2026,10,13,8),'7d'),/^\d\d\/11 \d\d:00$/);
  assert.match(S.bucketLabel(Date.UTC(2026,10,13,8),'1h'),/^\d\d:\d\d$/);
  assert.match(S.note({first_sample_ms:null}),/appena iniziato/);
  assert.match(S.note(h),/Un campione ogni minuto/);
});

test('the system page is generated, in the menu above Debug, and every section is in the layout catalog',()=>{
  const html=page('system.html');
  assert.match(html,/<title>WAVE · Sistema<\/title>/);
  assert.match(html,/<li class="active"><a href="\/system" aria-current="page"/);
  assert.match(html,/href="\/system"[^>]*><i class="fa-solid fa-heart-pulse"/);                 // the role nav.system
  const order=['/gui/js/layout-grid.js','/gui/js/car208.js','/gui/js/system.js'].map(f=>html.indexOf(f));
  assert.ok(order.every(i=>i>0)&&order[0]<order[1]&&order[1]<order[2]);
  assert.match(html,/chartjs\/chart\.umd/);
  for(const name of ['live.html','trips.html','assistant.html','costs.html','settings.html','guide.html']){
    const other=page(name);
    assert.match(other,/href="\/system"/,name);
    assert.ok(other.indexOf('href="/system"')<other.indexOf('href="/debug"'),name);
  }
  const source=fs.readFileSync(path.join(__dirname,'../../gui/wave/src/system.js'),'utf8'),content=fs.readFileSync(path.join(__dirname,'../../gui/wave/src/system-content.html'),'utf8');
  assert.match(source,/new root\.WaveLayoutGrid\.LayoutGrid\(\{key:'system',container:\$\('sys-layout'\),catalog:LAYOUT,barHost:\$\('sys-page-bar'\)\}\)/);
  const els=[...source.matchAll(/{id:'[a-z-]+',el:'([a-z-]+)'/g)].map(m=>m[1]);
  assert.equal(els.length,20);
  for(const el of els)assert.match(content,new RegExp(`id="${el}"`),el);
  for(const section of content.match(/<(?:section|article) id="sys-[a-z-]+"/g))assert.ok(els.includes(section.match(/id="([^"]+)"/)[1]),section);
  for(const id of ['sys-presets','sys-refresh','sys-checks','sys-components','sys-devices-body','sys-caches-body',...['ingest','db','disk','queue','memory','mqtt'].map(k=>`sys-${k}-canvas`)])assert.match(content,new RegExp(`id="${id}"`),id);
});
