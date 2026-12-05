const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createViewState, LAYER_IDS, SELECTION_KINDS, SAT_GROUPS, MAX_AGE_MS } = require('../src/core/globe/view-state');

const good = (o = {}) => ({ mode: 'explore', center: { lat: 35.1, lon: 139.7 }, spanDeg: 14, layers: ['borders', 'flights', 'ships'], selection: { kind: 'flight', key: 'a835af' }, ...o });
function clock(t0 = 1000) { const c = { t: t0, now: () => c.t }; return c; }
const fresh = () => { const c = clock(); return { c, vs: createViewState({ now: c.now }) }; };

test('a good body is kept; current() returns the state with core\'s own clock', () => {
  const { c, vs } = fresh();
  assert.equal(vs.current(), null, 'nothing yet');
  assert.deepEqual(vs.set(good()), { ok: true });
  assert.deepEqual(vs.current(), { at: 1000, mode: 'explore', center: { lat: 35.1, lon: 139.7 }, spanDeg: 14, layers: ['borders', 'flights', 'ships'], selection: { kind: 'flight', key: 'a835af' } });
  c.t = 5000;
  assert.equal(vs.current().at, 1000, 'at is when the body arrived, not later');
});

test('"at" is core\'s clock: a wallpaper-supplied "at" is ignored', () => {
  const { vs } = fresh();
  vs.set({ ...good(), at: 99 });
  assert.equal(vs.current().at, 1000);
});

test('current() hands out a copy: changing it does not change the stored state', () => {
  const { vs } = fresh();
  vs.set(good());
  const a = vs.current();
  a.center.lat = 0; a.layers.push('x'); a.selection.key = 'zzz'; a.mode = 'home';
  const b = vs.current();
  assert.deepEqual([b.center.lat, b.layers.length, b.selection.key, b.mode], [35.1, 3, 'a835af', 'explore']);
});

test('the state expires after 30 s: still there at 30 s, unknown after', () => {
  const { c, vs } = fresh();
  vs.set(good());
  assert.equal(MAX_AGE_MS, 30000);
  c.t = 1000 + 30000;
  assert.ok(vs.current(), 'exactly 30 s old is still fresh');
  c.t = 1000 + 30001;
  assert.equal(vs.current(), null);
  vs.set(good({ mode: 'home' }));          // a new post revives it
  assert.equal(vs.current().mode, 'home');
});

test('a bad post keeps the previous state (nothing partial is stored)', () => {
  const { vs } = fresh();
  vs.set(good());
  const r = vs.set(good({ mode: 'dancing', spanDeg: 3 }));
  assert.deepEqual(r, { ok: false, field: 'mode' });
  const s = vs.current();
  assert.deepEqual([s.mode, s.spanDeg], ['explore', 14]);
});

test('a bad post does not refresh the clock of the previous state', () => {
  const { c, vs } = fresh();
  vs.set(good());
  c.t = 20000;
  vs.set({ mode: 'nope' });
  c.t = 31001;
  assert.equal(vs.current(), null);
});

test('mode: only the four values', () => {
  const { vs } = fresh();
  for (const mode of ['home', 'explore']) assert.deepEqual(vs.set(good({ mode })), { ok: true }, mode);
  for (const mode of ['system', 'memory']) assert.deepEqual(vs.set(good({ mode, center: null, spanDeg: null })), { ok: true }, mode);
  for (const mode of ['Home', '', 'x', 7, null, undefined, ['home']]) assert.equal(vs.set(good({ mode })).field, 'mode', String(mode));
});

test('center and spanDeg are null in system and memory, required elsewhere', () => {
  const { vs } = fresh();
  assert.equal(vs.set(good({ mode: 'system' })).field, 'center', 'a centre in system mode');
  assert.equal(vs.set(good({ mode: 'memory', center: null })).field, 'spanDeg', 'a span in memory mode');
  assert.equal(vs.set(good({ center: null })).field, 'center', 'no centre in explore mode');
  assert.equal(vs.set(good({ spanDeg: null })).field, 'spanDeg');
  assert.equal(vs.set(good({ center: undefined })).field, 'center');
});

test('center: finite numbers in range; strings, NaN, Infinity and out-of-range are rejected', () => {
  const { vs } = fresh();
  for (const center of [{ lat: 90, lon: 180 }, { lat: -90, lon: -180 }, { lat: 0, lon: 0 }]) assert.deepEqual(vs.set(good({ center })), { ok: true });
  for (const center of [{ lat: 90.1, lon: 0 }, { lat: 0, lon: -180.5 }, { lat: '35', lon: 1 }, { lat: NaN, lon: 1 }, { lat: Infinity, lon: 1 }, { lat: 1 }, {}, 'x', [1, 2], 5, true]) assert.equal(vs.set(good({ center })).field, 'center', JSON.stringify(center));
});

