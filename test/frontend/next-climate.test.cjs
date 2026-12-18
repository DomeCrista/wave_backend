'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../../gui/wave/src/next/sig-climate.js');

const MEASURED = {
  status: 'measured', observed_s: 1190, engine_s: 1147, fan_s: 1190, ac_s: 1135, fan_percent: 100, ac_percent: 99, duty_percent: 38,
  ac_liters: 0.7489, ambient_c: { mean: 14.8, min: 14.0, max: 15.5 }, evaporator_c: { mean: 4.0, min: 1.2, max: 6.9 },
  series: { step_s: 60, fan: [100, 100], ac: [100, 100, 0, null], evap: [4, 4.2, 3.9, 4.1, 4.4, 4, 3.8, 4.1, 4.3, 4] },
};

test('durations read in words', () => {
  assert.equal(C.minutes(0), '0 min');
  assert.equal(C.minutes(20), 'meno di 1 min');
  assert.equal(C.minutes(38 * 60), '38 min');
  assert.equal(C.minutes(65 * 60), '1 h 05');
  assert.equal(C.minutes(null), '—');
});

test('a trip without climate data shows nothing to read', () => {
  assert.equal(C.tripView(null), null);
  assert.equal(C.tripView({ status: 'error' }), null);
  assert.equal(C.tripView({ status: 'measured', engine_s: 0 }), null);
});

test('the trip card leads with the minutes of cooling and never calls the litres a cost', () => {
  const v = C.tripView(MEASURED);
  assert.equal(v.headline, '19 min');
  assert.deepEqual(v.facts[0], ['Clima acceso', '19 min', '99 % del tempo a motore acceso']);
  const liters = v.facts.find(f => f[0] === 'Litri nel frattempo');
  assert.equal(liters[1], '0,75 L');
  assert.match(liters[2], /non è il costo del clima/);
  assert.ok(!v.facts.some(f => f[0] === 'Ventilatore'), 'fan equal to cooling adds nothing');
  assert.equal(v.cells.length, 4);
  assert.equal(v.evap.length, 10);
  assert.equal(v.none, false);
});

test('fan-only time is shown apart and a short chart of probe values is dropped', () => {
  const v = C.tripView({ ...MEASURED, ac_s: 300, ac_percent: 26, series: { step_s: 60, ac: [0, 50], evap: [null, 4] } });
  assert.ok(v.facts.some(f => f[0] === 'Ventilatore'));
  assert.equal(v.evap, null);
  assert.equal(C.tripView({ ...MEASURED, ac_s: 10, ac_percent: 1 }).none, true);
});

test('the statistics never claim a cost the backend did not attribute', () => {
  const stats = {
    trips_total: 92, trips_measured: 56, trips_with_ac: 38, ac_s: 37653, ac_percent: 81, ac_liters: 27.61, ambient_c: { min: 7.6, max: 17.8 },
    by_ambient: [{ from_c: 12, to_c: 16, trips: 29, ac_percent: 83,
      idle: { on: { l_h: 0.718, reliable: true }, off: { l_h: 0.693, reliable: false } } },
    { from_c: 8, to_c: 12, trips: 14, ac_percent: 83, idle: { on: { l_h: 0.7, reliable: true }, off: { l_h: 0.66, reliable: true } } }],
    model_check: { engaged_s: 639, released_s: 2533, delta_l_h: 0.02, responds: false },
    cost: { status: 'not_attributable', extra_l: null, reason: 'model_blind' },
  };
  const v = C.statsView(stats);
  assert.match(v.sentence, /non si può attribuire/);
  assert.equal(v.attributable, false);
  assert.match(v.bins[0].note, /troppo pochi dati/);
  assert.match(v.bins[1].note, /0,70 L\/h col clima, 0,66 L\/h senza/);
  assert.match(v.detail, /0,02 L\/h/);
  assert.match(v.scope, /d’estate/);
  const ok = C.statsView({ ...stats, cost: { status: 'estimated', extra_l: 1.234, scope: 'idle_only' } });
  assert.match(ok.sentence, /Circa 1,2 L, solo da fermo/);
  assert.equal(C.statsView({ trips_measured: 0 }), null);
});
