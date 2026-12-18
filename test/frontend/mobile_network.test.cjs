const test = require('node:test');
const assert = require('node:assert/strict');
const {setup} = require('./harness.cjs');

function record(technology='4G',age='1000') {
  const observation = {has_observation:true,observed_uptime_ms:'9000',has_attempt:true,
    attempt_uptime_ms:'9000',attempt_status:'OK',absence_reason:'AVAILABLE',invalidated:false,age_ms:age};
  return {schema_version:4,boot_id:'1',trip_number:0,sequence_number:1,mobile_network:{present:true,ttl_ms:15000,
    power:{rssi_dbm:-73,csq_code:20,relation:'EXACT',observation:{...observation}},
    connection:{technology,cops_act:7,observation:{...observation}}}};
}
test('RSSI and every technology render together, without a request',()=>{
  const {app,nodes,requests}=setup();
  for(const technology of ['2G','3G','4G']) {
    app.state.record=record(technology);app.renderSummary();
    assert.equal(nodes.get('summary-rssi').textContent,'-73');
    assert.equal(nodes.get('summary-technology').textContent,technology);
  }
  assert.equal(requests.length,0);
});
test('CSQ boundaries have inequality, unknown is not zero or 2G',()=>{
  const {app}=setup();const e=record();
  for(const [relation,value,expected] of [['AT_MOST',-113,'≤-113'],['AT_LEAST',-51,'≥-51']]) {
    e.mobile_network.power.relation=relation;e.mobile_network.power.rssi_dbm=value;
    assert.equal(app.mobileNetworkCards(e)[0].value,expected);
  }
  e.mobile_network.power.rssi_dbm=null;e.mobile_network.power.csq_code=99;
  e.mobile_network.power.observation.absence_reason='UNKNOWN_VALUE';
  e.mobile_network.connection.technology=null;e.mobile_network.connection.observation.absence_reason='NOT_REPORTED';
  const cards=app.mobileNetworkCards(e);
  assert.equal(cards[0].value,'—');assert.equal(cards[0].label,'non disponibile');
  assert.equal(cards[1].value,'—');assert.equal(cards[1].label,'non riportato');
});
test('absence legacy/not provided/never/unsupported remain distinct',()=>{
  const {app}=setup();
  assert.equal(app.mobileNetworkCards(null)[0].label,'in attesa');
  assert.equal(app.mobileNetworkCards({schema_version:3})[0].label,'non presente nel trip');
  assert.equal(app.mobileNetworkCards({mobile_network:{present:false,absence_reason:'not_provided'}})[0].label,'non fornito');
  const e=record();e.mobile_network.power.rssi_dbm=null;
  e.mobile_network.power.observation.has_observation=false;
  e.mobile_network.power.observation.absence_reason='NEVER_OBSERVED';
  assert.equal(app.mobileNetworkCards(e)[0].label,'mai osservato');
  e.mobile_network.power.observation.absence_reason='NOT_SUPPORTED';
  e.mobile_network.power.observation.attempt_status='UNSUPPORTED';
  assert.equal(app.mobileNetworkCards(e)[0].label,'non supportato');
});
test('stale exact TTL, error and invalidation are independent',()=>{
  const {app}=setup();const e=record('4G','14999');
  e.mobile_network.power.observation.attempt_status='TIMEOUT';
  assert.equal(app.mobileNetworkCards(e)[0].label,'aggiornato');
  assert.match(app.mobileNetworkCards(e)[0].attempt,/timeout/);
  assert.equal(app.mobileNetworkCards(e,1)[0].label,'scaduto');
  assert.equal(app.mobileNetworkCards(e,1)[0].value,'-73');
  e.mobile_network.power.observation.invalidated=true;
  e.mobile_network.power.observation.absence_reason='NO_SERVICE';
  assert.equal(app.mobileNetworkCards(e)[0].label,'nessun servizio');
  assert.equal(app.mobileNetworkCards(e)[0].value,'—');
});
test('uint64 ages remain exact and malformed ages hide values',()=>{
  const {app}=setup();const e=record('4G','9007199254740993');
  assert.match(app.mobileNetworkCards(e)[0].age,/9007199254740,993/);
  e.mobile_network.power.observation.age_ms='-1';
  assert.equal(app.mobileNetworkCards(e)[0].label,'dato invalido');
  assert.equal(app.mobileNetworkCards(e)[0].value,'—');
});
test('replay freshness is frozen to the selected publish',()=>{
  const {app,nodes,context}=setup();context.performance={now:()=>900000};
  app.state.record=record();app.state.view='archive';app.renderSummary();
  assert.equal(nodes.get('summary-rssi-quality').textContent,'aggiornato');
  assert.match(nodes.get('summary-rssi-age').textContent,/Età al publish: 1,000 s/);
});
test('Live repeated cache and poll never reset monotonic ages',()=>{
  const {app,nodes,context}=setup();let now=0;context.performance={now:()=>now};
  app.state.view='live';app.state.record=record('4G','14000');
  app.state.liveSnapshot={online:true,age_ms:0};app.state.liveSnapshotAt=0;
  app.renderMobileNetwork();now=1000;
  // Even a new publish/poll incorrectly advertising a younger cache cannot renew it.
  app.state.record=record('4G','14000');app.state.record.sequence_number=2;
  app.state.liveSnapshotAt=now;app.renderMobileNetwork();
  assert.equal(nodes.get('summary-rssi-quality').textContent,'scaduto');
  assert.match(nodes.get('summary-rssi-age').textContent,/15,000 s/);
  app.state.record.mobile_network.power.observation.observed_uptime_ms='10000';
  app.state.record.mobile_network.power.observation.age_ms='0';app.renderMobileNetwork();
  assert.equal(nodes.get('summary-rssi-quality').textContent,'aggiornato');
  assert.equal(nodes.get('summary-technology-quality').textContent,'scaduto');
});
test('Live offline and device/context reset cannot retain previous network',()=>{
  const {app,nodes,context}=setup();let now=0;context.performance={now:()=>now};
  app.state.view='live';app.state.record=record();
  app.state.liveSnapshot={online:true,age_ms:0};app.state.liveSnapshotAt=0;
  app.renderMobileNetwork();now=2001;app.renderLiveBanner();
  assert.match(nodes.get('summary-rssi-quality').textContent,/ESP non in linea/);
  app.state.deviceId='B';app.state.contextGeneration++;app.state.record=null;app.renderMobileNetwork();
  assert.equal(nodes.get('summary-rssi').textContent,'—');
  app.state.record=record('2G','0');app.state.liveSnapshotAt=now;app.renderMobileNetwork();
  assert.match(nodes.get('summary-rssi-age').textContent,/0,000 s/);
});

