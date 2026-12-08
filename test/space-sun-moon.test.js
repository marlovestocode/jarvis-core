// Sun and Moon from home (astronomy-engine), cross-checked against the wallpaper's own sky engine. No network.
const test = require('node:test');
const assert = require('node:assert/strict');
const sm = require('../src/core/space/sun-moon');
const SE = require('../src/core/space/sky-engine');
const sky = require('../src/core/space/sky');

const CFG = { location: { lat: 32.4487, lon: -99.7331 } };
const TZ = 'America/Chicago';
const AT = Date.parse('2026-12-08T18:00:00Z');   // noon in Abilene
const MIN = 60000;

test('localMidnight: the start of the local day in the given zone', () => {
  assert.equal(new Date(sm.localMidnight(AT, TZ)).toISOString(), '2026-12-08T06:00:00.000Z');   // CST is UTC-6
  assert.equal(new Date(sm.localMidnight(AT, 'UTC')).toISOString(), '2026-12-08T00:00:00.000Z');
});

test('day: sunrise before noon before sunset, twilight in order, about 10 h of daylight in December', () => {
  const d = sm.day(CFG, { at: AT, timeZone: TZ });
  assert.ok(d.sunrise < d.noon && d.noon < d.sunset);
  assert.ok(d.sunset < d.civil.dusk && d.civil.dusk < d.nautical.dusk && d.nautical.dusk < d.astronomical.dusk);
  assert.ok(d.astronomical.dusk < d.astronomical.dawn && d.astronomical.dawn < d.nautical.dawn && d.nautical.dawn < d.civil.dawn);   // dawn is tomorrow morning's
  assert.ok(d.civil.dawn - d.sunrise > 20 * 3600000 && d.civil.dawn - d.sunrise < 24 * 3600000);
  assert.ok(d.dayMs > 9.9 * 3600000 && d.dayMs < 10.4 * 3600000, `${d.dayMs / 3600000} h`);
  // solar noon in Abilene (99.73 W) in early December is close to 12:30 local
  const noonLocal = (d.noon - sm.localMidnight(AT, TZ)) / MIN;
  assert.ok(Math.abs(noonLocal - 750) < 10, `noon at ${noonLocal} min`);
});

test('agreement with sky-engine: astronomical dusk within 5 minutes of the wallpaper engine', () => {
  const d = sm.day(CFG, { at: AT, timeZone: TZ });
  const win = sky.darkWindow({ lat: 32.4487, lon: -99.7331 }, d.astronomical.dusk + 30 * MIN, -18);   // the dark window in progress
  assert.ok(Math.abs(win.start - d.astronomical.dusk) <= 10 * MIN + 5 * MIN, `${(win.start - d.astronomical.dusk) / MIN} min`);   // sky.js steps in 10 min
  const alt = SE.sky({ lat: 32.4487, lon: -99.7331 }, SE.jdFromMs(d.sunset)).sunAlt;
  // sunset = the upper limb on the horizon; sky-engine's sunAlt is the apparent (refracted) centre, so about -0.27° (the Sun's radius)
  assert.ok(Math.abs(alt - -0.27) < 0.25, `sun at ${alt}° at sunset`);
});

test('moon: phase name, lit fraction 0..1, distance in the real range', () => {
  const d = sm.day(CFG, { at: AT, timeZone: TZ });
  assert.ok(d.moon.lit >= 0 && d.moon.lit <= 1);
  assert.ok(d.moon.distanceKm > 356000 && d.moon.distanceKm < 407000);
  assert.equal(sm.phaseName(0), 'new moon');
  assert.equal(sm.phaseName(180), 'full moon');
  assert.equal(sm.phaseName(95), 'first quarter');
  const q = sm.nextQuarters(AT);
  assert.equal(q.length, 4);
  assert.ok(q.every((x, i) => i === 0 || x.at > q[i - 1].at));
  assert.ok(q[0].at > AT && q[3].at - AT < 30 * 86400000);
});

test('eclipses: next lunar and local solar eclipse are in the future with a kind', () => {
  const e = sm.eclipses(CFG, AT);
  assert.ok(e.lunar.at > AT && ['penumbral', 'partial', 'total'].includes(e.lunar.kind));
  assert.equal(typeof e.lunar.visible, 'boolean');
  assert.ok(e.solar.at > AT && ['partial', 'annular', 'total'].includes(e.solar.kind));
});

test('meteor showers: next peaks in date order; the Geminids peak near Dec 14', () => {
  const list = sm.meteorShowers(CFG, AT, 3, TZ);
  assert.equal(list.length, 3);
  assert.equal(list[0].name, 'Geminids');
  const day = new Date(list[0].peak).toISOString().slice(0, 10);
  assert.ok(['2026-12-13', '2026-12-14', '2026-12-15'].includes(day), day);
  assert.ok(list.every((s, i) => i === 0 || s.peak >= list[i - 1].peak));
});

test('describe*: plain text with times, and no location says so', () => {
  assert.match(sm.describeDay(CFG, { at: AT, timeZone: TZ }).text, /Sun today: rises 7:\d\d AM/);
  assert.match(sm.describeMoon(CFG, { at: AT, timeZone: TZ }).text, /Next phases: /);
  assert.match(sm.describeEclipses(CFG, { at: AT, timeZone: TZ }).text, /Next lunar eclipse/);
  assert.match(sm.describeMeteors(CFG, { at: AT, timeZone: TZ }).text, /Geminids around Mon, Dec 14|Geminids around Sun, Dec 13/);
  assert.equal(sm.describeDay({}, { at: AT }).ok, false);
});