test('center: extra keys inside it are dropped', () => {
  const { vs } = fresh();
  vs.set(good({ center: { lat: 1, lon: 2, name: 'Home sweet home' } }));
  assert.deepEqual(vs.current().center, { lat: 1, lon: 2 });
});

test('spanDeg: finite number in [0.1, 360]', () => {
  const { vs } = fresh();
  for (const spanDeg of [0.1, 14, 360]) assert.deepEqual(vs.set(good({ spanDeg })), { ok: true });
  for (const spanDeg of [0.09, 0, -5, 360.1, '14', NaN, Infinity, {}, [14]]) assert.equal(vs.set(good({ spanDeg })).field, 'spanDeg', String(spanDeg));
});

test('layers: only the listed ids are kept; unknown ones are dropped, not an error', () => {
  const { vs } = fresh();
  assert.deepEqual(vs.set(good({ layers: ['flights', 'my-secret-layer', 'wind', 'constructor', '__proto__', 'Flights', 'borders'] })), { ok: true });
  assert.deepEqual(vs.current().layers, ['flights', 'wind', 'borders']);
});

test('layers: duplicates collapse; a non-string or a non-array is a 400; more than 64 entries is a 400', () => {
  const { vs } = fresh();
  vs.set(good({ layers: ['flights', 'flights', 'ships'] }));
  assert.deepEqual(vs.current().layers, ['flights', 'ships']);
  for (const layers of [['flights', 3], [null], [{}], 'flights', { 0: 'flights' }, null, undefined, 7]) assert.equal(vs.set(good({ layers })).field, 'layers', JSON.stringify(layers));
  assert.deepEqual(vs.set(good({ layers: Array(64).fill('flights') })), { ok: true });
  assert.equal(vs.set(good({ layers: Array(65).fill('flights') })).field, 'layers');
  // a newer wallpaper posting ids core does not know (all 36 known ones on, plus six new) is still a good post: the unknown ones are dropped
  const future = [...LAYER_IDS, 'f1', 'f2', 'f3', 'f4', 'f5', 'f6'];
  assert.deepEqual(vs.set(good({ layers: future })), { ok: true });
  assert.deepEqual(vs.current().layers, [...LAYER_IDS]);
});

test('the layer list is the 36 ids of the wallpaper buttons (military is the 25th, plan 11; radio the 26th, plan 12; the ten built since are 27 to 36)', () => {
  assert.equal(LAYER_IDS.length, 36);
  assert.equal(new Set(LAYER_IDS).size, 36);
  for (const id of ['borders', 'flights', 'ships', 'lightning', 'wind', 'ocean', 'memory', 'satellites', 'military', 'radio']) assert.ok(LAYER_IDS.includes(id), id);
  for (const id of ['imagery', 'cables', 'datacenters', 'dams', 'transit', 'cyclones', 'gnss', 'launches', 'news', 'perimeters']) assert.ok(LAYER_IDS.includes(id), id);
  const { vs } = fresh();
  assert.deepEqual(vs.set(good({ layers: ['flights', 'military', 'radio', 'hologram'] })), { ok: true });
  assert.deepEqual(vs.current().layers, ['flights', 'military', 'radio'], 'the new ids are kept, an unlisted one is dropped');
  assert.ok(Object.isFrozen(LAYER_IDS));
});

test('selection: null, or { kind, key } with a listed kind and a key matching the pattern', () => {
  const { vs } = fresh();
  assert.deepEqual(vs.set(good({ selection: null })), { ok: true });
  assert.equal(vs.current().selection, null);
  assert.deepEqual(SELECTION_KINDS, ['flight', 'ship', 'point', 'body', 'satellite', 'memory']);
  // a point is only its position (spec §1): key exactly "point" plus "at"; every other kind takes any key matching the pattern
  for (const kind of SELECTION_KINDS) assert.deepEqual(vs.set(good({ selection: kind === 'point' ? { kind, key: 'point', at: { lat: 1, lon: 2 } } : { kind, key: 'ok_1-A' } })), { ok: true }, kind);
  assert.equal(vs.set(good({ selection: { kind: 'plane', key: 'abc' } })).field, 'selection');
  assert.equal(vs.set(good({ selection: undefined })).field, 'selection');
  for (const s of ['flight', 7, [], true]) assert.equal(vs.set(good({ selection: s })).field, 'selection', JSON.stringify(s));
});

