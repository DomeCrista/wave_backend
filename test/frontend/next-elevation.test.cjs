// Altimetria (WI-170) e copertura rete (WI-169): la parte pura di sig-elevation.js e coverage.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../../gui/wave/src/next/sig-elevation.js');
const C = require('../../gui/wave/src/next/coverage.js');

test('elevation: chart input, minimum rounded down to 10 m, short profiles refused', () => {
  const p = E.prepare([[0, 104.4], [1.5, 130], [12, 98.6]]);
  assert.deepEqual(p.values, [104.4, 130, 98.6]);
  assert.equal(p.min, 90);
  assert.equal(p.max, 140);
  assert.deepEqual(p.labels, ['0,0 km', '1,5 km', '12 km']);
  assert.equal(E.prepare([[0, 1]]), null);
  assert.equal(E.prepare(null), null);
});

test('elevation: rows per slope class, empty classes skipped', () => {
  const rows = E.classRows({climb: {km: 2.48, l_per_100km: 8.14}, flat: {km: 0, l_per_100km: null}, descent: {km: 0.3, l_per_100km: null}});
  assert.deepEqual(rows, [['In salita', '8,1 L/100 km', '2,5 km'], ['In discesa', '—', '0,3 km']]);
});

test('coverage: levels and cell text', () => {
  assert.equal(C.level(-60), 'ok');
  assert.equal(C.level(-90), 'warn');
  assert.equal(C.level(-105), 'bad');
  assert.equal(C.level(null), 'none');
  assert.equal(C.cellText({dbm: -92, tech: '4G', samples: 3, gaps: 1}), '-92 dBm, debole · 4G · 3 misure · 1 buco di ricezione');
  assert.equal(C.cellText({dbm: null, samples: 0, gaps: 2}), 'nessuna misura · 2 buchi di ricezione');
});

test('coverage: summary', () => {
  assert.deepEqual(C.summary({trips: 3, cells_total: 40, gaps_total: 2, cells: [{dbm: -110}, {dbm: -60}]}), {trips: 3, cells: 40, gaps: 2, weak: 1});
  assert.deepEqual(C.summary(null), {trips: 0, cells: 0, gaps: 0, weak: 0});
});
