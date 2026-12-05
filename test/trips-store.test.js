const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createTripStore } = require('../src/core/trips/store');

const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'trips-store-')), 'trips.json');
const at = (y, m, d, h = 12, min = 0) => new Date(y, m - 1, d, h, min).getTime();   // local time, like the store
const HOME = { name: 'Home', address: '742 Evergreen Terrace, Springfield', lat: 44.04613, lon: -123.02204 };

test('round-trips vehicles, places, plan and history across a reload', () => {
  const file = tmpFile();
  const a = createTripStore({ file });
  const v1 = a.vehicles.put({ label: 'Truck', year: 2018, make: 'Ford', model: 'F-150', combMpg: 20, tankGal: 23, tankSource: 'epa' });
  const v2 = a.vehicles.put({ label: 'Civic', year: 2020, make: 'Honda', model: 'Civic', combMpg: 33, tankGal: 12.4 });
  assert.ok(v1.id && v2.id && v1.id !== v2.id);
  assert.equal(a.vehicles.current().id, v1.id, 'the first vehicle is the default');
  a.vehicles.setDefault(v2.id);
  a.places.put(HOME);
  a.places.put({ name: 'Work', address: '1 Main St', lat: 1.5, lon: 2.5 });
  a.plans.set({ id: 'p1', dest: 'Dallas', legs: [{ km: 300 }] });
  a.history.add({ at: 1000, dest: 'Dallas', km: 300, travelMin: 200, stops: 1 });
  a.history.add({ at: 2000, dest: 'Austin', km: 250, travelMin: 170, stops: 0 });
  a.geocache.put('Dallas', { lat: 32.7, lon: -96.8 });

  const b = createTripStore({ file });
  assert.deepEqual(b.vehicles.list().map(v => v.id), [v1.id, v2.id]);
  assert.equal(b.vehicles.current().id, v2.id);
  assert.equal(b.vehicles.get(v1.id).model, 'F-150');
  assert.equal(b.vehicles.get(v1.id).isDefault, false);
  assert.deepEqual(b.places.get('HOME'), HOME);
  assert.deepEqual(b.places.list().map(p => p.name).sort(), ['Home', 'Work']);
  assert.deepEqual(b.plans.current(), { id: 'p1', dest: 'Dallas', legs: [{ km: 300 }] });
  assert.deepEqual(b.history.list().map(h => h.dest), ['Austin', 'Dallas'], 'most recent first');
  assert.deepEqual(b.geocache.get('dallas'), { lat: 32.7, lon: -96.8 });

  b.vehicles.remove(v2.id);
  assert.equal(b.vehicles.current().id, v1.id, 'removing the default promotes another vehicle');
  b.places.remove('home');
  b.plans.clear();
  const c = createTripStore({ file });
  assert.equal(c.places.get('home'), null);
  assert.equal(c.plans.current(), null);
  assert.equal(c.vehicles.list().length, 1);
});

test('history keeps the most recent 200', () => {
  const s = createTripStore({ file: tmpFile() });
  for (let i = 0; i < 205; i++) s.history.add({ at: i, dest: `d${i}`, km: 1, travelMin: 1, stops: 0 });
  const list = s.history.list();
  assert.equal(list.length, 200);
  assert.equal(list[0].dest, 'd204');
  assert.equal(list[199].dest, 'd5');
});

test('geocache: 30 days for a hit, 1 day for a remembered miss', () => {
  let t = at(2026, 12, 1);
  const s = createTripStore({ file: tmpFile(), now: () => t });
  assert.equal(s.geocache.get('nowhere'), undefined, 'never asked');
  s.geocache.put('  Dallas  TX ', { lat: 1, lon: 2 });
  s.geocache.put('Nowhere', null);
  assert.deepEqual(s.geocache.get('dallas tx'), { lat: 1, lon: 2 });
  assert.equal(s.geocache.get('nowhere'), null, 'a remembered miss is null');
  t += 23 * 3600e3;
  assert.equal(s.geocache.get('nowhere'), null);
  t += 2 * 3600e3;
  assert.equal(s.geocache.get('nowhere'), undefined, 'miss forgotten after a day');
  assert.deepEqual(s.geocache.get('dallas tx'), { lat: 1, lon: 2 });
  t += 30 * 86400e3;
  assert.equal(s.geocache.get('dallas tx'), undefined, 'hit forgotten after 30 days');
});

