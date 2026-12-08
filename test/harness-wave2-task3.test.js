'use strict';
// Harness wave 2, task 3: the phone and remote lane. Synthetic logins, keys and text only; the phone is in software, no real network.
//  7  a PC wake / hotkey / barge-in stops only voice and text turns; a stopped remote turn says so
//  8  the phone inbox is per device: each paired phone gets each item once
//  9  panic, lock, unpair and a resident's own panic end the running turn(s) of the affected devices, and nothing more is sent for them
// 11  the phone's status line follows only its own turn (main.js guard)
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { createBus } = require('../src/core/bus');
const { createSessionStore } = require('../src/core/session');
const { createRegistry } = require('../src/core/providers/provider');
const { NullProvider } = require('../src/core/providers/null-provider');
const { createToolRunner } = require('../src/core/tools/registry');
const { DEFAULTS } = require('../src/core/config');
const { createOrchestrator } = require('../src/core/orchestrator');
const { createFakeProvider } = require('./helpers/fake-provider');
const { brainFallback } = require('../src/core/remote/chat');
const { createInbox } = require('../src/core/phone/push');
const { createPhone } = require('../src/core/phone');
const native = require('../src/core/phone/native');

const tick = () => new Promise(r => setImmediate(r));
const until = async cond => { for (let i = 0; i < 3000 && !cond(); i++) await tick(); assert.ok(cond(), 'condition not reached'); };

// ---------- 7: stop scope ----------
function orchestrator(provider) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jc-w2t3-'));
  const sessions = createSessionStore(dir);
  const providers = createRegistry();
  providers.add(NullProvider); providers.add(provider);
  const tools = createToolRunner([{ name: 'get_time', description: 't', effect: 'read', params: {}, async run() { return 'NOON'; } }]);
  const orc = createOrchestrator({ bus: createBus(), sessions, providers, tools, getConfig: () => ({ ...DEFAULTS, provider: provider.id }) });
  const s = sessions.create(); sessions.save(s);
  return { orc, s };
}

test('7: stop({ local: true }) leaves a running remote turn alone; a plain stop() and a voice turn are still stopped', async () => {
  const hang = [{ type: 'hang' }];
  const a = orchestrator(createFakeProvider(hang));
  const remote = a.orc.send(a.s.id, 'weather and news', { source: 'text', speaker: 'remote' });
  await until(() => a.orc.busy);
  await tick();
  let settled = false; remote.then(() => { settled = true; });
  a.orc.stop({ local: true });
  await tick(); await tick();
  assert.equal(settled, false, 'the PC wake did not end the phone/Discord turn');
  a.orc.stop();   // the generic stop (the user's own) still works
  assert.equal((await remote).stopped, true);

  const b = orchestrator(createFakeProvider(hang));
  const voice = b.orc.send(b.s.id, 'what time is it', { source: 'voice' });
  await until(() => b.orc.busy);
  await tick();
  b.orc.stop({ local: true });
  assert.equal((await voice).stopped, true, 'a voice turn is stopped by the wake');
});

test('7: the voice controller asks only for a local stop', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/core/voice/controller.js'), 'utf8');
  assert.equal(/orchestrator\.stop\(\)/.test(src), false);
  assert.ok((src.match(/orchestrator\.stop\(\{ local: true \}\)/g) || []).length >= 4);
});

test('7: a stopped remote turn replies "Stopped. Ask me again."; an empty one still has nothing to say; an error is still named', () => {
  assert.equal(brainFallback({ reply: '', stopped: true }), 'Stopped. Ask me again.');
  assert.equal(brainFallback({ reply: '' }), 'I have nothing to say to that.');
  assert.match(brainFallback({ reply: '', error: 'timeout' }), /could not answer that: timeout/);
});

