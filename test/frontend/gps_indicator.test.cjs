const test = require('node:test');
const assert = require('node:assert/strict');
const {setup} = require('./harness.cjs');
const gps = (sats=9,mode=3) => ({fix_valid:true,fix_mode:mode,sats_total:sats,latitude:0,longitude:0,hdop:1.2});
const lit = nodes => [1,2,3,4,5].filter(i=>nodes.get(`gps-bar-${i}`).className==='is-lit').length;

test('GPS uses satellites involved in a valid fix, independent of LTE and without fetching',()=>{
  const {app,nodes,requests}=setup();
  for(const [sats,mode,level] of [[3,2,1],[4,3,2],[5,3,2],[6,3,3],[7,3,3],[8,3,4],[11,3,4],[12,3,5],[20,3,5]]) {
    app.state.record={gps:gps(sats,mode)};app.renderSummary();
    assert.equal(lit(nodes),level);
    assert.equal(nodes.get('summary-gps-strength').textContent,`Fix ${mode}D · ${sats} satelliti usati`);
    assert.equal(nodes.get('summary-gps-detail').textContent,'HDOP: 1.2');
    assert.equal(nodes.get('summary-gps-indicator').className.includes('is-fair'),mode===2);
  }
  assert.equal(requests.length,0);
});

test('GPS missing, no fix and malformed data cannot imply satellite reception',()=>{
  const {app,nodes}=setup();
  for(const [record,label] of [[null,'In attesa GPS'],[{},'Nessun dato GPS'],
    [{gps:{fix_valid:false,sats_total:15}},'Nessun fix'],
    ...[gps(3,3),gps(2,2),gps(9,1),gps(-1),gps(256),gps(4.5),{...gps(),latitude:91},
      {...gps(),longitude:181},{...gps(),latitude:NaN}].map(g=>[{gps:g},'Dati GPS incoerenti'])]) {
    app.state.record=record;app.renderSummary();
    assert.equal(lit(nodes),0);assert.equal(nodes.get('summary-gps-strength').textContent,label);
    assert.equal(nodes.get('summary-gps-detail').textContent,'');
  }
  for(const value of [0,-1,NaN,undefined]) {
    app.state.record={gps:{...gps(),hdop:value}};app.renderSummary();
    assert.equal(nodes.get('summary-gps-detail').textContent,'HDOP non disponibile');
  }
});

test('GPS Live expires through duplicate/pending banner updates; replay stays fixed',()=>{
  const {app,nodes,context}=setup();let now=0;context.performance={now:()=>now};
  app.state.view='live';app.state.record={gps:gps()};app.state.liveSnapshot={online:true,age_ms:0};app.state.liveSnapshotAt=0;
  app.renderLiveBanner();assert.equal(lit(nodes),4);
  now=2001;app.renderLiveBanner();
  assert.match(nodes.get('summary-gps-strength').textContent,/ultima lettura/);
  assert.match(nodes.get('summary-gps-indicator').className,/is-muted/);
  app.state.record={gps:{fix_valid:false}};app.renderLiveBanner();
  assert.equal(lit(nodes),0);assert.match(nodes.get('summary-gps-strength').textContent,/ESP non in linea/);
  app.state.view='archive';app.state.record={gps:gps()};now=999999;app.renderSummary();
  assert.equal(nodes.get('summary-gps-strength').textContent,'Fix 3D · 9 satelliti usati');
  assert.doesNotMatch(nodes.get('summary-gps-indicator').className,/is-muted/);
  app.state.record=null;app.renderSummary();assert.equal(lit(nodes),0);
});
