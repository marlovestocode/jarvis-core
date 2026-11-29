// The turn queue and supersession (turn/queue.js, orchestrator send(); gated-reply spec §5, blueprint O6/S3). Waits and caps run on fake time.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createBus } = require('../src/core/bus');
const { createSessionStore } = require('../src/core/session');
const { createRegistry } = require('../src/core/providers/provider');
const { NullProvider } = require('../src/core/providers/null-provider');
const { createToolRunner } = require('../src/core/tools/registry');
const { DEFAULTS } = require('../src/core/config');
const { createFakeProvider } = require('./helpers/fake-provider');
const { createTurnQueue, QUEUE_WAIT_MS, BUSY_REPLY } = require('../src/core/turn/queue');
const { createArbiter } = require('../src/core/turn/arbiter');

const tick = () => new Promise(r => setImmediate(r));
async function onFakeTime(fn) {
  test.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try { return await fn(); } finally { test.mock.timers.reset(); }
}
const until = async cond => { for (let i = 0; i < 3000 && !cond(); i++) await tick(); assert.ok(cond(), 'condition not reached'); };
const of = (events, type) => events.filter(e => e.type === type);
const emitted = events => of(events, 'token').map(e => e.text).join('');
const say = text => [{ type: 'token', text }, { type: 'done' }];

// ---- the queue on its own ----

test('caps: remote waits 60 s (the user\'s rule), text 30 s, voice 20 s', () => {
  assert.deepEqual({ ...QUEUE_WAIT_MS }, { voice: 20000, text: 30000, remote: 60000 });
  assert.match(BUSY_REPLY, /busy with something else right now, try again in a minute/);
});

test('the next turn is the highest lane (voice > text > remote), first come first served inside a lane', async () => {
  const q = createTurnQueue();
  const first = await q.enter({ sessionId: 'a', lane: 'text' });
  const order = [];
  const go = (sessionId, lane, tag) => q.enter({ sessionId, lane }).then(r => { order.push(tag); return r; });
  const ps = [go('r', 'remote', 'remote'), go('t1', 'text', 'text1'), go('v1', 'voice', 'voice1'), go('t2', 'text', 'text2')];
  await tick();
  assert.deepEqual([q.active.lane, q.pending], ['text', 4]);
  first.release();
  for (let i = 0; i < 4; i++) { await tick(); assert.equal(order.length, i + 1); (await ps[[2, 1, 3, 0][i]]).release(); }
  assert.deepEqual(order, ['voice1', 'text1', 'text2', 'remote']);
  assert.equal(q.active, null);
});

test('inside one session arrival order holds: a later voice message does not overtake the typed one before it', async () => {
  const q = createTurnQueue();
  const first = await q.enter({ sessionId: 'x', lane: 'text' });
  const order = [];
  const typed = q.enter({ sessionId: 's', lane: 'text' }).then(r => { order.push('typed'); return r; });
  const spoken = q.enter({ sessionId: 's', lane: 'voice' }).then(r => { order.push('spoken'); return r; });
  first.release();
  await tick();
  (await typed).release();
  await tick();
  (await spoken).release();
  assert.deepEqual(order, ['typed', 'spoken']);
});

test('a waiter not served inside its lane\'s cap gives up with ok:false; the others keep their places', () => onFakeTime(async () => {
  const q = createTurnQueue();
  const running = await q.enter({ sessionId: 'a', lane: 'voice' });
  const remote = q.enter({ sessionId: 'r', lane: 'remote' });
  const text = q.enter({ sessionId: 't', lane: 'text' });
  test.mock.timers.tick(29999);
  await tick();
  assert.equal(q.pending, 2);
  test.mock.timers.tick(2);
  const t = await text;
  assert.deepEqual([t.ok, t.waitedMs >= 30000], [false, true]);
  assert.equal(q.pending, 1, 'remote still waits');
  test.mock.timers.tick(30000);
  assert.equal((await remote).ok, false);
  assert.equal(q.pending, 0);
  running.release();
  assert.equal(q.active, null);
}));

// ---- the orchestrator on the queue ----

