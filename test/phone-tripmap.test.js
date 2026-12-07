const test = require('node:test');
const assert = require('node:assert/strict');
const { tripMap } = require('../src/core/phone/tripmap');

test('tripMap: ends by name only (home is "Home"), the route cut to max points, spans moved onto kept points', () => {
  const points = Array.from({ length: 1001 }, (_, i) => [32 + i / 1000, -99 + i / 1000]);
  const m = tripMap({
    origin: { name: 'Abilene', lat: 32, lon: -99, exact: true }, dest: { name: 'Dallas', address: '1 Secret St', lat: 33, lon: -98 },
    route: { points, traffic: [{ from: 500, to: 600, kind: 'jam', delayMin: 4 }] },
    stops: [{ name: 'Fuel', kinds: ['fuel'], lat: 32.5, lon: -98.5, km: 120, at: 1 }, { name: 'bad' }],
    weather: [{ lat: 32.2, lon: -98.8, words: 'rain', severe: false }], summary: { km: 290 },
  }, { max: 101 });
  assert.deepEqual(m.origin, { name: 'Home', lat: 32, lon: -99 });
  assert.deepEqual(m.dest, { name: 'Dallas', lat: 33, lon: -98 });
  assert.ok(!JSON.stringify(m).includes('Secret'));
  assert.equal(m.points.length, 101);
  assert.deepEqual(m.points[0], points[0]); assert.deepEqual(m.points.at(-1), points.at(-1));
  assert.deepEqual(m.traffic, [{ from: 50, to: 60, kind: 'jam', delayMin: 4 }]);
  assert.equal(m.stops.length, 1);
  assert.equal(m.km, 290);
  assert.equal(tripMap(null), null);
  assert.equal(tripMap({ origin: { name: 'Town', lat: 1, lon: 2, exact: false } }).origin.name, 'Town');
});
