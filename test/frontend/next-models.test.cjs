const test=require('node:test');
const assert=require('node:assert/strict');
const m=require('../../gui/wave/src/next/models.js');

test('system formats: bytes, durations and spans read like the classic page',()=>{
  assert.equal(m.bytes(1536),'1,5 KB');
  assert.equal(m.bytes(120_000_000),'114 MB');
  assert.equal(m.bytes(NaN),'—');
  assert.equal(m.span(45_000),'45 s');
  assert.equal(m.span(5*60_000),'5 min');
  assert.equal(m.span(3*86_400_000),'3 giorni');
  assert.equal(m.duration(850),'850 ms');
  assert.equal(m.duration(2300),'2,3 s');
});

test('the eight system cards say "Tutto a posto" or count the problems',()=>{
  const base={data:{db_bytes:1e8,wal_bytes:1e6,disk_free_bytes:5e10,disk_total_bytes:2.5e11,messages_24h:100,queue_capacity:1000,queue_depth:2,lag_ms:40},devices:[{device_id:'d',age_ms:1000}],uptime_ms:7200000};
  const ok=m.systemKpis({...base,overall:{level:'ok',warnings:0,critical:0}});
  assert.equal(ok.length,8);
  assert.equal(ok[0][1],'Tutto a posto');
  assert.equal(ok[1][1],'adesso');
  assert.equal(m.systemKpis({...base,overall:{level:'critical',warnings:1,critical:2}})[0][1],'2 problemi');
  assert.equal(m.systemKpis({...base,overall:{level:'warning',warnings:1,critical:0}})[0][1],'1 avviso');
});

test('assistant: quota meter states, roles and test outcomes',()=>{
  assert.equal(m.meter({calls_today:5,daily_limit:20,daily_cap:16,remaining_today:11,exhausted:false}).state,'ok');
  assert.equal(m.meter({calls_today:16,daily_limit:20,daily_cap:16,remaining_today:0,exhausted:false}).state,'capped');
  assert.equal(m.meter({calls_today:20,daily_limit:20,daily_cap:16,remaining_today:0,exhausted:true}).remaining,0);
  assert.equal(m.meter({calls_today:1,daily_limit:20,daily_cap:16,remaining_today:9,disabled:'chiave'}).state,'disabled');
  assert.deepEqual([0,1,2].map(i=>m.roleOf(i,3)),['Principale','Alternativo','Ripiego']);
  assert.equal(m.roleOf(0,1),'Principale');
  assert.equal(m.testOutcome({ok:true,latency_ms:900,output_tokens:12}).text,'Funziona · 900 ms · 12 token scritti');
  assert.equal(m.testOutcome({ok:false,outcome:'timeout',detail:'30 s'}).text,'Nessuna risposta in tempo · 30 s');
  assert.equal(m.testOutcome(null).kind,'error');
  assert.equal(m.resetIn(90*60000,0),'tra 1 h 30 min');
});

test('notifications: rule text, cooldown and channel states',()=>{
  assert.equal(m.describeRule({metric_label:'Carburante',operator:'<',threshold:15,unit:'%'}),'Carburante minore di 15 %');
  assert.equal(m.describeRule({metric_label:'Velocità',operator:'>=',threshold:12.5,unit:''}),'Velocità almeno 12,5');
  assert.equal(m.cooldownLabel(900),'ogni 15 minuti finché persiste');
  assert.equal(m.cooldownLabel(0),'una sola volta per superamento');
  assert.match(m.channelText(null),/non configurato/);
  assert.match(m.channelText({enabled:true,pending:1,failed:0,public_link:true,lan_link:false}),/1 in coda.*link a casa mancante/);
  assert.equal(m.switchLabel('trip_ai','enabled'),'Scrivi dopo ogni viaggio');
  assert.equal(m.switchLabel('esp_offline','push'),'Telefono');
});

test('coach: message by mood, weekly buckets and outcome counts',()=>{
  const ov={kpis:{judged:0},habits:[],to_work_on:[],mood:'neutro'};
  assert.match(m.coachMessage(ov).text,/almeno 4/);
  const habits=[{area:'brake',label:'Frenate decise'}];
  assert.match(m.coachMessage({kpis:{judged:5,streak:3,in_line_percent:80},habits,to_work_on:['brake'],mood:'contento'}).text,/Gli ultimi 3 viaggi/);
  assert.match(m.coachMessage({kpis:{judged:5,streak:0,in_line_percent:40},habits,to_work_on:['brake'],mood:'preoccupato'}).text,/frenate decise/);
  const monday=new Date(2026,10,9,10).getTime(),tuesday=new Date(2026,10,10,10).getTime(),nextWeek=new Date(2026,10,16,10).getTime();
  const w=m.weeklyBuckets([[monday,0,0,true],[tuesday,2,0,true],[nextWeek,0,1,true],[nextWeek,0,0,false]]);
  assert.deepEqual([w.inLine,w.toFix],[[1,1],[1,0]]);
  assert.deepEqual(m.outcomeBuckets([[1,0,0,true],[1,1,0,true],[1,0,0,false]]),[1,1,1]);
});

test('maneuvers: names, durations, quality and summary',()=>{
  assert.equal(m.MAN_TYPES[1],'Frenata');
  assert.equal(m.manDuration(800),'800 ms');
  assert.equal(m.manDuration(2400),'2,4 s');
  assert.equal(m.manDuration(null),'Non disponibile');
  const lines=m.qualityLines({quality:{flags:1|8,data_incomplete:true,missed_samples:3},trace:{status:'incomplete'}});
  assert.ok(lines.includes('Segnale perso durante la manovra'));
  assert.ok(lines.includes('Traccia incompleta'));
  assert.match(lines[0],/Dati incompleti/);
  assert.equal(m.manSummary({total:3,by_type:{BRAKING:{MEDIUM:2},STEERING:{LOW:1}}}),'3 manovre · Frenate: 2 · Sterzate: 1');
  assert.equal(m.manSummary(null),'Nessuna manovra registrata');
  assert.equal(m.manPosition({start_position:{lat_e7:411100000,lon_e7:128800000}}),'41,11, 12,88');
});