test('9: a signal passed into send() stops that turn, and a turn whose signal is already aborted never starts', async () => {
  const a = orchestrator(createFakeProvider([{ type: 'hang' }]));
  const ac = new AbortController();
  const p = a.orc.send(a.s.id, 'hi', { source: 'text', speaker: 'remote', signal: ac.signal });
  await until(() => a.orc.busy);
  await tick();
  ac.abort();
  assert.equal((await p).stopped, true);
  const fp = createFakeProvider([{ type: 'hang' }]);
  const b = orchestrator(fp);
  const done = ac.signal;
  assert.equal((await b.orc.send(b.s.id, 'late', { source: 'text', speaker: 'remote', signal: done })).stopped, true);
  assert.equal(fp.calls.length, 0);
});

// ---------- 8: the inbox ----------
test('8: each item goes to each device once; the caps (30 items, a day) still hold', () => {
  let t = 0;
  const box = createInbox({ now: () => t });
  box.add('one'); box.add('two');
  assert.equal(box.size('A'), 2);
  assert.deepEqual(box.take('A').map(i => i.text), ['one', 'two']);
  assert.deepEqual(box.take('A'), [], 'A had them');
  assert.equal(box.size('A'), 0);
  assert.deepEqual(box.take('B').map(i => i.text), ['one', 'two'], 'B still gets them');
  box.add('three');
  assert.deepEqual(box.take('A').map(i => i.text), ['three']);
  assert.deepEqual(box.take('B').map(i => i.text), ['three']);
  for (let i = 0; i < 40; i++) box.add(`n${i}`);
  assert.equal(box.size('A'), 30);
  t = 25 * 3600e3;
  assert.deepEqual(box.take('C'), []);
  // no device id: the old behaviour, everything and cleared
  box.add('x');
  assert.equal(box.take().length, 1);
  assert.equal(box.size(), 0);
});

// ---------- 8, 9: the phone, in software ----------
const HOSTNAME = 'pc.example.ts.net', ORIGIN = `https://${HOSTNAME}`;
const OWNER = 'owner@example.com', MOM = 'resident@example.org';
const OWNER_IP = '100.101.102.103', MOM_IP = '100.101.102.104';

function softPhone() {
  const mk = () => { const k = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }); return { priv: k.privateKey, spki: k.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url') }; };
  const main = mk(), widget = mk();
  const sign = (key, purpose, challenge, extra = '') => crypto.sign('sha256', native.message(purpose, HOSTNAME, challenge, extra), { key: key.priv, dsaEncoding: 'der' }).toString('base64url');
  return { main, sign, pairBody: challenge => ({ challenge, key: main.spki, widgetKey: widget.spki, signature: sign(main, 'pair', challenge, native.keyHash(widget.spki)), widgetSignature: sign(widget, 'pair-widget', challenge, native.keyHash(main.spki)), name: 'Phone' }) };
}