function setup(provider, opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jc-q-'));
  const bus = createBus();
  const events = [];
  bus.on('*', ev => events.push(ev));
  const sessions = createSessionStore(dir);
  const providers = createRegistry();
  providers.add(NullProvider);
  providers.add(provider);
  const tools = opts.tools || createToolRunner([{ name: 'get_time', description: 't', effect: 'read', params: {}, async run() { return 'NOON'; } }]);
  const wrapped = opts.arbiter ? opts.arbiter.wrapRegistry(providers) : providers;
  const { createOrchestrator } = opts.module || require('../src/core/orchestrator');
  const orc = createOrchestrator({ bus, sessions, providers: wrapped, tools, getConfig: () => ({ ...DEFAULTS, provider: provider.id }), ...opts.orc });
  const s = sessions.create(); sessions.save(s);
  return { bus, events, sessions, orc, s };
}
const TOOLS_ON = { route: () => ({ tier: 'deep', think: false, tools: true }) };

// a provider whose first call blocks until released: "a turn that is running"
function blocking(reply = 'first done') {
  let release;
  const gate = new Promise(r => { release = r; });
  const fp = createFakeProvider([say(reply), say('second done'), say('third done'), say('fourth done')]);
  const chat = fp.chat;
  let n = 0;
  fp.chat = async function* (req) {
    const mine = n++;
    if (mine === 0) await new Promise((res, rej) => { gate.then(res); req.signal?.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true }); });
    yield* chat.call(fp, req);
  };
  return { fp, release, started: () => n };
}

test('a request that arrives while another session\'s turn runs waits and then runs, in order; busy is true meanwhile', async () => {
  const { fp, release, started } = blocking();
  const { orc, sessions, s, events } = setup(fp);
  const other = sessions.create(); sessions.save(other);
  const first = orc.send(s.id, 'one');
  await until(() => orc.busy);
  const second = orc.send(other.id, 'two');
  await tick();
  assert.equal(started(), 1, 'the second turn has not started');
  release();
  const [r1, r2] = await Promise.all([first, second]);
  assert.deepEqual([r1.reply, r2.reply], ['first done', 'second done']);
  assert.equal(emitted(events), 'first donesecond done');
  assert.equal(orc.busy, false);
});

test('a Discord message that arrives during a voice turn waits in the lower lane: a text message that came later goes first', async () => {
  const { fp, release } = blocking();
  const { orc, sessions, s, events } = setup(fp);
  const sRemote = sessions.create(); sessions.save(sRemote);
  const sText = sessions.create(); sessions.save(sText);
  const voice = orc.send(s.id, 'voice question', { source: 'voice' });
  await until(() => orc.busy);
  const remote = orc.send(sRemote.id, 'from discord', { source: 'text', speaker: 'remote' });
  const text = orc.send(sText.id, 'typed', { source: 'text' });
  release();
  const [rv, rr, rt] = await Promise.all([voice, remote, text]);
  assert.deepEqual([rv.reply, rt.reply, rr.reply], ['first done', 'second done', 'third done'], 'voice, then desktop text, then remote');
  assert.equal(emitted(events), 'first donesecond donethird done');
});

test('remote: after 60 s of waiting behind a voice turn it gets an answer it can show ("busy, try again in a minute"), not an error', () => onFakeTime(async () => {
  const { fp } = blocking();
  const { orc, sessions, s, events } = setup(fp);
  const sRemote = sessions.create(); sessions.save(sRemote);
  const voice = orc.send(s.id, 'voice question', { source: 'voice', speaker: 'owner' });
  await tick();
  const remote = orc.send(sRemote.id, 'from discord', { source: 'text', speaker: 'remote' });
  await tick();
  test.mock.timers.tick(59000);
  await tick();
  assert.equal(orc.busy, true);
  test.mock.timers.tick(1100);
  const r = await remote;
  assert.deepEqual([r.reply, r.error, r.stopped, r.busy], [BUSY_REPLY, undefined, false, true]);
  assert.equal(sessions.load(sRemote.id).messages.length, 0, 'it never became a turn');
  assert.equal(of(events, 'turn.phase').filter(e => e.source === 'remote').length, 0);
  orc.stop();
  await voice;
}));

