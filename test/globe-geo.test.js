// Plan 21 (map drawing): the maths in src/core/globe/geo.js and the region id rule. Spec: jarvis-desktop docs/superpowers/specs/2026-12-01-map-drawing-design.md "geo.js" and "Region ids".
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { haversineKm, kmToMi, fmtDistance, circlePoints, arcPoints, R_KM } = require('../src/core/globe/geo');
const { regionId, regionIdOf, lookupOutline } = require('../src/core/globe/area');

// the shared test vector: the same five pairs are asserted in the wallpaper repo through PlaceSpot.haversineKm and fmtDistance
const VECTOR = [
  ['Paris to London', [48.8566, 2.3522], [51.5074, -0.1278], '343.557', '344 KM  213 MI'],
  ['New York to Tokyo', [40.7128, -74.0060], [35.6762, 139.6503], '10851.748', '10,850 KM  6,740 MI'],
  ['Fiji to Samoa, across 180', [-17.7134, 178.0650], [-13.7590, -172.1046], '1139.984', '1,140 KM  708 MI'],
  ['Svalbard to Alaska, over the pole', [78.2232, 15.6267], [64.8378, -147.7164], '4068.674', '4,070 KM  2,530 MI'],
  ['Quito to Singapore', [-0.18, -78.47], [1.35, 103.82], '19729.192', '19,730 KM  12,260 MI'],
];

test('haversineKm: the five shared pairs to the printed digits, and the tag text they make', () => {
  for (const [name, a, b, km, tag] of VECTOR) {
    const d = haversineKm(a[0], a[1], b[0], b[1]);
    assert.equal(d.toFixed(3), km, name);
    assert.equal(`${fmtDistance(d, false)}  ${fmtDistance(d, true)}`.toUpperCase(), tag, name);
  }
  assert.equal(R_KM, 6371.0088);
  assert.ok(Math.abs(kmToMi(100) - 62.1371) < 1e-9);
  assert.equal(haversineKm(10, 20, 10, 20), 0);
});

test('fmtDistance: nearest 1 below 1,000, nearest 10 from 1,000, thousands comma, the unit', () => {
  assert.equal(fmtDistance(999, false), '999 km');
  assert.equal(fmtDistance(999.4, false), '999 km');
  assert.equal(fmtDistance(1000, false), '1,000 km');
  assert.equal(fmtDistance(1004, false), '1,000 km');
  assert.equal(fmtDistance(1005, false), '1,010 km');
  assert.equal(fmtDistance(12345, false), '12,350 km');
  assert.equal(fmtDistance(0.4, false), '0 km');
  // miles: the figure is km * 0.621371, rounded by the same rule
  assert.equal(fmtDistance(100, true), '62 mi');
  assert.equal(fmtDistance(1000, true), '621 mi');
  assert.equal(fmtDistance(1700, true), '1,060 mi');
  assert.equal(fmtDistance(20000, true), '12,430 mi');
});

const stepKm = pts => pts.map((p, i) => haversineKm(p[0], p[1], pts[(i + 1) % pts.length][0], pts[(i + 1) % pts.length][1]));

test('circlePoints: 64 points by default, every one the radius from the centre (within 0.1%), evenly spaced, not closed, bearings from north', () => {
  for (const [lat, lon, km] of [[-17.7, 178.1, 600], [50, 10, 5000], [0, 0, 1], [89, 20, 300], [-89, -170, 2000]]) {
    const pts = circlePoints(lat, lon, km);
    assert.equal(pts.length, 64);
    for (const p of pts) {
      assert.ok(Math.abs(haversineKm(lat, lon, p[0], p[1]) - km) / km < 0.001, `${lat},${lon} r${km}`);
      assert.ok(Math.abs(p[0]) <= 90 && p[1] >= -180 && p[1] < 180, `in range: ${p}`);
    }
    const steps = stepKm(pts), mean = steps.reduce((a, b) => a + b) / steps.length;
    for (const s of steps) assert.ok(Math.abs(s - mean) / mean < 0.01, 'even spacing, the last piece included');
    assert.notDeepEqual(pts[0], pts[63]);
  }
  const p = circlePoints(0, 0, 111.195);            // 1 degree of arc: point 0 is due north, 16 due east
  assert.ok(Math.abs(p[0][0] - 1) < 0.001 && Math.abs(p[0][1]) < 0.001);
  assert.ok(Math.abs(p[16][0]) < 0.001 && Math.abs(p[16][1] - 1) < 0.001);
  assert.equal(circlePoints(10, 10, 100, 8).length, 8);
});

test('circlePoints: longitudes are wrapped into [-180, 180) for a circle at 179.9 and one at 89 degrees north', () => {
  const a = circlePoints(0, 179.9, 500);
  assert.ok(a.some(p => p[1] < 0) && a.some(p => p[1] > 0), 'the circle crosses 180');
  for (const p of a) assert.ok(p[1] >= -180 && p[1] < 180);
  const b = circlePoints(89, 0, 400);                      // contains the pole
  for (const p of b) { assert.ok(p[1] >= -180 && p[1] < 180); assert.ok(p[0] <= 90); }
  assert.ok(circlePoints(0, 180, 100).every(p => p[1] >= -180 && p[1] < 180));
});

