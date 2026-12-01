const test = require('node:test');
const assert = require('node:assert/strict');
const { placeOf, countryName, table, NEAR_HOME_MI } = require('../src/core/globe/place');
const { haversineMi } = require('../src/core/globe/query');

// A test home in Texas, with digits that cannot turn up in a name or a count.
const HOME = { lat: 32.7777, lon: -97.3333 };
const MI_PER_DEG_LAT = 69.09;
const north = mi => ({ lat: HOME.lat + mi / MI_PER_DEG_LAT, lon: HOME.lon });

test('a point in Texas names the state and the country', () => {
  const p = placeOf(32.9, -97.0, { home: null });
  assert.deepEqual(p, { text: 'Texas, United States', nearHome: false, kind: 'state' });
});

test('the open sea is named with its article; a coastal point can fall in a gulf', () => {
  assert.deepEqual(placeOf(28.0, -79.2, { home: null }), { text: 'the North Atlantic Ocean', nearHome: false, kind: 'sea' });
  assert.equal(placeOf(60.1, 25.2, { home: null }).text, 'the Gulf of Finland');
  assert.equal(placeOf(25, -90, {}).text, 'the Gulf of Mexico', 'no options at all');
});

test('a country with no state table is named by its country alone (with "the" where English wants it)', () => {
  assert.deepEqual(placeOf(64.5, 26.5, { home: null }), { text: 'Finland', nearHome: false, kind: 'country' });
  assert.equal(placeOf(52.2, 0.1, { home: null }).text, 'the United Kingdom');
  assert.equal(placeOf(52.4, 5.0, { home: null }).text, 'the Netherlands');
});

test('Fiji at 179.9 and at -179.9 (across the antimeridian) is Fiji on both sides', () => {
  assert.equal(placeOf(-16.6, 179.9, { home: null }).text, 'Fiji');
  assert.equal(placeOf(-16.85, -179.9, { home: null }).text, 'Fiji');
});

test('a point no outline holds falls back to whole degrees, never more', () => {
  const p = placeOf(0.2, 121.5, { home: null });
  assert.equal(p.kind, 'coords');
  assert.equal(p.text, 'around 0° N, 122° E');
  assert.equal(p.nearHome, false);
  const s = placeOf(-0.4, 120.5, { home: null }).text;
  assert.ok(/^around \d+° [NS], \d+° [EW]$/.test(s), s);
  assert.ok(!/\.\d/.test(s), 'no decimals: ' + s);
});

test('nearHome is true within 30 miles, false beyond, and then there is no place text at all', () => {
  assert.equal(NEAR_HOME_MI, 30);
  const a = north(29), b = north(31);
  assert.ok(haversineMi(a.lat, a.lon, HOME.lat, HOME.lon) < 30);
  assert.ok(haversineMi(b.lat, b.lon, HOME.lat, HOME.lon) > 30);
  assert.deepEqual(placeOf(a.lat, a.lon, { home: HOME }), { text: null, nearHome: true, kind: 'home' });
  assert.deepEqual(placeOf(b.lat, b.lon, { home: HOME }), { text: 'Texas, United States', nearHome: false, kind: 'state' });
  assert.deepEqual(placeOf(HOME.lat, HOME.lon, { home: HOME }), { text: null, nearHome: true, kind: 'home' });
});

test('no home configured, or a home that is not numbers: nothing is near home', () => {
  const at = north(1);
  for (const home of [null, undefined, {}, { lat: 'x', lon: 1 }, { lat: NaN, lon: NaN }]) {
    assert.equal(placeOf(at.lat, at.lon, { home }).nearHome, false, JSON.stringify(home));
  }
  assert.equal(placeOf(at.lat, at.lon).nearHome, false);
});

test('a position that is not numbers has no place', () => {
  for (const [la, lo] of [[NaN, 1], [1, Infinity], ['1', 2], [null, null], [undefined, 0]]) {
    assert.deepEqual(placeOf(la, lo, { home: HOME }), { text: null, nearHome: false, kind: null }, String([la, lo]));
  }
});

test('the outline table is decoded once and a warm lookup is fast', () => {
  const first = table();
  placeOf(32.9, -97.0, {});
  assert.equal(table(), first, 'the same decoded table every time');
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < 20; i++) placeOf(32.9 + i / 100, -97.0, {});
  const msEach = Number(process.hrtime.bigint() - t0) / 1e6 / 20;
  assert.ok(msEach < 50, `a warm lookup took ${msEach} ms`);
});

test('countryName: an ISO code to a country name, null when the table has none', () => {
  assert.equal(countryName('CY'), 'Cyprus');
  assert.equal(countryName('US'), 'the United States');
  assert.equal(countryName('GB'), 'the United Kingdom');
  assert.equal(countryName('cy'), 'Cyprus', 'case does not matter');
  assert.equal(countryName('ZZ'), null);
  assert.equal(countryName('constructor'), null);
  assert.equal(countryName(null), null);
  assert.equal(countryName('USA'), null);
});
