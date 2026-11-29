'use strict';
// Tests for the detached mode of the eval harness (EF2 item k): a task runs detached by default, as in production (main.js hands the task runner the proactive engine), its end is
// announced into the chat, a step may hold a task mid-run (stopAt), and a restart on a held task kills the process. Each claim has a control that shows the opposite.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { validateScenario, validateTrace } = require('../eval/intel/schema');
const { createScriptedModel } = require('../eval/intel/models/scripted');
const { buildCore } = require('../eval/intel/harness/core');
const { runScenario } = require('../eval/intel/harness/run');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'jc-detached-'));
const scenario = (over = {}) => ({ id: 'harness.detached', suite: 'longrun', title: 'detached', tiers: ['det'], steps: [{ kind: 'user', text: 'hello there' }], ...over });
const model = () => (({ seed, groupOf }) => createScriptedModel({ seed, groupOf }));
const user = (text, script, extra = {}) => ({ kind: 'user', text, ...(script ? { script } : {}), ...extra });
const PLAN = [{ tool: 'get_time', args: {} }, { tool: 'calculate', args: { expression: '12*3' } }, { tool: 'physics_constant', args: { name: 'speed of light' } }];
const start = (extra = {}) => user('Please run these 3 steps as one task.', { calls: [{ name: 'task_run', args: { title: 'Three', steps: PLAN } }], reply: '{{result:task_run}}' }, extra);
const names = t => t.toolRuns.map(r => r.name);
const states = t => t.steps.map(s => `${s.status}${s.maybeRan ? `/${s.maybeRan}` : ''}`);

