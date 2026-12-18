const {test}=require('node:test');
const assert=require('node:assert/strict');
require('../../gui/wave/src/maneuvers.js');
const m=globalThis.WaveManeuverModel;

const item=(extra={})=>({id:1,type:3,severity:3,duration_ms:2490,utc_start_ms:'1762200000000',
  start_position:{lat_e7:409611430,lon_e7:129186880,fix_age_ms:400},
  components:[{type:1,severity:2,start_offset_ms:0,duration_ms:1820,peak:5.2,signal_gap:false},
    {type:3,severity:3,start_offset_ms:570,duration_ms:710,peak:47.7,signal_gap:true}],
  quality:{flags:0,data_incomplete:false,missed_samples:0},trace:{status:'complete'},...extra});

test('labels cover the four maneuver types and three severities',()=>{
  assert.deepEqual([1,2,3,4].map(m.typeName),['Frenata','Accelerazione','Sterzata','Strattone']);
  assert.deepEqual([1,2,3].map(m.severityName),['Lieve','Media','Forte']);
  assert.equal(m.typeName(99),'Manovra');assert.equal(m.severityName(0),'Non disponibile');
});

test('missing values are never shown as zero',()=>{
  assert.equal(m.fmt(null),'Non disponibile');assert.equal(m.fmt(0),'0');
  assert.equal(m.duration(undefined),'Non disponibile');assert.equal(m.duration(850),'850 ms');
  assert.match(m.duration(2490),/2,49 s/);
  assert.equal(m.position({}),'Posizione non disponibile');
  assert.match(m.position(item()),/40,96114, 12,91869 · fix di 0,4 s/);
  assert.match(m.moment({utc_start_ms:null}),/Orario non disponibile/);
});

test('quality distinguishes complete data from lost signals and a missing trace',()=>{
  assert.deepEqual(m.qualityLines(item()),['Dati completi sui segnali usati','Traccia completa']);
  const bad=item({quality:{flags:1|16,data_incomplete:true,missed_samples:7},trace:{status:'absent'}});
  const lines=m.qualityLines(bad);
  assert.ok(lines.includes('Dati incompleti: alcuni segnali usati dalla manovra sono mancati'));
  assert.ok(lines.includes('7 campioni persi sui segnali usati'));
  assert.ok(lines.includes('Segnale perso durante la manovra'));
  assert.ok(lines.includes('Traccia non inviata (rete occupata)'));
  assert.equal(lines.at(-1),'Traccia non disponibile');
  assert.deepEqual(m.flagNames(0),[]);assert.equal(m.flagNames(255).length,8);
});

test('components carry units by metric family and the signal-lost marker',()=>{
  const rows=m.components(item());
  assert.equal(rows[0].label,'Frenata · Media');assert.match(rows[0].peak,/m\/s²/);
  assert.equal(rows[1].label,'Sterzata · Forte');assert.match(rows[1].peak,/m\/s³/);
  assert.deepEqual(rows.map(r=>r.gap),[false,true]);
});

test('trip summary text counts only types that occurred',()=>{
  assert.equal(m.summaryText(null),'Nessuna manovra registrata');
  const summary={total:3,by_type:{BRAKING:{LOW:1,MEDIUM:1,HIGH:0},ACCELERATION:{LOW:0,MEDIUM:0,HIGH:0},STEERING:{LOW:0,MEDIUM:0,HIGH:1}}};
  assert.equal(m.summaryText(summary),'3 manovre · Frenate: 2 · Sterzate: 1');
  assert.equal(m.summaryText({total:1,by_type:{}}),'1 manovra');
});

test('trace data keeps null samples as gaps and uses seconds from the start',()=>{
  const trace={t_ms:[-100,-50,0,50],channels:{pedal:{unit:'%',values:[40,null,null,42]},speed:{unit:'km/h',values:[80,79.5,79,78]}}};
  const chart=m.traceData(trace,['pedal','unknown','speed']);
  assert.deepEqual(chart.labels,[-0.1,-0.05,0,0.05]);
  assert.deepEqual(chart.datasets.map(d=>d.label),['Pedale acceleratore (%)','Velocità (km/h)']);
  assert.deepEqual(chart.datasets[0].data,[40,null,null,42]);
  assert.equal(chart.datasets[0].spanGaps,false);
});

test('map adapter converts e7 coordinates, keeps maneuver labels and skips maneuvers without position',()=>{
  const point=m.mapItem(item());
  assert.equal(point.title,'Sterzata · Forte');assert.equal(point.severity_label,'Forte');
  assert.ok(Math.abs(point.location.latitude-40.9611430)<1e-9&&Math.abs(point.location.longitude-12.9186880)<1e-9);
  assert.equal(point.id,1);assert.equal(point.maneuver.type,3);
  assert.equal(m.mapItem(item({start_position:null})),null);
  assert.equal(m.mapItem(item({start_position:{}})),null);
});

test('map severity keeps the order lieve < media < forte on the shared marker scale',()=>{
  const rank={3:3,1:2,2:1}; // live-map EVENT_RANK
  const sev=s=>rank[m.mapItem(item({severity:s})).event.severity];
  assert.ok(sev(1)<sev(2)&&sev(2)<sev(3));
});

test('Live: solo il boot in corso e solo con dati in diretta',()=>{
  const at=performance.now();
  const set=(snapshot,extra={})=>{globalThis.LiveDashboard={state:{snapshot,ageBase:0,at,...extra}};globalThis.LiveModel={LIVE_DEVICE_TIMEOUT_MS:2000};};
  set(null);assert.equal(m.liveBoot(),null,'nessun dato: niente da mostrare');
  set({boot_id:'17751967263997920269',online:true});assert.equal(m.liveBoot(),'17751967263997920269');
  set({boot_id:'1',online:false});assert.equal(m.liveBoot(),null,'ESP offline');
  set({boot_id:'1',online:true},{at:at-5000});assert.equal(m.liveBoot(),null,'ultimo dato scaduto');
  set({boot_id:'1',online:true},{ageBase:5000});assert.equal(m.liveBoot(),null,'dato già vecchio alla ricezione');
  delete globalThis.LiveDashboard;delete globalThis.LiveModel;
});
