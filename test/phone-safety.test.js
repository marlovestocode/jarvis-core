'use strict';
// Phone app round 2: panic lock, resume, unpair-all, unlock notice, Discord phone commands, streamed status, home tiles.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createPhone } = require('../src/core/phone');
const { createPhoneCommands } = require('../src/core/phone/commands');
const { createTiles, KINDS } = require('../src/core/phone/tiles');
const { PAUSED } = require('../src/core/phone/server');
const { createSoftPasskey } = require('./helpers/soft-passkey');

const HOST = 'pc.example.ts.net', ORIGIN = `https://${HOST}`, OWNER = 'owner@example.com';

async function setup({ chat = async t => `echo: ${t}`, tools = null, notify = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jphone2-'));
  const alerts = [];
  const phone = createPhone({ dir, chat, tools, port: 0, alert: t => alerts.push(t), notifyUnlock: () => notify });
  await phone.start();
  function req(p, { method = 'POST', body = {}, token, accept } = {}) {
    const h = { host: HOST, 'tailscale-user-login': OWNER, 'x-forwarded-for': '100.101.102.103' };
    if (method === 'POST') { h['content-type'] = 'application/json'; h.origin = ORIGIN; }
    if (token) h.authorization = `Bearer ${token}`;
    if (accept) h.accept = accept;
    return new Promise((resolve, reject) => {
      const q = http.request({ host: '127.0.0.1', port: phone.address().port, path: p, method, headers: h }, res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => { const text = Buffer.concat(chunks).toString('utf8'); let json = null; try { json = JSON.parse(text); } catch { /* ndjson */ } resolve({ status: res.statusCode, text, json, type: res.headers['content-type'] }); });
      });
      q.on('error', reject);
      if (method === 'POST') q.end(JSON.stringify(body)); else q.end();
    });
  }
  const pk = createSoftPasskey();
  async function pair() {
    const code = phone.newCode().code;
    const s = await req('/api/pair/start', { body: { code } });
    const f = await req('/api/pair/finish', { body: { ...pk.create({ challenge: s.json.challenge, origin: ORIGIN, rpId: HOST }), name: 'Pixel' } });
    assert.strictEqual(f.status, 200, f.text);
  }
  async function unlock() {
    const s = await req('/api/unlock/start');
    if (s.status !== 200) return s;
    return req('/api/unlock/finish', { body: pk.get({ challenge: s.json.challenge, origin: ORIGIN, rpId: HOST }) });
  }
  return { phone, req, pair, unlock, alerts, done: () => { phone.stop(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test('an unlock tells the owner, unless switched off', async () => {
  const s = await setup();
  try {
    await s.pair();
    assert.strictEqual((await s.unlock()).status, 200);
    assert.ok(s.alerts.some(a => /"Pixel" unlocked Jarvis/.test(a)), s.alerts.join('\n'));
  } finally { s.done(); }
  const q = await setup({ notify: false });
  try {
    await q.pair();
    await q.unlock();
    assert.ok(!q.alerts.some(a => /unlocked Jarvis/.test(a)));
  } finally { q.done(); }
});

test('panic from the phone ends the session and pauses access until resume; it survives a restart', async () => {
  const s = await setup();
  try {
    await s.pair();
    const { token } = (await s.unlock()).json;
    assert.strictEqual((await s.req('/api/panic', { token })).status, 200);
    assert.ok(s.alerts.some(a => /locked down from the phone "Pixel"/.test(a)));
    const chat = await s.req('/api/chat', { token, body: { text: 'hi' } });
    assert.strictEqual(chat.status, 423);
    assert.strictEqual(chat.json.error, PAUSED);
    assert.strictEqual((await s.unlock()).status, 423);
    assert.strictEqual((await s.req('/api/hello', { method: 'GET' })).json.paused, true);
    s.phone.stop();
    await s.phone.start();
    assert.ok(s.phone.status().paused);
    assert.strictEqual(s.phone.resume().wasPaused, true);
    assert.strictEqual((await s.unlock()).status, 200);
  } finally { s.done(); }
});

test('Discord phone commands: lock, status, resume, unpair; anything else is not a phone command', async () => {
  const s = await setup();
  try {
    const c = createPhoneCommands({ phone: s.phone });
    assert.strictEqual(c.handle('what is the weather'), null);
    assert.strictEqual(c.handle('pause'), null);   // StockMan's kill switch stays with remote/chat.js
    await s.pair();
    const { token } = (await s.unlock()).json;
    assert.match(c.handle('Lock phone!'), /locked down: 1 open session ended/);
    assert.strictEqual((await s.req('/api/chat', { token, body: { text: 'hi' } })).status, 423);
    assert.match(c.handle('phone status'), /PAUSED. Paired: Pixel/);
    assert.match(c.handle('resume phone'), /back on/);
    assert.match(c.handle('resume phone'), /was not paused/);
    assert.match(c.handle('/unpair phone'), /1 paired phone is deleted/);
    assert.strictEqual(s.phone.status().devices.length, 0);
    assert.strictEqual((await s.req('/api/unlock/start')).status, 400);
    assert.match(c.handle('lost phone'), /No phone was paired/);
  } finally { s.done(); }
});

test('streamed chat: tool steps as status lines, then only the finished reply', async () => {
  const s = await setup({ chat: async (t, d, onStatus) => { onStatus({ status: 'get_weather', label: 'get_weather · “Dallas”' }); onStatus({ status: 'web_search', label: 'web_search' }); return 'Sunny, 72.'; } });
  try {
    await s.pair();
    const { token } = (await s.unlock()).json;
    const r = await s.req('/api/chat', { token, body: { text: 'weather' }, accept: 'application/x-ndjson' });
    assert.match(r.type, /x-ndjson/);
    const lines = r.text.trim().split('\n').map(l => JSON.parse(l));
    assert.deepStrictEqual(lines, [{ status: 'get_weather', label: 'get_weather · “Dallas”' }, { status: 'web_search', label: 'web_search' }, { reply: 'Sunny, 72.' }]);
    // without the header, one JSON answer as before
    assert.deepStrictEqual((await s.req('/api/chat', { token, body: { text: 'weather' } })).json, { reply: 'Sunny, 72.' });
  } finally { s.done(); }
});

test('tiles: a fixed table of read-only tools, run as a remote turn, cached; unknown kinds refused; need a session', async () => {
  const calls = [];
  const tools = { run: async (name, args, ctx) => { calls.push({ name, args, speaker: ctx.turn.speaker, tainted: ctx.turn.tainted }); return { ok: true, text: `${name} result` }; } };
  const s = await setup({ tools });
  try {
    await s.pair();
    assert.strictEqual((await s.req('/api/tile', { body: { kind: 'weather' } })).status, 401);
    const { token } = (await s.unlock()).json;
    const w = await s.req('/api/tile', { token, body: { kind: 'weather' } });
    assert.strictEqual(w.json.text, 'get_weather result');
    await s.req('/api/tile', { token, body: { kind: 'weather' } });
    assert.strictEqual(calls.length, 1);   // cached
    assert.deepStrictEqual(calls[0], { name: 'get_weather', args: {}, speaker: 'remote', tainted: true });
    assert.strictEqual((await s.req('/api/tile', { token, body: { kind: 'open_app' } })).status, 404);
    assert.strictEqual((await s.req('/api/tile', { token, body: { kind: '__proto__' } })).status, 404);
  } finally { s.done(); }
});

test('every tile tool is in the remote allowlist', () => {
  const { REMOTE_TOOL_NAMES } = require('../src/core/tools/registry');
  for (const [kind, k] of Object.entries(KINDS)) assert.ok(REMOTE_TOOL_NAMES.includes(k.tool), `${kind}: ${k.tool}`);
});

test('a failing tile tool gives a plain "not available" and is not cached', async () => {
  let n = 0;
  const t = createTiles({ tools: { run: async () => { n++; throw new Error('boom'); } } });
  assert.deepStrictEqual((await t.get('pc')).text, 'Not available right now.');
  await t.get('pc');
  assert.strictEqual(n, 2);
});