test('quota allows 2000 tomtom calls a day then refuses, and resets the next local day', () => {
  let t = at(2026, 12, 1, 23, 50);
  const file = tmpFile();
  const s = createTripStore({ file, now: () => t });
  for (let i = 0; i < 2000; i++) assert.equal(s.quota.take('tomtom'), true, `call ${i + 1}`);
  assert.equal(s.quota.take('tomtom'), false);
  assert.equal(s.quota.used('tomtom'), 2000, 'a refused call is not counted');
  assert.equal(s.quota.take('tomtom-tiles'), true, 'tiles have their own counter');
  assert.equal(createTripStore({ file, now: () => t }).quota.take('tomtom'), false, 'the count survives a reload');
  t = at(2026, 12, 2, 0, 10);   // twenty minutes later, next local day
  assert.equal(s.quota.used('tomtom'), 0);
  assert.equal(s.quota.take('tomtom'), true);
  assert.equal(s.quota.used('tomtom'), 1);
});

test('tile quota is 40000 a day and its count is right even when writes are batched', () => {
  const t = at(2026, 12, 1);
  const file = tmpFile();
  const s = createTripStore({ file, now: () => t });
  const writes = [];
  const realRename = fs.renameSync;
  fs.renameSync = (...a) => { writes.push(a[1]); return realRename(...a); };
  try { for (let i = 0; i < 64; i++) assert.equal(s.quota.take('tomtom-tiles'), true); } finally { fs.renameSync = realRename; }
  assert.ok(writes.length < 64 && writes.length >= 1, `tile counter writes are batched (${writes.length})`);
  assert.equal(s.quota.used('tomtom-tiles'), 64);
  for (let i = 64; i < 40000; i++) s.quota.take('tomtom-tiles');
  assert.equal(s.quota.take('tomtom-tiles'), false);
  assert.equal(s.quota.used('tomtom-tiles'), 40000);
});

test('a batched tile count is flushed by the next write of anything else', () => {
  const t = at(2026, 12, 1);
  const file = tmpFile();
  const s = createTripStore({ file, now: () => t });
  s.quota.take('tomtom-tiles');
  s.quota.take('tomtom-tiles');
  s.places.put({ name: 'Work', address: 'x', lat: 1, lon: 2 });
  assert.equal(createTripStore({ file, now: () => t }).quota.used('tomtom-tiles'), 2);
});

test('google quota is monthly', () => {
  let t = at(2026, 12, 1);
  const s = createTripStore({ file: tmpFile(), now: () => t });
  for (let i = 0; i < 300; i++) assert.equal(s.quota.take('google'), true);
  t = at(2026, 12, 31, 23, 0);
  assert.equal(s.quota.take('google'), false, 'same month, later day');
  assert.equal(s.quota.used('google'), 300);
  t = at(2027, 1, 1, 0, 5);
  assert.equal(s.quota.used('google'), 0);
  assert.equal(s.quota.take('google'), true);
});

test('an unknown quota name is refused and not counted', () => {
  const s = createTripStore({ file: tmpFile() });
  assert.equal(s.quota.take('bogus'), false);
  assert.equal(s.quota.used('bogus'), 0);
});

const tryParse = file => { try { JSON.parse(fs.readFileSync(file, 'utf8')); } catch (err) { return err.message; } return ''; };

test('home address never reaches the log', () => {
  const file = tmpFile();
  const calls = [];
  const log = (...a) => calls.push(a);
  const s = createTripStore({ file, log });
  s.places.put(HOME);
  s.places.get('home');
  s.history.add({ at: 1, dest: 'Dallas', km: 1, travelMin: 1, stops: 0 });
  const again = createTripStore({ file, log });
  assert.deepEqual(again.places.get('home'), HOME);
  // a corrupt file that quotes the address in its parse error must not leak it either
  fs.writeFileSync(file, `Evergreen Terrace, ${HOME.address} (${HOME.lat}, ${HOME.lon})`);   // V8 quotes the first characters of the text in this parse error
  assert.ok(String(tryParse(file)).includes('Evergreen'), 'precondition: the raw parse error does quote the file');
  createTripStore({ file, log }).places.get('home');
  assert.ok(calls.length >= 1, 'the corrupt file was logged');
  const text = JSON.stringify(calls);
  for (const secret of [HOME.address, 'Evergreen', String(HOME.lat), String(HOME.lon)]) assert.ok(!text.includes(secret), `log contains ${secret}`);
});

