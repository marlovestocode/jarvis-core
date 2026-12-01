const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createViewState, LAYER_IDS, SELECTION_KINDS, MAX_AGE_MS } = require('../src/core/globe/view-state');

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

test('layers: duplicates collapse; a non-string or a non-array is a 400; more than 40 entries is a 400', () => {
  const { vs } = fresh();
  vs.set(good({ layers: ['flights', 'flights', 'ships'] }));
  assert.deepEqual(vs.current().layers, ['flights', 'ships']);
  for (const layers of [['flights', 3], [null], [{}], 'flights', { 0: 'flights' }, null, undefined, 7]) assert.equal(vs.set(good({ layers })).field, 'layers', JSON.stringify(layers));
  assert.deepEqual(vs.set(good({ layers: Array(40).fill('flights') })), { ok: true });
  assert.equal(vs.set(good({ layers: Array(41).fill('flights') })).field, 'layers');
});

test('the layer list is the 24 ids of the wallpaper buttons', () => {
  assert.equal(LAYER_IDS.length, 24);
  assert.equal(new Set(LAYER_IDS).size, 24);
  for (const id of ['borders', 'flights', 'ships', 'lightning', 'wind', 'ocean', 'memory', 'satellites']) assert.ok(LAYER_IDS.includes(id), id);
  assert.ok(Object.isFrozen(LAYER_IDS));
});

test('selection: null, or { kind, key } with a listed kind and a key matching the pattern', () => {
  const { vs } = fresh();
  assert.deepEqual(vs.set(good({ selection: null })), { ok: true });
  assert.equal(vs.current().selection, null);
  assert.deepEqual(SELECTION_KINDS, ['flight', 'ship', 'point', 'body', 'satellite', 'memory']);
  for (const kind of SELECTION_KINDS) assert.deepEqual(vs.set(good({ selection: { kind, key: 'ok_1-A' } })), { ok: true }, kind);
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