test('desktop text waits behind a voice turn up to 30 s, then gets the BUSY error the chat box already handles; voice behind text gets it after 20 s', () => onFakeTime(async () => {
  const { fp } = blocking();
  const { orc, sessions, s } = setup(fp);
  const other = sessions.create(); sessions.save(other);
  const voice = orc.send(s.id, 'voice question', { source: 'voice' });
  await tick();
  const text = orc.send(other.id, 'typed', { source: 'text' }).catch(e => e);
  await tick();
  test.mock.timers.tick(29900);
  await tick();
  assert.equal(orc.busy, true);
  test.mock.timers.tick(200);
  assert.equal((await text).message, 'BUSY');
  orc.stop();
  await voice;
  // and the other way round
  const b = blocking();
  const t2 = setup(b.fp);
  const other2 = t2.sessions.create(); t2.sessions.save(other2);
  const typed = t2.orc.send(t2.s.id, 'typed', { source: 'text' });
  await tick();
  const spoken = t2.orc.send(other2.id, 'spoken', { source: 'voice' }).catch(e => e);
  await tick();
  test.mock.timers.tick(20100);
  assert.equal((await spoken).message, 'BUSY');
  t2.orc.stop();
  await typed;
}));

// ---- supersession (spec §5) ----

test('a follow-up before the first write replaces the running turn: it ends superseded, says nothing, and the new turn sees both messages', async () => {
  const fp = createFakeProvider([[{ type: 'token', text: 'Setting a five' }, { type: 'hang' }], say('Ten minutes it is.')]);
  const { orc, s, events, sessions } = setup(fp);
  const first = orc.send(s.id, 'set a timer for five minutes');
  await until(() => of(events, 'draft').length === 1);
  const second = orc.send(s.id, 'actually make it ten');
  const [r1, r2] = await Promise.all([first, second]);
  assert.deepEqual([r1.superseded, r1.stopped, r1.reply, r1.error], [true, false, '', undefined]);
  assert.equal(r2.reply, 'Ten minutes it is.');
  assert.equal(emitted(events), 'Ten minutes it is.');
  assert.equal(of(events, 'reply').length, 1);
  assert.deepEqual(sessions.load(s.id).messages.map(m => [m.role, m.content]), [['user', 'set a timer for five minutes'], ['user', 'actually make it ten'], ['assistant', 'Ten minutes it is.']], 'the first message stays, the cut-off draft is not saved');
  assert.equal(of(events, 'turn').length, 1, 'only the turn that answered has a turn event');
});

test('the superseded turn\'s machine ends SUPERSEDED', async () => {
  // a fresh copy of the orchestrator whose machines we can see
  const machinePath = require.resolve('../src/core/turn/machine');
  const orcPath = require.resolve('../src/core/orchestrator');
  const real = require(machinePath);
  const original = real.createTurnMachine;
  const made = [];
  real.createTurnMachine = o => { const m = original(o); made.push(m); return m; };
  delete require.cache[orcPath];
  try {
    const module = require(orcPath);
    const fp = createFakeProvider([[{ type: 'token', text: 'Setting' }, { type: 'hang' }], say('ok')]);
    const { orc, s, events } = setup(fp, { module });
    const first = orc.send(s.id, 'set a timer');
    await until(() => of(events, 'draft').length === 1);
    const second = orc.send(s.id, 'make it ten');
    await Promise.all([first, second]);
    assert.deepEqual(made.map(m => m.state), ['SUPERSEDED', 'DONE']);
    assert.ok(made[0].trace().some(x => x.state === 'COMPOSING'));
  } finally {
    real.createTurnMachine = original;
    delete require.cache[orcPath];
  }
});