test('RSSI bars use explicit RAT thresholds and text at every boundary',()=>{
  const {app,nodes,requests}=setup();
  for(const [technology,cases] of [
    ['4G',[[-113,1],[-95,1],[-94,2],[-85,3],[-75,4],[-65,4],[-64,5],[-51,5]]],
    ['2G',[[-113,1],[-110,1],[-109,2],[-100,3],[-85,4],[-70,5]]],
    ['3G',[[-113,1],[-110,1],[-109,2],[-100,3],[-85,4],[-70,5]]]
  ]) {
    for(const [dbm,level] of cases) {
      const e=record(technology);e.mobile_network.power.rssi_dbm=dbm;
      app.state.record=e;app.renderMobileNetwork();
      assert.equal(nodes.get('summary-rssi-strength').textContent,['','Molto debole','Debole','Discreto','Buono','Forte'][level]);
      for(let i=1;i<=5;i++) assert.equal(nodes.get(`rssi-bar-${i}`).className,i<=level?'is-lit':'');
    }
  }
  assert.equal(requests.length,0);
});

test('RSSI limits remain limits; missing, invalidated and unsupported never imply bars',()=>{
  const {app,nodes}=setup();
  const check=(e,label,lit)=>{
    app.state.record=e;app.renderMobileNetwork();
    assert.equal(nodes.get('summary-rssi-strength').textContent,label);
    assert.equal([1,2,3,4,5].filter(i=>nodes.get(`rssi-bar-${i}`).className==='is-lit').length,lit);
  };
  const e=record();e.mobile_network.power.relation='AT_MOST';e.mobile_network.power.rssi_dbm=-113;
  check(e,'Molto debole',1);
  e.mobile_network.power.relation='AT_LEAST';e.mobile_network.power.rssi_dbm=-51;check(e,'Forte',5);
  e.mobile_network.power.rssi_dbm=-80;check(e,'Limite RSSI',0);
  e.mobile_network.power.relation='EXACT';e.mobile_network.connection.technology=null;
  check(e,'Scala non disponibile',0);
  e.mobile_network.connection.technology='4G';e.mobile_network.connection.observation.invalidated=true;
  check(e,'Scala non disponibile',0);
  e.mobile_network.power.observation.invalidated=true;check(e,'Nessuna misura',0);
  check({schema_version:3},'Nessuna misura',0);check(null,'Nessuna misura',0);
  e.mobile_network.power.observation.invalidated=false;e.mobile_network.power.rssi_dbm=null;
  e.mobile_network.power.csq_code=99;e.mobile_network.power.observation.absence_reason='UNKNOWN_VALUE';
  check(e,'Nessuna misura',0);
});

test('RSSI bars lose fresh color on expired power or RAT and Live offline',()=>{
  const {app,nodes}=setup();const e=record('4G','15000');
  app.state.record=e;app.renderMobileNetwork();
  assert.equal(nodes.get('summary-rssi-strength').textContent,'Buono · scaduto');
  assert.match(nodes.get('summary-rssi-indicator').className,/is-muted/);
  e.mobile_network.power.observation.age_ms='0';app.renderMobileNetwork();
  assert.equal(nodes.get('summary-rssi-strength').textContent,'Buono · scaduto'); // RAT still expired.
  e.mobile_network.connection.observation.age_ms='0';app.renderMobileNetwork();
  assert.equal(nodes.get('summary-rssi-strength').textContent,'Buono');
  app.state.view='live';app.state.liveSnapshot={online:false,age_ms:0};app.renderMobileNetwork();
  assert.equal(nodes.get('summary-rssi-strength').textContent,'Buono · ultima lettura');
  assert.match(nodes.get('summary-rssi-indicator').className,/is-muted/);
});
