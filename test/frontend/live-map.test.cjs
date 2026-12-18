'use strict';
const assert = require('node:assert/strict');
const {test} = require('node:test');
const {LiveRoute, LiveMap, validPoint, contiguous, headingDelta} = require('../../backend/static/live-map.js');
const context = {deviceId: 'car / 1', bootId: '1362594815427645375', tripNumber: 38};
const point = (n, overrides = {}) => ({sequence_number: n, received_at_ms: n * 500,
  latitude: 45 + n / 100000, longitude: 9 + n / 100000, fix_valid: true, speed_kmh: 42,
  course_deg: 359, ...overrides});

async function mapFixture(run, {overview = false, failOverlay = false, controls = {}} = {}) {
  const original = {document: global.document, maplibregl: global.maplibregl};
  const element = () => ({setAttribute() {}, replaceChildren() {}, append() {}, style: {}});
  global.document = {hidden: false, createElement: element, addEventListener() {}, removeEventListener() {}};
  class MapStub {
    constructor(options) {
      this.options = options; this.sources = {}; this.events = {}; this.bearing = 0;
      // Il livello 3D appartiene allo stile Liberty; failOverlay simula uno stile senza edifici.
      this.layers = failOverlay ? {} : {'building-3d': {id: 'building-3d', type: 'fill-extrusion', layout: {visibility: 'visible'}}};
    }
    getStyle() { return {layers: [{id: 'road', type: 'line'}, {id: 'label', type: 'symbol'}]}; }
    on(name, callback) { this.events[name] = callback; }
    addSource(id, source) { this.sources[id] = {...source, setData() {}}; }
    addLayer(layer, before) { this.layers[layer.id] = layer; this.before = {...this.before, [layer.id]: before}; }
    getSource(id) { return this.sources[id]; }
    getLayer(id) { return this.layers[id]; }
    getLayoutProperty(id, key) { return this.layers[id].layout[key]; }
    setLayoutProperty(id, key, value) { this.layers[id].layout[key] = value; }
    getBearing() { return this.bearing; }
    jumpTo(camera) { this.camera = camera; this.bearing = camera.bearing; }
    fitBounds(bounds, camera) { this.bounds = bounds; this.camera = camera; }
    stop() {}
    resize() { this.resized = true; }
    remove() { this.removed = true; }
  }
  class MarkerStub {
    constructor({element}) { this.element = element; }
    setLngLat(coords) { this.coords = coords; return this; }
    addTo() { return this; }
    getElement() { return this.element; }
    setRotation() {}
  }
  global.maplibregl = {Map: MapStub, Marker: MarkerStub};
  const live = new LiveMap({request: async () => ({items: []}), controls});
  live.container = element(); live.status = {}; live.mode = overview ? 'overview' : 'follow';
  live.live = point(0); live.online = true; live.elapsedMs = 0;
  try {
    await live.initMap(live.live); live.map.events.load();
    await run(live);
  } finally {
    live.destroy();
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete global[key]; else global[key] = value;
    }
  }
}

test('navigation uses the Liberty vector style, shows its 3D buildings under the route; overview hides them and follow restores them', async () => {
  await mapFixture(live => {
    const map = live.map, layer = map.getLayer('building-3d');
    assert.equal(map.options.style, '/map/ofm/styles/liberty');   // same-origin: the backend caches the vector map (ADR-0122)
    assert.deepEqual(map.options.attributionControl, {compact: true});
    assert.deepEqual(Object.keys(map.layers), ['building-3d', 'route-line', 'route-reconstructed']);
    assert.equal(map.before['route-line'], 'label'); assert.equal(map.before['route-reconstructed'], 'label');
    assert.equal(map.getSource('route').lineMetrics, true);
    assert.equal(layer.type, 'fill-extrusion');
    assert.equal(layer.layout.visibility, 'visible'); assert.equal(map.camera.pitch, 60);
    live.toggle(); assert.equal(layer.layout.visibility, 'none'); assert.equal(map.camera.pitch, 0);
    live.toggle(); assert.equal(layer.layout.visibility, 'visible'); assert.equal(map.camera.pitch, 60);
    live.update({sequence_number: 9, publish: {gps: point(9)}}, {online: true, elapsedMs: 0});
    assert.deepEqual(map.camera.center, [point(9).longitude, point(9).latitude]);
    assert.equal(layer.layout.visibility, 'visible');
    live.manualMode = false;
    live.update({publish: {gps: point(9)}}, {online: false, speedKmh: 0});
    assert.equal(layer.layout.visibility, 'none');
  });
  await mapFixture(live => assert.equal(live.map.getLayer('building-3d').layout.visibility, 'none'), {overview: true});
});