test('a follow-up while a read-only tool is running also replaces the turn, and the tool is told to stop', async () => {
  let toolSignal = null, started = false;
  const tools = createToolRunner([{ name: 'look', description: 'l', effect: 'read', params: {}, async run(_a, ctx) { started = true; toolSignal = ctx.signal; await new Promise(r => ctx.signal.addEventListener('abort', r, { once: true })); return 'cut'; } }]);
  const fp = createFakeProvider([[{ type: 'tool_call', id: 'l1', name: 'look', args: {} }, { type: 'done' }], say('Fresh answer')]);
  const { orc, s, events } = setup(fp, { tools, orc: TOOLS_ON });
  const first = orc.send(s.id, 'look it up');
  await until(() => started);
  const second = orc.send(s.id, 'no, the other one');
  const [r1, r2] = await Promise.all([first, second]);
  assert.equal(r1.superseded, true);
  assert.equal(toolSignal.aborted, true);
  assert.equal(r2.reply, 'Fresh answer');
  assert.equal(emitted(events), 'Fresh answer');
});

test('after a write tool has started a follow-up never cancels it: it waits, and replies come whole and in order', async () => {
  let release, wrote = 0, started = false;
  const gate = new Promise(r => { release = r; });
  const tools = createToolRunner([{ name: 'set_thing', description: 'w', effect: 'write', params: {}, async run() { started = true; await gate; wrote++; return 'Thing set.'; } }]);
  const fp = createFakeProvider([[{ type: 'tool_call', id: 'w', name: 'set_thing', args: {} }, { type: 'done' }], say('Done: thing set.'), say('And the time is noon.')]);
  const { orc, s, events } = setup(fp, { tools, orc: TOOLS_ON });
  const first = orc.send(s.id, 'set the thing');
  await until(() => started);
  const second = orc.send(s.id, 'and what time is it');
  await tick();
  release();
  const [r1, r2] = await Promise.all([first, second]);
  assert.equal(wrote, 1);
  assert.deepEqual([r1.superseded, r1.reply, r2.reply], [undefined, 'Done: thing set.', 'And the time is noon.']);
  assert.equal(emitted(events), 'Done: thing set.And the time is noon.');
});

test('a tool the runner knows nothing about counts as a write: no supersession once it is asked for', async () => {
  let release;
  const gate = new Promise(r => { release = r; });
  const tools = createToolRunner([{ name: 'undeclared', description: 'u', params: {}, async run() { await gate; return 'ok'; } }]);   // no effect declared: fails closed to write
  const fp = createFakeProvider([[{ type: 'tool_call', id: 'u', name: 'undeclared', args: {} }, { type: 'done' }], say('first'), say('second')]);
  const { orc, s, events } = setup(fp, { tools, orc: TOOLS_ON });
  const first = orc.send(s.id, 'do it');
  await until(() => of(events, 'tool').some(e => e.phase === 'start'));
  const second = orc.send(s.id, 'and again');
  release();
  const [r1, r2] = await Promise.all([first, second]);
  assert.deepEqual([r1.superseded, r1.reply, r2.reply], [undefined, 'first', 'second']);
});

test('a skill that is acting is never cut: a follow-up that lands while it runs waits; a skill that had nothing to do is then superseded', async () => {
  let finishSkill;
  const slow = { first: true };
  const fastPath = text => new Promise(res => {
    if (/timer/.test(text)) { finishSkill = () => res({ reply: 'Timer set.', tool: 'timers', ok: true }); return; }
    if (/maybe/.test(text)) { slow.finish = () => res(null); return; }
    res(null);
  });
  // 1) the skill acts
  const a = setup(createFakeProvider(say('model answer')), { orc: { fastPath } });
  const first = a.orc.send(a.s.id, 'set a timer');
  await until(() => finishSkill);
  const second = a.orc.send(a.s.id, 'and something else');
  await tick();
  finishSkill();
  const [r1, r2] = await Promise.all([first, second]);
  assert.deepEqual([r1.reply, r1.superseded, r2.reply], ['Timer set.', undefined, 'model answer']);
  // 2) the skill declines: the pending follow-up now replaces the turn before the model is asked
  const fp = createFakeProvider(say('answer to both'));
  const b = setup(fp, { orc: { fastPath } });
  const f1 = b.orc.send(b.s.id, 'maybe a skill');
  await until(() => slow.finish);
  const f2 = b.orc.send(b.s.id, 'the real question');
  await tick();
  slow.finish();
  const [q1, q2] = await Promise.all([f1, f2]);
  assert.deepEqual([q1.superseded, q2.reply], [true, 'answer to both']);
  assert.equal(fp.calls.length, 1, 'one model call, for the turn that answered');
});

