const test = require('node:test');
const assert = require('node:assert/strict');
const geo = require('../src/core/trips/geo');
const sun = require('../src/core/trips/sun');

const ABILENE = { lat: 32.4487, lon: -99.7331 };
const DALLAS = { lat: 32.7767, lon: -96.797 };

test('distKm Abilene to Dallas is about 290 km', () => {
  const d = geo.distKm(ABILENE, DALLAS);
  assert.ok(d > 270 && d < 290, `got ${d}`);
  assert.equal(geo.distKm(ABILENE, ABILENE), 0);
});

test('bearingDeg due east is 90 and due north is 0', () => {
  assert.ok(Math.abs(geo.bearingDeg({ lat: 0, lon: 0 }, { lat: 0, lon: 1 }) - 90) < 1e-6);
  assert.ok(Math.abs(geo.bearingDeg({ lat: 0, lon: 0 }, { lat: 1, lon: 0 }) - 0) < 1e-6);
  const west = geo.bearingDeg({ lat: 0, lon: 0 }, { lat: 0, lon: -1 });
  assert.ok(west >= 0 && west < 360 && Math.abs(west - 270) < 1e-6);
});

test("encodePolyline matches Google's example", () => {
  const pts = [{ lat: 38.5, lon: -120.2 }, { lat: 40.7, lon: -120.95 }, { lat: 43.252, lon: -126.453 }];
  assert.equal(geo.encodePolyline(pts), '_p~iF~ps|U_ulLnnqC_mqNvxq`@');
  assert.equal(geo.encodePolyline([]), '');
});

test('cumulative and pointAt walk the line', () => {
  const pts = [{ lat: 0, lon: 0 }, { lat: 0, lon: 1 }, { lat: 0, lon: 2 }];
  const cum = geo.cumulative(pts);
  assert.equal(cum.length, 3);
  assert.equal(cum[0], 0);
  assert.ok(Math.abs(cum[2] - 2 * cum[1]) < 1e-9);
  const mid = geo.pointAt(pts, cum, cum[1] * 1.5);
  assert.ok(Math.abs(mid.lat) < 1e-9 && Math.abs(mid.lon - 1.5) < 1e-6);
  assert.deepEqual(geo.pointAt(pts, cum, -5), pts[0]);
  assert.deepEqual(geo.pointAt(pts, cum, 1e9), pts[2]);
});

test('sample includes both ends and spaces points', () => {
  const pts = [{ lat: 0, lon: 0 }, { lat: 0, lon: 1 }, { lat: 0, lon: 2 }];
  const total = geo.cumulative(pts)[2];   // about 222 km
  const s = geo.sample(pts, 50);
  assert.deepEqual([s[0].lat, s[0].lon, s[0].km], [0, 0, 0]);
  const last = s[s.length - 1];
  assert.ok(Math.abs(last.lon - 2) < 1e-9 && Math.abs(last.km - total) < 1e-6);
  assert.equal(s.length, Math.floor(total / 50) + 2);
  assert.ok(Math.abs(s[1].km - 50) < 1e-6 && Math.abs(s[2].km - 100) < 1e-6);
  assert.equal(geo.sample([pts[0]], 50).length, 1);
});

test('simplify keeps ends and caps length', () => {
  const pts = [];
  for (let i = 0; i <= 200; i++) pts.push({ lat: i * 0.01, lon: Math.sin(i / 5) * 0.05 });
  const out = geo.simplify(pts, 20);
  assert.ok(out.length <= 20 && out.length >= 2, `got ${out.length}`);
  assert.deepEqual(out[0], pts[0]);
  assert.deepEqual(out[out.length - 1], pts[pts.length - 1]);
  assert.equal(geo.simplify(pts.slice(0, 5), 20).length, 5);
});

test('bbox returns south, west, north, east', () => {
  assert.deepEqual(geo.bbox([{ lat: 1, lon: 5 }, { lat: -2, lon: 3 }, { lat: 4, lon: -1 }]), { s: -2, w: -1, n: 4, e: 5 });
});

test('sunPosition at solar noon on the equinox at the equator is near 90 degrees', () => {
  const noon = Date.UTC(2026, 2, 20, 12, 7);   // 20 Mar 2026, local solar noon at lon 0 (equation of time about -7 min)
  const p = sun.sunPosition(noon, 0, 0);
  assert.ok(p.elevation > 88, `elevation ${p.elevation}`);
  assert.ok(p.azimuth >= 0 && p.azimuth < 360);
});

test('sunPosition in Abilene on the June solstice afternoon has the sun in the west', () => {
  const p = sun.sunPosition(Date.UTC(2026, 5, 21, 23, 0), ABILENE.lat, ABILENE.lon);   // 6 pm CDT
  assert.ok(p.elevation > 20 && p.elevation < 40, `elevation ${p.elevation}`);
  assert.ok(p.azimuth > 250 && p.azimuth < 300, `azimuth ${p.azimuth}`);
});

test('isDark at local midnight in Abilene is true, at noon false', () => {
  assert.equal(sun.isDark(Date.UTC(2026, 11, 1, 6, 0), ABILENE.lat, ABILENE.lon), true);
  assert.equal(sun.isDark(Date.UTC(2026, 11, 1, 18, 0), ABILENE.lat, ABILENE.lon), false);
});