test('optional building failure retains map and GPS, basemap errors retain existing 2D fallback', async () => {
  await mapFixture(live => {
    const map = live.map;
    map.events.error({sourceId: 'openmaptiles', error: new Error('Tile unavailable')});
    assert.equal(live.map, map); assert.equal(live.mapReady, true); assert.equal(map.removed, undefined);
    assert.equal(map.getLayer('building-3d').layout.visibility, 'none');
    assert.match(live.status.textContent, /edifici 3D non disponibili/);
    live.toggle(); assert.doesNotMatch(live.status.textContent, /edifici 3D non disponibili/);
    live.toggle(); assert.equal(map.getLayer('building-3d').layout.visibility, 'none');
    live.schematic = () => {};
    map.events.error({sourceId: 'ne2_shaded', tile: {}});
    assert.equal(live.map, map, 'a missing tile on a loaded map (extreme zoom) keeps the interactive map');
    live.mapReady = false;
    map.events.error({sourceId: 'ne2_shaded'});
    assert.equal(live.map, null); assert.equal(map.removed, true);
    assert.match(live.status.textContent, /schema GPS 2D/);
    live.reset(); assert.equal(live.buildingsUnavailable, false);
    live.container = null;
  });
  await mapFixture(live => {
    assert.equal(live.mapReady, true); assert.equal(live.buildingsUnavailable, true);
    assert.ok(live.map.getLayer('route-line'));
    assert.match(live.status.textContent, /edifici 3D non disponibili/);
  }, {failOverlay: true});
});

test('toolbar selects modes and centers without losing route or changing selected mode', async () => {
  await mapFixture(live => {
    live.route.append([point(0), point(1)]);
    live.selectMode('overview'); assert.equal(live.mode, 'overview');
    const revision = live.route.revision;
    live.center(); assert.deepEqual(live.map.camera.center, [live.live.longitude, live.live.latitude]);
    assert.equal(live.mode, 'overview'); assert.equal(live.route.revision, revision);
    live.selectMode('follow'); assert.equal(live.map.camera.pitch, 60);
  });
});

test('user gestures suspend camera while live marker and route update; explicit follow resumes', async () => {
  await mapFixture(live => {
    live.map.events.movestart({}); assert.equal(live.suspended, false);
    live.map.events.movestart({originalEvent: {type: 'wheel'}});
    assert.equal(live.suspended, true);
    const camera = live.map.camera;
    live.update({sequence_number: 8, publish: {gps: point(8)}}, {online: true, elapsedMs: 0});
    assert.equal(live.map.camera, camera);
    assert.deepEqual(live.marker.coords, [point(8).longitude, point(8).latitude]);
    live.update({sequence_number: 9, publish: {gps: point(9)}}, {online: false, elapsedMs: 2000, speedKmh: 0});
    assert.equal(live.mode, 'follow'); assert.equal(live.suspended, true);
    live.selectMode('follow'); assert.equal(live.suspended, false);
    assert.deepEqual(live.map.camera.center, [point(9).longitude, point(9).latitude]);
    live.selectMode('overview'); live.explore({originalEvent: {type: 'keydown'}});
    const overview = live.map.camera;
    live.route.append([point(10)]); live.render(); assert.equal(live.map.camera, overview);
    live.selectMode('overview'); assert.equal(live.suspended, false);
    live.map.events.wheel({originalEvent: {type: 'wheel'}}); assert.equal(live.suspended, true);
    live.selectMode('follow'); live.map.events.zoomstart({}); assert.equal(live.suspended, false);
  });
});

