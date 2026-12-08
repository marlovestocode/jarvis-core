'use strict';
// The phone app's private crash and error reports (src/core/phone/errors.js, POST /api/errors).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { createPhoneStore } = require('../src/core/phone/store');
const { createGate } = require('../src/core/phone/gate');
const { createPairing } = require('../src/core/phone/pairing');
const { createPhoneServer } = require('../src/core/phone/server');
const { createErrorReports, scrub, cleanEntry, MAX_ENTRIES } = require('../src/core/phone/errors');
const { createSoftPasskey } = require('./helpers/soft-passkey');

const HOSTNAME = 'pc.example.ts.net';
const ORIGIN = `https://${HOSTNAME}`;
const OWNER = 'owner@example.com';
const STATIC_DIR = path.join(__dirname, '..', 'src', 'ui', 'phone');

async function setup({ withErrors = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jperr-'));
  const now = () => 1_000_000;
  const logs = [];
  const store = createPhoneStore({ dir, now });
  const gate = createGate({ store, now, alert: () => {}, onAttempt: e => store.appendAttempt(e) });
  const pairing = createPairing({ store, now });
  const errors = withErrors ? createErrorReports({ file: path.join(dir, 'phone-errors.log'), now }) : null;
  const server = createPhoneServer({ gate, pairing, chat: async () => 'ok', staticDir: STATIC_DIR, port: 0, errors, log: l => logs.push(l) });
  const { port } = await server.start();
  async function req(p, { body, token } = {}) {
    const h = { host: HOSTNAME, 'tailscale-user-login': OWNER, 'x-forwarded-for': '100.101.102.103', 'content-type': 'application/json', origin: ORIGIN };
    if (token) h.authorization = `Bearer ${token}`;
    const r = await new Promise((resolve, reject) => {
      const q = http.request({ host: '127.0.0.1', port, path: p, method: 'POST', headers: h }, res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
      });
      q.on('error', reject);
      q.end(JSON.stringify(body ?? {}));
    });
    let json = null;
    try { json = JSON.parse(r.text); } catch { /* text */ }
    return { ...r, json };
  }
  async function unlocked() {
    const pk = createSoftPasskey();
    const code = pairing.newCode().code;
    const start = await req('/api/pair/start', { body: { code } });
    assert.strictEqual(start.status, 200, start.text);
    const fin = await req('/api/pair/finish', { body: { ...pk.create({ challenge: start.json.challenge, origin: ORIGIN, rpId: HOSTNAME }), name: 'Pixel' } });
    assert.strictEqual(fin.status, 200, fin.text);
    const s = await req('/api/unlock/start', { body: {} });
    const u = await req('/api/unlock/finish', { body: pk.get({ challenge: s.json.challenge, origin: ORIGIN, rpId: HOSTNAME }) });
    assert.strictEqual(u.status, 200, u.text);
    return u.json.token;
  }
  return { dir, errors, logs, req, unlocked, done: () => { server.stop(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

const CRASH = { t: 1_700_000_000_000, kind: 'crash', where: 'Radar.kt:88', type: 'java.lang.IllegalStateException', msg: 'boom', stack: 'at ai.jarvis.phone.Radar.draw(Radar.kt:88)', thread: 'main', count: 1 };

test('scrub takes out secrets and personal text, and keeps what helps fix it', () => {
  const out = scrub('Authorization: Bearer abcDEF123456789012345678 token=s3cr3t at https://pc-name.tail1234.ts.net/api/chat from mom@example.com 100.101.102.103 lat 41.88321 call 312-555-0199 said "buy milk" pc-name.tail1234.ts.net', 1000);
  for (const leak of ['abcDEF', 's3cr3t', 'tail1234', 'mom@', '100.101', '41.88321', '555-0199', 'milk', 'pc-name']) assert.ok(!out.includes(leak), `${leak} in ${out}`);
  assert.match(out, /Bearer \[hidden\]/);
  const stack = 'at ai.jarvis.phone.AppState$refresh$1.invokeSuspend(State.kt:433)\nCaused by: android.security.keystore.KeyPermanentlyInvalidatedException: Key permanently invalidated';
  assert.strictEqual(scrub(stack, 1000), stack);
  assert.strictEqual(scrub('x'.repeat(500), 50).length, 50);
});

test('only known fields and kinds are kept', () => {
  assert.strictEqual(cleanEntry({ ...CRASH, kind: 'whatever' }), null);
  assert.strictEqual(cleanEntry({ ...CRASH, t: 'soon' }), null);
  assert.strictEqual(cleanEntry(null), null);
  const e = cleanEntry({ ...CRASH, chat: 'my secret chat', count: 1e9 });
  assert.deepStrictEqual(Object.keys(e).sort(), ['count', 'kind', 'msg', 'stack', 't', 'thread', 'type', 'where']);
  assert.strictEqual(e.count, 9999);
});

test('an unlocked phone sends its reports; they are saved cleaned, with which phone sent them', async () => {
  const s = await setup();
  try {
    const token = await s.unlocked();
    const r = await s.req('/api/errors', { token, body: { app: { version: '1.0', sdk: 36, model: 'SM-S938U' }, entries: [CRASH, { ...CRASH, kind: 'error', msg: 'failed for "my list" token=abc123' }, { kind: 'bogus' }] } });
    assert.strictEqual(r.status, 200, r.text);
    assert.deepStrictEqual(r.json, { ok: true, saved: 2 });
    const lines = fs.readFileSync(path.join(s.dir, 'phone-errors.log'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.strictEqual(lines.length, 2);
    assert.strictEqual(lines[0].name, 'Pixel');
    assert.strictEqual(lines[0].version, '1.0');
    assert.strictEqual(lines[0].sdk, 36);
    assert.strictEqual(lines[1].msg, 'failed for "…" token=[hidden]');
    assert.deepStrictEqual(s.errors.recent(1)[0].msg, lines[1].msg);
    assert.ok(s.logs.some(l => /2 error report\(s\) from Pixel \(1 crash or freeze\)/.test(l)));
  } finally { s.done(); }
});

test('reports need an unlocked session, entries, and a PC that takes them', async () => {
  const s = await setup();
  try {
    assert.strictEqual((await s.req('/api/errors', { body: { entries: [CRASH] } })).status, 401);
    const token = await s.unlocked();
    assert.strictEqual((await s.req('/api/errors', { token, body: { entries: 'nope' } })).status, 400);
    const many = Array.from({ length: MAX_ENTRIES + 20 }, (_, i) => ({ ...CRASH, t: CRASH.t + i }));
    assert.strictEqual((await s.req('/api/errors', { token, body: { entries: many } })).json.saved, MAX_ENTRIES);
  } finally { s.done(); }
  const old = await setup({ withErrors: false });
  try {
    const token = await old.unlocked();
    assert.strictEqual((await old.req('/api/errors', { token, body: { entries: [CRASH] } })).status, 404);
  } finally { old.done(); }
});
