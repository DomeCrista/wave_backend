'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../../gui/wave/src/next/calendar.js');

// 2026-11-18 è un mercoledì
const TODAY = '2026-11-18';
const trip = (id, day, hour, km, minutes, weekday) => ({ trip_id: id, day, hour, km, minutes, weekday, start_ms: id * 1000 });
const TRIPS = [
  trip(1, '2026-11-18', 8, 12.5, 20, 2), trip(2, '2026-11-18', 18, 30, 45, 2), trip(3, '2026-11-12', 18, 5, 10, 3),
  trip(4, '2025-11-19', 9, 2, 5, 2), trip(5, '2025-11-18', 9, 99, 99, 1), trip(6, '2026-11-11', 18, null, null, 2),
];

test('day arithmetic is calendar based and Monday is the first weekday', () => {
  assert.equal(C.isoOf(C.dayNum('2026-03-29') + 1), '2026-03-30');   // oltre l'ora legale
  assert.equal(C.weekdayOf(C.dayNum('2026-11-16')), 0);
  assert.equal(C.weekdayOf(C.dayNum('2026-11-22')), 6);
});

test('the year grid has 53 weeks of 7 days ending in the week of today', () => {
  const y = C.buildYear(TRIPS, { today: TODAY, metric: 'km' });
  assert.equal(y.cells.length, 53 * 7);
  const today = y.cells.find(c => c.day === TODAY);
  assert.deepEqual([today.col, today.row, today.future], [52, 2, false]);
  assert.equal(y.cells.filter(c => c.future).length, 4);              // giovedì..domenica
  assert.equal(y.cells[0].row, 0);
  assert.equal(C.weekdayOf(C.dayNum(y.cells[0].day)), 0);             // la prima colonna comincia di lunedì
});

test('the window is the last 365 days: older trips are out and never counted', () => {
  const y = C.buildYear(TRIPS, { today: TODAY });
  const first = y.cells.find(c => !c.out);
  assert.equal(first.day, '2025-11-19');
  assert.equal(y.cells.find(c => c.day === '2025-11-18').out, true);
  assert.deepEqual([y.totals.trips, y.totals.days], [5, 4]);          // viaggi 1,2,3,4,6 in 4 giorni: il 5 è fuori finestra
});

test('totals sum km, minutes and trips; a trip without digest counts as a trip only', () => {
  const y = C.buildYear(TRIPS, { today: TODAY });
  const d = y.cells.find(c => c.day === '2026-11-18');
  assert.deepEqual([d.trips, d.km, d.minutes], [2, 42.5, 65]);
  const noDigest = y.cells.find(c => c.day === '2026-11-11');
  assert.deepEqual([noDigest.trips, noDigest.km], [1, 0]);
});

test('levels: 0 for nothing, 1..4 by quartiles of the busy days, the metric changes the ranking', () => {
  const th = C.thresholds([1, 2, 3, 4, 5, 6, 7, 8, 0, 0]);
  assert.deepEqual(th, [2, 4, 6]);
  assert.deepEqual([0, 1, 2, 3, 4, 5, 7, 99].map(v => C.levelOf(v, th)), [0, 1, 1, 2, 2, 3, 4, 4]);
  assert.deepEqual(C.thresholds([0, 0]), [0, 0, 0]);
  assert.equal(C.levelOf(5, [0, 0, 0]), 4);
  const byKm = C.buildYear(TRIPS, { today: TODAY, metric: 'km' }), byTrips = C.buildYear(TRIPS, { today: TODAY, metric: 'trips' });
  const lv = (y, day) => y.cells.find(c => c.day === day).level;
  assert.equal(lv(byKm, '2026-11-18'), 4);
  assert.equal(lv(byTrips, '2026-11-18'), 4);                          // due viaggi: il massimo
  assert.equal(lv(byKm, '2026-11-17'), 0);
});

test('month labels sit on the week where the month starts and never crowd each other', () => {
  const y = C.buildYear([], { today: TODAY });
  const labels = y.months.map(m => m.label);
  assert.ok(labels.includes('nov') && labels.includes('dic') && labels.includes('gen'));
  for (let i = 1; i < y.months.length; i++) assert.ok(y.months[i].col - y.months[i - 1].col >= 3 - 1);
  const nov = y.months.at(-1);
  assert.equal(nov.label, 'nov');
  assert.equal(y.cells.slice(nov.col * 7, nov.col * 7 + 7).some(c => c.day === '2026-11-01'), true);
});

test('the hours grid counts trips per weekday and hour and finds the usual slot', () => {
  const hrs = C.buildHours(TRIPS, { metric: 'trips' });
  assert.equal(hrs.cells.length, 7);
  assert.equal(hrs.cells[0].length, 24);
  assert.equal(hrs.cells[2][18].trips, 2);                             // mercoledì 18: i viaggi 2 e 6
  assert.equal(hrs.cells[2][18].km, 30);
  assert.equal(hrs.cells[2][18].level, 4);
  assert.deepEqual(hrs.usual, { weekday: 2, hour: 18, trips: 6 });
  assert.equal(C.buildHours([], {}).usual, null);
  assert.equal(C.usualText(hrs.usual), 'Di solito guidi il mercoledì, soprattutto tra le 18 e le 19.');
});

test('texts are in Italian with commas and singular/plural', () => {
  const y = C.buildYear(TRIPS, { today: TODAY });
  assert.equal(C.dayText(y.cells.find(c => c.day === '2026-11-18')), 'Mercoledì 18 novembre 2026: 2 viaggi, 42,5 km, 1 h 5 min');
  assert.equal(C.dayText(y.cells.find(c => c.day === '2026-11-12')), 'Giovedì 12 novembre 2026: 1 viaggio, 5 km, 10 min');
  assert.equal(C.dayText(y.cells.find(c => c.day === '2026-11-17')), 'Martedì 17 novembre 2026: nessun viaggio');
  assert.equal(C.hourText(C.buildHours(TRIPS, {}).cells[3][18]), 'Giovedì alle 18: 1 viaggio, 5 km, 10 min');
  assert.equal(C.minText(120), '2 h');
});

test('todayISO uses the local date of the device', () => {
  assert.equal(C.todayISO(new Date(2026, 10, 3, 23, 59)), '2026-11-03');
});