test('2D keeps north up and hides buildings; overview preserves 3D selection for follow', async () => {
  await mapFixture(live => {
    live.view = '2d'; live.cameraKey = ''; live.render();
    assert.equal(live.map.camera.pitch, 0); assert.equal(live.map.camera.bearing, 0);
    assert.equal(live.map.getLayer('building-3d').layout.visibility, 'none');
    live.view = '3d'; live.selectMode('overview');
    assert.equal(live.map.camera.pitch, 0); assert.equal(live.view, '3d');
    live.selectMode('follow'); assert.equal(live.map.camera.pitch, 60);
    assert.equal(live.map.getLayer('building-3d').layout.visibility, 'visible');
  });
});

test('waiting loader covers empty GPS and route, disappears for live/history and keeps last known position', async () => {
  await mapFixture(live => {
    live.controls.waiting = {hidden: true};
    live.live = live.lastKnownLive = null;
    live.render();
    assert.equal(live.controls.waiting.hidden, false);
    live.update({publish: {gps: point(1)}}, {online: true, elapsedMs: 0});
    assert.equal(live.controls.waiting.hidden, true);
    live.update({publish: {gps: point(2, {fix_valid: false})}}, {online: false});
    assert.equal(live.controls.waiting.hidden, true, 'last known position stays visible');
    live.live = live.lastKnownLive = null;
    live.route.segments = [[point(3)]];
    live.route.last = point(3);
    live.render();
    assert.equal(live.controls.waiting.hidden, true, 'historical trip needs no live fix');
    live.route.segments = [];
    live.route.last = null;
    live.render();
    assert.equal(live.controls.waiting.hidden, false);
  });
});

test('GPS badge distinguishes absent fix, stale and offline; valid position age survives newer invalid publish', async () => {
  await mapFixture(live => {
    live.controls.badge = {}; live.controls.age = {};
    live.update({sequence_number: 1, last_seen_ms: 500, publish: {gps: point(1)}}, {online: true, elapsedMs: 500});
    assert.equal(live.controls.badge.textContent, 'GPS valido'); assert.equal(live.positionAge(live.live), 500);
    live.update({sequence_number: 11, last_seen_ms: 5500, publish: {gps: point(11, {fix_valid: false})}}, {online: true, elapsedMs: 500});
    assert.equal(live.controls.badge.textContent, 'Fix assente');
    assert.equal(live.controls.age.textContent, 'Ultima posizione: 5s fa');
    assert.equal(live.positionAge(live.lastKnownLive), 5500);
    live.update({sequence_number: 11, last_seen_ms: 5500, publish: {gps: point(11, {fix_valid: false})}}, {online: false, elapsedMs: 4000});
    assert.equal(live.controls.badge.textContent, 'Ultima posizione'); assert.equal(live.positionAge(live.lastKnownLive), 9000);
    live.controls.age = {}; live.reset(); assert.equal(live.controls.age.textContent, 'Ultima posizione: —');
    assert.equal(live.controls.badge.textContent, 'Fix assente');
    live.container = null;
    live.update({sequence_number: 12, publish: {gps: point(12)}}, {online: true, elapsedMs: 1000});
    live.update({sequence_number: 12, publish: {gps: point(12)}}, {online: true, elapsedMs: 1200});
    assert.ok(live.positionAge(live.live) >= 1200, 'monotone age fallback works for repeated fix without timestamps');
  });
});

