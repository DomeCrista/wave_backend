const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const { setup } = require('./harness.cjs');
const tick = () => new Promise(resolve => setImmediate(resolve));
const trip = {boot_id:'1',trip_number:0,message_count:21600,first_sequence:0,last_sequence:21599};
const page = offset => Array.from({length:100},(_,i) => ({sequence_number:offset+i,uptime_ms:(offset+i)*500}));
const record = (seq, fix=true, tripNumber=0) => ({boot_id:'1',trip_number:tripNumber,sequence_number:seq,
  gps:{fix_valid:fix,latitude:41+seq/1000000,longitude:12}});
function leaflet(context) {
  const stats = {created:0,appended:0,replaced:0,markers:0,removed:0,tiles:null};
  const layer = () => ({ addTo() { return this; }, remove() {stats.removed++;}, getBounds() {return {};},
    addLatLng() {stats.appended++;}, setLatLngs() {stats.replaced++;}, setLatLng() {} });
  context.L = context.window.L = {map: () => ({setView(){},fitBounds(){},panTo(){},invalidateSize(){}}),
    tileLayer: () => ({on(name,callback) {stats.tiles=callback;return this;},addTo(){}}),
    polyline: () => {stats.created++;return layer();}, circleMarker: () => {stats.markers++;return layer();} };
  return stats;
}