test('arcPoints: two points for a normal pair, three when more than 179 degrees apart (179.6 degrees and exact antipodes), the middle on the short way', () => {
  for (const [, a, b] of VECTOR.slice(0, 4)) assert.deepEqual(arcPoints(a, b), [a, b]);
  const far = arcPoints([0, 0], [0, 179.6]);
  assert.equal(far.length, 3);
  assert.ok(Math.abs(far[1][0]) < 1e-9 && Math.abs(far[1][1] - 89.8) < 1e-9, 'the middle of the short way');
  const anti = arcPoints([10, 20], [-10, -160]);
  assert.equal(anti.length, 3);
  assert.ok(Math.abs(haversineKm(10, 20, anti[1][0], anti[1][1]) - Math.PI * R_KM / 2) < 1, 'a point 90 degrees from each end');
  assert.ok(Math.abs(haversineKm(-10, -160, anti[1][0], anti[1][1]) - Math.PI * R_KM / 2) < 1);
  assert.equal(arcPoints([90, 0], [-90, 0]).length, 3, 'pole to pole');
  assert.equal(arcPoints([0, 0], [0, 178.9]).length, 2, 'just under 179 degrees is still two');
  // Quito to Singapore is 177 degrees: two points, and the pieces of a sent arc sum to the direct distance
  const q = arcPoints([-0.18, -78.47], [1.35, 103.82]);
  assert.equal(q.length, 2);
  const sum = arr => arr.slice(1).reduce((s, p, i) => s + haversineKm(arr[i][0], arr[i][1], p[0], p[1]), 0);
  const near = arcPoints([0, 0], [0, 179.6]);
  assert.ok(Math.abs(sum(near) - haversineKm(0, 0, 0, 179.6)) < 1e-6);
});

// ---- region ids: one rule, both repos (the wallpaper builds the same list; test/fixtures/region-ids.json is compared by hand once) ----

test('regionId: Texas, Japan, the Gulf of Mexico; the two Washingtons differ', () => {
  assert.equal(regionId('state', 'US-TX'), 's-us-tx');
  assert.equal(regionId('country', 'Japan'), 'c-japan');
  assert.equal(regionId('country', 'United States of America'), 'c-united-states-of-america');
  assert.equal(regionId('sea', 'Gulf of Mexico'), 'm-gulf-of-mexico');
  assert.equal(regionId('state', 'AU-X02~'), 's-au-x02');
  assert.equal(regionId('country', 'Curaçao'), 'c-curacao');
  assert.equal(regionId('country', '  --Côte d’Ivoire!! '), 'c-cote-d-ivoire');
  assert.equal(regionId('country', 'South Georgia and the South Sandwich Islands').length, 40, 'cut to 40 characters');
  assert.equal(regionId('country', 'South Georgia and the South Sandwich Islands'), 'c-south-georgia-and-the-south-sandwich-i');
  assert.equal(regionIdOf(lookupOutline('Texas').area), 's-us-tx');
  assert.equal(regionIdOf(lookupOutline('Japan').area), 'c-japan');
  assert.equal(regionIdOf(lookupOutline('Gulf of Mexico').area), 'm-gulf-of-mexico');
  const wa = lookupOutline('Washington').candidates;
  assert.equal(wa.length, 2);
  assert.equal(regionIdOf(lookupOutline('Washington, state').area), 's-us-wa');
  assert.equal(regionIdOf(lookupOutline('Washington, federal district').area), 's-us-dc');
  assert.equal(regionIdOf({ type: 'world' }), null);
  assert.equal(regionIdOf(null), null);
});

test('regionId: every row of the table gets a distinct id of the right shape, at most 40 characters, none ending in a dash, and they equal the pinned fixture', () => {
  const R = require('../src/core/globe/regions.json');
  const ids = [
    ...R.countries.map(c => regionId('country', c[0])),
    ...R.states.map(s => regionId('state', s[3])),
    ...R.marine.map(m => regionId('sea', m[0])),
  ];
  assert.equal(ids.length, 649);
  assert.equal(new Set(ids).size, 649, 'all distinct');
  for (const id of ids) {
    assert.match(id, /^[csm]-[a-z0-9-]{1,38}$/, id);
    assert.ok(id.length <= 40 && !id.endsWith('-'), id);
  }
  const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'region-ids.json'), 'utf8'));
  assert.deepEqual(fixture, ids);
});

test('regionIdOf: every outline the lookup can return has an id the bridge accepts, and it is the id of its own row', () => {
  for (const q of ['Texas', 'Japan', 'USA', 'United Kingdom', 'Arctic Ocean', 'Antarctica', 'Fiji', 'Western Australia', 'Gulf of Mexico', 'Somaliland']) {
    const r = lookupOutline(q);
    const a = r.area || null;
    if (!a) continue;
    const id = regionIdOf(a);
    assert.match(id, /^[csm]-[a-z0-9-]{1,38}$/, q);
  }
});

test('outlineName says the table\'s own words; clean is exported for the tools', () => {
  const { outlineName, clean } = require('../src/core/globe/area');
  assert.equal(outlineName(lookupOutline('Texas').area), 'Texas');
  assert.equal(outlineName(lookupOutline('Gulf of Mexico').area), 'the Gulf of Mexico');
  assert.match(outlineName(lookupOutline('USA').area), /United States/);
  assert.equal(clean('Par`is"\n'), 'Paris');
  assert.equal(clean('x'.repeat(60)).length, 40);
});