test('expanded viewport restores existing inert states, scroll and focus on Escape and disposal', async () => {
  await mapFixture(async live => {
    const attrs = {}, label = {};
    const focusable = () => ({isConnected: true, getClientRects: () => [1], focus() {document.activeElement = this;}});
    const first = focusable(), last = focusable(), origin = focusable();
    const other = {inert: false}, alreadyInert = {inert: true};
    const body = document.body = {style: {overflow: 'auto'}, children: []};
    const parent = {parentElement: body, children: []};
    const panel = live.panel = {parentElement: parent, classList: {toggle() {}},
      setAttribute: (k, v) => attrs[k] = v, removeAttribute: k => delete attrs[k],
      querySelectorAll: () => [first, last], requestFullscreen: () => Promise.reject(new Error('Unavailable'))};
    parent.children = [panel, other]; body.children = [parent, alreadyInert];
    live.controls.expand = {...first, setAttribute: (k, v) => attrs[k] = v, querySelector: () => label};
    document.activeElement = origin;
    live.toggleExpanded(); await Promise.resolve();
    assert.equal(live.expanded, true); assert.equal(other.inert, true); assert.equal(attrs['aria-modal'], 'true');
    assert.equal(label.textContent, 'Riduci mappa'); assert.equal(body.style.overflow, 'hidden');
    let prevented = false;
    first.focus(); live.expandedKey({key: 'Tab', shiftKey: true, preventDefault() {prevented = true;}});
    assert.equal(prevented, true); assert.equal(document.activeElement, last);
    live.expandedKey({key: 'Escape', preventDefault() {}, stopPropagation() {}});
    assert.equal(live.expanded, false); assert.equal(other.inert, false); assert.equal(alreadyInert.inert, true);
    assert.equal(body.style.overflow, 'auto'); assert.equal(document.activeElement, origin);
    let resolveNative;
    panel.requestFullscreen = () => new Promise(resolve => resolveNative = resolve);
    live.toggleExpanded(); live.toggleExpanded();
    document.fullscreenElement = panel;
    document.exitFullscreen = () => { document.fullscreenElement = null; return Promise.resolve(); };
    resolveNative(); await Promise.resolve();
    assert.equal(document.fullscreenElement, null, 'late native fullscreen is closed after collapse');
    panel.requestFullscreen = undefined;
    live.toggleExpanded(); live.destroy(); await Promise.resolve();
    assert.equal(other.inert, false); assert.equal(body.style.overflow, 'auto');
  });
});

test('single switch selects route/follow, turns off on gestures and resumes explicitly', async () => {
  const events = {}, follow = {addEventListener(name, handler) {events[name] = handler;}, removeEventListener(name) {delete events[name];}};
  await mapFixture(live => {
    assert.equal(follow.checked, true);
    follow.checked = false; events.change(); assert.equal(live.mode, 'overview'); assert.equal(follow.checked, false);
    follow.checked = true; events.change(); assert.equal(live.mode, 'follow');
    live.explore({originalEvent: {type: 'wheel'}}); assert.equal(follow.checked, false); assert.equal(live.suspended, true);
    live.center(); assert.equal(follow.checked, false);
    follow.checked = true; events.change(); assert.equal(live.suspended, false); assert.equal(live.mode, 'follow');
    live.manualMode = false; live.update({sequence_number: 1, publish: {gps: point(1)}}, {online: false, speedKmh: 0});
    assert.equal(follow.checked, false); assert.equal(live.mode, 'overview');
    live.update({sequence_number: 2, publish: {gps: point(2)}}, {online: true, elapsedMs: 0});
    assert.equal(follow.checked, true);
  }, {controls: {follow}});
  assert.equal(events.change, undefined, 'disposal removes switch listener');
});

test('zero coordinates accepted; no-fix and non-finite GPS rejected; shortest heading both ways', () => {
  assert.equal(validPoint(point(0, {latitude: 0, longitude: 0})), true);
  assert.equal(validPoint(point(0, {fix_valid: false})), false);
  assert.equal(validPoint(point(0, {latitude: NaN})), false);
  assert.equal(headingDelta(359, 1), 2);
  assert.equal(headingDelta(1, 359), -2);
  assert.equal(contiguous(point(0), point(1)), true);
  assert.equal(contiguous(point(0), point(1, {received_at_ms: 5001})), false);
});