test('corrupt file starts empty and logs once', () => {
  const file = tmpFile();
  fs.writeFileSync(file, '{ this is not json');
  const calls = [];
  const s = createTripStore({ file, log: (...a) => calls.push(a.join(' ')) });
  assert.deepEqual(s.vehicles.list(), []);
  assert.deepEqual(s.places.list(), []);
  assert.equal(s.plans.current(), null);
  assert.deepEqual(s.history.list(), []);
  assert.equal(s.quota.used('tomtom'), 0);
  assert.equal(calls.length, 1);
  assert.match(calls[0], /^trips store unreadable, starting empty:/);
  s.places.put({ name: 'Work', address: 'x', lat: 1, lon: 2 });   // and it recovers on the next write
  assert.equal(createTripStore({ file }).places.list().length, 1);
});

test('a missing file starts empty without logging; a non-object file counts as corrupt', () => {
  const calls = [];
  createTripStore({ file: tmpFile(), log: (...a) => calls.push(a) }).vehicles.list();
  assert.equal(calls.length, 0);
  const file = tmpFile();
  fs.writeFileSync(file, '[1,2,3]');
  const s = createTripStore({ file, log: (...a) => calls.push(a) });
  assert.deepEqual(s.vehicles.list(), []);
  assert.equal(calls.length, 1);
});

test('reads hand back copies, not the live data', () => {
  const s = createTripStore({ file: tmpFile() });
  s.places.put({ name: 'Work', address: 'x', lat: 1, lon: 2 });
  s.places.get('work').address = 'changed';
  assert.equal(s.places.get('work').address, 'x');
});

test('writes leave no temp file behind', () => {
  const file = tmpFile();
  const s = createTripStore({ file });
  s.places.put({ name: 'Work', address: 'x', lat: 1, lon: 2 });
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['trips.json']);
});

test('a valid file with a wrong-shape field keeps the good fields, empties the bad ones, logs once and self-heals', () => {
  const t = at(2026, 12, 1);
  for (const bad of [{ quota: null }, { places: null }, { history: 'x' }, { geocache: null }, { vehicles: {} }, { plan: 5 },
    { quota: { tomtom: { period: 'p', n: -1 } } }, { quota: { tomtom: { period: 'p', n: 'many' } } }, { places: { home: 'x' } }]) {
    const file = tmpFile();
    fs.writeFileSync(file, JSON.stringify({ ...bad, places: bad.places === undefined ? { work: { name: 'Work', address: 'x', lat: 1, lon: 2 } } : bad.places }));
    const calls = [];
    const s = createTripStore({ file, log: (...a) => calls.push(a.join(' ')), now: () => t });
    const label = JSON.stringify(bad);
    assert.doesNotThrow(() => {
      assert.equal(s.quota.take('tomtom'), true);
      s.places.get('home');
      s.places.put({ name: 'Home', address: 'h', lat: 3, lon: 4 });
      s.history.add({ at: 1, dest: 'd', km: 1, travelMin: 1, stops: 0 });
      s.geocache.put('x', null);
      s.vehicles.list();
      s.plans.set({ id: 'p' });
    }, label);
    assert.equal(calls.length, 1, `logged once for ${label}`);
    assert.ok(!calls[0].includes('"'), 'fixed phrase only');
    const again = createTripStore({ file, now: () => t });
    assert.equal(again.places.get('home').address, 'h', label);
    assert.equal(again.quota.used('tomtom'), 1, label);
  }
  // good fields survive next to a bad one
  const file = tmpFile();
  fs.writeFileSync(file, JSON.stringify({ quota: null, vehicles: [{ id: 'v1', label: 'Truck', isDefault: true }] }));
  assert.equal(createTripStore({ file, log: () => {} }).vehicles.current().id, 'v1');
});

