'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../../gui/wave/src/next/trophies.js');

const DATA = {
  items: [
    { code: 'distanza_50', name: 'Fuori porta', tier: 'bronzo', group: 'Strada', count: 2, last_ms: Date.UTC(2026, 10, 12, 10) },
    { code: 'distanza_300', name: 'Maratona', tier: 'oro', group: 'Strada', count: 0 },
    { code: 'custom:4', name: 'Pendolare', tier: 'argento', group: 'Personali', count: 1, rule_id: 4 },
  ],
  by_trip: { 7: ['distanza_50', 'custom:4'], 8: ['distanza_50'] },
};
const METRICS = [{ key: 'distance_km', label: 'Distanza', unit: 'km', min: 0, max: 2000 }, { key: 'hour', label: 'Ora di partenza', unit: 'h', min: 0, max: 23 }];

test('the trophies of a trip come with the most precious first', () => {
  assert.deepEqual(T.tripItems(DATA, 7).map(i => i.name), ['Pendolare', 'Fuori porta']);
  assert.deepEqual(T.tripItems(DATA, 9), []);
  assert.deepEqual(T.tripItems(null, 7), []);
  assert.deepEqual(T.badge(DATA, 7), { tier: 'argento', count: 2, names: ['Pendolare', 'Fuori porta'] });
  assert.equal(T.badge(DATA, 9), null);
});

test('the board puts won trophies first and keeps every group', () => {
  const groups = T.grouped(DATA.items);
  assert.deepEqual(groups.map(g => g[0]), T.GROUPS);
  assert.deepEqual(groups[0][1].map(i => i.name), ['Fuori porta', 'Maratona']);
  assert.equal(T.wonText(DATA.items[1]), 'Non ancora vinta');
  assert.match(T.wonText(DATA.items[0]), /^Vinta 2 volte, l’ultima il 12 novembre$/);
});

test('the progress bar is full only for a won trophy and empty of meaning without data', () => {
  assert.equal(T.progressPct({ count: 2, progress: 1 }), 100);
  assert.equal(T.progressPct({ count: 0, progress: 0.376 }), 37);
  assert.equal(T.progressPct({ count: 0, progress: 0.999 }), 99);   // close is not won
  assert.equal(T.progressPct({ count: 0, progress: null }), null);
  assert.equal(T.progressPct({ count: 0 }), null);
});

test('a personal trophy is checked like the backend does', () => {
  const ok = { name: 'Pendolare', tier: 'oro', conditions: [{ metric: 'distance_km', op: 'gte', value: 20 }] };
  assert.equal(T.checkRule(ok, METRICS), null);
  assert.match(T.checkRule({ ...ok, name: 'x' }, METRICS), /nome/);
  assert.match(T.checkRule({ ...ok, tier: 'platino' }, METRICS), /bronzo/);
  assert.match(T.checkRule({ ...ok, conditions: [] }, METRICS), /condizioni/);
  assert.match(T.checkRule({ ...ok, conditions: [{ metric: 'hour', op: 'gte', value: NaN }] }, METRICS), /numero/);
  assert.match(T.checkRule({ ...ok, conditions: [{ metric: 'hour', op: 'gte', value: 30 }] }, METRICS), /da 0 a 23/);
  assert.equal(T.parseNum('5,5'), 5.5);
  assert.ok(Number.isNaN(T.parseNum('')));
  assert.ok(Number.isNaN(T.parseNum('5 km')));
});