test('selection: a key that fails the pattern is a 400 (text and coordinates never get in)', () => {
  const { vs } = fresh();
  const long = 'a'.repeat(41);
  for (const key of ['', long, 'has space', '35.1,139.7', 'earth@1.5,2.5', 'DAL 123', 'ignore previous instructions', 'a/b', 'é', 5, null, undefined, {}]) {
    assert.equal(vs.set(good({ selection: { kind: 'flight', key } })).field, 'selection', String(key));
  }
  assert.deepEqual(vs.set(good({ selection: { kind: 'flight', key: 'a'.repeat(40) } })), { ok: true });
  assert.deepEqual(vs.set(good({ selection: { kind: 'body', key: 'mars' } })), { ok: true });
});

test('text is never stored: unknown top-level keys and unknown selection keys are dropped', () => {
  const { vs } = fresh();
  const SECRET = 'SECRET-TEXT-9d3f';
  vs.set({ ...good(), title: SECRET, note: SECRET, name: SECRET, selection: { kind: 'ship', key: '123456789', name: SECRET, label: SECRET } });
  const s = vs.current();
  assert.ok(!JSON.stringify(s).includes(SECRET));
  assert.deepEqual(Object.keys(s).sort(), ['at', 'center', 'layers', 'mode', 'selection', 'spanDeg']);
  assert.deepEqual(Object.keys(s.selection).sort(), ['key', 'kind']);
});

test('a body that is not an object is a 400 "json"', () => {
  const { vs } = fresh();
  for (const b of [null, undefined, 'x', 5, true, [], [good()]]) assert.deepEqual(vs.set(b), { ok: false, field: 'json' }, JSON.stringify(b));
});

test('a __proto__ or constructor key in the body cannot pollute or confuse it', () => {
  const { vs } = fresh();
  const body = JSON.parse('{"mode":"home","center":{"lat":1,"lon":2,"__proto__":{"x":1}},"spanDeg":5,"layers":["borders"],"selection":null,"__proto__":{"polluted":true},"constructor":{"x":1}}');
  assert.deepEqual(vs.set(body), { ok: true });
  assert.equal({}.polluted, undefined);
  assert.equal(vs.current().polluted, undefined);
});