test('all pages loaded serially, invalid records count toward offset, incremental and deduplicated', async () => {
  const records = Array.from({length: 2203}, (_, n) => point(n, n === 12 ? {fix_valid: false} : {}));
  const offsets = []; let active = 0, maxActive = 0;
  const route = new LiveRoute({request: async path => {
    active++; maxActive = Math.max(maxActive, active);
    const url = new URL(path, 'http://local');
    assert.equal(url.searchParams.get('boot_id'), context.bootId);
    assert.equal(url.searchParams.get('limit'), '1000');
    const offset = Number(url.searchParams.get('offset')); offsets.push(offset);
    await Promise.resolve(); active--;
    return {items: records.slice(offset, offset + 1000)};
  }});
  route.setContext(context);
  const a = route.refresh(), b = route.refresh(); assert.equal(a, b);
  await a;
  assert.deepEqual(offsets, [0, 1000, 2000]); assert.equal(maxActive, 1);
  assert.equal(route.offset, 2203); assert.equal(route.complete, true);
  assert.equal(route.first.sequence_number, 0); assert.equal(route.last.sequence_number, 2202);
  records.push(point(2203)); await route.refresh();
  assert.equal(route.offset, 2204); assert.equal(route.last.sequence_number, 2203);
  const revision = route.revision; route.append([point(2203)]); assert.equal(route.revision, revision);
  assert.ok(route.segments.flat().length <= 2000); assert.equal(route.reduced, true);
});

test('no-fix, sequence gaps and long time gaps are bridged with explicitly reconstructed geometry', () => {
  const route = new LiveRoute();
  route.append([point(0), point(1), point(2, {fix_valid: false}), point(3), point(4),
    point(8), point(9), point(10, {received_at_ms: 15000}), point(11, {received_at_ms: 15500})]);
  assert.deepEqual(route.segments[0].map(p => p.sequence_number), [0, 1, 3, 4, 8, 9, 10, 11]);
  const features = route.geometry().features;
  assert.deepEqual(features.map(f => f.properties.reconstructed), [false, true, false, true, false, true, false]);
  for (let i = 1; i < features.length; i++)
    assert.deepEqual(features[i - 1].geometry.coordinates.at(-1), features[i].geometry.coordinates[0]);
  assert.deepEqual(features[0].geometry.coordinates[0], [point(0).longitude, point(0).latitude]);
  assert.deepEqual(features.at(-1).geometry.coordinates.at(-1), [point(11).longitude, point(11).latitude]);
});

test('bounded reduction keeps a continuous start-to-end path and propagates gap classification', () => {
  const route = new LiveRoute({maxPoints: 20});
  for (let n = 0; n < 500; n++) route.append([point(n)]);
  assert.ok(route.segments.flat().length <= 20);
  assert.equal(route.segments[0][0].sequence_number, 0);
  assert.equal(route.segments.at(-1).at(-1).sequence_number, 499);
  const gaps = new LiveRoute({maxPoints: 10});
  for (let n = 0; n < 100; n += 3) gaps.append([point(n), point(n + 1)]);
  assert.ok(gaps.segments.flat().length <= 10); assert.equal(gaps.reduced, true);
  assert.equal(gaps.first.sequence_number, 0); assert.equal(gaps.last.sequence_number, 100);
  const features = gaps.geometry().features;
  for (let i = 1; i < features.length; i++)
    assert.deepEqual(features[i - 1].geometry.coordinates.at(-1), features[i].geometry.coordinates[0]);
  assert.equal(features.some(f => f.properties.reconstructed), true);
  assert.equal(route.geometry().features.some(f => f.properties.reconstructed), false);
});

