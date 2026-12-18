'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../../gui/wave/src/pet.js');

test('the page is recognised from the address', () => {
  assert.equal(P.pageOf('/'), 'live');
  assert.equal(P.pageOf('/costs'), 'costs');
  assert.equal(P.pageOf('/trips'), 'trips');
  assert.equal(P.pageOf('/trips/42'), 'trip');
  assert.equal(P.pageOf('/boh'), null);
});

test('the context always carries the page and the period the page declares', () => {
  assert.deepEqual(P.buildContext('costs', null), { page: 'costs' });
  assert.deepEqual(P.buildContext('costs', () => ({ period: 'questo_mese' })), { page: 'costs', period: 'questo_mese' });
  assert.deepEqual(P.buildContext('costs', () => ({ period: undefined })), { page: 'costs' });
  assert.deepEqual(P.buildContext('costs', () => { throw new Error('x'); }), { page: 'costs' });
});

test('answers and errors become chat messages', () => {
  assert.equal(P.outcome(200, { status: 'ok', answer: 'Hai speso 10 €' }).kind, 'ok');
  assert.equal(P.outcome(200, { status: 'empty', answer: 'Nessun dato' }).kind, 'soft');
  assert.equal(P.outcome(409, null).kind, 'error');
  assert.equal(P.outcome(0, null).kind, 'error');
});
