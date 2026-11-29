'use strict';
// Parity guard (audit finding C4: the old live eval wired the app differently from src/main/main.js): the option keys buildCore passes to
// createOrchestrator must be exactly those main.js passes. The keys of main.js are read from its source by a brace-matching scan.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createScriptedModel } = require('../eval/intel/models/scripted');
const { buildCore } = require('../eval/intel/harness/core');
const { callKeys, orchestratorKeys, compareKeys } = require('../eval/intel/harness/parity');

const MAIN = path.join(__dirname, '..', 'src', 'main', 'main.js');
const HARNESS = path.join(__dirname, '..', 'eval', 'intel', 'harness');
const buildCoreOf = async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jc-parity-'));
  const core = await buildCore({ dataDir, provider: createScriptedModel({}), scenario: { id: 'parity', suite: 'tools', title: 't', tiers: ['det'], steps: [{ kind: 'user', text: 'hi' }] } });
  return { core, done: async () => { await core.dispose(); fs.rmSync(dataDir, { recursive: true, force: true }); } };
};

test('parity: the keys buildCore passes to createOrchestrator equal those of main.js', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jc-parity-'));
  const core = await buildCore({ dataDir, provider: createScriptedModel({}), scenario: { id: 'parity', suite: 'tools', title: 't', tiers: ['det'], steps: [{ kind: 'user', text: 'hi' }] } });
  try {
    const want = orchestratorKeys(fs.readFileSync(MAIN, 'utf8'));
    assert.ok(want.length >= 20, `found ${want.length} keys in main.js`);
    assert.ok(want.includes('memoryBlock') && want.includes('fastPath') && want.includes('timeoutMs'));
    const diff = compareKeys(want, core.orchestratorKeys);
    assert.deepEqual(diff, { missing: [], extra: [] });
  } finally { await core.dispose(); fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('parity: a fixture source with one extra key fails the comparison (and a missing key does too)', () => {
  const fixture = `const x = createOrchestrator({ bus, sessions, tools, brandNewOption: 1, getConfig });`;
  const keys = orchestratorKeys(fixture);
  assert.deepEqual(keys, ['bus', 'sessions', 'tools', 'brandNewOption', 'getConfig']);
  assert.deepEqual(compareKeys(keys, ['bus', 'sessions', 'tools', 'getConfig']), { missing: ['brandNewOption'], extra: [] });
  assert.deepEqual(compareKeys(['bus'], ['bus', 'oops']), { missing: [], extra: ['oops'] });
});

test('parity: the scan skips braces and commas inside strings, templates, comments, regexes and nested bodies', () => {
  const src = [
    'const { createOrchestrator } = require("x");',
    'ctx.orchestrator = createOrchestrator({',
    '  a: 1, // trailing, comment with } and { and createOrchestrator({ fake: 1 })',
    "  b: 'str, with } brace', /* block, comment: { c: 1 } */",
    '  c: `tpl ${ {x: 1}.x }, still } template`,',
    '  d: async (t, o) => { const m = { e: 1, f: 2 }; return t.replace(/[},{]/g, "") + m.e; },',
    '  "quoted-key": 5, e,',
    '  f(x) { return { g: x }; },',
    '  h: [1, { i: 2 }, (j, k) => j],',
    '});',
    'other({ z: 1 });',
  ].join('\n');
  assert.deepEqual(orchestratorKeys(src), ['a', 'b', 'c', 'd', 'quoted-key', 'e', 'f', 'h']);
});

test('parity: a spread inside the options cannot be checked statically, so the scan refuses it', () => {
  assert.throws(() => orchestratorKeys('createOrchestrator({ a: 1, ...rest });'), /spread/);
  assert.throws(() => orchestratorKeys('nothing here'), /createOrchestrator/);
});

// The task runner's keys are the same; what differs is the VALUE of `proactive`: main.js hands it the proactive engine, which turns task detaching on (the run goes on after the
// turn, its end announced), and the harness hands it nothing unless a test gives one, so the long-run rows (written for the inline mode) run inline. The last test below shows both.
test('parity: the keys buildCore passes to createTaskRunner equal those of main.js', async () => {
  const { core, done } = await buildCoreOf();
  try {
    assert.deepEqual(compareKeys(callKeys(fs.readFileSync(MAIN, 'utf8'), 'createTaskRunner'), core.taskRunnerKeys), { missing: [], extra: [] });
    assert.ok(core.taskRunnerKeys.includes('ledger') && core.taskRunnerKeys.includes('proactive'));
  } finally { await done(); }
});

test('parity: the wiring facts of main.js the harness mirrors are still in both sources', () => {
  const main = fs.readFileSync(MAIN, 'utf8');
  const core = fs.readFileSync(path.join(HARNESS, 'core.js'), 'utf8');
  const world = fs.readFileSync(path.join(HARNESS, 'world.js'), 'utf8');
  const FACTS = [
    ['one ledger over the action log, so an unknown write survives a restart', /createLedger\(\{\s*journal:\s*ctx\.actionLog\s*\}\)/, core],
    ['the task runner gets that ledger as a getter', /ledger:\s*\(\)\s*=>\s*ctx\.ledger/, core],
    ['every model call takes the arbiter slot, by lane', /ctx\.providers\s*=\s*ctx\.arbiter\.wrapRegistry\(ctx\.providers\)/, core],
    ['the confirm tells the task runner what became of a question', /createConfirm\(\{\s*actionLog[^}]*onResolved:[^}]*onReasked:/, world],
    ['the tool runner is built over the catalog groups and the tool index', /createToolRunner\(.*\{\s*groups:.*toolIndex:\s*ctx\.toolIndex/, core],
  ];
  for (const [what, re, side] of FACTS) { assert.match(main, re, `main.js: ${what}`); assert.match(side, re, `harness: ${what}`); }
});

test('parity: a task runner given a proactive engine detaches (task_run answers at once, the end is announced); without one it runs inline, as the long-run rows do', async () => {
  const pushed = [];
  const steps = [{ tool: 'get_time', args: {} }];
  const run = async proactive => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jc-parity-'));
    const core = await buildCore({ dataDir, provider: createScriptedModel({}), scenario: { id: 'parity', suite: 'longrun', title: 't', tiers: ['det'], steps: [{ kind: 'user', text: 'hi' }] }, proactive });
    try {
      const res = await core.tasks.start({ title: 'one step', steps });
      const during = core.taskStore.list().map(t => core.taskStore.get(t.id)?.status);
      await core.tasks.idle();
      return { text: res.text, during, after: core.taskStore.list().map(t => core.taskStore.get(t.id)?.status) };
    } finally { await core.dispose(); fs.rmSync(dataDir, { recursive: true, force: true }); }
  };
  const inline = await run(null);
  assert.deepEqual([/^Done: 1\/1 steps/.test(inline.text), inline.after, pushed.length], [true, ['done'], 0]);
  const detached = await run({ push: item => pushed.push(item) });
  assert.match(detached.text, /^Started task \S+: one step\. I'll tell you when it's done\.$/);
  assert.deepEqual(detached.after, ['done']);
  assert.deepEqual(pushed.map(p => [p.kind, p.text]), [['task', 'Your task "one step" is done.']]);
});
