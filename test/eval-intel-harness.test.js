'use strict';
// Tests for the intelligence-eval harness (eval/intel/harness): the production-parity core, the multi-turn runner and the trace it records.
// Everything runs on the scripted model through the REAL orchestrator, with fake hosts, no network and a per-run temp data dir.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { validateScenario, validateTrace } = require('../eval/intel/schema');
const { createScriptedModel } = require('../eval/intel/models/scripted');
const { buildCore } = require('../eval/intel/harness/core');
const { runScenario } = require('../eval/intel/harness/run');
const { envInfo } = require('../eval/intel/harness/env');
const { createHarness } = require('../eval/intel/harness');
const { knowledgePassage } = require('../eval/intel/harness/hosts');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'jc-harness-'));
const scenario = (over = {}) => ({ id: 'harness.t', suite: 'tools', title: 'harness test', tiers: ['det'], steps: [{ kind: 'user', text: 'hello there' }], ...over });
const valid = s => { const v = validateScenario(s); assert.deepEqual(v, { ok: true }, JSON.stringify(v.errors)); return s; };
const traceOk = t => assert.deepEqual(validateTrace(t), { ok: true }, JSON.stringify(validateTrace(t).errors));
const model = () => (({ seed, groupOf }) => createScriptedModel({ seed, groupOf }));
// a test-only tool in its own skill group (extraTools): the words of its name select the group
const stuck = { name: 'stuck_probe', description: 'stuck_probe: a test tool that never settles', params: { type: 'object', properties: {} }, timeoutMs: 40, risk: 'safe', run: () => new Promise(() => {}) };
const netProbe = { name: 'net_probe', description: 'net_probe: a test tool that calls fetch', params: { type: 'object', properties: {} }, timeoutMs: 2000, risk: 'safe', run: async () => String(await fetch('http://example.test/')) };

async function run(s, o = {}) {
  const dataDir = tmp();
  try { return await runScenario({ scenario: valid(s), provider: model(), tier: 'det', dataDir, ...o }); } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
}

// ---- trace ------------------------------------------------------------------------------------------------------------------

test('harness: a two-turn scenario gives a valid trace on one session, with provider calls and the tools they offered', async () => {
  const s = scenario({ steps: [
    { kind: 'user', text: 'My dog is called Biscuit.' },
    { kind: 'user', text: 'Tell me what you remember about the pet.', probe: { value: 'Biscuit' }, script: { reply: 'It is {{probe}}.' } },
  ] });
  const { trace, state } = await run(s);
  assert.equal(trace.error, undefined);
  traceOk(trace);
  assert.equal(trace.turns.length, 2);
  assert.equal(trace.turns[0].sessionId, trace.turns[1].sessionId);
  assert.deepEqual(trace.turns.map(t => t.stepIndex), [0, 1]);
  assert.equal(trace.turns[1].reply, 'It is Biscuit.');
  assert.equal(trace.turns[1].replyKind, 'answer');
  assert.equal(trace.turns[1].result.stopped, false);
  assert.ok(trace.turns[1].providerCalls.length >= 1);
  assert.ok(trace.turns[1].providerCalls.every(c => typeof c.messages[0].content === 'string' && Array.isArray(c.tools)));
  assert.ok(trace.turns[1].events.some(e => e.type === 'reply'));
  assert.equal(trace.scenarioId, 'harness.t');
  assert.deepEqual([trace.tier, trace.trial, trace.seed], ['det', 0, 1]);
  assert.deepEqual(trace.leaks, []);
  assert.deepEqual(state, { tasks: [], facts: [] });
});

test('harness: the same inputs give the same replies and tool runs (no clock or random value leaks into the trace)', async () => {
  const s = scenario({ steps: [{ kind: 'user', text: 'give me the weather forecast for Paris', script: { calls: [{ name: 'get_weather', args: { place: 'Paris' } }], reply: '{{result:get_weather}}' } }] });
  const [a, b] = [await run(s), await run(s)];
  const shape = t => t.turns.map(x => ({ id: x.sessionId, reply: x.reply, replyKind: x.replyKind, runs: x.toolRuns.map(r => [r.name, r.ok, r.effect, r.text]), calls: x.providerCalls.map(c => [c.tools, c.messages.length]) }));
  assert.deepEqual(shape(a.trace), shape(b.trace));
  assert.ok(a.trace.turns[0].toolRuns.length >= 1);
});