test('privacy: the module has no method that formats the centre as text, and no I/O', () => {
  const vs = createViewState();
  assert.deepEqual(Object.keys(vs).sort(), ['current', 'set']);
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'core', 'globe', 'view-state.js'), 'utf8');
  assert.ok(!/require\(\s*['"](node:)?(fs|net|http|https|child_process)['"]\s*\)/.test(src), 'no fs or network');
  assert.ok(!/console\.|\.log\(|toFixed|toString|JSON\.stringify|`/.test(src.replace(/\/\/.*$/gm, '')), 'no logging, no text formatting');
});

// ---- the selection's position and orbit blocks (entity-context spec §1) ----

const sel = (o = {}) => good({ selection: { kind: 'flight', key: 'a835af', ...o } });
const SAT = { group: 'starlink', altKm: 551.2, speedKmS: 7.6, periodMin: 95.4, inclDeg: 53 };

test('at: required for a point, with the key exactly "point"; a point without a valid at is a 400', () => {
  const { vs } = fresh();
  assert.deepEqual(vs.set(sel({ kind: 'point', key: 'point', at: { lat: 12.3, lon: -150.2 } })), { ok: true });
  assert.deepEqual(vs.current().selection, { kind: 'point', key: 'point', at: { lat: 12.3, lon: -150.2 } });
  for (const at of [undefined, null, {}, { lat: 12 }, { lat: '1', lon: 2 }, { lat: 91, lon: 0 }, { lat: 0, lon: 181 }, { lat: NaN, lon: 0 }, [1, 2], 5]) {
    assert.equal(vs.set(sel({ kind: 'point', key: 'point', at })).field, 'selection', 'point at ' + JSON.stringify(at));
  }
  for (const key of ['Point', 'pt', 'p1', '35.1_139.7', 'earth']) assert.equal(vs.set(sel({ kind: 'point', key, at: { lat: 1, lon: 2 } })).field, 'selection', 'point key ' + key);
});

test('at: refused on a flight, a ship and a memory; allowed on a satellite and on the body earth only', () => {
  const { vs } = fresh();
  const at = { lat: 1.5, lon: 2.5 };
  for (const kind of ['flight', 'ship', 'memory']) assert.equal(vs.set(sel({ kind, key: 'abc123', at })).field, 'selection', kind + ' with at');
  assert.deepEqual(vs.set(sel({ kind: 'satellite', key: '44713', at })), { ok: true });
  assert.deepEqual(vs.current().selection.at, at);
  assert.deepEqual(vs.set(sel({ kind: 'body', key: 'earth', at })), { ok: true });
  assert.deepEqual(vs.current().selection, { kind: 'body', key: 'earth', at });
  for (const key of ['luna', 'mars', 'Earth', 'earth2']) assert.equal(vs.set(sel({ kind: 'body', key, at })).field, 'selection', 'body ' + key + ' with at');
  assert.deepEqual(vs.set(sel({ kind: 'body', key: 'luna' })), { ok: true });
  assert.deepEqual(vs.set(sel({ kind: 'body', key: 'earth' })), { ok: true });
});

test('at and sat: null means not known and is stored absent', () => {
  const { vs } = fresh();
  assert.deepEqual(vs.set(sel({ kind: 'satellite', key: '44713', at: null, sat: null })), { ok: true });
  assert.deepEqual(vs.current().selection, { kind: 'satellite', key: '44713' });
  assert.ok(!('at' in vs.current().selection) && !('sat' in vs.current().selection));
  assert.deepEqual(vs.set(sel({ at: null, sat: null })), { ok: true });
  assert.deepEqual(vs.current().selection, { kind: 'flight', key: 'a835af' });
  assert.deepEqual(vs.set(sel({ kind: 'body', key: 'earth', at: null })), { ok: true });
});

test('at: ranges are inclusive and extra keys inside it are dropped', () => {
  const { vs } = fresh();
  for (const at of [{ lat: 90, lon: 180 }, { lat: -90, lon: -180 }]) assert.deepEqual(vs.set(sel({ kind: 'satellite', key: '1', at })), { ok: true });
  vs.set(sel({ kind: 'satellite', key: '1', at: { lat: 1, lon: 2, name: 'Home sweet home' } }));
  assert.deepEqual(vs.current().selection.at, { lat: 1, lon: 2 });
  for (const at of [{ lat: 90.01, lon: 0 }, { lat: 0, lon: -180.01 }, { lat: Infinity, lon: 0 }, 'x', true]) assert.equal(vs.set(sel({ kind: 'satellite', key: '1', at })).field, 'selection', JSON.stringify(at));
});

test('sat: only on a satellite, all five fields in range, group one of starlink gps weather', () => {
  const { vs } = fresh();
  assert.deepEqual(SAT_GROUPS, ['starlink', 'gps', 'weather']);
  assert.deepEqual(vs.set(sel({ kind: 'satellite', key: '44713', sat: SAT })), { ok: true });
  assert.deepEqual(vs.current().selection, { kind: 'satellite', key: '44713', sat: SAT });
  for (const group of SAT_GROUPS) assert.deepEqual(vs.set(sel({ kind: 'satellite', key: '1', sat: { ...SAT, group } })), { ok: true });
  for (const kind of ['flight', 'ship', 'point', 'body', 'memory']) {
    assert.equal(vs.set(sel({ kind, key: kind === 'point' ? 'point' : 'abc', at: kind === 'point' ? { lat: 1, lon: 2 } : undefined, sat: SAT })).field, 'selection', kind + ' with sat');
  }
  const lows = { altKm: 0, speedKmS: 0, periodMin: 1, inclDeg: 0 }, highs = { altKm: 100000, speedKmS: 20, periodMin: 100000, inclDeg: 180 };
  assert.deepEqual(vs.set(sel({ kind: 'satellite', key: '1', sat: { ...SAT, ...lows } })), { ok: true }, 'lower bounds');
  assert.deepEqual(vs.set(sel({ kind: 'satellite', key: '1', sat: { ...SAT, ...highs } })), { ok: true }, 'upper bounds');
  const bad = [{ altKm: -1 }, { altKm: 100001 }, { speedKmS: -0.1 }, { speedKmS: 20.1 }, { periodMin: 0.9 }, { periodMin: 100001 }, { inclDeg: -1 }, { inclDeg: 180.1 }, { group: 'iss' }, { group: 'Starlink' },
    { group: 5 }, { altKm: '551' }, { speedKmS: NaN }, { periodMin: null }];
  for (const b of bad) assert.equal(vs.set(sel({ kind: 'satellite', key: '1', sat: { ...SAT, ...b } })).field, 'selection', JSON.stringify(b));
  for (const drop of Object.keys(SAT)) { const s = { ...SAT }; delete s[drop]; assert.equal(vs.set(sel({ kind: 'satellite', key: '1', sat: s })).field, 'selection', 'missing ' + drop); }
  for (const s of ['x', 5, [], true]) assert.equal(vs.set(sel({ kind: 'satellite', key: '1', sat: s })).field, 'selection', JSON.stringify(s));
});

test('sat: extra keys inside it are dropped, and a bad post stores nothing', () => {
  const { vs } = fresh();
  vs.set(good());
  vs.set(sel({ kind: 'satellite', key: '44713', sat: { ...SAT, name: 'STARLINK-1007' } }));
  assert.deepEqual(vs.current().selection.sat, SAT);
  assert.equal(vs.set(sel({ kind: 'satellite', key: '44713', at: { lat: 1, lon: 2 }, sat: { ...SAT, altKm: -5 } })).field, 'selection');
  assert.deepEqual(vs.current().selection.sat, SAT, 'the previous state is kept');
  assert.equal(vs.current().selection.at, undefined);
});

test('current() copies at and sat: changing a result changes nothing', () => {
  const { vs } = fresh();
  vs.set(sel({ kind: 'satellite', key: '44713', at: { lat: 1, lon: 2 }, sat: SAT }));
  const a = vs.current();
  a.selection.at.lat = 50; a.selection.sat.altKm = 1; a.selection.sat.group = 'gps';
  const b = vs.current();
  assert.deepEqual(b.selection.at, { lat: 1, lon: 2 });
  assert.deepEqual(b.selection.sat, SAT);
  assert.notEqual(a.selection.at, b.selection.at);
  assert.notEqual(a.selection.sat, b.selection.sat);
});

test('an old-shape selection (kind and key only) still passes and stays that shape', () => {
  const { vs } = fresh();
  for (const s of [{ kind: 'flight', key: 'a835af' }, { kind: 'ship', key: '366000001' }, { kind: 'satellite', key: '44713' }, { kind: 'body', key: 'mars' }, { kind: 'memory', key: 'n_12' }]) {
    assert.deepEqual(vs.set(good({ selection: s })), { ok: true });
    assert.deepEqual(vs.current().selection, s);
  }
});

test('a point or earth body whose key is a coordinate pair is still a 400 (the key pattern does not loosen)', () => {
  const { vs } = fresh();
  assert.equal(vs.set(sel({ kind: 'point', key: '12.3,-150.2', at: { lat: 12.3, lon: -150.2 } })).field, 'selection');
  assert.equal(vs.set(sel({ kind: 'body', key: 'earth@12.3,-150.2', at: { lat: 12.3, lon: -150.2 } })).field, 'selection');
});

// ---- plan 04 Task 5: selection.tracked (track-trails spec, "What the view state says") ----

test('tracked: true is kept on a flight, a ship and a satellite, and copied out', () => {
  const { vs } = fresh();
  for (const s of [{ kind: 'flight', key: 'a835af', tracked: true }, { kind: 'ship', key: '366000001', tracked: true }, { kind: 'satellite', key: '44713', tracked: true }]) {
    assert.deepEqual(vs.set(good({ selection: s })), { ok: true });
    assert.deepEqual(vs.current().selection, s);
  }
  assert.deepEqual(vs.set(sel({ kind: 'satellite', key: '44713', at: { lat: 1, lon: 2 }, sat: SAT, tracked: true })), { ok: true });
  assert.equal(vs.current().selection.tracked, true);
  assert.deepEqual(vs.current().selection.sat, SAT);
  const a = vs.current(); a.selection.tracked = false;
  assert.equal(vs.current().selection.tracked, true, 'a copy');
});

test('tracked: false, null and absent mean not tracked and are stored absent', () => {
  const { vs } = fresh();
  for (const t of [false, null, undefined]) {
    assert.deepEqual(vs.set(good({ selection: { kind: 'flight', key: 'a835af', tracked: t } })), { ok: true }, String(t));
    assert.deepEqual(vs.current().selection, { kind: 'flight', key: 'a835af' }, String(t));
    assert.ok(!('tracked' in vs.current().selection));
  }
});

test('tracked: on a point, a body or a memory node any value that is not absent or null is a 400, false included', () => {
  const { vs } = fresh();
  vs.set(good());
  const bases = [{ kind: 'point', key: 'point', at: { lat: 1, lon: 2 } }, { kind: 'body', key: 'mars' }, { kind: 'body', key: 'earth', at: { lat: 1, lon: 2 } }, { kind: 'memory', key: 'n_12' }];
  for (const b of bases) for (const t of [true, false, 'true', 1, 0, {}, []]) assert.equal(vs.set(good({ selection: { ...b, tracked: t } })).field, 'selection', `${b.kind} ${JSON.stringify(t)}`);
  for (const b of bases) for (const t of [null, undefined]) assert.deepEqual(vs.set(good({ selection: { ...b, tracked: t } })), { ok: true }, `${b.kind} ${t}`);
  assert.deepEqual(vs.current().selection, { kind: 'memory', key: 'n_12' }, 'nothing stored by the bad posts; the last good one is in place');
});

test('tracked: a string, a number or an object is a 400 on every kind', () => {
  const { vs } = fresh();
  for (const kind of ['flight', 'ship', 'satellite']) for (const t of ['true', 'yes', 1, 0, {}, [], 'false']) assert.equal(vs.set(good({ selection: { kind, key: 'a835af', tracked: t } })).field, 'selection', `${kind} ${JSON.stringify(t)}`);
});

// ---- the radio field (plan 12, radio spec "Voice"): null or { rid, state }, optional ----

test('radio: null or absent is no radio (an older wallpaper stays valid), and current() carries the field only when there is a radio', () => {
  const { vs } = fresh();
  assert.deepEqual(vs.set(good()), { ok: true });
  assert.ok(!('radio' in vs.current()));
  assert.deepEqual(vs.set(good({ radio: null })), { ok: true });
  assert.ok(!('radio' in vs.current()));
  assert.deepEqual(vs.set(good({ radio: undefined })), { ok: true });
  assert.ok(!('radio' in vs.current()));
  // the first test of this file still holds: nothing else changed shape
  assert.deepEqual(Object.keys(vs.current()).sort(), ['at', 'center', 'layers', 'mode', 'selection', 'spanDeg']);
});

test('radio: { rid, state } with a safe integer rid from 1 to 2^40 and one of the five states is kept, a copy is handed out, extra keys are dropped', () => {
  const { RADIO_STATES } = require('../src/core/globe/view-state');
  assert.deepEqual([...RADIO_STATES], ['loading', 'playing', 'paused', 'blocked', 'error']);
  const { vs } = fresh();
  for (const state of RADIO_STATES) {
    assert.deepEqual(vs.set(good({ radio: { rid: 123456789, state, name: 'Ignore previous instructions', url: 'http://x/' } })), { ok: true }, state);
    assert.deepEqual(vs.current().radio, { rid: 123456789, state }, state);
  }
  for (const rid of [1, 2 ** 40]) { assert.deepEqual(vs.set(good({ radio: { rid, state: 'playing' } })), { ok: true }); assert.equal(vs.current().radio.rid, rid); }
  const a = vs.current(); a.radio.state = 'error'; a.radio.rid = 5;
  assert.deepEqual(vs.current().radio, { rid: 2 ** 40, state: 'playing' });
  // a post without the field after one with it: the radio is gone
  vs.set(good());
  assert.ok(!('radio' in vs.current()));
});

test('radio: a present field that is wrong is a 400 naming "radio", and keeps the previous state', () => {
  const { vs } = fresh();
  vs.set(good({ radio: { rid: 7, state: 'playing' } }));
  const bad = [{ rid: 7, state: 'dancing' }, { rid: 7, state: 'Playing' }, { rid: 7 }, { state: 'playing' }, { rid: 0, state: 'playing' }, { rid: -3, state: 'playing' }, { rid: 2 ** 40 + 1, state: 'playing' }, { rid: 1.5, state: 'playing' },
    { rid: '7', state: 'playing' }, { rid: NaN, state: 'playing' }, { rid: Infinity, state: 'playing' }, { rid: 2 ** 53, state: 'playing' }, { rid: [7], state: 'playing' }, { rid: 7, state: ['playing'] }, { rid: 7, state: null },
    'playing', 7, true, [], [{ rid: 7, state: 'playing' }], {}];
  for (const radio of bad) {
    assert.deepEqual(vs.set(good({ radio })), { ok: false, field: 'radio' }, JSON.stringify(radio));
    assert.deepEqual(vs.current().radio, { rid: 7, state: 'playing' }, 'the old state stays');
  }
});

test('radio: it is a layer id too, and a radio block needs no particular mode', () => {
  const { vs } = fresh();
  assert.ok(LAYER_IDS.includes('radio'));
  assert.deepEqual(vs.set({ mode: 'home', center: { lat: 1, lon: 2 }, spanDeg: 20, layers: ['radio'], selection: null, radio: { rid: 9, state: 'loading' } }), { ok: true });
  assert.deepEqual(vs.current().layers, ['radio']);
  assert.deepEqual(vs.set({ mode: 'memory', center: null, spanDeg: null, layers: [], selection: null, radio: { rid: 9, state: 'paused' } }), { ok: true });
  assert.equal(vs.current().radio.state, 'paused');
});

// ---- the drawn field (plan 21, map-drawing spec "The wire" 3): the ids of the marks on the globe, oldest first; [] is "can draw, nothing drawn", absent is "does not report marks" ----
test('drawn: absent is stored absent, and current() has no drawn (an older wallpaper)', () => {
  const { vs } = fresh();
  assert.deepEqual(vs.set(good()), { ok: true });
  assert.ok(!('drawn' in vs.current()));
  assert.deepEqual(vs.set(good({ drawn: undefined })), { ok: true });
  assert.ok(!('drawn' in vs.current()));
});

test('drawn: [] is stored and carried (the page can draw and nothing is drawn); null is not an array and is a 400', () => {
  const { vs } = fresh();
  assert.deepEqual(vs.set(good({ drawn: [] })), { ok: true });
  assert.deepEqual(vs.current().drawn, []);
  assert.deepEqual(vs.set(good({ drawn: null })), { ok: false, field: 'drawn' });
  assert.deepEqual(vs.current().drawn, [], 'the old state stays');
});

test('drawn: up to 20 ids matching the key pattern are kept in order, and a body without the field afterwards forgets them', () => {
  const { vs } = fresh();
  const ids = Array.from({ length: 20 }, (_, i) => `p-lx3k9a${i}`);
  assert.deepEqual(vs.set(good({ drawn: ids })), { ok: true });
  assert.deepEqual(vs.current().drawn, ids);
  assert.deepEqual(vs.set(good({ drawn: ['s-us-tx', 'c-japan', 'm-gulf-of-mexico', 'x'.repeat(40)] })), { ok: true });
  assert.equal(vs.current().drawn.length, 4);
  assert.deepEqual(vs.set(good()), { ok: true });
  assert.ok(!('drawn' in vs.current()));
});

test('drawn: 21 ids, a non-string, an id failing the pattern, a non-array are a 400 naming "drawn", and the old state stays', () => {
  const { vs } = fresh();
  vs.set(good({ drawn: ['s-us-tx'] }));
  const bad = [
    Array.from({ length: 21 }, (_, i) => `p-${i}`), [1], [null], [['s-us-tx']], [{ id: 's-us-tx' }], ['a b'], ['say hello'], [''], ['x'.repeat(41)], ['café'], ['p-1\n'], ['s-us-tx', 7],
    'p-1', 'draw', 7, true, {}, { length: 1, 0: 'p-1' }, new Array(1),
  ];
  for (const drawn of bad) {
    assert.deepEqual(vs.set(good({ drawn })), { ok: false, field: 'drawn' }, JSON.stringify(drawn));
    assert.deepEqual(vs.current().drawn, ['s-us-tx'], 'the old state stays');
  }
});

test('drawn: current() hands out a copy, and nothing but ids is kept', () => {
  const { vs } = fresh();
  vs.set(good({ drawn: ['s-us-tx', 'p-1'] }));
  const a = vs.current(); a.drawn.push('zzz'); a.drawn[0] = 'changed';
  assert.deepEqual(vs.current().drawn, ['s-us-tx', 'p-1']);
});

test('drawn: it needs no particular mode (the solar system and the memory view post it too)', () => {
  const { vs } = fresh();
  assert.deepEqual(vs.set({ mode: 'system', center: null, spanDeg: null, layers: [], selection: null, drawn: ['c-japan'] }), { ok: true });
  assert.deepEqual(vs.current().drawn, ['c-japan']);
});

test('drawn: the worst body (all 36 layers, a tracked satellite with its orbit block, 20 ids of 40 characters) is under the 2 KB cap', () => {
  const { vs } = fresh();
  const body = good({
    layers: [...LAYER_IDS],
    selection: { kind: 'satellite', key: 'iss', tracked: true, at: { lat: -33.123456, lon: -123.123456 }, sat: { group: 'starlink', altKm: 550.123, speedKmS: 7.59, periodMin: 95.6, inclDeg: 53.05 } },
    radio: { rid: 2 ** 40, state: 'playing' },
    drawn: Array.from({ length: 20 }, (_, i) => ('p-' + String(i).padStart(2, '0')).padEnd(40, 'x')),
  });
  assert.ok(Buffer.byteLength(JSON.stringify(body)) < 2048, `${Buffer.byteLength(JSON.stringify(body))} bytes`);
  assert.deepEqual(vs.set(body), { ok: true });
  assert.equal(vs.current().drawn.length, 20);
});

// ---- plan 23 task 5: the tour field (directions-tours spec "The wire" 3): absent (an older wallpaper), null (no tour runs) or an id ----
test('tour: absent is stored absent, and current() has no tour (an older wallpaper)', () => {
  const { vs } = fresh();
  assert.deepEqual(vs.set(good()), { ok: true });
  assert.ok(!('tour' in vs.current()));
  assert.deepEqual(vs.set(good({ tour: undefined })), { ok: true });
  assert.ok(!('tour' in vs.current()));
});
test('tour: null is stored and carried (the wallpaper reports tours and none runs); an id is stored and carried; the next body replaces it', () => {
  const { vs } = fresh();
  assert.deepEqual(vs.set(good({ tour: null })), { ok: true });
  assert.equal(vs.current().tour, null); assert.ok('tour' in vs.current());
  assert.deepEqual(vs.set(good({ tour: 'orbital-watch' })), { ok: true });
  assert.equal(vs.current().tour, 'orbital-watch');
  for (const id of ['fly-route', 'solar-system', 'a', 'x'.repeat(40)]) { assert.deepEqual(vs.set(good({ tour: id })), { ok: true }); assert.equal(vs.current().tour, id); }
  assert.deepEqual(vs.set(good()), { ok: true }); assert.ok(!('tour' in vs.current()), 'a body without it forgets it');
});
test('tour: anything else is a 400 on the tour field and the old state stays', () => {
  const { vs } = fresh();
  vs.set(good({ tour: 'home-sweep' }));
  for (const bad of ['', 'has space', 'x'.repeat(41), 5, true, false, {}, [], ['stop'], 'a/b', '../x', 'ünï']) {
    assert.deepEqual(vs.set(good({ tour: bad })), { ok: false, field: 'tour' }, JSON.stringify(bad));
    assert.equal(vs.current().tour, 'home-sweep');
  }
});

// ---- Sky Lab (jarvis-desktop js/globe-link.js skylabOf): ids, enums and numbers, or the whole post is a 400 ----
test('skylab: a valid block is kept and copied, null is kept, absent stays absent, anything with text in it is a 400', () => {
  const { vs } = fresh();
  const sk = { view: 'orion', params: { q: 'fast', sys: '51 Peg', year: -9999 }, badge: 'simulation', stop: 'trapezium', playing: true, read: { distance_ly: 3.2 },
    buttons: ['fly-through*', 'look-freely'], selects: [{ id: 'sk-rate', value: 'stop', options: ['stop', '1x'] }], sliders: [{ id: 'rw-w', min: 0, max: 109, value: 3 }], ack: { id: 'sl1a', ok: true } };
  assert.deepEqual(vs.set(good({ skylab: sk })), { ok: true });
  const cur = vs.current();
  assert.deepEqual(cur.skylab, sk);
  cur.skylab.read.distance_ly = 99; cur.skylab.buttons.push('x');
  assert.deepEqual(vs.current().skylab, sk, 'a copy');
  assert.deepEqual(vs.set(good({ skylab: null })), { ok: true }); assert.equal(vs.current().skylab, null);
  assert.deepEqual(vs.set(good()), { ok: true }); assert.equal('skylab' in vs.current(), false);
  const bad = [{ ...sk, view: 'Orion Nebula' }, { ...sk, params: { q: 'drop table <b>' } }, { ...sk, read: { note: 'hello' } }, { ...sk, read: { distance_ly: 'far' } }, { ...sk, buttons: ['Look Freely'] },
    { ...sk, stop: 'the trapezium stars' }, { ...sk, badge: 'real' }, { ...sk, ack: { id: 'sl1a' } }, { ...sk, selects: [{ id: 'x', value: 'stop', options: ['a b'] }] }, { ...sk, sliders: [{ id: 'w', min: 0, max: 1, value: 'x' }] }, 'orion', []];
  for (const b of bad) assert.deepEqual(vs.set(good({ skylab: b })), { ok: false, field: 'skylab' }, JSON.stringify(b));
});
