// Percorsi abituali e punti critici (WI-152/153): la parte pura di gui/wave/src/next/places.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../../gui/wave/src/next/places.js');

test('route names: zones or places, loops as «Giro»', () => {
  assert.equal(P.routeName({from: {name: 'Casa'}, to: {name: 'Luogo A'}}), 'Casa → Luogo A');
  assert.equal(P.routeName({loop: true, from: {name: 'Casa'}, to: {name: 'Casa'}}), 'Giro da Casa');
  assert.equal(P.routeName({from: null, to: {}}), 'Luogo → Luogo');
});

test('hour strip: 24 cells, taller = longer, best and worst marked, single-day hours flagged', () => {
  const slots = [{hour: 7, duration_min: 18, trips: 4, days: 4, comparable: true}, {hour: 8, duration_min: 26, trips: 5, days: 5, comparable: true},
    {hour: 9, duration_min: 22, trips: 1, days: 1, comparable: false}];
  const cells = P.hourStrip(slots, {hour: 7, worst_hour: 8});
  assert.equal(cells.length, 24);
  assert.ok(cells[0].empty);
  assert.ok(cells[7].best && cells[8].worst);
  assert.ok(cells[7].level < cells[9].level && cells[9].level < cells[8].level);
  assert.equal(cells[8].level, 1);
  assert.equal(cells[9].comparable, false);
  assert.equal(P.hourStrip([{hour: 5, duration_min: 10, trips: 1, days: 1}], null)[5].level, .6);   // one value: mid height
});

test('advice texts', () => {
  assert.equal(P.bestText({hour: 7, value: 17.2, worst_hour: 8, gain: 7.7}), 'Partendo tra le 7 e le 8 ci metti di solito 17 min: 8 min meno che tra le 8 e le 9.');
  assert.equal(P.bestText(null), null);
  assert.equal(P.cheapText({hour: 23, value: 5.6, gain: .4}), 'Il consumo più basso è tra le 23 e le 0: 5,6 L/100 km di solito.');
  assert.equal(P.cheapText({hour: 7, value: 5.6, gain: 0}), null);
});

test('trip deltas against the route median', () => {
  assert.equal(P.deltaText(.4), 'come al solito');
  assert.equal(P.deltaText(3.2), '+3 min');
  assert.equal(P.deltaText(-2.6), '−3 min');
  assert.equal(P.deltaText(null), null);
  assert.deepEqual([-2, 0, 2, 5].map(P.deltaTone), ['ok', null, 'warn', 'bad']);
  assert.equal(P.when({weekday: 0, hour: 7, minute: 5}), 'lunedì alle 07:05');
});

test('spots: radius grows with the square root, texts say how often and on how many days', () => {
  assert.equal(P.spotRadius(1, 1), 24);
  assert.ok(P.spotRadius(1, 16) < P.spotRadius(4, 16) && P.spotRadius(4, 16) < P.spotRadius(16, 16));
  const c = {main: 'hard_brake', count: 4, days: 3, by_category: {hard_brake: 3, braking: 1}};
  assert.equal(P.spotTitle(c), 'Frenate forti');
  assert.equal(P.spotSub(c), '4 volte in 3 giorni diversi');
  assert.equal(P.spotSub({count: 1, days: 1}), '1 volta in 1 giorno');
  assert.equal(P.spotMix(c), 'frenate forti 3, frenate 1');
  assert.deepEqual(P.DEFAULT_CATS, ['braking', 'acceleration', 'steering', 'hard_brake']);
});

test('heat map: palette from transparent to the theme colour to the peak, width and alpha bounded', () => {
  const pal = P.heatPalette([10, 20, 30], [255, 255, 255]);
  assert.equal(pal.length, 1024);
  assert.deepEqual([...pal.slice(0, 4)], [10, 20, 30, 0]);          // no density: invisible
  assert.deepEqual([...pal.slice(1020, 1024)], [255, 255, 255, 255]); // the most driven road: the peak colour
  const mid = Math.round(.45 * 255) * 4;
  assert.deepEqual([...pal.slice(mid, mid + 3)], [10, 20, 30]);     // in the middle: the theme colour
  for (let i = 7; i < 1024; i += 4) assert.ok(pal[i] >= pal[i - 4]);  // alpha never goes down
  assert.equal(P.heatWidth(3), 2);
  assert.equal(P.heatWidth(20), 6);
  assert.equal(P.heatAlpha(1), .45);
  assert.equal(P.heatAlpha(10000), .07);
  assert.ok(P.heatAlpha(100) < P.heatAlpha(10));
});
