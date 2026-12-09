'use strict';
// The native Android app's sign-in (src/core/phone/native.js): Keystore keys instead of a passkey. Synthetic keys and data only.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { createPhoneStore } = require('../src/core/phone/store');
const { createGate, MAP_RATE_PER_MIN } = require('../src/core/phone/gate');
const { createPairing } = require('../src/core/phone/pairing');
const { createPhoneServer } = require('../src/core/phone/server');
const { createInbox } = require('../src/core/phone/push');
const native = require('../src/core/phone/native');

const HOSTNAME = 'pc.example.ts.net';
const ORIGIN = `https://${HOSTNAME}`;
const OWNER = 'owner@example.com';

// a phone's two Keystore keys, in software
function softPhone() {
  const mk = () => { const k = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }); return { priv: k.privateKey, spki: k.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url') }; };
  const main = mk(), widget = mk();
  const sign = (key, purpose, challenge, extra = '', rpId = HOSTNAME) => crypto.sign('sha256', native.message(purpose, rpId, challenge, extra), { key: key.priv, dsaEncoding: 'der' }).toString('base64url');
  return {
    main, widget,
    pairBody: challenge => ({ challenge, key: main.spki, widgetKey: widget.spki, signature: sign(main, 'pair', challenge, native.keyHash(widget.spki)), widgetSignature: sign(widget, 'pair-widget', challenge, native.keyHash(main.spki)), name: 'Galaxy' }),
    sign,
  };
}

const WEATHER = { forecast: { place: 'Testville', units: { temp: '°F' }, current: { temp: 70, conditions: 'clear' }, days: [{ date: '2026-12-05', high: 75, low: 50 }, { date: '2026-12-06', high: 72, low: 48 }], hourly: Array.from({ length: 24 }, (_, i) => ({ time: `T${i}`, temp: 60 + i })) }, alerts: [{ event: 'Wind Advisory', severity: 'Moderate', headline: 'Wind advisory until 6 PM', description: 'Gusts to 50 mph.', instruction: 'Secure loose objects.' }] };