test('three-hour trip opens last sample with two bounded pages and one detail', async () => {
  const {app,requests} = setup(); const selected = app.selectTrip(trip);
  assert.equal(requests.length,2);
  for (const request of requests) { const url = new URL(request.url,'http://fixture');
    assert.equal(url.searchParams.get('limit'),'100'); assert.equal(url.searchParams.get('offset'),'21500'); }
  requests[0].reply({items:page(21500)}); requests[1].reply({items:[]}); await tick();
  assert.match(requests[2].url,/sequence_number=21599/); requests[2].reply({item:record(21599)}); await selected;
  assert.equal(app.state.index,21599); assert.equal(app.state.publishes.length,100); assert.equal(requests.length,3);
});
test('cross-page seek replaces window and remains race-safe', async () => {
  const {app,requests} = setup(); app.state.trip=trip; app.state.publishes=page(0);
  const old = app.moveIndex(500), latest = app.moveIndex(20000);
  requests[2].reply({items:page(20000)}); requests[3].reply({items:[]}); await tick();
  requests[4].reply({item:record(20000)}); await latest;
  requests[0].reply({items:page(500)}); requests[1].reply({items:[]}); await old;
  assert.equal(app.state.pageOffset,20000); assert.equal(app.state.record.sequence_number,20000);
  assert.equal(app.state.publishes.length,100);
});
test('page-boundary replay reads only next timestamp before waiting', async () => {
  const {app,requests,timers} = setup(); app.state.trip=trip; app.state.publishes=page(0); app.state.index=99;
  app.state.playback={timer:null}; const scheduling=app.schedulePlaybackStep();
  assert.equal(new URL(requests[0].url,'http://fixture').searchParams.get('limit'),'1');
  requests[0].reply({items:[{sequence_number:100,uptime_ms:50000}]}); await scheduling;
  assert.equal(app.state.pageOffset,0); assert.equal(app.state.index,99);
  assert.ok(timers.at(-1).delay <= 500 && timers.at(-1).delay > 400);
});
test('valid UTC/uptime gaps scale; CSV/invalid clocks are explicitly order-only', () => {
  const {app} = setup(); app.state.replaySpeed=2;
  assert.equal(app.replayTiming({utc_timestamp_ms:10000},{utc_timestamp_ms:13000}).delay,1500);
  assert.equal(app.replayTiming({uptime_ms:0},{uptime_ms:500}).delay,250);
  assert.match(app.replayTiming({utc_timestamp_ms:1000,uptime_ms:10},{utc_timestamp_ms:999,uptime_ms:510}).label,/monotono/);
  assert.match(app.replayTiming({uptime_ms:0,received_at_ms:1},{uptime_ms:0,received_at_ms:999999}).label,/durata non disponibile/);
  assert.equal(app.replayTiming({uptime_ms:0},{uptime_ms:0}).delay,400);
});
test('live path memory is bounded and repeated samples do not change geometry', () => {
  const {app} = setup(); app.state.view='live';
  for(let i=0;i<10000;i++) {app.appendLiveTrackPoint(record(i));assert.ok(app.state.track.length<=1000);}
  const revision=app.state.trackRevision; app.appendLiveTrackPoint(record(9999));
  assert.equal(app.state.trackRevision,revision); assert.equal(app.state.track.at(-1).sequence_number,9999);
  app.appendLiveTrackPoint(record(0,false,1)); assert.equal(app.state.track.length,0);
});
test('map appends instead of replacing line, resets on trip and works without tile', () => {
  const {app,context,nodes} = setup(); const stats=leaflet(context); app.state.view='live';
  app.appendLiveTrackPoint(record(1)); app.state.record=record(1); app.renderMap();
  app.appendLiveTrackPoint(record(2)); app.state.record=record(2); app.renderMap(); app.renderMap();
  assert.equal(stats.created,1); assert.equal(stats.appended,1); assert.equal(stats.replaced,0); assert.equal(stats.markers,1);
  stats.tiles(); assert.match(nodes.get('map-status').textContent,/Sfondo mappa non disponibile/);
  app.appendLiveTrackPoint(record(0,false,1)); app.renderMap();
  assert.equal(app.state.mapLine,null); assert.equal(app.state.mapMarker,null);
});
test('archive marker changes without rebuilding unchanged window geometry', () => {
  const {app,context} = setup(); const stats=leaflet(context);
  app.state.trip=trip; app.state.track=[record(1).gps,record(2).gps].map((gps,i)=>({...gps,sequence_number:i+1}));
  app.state.record=record(1); app.renderMap(); app.state.record=record(2); app.renderMap();
  assert.equal(stats.created,1); assert.equal(stats.replaced,0); assert.equal(stats.markers,1);
});
test('missing GPS needs no Leaflet and does not start CDN requests', () => {
  const {app,nodes,context} = setup(); app.state.track=Array.from({length:100},()=>({fix_valid:false,latitude:null,longitude:null}));app.renderMap();
  assert.match(nodes.get('map-empty').textContent,/non contiene coordinate/);
  assert.equal(app.state.mapLibraryLoading,false);
  vm.runInContext('loadLeafletFallback = () => { throw Error("should not load"); };',context);
  app.renderMap();
});
test('a failed Leaflet load is attempted once, from the site itself, and stays failed until explicit refresh', () => {
  const {app,context,nodes} = setup(); const scripts=[];
  context.document.head={append(script){scripts.push(script);}};
  app.state.view='live';app.appendLiveTrackPoint(record(1));app.renderMap();
  assert.equal(scripts.length,1);assert.equal(scripts[0].src,'/gui/vendor/leaflet/leaflet.js');   // no CDN fallback any more (A7)
  scripts[0].onerror();
  app.appendLiveTrackPoint(record(2));app.renderMap();app.renderMap();
  assert.equal(scripts.length,1);assert.match(nodes.get('map-empty').textContent,/Mappa non caricata/);
});
test('same live publish only refreshes banner, new publish renders exactly once', async () => {
  const {app,requests,context} = setup(); app.state.view='live';
  context.renderCount=0; vm.runInContext('renderCurrent = () => { renderCount++; };',context);
  const snapshot = sequence => ({boot_id:'1',trip_number:0,sequence_number:sequence,age_ms:0,online:true,publish:record(sequence)});
  let poll=app.pollLive(); requests[0].reply(snapshot(1)); await poll;
  poll=app.pollLive(); requests[1].reply(snapshot(1)); await poll;
  assert.equal(context.renderCount,1); assert.equal(app.state.track.length,1);
  poll=app.pollLive(); requests[2].reply(snapshot(2)); await poll;
  assert.equal(context.renderCount,2); assert.equal(app.state.track.length,2);
});
test('banner ages out while live fetch is still pending', () => {
  const {app,nodes} = setup(); app.state.view='live'; app.state.livePollPending=true;
  app.state.liveSnapshot={online:true,age_ms:2001}; app.state.liveSnapshotAt=performance.now();
  app.pollLive(); assert.equal(nodes.get('live-status').textContent,'ESP non in linea');
});
test('poll cadence gives at most one tick of TTL detection delay; recovery has no extra hysteresis', async () => {
  const {app,nodes,context,requests} = setup(); let now=0;
  context.performance={now:()=>now}; app.state.view='live';
  app.state.liveSnapshot={online:true,age_ms:0}; app.state.liveSnapshotAt=0;
  for(now=500;now<=2000;now+=500){app.renderLiveBanner();assert.equal(nodes.get('live-status').textContent,'ESP in linea');}
  app.renderLiveBanner(); assert.equal(now,2500); assert.equal(nodes.get('live-status').textContent,'ESP non in linea');
  const recovering=app.pollLive();now+=80;
  requests[0].reply({boot_id:'1',trip_number:0,sequence_number:2,age_ms:80,online:true,publish:record(2)});
  await tick();
  // The previous synthetic snapshot had no trip identity, so the poll refreshes the list.
  requests[1].reply({items:[]}); await recovering;
  app.renderLiveBanner();assert.equal(nodes.get('live-status').textContent,'ESP in linea');
  assert.equal(app.state.liveSnapshotAt,2580);
});
test('replay keeps accumulated deadline when fetch consumed part of the gap', async () => {
  const {app,context,timers} = setup(); context.performance={now:()=>1200};
  app.state.trip=trip;app.state.publishes=page(0);app.state.index=2;
  app.state.playback={timer:null,due:1000}; await app.schedulePlaybackStep();
  assert.equal(app.state.playback.due,1500);assert.equal(timers.at(-1).delay,300);
});
test('frontend TTL matches API and polling follows nominal 2 Hz', () => {
  const {context} = setup();
  const backendTtl = Number(fs.readFileSync('backend/core/storage.py','utf8').match(/LIVE_DEVICE_TIMEOUT_MS = (\d+)/)[1]);
  assert.equal(vm.runInContext('LIVE_TIMEOUT_MS',context),backendTtl);
  assert.equal(vm.runInContext('LIVE_POLL_MS',context),500);
});
