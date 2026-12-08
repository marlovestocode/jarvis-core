const test = require('node:test');
const assert = require('node:assert/strict');
const sky = require('../src/core/space/sky');
const { createGroup } = require('../src/core/skills/space');

// synthetic place and time: a mid-latitude town, early evening in December 2026
const cfg = { location: { lat: 35, lon: -100 } };
const opts = { ms: Date.UTC(2026, 11, 5, 3, 0), timeZone: 'America/Chicago' };

test('findTarget: planets, the Moon, named stars, Bayer names, constellations', () => {
  assert.equal(sky.findTarget('the Moon').id, 'moon');
  assert.equal(sky.findTarget('Saturn').id, 'saturn');
  assert.equal(sky.findTarget('betelgeuse').star.name, 'Betelgeuse');
  assert.equal(sky.findTarget('Alp Lyr').star.name, 'Vega');
  assert.equal(sky.findTarget('Orion').star.name, 'Rigel');
  assert.equal(sky.findTarget('nothing here'), null);
});

test('describe: Saturn is up in the south on a December 2026 evening', () => {
  const r = sky.describe('Saturn', cfg, opts);
  assert.ok(r.ok);
  assert.ok(r.now.alt > 40 && r.now.az > 150 && r.now.az < 230, `alt ${r.now.alt} az ${r.now.az}`);
  assert.match(r.text, /well placed from/);
});

test('describe: the Sun gets a safety warning, unknown names a plain answer, no location a plain refusal', () => {
  assert.match(sky.describe('the sun', cfg, opts).text, /solar filter/);
  assert.match(sky.describe('zorg', cfg, opts).text, /don't know/);
  assert.match(sky.describe('Mars', {}, opts).text, /no location/);
});

test('Polaris sits at the latitude, due north', () => {
  const w = sky.where(sky.findTarget('Polaris'), cfg.location, opts.ms);
  assert.ok(Math.abs(w.alt - 35) < 1.2 && (w.az < 2 || w.az > 358), `alt ${w.alt} az ${w.az}`);
});

test('tonight and best_nights answer in one line', () => {
  assert.match(sky.tonight(cfg, opts).text, /^Dark from .* Up tonight: .*Saturn/);
  assert.match(sky.bestNights('jupiter', cfg, opts).text, /^Best nights for Jupiter/);
});

test('the space group: triggers on sky questions, not on everyday ones', () => {
  const g = createGroup({ getConfig: () => cfg });
  const hit = s => g.triggers.some(t => t.re.test(s));
  for (const s of ['where do I point to see Saturn', 'can I see Jupiter tonight', 'what is up tonight', 'best night to see Mars', 'take the telescope out']) assert.ok(hit(s), s);
  for (const s of ['can I see you later', 'show me Mars on the globe', 'play some music']) assert.ok(!hit(s), s);
  for (const s of ['what are my birthday stars', 'what would I weigh on Mars', 'how fast am I moving', 'where did my atoms come from']) assert.ok(hit(s), s);
  for (const s of ['what time is sunset', 'when does it get dark tonight', 'what phase is the moon', 'when is the next eclipse', 'when are the Geminids']) assert.ok(hit(s), s);
  assert.deepEqual(g.tools.map(t => t.name), ['sky_find', 'sun_moon', 'space_facts', 'sky_lab']);
});

const facts = require('../src/core/space/facts');
test('space facts: birthday stars, weight, clocks, radio bubble', () => {
  const now = Date.UTC(2026, 11, 5);
  assert.match(facts.birthdayStars(Date.UTC(1990, 4, 14), now).text, /Arcturus/);
  assert.match(facts.birthdayStars(Date.UTC(2030, 0, 1), now).text, /birth date in the past/);
  assert.match(facts.gravity(100).text, /Mars 38\b/);
  assert.match(facts.relativity(520, NaN, now).text, /4\.9 nanoseconds/);
  assert.match(facts.radioBubble(now).text, /now 91 light years out/);
});

test('stargazing forecast ranks clear, moonless nights first and says when clouds are unknown', () => {
  const cfg = { location: { lat: 35, lon: -100 } }, ms = Date.UTC(2026, 11, 5, 18), time = [], cover = [];
  for (let h = 0; h < 8 * 24; h++) { const t = new Date(ms + h * 3600e3); time.push(t.toISOString().slice(0, 16)); cover.push(Math.floor(h / 24) === 3 ? 0 : 90); }
  const r = sky.stargazing(cfg, { time, cover }, { ms, timeZone: 'UTC' });
  assert.ok(r.ok && r.nights.length >= 6);
  assert.ok(r.best.clouds < 10, 'the one clear night wins');
  assert.match(r.text, /% cloud/);
  const none = sky.stargazing(cfg, null, { ms, timeZone: 'UTC' });
  assert.match(none.text, /unavailable now/);
});

test('stargazing score: low cloud hurts more than thin high cloud; damp air and wind are named; dew warned', () => {
  const cfg = { location: { lat: 35, lon: -100 } }, ms = Date.UTC(2026, 11, 5, 18);
  const mk = slot => { const c = { time: [], cover: [], low: [], mid: [], high: [], rh: [], dewSpread: [], wind: [], pop: [] };
    for (let h = 0; h < 8 * 24; h++) { c.time.push(new Date(ms + h * 3600e3).toISOString().slice(0, 16)); const s = slot(Math.floor(h / 24)); for (const k of Object.keys(s)) c[k].push(s[k]); }
    return c; };
  const base = { cover: 60, low: 0, mid: 0, high: 60, rh: 40, dewSpread: 15, wind: 5, pop: 0 };
  const r = sky.stargazing(cfg, mk(d => (d === 2 ? { ...base, low: 60, high: 0 } : d === 4 ? { ...base, high: 0, cover: 0, rh: 95, dewSpread: 2, wind: 25 } : base)), { ms, timeZone: 'UTC' });
  const byDay = n => r.nights[n];   // night n falls in the forecast's day bucket n (dark starts a few hours after ms)
  assert.ok(byDay(2).score < byDay(1).score, 'low cloud night scores below a high-cloud night with the same cover');
  assert.ok(byDay(4).hurts.includes('damp hazy air') && byDay(4).hurts.includes('wind'));
  assert.equal(byDay(4).dew, true);
  assert.match(r.text, /rule of thumb/);
  assert.match(r.text, /\/100/);
});
