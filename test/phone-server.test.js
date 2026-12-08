'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { createPhoneStore } = require('../src/core/phone/store');
const { createGate, REFUSAL, STRIKES, BLOCK_MS, RATE_PER_MIN } = require('../src/core/phone/gate');
const { createPairing, SESSION_IDLE_MS } = require('../src/core/phone/pairing');
const { createPhoneServer } = require('../src/core/phone/server');
const { createSoftPasskey } = require('./helpers/soft-passkey');

const HOSTNAME = 'pc.example.ts.net';
const ORIGIN = `https://${HOSTNAME}`;
const OWNER = 'owner@example.com';
const STATIC_DIR = path.join(__dirname, '..', 'src', 'ui', 'phone');

async function setup({ chat = async t => `echo: ${t}` } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jphone-'));
  let t = 1_000_000;
  const now = () => t;
  const alerts = [];
  const store = createPhoneStore({ dir, now });
  const gate = createGate({ store, now, alert: x => alerts.push(x), onAttempt: e => store.appendAttempt(e) });
  const pairing = createPairing({ store, now });
  const server = createPhoneServer({ gate, pairing, chat, staticDir: STATIC_DIR, port: 0 });
  const { port } = await server.start();
  async function req(p, { method = 'GET', body, login = OWNER, ip = '100.101.102.103', origin = ORIGIN, token, host = HOSTNAME, headers = {} } = {}) {
    const h = { host, ...headers };
    if (login) h['tailscale-user-login'] = login;
    if (ip) h['x-forwarded-for'] = ip;
    if (method === 'POST') { h['content-type'] = 'application/json'; if (origin) h.origin = origin; }
    if (token) h.authorization = `Bearer ${token}`;
    const r = await new Promise((resolve, reject) => {
      const q = http.request({ host: '127.0.0.1', port, path: p, method, headers: h }, res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8'), headers: { get: k => res.headers[k] } }));
      });
      q.on('error', reject);
      if (body !== undefined) q.end(JSON.stringify(body)); else q.end();
    });
    let json = null;
    try { json = JSON.parse(r.text); } catch { /* text */ }
    return { ...r, json };
  }
  async function pair(pk, opts = {}) {
    const code = pairing.newCode().code;
    const start = await req('/api/pair/start', { method: 'POST', body: { code }, ...opts });
    assert.strictEqual(start.status, 200, start.text);
    const fin = await req('/api/pair/finish', { method: 'POST', body: { ...pk.create({ challenge: start.json.challenge, origin: ORIGIN, rpId: HOSTNAME }), name: 'Pixel' }, ...opts });
    assert.strictEqual(fin.status, 200, fin.text);
    return fin.json.device;
  }
  async function unlock(pk, opts = {}) {
    const s = await req('/api/unlock/start', { method: 'POST', body: {}, ...opts });
    assert.strictEqual(s.status, 200, s.text);
    return req('/api/unlock/finish', { method: 'POST', body: pk.get({ challenge: s.json.challenge, origin: ORIGIN, rpId: HOSTNAME }), ...opts });
  }
  return { dir, store, gate, pairing, server, req, pair, unlock, alerts, advance: ms => { t += ms; }, done: () => { server.stop(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test('a request with no Tailscale identity (Funnel, tagged node, local program) gets only the fixed refusal', async () => {
  const s = await setup();
  try {
    const r = await s.req('/', { login: null });
    assert.strictEqual(r.status, 403);
    assert.strictEqual(r.text, REFUSAL);
    assert.strictEqual(s.alerts.length, 1);
    assert.match(s.alerts[0], /unknown or unpaired device/);
    assert.ok(fs.readFileSync(s.store.logFile, 'utf8').includes('no tailnet identity'));
  } finally { s.done(); }
});

test('the app loads with security headers; no path from the URL reaches the disk', async () => {
  const s = await setup();
  try {
    const r = await s.req('/');
    assert.strictEqual(r.status, 200);
    assert.match(r.headers.get('content-security-policy'), /default-src 'none'/);
    assert.strictEqual(r.headers.get('x-content-type-options'), 'nosniff');
    for (const p of ['/../package.json', '/..%2fpackage.json', '/icons/../../../package.json', '/app.js/']) assert.strictEqual((await s.req(p)).status, 404, p);
  } finally { s.done(); }
});

test('pair, unlock with the passkey, chat; closing the session locks it', async () => {
  const seen = [];
  const s = await setup({ chat: async (t, d) => { seen.push([t, d.name]); return 'hello from the PC'; } });
  try {
    assert.strictEqual((await s.req('/api/hello')).json.paired, false);
    const pk = createSoftPasskey();
    await s.pair(pk);
    assert.strictEqual(s.store.get().ownerLogin, OWNER);
    assert.strictEqual((await s.req('/api/hello')).json.paired, true);
    const u = await s.unlock(pk);
    assert.strictEqual(u.status, 200, u.text);
    const c = await s.req('/api/chat', { method: 'POST', body: { text: 'what is the weather' }, token: u.json.token });
    assert.deepStrictEqual(c.json, { reply: 'hello from the PC' });
    assert.deepStrictEqual(seen, [['what is the weather', 'Pixel']]);
    await s.req('/api/lock', { method: 'POST', body: {}, token: u.json.token });
    assert.strictEqual((await s.req('/api/chat', { method: 'POST', body: { text: 'hi' }, token: u.json.token })).status, 401);
  } finally { s.done(); }
});

test('a turn that searched the web sends its sources with the reply; only http(s) ones', async () => {
  const s = await setup({ chat: async () => ({ reply: 'It opened in 1937. [1]', sources: [{ n: 1, title: 'Golden Gate', site: 'en.wikipedia.org', url: 'https://en.wikipedia.org/wiki/GG' }, { title: 'bad', site: 'x', url: 'javascript:alert(1)' }, null] }) });
  try {
    const pk = createSoftPasskey();
    await s.pair(pk);
    const u = await s.unlock(pk);
    const c = await s.req('/api/chat', { method: 'POST', body: { text: 'when did the golden gate open' }, token: u.json.token });
    assert.deepStrictEqual(c.json, { reply: 'It opened in 1937. [1]', sources: [{ n: 1, title: 'Golden Gate', site: 'en.wikipedia.org', url: 'https://en.wikipedia.org/wiki/GG' }] });
  } finally { s.done(); }
});

test('chat needs a live session: none, idle too long, or from another tailnet address', async () => {
  const s = await setup();
  try {
    const pk = createSoftPasskey();
    await s.pair(pk);
    assert.strictEqual((await s.req('/api/chat', { method: 'POST', body: { text: 'hi' } })).status, 401);
    const { token } = (await s.unlock(pk)).json;
    assert.strictEqual((await s.req('/api/chat', { method: 'POST', body: { text: 'hi' }, token, ip: '100.64.0.9' })).status, 401);
    const t2 = (await s.unlock(pk)).json.token;
    s.advance(SESSION_IDLE_MS + 1);
    assert.strictEqual((await s.req('/api/chat', { method: 'POST', body: { text: 'hi' }, token: t2 })).status, 401);
  } finally { s.done(); }
});

test('after pairing, another Tailscale account is a stranger: refused, alerted, blocked after repeated tries', async () => {
  const s = await setup();
  try {
    await s.pair(createSoftPasskey());
    s.alerts.length = 0;
    for (let i = 0; i < STRIKES; i++) {
      const r = await s.req('/', { login: 'stranger@example.org', ip: '100.70.1.2' });
      assert.strictEqual(r.status, 403);
      assert.strictEqual(r.text, REFUSAL);
    }
    assert.ok(s.gate.blocked().some(b => b.key === '100.70.1.2' && b.until !== null));
    assert.ok(s.alerts.some(a => /blocked stranger@example\.org .*for 24 hours/.test(a)), s.alerts.join('\n'));
    // the owner is not affected by the stranger's block
    assert.strictEqual((await s.req('/')).status, 200);
    // the block ends after 24 hours
    s.advance(BLOCK_MS + 1);
    assert.strictEqual((await s.req('/api/hello', { login: 'stranger@example.org', ip: '100.70.1.2' })).status, 403);   // still not the owner
  } finally { s.done(); }
});

test('the third block lasts until the owner unblocks it', async () => {
  const s = await setup();
  try {
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < STRIKES; i++) await s.req('/', { login: null, ip: '100.70.9.9' });
      if (round < 2) s.advance(BLOCK_MS + 1);
    }
    const b = s.gate.blocked().find(x => x.key === '100.70.9.9');
    assert.strictEqual(b.until, null);
    s.advance(BLOCK_MS * 10);
    assert.ok(s.gate.blocked().some(x => x.key === '100.70.9.9'));
    assert.strictEqual(s.gate.unblock('100.70.9.9'), true);
    assert.ok(!s.gate.blocked().some(x => x.key === '100.70.9.9'));
  } finally { s.done(); }
});

test('wrong pair codes are strikes; a code is one use and expires', async () => {
  const s = await setup();
  try {
    s.pairing.newCode();
    for (let i = 0; i < STRIKES; i++) assert.strictEqual((await s.req('/api/pair/start', { method: 'POST', body: { code: 'WRONG123' } })).status, 400);
    assert.strictEqual((await s.req('/')).status, 403);   // blocked now
    s.gate.unblock('100.101.102.103');
    const { code } = s.pairing.newCode();
    assert.strictEqual((await s.req('/api/pair/start', { method: 'POST', body: { code } })).status, 200);
    assert.strictEqual((await s.req('/api/pair/start', { method: 'POST', body: { code } })).status, 400);   // used
    const c2 = s.pairing.newCode().code;
    s.advance(5 * 60000 + 1);
    assert.strictEqual((await s.req('/api/pair/start', { method: 'POST', body: { code: c2 } })).status, 400);   // expired
  } finally { s.done(); }
});

test('a passkey without fingerprint/PIN, or a forged unlock, is refused', async () => {
  const s = await setup();
  try {
    const code = s.pairing.newCode().code;
    const start = await s.req('/api/pair/start', { method: 'POST', body: { code } });
    const weak = createSoftPasskey({ flags: 0x01 });
    const r = await s.req('/api/pair/finish', { method: 'POST', body: weak.create({ challenge: start.json.challenge, origin: ORIGIN, rpId: HOSTNAME }) });
    assert.strictEqual(r.status, 400);
    assert.match(r.json.error, /not verified/);
    const pk = createSoftPasskey();
    await s.pair(pk);
    const thief = createSoftPasskey();
    const st = await s.req('/api/unlock/start', { method: 'POST', body: {} });
    const forged = thief.get({ challenge: st.json.challenge, origin: ORIGIN, rpId: HOSTNAME });
    forged.credId = pk.credId;
    assert.strictEqual((await s.req('/api/unlock/finish', { method: 'POST', body: forged })).status, 401);
  } finally { s.done(); }
});

test('POSTs from another Origin, without JSON, or too big are refused', async () => {
  const s = await setup();
  try {
    assert.strictEqual((await s.req('/api/unlock/start', { method: 'POST', body: {}, origin: 'https://evil.example' })).text, REFUSAL);
    assert.strictEqual((await s.req('/api/unlock/start', { method: 'POST', body: {}, origin: null })).text, REFUSAL);
    const big = await s.req('/api/chat', { method: 'POST', body: { text: 'x'.repeat(20000) } });
    assert.strictEqual(big.status, 400);
  } finally { s.done(); }
});

test('unpairing ends the session at once, and the last unpair frees the owner login', async () => {
  const s = await setup();
  try {
    const pk = createSoftPasskey();
    const d = await s.pair(pk);
    const { token } = (await s.unlock(pk)).json;
    assert.strictEqual(s.pairing.unpair(d.id), true);
    assert.strictEqual((await s.req('/api/chat', { method: 'POST', body: { text: 'hi' }, token })).status, 401);
    assert.strictEqual(s.store.get().ownerLogin, null);
  } finally { s.done(); }
});

test('a bad Host header is refused', async () => {
  const s = await setup();
  try { assert.strictEqual((await s.req('/', { host: '127.0.0.1:47820' })).text, REFUSAL); } finally { s.done(); }
});

test('a paired phone with a live session that goes over the per-minute limit is told to slow down, never struck or blocked (perf audit #2)', async () => {
  const s = await setup();
  try {
    const pk = createSoftPasskey();
    await s.pair(pk);
    const u = await s.unlock(pk);
    assert.strictEqual(u.status, 200, u.text);
    s.advance(61000);   // a fresh minute
    const codes = [];
    for (let i = 0; i < RATE_PER_MIN + STRIKES + 3; i++) codes.push((await s.req('/api/inbox', { method: 'POST', body: {}, token: u.json.token })).status);
    assert.ok(codes.slice(0, RATE_PER_MIN).every(c => c === 200), 'under the limit: answered');
    assert.deepStrictEqual([...new Set(codes.slice(RATE_PER_MIN))], [429], 'over it: slow down');
    assert.deepStrictEqual(s.store.get().blocked || {}, {}, 'never blocked');
    s.advance(61000);
    assert.strictEqual((await s.req('/api/inbox', { method: 'POST', body: {}, token: u.json.token })).status, 200, 'the next minute works again');
  } finally { s.done(); }
});

test('without a live session, going over the per-minute limit is still a strike, and enough of them block', async () => {
  const s = await setup();
  try {
    const pk = createSoftPasskey();
    await s.pair(pk);
    s.advance(61000);
    for (let i = 0; i < RATE_PER_MIN + STRIKES; i++) await s.req('/api/inbox', { method: 'POST', body: {}, token: 'x'.repeat(40) });
    assert.ok(Object.keys(s.store.get().blocked || {}).length === 1, 'blocked after the strikes');
  } finally { s.done(); }
});
