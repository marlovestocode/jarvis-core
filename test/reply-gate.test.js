// Reply gate contract (docs/specs/2026-11-23-gated-reply-pipeline-design.md §6).
// Invariant: nothing the user can see or hear ('token' events, the voice splitter's input) is emitted before the turn's
// composition is committed, and what is emitted is exactly the committed reply.
// G1-G11 all pass now (P0-P2 built: the gate, the validators for voice, the turn queue and supersession).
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
const { createOrchestrator } = require('../src/core/orchestrator');
const { createFakeProvider } = require('./helpers/fake-provider');

function setup(provider) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jc-gate-'));
  const bus = createBus();
  const events = [];
  bus.on('*', ev => events.push(ev));
  const sessions = createSessionStore(dir);
  const providers = createRegistry();
  providers.add(NullProvider);
  providers.add(provider);
  const ran = [];
  const tools = createToolRunner([{ name: 'get_time', description: 't', params: {}, async run(a) { ran.push(a); return 'NOON'; } }]);
  const orc = createOrchestrator({ bus, sessions, providers, tools, getConfig: () => ({ ...DEFAULTS, provider: provider.id }) });
  const s = sessions.create(); sessions.save(s);
  return { bus, events, sessions, orc, s, ran };
}
const of = (events, type) => events.filter(e => e.type === type);
const emitted = events => of(events, 'token').map(e => e.text).join('');
const tick = ms => new Promise(r => setTimeout(r, ms));
// wait for a condition, not for a time (the follow-up must land at a known point of the first turn)
const until = async cond => { for (let i = 0; i < 2000 && !cond(); i++) await new Promise(r => setImmediate(r)); assert.ok(cond(), 'condition not reached'); };

test('G1: text a model writes before a tool call is never emitted', async () => {
  const fp = createFakeProvider([
    [{ type: 'token', text: 'Let me check that for you. ' }, { type: 'tool_call', id: 'c1', name: 'get_time', args: {} }, { type: 'done' }],
    [{ type: 'token', text: 'It is noon.' }, { type: 'done' }],
  ]);
  const { events, orc, s } = setup(fp);
  const res = await orc.send(s.id, 'what time is it', { source: 'text' });
  assert.equal(res.reply, 'It is noon.');
  assert.equal(emitted(events), res.reply, 'only the committed reply reaches the user');
  const lastToolEnd = events.findLastIndex(e => e.type === 'tool' && e.phase === 'end');
  const firstToken = events.findIndex(e => e.type === 'token');
  assert.ok(firstToken > lastToolEnd, 'no token before Execution finished');
});

test('G2: a reply that fails validation is redone without anything being emitted or retracted', async () => {
  const fp = createFakeProvider([
    [{ type: 'token', text: 'I paused the music.' }, { type: 'done' }],                     // a claim no tool backs
    [{ type: 'tool_call', id: 'c1', name: 'get_time', args: {} }, { type: 'done' }],
    [{ type: 'token', text: 'It is noon.' }, { type: 'done' }],
  ]);
  const { events, orc, s } = setup(fp);
  const res = await orc.send(s.id, 'pause the music', { source: 'text' });
  assert.equal(of(events, 'retract').length, 0, 'nothing to retract: the rejected draft was never emitted');
  assert.ok(!emitted(events).includes('paused'));
  assert.equal(emitted(events), res.reply);
});

test('G3: voice turns get the same validation and retry as text (nothing has been spoken yet)', async () => {
  const fp = createFakeProvider([
    [{ type: 'token', text: 'I paused the music.' }, { type: 'done' }],
    [{ type: 'tool_call', id: 'c1', name: 'get_time', args: {} }, { type: 'done' }],
    [{ type: 'token', text: 'It is noon.' }, { type: 'done' }],
  ]);
  const { events, orc, s } = setup(fp);
  const res = await orc.send(s.id, 'pause the music', { source: 'voice' });
  assert.equal(fp.calls.length, 3, 'the unbacked claim was retried on voice too');
  assert.ok(!emitted(events).includes('paused'));
  assert.equal(emitted(events), res.reply);
});

test('G4: stop() during composition emits nothing (a half sentence is never spoken)', async () => {
  const fp = createFakeProvider([{ type: 'token', text: 'The answer is' }, { type: 'hang' }]);
  const { events, orc, s } = setup(fp);
  const p = orc.send(s.id, 'go', { source: 'voice' });
  await tick(30);
  orc.stop();
  const res = await p;
  assert.equal(res.stopped, true);
  assert.equal(of(events, 'token').length, 0);
});

test('G5: a follow-up sent mid-pipeline supersedes the running turn; only one reply, built from both messages, is emitted', async () => {
  const fp = createFakeProvider([
    [{ type: 'token', text: 'Setting a five' }, { type: 'hang' }],   // turn 1 is still composing when the follow-up lands
    [{ type: 'token', text: 'Ten minutes it is.' }, { type: 'done' }],
  ]);
  const { events, orc, s } = setup(fp);
  const first = orc.send(s.id, 'set a timer for five minutes', { source: 'text' });
  await until(() => fp.calls.length === 1 && of(events, 'draft').length === 1);   // turn 1 is mid-composition
  const second = orc.send(s.id, 'actually make it ten', { source: 'text' });   // today: rejects with BUSY
  const [r1, r2] = await Promise.all([first, second]).finally(() => orc.stop());   // stop: a failed run must not leave turn 1 hanging
  assert.equal(r1.superseded, true);
  assert.equal(r2.reply, 'Ten minutes it is.');
  assert.equal(emitted(events), 'Ten minutes it is.', 'turn 1 emitted nothing');
  const seen = fp.calls[1].messages.filter(m => m.role === 'user').map(m => m.content).join('\n');
  assert.match(seen, /five minutes/);
  assert.match(seen, /make it ten/);
});

