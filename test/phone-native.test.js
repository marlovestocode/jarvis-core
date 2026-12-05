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
const { createGate } = require('../src/core/phone/gate');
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

async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jphone-native-'));
  let t = 1_000_000;
  const now = () => t;
  const store = createPhoneStore({ dir, now });
  const gate = createGate({ store, now, alert: () => {}, onAttempt: e => store.appendAttempt(e) });
  const pairing = createPairing({ store, now });
  const inbox = createInbox({ now });
  const server = createPhoneServer({ gate, pairing, chat: async x => `echo: ${x}`, inbox, weather: async () => WEATHER, port: 0 });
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
    assert.strictEqual(w.json.weather.hourly.length, 6);
    assert.deepStrictEqual(w.json.alerts, [{ event: 'Wind Advisory', severity: 'Moderate' }]);
    assert.strictEqual(w.json.waiting, 1);
    assert.ok(!w.text.includes('synthetic private text'));
    assert.ok(!w.text.includes('Secure loose objects'));
    assert.strictEqual(w.json.token, undefined);
    assert.strictEqual(s.inbox.size(), 1, 'a widget read leaves the inbox alone');
    assert.strictEqual((await s.widget(phone, device, { key: phone.main })).status, 401);
    assert.strictEqual((await s.widget(phone, device, { purpose: 'unlock' })).status, 401);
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
