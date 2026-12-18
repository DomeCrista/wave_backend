// Scheda «Grafici» del viaggio (GUI-100): la parte pura di trip-charts-model.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../../gui/wave/src/next/trip-charts-model.js');

const payload = (over = {}) => ({
  status: 'ok', bucket_ms: 1000, duration_ms: 6000, t: [0, 1000, 2000, 3000, 4000, 5000], km: [.01, .02, .04, .06, .08, .1],
  lanes: {speed: [[30, 60, null, 70, 80, 4], [28, 58, null, 69, 78, 3], [32, 62, null, 71, 82, 5]], fuel: [[3, 4, null, 5, 6, 1], [3, 4, null, 5, 6, 1], [3, 4, null, 5, 6, 1]]},
  cats: {gear: [2, 3, null, 4, 4, 1], limit: [50, 50, 50, 50, 0, null]}, flags: {stt: [0, 0, null, 0, 0, 1]},
  samples: {keys: ['t_ms', 'speed', 'rpm', 'torque', 'fuel', 'pedal', 'gear', 'brake', 'accel'],
    rows: [[0, 30, 2000, 60, 3, 20, 2, 0, .5], [1000, 60, 2200, 90, 4, 30, 3, 0, .2], [3000, 70, 1900, 80, 5, 25, 4, 0, 0], [4000, 80, 2100, 100, 6, 40, 4, 0, 0], [5000, 4, 900, 10, 1, 0, 1, 12, -1]]},
  gaps: [[1000, 3000]], ...over});

test('prepare: absent stays null, instant L/100 only when moving, over-limit runs', () => {
  const d = M.prepare(payload());
  assert.equal(d.ok, true);
  assert.equal(d.lanes.speed.mean[2], null);
  assert.deepEqual(d.mid.slice(0, 2), [500, 1500]);
  assert.equal(d.l100[0], 10);           // 3 L/h a 30 km/h
  assert.equal(d.l100[2], null);         // nessun dato
  assert.equal(d.l100[5], null);         // 4 km/h: fermo, niente L/100 km
  assert.deepEqual(d.over, [{from: 1, to: 1}, {from: 3, to: 3}]);   // 60 e 70 oltre 50+5; 80 con «fine limite» (0) non conta
  assert.equal(d.samples[0].speed, 30);
  assert.equal(M.prepare({status: 'empty'}).ok, false);
  assert.equal(M.prepare(null).ok, false);
});

test('axis: distance at the middle of each interval', () => {
  const d = M.prepare(payload());
  assert.deepEqual(M.xs(d, 'km').slice(0, 2), [.005, .015]);
  assert.equal(M.xs(d, 't'), d.mid);
});

test('weights: half the gap to each neighbour, long gaps do not count', () => {
  const w = M.weights([{t: 0}, {t: 1000}, {t: 2000}, {t: 60000}]);
  assert.deepEqual(w.slice(0, 2), [1, 1]);
  assert.equal(w[3], 1);                  // isolato dopo un buco: solo il suo passo
});

test('histogram and quantile are time weighted, gear ratios and speed bands', () => {
  const d = M.prepare(payload());
  const {bins, total} = M.histogram(d.samples, 'speed', [0, 50, 100]);
  assert.ok(total > 0);
  assert.equal(bins.length, 2);
  assert.ok(Math.abs(bins[0].share + bins[1].share - 1) < 1e-9);
  assert.equal(M.quantile(d.samples, 'speed', .5) >= 30, true);
  const g = M.gearRatios(d.samples);
  assert.deepEqual(g.map(x => x.gear), [2, 3, 4]);   // 1ª a 4 km/h esclusa
  assert.equal(Math.round(g[0].ratio * 10) / 10, 15);
  const bands = M.speedBands(d.samples);
  assert.equal(bands.length, M.SPEED_BANDS.length);
  assert.equal(bands.find(b => b.from === 70).l100, null);   // meno di 0,2 km nella fascia
});

test('engine map cells and runs', () => {
  const d = M.prepare(payload());
  const m = M.engineMap(d.samples);
  assert.ok(m.cells.length >= 3);
  assert.ok(m.maxS > 0);
  assert.equal(M.engineMap([{t: 0, rpm: 300, torque: 5}]), null);
  assert.deepEqual(M.runs([1, 1, null, 2, 2, 2]), [{from: 0, to: 1, v: 1}, {from: 3, to: 5, v: 2}]);
});

test('ticks, extent, nearest, clock', () => {
  assert.deepEqual(M.ticks(0, 100, 4), [0, 25, 50, 75, 100]);
  assert.deepEqual(M.extent([[0, 87]], {zero: true}), [0, 100]);
  const [lo, hi] = M.extent([[-3, 4]]);
  assert.ok(lo <= -3 && hi >= 4);
  assert.equal(M.extent([[null]]), null);
  assert.equal(M.nearest([0, 10, 20], 14), 1);
  assert.equal(M.nearest([0, 10, 20], 16), 2);
  assert.equal(M.clock(61000), '1:01');
  assert.equal(M.clock(3723000), '1:02:03');
});