async function setup({ now } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jphone-w2t3-'));
  const calls = [];   // { who, signal, finish(reply) } for each chat call that waits
  const phone = createPhone({
    dir, port: 0, ...(now ? { now } : {}),
    chat: async (text, device, onStatus, _extra, signal) => {
      if (text !== 'slow') return `ok ${text}`;
      onStatus({ status: 'get_time', label: 'checking the time' });
      return new Promise(resolve => calls.push({ who: device.person, id: device.id, signal, finish: r => resolve(r) }));
    },
    personal: { lists: () => null, trip: null },
  });
  await phone.start();
  const { port } = phone.address();
  function req(p, { body = {}, token, who, accept } = {}) {
    const h = { host: HOSTNAME, 'content-type': 'application/json', origin: ORIGIN, 'x-forwarded-for': who.ip, 'tailscale-user-login': who.login };
    if (token) h.authorization = `Bearer ${token}`;
    if (accept) h.accept = accept;
    return new Promise((resolve, reject) => {
      const q = http.request({ host: '127.0.0.1', port, path: p, method: 'POST', headers: h }, res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => { const text = Buffer.concat(chunks).toString('utf8'); let json = null; try { json = JSON.parse(text); } catch { /* ndjson */ } resolve({ status: res.statusCode, text, json }); });
      });
      q.on('error', reject);
      q.end(JSON.stringify(body));
    });
  }
  async function join(code, who) {
    const p = softPhone();
    const s = await req('/api/pair/start', { body: { code, native: true }, who });
    const f = await req('/api/pair/native', { body: p.pairBody(s.json.challenge), who });
    assert.equal(f.status, 200, f.text);
    const d = f.json.device;
    const u1 = await req('/api/unlock/start', { body: { native: true }, who });
    const u = await req('/api/unlock/native', { body: { deviceId: d.id, challenge: u1.json.challenge, signature: p.sign(p.main, 'unlock', u1.json.challenge) }, who });
    assert.equal(u.status, 200, u.text);
    return { token: u.json.token, device: u.json.device, who };
  }
  const ownerWho = { ip: OWNER_IP, login: OWNER }, momWho = { ip: MOM_IP, login: MOM };
  async function all() {
    const o1 = await join(phone.newCode().code, ownerWho);
    const o2 = await join(phone.newCode().code, ownerWho);
    const mom = await join(phone.newCode({ role: 'resident', name: 'Mom' }).code, momWho);
    return { o1, o2, mom };
  }
  const chatOf = (p, accept) => req('/api/chat', { body: { text: 'slow' }, token: p.token, who: p.who, accept });
  return { phone, calls, req, all, chatOf, done: () => { phone.stop(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test('8: two paired phones each get an alert once, through /api/inbox; the widget count is per phone', async () => {
  const s = await setup();
  try {
    const { o1, o2 } = await s.all();
    assert.equal(s.phone.notify('Reminder: synthetic alert', 'reminder'), true);
    const first = await s.req('/api/inbox', { token: o1.token, who: o1.who });
    assert.deepEqual(first.json.items.map(i => i.text), ['Reminder: synthetic alert']);
    assert.deepEqual((await s.req('/api/inbox', { token: o1.token, who: o1.who })).json.items, [], 'phone 1 had it');
    const second = await s.req('/api/inbox', { token: o2.token, who: o2.who });
    assert.deepEqual(second.json.items.map(i => i.text), ['Reminder: synthetic alert'], 'phone 2 is not emptied by phone 1');
    // the wait route answers at once with what is new for that phone only
    s.phone.notify('second alert', 'info');
    const w = await s.req('/api/inbox/wait', { token: o2.token, who: o2.who });
    assert.deepEqual(w.json.items.map(i => i.text), ['second alert']);
    assert.deepEqual((await s.req('/api/inbox/wait', { token: o1.token, who: o1.who })).json.items.map(i => i.text), ['second alert']);
  } finally { s.done(); }
});

test('8: a resident\'s phone still never gets the owner\'s items', async () => {
  const s = await setup();
  try {
    const { o1, mom } = await s.all();
    s.phone.notify('owner only', 'security');
    assert.deepEqual((await s.req('/api/inbox', { token: mom.token, who: mom.who })).json.items, []);
    assert.equal((await s.req('/api/inbox', { token: o1.token, who: o1.who })).json.items.length, 1);
  } finally { s.done(); }
});

test('9: /api/lock ends that phone\'s running turn; the reply that comes later is not sent, the stream ends with stopped', async () => {
  const s = await setup();
  try {
    const { o1, o2 } = await s.all();
    const turn = s.chatOf(o1, 'application/x-ndjson');
    const other = s.chatOf(o2, 'application/x-ndjson');
    await until(() => s.calls.length === 2);
    const mine = s.calls.find(c => c.id === o1.device.id), theirs = s.calls.find(c => c.id === o2.device.id);
    assert.equal((await s.req('/api/lock', { token: o1.token, who: o1.who })).status, 200);
    assert.equal(mine.signal.aborted, true);
    const r = await turn;
    mine.finish('LATE REPLY');
    assert.doesNotMatch(r.text, /LATE REPLY/);
    assert.match(r.text.trim().split('\n').pop(), /"stopped":true/);
    // the other phone's turn is its own
    assert.equal(theirs.signal.aborted, false);
    theirs.finish('fine');
    assert.match((await other).text, /"reply":"fine"/);
  } finally { s.done(); }
});

test('M9: the PWA\'s automatic lock ({ auto: true }) ends the session but lets the running turn finish; a manual lock aborts it', async () => {
  const s = await setup();
  try {
    const { o1 } = await s.all();
    const turn = s.chatOf(o1);
    await until(() => s.calls.length === 1);
    assert.equal((await s.req('/api/lock', { body: { auto: true }, token: o1.token, who: o1.who })).status, 200);
    assert.equal(s.calls[0].signal.aborted, false);
    assert.equal((await s.req('/api/chat', { body: { text: 'x' }, token: o1.token, who: o1.who })).status, 401, 'the session is gone');
    s.calls[0].finish('DONE');
    assert.equal((await turn).json.reply, 'DONE');
  } finally { s.done(); }
});

test('9: the owner\'s panic ends every phone\'s running turn, the resident\'s too, and sends nothing more', async () => {
  const s = await setup();
  try {
    const { o1, o2, mom } = await s.all();
    const turns = [s.chatOf(o2), s.chatOf(mom)];   // not streaming: one JSON answer
    await until(() => s.calls.length === 2);
    assert.equal((await s.req('/api/panic', { token: o1.token, who: o1.who })).status, 200);
    assert.ok(s.calls.every(c => c.signal.aborted));
    const rs = await Promise.all(turns);
    for (const c of s.calls) c.finish('LATE REPLY');
    for (const r of rs) { assert.doesNotMatch(r.text, /LATE REPLY/); assert.equal(r.json.stopped, true); assert.equal(r.json.reply, ''); }
  } finally { s.done(); }
});

test('9: a resident\'s own panic ends her turn only; the owner\'s keeps running', async () => {
  const s = await setup();
  try {
    const { o1, mom } = await s.all();
    const hers = s.chatOf(mom), his = s.chatOf(o1);
    await until(() => s.calls.length === 2);
    await s.req('/api/panic', { token: mom.token, who: mom.who });
    const mine = s.calls.find(c => c.who === 'mom'), owner = s.calls.find(c => c.who !== 'mom');
    assert.equal(mine.signal.aborted, true);
    assert.equal(owner.signal.aborted, false);
    assert.equal((await hers).json.stopped, true);
    owner.finish('owner answer');
    assert.equal((await his).json.reply, 'owner answer');
  } finally { s.done(); }
});

test('9: unpair and unpair-all end the running turn of the phone(s) removed', async () => {
  const s = await setup();
  try {
    const { o1, o2 } = await s.all();
    const t1 = s.chatOf(o1), t2 = s.chatOf(o2);
    await until(() => s.calls.length === 2);
    s.phone.unpair(o1.device.id);
    const c1 = s.calls.find(c => c.id === o1.device.id), c2 = s.calls.find(c => c.id === o2.device.id);
    assert.deepEqual([c1.signal.aborted, c2.signal.aborted], [true, false]);
    assert.equal((await t1).json.stopped, true);
    s.phone.unpairAll();
    assert.equal(c2.signal.aborted, true);
    assert.equal((await t2).json.stopped, true);
  } finally { s.done(); }
});

// ---------- 11: the status line ----------
test('11: main.js: the phone and household status listeners never attach to a turn of an unknown session', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/main/main.js'), 'utf8');
  assert.equal(/!phoneRef\.session\s*\|\|/.test(src), false);
  assert.equal(/!mine\s*\|\|/.test(src), false);
  assert.match(src, /if \(phoneRef\.session && String\(ev\.turnId\)\.startsWith/);
  assert.match(src, /if \(mine && String\(ev\.turnId\)\.startsWith/);
});

// ---------- fix round 1 ----------
test('fix1: a stopped remote turn never posts its partial draft', () => {
  const { turnReply } = require('../src/core/remote/chat');
  assert.equal(turnReply({ stopped: true, reply: 'half a draft' }), 'Stopped. Ask me again.');
  assert.equal(turnReply({ reply: 'done' }), 'done');
  assert.equal(turnReply({ reply: '' }), 'I have nothing to say to that.');
});

test('fix2: ai:stop and ai:escape stop only local turns; Esc during a phone turn hides the window', () => {
  const vm = require('node:vm');
  const run = (busyLocal, busy) => {
    const handlers = new Map(), calls = [];
    const module = { exports: {} };
    const electron = { ipcMain: { removeHandler() {}, handle: (n, f) => handlers.set(n, f) } };
    const file = path.join(__dirname, '../src/main/ipc.js');
    vm.runInNewContext(fs.readFileSync(file, 'utf8'), { module, require: id => id === 'electron' ? electron : require(path.resolve(path.dirname(file), id)) });
    module.exports.registerIpc({ orchestrator: { busy, busyLocal, stop: o => calls.push(['stop', o]) }, sessions: {}, windows: { hideChat: () => calls.push('hide') }, voice: { cancel() {} } });
    return { call: ch => handlers.get(ch)({}), calls };
  };
  const phone = run(false, true);
  assert.equal(phone.call('ai:escape'), 'hidden');
  assert.deepEqual(phone.calls, ['hide']);
  const local = run(true, true);
  assert.equal(local.call('ai:escape'), 'stopped');
  assert.equal(JSON.stringify(local.calls), '[["stop",{"local":true}]]');
  const btn = run(true, true); btn.call('ai:stop');
  assert.equal(JSON.stringify(btn.calls), '[["stop",{"local":true}]]');
});

test('fix3: busyLocal is true only for a running local turn, and clears when the turn ends', async () => {
  const a = orchestrator(createFakeProvider([{ type: 'hang' }]));
  assert.equal(a.orc.busyLocal, false);
  const remote = a.orc.send(a.s.id, 'weather', { source: 'text', speaker: 'remote' });
  await until(() => a.orc.busy); await tick();
  assert.equal(a.orc.busyLocal, false);
  a.orc.stop(); await remote;
  assert.equal(a.orc.busyLocal, false);
  const b = orchestrator(createFakeProvider([{ type: 'hang' }]));
  const voice = b.orc.send(b.s.id, 'time', { source: 'voice' });
  await until(() => b.orc.busy); await tick();
  assert.equal(b.orc.busyLocal, true);
  b.orc.stop(); await voice;
  assert.equal(b.orc.busyLocal, false);
});

test('fix4: /api/lock with an expired session still ends that phone\'s turn, and nobody else\'s', async () => {
  const clock = { t: Date.now() };
  const s = await setup({ now: () => clock.t });
  try {
    const { o1, o2 } = await s.all();
    const turn = s.chatOf(o1, 'application/x-ndjson');
    const other = s.chatOf(o2, 'application/x-ndjson');
    await until(() => s.calls.length === 2);
    const mine = s.calls.find(c => c.id === o1.device.id), theirs = s.calls.find(c => c.id === o2.device.id);
    assert.equal((await s.req('/api/lock', { token: 'x'.repeat(40), who: o1.who })).status, 200);
    assert.equal(mine.signal.aborted, false, 'an unknown token acts on nothing');
    clock.t += 24 * 3600 * 1000 * 3;   // o1's session is now expired
    assert.equal((await s.req('/api/lock', { token: o1.token, who: o1.who })).status, 200);
    assert.equal(mine.signal.aborted, true);
    assert.equal(theirs.signal.aborted, false);
    await turn; theirs.finish('ok'); await other;
  } finally { s.done(); }
});