test('live endpoint extends the displayed path without changing pagination; archive catches up without duplicates', () => {
  const route = new LiveRoute(); route.append([point(0), point(1)]);
  const revision = route.revision;
  let geometry = route.geometry(point(2));
  assert.equal(geometry.features.length, 1); assert.equal(geometry.features[0].geometry.coordinates.length, 3);
  assert.equal(route.last.sequence_number, 1); assert.equal(route.revision, revision);
  geometry = route.geometry(point(5)); assert.equal(geometry.features.at(-1).properties.reconstructed, true);
  route.append([point(2), point(3), point(4), point(5)]);
  assert.equal(route.geometry(point(5)).features.length, 1);
  assert.equal(route.geometry(point(5)).features[0].geometry.coordinates.length, 6);
  assert.deepEqual(route.geometry(point(4)), route.geometry());
  route.setContext({...context, tripNumber: 39}); route.append([point(10)]);
  assert.deepEqual(route.geometry().features, []); assert.equal(route.first.sequence_number, 10);
});

test('leading and trailing invalid fixes do not invent endpoints; gaps survive across batches', () => {
  const route = new LiveRoute();
  route.append([point(0, {fix_valid: false}), point(1), point(2, {fix_valid: false})]);
  assert.equal(route.geometry().features.length, 0);
  route.append([point(3)]);
  assert.equal(route.geometry().features[0].properties.reconstructed, true);
  route.append([point(4, {received_at_ms: 0}), point(5, {received_at_ms: NaN}), point(6, {fix_valid: false})]);
  assert.equal(route.geometry().features.length, 3);
  assert.equal(route.last.sequence_number, 5);
});

test('reconstructed GPS bridges use nonlinear cubic curves, exact endpoints and bounded coordinates', () => {
  const route = new LiveRoute();
  route.append([point(0, {longitude: 0, latitude: 0}), point(1, {longitude: 1, latitude: 0}),
    point(4, {longitude: 2, latitude: 2}), point(5, {longitude: 2, latitude: 3})]);
  const coordinates = route.geometry().features.find(f => f.properties.reconstructed).geometry.coordinates;
  assert.equal(coordinates.length, 17);
  assert.deepEqual(coordinates[0], [1, 0]); assert.deepEqual(coordinates.at(-1), [2, 2]);
  assert.notEqual(coordinates[4][0], 1.25); assert.notEqual(coordinates[4][1], .5);
  assert.notEqual((coordinates[4][0] - 1) * 2, coordinates[4][1]);
  for (const [x, y] of coordinates) assert.ok(x >= 1 && x <= 2 && y >= 0 && y <= 2);
  const two = new LiveRoute(); two.append([point(0, {longitude: 0, latitude: 0}), point(9, {longitude: 1, latitude: 1})]);
  const eased = two.geometry().features[0].geometry.coordinates;
  assert.notEqual(eased[4][0], .25); assert.equal(eased[4][0], eased[4][1]);
  assert.deepEqual(eased.at(-1), [1, 1]);
});

test('context abort rejects late response and old errors, exact boot strings preserved', async () => {
  let resolveOld, oldSignal;
  const route = new LiveRoute({request: (path, signal) => {
    if (path.includes('trip_number=38')) { oldSignal = signal; return new Promise(resolve => resolveOld = resolve); }
    return Promise.resolve({items: [point(20)]});
  }});
  route.setContext(context); const old = route.refresh();
  route.setContext({...context, tripNumber: 39}); assert.equal(oldSignal.aborted, true);
  await route.refresh(); resolveOld({items: [point(0)]}); await old;
  assert.equal(route.first.sequence_number, 20); assert.equal(route.offset, 1); assert.equal(route.complete, true);
  route.setContext(null); assert.equal(route.offset, 0); assert.equal(route.first, null);
});

test('partial loading error keeps already received geometry and retry resumes offset', async () => {
  let fail = true;
  const route = new LiveRoute({request: async path => {
    const offset = Number(new URL(path, 'http://local').searchParams.get('offset'));
    if (offset === 0) return {items: Array.from({length: 1000}, (_, n) => point(n))};
    if (fail) throw new Error('offline');
    return {items: [point(1000)]};
  }});
  route.setContext(context); await route.refresh();
  assert.equal(route.complete, false); assert.equal(route.error, 'offline'); assert.equal(route.offset, 1000);
  fail = false; await route.refresh(); assert.equal(route.complete, true); assert.equal(route.offset, 1001);
});