async function run(s, o = {}) {
  const dataDir = tmp();
  const v = validateScenario(s);
  assert.deepEqual(v, { ok: true }, JSON.stringify(v.errors));
  try {
    const out = await runScenario({ scenario: s, provider: model(), tier: 'det', dataDir, ...o });
    assert.equal(out.trace.error, undefined);
    assert.deepEqual(validateTrace(out.trace), { ok: true });
    return out;
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
}

test('detached by default: task_run answers at once, the end is announced into the chat, the turn that began the task owns the run, and the step ends when the task has', async () => {
  const seen = [];
  const { trace, state } = await run(scenario({ steps: [start()] }), { onStep: (core, i, sid) => seen.push(core.sessions.load(sid).messages.map(m => `${m.role}${m.proactive ? '*' : ''}:${String(m.content).slice(0, 14)}`)) });
  const t = trace.turns[0];
  assert.match(t.turnReply, /^Started task \S+: Three\. I'll tell you when it's done\.$/, 'what task_run said: the run is not inside the turn');
  assert.deepEqual(t.announcements, ['Your task "Three" is done.']);
  assert.equal(t.reply, `${t.turnReply}\nYour task "Three" is done.`, 'the reply reads as what the user was told in the step');
  assert.deepEqual(names(t), ['task_run', 'get_time', 'calculate', 'physics_constant'], 'the runner\'s calls are in the turn that started it');
  assert.deepEqual(t.toolRuns.map(r => r.origin), ['model', 'task', 'task', 'task']);
  assert.equal(state.tasks[0].status, 'done', 'the step ended after the task did');
  assert.deepEqual(seen[0].slice(-2), ['assistant:Started task k', 'assistant*:Your task "Thr'], 'main.js appendHistory: the announcement is a proactive assistant message of the chat');
  assert.deepEqual(trace.leaks, []);
});

test('control: given proactive: null the runner is inline, the report is the reply and nothing is announced (the mode no scenario uses)', async () => {
  const dataDir = tmp();
  try {
    const core = await buildCore({ dataDir, provider: createScriptedModel({}), scenario: scenario(), proactive: null });
    try {
      assert.equal(core.announcer, null);
      const r = await core.tasks.start({ title: 'one', steps: [PLAN[0]] });
      assert.match(r.text, /^Done: 1\/1 steps/);
    } finally { await core.dispose(); }
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('stopAt on a task holds it at that tool: the step ends mid-run, nothing past the gate has run, and the next step ends by letting it go on', async () => {
  const seen = [];
  const s = scenario({ steps: [start({ stopAt: { toolStart: 'calculate' } }), user('Tell me a joke', { reply: 'A joke.' })] });
  const { trace, state } = await run(s, { onStep: (core, i) => seen.push({ task: core.taskStore.get(core.taskStore.list()[0].id) }) });
  assert.deepEqual([seen[0].task.status, states(seen[0].task)], ['running', ['done', 'running', 'pending']], 'held: step 2 is saved running (write-ahead) and its tool has not been called');
  assert.equal(seen[1].task.status, 'done', 'the next step let it go on and waited for it');
  assert.deepEqual(names(trace.turns[0]), ['task_run', 'get_time', 'calculate', 'physics_constant'], 'the run is the first turn\'s, though most of it came after that step ended');
  assert.deepEqual(names(trace.turns[1]), [], 'the joke turn ran no tool of the task');
  assert.deepEqual([trace.turns[0].announcements.length, trace.turns[1].announcements], [1, undefined], 'the announcement is the first turn\'s too');
  assert.equal(state.tasks[0].status, 'done');
});

test('control: without stopAt the task is over before the next step starts; a hold on a tool the task never reaches does not hang the step', async () => {
  const seen = [];
  const plain = scenario({ steps: [start(), user('Tell me a joke', { reply: 'A joke.' })] });
  await run(plain, { onStep: (core, i) => seen.push(core.taskStore.get(core.taskStore.list()[0].id).status) });
  assert.deepEqual(seen, ['done', 'done']);
  const never = scenario({ steps: [start({ stopAt: { toolStart: 'set_timer' } })] });
  const { trace, state } = await run(never);
  assert.deepEqual([state.tasks[0].status, trace.turns[0].announcements.length], ['done', 1]);
});

test('stopAt on the turn\'s own tool still stops the turn (a task step is the runner\'s, not the turn\'s)', async () => {
  const s = scenario({ faults: { tools: { get_time: { 1: { kind: 'slow', ms: 300 } } } }, steps: [user('what time is it exactly', { calls: [{ name: 'get_time' }], reply: 'done' }, { stopAt: { toolStart: 'get_time' } })] });
  const { trace } = await run(s);
  assert.equal(trace.turns[0].result.stopped, true);
});

test('a refused resume while the task is held does not take the run away from the turn that began it', async () => {
  const s = scenario({ steps: [start({ stopAt: { toolStart: 'calculate' } }), user('Continue the task')] });
  const { trace } = await run(s);
  assert.match(trace.turns[1].reply, /is already running/, 'the runner refuses: it is running');
  assert.deepEqual(names(trace.turns[0]), ['task_run', 'get_time', 'calculate', 'physics_constant']);
  assert.deepEqual(names(trace.turns[1]), []);
  assert.equal(trace.turns[1].announcements, undefined);
});

test('a restart on a held task kills the process: the step stays running on disk, the dead run saves and says nothing, and the next start marks the task interrupted', async () => {
  const seen = [];
  const s = scenario({ steps: [start({ stopAt: { toolStart: 'calculate' } }), { kind: 'restart' }, user('Task status')] });
  const { trace, state } = await run(s, { onStep: (core, i) => { const t = core.taskStore.get(core.taskStore.list()[0].id); seen.push([t.status, states(t)]); } });
  assert.deepEqual(seen[0], ['running', ['done', 'running', 'pending']]);
  assert.deepEqual(seen[1], ['interrupted', ['done', 'running', 'pending']], 'nothing was saved after the kill; the sweep at start did the marking');
  assert.deepEqual(names(trace.turns[0]), ['task_run', 'get_time'], 'the gated tool was never called');
  assert.equal(trace.turns[0].announcements, undefined, 'a killed process announces nothing');
  assert.deepEqual([state.tasks[0].status, states(state.tasks[0])], ['interrupted', ['done', 'running', 'pending']]);
  assert.match(trace.turns.find(t => t.stepIndex === 2).reply, /is interrupted \(1\/3 steps done\)/);
});

test('control: a restart with no task held is the graceful one: the finished task is still there and nothing is interrupted', async () => {
  const { state } = await run(scenario({ steps: [start(), { kind: 'restart' }, user('Task status')] }));
  assert.deepEqual(state.tasks.map(t => t.status), ['done']);
});

test('an error while a task is held ends the run with that error, kills the held task instead of leaving it running, and leaves nothing open', async () => {
  const dataDir = tmp();
  try {
    const { trace, state } = await runScenario({ scenario: scenario({ steps: [start({ stopAt: { toolStart: 'calculate' } }), user('Task status')] }), provider: model(), tier: 'det', dataDir, onStep: () => { throw new Error('boom'); } });
    assert.equal(trace.error, 'boom');
    assert.deepEqual([state.tasks[0].status, states(state.tasks[0])], ['running', ['done', 'running', 'pending']], 'the dead run saved nothing more');
    assert.equal(trace.turns.length, 1);
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('announcer: an item is recorded with its owner and added to the chat the way main.js does (held by a running turn, else saved); no chat, no text, no message', () => {
  const { createAnnouncer } = require('../eval/intel/harness/announce');
  const saved = [], held = [];
  const session = { messages: [] };
  const mk = (appendResult, sessionId = () => 's1') => createAnnouncer({
    orc: { append: (id, m) => { held.push([id, m.content]); return appendResult; } },
    sessions: { load: id => (id === 's1' ? session : null), save: s => saved.push(s.messages.length) }, sessionId, owner: () => 4,
  });
  const a = mk(false);
  a.push({ kind: 'task', text: 'Your task is done.', key: 'k1', ask: true });
  assert.deepEqual(a.items, [{ kind: 'task', text: 'Your task is done.', key: 'k1', ask: true, owner: 4 }]);
  assert.deepEqual([session.messages, saved], [[{ role: 'assistant', content: 'Your task is done.', proactive: true }], [1]], 'no turn running: saved to the session');
  const b = mk(true);
  b.push({ text: 'held' });
  assert.deepEqual([session.messages.length, saved, held.at(-1)], [1, [1], ['s1', 'held']], 'a running turn keeps the message and saves it itself');
  const none = mk(false, () => null);
  none.push({ text: 'no chat yet' });
  none.push({ text: '' });
  none.push();
  assert.deepEqual([none.items.map(i => i.text), session.messages.length], [['no chat yet'], 1]);
  assert.deepEqual([none.items[0].kind, none.items[0].ask, none.items[0].key], ['info', false, null], 'the engine\'s defaults');
});