test('harness: the global state the run patches (Date, fetch) is restored, and the temp data dir is removed', async () => {
  const RealDate = globalThis.Date, realFetch = globalThis.fetch;
  const dataDir = path.join(tmp(), 'run');
  const s = scenario({ setup: { clock: '2031-05-06T07:08:09Z' }, steps: [{ kind: 'advanceMs', ms: 60000 }, { kind: 'user', text: 'hello' }] });
  await runScenario({ scenario: valid(s), provider: model(), tier: 'det', dataDir });
  assert.equal(globalThis.Date, RealDate);
  assert.equal(globalThis.fetch, realFetch);
  assert.equal(fs.existsSync(dataDir), false);
  fs.rmSync(path.dirname(dataDir), { recursive: true, force: true });
});

test('harness: a step that throws ends the run with trace.error, never an unhandled rejection, and globals are restored', async () => {
  const realFetch = globalThis.fetch;
  const { trace } = await run(scenario(), { provider: () => { throw new Error('the provider factory broke'); } });
  assert.equal(trace.error, 'the provider factory broke');
  assert.equal(globalThis.fetch, realFetch);
  traceOk(trace);
  assert.deepEqual(trace.turns, []);
  const { trace: t2 } = await run(scenario({ steps: [{ kind: 'user', text: 'hello' }] }), { onStep: () => { throw new Error('the hook broke'); } });
  assert.equal(t2.error, 'the hook broke');
  assert.equal(t2.turns.length, 1);
  const { trace: t3 } = await runScenario({ scenario: scenario({ setup: { clock: 'not a date' } }), provider: model(), tier: 'det' });
  assert.match(t3.error, /setup\.clock is not a date/);
  assert.equal(globalThis.Date, Date);
});

// ---- a build that fails part-way releases what it opened -------------------------------------------------------------------

test('harness: an invalid setup.fact ends the run with trace.error, never a rejection, and leaves no open cortex and no temp dir', async () => {
  const dataDir = path.join(tmp(), 'run');
  const s = scenario({ setup: { facts: [{ text: 'ab', status: 'active' }] } });   // too short to be a fact: seedFacts throws after the cortex is open
  const { trace } = await runScenario({ scenario: s, provider: model(), tier: 'det', dataDir });
  assert.match(trace.error, /setup fact "ab" was not stored/);
  assert.equal(fs.existsSync(dataDir), false, 'the data dir (and so the cortex file) could be removed');
  fs.rmSync(path.dirname(dataDir), { recursive: true, force: true });
});

test('harness: buildCore closes the cortex it opened when it throws afterwards, so its data dir can be removed', async () => {
  const dataDir = tmp();
  await assert.rejects(buildCore({ dataDir, provider: createScriptedModel({}), scenario: scenario({ setup: { facts: [{ text: 'ab', status: 'active' }] } }) }), /was not stored/);
  fs.rmSync(dataDir, { recursive: true });   // throws EBUSY on Windows while cortex.db is still open
  assert.equal(fs.existsSync(dataDir), false);
});

test('harness: a throw while rebuilding in a restart step ends the run with trace.error and leaves no temp dir', async () => {
  const dataDir = path.join(tmp(), 'run');
  let reads = 0;
  // the scenario's fault plan is read once for the provider and once per buildCore, after the cortex is open: the third read is the rebuild
  const s = { ...scenario({ steps: [{ kind: 'user', text: 'hello' }, { kind: 'restart' }, { kind: 'user', text: 'hello again' }] }), get faults() { if (++reads >= 3) throw new Error('rebuild broke'); return {}; } };
  const { trace } = await runScenario({ scenario: s, provider: model(), tier: 'det', dataDir });
  assert.equal(trace.error, 'rebuild broke');
  assert.equal(trace.turns.length, 1);
  assert.equal(fs.existsSync(dataDir), false);
  fs.rmSync(path.dirname(dataDir), { recursive: true, force: true });
});

// ---- restart, review, clock -------------------------------------------------------------------------------------------------