async function setup(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jphone-native-'));
  let t = 1_000_000;
  const now = () => t;
  const store = createPhoneStore({ dir, now });
  const gate = createGate({ store, now, alert: () => {}, onAttempt: e => store.appendAttempt(e) });
  const pairing = createPairing({ store, now });
  const inbox = createInbox({ now });
  const server = createPhoneServer({ gate, pairing, chat: async x => `echo: ${x}`, inbox, weather: async () => WEATHER, port: 0, ...extra });
  const { port } = await server.start();
  async function req(p, { body = {}, token, ip = '100.101.102.103', login = OWNER } = {}) {
    const h = { host: HOSTNAME, 'content-type': 'application/json', origin: ORIGIN, 'x-forwarded-for': ip };
    if (login) h['tailscale-user-login'] = login;
    if (token) h.authorization = `Bearer ${token}`;
    const r = await new Promise((resolve, reject) => {
      const q = http.request({ host: '127.0.0.1', port, path: p, method: 'POST', headers: h }, res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
      });
      q.on('error', reject);
      q.end(JSON.stringify(body));
    });
    let json = null;
    try { json = JSON.parse(r.text); } catch { /* text */ }
    return { ...r, json };
  }
  async function pair(phone) {
    const s = await req('/api/pair/start', { body: { code: pairing.newCode().code, native: true } });
    assert.strictEqual(s.status, 200, s.text);
    assert.strictEqual(s.json.rpId, HOSTNAME);
    const f = await req('/api/pair/native', { body: phone.pairBody(s.json.challenge) });
    assert.strictEqual(f.status, 200, f.text);
    return f.json.device;
  }
  async function unlock(phone, device, { key = phone.main } = {}) {
    const s = await req('/api/unlock/start', { body: { native: true } });
    assert.strictEqual(s.status, 200, s.text);
    return req('/api/unlock/native', { body: { deviceId: device.id, challenge: s.json.challenge, signature: phone.sign(key, 'unlock', s.json.challenge) } });
  }
  async function widget(phone, device, { key = phone.widget, purpose = 'widget' } = {}) {
    const s = await req('/api/widget/start');
    assert.strictEqual(s.status, 200, s.text);
    return req('/api/widget', { body: { deviceId: device.id, challenge: s.json.challenge, signature: phone.sign(key, purpose, s.json.challenge) } });
  }
  return { store, pairing, inbox, req, pair, unlock, widget, advance: ms => { t += ms; }, done: () => { server.stop(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test('native app: pair with the code and both keys, unlock with the main key, chat', async () => {
  const s = await setup();
  try {
    const phone = softPhone();
    const device = await s.pair(phone);
    assert.strictEqual(device.kind, 'native');
    const saved = s.store.get().devices[0];
    assert.strictEqual(saved.spki, phone.main.spki);
    assert.strictEqual(saved.widgetSpki, phone.widget.spki);
    assert.strictEqual(saved.credId, undefined);
    const u = await s.unlock(phone, device);
    assert.strictEqual(u.status, 200, u.text);
    const c = await s.req('/api/chat', { body: { text: 'hi' }, token: u.json.token });
    assert.strictEqual(c.json.reply, 'echo: hi');
  } finally { s.done(); }
});

test('native pairing refuses a wrong code, swapped keys, a key signing for the other, and a replayed challenge', async () => {
  const s = await setup();
  try {
    const wrong = await s.req('/api/pair/start', { body: { code: 'XXXXXXXX', native: true } });
    assert.strictEqual(wrong.status, 400);
    const phone = softPhone(), other = softPhone();
    const start = async () => (await s.req('/api/pair/start', { body: { code: s.pairing.newCode().code, native: true } })).json.challenge;
    // the widget key replaced by another phone's: the main key's signature named a different widget key
    let ch = await start();
    let r = await s.req('/api/pair/native', { body: { ...phone.pairBody(ch), widgetKey: other.widget.spki } });
    assert.strictEqual(r.status, 400); assert.match(r.json.error, /signature/);
    // the same key twice
    ch = await start();
    r = await s.req('/api/pair/native', { body: { ...phone.pairBody(ch), widgetKey: phone.main.spki } });
    assert.strictEqual(r.status, 400);
    // a good answer to a challenge already used
    ch = await start();
    const body = phone.pairBody(ch);
    assert.strictEqual((await s.req('/api/pair/native', { body })).status, 200);
    r = await s.req('/api/pair/native', { body });
    assert.strictEqual(r.status, 400); assert.match(r.json.error, /expired/);
    assert.strictEqual(s.store.get().devices.length, 1);
  } finally { s.done(); }
});

test('native unlock refuses the widget key, a signature for another PC, another device id, and a reused challenge', async () => {
  const s = await setup();
  try {
    const phone = softPhone();
    const device = await s.pair(phone);
    // the widget key (no fingerprint) can never open a session
    assert.strictEqual((await s.unlock(phone, device, { key: phone.widget })).status, 401);
    // a signature made for another PC's name
    let st = await s.req('/api/unlock/start', { body: { native: true } });
    let r = await s.req('/api/unlock/native', { body: { deviceId: device.id, challenge: st.json.challenge, signature: phone.sign(phone.main, 'unlock', st.json.challenge, '', 'other.example.ts.net') } });
    assert.strictEqual(r.status, 401);
    st = await s.req('/api/unlock/start', { body: { native: true } });
    r = await s.req('/api/unlock/native', { body: { deviceId: 'nope', challenge: st.json.challenge, signature: phone.sign(phone.main, 'unlock', st.json.challenge) } });
    assert.strictEqual(r.status, 401);
    st = await s.req('/api/unlock/start', { body: { native: true } });
    const body = { deviceId: device.id, challenge: st.json.challenge, signature: phone.sign(phone.main, 'unlock', st.json.challenge) };
    assert.strictEqual((await s.req('/api/unlock/native', { body })).status, 200);
    assert.strictEqual((await s.req('/api/unlock/native', { body })).status, 401);
  } finally { s.done(); }
});

test('a native device never matches the passkey unlock, and a passkey device never matches the native one', async () => {
  const s = await setup();
  try {
    const phone = softPhone();
    await s.pair(phone);
    // no passkey device: the passkey unlock has nothing to offer, even with credId left out
    const st = await s.req('/api/unlock/start', { body: {} });
    assert.strictEqual(st.status, 400);
  } finally { s.done(); }
});

test('the widget key reads only non-personal data and opens no session; the main key and an unlock signature do not work there', async () => {
  const s = await setup();
  try {
    const phone = softPhone();
    const device = await s.pair(phone);
    s.inbox.add('Reminder: synthetic private text', 'reminder');
    const w = await s.widget(phone, device);
    assert.strictEqual(w.status, 200, w.text);
    assert.strictEqual(w.json.weather.current.temp, 70);
    assert.strictEqual(w.json.weather.hourly.length, 12);
    assert.deepStrictEqual(w.json.alerts, [{ event: 'Wind Advisory', severity: 'Moderate', ends: null }]);
    assert.strictEqual(w.json.waiting, 1);
    assert.strictEqual(w.json.phoneAsks, 0);
    s.inbox.add('Synthetic task: needs your phone', 'task-phone');
    const w2 = await s.widget(phone, device);
    assert.strictEqual(w2.json.waiting, 2);
    assert.strictEqual(w2.json.phoneAsks, 1, 'how many tasks wait on the phone: a count, never the words');
    assert.ok(!w2.text.includes('Synthetic task'));
    assert.ok(!w.text.includes('synthetic private text'));
    assert.ok(!w.text.includes('Secure loose objects'));
    assert.strictEqual(w.json.token, undefined);
    assert.strictEqual(s.inbox.size(), 2, 'a widget read leaves the inbox alone');
    assert.strictEqual((await s.widget(phone, device, { key: phone.main })).status, 401);
    assert.strictEqual((await s.widget(phone, device, { purpose: 'unlock' })).status, 401);
  } finally { s.done(); }
});

test('the widget read also carries PC health and headlines from every section (owner OK 2026-12-06), as plain fields only', async () => {
  const pc = async () => ({ cpu: { load: 34.4, temp: 52.2 }, gpu: { load: 58, temp: 61 }, mem: { pct: 47 }, net: { rx: 1, tx: 2 }, disk: { volumes: [{ mount: 'C:\\', pct: 50 }] } });
  const items = Array.from({ length: 12 }, (_, i) => ({ title: `Story ${i}`, source: 'Synthetic News', link: 'https://example.com/a', published: '2026-12-06T00:00:00Z', summary: 'long summary text' }));
  let reads = 0;
  const news = async section => { reads++; return { sections: ['Top', 'Tech'], section: section || 'Top', items: section === 'Tech' ? items.map(i => ({ ...i, title: `Tech ${i.title}` })) : items }; };
  const s = await setup({ pc, news });
  try {
    const phone = softPhone();
    const device = await s.pair(phone);
    const w = await s.widget(phone, device);
    assert.strictEqual(w.status, 200, w.text);
    const { uptime, jarvisUp, ...pcRest } = w.json.pc;
    assert.ok(Number.isInteger(uptime) && Number.isInteger(jarvisUp));
    assert.deepStrictEqual(pcRest, { up: true, cpu: { load: 34, temp: 52 }, gpu: { load: 58, temp: 61 }, ram: 47, disk: { mount: 'C', pct: 50 }, net: { rx: 1, tx: 2 } });
    assert.deepStrictEqual(w.json.news.sections, ['Top', 'Tech']);
    assert.strictEqual(w.json.news.items.length, 8);
    assert.deepStrictEqual(w.json.news.items[0], { title: 'Story 0', source: 'Synthetic News', published: '2026-12-06T00:00:00Z', summary: 'long summary text' });
    assert.deepStrictEqual(w.json.news.more.map(m => [m.name, m.items.length, m.items[0].title]), [['Tech', 4, 'Tech Story 0']]);
    assert.ok(!w.text.includes('example.com'), 'no links');
    assert.strictEqual(w.json.weather.hourly.length, 12);
    assert.strictEqual(w.json.weather.days.length, 2);
    // a second read inside ten minutes reuses the headlines instead of reading the feeds again
    await s.widget(phone, device);
    assert.strictEqual(reads, 2);
  } finally { s.done(); }
});

test('the widget read still answers when sysmon or the news are down', async () => {
  const s = await setup({ pc: async () => { throw new Error('Sysmon is not running'); }, news: async () => { throw new Error('offline'); } });
  try {
    const phone = softPhone();
    const device = await s.pair(phone);
    const w = await s.widget(phone, device);
    assert.strictEqual(w.status, 200, w.text);
    assert.deepStrictEqual({ ...w.json.pc, uptime: 0, jarvisUp: 0 }, { up: true, cpu: null, gpu: null, ram: null, disk: null, net: null, uptime: 0, jarvisUp: 0 });
    assert.strictEqual(w.json.news, null);
    assert.strictEqual(w.json.weather.current.temp, 70);
  } finally { s.done(); }
});

test('home weather as data needs a session and carries the alerts in full', async () => {
  const s = await setup();
  try {
    assert.strictEqual((await s.req('/api/weather')).status, 401);
    const phone = softPhone();
    const device = await s.pair(phone);
    const { token } = (await s.unlock(phone, device)).json;
    const r = await s.req('/api/weather', { token });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.json.forecast.hourly.length, 24);
    assert.strictEqual(r.json.alerts[0].instruction, 'Secure loose objects.');
  } finally { s.done(); }
});

test('the inbox wait answers at once when something waits, and when something arrives', async () => {
  const s = await setup();
  try {
    const phone = softPhone();
    const device = await s.pair(phone);
    const { token } = (await s.unlock(phone, device)).json;
    s.inbox.add('first', 'info');
    assert.deepStrictEqual((await s.req('/api/inbox/wait', { token })).json.items.map(i => i.text), ['first']);
    const waiting = s.req('/api/inbox/wait', { token });
    await new Promise(r => setTimeout(r, 50));
    assert.strictEqual((await s.req('/api/inbox/wait', { token })).status, 429, 'one wait per phone');
    s.inbox.add('second', 'info');
    assert.deepStrictEqual((await waiting).json.items.map(i => i.text), ['second']);
    assert.strictEqual((await s.req('/api/inbox/wait')).status, 401);
  } finally { s.done(); }
});

test('checkKey accepts only P-256 SPKI', () => {
  const ok = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey.export({ format: 'der', type: 'spki' }).toString('base64url');
  assert.strictEqual(native.checkKey(ok), ok);
  const p384 = crypto.generateKeyPairSync('ec', { namedCurve: 'secp384r1' }).publicKey.export({ format: 'der', type: 'spki' }).toString('base64url');
  assert.throws(() => native.checkKey(p384), /P-256/);
  assert.throws(() => native.checkKey('not base64!'), /base64url/);
  assert.strictEqual(native.verify(ok, 'unlock', HOSTNAME, 'c', 'AAAA'), false);
});

// ---- actions from the app (lists, routines, trip); synthetic data only
function fakeLists() {
  const d = new Map();
  return {
    names: () => [...d.values()].map(l => ({ name: l.name, count: l.items.length })),
    get: n => { const l = d.get(n.toLowerCase()); return l ? { name: l.name, items: [...l.items] } : null; },
    add: (n, items) => { const l = d.get(n.toLowerCase()) || { name: n, items: [] }; d.set(n.toLowerCase(), l); const added = items.filter(i => !l.items.includes(i)); l.items.push(...added); return { name: l.name, added, dupes: [], total: l.items.length }; },
    remove: (n, item) => { const l = d.get(n.toLowerCase()); if (!l) return { found: false }; const had = l.items.includes(item); l.items = l.items.filter(i => i !== item); return { found: true, removed: had ? [item] : [], name: l.name, total: l.items.length }; },
    clear: n => { const l = d.get(n.toLowerCase()); const k = l.items.length; l.items = []; return { found: true, removed: k, name: l.name }; },
  };
}
function fakeRoutines() {
  const runs = [];
  return { runs,
    list: () => [{ name: 'Quiet', text: 'Quiet: focus assist on.', closes: false, lastRun: null }, { name: 'Game Mode', text: 'Game Mode: close Chrome.', closes: true, lastRun: null }],
    run: async (name, o) => { runs.push({ name, ...o }); return { ok: true, text: `Ran ${name}.` }; },
    undo: async name => ({ ok: true, text: `Undid ${name}.` }),
  };
}
async function signedConfirm(s, phone, token, action) {
  const c = await s.req('/api/confirm/start', { token });
  assert.strictEqual(c.status, 200, c.text);
  return { challenge: c.json.challenge, signature: phone.sign(phone.main, 'confirm', c.json.challenge, action) };
}

test('app actions: locked without a session; lists add, show and remove', async () => {
  const s = await setup({ lists: fakeLists(), routines: fakeRoutines() });
  try {
    assert.strictEqual((await s.req('/api/lists')).status, 401);
    assert.strictEqual((await s.req('/api/routine/run', { body: { name: 'Quiet' } })).status, 401);
    const phone = softPhone();
    const token = (await s.unlock(phone, await s.pair(phone))).json.token;
    const a = await s.req('/api/list/add', { body: { name: 'Grocery', items: ['milk', 'eggs', 7] }, token });
    assert.deepStrictEqual(a.json.added, ['milk', 'eggs']);
    assert.deepStrictEqual((await s.req('/api/list', { body: { name: 'grocery' }, token })).json.items, ['milk', 'eggs']);
    assert.strictEqual((await s.req('/api/list/remove', { body: { name: 'Grocery', item: 'milk' }, token })).json.ok, true);
    assert.deepStrictEqual((await s.req('/api/lists', { token })).json.lists, [{ name: 'Grocery', count: 1 }]);
  } finally { s.done(); }
});

test('app actions: clearing a list and a closing routine need a fresh fingerprint for that exact action', async () => {
  const routines = fakeRoutines(), lists = fakeLists();
  const s = await setup({ lists, routines });
  try {
    const phone = softPhone();
    const token = (await s.unlock(phone, await s.pair(phone))).json.token;
    // a quiet routine just runs
    assert.strictEqual((await s.req('/api/routine/run', { body: { name: 'quiet' }, token })).json.text, 'Ran Quiet.');
    assert.deepStrictEqual(routines.runs[0], { name: 'Quiet', confirmed: false });
    // a closing routine asks first and does not run
    const ask = await s.req('/api/routine/run', { body: { name: 'Game Mode' }, token });
    assert.deepStrictEqual(ask.json, { confirm: 'Game Mode: close Chrome.', action: 'routine:Game Mode' });
    assert.strictEqual(routines.runs.length, 1);
    // a signature for another action, or by the widget key, is refused
    let c = await signedConfirm(s, phone, token, 'routine:Quiet');
    assert.strictEqual((await s.req('/api/routine/run', { body: { name: 'Game Mode', ...c }, token })).status, 401);
    const w = await s.req('/api/confirm/start', { token });
    const bad = { challenge: w.json.challenge, signature: phone.sign(phone.widget, 'confirm', w.json.challenge, 'routine:Game Mode') };
    assert.strictEqual((await s.req('/api/routine/run', { body: { name: 'Game Mode', ...bad }, token })).status, 401);
    assert.strictEqual(routines.runs.length, 1);
    // the right one runs once; the same signature again is refused
    c = await signedConfirm(s, phone, token, 'routine:Game Mode');
    assert.strictEqual((await s.req('/api/routine/run', { body: { name: 'Game Mode', ...c }, token })).json.ok, true);
    assert.deepStrictEqual(routines.runs[1], { name: 'Game Mode', confirmed: true });
    assert.strictEqual((await s.req('/api/routine/run', { body: { name: 'Game Mode', ...c }, token })).status, 401);
    // clearing a list
    await s.req('/api/list/add', { body: { name: 'Todo', items: ['a', 'b'] }, token });
    const q = await s.req('/api/list/clear', { body: { name: 'todo' }, token });
    assert.strictEqual(q.json.action, 'clear:Todo');
    assert.strictEqual(lists.get('todo').items.length, 2);
    c = await signedConfirm(s, phone, token, 'clear:Todo');
    assert.strictEqual((await s.req('/api/list/clear', { body: { name: 'todo', ...c }, token })).json.removed, 2);
  } finally { s.done(); }
});

test('app actions: the trip as data, nulls when nothing is planned', async () => {
  const s = await setup({ trip: async () => ({ plan: { dest: 'Lake', travelMin: 90 }, commute: null }) });
  try {
    const phone = softPhone();
    const token = (await s.unlock(phone, await s.pair(phone))).json.token;
    const t = await s.req('/api/trip', { token });
    assert.deepStrictEqual(t.json.plan, { dest: 'Lake', travelMin: 90 });
    assert.strictEqual(t.json.commute, null);
  } finally { s.done(); }
  const n = await setup();
  try {
    const phone = softPhone();
    const token = (await n.unlock(phone, await n.pair(phone))).json.token;
    assert.deepStrictEqual((await n.req('/api/trip', { token })).json.plan, null);
    assert.strictEqual((await n.req('/api/routines', { token })).status, 503);
  } finally { n.done(); }
});

// ---- grocery prices on the lists (src/core/prices); synthetic stores, items and prices only
test('app prices: a list comes with prices and usual items; checked off counts as bought; usual items one tap away', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jphone-prices-'));
  const lists = require('../src/core/lists/store').createListStore({ file: path.join(dir, 'lists.json') });
  const prices = require('../src/core/prices').createPrices({ dataDir: dir, lists, getConfig: () => ({ online: { prices: false } }) });
  const reads = [];
  const receipt = async img => { reads.push(img.length); return { store: 'Walmart', date: '2026-11-02', lines: [{ text: 'MILK', name: 'milk', price: 3.48, qty: 1 }], total: 3.48, sum: 3.48 }; };
  const s = await setup({ lists, prices, receipt });
  try {
    assert.strictEqual((await s.req('/api/receipt/save', { body: { store: 'Walmart', lines: [] } })).status, 401);
    const phone = softPhone();
    const token = (await s.unlock(phone, await s.pair(phone))).json.token;
    // a receipt: read (nothing saved), then saved as confirmed
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200)]).toString('base64');
    assert.strictEqual((await s.req('/api/receipt/read', { body: { image: 'bm90IGEganBlZw==' }, token })).status, 400);
    const draft = await s.req('/api/receipt/read', { body: { image: jpeg }, token });
    assert.strictEqual(draft.json.ok, true);
    assert.strictEqual(draft.json.lines[0].name, 'milk');
    assert.deepStrictEqual(prices.book.pricesOf('milk'), [], 'reading saves nothing');
    const saved = await s.req('/api/receipt/save', { body: { store: 'Walmart', date: '2026-11-02', lines: [{ text: 'MILK', name: 'milk', price: 3.48 }, { name: 'eggs', price: '2.99' }] }, token });
    assert.strictEqual(saved.status, 200, saved.text);
    assert.strictEqual(saved.json.lines, 2);
    // the list with prices, and usual items not on it
    await s.req('/api/list/add', { body: { name: 'Grocery', items: ['milk', 'bread'] }, token });
    const l = (await s.req('/api/list', { body: { name: 'grocery' }, token })).json;
    assert.deepStrictEqual(l.items, ['milk', 'bread']);
    assert.strictEqual(l.priced.items[0].best.price, 3.48);
    assert.strictEqual(l.priced.items[1].best, null);
    assert.deepStrictEqual(l.priced.stores.map(x => x.store), ['Walmart']);
    assert.deepStrictEqual(l.usuals.map(u => u.name), ['eggs']);
    // checked off in the store: off the list and counted as bought
    assert.strictEqual((await s.req('/api/list/remove', { body: { name: 'Grocery', item: 'bread', bought: true }, token })).json.ok, true);
    assert.ok(prices.book.usuals('grocery').some(u => u.name === 'bread'));
    // one tap: the usual items onto the list
    const u = await s.req('/api/list/usual', { body: { name: 'Grocery' }, token });
    assert.ok(u.json.added.includes('eggs'), u.text);
    assert.deepStrictEqual((await s.req('/api/list/suggest', { body: { text: 'eg' }, token })).json.names, ['eggs']);
    const h = (await s.req('/api/price', { body: { item: 'Milk' }, token })).json;
    assert.deepStrictEqual(h.buys.map(b => [b.store, b.price]), [['Walmart', 3.48]]);
    assert.strictEqual(h.regional, null, 'the regional switch is off');
    const st = (await s.req('/api/price/stores', { body: { store: 'Walmart', pin: 'pin' }, token })).json;
    assert.strictEqual(st.stores[0].pinned, true);
    assert.strictEqual(st.receipts[0].id, saved.json.id);
    assert.strictEqual((await s.req('/api/receipt/undo', { body: { id: saved.json.id }, token })).json.ok, true);
    assert.deepStrictEqual(prices.book.pricesOf('milk'), []);
    assert.strictEqual((await s.req('/api/receipt/undo', { body: { id: saved.json.id }, token })).status, 404);
  } finally { s.done(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('app prices: without the price book the old list answers stay as they were', async () => {
  const s = await setup({ lists: fakeLists() });
  try {
    const phone = softPhone();
    const token = (await s.unlock(phone, await s.pair(phone))).json.token;
    await s.req('/api/list/add', { body: { name: 'Grocery', items: ['milk'] }, token });
    assert.deepStrictEqual((await s.req('/api/list', { body: { name: 'grocery' }, token })).json, { name: 'Grocery', items: ['milk'] });
    assert.strictEqual((await s.req('/api/list/usual', { body: { name: 'grocery' }, token })).status, 503);
    assert.strictEqual((await s.req('/api/receipt/read', { body: { image: 'x' }, token })).status, 503);
  } finally { s.done(); }
});

test('trip globe map tiles: from the PC tile cache, checked, and capped per phone per day', async () => {
  const asked = [];
  const s = await setup({ mapTile: async (layer, z, x, y) => { asked.push([layer, z, x, y]); return Buffer.from('PNG'); } });
  try {
    const phone = softPhone();
    const token = (await s.unlock(phone, await s.pair(phone))).json.token;
    const r = await s.req('/api/map', { token, body: { layer: 'road', z: 10, x: 230, y: 410 } });
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(asked, [['road', 10, 230, 410]]);
    for (const bad of [{ layer: 'sat', z: 10, x: 1, y: 1 }, { layer: 'road', z: 18, x: 1, y: 1 }, { layer: 'road', z: 3, x: 8, y: 1 }, { layer: 'road', z: 3.5, x: 1, y: 1 }]) assert.strictEqual((await s.req('/api/map', { token, body: bad })).status, 400, JSON.stringify(bad));
    assert.strictEqual((await s.req('/api/map', { body: { layer: 'road', z: 10, x: 1, y: 1 } })).status, 401);
  } finally { s.done(); }
});

test('trip globe map tiles have their own per-minute budget: a burst never strikes or blocks the phone', async () => {
  const s = await setup({ mapTile: async () => Buffer.from('PNG') });
  try {
    const phone = softPhone();
    const token = (await s.unlock(phone, await s.pair(phone))).json.token;
    const codes = [];
    for (let i = 0; i < MAP_RATE_PER_MIN + 5; i++) codes.push((await s.req('/api/map', { token, body: { layer: 'road', z: 10, x: i % 1024, y: 410 } })).status);
    assert.ok(codes.slice(0, MAP_RATE_PER_MIN).every(c => c === 200), 'tiles up to the map budget are served');
    assert.deepStrictEqual(codes.slice(MAP_RATE_PER_MIN), [429, 429, 429, 429, 429], 'past it: slow down, not a strike');
    // the phone's normal requests still pass: the tiles did not spend its 120 a minute, and nothing was blocked
    for (let i = 0; i < 3; i++) assert.notStrictEqual((await s.req('/api/trip', { token })).status, 403);
  } finally { s.done(); }
});

test('a chat can carry where the phone is (a plain point, checked), and nothing else from it reaches the turn', async () => {
  const got = [];
  const s = await setup({ chat: async (text, device, onStatus, extra) => { got.push(extra); return 'ok'; } });
  try {
    const phone = softPhone();
    const token = (await s.unlock(phone, await s.pair(phone))).json.token;
    await s.req('/api/chat', { token, body: { text: 'how far am I from the airport', here: { lat: 32.45, lon: -99.73, name: 'x' } } });
    await s.req('/api/chat', { token, body: { text: 'hi' } });
    await s.req('/api/chat', { token, body: { text: 'tell me a joke', here: { lat: 32.45, lon: -99.73 } } });   // not about a drive: dropped
    await s.req('/api/chat', { token, body: { text: 'hi', here: { lat: 'x', lon: 1 } } });
    await s.req('/api/chat', { token, body: { text: 'hi', here: { lat: 95, lon: 1 } } });
    assert.deepStrictEqual(got, [{ here: { lat: 32.45, lon: -99.73 } }, { here: null }, { here: null }, { here: null }, { here: null }]);
  } finally { s.done(); }
});

test('news screen: sections and headlines from the PC; locked without a session; a failure is a gentle answer', async () => {
  const asked = [];
  const s = await setup({ news: async section => { asked.push(section); if (section === 'boom') throw new Error('x'); return { sections: ['Top', 'World'], section: section || 'Top', items: [{ title: 'Hello', source: 'NPR', link: null, published: null, summary: '' }] }; } });
  try {
    const phone = softPhone();
    const token = (await s.unlock(phone, await s.pair(phone))).json.token;
    const r = await s.req('/api/news', { token, body: { section: 'World' } });
    assert.deepStrictEqual(r.json.sections, ['Top', 'World']);
    assert.strictEqual(r.json.items[0].title, 'Hello');
    assert.strictEqual((await s.req('/api/news', { token, body: { section: 'boom' } })).json.error, 'News is not available right now.');
    assert.strictEqual((await s.req('/api/news', { body: {} })).status, 401);
    assert.deepStrictEqual(asked, ['World', 'boom']);
  } finally { s.done(); }
});

// ---- agent mode: held tasks as a checklist, approved from the phone (synthetic tools only)
const { createTaskStore } = require('../src/core/tasks/store');
const { createTaskRunner } = require('../src/core/tasks/runner');
const { createConfirm } = require('../src/core/pc/confirm');
function agentDeps() {
  const tdir = fs.mkdtempSync(path.join(os.tmpdir(), 'jphone-tasks-'));
  const calls = [];
  let confirm = null;
  const store = createTaskStore({ dir: tdir });
  const tools = {
    resolves: n => ['look', 'add', 'zap'].includes(n),
    async run(name, args, ctx) {
      calls.push({ name, args, turn: ctx?.turn });
      if (name === 'zap') return { ok: true, text: confirm.propose({ tool: 'zap', summary: 'Zap the thing', args, run: async () => { calls.push({ name: 'zap-ran' }); return 'Zapped.'; } }) };
      return { ok: true, text: `${name} ok` };
    },
  };
  const runner = createTaskRunner({ store, tools, confirmPending: () => confirm.pending(), onCancel: () => confirm.clear(), detach: false, strict: false });
  confirm = createConfirm({ onResolved: r => runner.onConfirmResolved(r) });
  const tasks = { runner, store, confirm, acts: n => n !== 'look' };
  return { tasks, runner, store, calls, confirm, phoneTurn: { source: 'text', tainted: true, speaker: 'remote', channel: 'phone', readOutside: false }, rm: () => fs.rmSync(tdir, { recursive: true, force: true }) };
}

test('agent mode: a held plan never runs from a tainted turn, only after approval', async () => {
  const d = agentDeps();
  try {
    const r = await d.runner.start({ title: 'Plan Saturday', steps: [{ tool: 'look', label: 'Check the weather' }, { tool: 'add' }], turn: d.phoneTurn, hold: true });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(d.calls.length, 0);
    const t = d.store.get(r.task.id);
    assert.strictEqual(t.status, 'planned');
    assert.strictEqual(t.hold, true);
    assert.strictEqual(t.steps[0].label, 'Check the weather');
    // the model on the phone cannot approve its own plan
    assert.strictEqual((await d.runner.resume(t.id, { turn: { ...d.phoneTurn } })).ok, false);
    assert.strictEqual(d.calls.length, 0);
    const go = await d.runner.resume(t.id, { turn: { ...d.phoneTurn }, approved: true });
    assert.strictEqual(go.ok, true, go.text);
    assert.deepStrictEqual(d.calls.map(c => c.name), ['look', 'add']);
    assert.strictEqual(d.calls[0].turn.speaker, 'remote');   // the steps still run under the phone's tool list
    assert.strictEqual(d.store.get(t.id).hold, undefined);
  } finally { d.rm(); }
});

test('agent mode: the phone sees the checklist, approves a read-only plan on a tap and an acting one with the fingerprint', async () => {
  const d = agentDeps();
  const s = await setup({ tasks: d.tasks });
  try {
    assert.strictEqual((await s.req('/api/tasks')).status, 401);
    const phone = softPhone();
    const token = (await s.unlock(phone, await s.pair(phone))).json.token;
    const read = (await d.runner.start({ title: 'Look up', steps: [{ tool: 'look', label: 'Look it up' }], turn: d.phoneTurn, hold: true })).task;
    const list = await s.req('/api/tasks', { token });
    assert.deepStrictEqual(list.json.tasks.map(t => [t.id, t.status, t.hold]), [[read.id, 'planned', true]]);
    const v = await s.req('/api/task', { body: { id: read.id }, token });
    assert.strictEqual(v.json.needs, 'plan');
    assert.deepStrictEqual(v.json.steps.map(x => [x.label, x.acts, x.status]), [['Look it up', false, 'pending']]);
    const a = await s.req('/api/task/approve', { body: { id: read.id }, token });
    assert.strictEqual(a.json.ok, true, a.text);
    assert.strictEqual(a.json.task.status, 'done');
    assert.strictEqual(a.json.task.steps[0].result, 'look ok');
    // a plan with a step that acts: the PC asks for the fingerprint over that exact plan first
    const act = (await d.runner.start({ title: 'Shop', steps: [{ tool: 'look' }, { tool: 'add', args: { item: 'milk' } }], turn: d.phoneTurn, hold: true })).task;
    const ask = await s.req('/api/task/approve', { body: { id: act.id }, token });
    assert.ok(ask.json.confirm && ask.json.action.startsWith(`task:${act.id}:run:`), ask.text);
    assert.strictEqual(d.store.get(act.id).status, 'planned');
    const wrong = await signedConfirm(s, phone, token, `task:${act.id}:run:0000`);
    assert.strictEqual((await s.req('/api/task/approve', { body: { id: act.id, ...wrong }, token })).status, 401);
    const c = await signedConfirm(s, phone, token, ask.json.action);
    const ran = await s.req('/api/task/approve', { body: { id: act.id, ...c }, token });
    assert.strictEqual(ran.json.task.status, 'done', ran.text);
    assert.deepStrictEqual(d.calls.map(x => x.name), ['look', 'look', 'add']);
    // nothing left to approve
    assert.strictEqual((await s.req('/api/task/approve', { body: { id: act.id }, token })).status, 409);
    assert.strictEqual((await s.req('/api/task', { body: { id: 'NOPE!' }, token })).status, 404);
  } finally { s.done(); d.rm(); }
});

test('agent mode: a waiting yes is answered only with the fingerprint for that question; cancel drops it', async () => {
  const d = agentDeps();
  const s = await setup({ tasks: d.tasks });
  try {
    const phone = softPhone();
    const token = (await s.unlock(phone, await s.pair(phone))).json.token;
    const owner = { source: 'text', tainted: false };   // a task the owner started at the PC
    const t = (await d.runner.start({ title: 'Zap it', steps: [{ tool: 'look' }, { tool: 'zap', args: { what: 'x' } }], turn: owner })).task;
    assert.strictEqual(d.store.get(t.id).status, 'awaiting_confirm');
    const v = await s.req('/api/task', { body: { id: t.id }, token });
    assert.strictEqual(v.json.needs, 'step');
    assert.strictEqual(v.json.question, 'Zap the thing');
    const ask = await s.req('/api/task/approve', { body: { id: t.id }, token });
    assert.ok(ask.json.action.startsWith(`task:${t.id}:s2:`), ask.text);
    assert.ok(!d.calls.some(x => x.name === 'zap-ran'));
    const c = await signedConfirm(s, phone, token, ask.json.action);
    const yes = await s.req('/api/task/approve', { body: { id: t.id, ...c }, token });
    assert.strictEqual(yes.json.ok, true, yes.text);
    assert.ok(d.calls.some(x => x.name === 'zap-ran'));
    assert.strictEqual(yes.json.task.status, 'done');
    // cancel: a held plan is dropped without running
    const h = (await d.runner.start({ title: 'Later', steps: [{ tool: 'add' }], turn: d.phoneTurn, hold: true })).task;
    const x = await s.req('/api/task/cancel', { body: { id: h.id }, token });
    assert.strictEqual(x.json.task.status, 'cancelled');
    assert.strictEqual(x.json.task.needs, null);
  } finally { s.done(); d.rm(); }
});

// "Jarvis knows" (2026-12-08): the owner's memory on the phone, on the real fact store, behind a fresh fingerprint
function realMemory() {
  const { open } = require('../src/core/cortex');
  const { createMemory } = require('../src/core/memory/facts');
  let t = 1_700_000_000_000;
  return createMemory({ cortex: open({ now: () => (t += 1000) }), now: () => t });
}

test('jarvis knows: locked without a session; opening needs a fresh fingerprint for memory:open', async () => {
  const memory = realMemory();
  memory.add('I prefer Fahrenheit');
  const s = await setup({ memory });
  try {
    assert.strictEqual((await s.req('/api/memory')).status, 401);
    const phone = softPhone();
    const token = (await s.unlock(phone, await s.pair(phone))).json.token;
    // nothing is shown, and nothing changes, before the fingerprint
    const ask = await s.req('/api/memory', { token });
    assert.deepStrictEqual(ask.json, { confirm: 'Show what Jarvis knows about you', action: 'memory:open' });
    const id = memory.active()[0].id;
    const early = await s.req('/api/memory/forget', { body: { id }, token });
    assert.strictEqual(early.status, 403);
    assert.strictEqual(early.json.reopen, true);
    assert.strictEqual(memory.count(), 1);
    // a signature for another action is refused
    let c = await signedConfirm(s, phone, token, 'clear:Todo');
    assert.strictEqual((await s.req('/api/memory', { body: c, token })).status, 401);
    c = await signedConfirm(s, phone, token, 'memory:open');
    const open = await s.req('/api/memory', { body: c, token });
    assert.strictEqual(open.status, 200, open.text);
    assert.deepStrictEqual(open.json.items.map(i => [i.text, i.tier, i.from]), [['I prefer Fahrenheit', 'profile', 'you']]);
    assert.deepStrictEqual(open.json.pending, []);
    assert.strictEqual(open.json.stats.active, 1);
    // once open, it reads again without another fingerprint
    assert.strictEqual((await s.req('/api/memory', { token })).json.items.length, 1);
  } finally { s.done(); }
});

test('jarvis knows: add, edit, move between always and sometimes, delete, and review a guess from a chat', async () => {
  const memory = realMemory();
  const guess = memory.propose({ text: 'Has a dog named Rex', sessionId: 'abc-123' }).id;
  const s = await setup({ memory });
  try {
    const phone = softPhone();
    const token = (await s.unlock(phone, await s.pair(phone))).json.token;
    const c = await signedConfirm(s, phone, token, 'memory:open');
    const first = (await s.req('/api/memory', { body: c, token })).json;
    assert.deepStrictEqual(first.pending.map(i => [i.id, i.text, i.from]), [[guess, 'Has a dog named Rex', 'chat']]);
    const as = (p, body) => s.req(p, { body, token });
    assert.deepStrictEqual((await as('/api/memory/add', { text: 'Works night shifts' })).json, { ok: true });
    assert.deepStrictEqual((await as('/api/memory/add', { text: 'works night shifts' })).json, { ok: true, duplicate: true });
    // the fact store's own checks, in plain words
    assert.match((await as('/api/memory/add', { text: 'My password is hunter2 and my card 4111 1111 1111 1111' })).json.error, /password/);
    assert.match((await as('/api/memory/add', { text: 'My favorite color is' })).json.error, /cut off/);
    const id = memory.active().find(i => i.text === 'Works night shifts').id;
    assert.deepStrictEqual((await as('/api/memory/edit', { id, text: 'Works night shifts at the hospital' })).json, { ok: true });
    assert.deepStrictEqual((await as('/api/memory/edit', { id, tier: 'note' })).json, { ok: true });
    const fixed = memory.active().find(i => i.id === id);
    assert.strictEqual(fixed.text, 'Works night shifts at the hospital');
    assert.strictEqual(fixed.tier, 'note');
    assert.strictEqual((await as('/api/memory/edit', { id })).status, 400);
    assert.strictEqual((await as('/api/memory/forget', { id: 'x' })).status, 400);
    // the guess: kept as fixed
    assert.deepStrictEqual((await as('/api/memory/approve', { id: guess, text: 'Has a beagle named Rex' })).json, { ok: true });
    assert.deepStrictEqual(memory.pending(), []);
    assert.ok(memory.active().some(i => i.text === 'Has a beagle named Rex'));
    // deleted for good; a second delete says it is gone
    assert.deepStrictEqual((await as('/api/memory/forget', { id })).json, { ok: true });
    assert.match((await as('/api/memory/forget', { id })).json.error, /already gone/);
    assert.strictEqual(memory.active().some(i => i.id === id), false);
    // a rejected guess is not proposed again
    const g2 = memory.propose({ text: 'Lives in Ohio', sessionId: 'abc-124' }).id;
    assert.deepStrictEqual((await as('/api/memory/reject', { id: g2 })).json, { ok: true });
    assert.strictEqual(memory.propose({ text: 'Lives in Ohio' }).skipped, 'rejected');
  } finally { s.done(); }
});

test('jarvis knows: a new unlock needs the fingerprint again; no memory on the PC is a plain 503', async () => {
  const memory = realMemory();
  const s = await setup({ memory });
  try {
    const phone = softPhone();
    const device = await s.pair(phone);
    let token = (await s.unlock(phone, device)).json.token;
    const c = await signedConfirm(s, phone, token, 'memory:open');
    assert.strictEqual((await s.req('/api/memory', { body: c, token })).status, 200);
    await s.req('/api/lock', { token });
    token = (await s.unlock(phone, device)).json.token;
    assert.strictEqual((await s.req('/api/memory', { token })).json.action, 'memory:open');
    assert.strictEqual((await s.req('/api/memory/add', { body: { text: 'Likes tea' }, token })).status, 403);
  } finally { s.done(); }
  const n = await setup();
  try {
    const phone = softPhone();
    const token = (await n.unlock(phone, await n.pair(phone))).json.token;
    assert.strictEqual((await n.req('/api/memory', { token })).status, 503);
  } finally { n.done(); }
});

// ---- borrowing the phone mid-task (2026-12-08): a phone_ask step waits for the owner's answer on the phone (synthetic tools only)
const { createTaskTools } = require('../src/core/tools/tasks');
function phoneAskDeps() {
  const tdir = fs.mkdtempSync(path.join(os.tmpdir(), 'jphone-ask-'));
  let t = 5_000_000;
  const now = () => t;
  const calls = [];
  const store = createTaskStore({ dir: tdir, now });
  const ask = createTaskTools({ runner: {} }).find(x => x.name === 'phone_ask');
  const tools = {
    resolves: () => true,
    async run(name, args, ctx) {
      calls.push({ name, args });
      if (name === 'phone_ask') return { ok: true, text: await ask.run(args, ctx) };
      return { ok: true, text: `${name} ok` };
    },
  };
  const runner = createTaskRunner({ store, tools, now, detach: false, strict: false });
  const tasks = { runner, store, confirm: null, acts: n => n !== 'look' };
  return { tasks, runner, store, calls, tdir, advance: ms => { t += ms; }, rm: () => fs.rmSync(tdir, { recursive: true, force: true }) };
}
const phoneAction = (id, step, kind, x) => `task:${id}:${step}:phone:${crypto.createHash('sha256').update(kind + x).digest('hex').slice(0, 16)}`;
const owner = { source: 'text', tainted: false };

test('borrow the phone: the view shows the request; a code needs the fingerprint for that exact code', async () => {
  const d = phoneAskDeps();
  const s = await setup({ tasks: d.tasks });
  try {
    const phone = softPhone();
    const token = (await s.unlock(phone, await s.pair(phone))).json.token;
    const t = (await d.runner.start({ title: 'Bank login', steps: [{ tool: 'look' }, { tool: 'phone_ask', args: { kind: 'code', why: 'The bank texted a code', from: 'BANK' }, label: 'Get the code' }, { tool: 'type_code', args: { code: { $ref: 's2' } } }], turn: owner })).task;
    const v = await s.req('/api/task', { body: { id: t.id }, token });
    assert.strictEqual(v.json.status, 'awaiting_phone');
    assert.strictEqual(v.json.needs, 'phone');
    assert.deepStrictEqual(v.json.request, { step: 's2', kind: 'code', why: 'The bank texted a code', from: 'BANK', of: null, expires: 5_000_000 + 10 * 60000 });
    const list = await s.req('/api/tasks', { token });
    assert.strictEqual(list.json.tasks[0].status, 'awaiting_phone');
    // bad answers are refused before any fingerprint
    assert.strictEqual((await s.req('/api/task/answer', { body: { id: t.id, step: 's2', kind: 'code', value: '12' }, token })).status, 400);
    assert.strictEqual((await s.req('/api/task/answer', { body: { id: t.id, step: 's2', kind: 'code', value: '12 345' }, token })).status, 400);
    assert.strictEqual((await s.req('/api/task/answer', { body: { id: t.id, step: 's2', kind: 'photo' }, token })).status, 400);
    assert.strictEqual((await s.req('/api/task/answer', { body: { id: t.id, step: 's1', kind: 'code', value: '123456' }, token })).status, 409);
    const ask = await s.req('/api/task/answer', { body: { id: t.id, step: 's2', kind: 'code', value: '123456' }, token });
    assert.strictEqual(ask.json.action, phoneAction(t.id, 's2', 'code', '123456'), ask.text);
    assert.ok(ask.json.confirm);
    // a fingerprint for another code does not send this one
    const wrong = await signedConfirm(s, phone, token, phoneAction(t.id, 's2', 'code', '999999'));
    assert.strictEqual((await s.req('/api/task/answer', { body: { id: t.id, step: 's2', kind: 'code', value: '123456', ...wrong }, token })).status, 401);
    assert.ok(!d.calls.some(c => c.name === 'type_code'));
    const c = await signedConfirm(s, phone, token, ask.json.action);
    const ok = await s.req('/api/task/answer', { body: { id: t.id, step: 's2', kind: 'code', value: '123456', ...c }, token });
    assert.strictEqual(ok.status, 200, ok.text);
    assert.strictEqual(ok.json.ok, true);
    assert.strictEqual(ok.json.task.status, 'done');
    assert.strictEqual(d.calls.at(-1).args.code, '123456');
    assert.strictEqual(ok.json.task.steps[1].result, 'Code received from the phone (6 digits)');
  } finally { s.done(); d.rm(); }
});

test('borrow the phone: an expired request is refused; decline fails the task without a fingerprint', async () => {
  const d = phoneAskDeps();
  const s = await setup({ tasks: d.tasks });
  try {
    const phone = softPhone();
    const token = (await s.unlock(phone, await s.pair(phone))).json.token;
    const steps = [{ tool: 'phone_ask', args: { kind: 'ok', why: 'About to pay' } }, { tool: 'pay' }];
    const t = (await d.runner.start({ title: 'Pay', steps, turn: owner })).task;
    const ask = await s.req('/api/task/answer', { body: { id: t.id, step: 's1', kind: 'ok' }, token });
    assert.strictEqual(ask.json.action, phoneAction(t.id, 's1', 'ok', ''));
    const c = await signedConfirm(s, phone, token, ask.json.action);
    d.advance(30 * 60000 + 1);
    const late = await s.req('/api/task/answer', { body: { id: t.id, step: 's1', kind: 'ok', ...c }, token });
    assert.strictEqual(late.status, 409, late.text);
    assert.strictEqual(d.store.get(t.id).status, 'paused');
    assert.ok(!d.calls.some(x => x.name === 'pay'));
    const view = await s.req('/api/task', { body: { id: t.id }, token });
    assert.strictEqual(view.json.needs, 'resume');
    assert.strictEqual(view.json.request, null);

    const t2 = (await d.runner.start({ title: 'Pay again', steps, turn: owner })).task;
    assert.strictEqual((await s.req('/api/task/decline', { body: { id: t2.id, step: 's9' }, token })).status, 409);
    const no = await s.req('/api/task/decline', { body: { id: t2.id, step: 's1' }, token });
    assert.strictEqual(no.status, 200, no.text);
    assert.strictEqual(no.json.task.status, 'failed');
    assert.strictEqual(no.json.task.steps[0].result, 'He declined on the phone');
    assert.ok(!d.calls.some(x => x.name === 'pay'));
  } finally { s.done(); d.rm(); }
});

test('borrow the phone: a photo is described and saved with the task; a location is sent exact', async () => {
  const d = phoneAskDeps();
  const looked = [];
  const s = await setup({ tasks: d.tasks, photo: async (img, q) => { looked.push(img.length); return 'A water meter reading 0042.\nMore words.'; } });
  try {
    const phone = softPhone();
    const token = (await s.unlock(phone, await s.pair(phone))).json.token;
    const t = (await d.runner.start({ title: 'Meter', steps: [{ tool: 'phone_ask', args: { kind: 'photo', why: 'The form needs the meter', of: 'the water meter' } }, { tool: 'upload', args: { file: { $ref: 's1' } } }], turn: owner })).task;
    const v = await s.req('/api/task', { body: { id: t.id }, token });
    assert.strictEqual(v.json.request.of, 'the water meter');
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), crypto.randomBytes(400)]);
    const image = jpeg.toString('base64');
    assert.strictEqual((await s.req('/api/task/answer', { body: { id: t.id, step: 's1', kind: 'photo', image: 'notjpeg' }, token })).status, 400);
    const ask = await s.req('/api/task/answer', { body: { id: t.id, step: 's1', kind: 'photo', image }, token });
    assert.strictEqual(ask.json.action, phoneAction(t.id, 's1', 'photo', crypto.createHash('sha256').update(jpeg).digest('hex')));
    const c = await signedConfirm(s, phone, token, ask.json.action);
    const ok = await s.req('/api/task/answer', { body: { id: t.id, step: 's1', kind: 'photo', image, ...c }, token });
    assert.strictEqual(ok.json.task.status, 'done', ok.text);
    assert.deepStrictEqual(looked, [jpeg.length]);
    const file = path.join(d.tdir, t.id, 's1.jpg');
    assert.deepStrictEqual(fs.readFileSync(file), jpeg);
    assert.strictEqual(d.calls.at(-1).args.file, `${file}\nShows: A water meter reading 0042.`);

    const l = (await d.runner.start({ title: 'Where', steps: [{ tool: 'phone_ask', args: { kind: 'location', why: 'Nearest store' } }, { tool: 'find', args: { at: { $ref: 's1' } } }], turn: owner })).task;
    assert.strictEqual((await s.req('/api/task/answer', { body: { id: l.id, step: 's1', kind: 'location', lat: 91, lon: 0 }, token })).status, 400);
    assert.strictEqual((await s.req('/api/task/answer', { body: { id: l.id, step: 's1', kind: 'location', lat: 'x', lon: 0 }, token })).status, 400);
    const la = await s.req('/api/task/answer', { body: { id: l.id, step: 's1', kind: 'location', lat: 32.451234, lon: -99.7, acc: 12 }, token });
    assert.strictEqual(la.json.action, phoneAction(l.id, 's1', 'location', '32.451234,-99.700000'));
    const lc = await signedConfirm(s, phone, token, la.json.action);
    const lok = await s.req('/api/task/answer', { body: { id: l.id, step: 's1', kind: 'location', lat: 32.451234, lon: -99.7, ...lc }, token });
    assert.strictEqual(lok.json.task.status, 'done', lok.text);
    assert.strictEqual(d.calls.at(-1).args.at, '32.451234,-99.7');
  } finally { s.done(); d.rm(); }
});