test('a failed rename removes the temp file and rethrows', () => {
  const file = tmpFile();
  const s = createTripStore({ file });
  const realRename = fs.renameSync;
  fs.renameSync = () => { throw Object.assign(new Error('nope'), { code: 'EPERM' }); };
  try { assert.throws(() => s.places.put({ name: 'Work', address: 'x', lat: 1, lon: 2 }), /nope/); } finally { fs.renameSync = realRename; }
  assert.deepEqual(fs.readdirSync(path.dirname(file)), []);
});

// ---- final review: a file that cannot be read must not be overwritten by the empty store
const aside = file => fs.readdirSync(path.dirname(file)).filter(n => n.startsWith('trips.json.bad-'));
const busy = () => Object.assign(new Error('resource busy or locked'), { code: 'EBUSY' });

test('C-I3: a read error that clears on the second try loads the real file, with no .bad file', t => {
  const file = tmpFile();
  createTripStore({ file }).places.put(HOME);
  const real = fs.readFileSync;
  let n = 0;
  t.mock.method(fs, 'readFileSync', (f, ...a) => { if (String(f) === file && n++ === 0) throw busy(); return real(f, ...a); });
  const sleeps = [];
  const calls = [];
  const s = createTripStore({ file, log: (...a) => calls.push(a), sleep: ms => sleeps.push(ms) });
  assert.deepEqual(s.places.get('home'), HOME);
  assert.deepEqual(sleeps, [50]);
  assert.deepEqual(calls, []);
  assert.deepEqual(aside(file), []);
});

test('C-I3: a file that stays unreadable is set aside before the store starts empty, and the first write keeps it', t => {
  const file = tmpFile();
  createTripStore({ file, now: () => 1234 }).places.put(HOME);
  const before = fs.readFileSync(file, 'utf8');
  const real = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (f, ...a) => { if (String(f) === file) throw busy(); return real(f, ...a); });
  const calls = [];
  const s = createTripStore({ file, log: (...a) => calls.push(a.join(' ')), sleep: () => {}, now: () => 1234 });
  assert.equal(s.places.get('home'), null);
  assert.deepEqual(calls, ['trips store unreadable, starting empty: EBUSY']);
  t.mock.restoreAll();
  assert.deepEqual(aside(file), ['trips.json.bad-1234']);
  assert.equal(fs.readFileSync(`${file}.bad-1234`, 'utf8'), before, 'the real data is still there');
  s.quota.take('tomtom'); s.places.put({ name: 'Work', address: 'x', lat: 1, lon: 2 });   // writing on is fine
  assert.equal(fs.readFileSync(`${file}.bad-1234`, 'utf8'), before);
});

test('C-I3: a corrupt file is moved to trips.json.bad-<time> with its content intact, and the log has a fixed phrase only', () => {
  const file = tmpFile();
  const junk = `{ not json ${HOME.address}`;
  fs.writeFileSync(file, junk);
  const calls = [];
  const s = createTripStore({ file, log: (...a) => calls.push(a.join(' ')), now: () => 99 });
  assert.deepEqual(s.places.list(), []);
  assert.deepEqual(calls, ['trips store unreadable, starting empty: invalid JSON']);
  assert.equal(fs.readFileSync(`${file}.bad-99`, 'utf8'), junk);
  assert.equal(fs.existsSync(file), false, 'moved, not copied');
  assert.doesNotMatch(calls.join(), /Evergreen/);
});

test('C-I3: a file with a bad field is copied aside (the good fields stay in use); a missing file is not retried or set aside', t => {
  const file = tmpFile();
  fs.writeFileSync(file, JSON.stringify({ history: 'x', places: { work: { name: 'Work', address: 'x', lat: 1, lon: 2 } } }));
  const s = createTripStore({ file, now: () => 7 });
  assert.equal(s.places.list().length, 1);
  assert.deepEqual(aside(file), ['trips.json.bad-7']);
  assert.ok(fs.existsSync(file));
  const missing = tmpFile();
  const sleeps = [];
  createTripStore({ file: missing, sleep: ms => sleeps.push(ms) }).vehicles.list();
  assert.deepEqual(sleeps, []);
  assert.deepEqual(aside(missing), []);
});
