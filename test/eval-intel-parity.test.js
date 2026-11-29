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
// turn, its end announced). The harness does the same by default (EF2 k: a recording announcer), so the long-run rows measure the mode production uses; `proactive: null` is the
// inline mode, kept only to show the difference. The last test below shows all three.
test('parity: the keys buildCore passes to createTaskRunner equal those of main.js', async () => {
  const { core, done } = await buildCoreOf();
  try {
    assert.deepEqual(compareKeys(callKeys(fs.readFileSync(MAIN, 'utf8'), 'createTaskRunner'), core.taskRunnerKeys), { missing: [], extra: [] });
    assert.ok(core.taskRunnerKeys.includes('ledger') && core.taskRunnerKeys.includes('proactive'));
  } finally { await done(); }
});

// The wiring facts of main.js the harness mirrors, each as a pattern both sources must match (`side` says which harness file holds it). DRIFTS then changes one thing in
// each fact's line, in the real source, and the pattern must stop matching: a guard that matched a drifted line would pass the very drift it exists to catch.
const FACTS = [
  { what: 'one ledger over the action log, so an unknown write survives a restart', re: /createLedger\(\{\s*journal:\s*ctx\.actionLog\s*\}\)/, side: 'core.js', drifts: [['journal: ctx.actionLog', 'journal: null'], ['journal: ctx.actionLog', 'journal: ctx.workLog']] },
  { what: 'the task runner gets that ledger as a getter', re: /ledger:\s*\(\)\s*=>\s*ctx\.ledger/, side: 'core.js', drifts: [['ledger: () => ctx.ledger', 'ledger: ctx.ledger'], ['ledger: () => ctx.ledger', 'ledger: () => ctx.otherLedger']] },
  { what: 'every model call takes the arbiter slot, by lane', re: /ctx\.providers\s*=\s*ctx\.arbiter\.wrapRegistry\(ctx\.providers\)/, side: 'core.js', drifts: [['ctx.arbiter.wrapRegistry(ctx.providers)', 'ctx.providers'], ['ctx.arbiter.wrapRegistry(ctx.providers)', 'ctx.arbiter.wrapRegistry(registry)']] },
  { what: 'the confirm tells the task runner what became of a question', re: /createConfirm\(\{\s*actionLog[^}]*onResolved:[^}]*onReasked:/, side: 'world.js', drifts: [['onReasked:', 'onAsked:'], ['onResolved:', 'onDone:']] },
  { what: 'the tool runner is built over the catalog groups and the tool index', re: /createToolRunner\(.*\{\s*groups:.*toolIndex:\s*ctx\.toolIndex/, side: 'core.js', drifts: [['toolIndex: ctx.toolIndex', 'toolIndex: null'], ['groups: ', 'groupz: ']] },
];
const harnessSource = side => fs.readFileSync(path.join(HARNESS, side), 'utf8');

test('parity: the wiring facts of main.js the harness mirrors are still in both sources', () => {
  const main = fs.readFileSync(MAIN, 'utf8');
  for (const { what, re, side } of FACTS) { assert.match(main, re, `main.js: ${what}`); assert.match(harnessSource(side), re, `harness: ${what}`); }
});

test('parity: every fact stops matching when its line drifts, in main.js and in the harness (negative fixtures)', () => {
  const main = fs.readFileSync(MAIN, 'utf8');
  for (const { what, re, side, drifts } of FACTS) {
    for (const [source, file] of [[main, 'main.js'], [harnessSource(side), side]]) {
      // the fixture is the real source with one replacement inside the matched line; a drift whose text is not in that spelling of the line does not apply to it
      const applied = drifts.map(([from, to]) => ({ from, to, drifted: source.replace(re, hit => hit.replace(from, to)) })).filter(d => d.drifted !== source);
      assert.ok(applied.length >= 1, `${file}: no drift of "${what}" applies, so the fact would be asserted against one source only`);
      for (const { from, to, drifted } of applied) assert.doesNotMatch(drifted, re, `${file}: "${what}" still matches after "${from}" became "${to}"`);
    }
  }
});

test('parity: callKeys on createTaskRunner fails on an extra key and on a missing key, on either side', async () => {
  const { core, done } = await buildCoreOf();
  try {
    const main = fs.readFileSync(MAIN, 'utf8');
    const want = callKeys(main, 'createTaskRunner');
    assert.deepEqual(compareKeys(want, core.taskRunnerKeys), { missing: [], extra: [] });
    // main.js gains a key the harness does not pass, or loses one it does
    const gained = callKeys(main.replace('createTaskRunner({', 'createTaskRunner({ brandNewOption: 1,'), 'createTaskRunner');
    assert.deepEqual(compareKeys(gained, core.taskRunnerKeys), { missing: ['brandNewOption'], extra: [] });
    const lostLine = main.replace(/\n\s*onCancel:[^\n]*/, '');
    assert.notEqual(lostLine, main, 'the fixture removed onCancel');
    assert.deepEqual(compareKeys(callKeys(lostLine, 'createTaskRunner'), core.taskRunnerKeys), { missing: [], extra: ['onCancel'] });
    // the harness gains or loses one
    assert.deepEqual(compareKeys(want, [...core.taskRunnerKeys, 'oops']), { missing: [], extra: ['oops'] });
    assert.deepEqual(compareKeys(want, core.taskRunnerKeys.filter(k => k !== 'ledger')), { missing: ['ledger'], extra: [] });
  } finally { await done(); }
});

test('parity: callKeys on createTaskRunner reads the call and not the require, and refuses a spread or a missing call', () => {
  const src = "const { createTaskRunner } = require('../core/tasks/runner');\nctx.tasks = createTaskRunner({ store, bus, ledger: () => ctx.ledger });";
  assert.deepEqual(callKeys(src, 'createTaskRunner'), ['store', 'bus', 'ledger']);
  assert.throws(() => callKeys("const { createTaskRunner } = require('x');", 'createTaskRunner'), /createTaskRunner/, 'a require alone is not a call');
  assert.throws(() => callKeys('createTaskRunner({ store, ...rest });', 'createTaskRunner'), /spread/);
  assert.throws(() => callKeys('createTaskRunner({ store, bus', 'createTaskRunner'), /not closed/);
});

test('parity: the harness detaches tasks by default, as main.js does (task_run answers at once, the end is announced); only an explicit proactive: null runs one inline', async () => {
  const pushed = [];
  const steps = [{ tool: 'get_time', args: {} }];
  const run = async (...given) => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jc-parity-'));
    const core = await buildCore({ dataDir, provider: createScriptedModel({}), scenario: { id: 'parity', suite: 'longrun', title: 't', tiers: ['det'], steps: [{ kind: 'user', text: 'hi' }] }, ...(given.length ? { proactive: given[0] } : {}) });
    try {
      const res = await core.tasks.start({ title: 'one step', steps });
      const during = core.taskStore.list().map(t => core.taskStore.get(t.id)?.status);
      await core.tasks.idle();
      return { text: res.text, during, after: core.taskStore.list().map(t => core.taskStore.get(t.id)?.status), announced: core.announcer?.items.map(i => [i.kind, i.text]) ?? null };
    } finally { await core.dispose(); fs.rmSync(dataDir, { recursive: true, force: true }); }
  };
  const inline = await run(null);
  assert.deepEqual([/^Done: 1\/1 steps/.test(inline.text), inline.after, pushed.length], [true, ['done'], 0]);
  const detached = await run({ push: item => pushed.push(item) });
  assert.match(detached.text, /^Started task \S+: one step\. I'll tell you when it's done\.$/);
  assert.deepEqual(detached.after, ['done']);
  assert.deepEqual(pushed.map(p => [p.kind, p.text]), [['task', 'Your task "one step" is done.']]);
  const byDefault = await run();   // nothing given: the recording announcer, which is what the long-run rows run with
  assert.match(byDefault.text, /^Started task \S+: one step\. I'll tell you when it's done\.$/);
  assert.deepEqual([byDefault.after, byDefault.announced], [['done'], [['task', 'Your task "one step" is done.']]]);
  assert.equal(inline.announced, null, 'an inline run has no announcer');
});