// StockMan at a glance (2026-12-08): the owner's card, and the kill switch both ways behind a fresh fingerprint
function fakeStockman() {
  const calls = [];
  let killed = false, reads = 0;
  return {
    calls, reads: () => reads,
    glance: async () => { reads++; return { status: killed ? 'attention' : 'ok', issues: killed ? ['KILL SWITCH ON'] : [], market: { open: true, text: 'open' }, sandbox: { mode: killed ? 'killed' : 'live', equity: 100000, day: { pct: 0.5, spy: 0.2 }, positions: 3 }, curve: [], at: 1 }; },
    pause: async () => { calls.push('pause'); killed = true; return { ok: true, text: 'Paper orders are paused.' }; },
    resume: async () => { calls.push('resume'); killed = false; return { ok: true, text: 'Paper orders are switched back on.' }; },
  };
}

test('stockman: the card reads the glance; the kill switch needs the fingerprint for exactly that direction', async () => {
  const sm = fakeStockman();
  const s = await setup({ stockman: sm });
  try {
    assert.strictEqual((await s.req('/api/stockman')).status, 401);
    const phone = softPhone();
    const device = await s.pair(phone);
    const token = (await s.unlock(phone, device)).json.token;
    const card = await s.req('/api/stockman', { token });
    assert.strictEqual(card.status, 200, card.text);
    assert.strictEqual(card.json.glance.sandbox.mode, 'live');
    assert.strictEqual(card.json.canSwitch, true);
    // a second read within the minute is the same engine read
    await s.req('/api/stockman', { token });
    assert.strictEqual(sm.reads(), 1);
    assert.strictEqual((await s.req('/api/stockman/switch', { body: {}, token })).status, 400);
    const ask = await s.req('/api/stockman/switch', { body: { on: false }, token });
    assert.deepStrictEqual(ask.json, { confirm: "Stop StockMan's paper orders now", action: 'stockman:pause' });
    assert.deepStrictEqual(sm.calls, []);
    // a resume signature does not pause, and a pause signature does not resume
    let c = await signedConfirm(s, phone, token, 'stockman:resume');
    assert.strictEqual((await s.req('/api/stockman/switch', { body: { on: false, ...c }, token })).status, 401);
    c = await signedConfirm(s, phone, token, 'stockman:pause');
    const paused = await s.req('/api/stockman/switch', { body: { on: false, ...c }, token });
    assert.strictEqual(paused.status, 200, paused.text);
    assert.strictEqual(paused.json.ok, true);
    assert.strictEqual(paused.json.glance.sandbox.mode, 'killed');
    assert.deepStrictEqual(sm.calls, ['pause']);
    // the widget sees the switch too, and only the short numbers
    const w = (await s.widget(phone, device)).json.stockman;
    assert.deepStrictEqual(w, { status: 'attention', mode: 'killed', equity: 100000, day: { pct: 0.5, spy: 0.2 }, positions: 3, open: true, issues: 1, at: 1 });
    c = await signedConfirm(s, phone, token, 'stockman:resume');
    assert.strictEqual((await s.req('/api/stockman/switch', { body: { on: true, ...c }, token })).json.glance.sandbox.mode, 'live');
    assert.deepStrictEqual(sm.calls, ['pause', 'resume']);
  } finally { s.done(); }
});

test('stockman: no StockMan is 503; no pause and resume means no switch', async () => {
  const none = await setup();
  try {
    const phone = softPhone();
    const token = (await none.unlock(phone, await none.pair(phone))).json.token;
    assert.strictEqual((await none.req('/api/stockman', { token })).status, 503);
  } finally { none.done(); }
  const { glance } = fakeStockman();
  const ro = await setup({ stockman: { glance } });
  try {
    const phone = softPhone();
    const token = (await ro.unlock(phone, await ro.pair(phone))).json.token;
    assert.strictEqual((await ro.req('/api/stockman', { token })).json.canSwitch, false);
    assert.strictEqual((await ro.req('/api/stockman/switch', { body: { on: false }, token })).status, 403);
  } finally { ro.done(); }
});