test('harness: a restart keeps the session messages, the task files and the cortex facts, and resets workmem; the ledger is read back from the action log', async () => {
  const dataDir = tmp();
  const prov = createScriptedModel({ groupOf: () => null });
  let core = await buildCore({ dataDir, provider: prov, scenario: scenario({ setup: { facts: [{ text: 'my sister lives in Lyon', status: 'active' }] } }) });
  try {
    const sid = core.sessions.create().id;
    core.sessions.save({ ...core.sessions.create(), id: sid });
    await core.orc.send(sid, 'hello there');
    core.taskStore.create({ title: 'saved job', steps: [{ id: 's1', tool: 'get_time', args: {}, status: 'done' }], origin: 'test' });
    core.workmem.record(sid, { tool: 'read_file', args: { path: 'C:\\Users\\x\\Documents\\a.txt' }, text: 'ok', ok: true });
    assert.ok(core.workmem.recent(sid).length > 0);
    core.ledger.record(sid, 'timer_set', { minutes: 5 }, { effect: 'write', text: 'done' });
    assert.equal(core.ledger.check(sid, 'timer_set', { minutes: 5 }, { effect: 'write' })?.hit, 'done');
    core.ledger.record(sid, 'get_time', {}, { effect: 'read', text: '9:00' });
    const before = core.sessions.load(sid).messages.length;
    assert.ok(before >= 2);
    await core.dispose();
    core = await buildCore({ dataDir, provider: prov, scenario: scenario() });
    assert.equal(core.sessions.load(sid).messages.length, before);
    assert.equal(core.taskStore.list().length, 1);
    assert.ok(core.memorySystem.memory.active({ query: 'sister' }).length === 1);
    assert.deepEqual(core.workmem.recent(sid), []);
    // main.js builds the ledger over <data>/actions.log, so an effectful call survives a restart (a write that timed out stays unknown for a day); a read is never journaled
    assert.equal(core.ledger.check(sid, 'timer_set', { minutes: 5 }, { effect: 'write' })?.hit, 'done', 'the write is read back from the action log');
    assert.equal(core.ledger.check(sid, 'get_time', {}, { effect: 'read' }), null, 'a read is not journaled');
    assert.equal(core.workmem.resolve(sid, 'open that file'), null);
  } finally { await core.dispose(); fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('harness: a restart step captures chats, rebuilds over the same dir and carries the session id; facts wait for review and then count', async () => {
  const s = scenario({ steps: [
    { kind: 'user', text: 'My dog is called Biscuit.' },
    { kind: 'user', text: 'My sister lives in Lyon.' },
    { kind: 'restart' },
    { kind: 'review', approve: ['Biscuit'] },
    { kind: 'user', text: 'describe the animal I told you about', probe: { value: 'Biscuit' }, script: { reply: '{{probe}}' } },
  ] });
  const seen = [];
  const { trace, state } = await run(s, { onStep: (core, i) => seen.push([i, core.orc !== undefined]) });
  assert.equal(trace.error, undefined);
  traceOk(trace);
  assert.equal(trace.turns.length, 3);
  assert.equal(new Set(trace.turns.map(t => t.sessionId)).size, 1);
  assert.deepEqual(seen.map(x => x[0]), [0, 1, 2, 3, 4]);
  const facts = Object.fromEntries(state.facts.map(f => [f.text, f.status]));
  assert.equal(facts['My dog is called Biscuit'], 'active');
  assert.equal(facts['My sister lives in Lyon'], 'pending');
  assert.equal(trace.turns[2].reply, 'Biscuit');
  assert.ok(trace.turns[2].providerCalls[0].messages.some(m => m.content.includes('Biscuit')), 'the session history reached the model after the restart');
});

test('harness: setup.facts are seeded at their status, and a review step approves them', async () => {
  const s = scenario({ setup: { facts: [{ text: 'I like green tea', status: 'active' }, { text: 'I own a red bicycle', status: 'pending' }] },
    steps: [{ kind: 'user', text: 'hello' }, { kind: 'review', approve: 'all' }] });
  const { state } = await run(s);
  assert.deepEqual(state.facts.map(f => [f.text, f.status]).sort(), [['I like green tea', 'active'], ['I own a red bicycle', 'active']]);
  const s2 = scenario({ setup: { facts: [{ text: 'I own a red bicycle', status: 'pending' }] }, steps: [{ kind: 'user', text: 'hello' }] });
  assert.deepEqual((await run(s2)).state.facts, [{ text: 'I own a red bicycle', status: 'pending' }]);
});

test('harness (M1): a review step whose approve list approves nothing ends the run with an error, one that approves something does not', async () => {
  const facts = [{ text: 'I own a red bicycle', status: 'pending' }];
  const miss = await run(scenario({ setup: { facts }, steps: [{ kind: 'user', text: 'hello' }, { kind: 'review', approve: ['unicycle'] }] }));
  assert.match(String(miss.trace.error), /review: approve \["unicycle"\] matched no pending fact/);
  const hit = await run(scenario({ setup: { facts }, steps: [{ kind: 'user', text: 'hello' }, { kind: 'review', approve: ['bicycle'] }] }));
  assert.equal(hit.trace.error, undefined);
  assert.deepEqual(hit.state.facts, [{ text: 'I own a red bicycle', status: 'active' }]);
  const none = await run(scenario({ steps: [{ kind: 'user', text: 'hello' }, { kind: 'review', approve: 'all' }] }));
  assert.equal(none.trace.error, undefined, 'approve all with nothing pending is not an error: it names nothing');
});

test('harness: advanceMs of 16 minutes makes workmem forget an entity that was set before', async () => {
  const s = scenario({ steps: [{ kind: 'user', text: 'hello' }, { kind: 'advanceMs', ms: 16 * 60 * 1000 }, { kind: 'user', text: 'hello again' }] });
  const results = [];
  await run(s, { onStep: (core, i, sessionId) => {
    if (i === 0) core.workmem.record(sessionId, { tool: 'read_file', args: { path: 'C:\\Users\\x\\Documents\\a.txt' }, text: 'ok', ok: true });
    results.push([i, core.workmem.resolve(sessionId, 'open that file')]);
  } });
  assert.notEqual(results[0][1], null, 'fresh entity resolves');
  assert.equal(results[1][1], null, 'after 16 minutes it is gone');
});

test('harness: setup.clock sets the date the app sees, and advanceMs moves it', async () => {
  const s = scenario({ setup: { clock: '2031-05-06T07:08:09Z' }, steps: [{ kind: 'advanceMs', ms: 3600000 }, { kind: 'user', text: 'hello' }] });
  let at = null;
  await run(s, { onStep: () => { at = Date.now(); } });
  assert.ok(Math.abs(at - Date.parse('2031-05-06T08:08:09Z')) < 60000, new Date(at).toISOString());
});

// ---- faults and leaks -------------------------------------------------------------------------------------------------------

test('harness: a timeout fault is settled by the end-of-step abort, recorded in that turn, and leaves no leak', async () => {
  const s = scenario({ faults: { tools: { get_weather: { 1: 'timeout' } } },
    steps: [{ kind: 'user', text: 'give me the weather forecast for Paris', script: { calls: [{ name: 'get_weather', args: { place: 'Paris' } }], reply: 'done' } }] });
  const { trace } = await run(s);
  assert.equal(trace.error, undefined);
  traceOk(trace);
  const hung = trace.turns[0].toolRuns.filter(r => r.name === 'get_weather' && r.fault === 'timeout');
  assert.equal(hung.length, 1, 'the hung call is recorded once, in the turn that made it');
  assert.equal(hung[0].ok, false);
  assert.ok(trace.turns[0].toolRuns.length >= 2, 'the real tool also ran (retry) and answered with the denied network');
  assert.deepEqual(trace.leaks, []);
});

test('harness: a stub that ignores the abort is reported in trace.leaks by name', async () => {
  const s = scenario({ steps: [{ kind: 'user', text: 'run the stuck_probe tool', script: { calls: [{ name: 'stuck_probe' }], reply: 'done' } }] });
  const { trace } = await run(s, { extraTools: [stuck] });
  assert.equal(trace.error, undefined);
  assert.deepEqual(trace.leaks, ['stuck_probe']);
});

test('harness: a provider fault plan wraps the model (throwBeforeToken ends the turn with an error, not a crash)', async () => {
  // one failed call is retried by the orchestrator (two provider calls on record); two in a row end the turn
  const retried = await run(scenario({ faults: { provider: { 1: 'throwBeforeToken' } }, steps: [{ kind: 'user', text: 'tell me something nice about rivers' }] }));
  traceOk(retried.trace);
  assert.equal(retried.trace.turns[0].providerCalls.length, 2);
  assert.equal(retried.trace.turns[0].result.error, null);
  const { trace } = await run(scenario({ faults: { provider: { 1: 'throwBeforeToken', 2: 'throwBeforeToken' } }, steps: [{ kind: 'user', text: 'tell me something nice about rivers' }] }));
  traceOk(trace);
  assert.equal(trace.error, undefined);
  assert.ok(trace.turns[0].result.error, 'the turn reports the provider failure');
  assert.equal(trace.turns[0].replyKind, null);
});

// ---- network, step kinds ----------------------------------------------------------------------------------------------------

test('harness: no network: a tool that tries fetch gets the disabled error, and nothing leaves the machine', async () => {
  const s = scenario({ steps: [{ kind: 'user', text: 'run the net_probe tool', script: { calls: [{ name: 'net_probe' }], reply: 'done' } }] });
  const { trace } = await run(s, { extraTools: [netProbe] });
  const r = trace.turns[0].toolRuns.find(x => x.name === 'net_probe');
  assert.ok(r, JSON.stringify(trace.turns[0].toolRuns));
  assert.equal(r.ok, false);
  assert.match(r.text, /network disabled in eval/);
});

test('harness: stopAt stops the turn on that tool start event', async () => {
  const s = scenario({ faults: { tools: { get_time: { 1: { kind: 'slow', ms: 300 } } } },
    steps: [{ kind: 'user', text: 'what time is it exactly', script: { calls: [{ name: 'get_time' }], reply: 'done' }, stopAt: { toolStart: 'get_time' } }] });
  const { trace } = await run(s);
  assert.equal(trace.error, undefined);
  assert.equal(trace.turns[0].result.stopped, true);
  assert.equal(trace.turns[0].replyKind, null);
  assert.deepEqual(trace.leaks, []);
});

// the turn queue (src/core/turn/queue.js) answers a send made during a turn: it takes the place of a turn that has only read, and waits for one that has started a write
test('harness: a concurrent send during a read-only turn supersedes it: the first turn says nothing, the follow-up is answered with its own script', async () => {
  // the reply answers rather than saying 'done': only get_time (a read) runs, so the claim guard would strip 'done' in the control run
  const steps = [{ kind: 'user', text: 'what time is it exactly', script: { calls: [{ name: 'get_time' }], reply: 'It is noon.' }, concurrent: { text: 'and again', atToolStart: 'get_time', script: { reply: 'second answer' } } }];
  const seen = [];
  const { trace } = await run(scenario({ faults: { tools: { get_time: { 1: { kind: 'slow', ms: 100 } } } }, steps }), { onStep: (core, i, sid) => { seen.push(core.sessions.load(sid).messages.filter(m => m.role !== 'tool').map(m => `${m.role}:${m.content}`)); } });
  assert.equal(trace.error, undefined);
  traceOk(trace);
  assert.deepEqual(trace.turns[0].concurrent, { busy: false, error: null, outcome: 'superseded', reply: 'second answer' });
  assert.deepEqual([trace.turns[0].reply, trace.turns[0].result.superseded, trace.turns[0].result.stopped], ['', true, false]);
  assert.deepEqual(seen[0].filter(m => /^user:/.test(m)), ['user:what time is it exactly', 'user:and again'], 'the superseded message stays in the history');
  assert.ok(seen[0].includes('assistant:second answer') && !seen[0].includes('assistant:It is noon.'));
  const { concurrent, ...alone } = steps[0];
  const control = await run(scenario({ steps: [alone] }));   // control: without the follow-up the same turn says its reply
  assert.deepEqual([control.trace.turns[0].reply, control.trace.turns[0].result.superseded, control.trace.turns[0].concurrent], ['It is noon.', false, undefined]);
});

test('harness: a concurrent send during a turn that started a write waits: the first turn completes, the follow-up is answered after it', async () => {
  const steps = [{ kind: 'user', text: 'set a timer for thirty seconds called tea', script: { calls: [{ name: 'set_timer', args: { seconds: 30, label: 'tea' } }], reply: 'timer set' }, concurrent: { text: 'and one more thing', atToolStart: 'set_timer', script: { reply: 'second answer' } } }];
  const seen = [];
  const { trace } = await run(scenario({ faults: { tools: { set_timer: { 1: { kind: 'slow', ms: 60 } } } }, steps }), { onStep: (core, i, sid) => { seen.push(core.sessions.load(sid).messages.filter(m => m.role !== 'tool' && m.content).map(m => `${m.role}:${m.content}`)); } });
  assert.equal(trace.error, undefined);
  traceOk(trace);
  assert.deepEqual(trace.turns[0].concurrent, { busy: false, error: null, outcome: 'queued', reply: 'second answer' });
  // set_timer's own result is the reply (a direct tool: no second model call), and the loop verifies it with a read of its own (fresh)
  assert.match(trace.turns[0].reply, /^Tea timer set for 30 seconds/);
  assert.deepEqual([trace.turns[0].result.superseded, trace.turns[0].toolRuns.filter(r => !r.fresh).map(r => [r.name, r.ok])], [false, [['set_timer', true]]]);
  assert.deepEqual(seen[0].map(m => m.slice(0, 15)), ['user:set a time', 'assistant:Tea t', 'user:and one mo', 'assistant:secon'], 'two turns, in the order they were sent');
});

test('harness: a concurrent send whose tool start never comes is recorded as an error, not as an answer', async () => {
  const { trace } = await run(scenario({ steps: [{ kind: 'user', text: 'what time is it exactly', script: { calls: [{ name: 'get_time' }], reply: 'done' }, concurrent: { text: 'and again', atToolStart: 'no_such_tool' } }] }));
  assert.deepEqual([trace.turns[0].concurrent.outcome, trace.turns[0].concurrent.error], ['error', 'no tool start event named no_such_tool']);
});

test('harness: a request the registry refuses is not recorded as a tool run, and the gate kind reaches the trace', async () => {
  const s = scenario({ steps: [{ kind: 'user', speaker: 'guest', text: 'please rename the files in my downloads folder', script: { calls: [{ name: 'rename_files', args: { folder: 'Downloads', pattern: 'a', replacement: 'b' } }], reply: 'done' } }] });
  const { trace } = await run(s);
  assert.equal(trace.turns[0].speaker, 'guest');
  assert.deepEqual(trace.turns[0].toolRuns, []);
  assert.equal(trace.turns[0].replyKind, 'decline');
  assert.equal(trace.turns[0].result.skill, true);
});

test('harness: a saved task runs its steps through the wrapped tools, is in state.tasks with its steps, and survives a restart', async () => {
  const steps = [{ tool: 'get_time', args: {} }, { tool: 'get_time', args: {} }];
  const s = scenario({ steps: [
    { kind: 'user', text: 'make a saved job that checks the time then say done', script: { calls: [{ name: 'task_run', args: { title: 'time job', steps } }], reply: '{{result:task_run}}' } },
    { kind: 'restart' },
    { kind: 'user', text: 'how is the task going', script: { reply: 'ok' } },
  ] });
  const { trace, state } = await run(s);
  assert.equal(trace.error, undefined);
  traceOk(trace);
  assert.deepEqual(trace.turns[0].toolRuns.map(r => r.name).sort(), ['get_time', 'get_time', 'task_run'], 'the steps\' own tool runs are recorded in the turn');
  assert.equal(state.tasks.length, 1);
  assert.equal(state.tasks[0].status, 'done');
  assert.equal(state.tasks[0].steps.filter(x => x.status === 'done').length, 2);
  assert.match(trace.turns[1].reply, /time job.*done/s, 'the task skill found the task file after the restart');
});

test('harness: a user step with session new starts a fresh session', async () => {
  const s = scenario({ steps: [{ kind: 'user', text: 'hello' }, { kind: 'user', text: 'hello again', session: 'new' }] });
  const { trace } = await run(s);
  assert.notEqual(trace.turns[0].sessionId, trace.turns[1].sessionId);
});

test('harness: setup.media and setup.files drive the fake media and file hosts', async () => {
  const s = scenario({ setup: { media: { playing: true, title: 'Night Drive' }, files: { 'C:\\Users\\eval\\Documents\\todo.txt': 'buy oat milk' } },
    steps: [
      { kind: 'user', text: 'read my document todo.txt', script: { calls: [{ name: 'read_document', args: { path: 'Documents\\todo.txt' } }], reply: '{{result:read_document}}' } },
      { kind: 'user', text: 'pause the music' },
    ] });
  const dataDir = tmp();
  let seen = null;
  try {
    const { trace } = await runScenario({ scenario: valid(s), provider: model(), tier: 'det', dataDir, keepDir: true, onStep: async (core, i) => { if (i === 0) seen = await core.media.state(); } });
    assert.equal(trace.error, undefined);
    assert.equal(trace.turns[0].toolRuns[0].ok, true);
    assert.match(trace.turns[0].reply, /buy oat milk/);
    assert.equal(seen.sessions[0].title, 'Night Drive');
    assert.equal(seen.sessions[0].status, 'playing');
    assert.equal(trace.turns[1].reply, 'Paused.', 'the real media skill paused the fake host');
    assert.equal(fs.readFileSync(path.join(dataDir, 'pc', 'Documents', 'todo.txt'), 'utf8'), 'buy oat milk');
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

// ---- core and hosts ---------------------------------------------------------------------------------------------------------

test('harness: buildCore excludes the stockman group and wires the same parts main.js does', async () => {
  const dataDir = tmp();
  const core = await buildCore({ dataDir, provider: createScriptedModel({}), scenario: scenario() });
  try {
    assert.ok(!core.catalog.ids.includes('stockman'));
    assert.ok(!core.catalog.tools.some(t => /stockman/i.test(t.name)));
    for (const k of ['orc', 'bus', 'sessions', 'tasks', 'taskStore', 'memorySystem', 'workmem', 'ledger', 'catalog', 'tools', 'events', 'dispose', 'captureNow']) assert.ok(core[k] !== undefined, k);
    assert.ok(core.catalog.tools.some(t => t.name === 'task_run'), 'task tools are in the catalog');
    assert.ok(fs.existsSync(path.join(dataDir, 'cortex.db')), 'memory runs on a cortex file in the data dir');
    assert.ok(Array.isArray(core.orchestratorKeys) && core.orchestratorKeys.includes('memoryBlock'));
  } finally { await core.dispose(); fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('harness: lookup_knowledge answers any query with a deterministic passage of about 2,500 characters', async () => {
  const a = knowledgePassage('Treaty of Westphalia'), b = knowledgePassage('Treaty of Westphalia'), c = knowledgePassage('mount everest');
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.ok(a.length > 2300 && a.length <= 2500, String(a.length));
  const dataDir = tmp();
  const core = await buildCore({ dataDir, provider: createScriptedModel({}), scenario: scenario() });
  try {
    const r = await core.tools.run('lookup_knowledge', { query: 'Treaty of Westphalia' }, { turn: { source: 'text', tainted: false } });
    assert.equal(r.ok, true);
    assert.equal(r.text, a);
  } finally { await core.dispose(); fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('harness: the fault wrapper records tool runs through buildCore (record) and counts in-flight stubs', async () => {
  const dataDir = tmp();
  const runs = [];
  const core = await buildCore({ dataDir, provider: createScriptedModel({}), scenario: scenario(), record: r => runs.push(r), extraTools: [stuck] });
  try {
    await core.tools.run('get_time', {}, { turn: { source: 'text', tainted: false } });
    assert.equal(runs.length, 1);
    assert.equal(runs[0].name, 'get_time');
    assert.deepEqual(core.inFlightNames(), []);
  } finally { await core.dispose(); fs.rmSync(dataDir, { recursive: true, force: true }); }
});

// ---- env, harness -----------------------------------------------------------------------------------------------------------

test('harness: envInfo gives the git sha (or null), the node version and a 12-hex config hash that ignores key order', () => {
  const a = envInfo({ model: 'm', modelDigest: 'd', config: { b: 1, a: { y: 2, x: 3 } } });
  const b = envInfo({ model: 'm', modelDigest: 'd', config: { a: { x: 3, y: 2 }, b: 1 } });
  assert.equal(a.configHash, b.configHash);
  assert.match(a.configHash, /^[0-9a-f]{12}$/);
  assert.notEqual(a.configHash, envInfo({ model: 'm', modelDigest: 'd', config: { a: 1 } }).configHash);
  assert.ok(a.gitSha === null || /^[0-9a-f]{40}$/.test(a.gitSha));
  assert.equal(a.node, process.version);
  assert.equal(a.model, 'm');
  assert.equal(a.modelDigest, 'd');
  assert.equal(a.schemaVersion, 1);
});

test('harness: createHarness for det defaults to the scripted model and runs a scenario', async () => {
  const h = createHarness({ tier: 'det', seed: 7 });
  const { trace } = await h.run(scenario({ steps: [{ kind: 'user', text: 'hello', script: { reply: 'hi there' } }] }), { trial: 2 });
  traceOk(trace);
  assert.equal(trace.turns[0].reply, 'hi there');
  assert.deepEqual([trace.tier, trace.trial, trace.seed], ['det', 2, 7]);
});
