'use strict';
// The phone's timer routes (server.js /api/timers*, timers/sync.js): unlocked sync, the widget key's background sync and the ring question.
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


const { createTimerStore } = require('../src/core/timers/store');
const { createScheduler } = require('../src/core/timers/scheduler');
const { createTimerSync } = require('../src/core/timers/sync');
const { b64u, sha256 } = require('../src/core/phone/webauthn');

async function withTimers() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jphone-timers-'));
  const sch = createScheduler({ store: createTimerStore({ file: path.join(dir, 'timers.json') }), bus: { emit: () => {} }, setTimer: () => 0, clearTimer: () => {} });
  let atPc = false;
  const sync = createTimerSync({ schedulerFor: () => sch, atPc: () => atPc });
  const s = await setup({ timers: sync });
  const phone = softPhone();
  const device = await pair_(s, phone);
  const u = await s.unlock(phone, device);
  return { s, sch, phone, device, token: u.json.token, setAtPc: v => { atPc = v; }, done: () => { s.done(); fs.rmSync(dir, { recursive: true, force: true }); } };
}
async function pair_(s, phone) { return s.pair(phone); }

test('timers: the unlocked app sends its changes and gets the list with labels', async () => {
  const x = await withTimers();
  try {
    x.sch.add({ kind: 'reminder', label: 'call the bank', due: Date.now() + 3600e3 });
    const r = await x.s.req('/api/timers', { token: x.token, body: { ops: [{ op: 'add', id: 'pphone0001', kind: 'timer', label: 'pizza', due: Date.now() + 600e3 }] } });
    assert.strictEqual(r.status, 200, r.text);
    assert.deepStrictEqual(r.json.timers.map(t => t.label).sort(), ['call the bank', 'pizza']);
    assert.strictEqual((await x.s.req('/api/timers', { body: {} })).status, 401, 'locked: nothing');
  } finally { x.done(); }
});

test('timers: the widget key syncs in the background, without labels, and only with a signature over its changes', async () => {
  const x = await withTimers();
  try {
    x.sch.add({ kind: 'reminder', label: 'call the bank', due: Date.now() + 3600e3 });
    const ops = JSON.stringify([{ op: 'add', id: 'pphone0002', kind: 'alarm', label: 'gym', due: Date.now() + 7200e3 }]);
    const sync = async (o, signed = o, key = x.phone.widget) => {
      const st = await x.s.req('/api/widget/start');
      return x.s.req('/api/timers/sync', { body: { deviceId: x.device.id, challenge: st.json.challenge, ops: o, signature: x.phone.sign(key, 'timers', st.json.challenge, b64u(sha256(Buffer.from(signed)))) } });
    };
    const bad = await sync(JSON.stringify([{ op: 'cancel', id: 'x' }]), ops);
    assert.strictEqual(bad.status, 401, 'changes other than the signed ones');
    x.s.advance(15 * 60e3);   // past the strike's slow-down
    const r = await sync(ops);
    assert.strictEqual(r.status, 200, r.text);
    assert.strictEqual(r.json.timers.length, 2);
    assert.ok(r.json.timers.every(t => t.label === undefined && t.named === true), 'no words without the fingerprint');
    assert.strictEqual(x.sch.get('pphone0002').label, 'gym');
    assert.ok(x.sch.list().every(t => t.phones?.includes(x.device.id)), 'the phone now has them all');
  } finally { x.done(); }
});

test('timers: the ring question says where it rings', async () => {
  const x = await withTimers();
  try {
    const t = x.sch.add({ kind: 'timer', label: 'tea', due: Date.now() + 1000 });
    const ask = async (key = x.phone.widget) => {
      const st = await x.s.req('/api/widget/start');
      return x.s.req('/api/timers/ring', { body: { deviceId: x.device.id, challenge: st.json.challenge, id: t.id, due: t.due, signature: x.phone.sign(key, 'timers-ring', st.json.challenge, `${t.id}:${t.due}`) } });
    };
    x.setAtPc(true);
    const r = await ask();
    assert.strictEqual(r.status, 200, r.text);
    assert.strictEqual(r.json.ring, 'pc');
    const w = await ask(x.phone.main);
    assert.strictEqual(w.status, 401, 'only the widget key');
  } finally { x.done(); }
});