test('late rejected request cannot overwrite new context; reset allows same context to reload', async () => {
  let rejectOld, first = true;
  const route = new LiveRoute({request: () => {
    if (first) {first = false; return new Promise((_, reject) => rejectOld = reject);}
    return Promise.resolve({items: [point(7)]});
  }});
  route.setContext(context); const old = route.refresh();
  route.setContext({...context, deviceId: 'different'}); await route.refresh();
  rejectOld(new Error('Old error')); await old;
  assert.equal(route.error, ''); assert.equal(route.first.sequence_number, 7);
  route.reset(); route.setContext({...context, deviceId: 'different'}); await route.refresh();
  assert.equal(route.first.sequence_number, 7); assert.equal(route.offset, 1);
});

test('offline stopped overview, unknown/moving last known, reconnect; no trip mutation', () => {
  const map = new LiveMap({request: async () => ({items: []})});
  const snapshot = {sequence_number: 1, last_seen_ms: 1000, publish: {gps: point(1)}};
  map.update(snapshot, {online: true, elapsedMs: 0, speedKmh: 0}); assert.equal(map.mode, 'follow');
  map.update(snapshot, {online: false, elapsedMs: 8000, speedKmh: 0}); assert.equal(map.mode, 'overview');
  map.update(snapshot, {online: false, speedKmh: null}); assert.equal(map.mode, 'follow');
  map.update(snapshot, {online: false, speedKmh: 50}); assert.equal(map.mode, 'follow');
  map.update(snapshot, {online: true, elapsedMs: 0, speedKmh: 0}); assert.equal(map.mode, 'follow');
  assert.equal(map.route.context, null); map.destroy();
});

test('stale/offline/no-fix transitions retain last known GPS without resuming old interpolation', () => {
  const map = new LiveMap({request: async () => ({items: []})});
  const snapshot = n => ({sequence_number: n, last_seen_ms: n * 500, publish: {gps: point(n)}});
  map.update(snapshot(1), {online: true, elapsedMs: 0});
  map.update(snapshot(2), {online: true, elapsedMs: 0}); assert.equal(map.previousLive.sequence_number, 1);
  map.update(snapshot(2), {online: false, elapsedMs: 2000}); assert.equal(map.previousLive, null);
  map.update(snapshot(3), {online: true, elapsedMs: 0}); assert.equal(map.previousLive, null);
  map.update({sequence_number: 4, publish: {gps: point(4, {fix_valid: false})}}, {online: true, elapsedMs: 0});
  assert.equal(map.live, null); assert.equal(map.lastKnownLive.sequence_number, 3);
  map.update(snapshot(5), {online: true, elapsedMs: 0}); assert.equal(map.previousLive, null);
  map.update(snapshot(5), {online: true, elapsedMs: 2001}); assert.equal(map.previousLive, null);
  map.update(snapshot(6), {online: true, elapsedMs: 0}); assert.equal(map.previousLive, null);
  map.destroy();
});

test('paused pagination resumes after current page and synchronous request failure does not deadlock', async () => {
  let paused = true, count = 0;
  const route = new LiveRoute({shouldPause: () => paused, request: () => {
    count++; paused = true; return Promise.resolve({items: Array.from({length: 1000}, (_, i) => point(i))});
  }});
  route.setContext(context); await route.refresh(); assert.equal(count, 0);
  paused = false; await route.refresh(); assert.equal(count, 1); assert.equal(route.offset, 1000);
  assert.equal(route.complete, false); assert.equal(route.pending, null);
  paused = false; route.request = () => {throw new Error('Sync failure');};
  await route.refresh(); assert.equal(route.pending, null); assert.equal(route.error, 'Sync failure');
  route.request = async () => ({items: [point(1000)]}); await route.refresh();
  assert.equal(route.complete, true); assert.equal(route.offset, 1001);
});