test('a guest\'s message never replaces the owner\'s running turn; it waits like anyone else', async () => {
  const { fp, release } = blocking();
  const { orc, s } = setup(fp);
  const first = orc.send(s.id, 'owner request');
  await until(() => orc.busy);
  const guest = orc.send(s.id, 'guest says hi', { speaker: 'guest' });
  await tick();
  release();
  const [r1, r2] = await Promise.all([first, guest]);
  assert.deepEqual([r1.superseded, r1.reply, r2.reply], [undefined, 'first done', 'second done']);
});

test('"never mind" while a turn that has not acted is running: the turn is dropped, nothing replaces it, nothing is said', async () => {
  const fp = createFakeProvider([[{ type: 'token', text: 'Working on' }, { type: 'hang' }]]);
  const { orc, s, events, sessions } = setup(fp);
  const first = orc.send(s.id, 'set a timer');
  await until(() => of(events, 'draft').length === 1);
  const cancel = await orc.send(s.id, 'never mind.');
  assert.deepEqual([cancel.reply, cancel.stopped], ['', true]);
  assert.equal((await first).superseded, true);
  assert.equal(emitted(events), '');
  assert.equal(fp.calls.length, 1, 'no new turn');
  assert.deepEqual(sessions.load(s.id).messages.map(m => m.content), ['set a timer']);
  assert.equal(orc.busy, false);
});

test('"never mind" with nothing running is an ordinary message', async () => {
  const fp = createFakeProvider(say('Okay.'));
  const { orc, s } = setup(fp);
  assert.equal((await orc.send(s.id, 'never mind')).reply, 'Okay.');
});

test('stop() ends the running turn only; the ones waiting still run', async () => {
  const { fp } = blocking();
  const { orc, sessions, s } = setup(fp);
  const other = sessions.create(); sessions.save(other);
  const first = orc.send(s.id, 'one');
  await until(() => orc.busy);
  const second = orc.send(other.id, 'two');
  await tick();
  orc.stop();
  const [r1, r2] = await Promise.all([first, second]);
  assert.equal(r1.stopped, true);
  assert.deepEqual([r2.stopped, typeof r2.reply, r2.reply.length > 0], [false, 'string', true]);
});

// ---- the arbiter in the turn ----

test('a turn calls the model in its own lane (voice, text, remote), and a background call yields to it', async () => {
  const arb = createArbiter();
  const lanes = [];
  const fp = createFakeProvider(say('ok'));
  const chat = fp.chat;
  fp.chat = async function* (req) { lanes.push(arb.stats().holder); yield* chat.call(fp, req); };
  const { orc, s, sessions } = setup(fp, { arbiter: arb });
  await orc.send(s.id, 'a', { source: 'voice' });
  await orc.send(s.id, 'b', { source: 'text' });
  await orc.send(s.id, 'c', { source: 'text', speaker: 'remote' });
  await tick();   // the slot is let go when the closed stream's cleanup has run
  assert.deepEqual(lanes, ['voice', 'text', 'remote']);
  assert.equal(arb.stats().holder, null);
  // a background summary is running when the turn starts: it is cut short, the turn runs
  let summaryAborted = false;
  const bg = arb.wrapRegistry({ get: () => fp, add() {}, list: () => [] }).get('x');
  const hog = { id: 'hog', async *chat({ signal }) { await new Promise(r => signal.addEventListener('abort', () => { summaryAborted = true; r(); }, { once: true })); } };
  const summary = (async () => { for await (const _ of arb.wrap(hog).chat({})) { /* never yields */ } })();
  await tick();
  assert.equal(arb.stats().holder, 'background');
  const res = await orc.send(s.id, 'd', { source: 'voice' });
  await summary;
  assert.equal(res.reply, 'ok');
  assert.equal(summaryAborted, true);
  assert.ok(bg);
});

test('without an arbiter a turn behaves as before: the provider is used as it is', async () => {
  const fp = createFakeProvider(say('ok'));
  const { orc, s } = setup(fp);
  assert.equal((await orc.send(s.id, 'hi')).reply, 'ok');
  assert.equal(fp.lane, undefined);
});