test('G6: a follow-up that lands after a write tool ran does not cancel it; it waits its turn', async () => {
  let release;
  const gateTool = new Promise(r => { release = r; });
  let toolStarted = false;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jc-gate-'));
  const bus = createBus(); const events = []; bus.on('*', ev => events.push(ev));
  const sessions = createSessionStore(dir);
  const providers = createRegistry(); providers.add(NullProvider);
  const fp = createFakeProvider([
    [{ type: 'tool_call', id: 'w', name: 'set_thing', args: {} }, { type: 'done' }],
    [{ type: 'token', text: 'Done: thing set.' }, { type: 'done' }],
    [{ type: 'token', text: 'And the time is noon.' }, { type: 'done' }],
  ]);
  providers.add(fp);
  const wrote = [];
  const tools = createToolRunner([{ name: 'set_thing', description: 'w', effect: 'write', params: {}, async run() { toolStarted = true; await gateTool; wrote.push(1); return 'Thing set.'; } }]);
  const orc = createOrchestrator({ bus, sessions, providers, tools, getConfig: () => ({ ...DEFAULTS, provider: fp.id }) });
  const s = sessions.create(); sessions.save(s);
  const first = orc.send(s.id, 'set the thing', { source: 'text' });
  await until(() => toolStarted);   // the write is under way
  const second = orc.send(s.id, 'and what time is it', { source: 'text' });
  release();
  const [r1, r2] = await Promise.all([first, second]);
  assert.equal(wrote.length, 1, 'the side effect happened exactly once');
  assert.equal(r1.reply, 'Done: thing set.');
  assert.equal(r2.reply, 'And the time is noon.');
  assert.equal(emitted(events), 'Done: thing set.And the time is noon.', 'replies emitted whole and in order');
});

test('G7: the gate refuses to emit before the turn is COMPOSED, emits once, and a stopped turn can never emit', () => {
  const { createTurnMachine, GateClosedError } = require('../src/core/turn/machine');
  const { createGate } = require('../src/core/turn/gate');
  const bus = createBus(); const events = []; bus.on('*', ev => events.push(ev));
  const m = createTurnMachine({ turnId: 't1' });
  const g = createGate({ bus, machine: m });
  m.to('PERCEIVING'); m.to('PLANNED'); m.to('COMPOSING');
  assert.throws(() => g.emit('too early'), GateClosedError);
  m.to('EXECUTING'); m.to('COMPOSING');   // a failed draft goes back for another round
  assert.throws(() => m.to('PLANNED'), /illegal move/);
  m.to('COMPOSED');
  assert.equal(g.emit('Final.'), 'Final.');
  assert.equal(m.state, 'DONE');
  assert.throws(() => g.emit('again'));
  assert.deepEqual(of(events, 'token').map(e => e.text), ['Final.']);
  assert.deepEqual(of(events, 'reply').map(e => [e.turnId, e.kind, e.chars]), [['t1', 'answer', 6]]);
  const m2 = createTurnMachine({ turnId: 't2' });
  m2.to('COMPOSING'); m2.to('STOPPED');
  assert.throws(() => createGate({ bus, machine: m2 }).emit('late'), GateClosedError);
  assert.throws(() => m2.to('COMPOSED'), /already ended/);
});

test('G8: reply text is put on the bus only by the gate (no other emit of "token" in src/)', () => {
  const root = path.join(__dirname, '..', 'src');
  const hits = [];
  const walk = dir => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'vendor') walk(p); }
    else if (e.name.endsWith('.js') && /emit\(\s*['"]token['"]/.test(fs.readFileSync(p, 'utf8'))) hits.push(path.relative(root, p).split(path.sep).join('/'));
  } };
  walk(root);
  assert.deepEqual(hits, ['core/turn/gate.js']);
});

test('G9: fast-path, clarify and direct-tool replies also leave through the gate, once', async () => {
  const fp = createFakeProvider([[{ type: 'tool_call', id: 'c1', name: 'get_time', args: {} }, { type: 'done' }]]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jc-gate-'));
  const bus = createBus(); const events = []; bus.on('*', ev => events.push(ev));
  const sessions = createSessionStore(dir);
  const providers = createRegistry(); providers.add(NullProvider); providers.add(fp);
  const tools = createToolRunner([{ name: 'get_time', description: 't', params: {}, direct: true, async run() { return 'It is noon.'; } }]);
  const orc = createOrchestrator({ bus, sessions, providers, tools, getConfig: () => ({ ...DEFAULTS, provider: fp.id }), fastPath: async t => (t === 'quick' ? { reply: 'Quick answer.', tool: 'instant', ok: true } : null) });
  const s = sessions.create(); sessions.save(s);
  const a = await orc.send(s.id, 'quick');
  const b = await orc.send(s.id, 'what time is it');
  assert.equal(a.reply, 'Quick answer.');
  assert.equal(b.reply, 'It is noon.');
  assert.deepEqual(of(events, 'token').map(e => e.text), ['Quick answer.', 'It is noon.']);
  assert.equal(of(events, 'reply').length, 2);
});

test('G11: the bridge forwards draft sparks and the reply event without any text', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'core', 'bridge.js'), 'utf8');
  assert.match(src, /reply: \{ kind: oneOf\('answer', 'question', 'decline', 'confirm'\), chars: num \}/);
  assert.doesNotMatch(src, /retract/);
  const chat = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'chat.js'), 'utf8');
  assert.doesNotMatch(chat, /case 'retract'/);
});
