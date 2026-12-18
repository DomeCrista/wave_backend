const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('./harness.cjs');
const tick = () => new Promise(resolve => setImmediate(resolve));
const trip = { boot_id: '1', trip_number: 0 };
const snapshot = (sequence) => ({ boot_id: '1', trip_number: 0, sequence_number: sequence, age_ms: 0, online: true, publish: { sequence_number: sequence } });

test('device switch rejects old live and starts new live immediately', async () => {
  const {app, requests} = setup(); app.state.view = 'live';
  const old = app.pollLive(); const changed = app.changeDevice('B');
  assert.match(requests[1].url, /B\/live/);
  requests[1].reply(snapshot(2)); requests[2].reply({items: []}); await changed;
  requests[0].reply(snapshot(1)); await old;
  assert.equal(app.state.record.sequence_number, 2);
  assert.equal(app.state.livePollPending, false);
});
test('replay response cannot replace live after view switch', async () => {
  const {app,requests} = setup(); app.state.trip = trip; app.state.publishes = [{sequence_number: 1}];
  const replay = app.moveIndex(0); app.setView('live');
  requests[1].reply(snapshot(9)); await tick(); requests[0].reply({item: {sequence_number: 1}}); await replay;
  assert.equal(app.state.record.sequence_number, 9);
});
test('live response cannot replace archive after view switch', async () => {
  const {app,requests} = setup(); app.state.view = 'live'; app.state.trip = trip;
  app.state.publishes = [{sequence_number: 3}]; app.state.archiveTrack = [{sequence_number: 3}];
  const live = app.pollLive(); app.setView('archive');
  requests[1].reply({item: {sequence_number: 3}}); await tick(); requests[0].reply(snapshot(7)); await live;
  assert.equal(app.state.record.sequence_number, 3); assert.equal(app.state.track[0].sequence_number, 3);
});
test('latest replay selection wins out of order', async () => {
  const {app,requests} = setup(); app.state.trip = trip;
  app.state.publishes = [{sequence_number: 1}, {sequence_number: 2}];
  const a = app.moveIndex(0), b = app.moveIndex(1);
  requests[1].reply({item: {sequence_number: 2}}); await b;
  requests[0].reply({item: {sequence_number: 1}}); await a;
  assert.equal(app.state.record.sequence_number, 2);
});
test('old device list and paginated trip responses are discarded', async () => {
  const {app,requests} = setup(); const devices = app.loadDevices().catch(e => e.name);
  const changed = app.changeDevice('B');
  requests[1].reply(snapshot(2)); requests[2].reply({items: []}); await changed;
  requests[0].reply({items: [{device_id: 'A'}]}); assert.equal(await devices, 'AbortError');
  assert.equal(app.state.deviceId, 'B');
});
test('trip fetch cannot apply after selecting another trip', async () => {
  const {app,requests} = setup(); const list = app.loadTrips(); const selection = app.selectTrip(trip);
  requests[0].reply({items: [{boot_id: 'old',trip_number: 4}]}); await list;
  requests[1].reply({items: []}); requests[2].reply({items: []}); await selection;
  assert.equal(app.state.trip.boot_id, '1');
});
test('old mutation response does not modify new device with same trip identity', async () => {
  const {app,requests} = setup(); app.state.trip = {...trip}; const rename = app.renameTrip(app.state.trip);
  const changed = app.changeDevice('B'); requests[1].reply(snapshot(2)); requests[2].reply({items: []}); await changed;
  app.state.trip = {...trip, trip_name: 'B trip'};
  requests[0].reply({name: 'A trip'}); await rename; assert.equal(app.state.trip.trip_name, 'B trip');
});
test('cards distinguish valid zero, stale, missing and out of range', () => {
  const {app,nodes} = setup(); app.state.record = {measurements: [
    {signal_id: 2,value: 0,quality: 1,age_ms: 0}, {signal_id: 1,value: 850,quality: 2,age_ms: 5000},
    {signal_id: 4,value: 0,quality: 0,age_ms: 0}], dbc_measurements: [
    {can_id: 1458,signal_name: 'P146_Com_tEnvT',value: 500,quality: 3,age_ms: 7}]};
  app.renderSummary();
  assert.equal(nodes.get('summary-speed').textContent, '0');
  assert.equal(nodes.get('summary-rpm').textContent, '850');
  assert.equal(nodes.get('summary-rpm-quality').textContent, 'non aggiornato');
  assert.match(nodes.get('summary-rpm-age').textContent, /5000 ms/);
  assert.equal(nodes.get('summary-gear').textContent, '—');
  assert.equal(nodes.get('summary-temp').textContent, '—');
  assert.equal(nodes.get('summary-temp-quality').textContent, 'fuori intervallo');
});
test('context is checked after delayed JSON decoding too', async () => {
  const {app,context} = setup(); let decoded;
  context.fetch = async () => ({ok:true,json: () => new Promise(resolve => decoded = resolve)});
  const pending = app.requestJson('/devices').catch(e => e.name); await tick();
  app.state.contextGeneration++; decoded({items: []}); assert.equal(await pending, 'AbortError');
});
test('superseded refresh error cannot change status or release latest refresh', async () => {
  const {app,requests,nodes} = setup(); const old = app.refreshArchive(); const latest = app.refreshArchive();
  requests[0].reject(new Error('old network failure')); await old;
  assert.equal(nodes.get('refresh-button').disabled, true);
  assert.equal(nodes.get('backend-status'), undefined);
  requests[1].reply({status:'degraded'}); await tick();
  requests[2].reply({items:[{device_id:'A'}]}); await tick();
  requests[3].reply({items:[]}); await tick();
  requests[4].reply(snapshot(1)); await latest;
  assert.equal(nodes.get('refresh-button').disabled, false);
  assert.equal(nodes.get('backend-status').textContent, 'Backend connesso');
});
test('pagination stops when device changes mid-page', async () => {
  const {app,requests} = setup(); const pages = app.fetchAll('/devices/A/trips',1).catch(e => e.name);
  requests[0].reply({items:[trip]}); await tick(); assert.equal(requests.length,2);
  app.state.contextGeneration++; requests[1].reply({items:[trip]});
  assert.equal(await pages,'AbortError'); assert.equal(requests.length,2);
});
