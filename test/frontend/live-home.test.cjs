const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('../../gui/wave/src/live-home.js');

const base = {hasSnapshot: true, online: true, elapsed: 400, settled: true,
  backend: {status: 'ok', mqtt: {enabled: true, healthy: true}},
  gps: {level: 4, muted: false, label: 'Fix 3D', detail: '9 satelliti'},
  network: {level: 5, muted: false, strength: 'Forte', label: '4G · -60 dBm'}, quality: {fresh: 5, total: 5}};

test('viaggio in corso solo con ESP che invia dati', () => {
  assert.equal(H.tripInProgress(base), true);
  assert.equal(H.tripInProgress({...base, online: false}), false);
  assert.equal(H.tripInProgress({...base, hasSnapshot: false}), false);
  assert.equal(H.tripInProgress(null), false);
});

test('barre di stato: tutto operativo', () => {
  const m = H.healthMeters(base);
  assert.deepEqual(Object.keys(m), ['esp', 'backend', 'mqtt', 'gps', 'mobile', 'quality']);
  assert.equal(m.esp.pct, 100); assert.equal(m.gps.pct, 80); assert.equal(m.mobile.pct, 100); assert.equal(m.quality.pct, 100);
  assert.equal(H.overall(m)[0], 'Tutto operativo');
});

test('barre di stato: ESP offline, MQTT giù, backend degradato', () => {
  const off = H.healthMeters({...base, online: false, elapsed: 90000, quality: {fresh: 0, total: 5}, gps: {...base.gps, muted: true}});
  assert.equal(off.esp.value, 'Offline'); assert.equal(off.quality.tone, 'muted'); assert.equal(off.gps.tone, 'muted');
  assert.equal(H.overall(off)[0], 'ESP offline');
  const bad = H.healthMeters({...base, backend: {status: 'degraded', mqtt: {enabled: true, healthy: false}}});
  assert.equal(bad.backend.tone, 'warn'); assert.equal(bad.mqtt.tone, 'bad'); assert.equal(H.overall(bad)[0], 'Da controllare');
  assert.equal(H.healthMeters({...base, backend: {status: 'ok', mqtt: {enabled: false}}}).mqtt.value, 'Non attivo');
  assert.equal(H.healthMeters({...base, backend: null}).backend.tone, 'bad');
  assert.equal(H.healthMeters({...base, backend: null, settled: false}).backend.tone, 'muted');
});

test('qualità dati: soglie 80/40', () => {
  const tone = fresh => H.healthMeters({...base, quality: {fresh, total: 5}}).quality.tone;
  assert.deepEqual([tone(5), tone(4), tone(2), tone(1)], ['ok', 'ok', 'warn', 'bad']);
});

test('durata leggibile', () => {
  assert.equal(H.formatDuration(3723000), '1 h 2 min'); assert.equal(H.formatDuration(65000), '1 min 5 s');
  assert.equal(H.formatDuration(null), 'Non disponibile');
});

test('il riepilogo sceglie il più recente viaggio concluso, mai quello in corso', () => {
  const items = [{id: 9, state: 'IN_PROGRESS'}, {id: 8, state: 'STOP_CANDIDATE'}, {id: 7, state: 'COMPLETED'}, {id: 6, state: 'COMPLETED'}];
  assert.equal(H.pickFinalTrip(items).id, 7);
  assert.equal(H.pickFinalTrip([{id: 1, state: 'PARTIAL'}]).id, 1);
  assert.equal(H.pickFinalTrip([{id: 1, state: 'IN_PROGRESS'}, {id: 2, state: 'UNKNOWN'}]), null);
  assert.equal(H.pickFinalTrip(undefined), null);
});