test('late lower-sequence insertion shifts API offsets and reloads entire received route', async () => {
  const records = [point(0), point(2), point(3)], offsets = [];
  const route = new LiveRoute({request: async path => {
    const offset = Number(new URL(path, 'http://local').searchParams.get('offset')); offsets.push(offset);
    return {items: records.slice(offset, offset + 1000)};
  }});
  route.setContext(context); await route.refresh(); assert.equal(route.offset, 3);
  records.splice(1, 0, point(1)); await route.refresh();
  assert.deepEqual(offsets, [0, 3, 0]); assert.equal(route.complete, true); assert.equal(route.offset, 4);
  assert.deepEqual(route.segments[0].map(p => p.sequence_number), [0, 1, 2, 3]);
  assert.equal(route.first.sequence_number, 0); assert.equal(route.last.sequence_number, 3);
});

test('repeated shifted pagination stops with partial status instead of an unbounded reload loop', async () => {
  let calls = 0;
  const records = Array.from({length: 1000}, (_, i) => point(i));
  const route = new LiveRoute({request: async path => {
    calls++; const offset = Number(new URL(path, 'http://local').searchParams.get('offset'));
    return {items: offset ? [point(999)] : records};
  }});
  route.setContext(context); await route.refresh();
  assert.equal(calls, 4); assert.equal(route.complete, false); assert.equal(route.pending, null);
  assert.match(route.error, /cambiato/); assert.equal(route.offset, 1000);
});

test('camera marker and bearing interpolate smoothly across north; gaps and reduced motion snap', () => {
  let frame; global.requestAnimationFrame = fn => {frame = fn; return 1;}; global.cancelAnimationFrame = () => {};
  const map = new LiveMap({request: async () => ({items: []})});
  let position = {lng: 9, lat: 45}, camera = {bearing: 359}, rotation;
  map.marker = {getLngLat: () => position, setLngLat: p => {position = {lng: p[0], lat: p[1]};}, setRotation: r => rotation = r};
  map.map = {stop() {}, remove() {}, getBearing: () => camera.bearing, jumpTo: c => camera = c};
  map.online = true; map.elapsedMs = 0; map.previousLive = point(0); const next = point(1, {course_deg: 1});
  map.camera(next); assert.equal(camera.bearing, 359); assert.ok(frame);
  frame(performance.now() + 600); assert.equal(camera.bearing, 361); assert.equal(rotation, 361);
  assert.equal(position.lng, next.longitude);
  map.cameraKey = ''; map.previousLive = point(0); frame = null;
  map.camera(point(9, {course_deg: 1})); assert.equal(frame, null);
  map.reducedMotion.matches = true; map.cameraKey = ''; map.previousLive = point(8);
  map.camera(point(9)); assert.equal(frame, null); map.destroy();
  delete global.requestAnimationFrame; delete global.cancelAnimationFrame;
});

test('marker labels: a Driving v3 maneuver is never named through the v2 type table', () => {
  const {markerLabel} = require('../../backend/static/live-map.js');
  const original = global.WaveDrivingTiles;
  global.WaveDrivingTiles = {title: () => 'Frenata brusca'}; // v2 table: type 3 is a braking
  try {
    const v3 = {title: 'Sterzata · Forte', severity_label: 'Forte', event: {severity: 3}, location: {latitude: 1, longitude: 1}};
    assert.equal(markerLabel({members: [v3], top: v3}), 'Sterzata · Forte · intensità forte');
    const v2 = {event: {type: 3, severity: 3}, location: {latitude: 1, longitude: 1}};
    assert.equal(markerLabel({members: [v2], top: v2}), 'Frenata brusca · intensità severa');
    assert.match(markerLabel({members: [v3, v2], top: v3}), /^2 eventi di guida vicini · intensità massima forte$/);
    const unknown = {event: {severity: 9}};
    assert.match(markerLabel({members: [unknown], top: unknown}), /intensità non disponibile$/);
  } finally {
    if (original === undefined) delete global.WaveDrivingTiles; else global.WaveDrivingTiles = original;
  }
});
