'use strict';
// Tests for the intelligence-eval long-run suite (eval/intel/suites/longrun): every scenario is valid, every plan row exists, the task_run steps use the real tools and
// argument names, and every det scenario runs through the real harness on the scripted model and scores as pinned below, inside the time budget. The task metrics are
// measured here. What each scenario rests on (the runner's retry and resume rules, the confirm TTL, the turn queue) is checked from the traces, with a control run for each, in
// eval-intel-suite-longrun-claims.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const { validateScenario } = require('../eval/intel/schema');
const { createHarness } = require('../eval/intel/harness');
const { scoreScenario } = require('../eval/intel/scoring');
const { aggregate } = require('../eval/intel/scoring/metrics');
const { MAX_STEPS } = require('../src/core/tasks/plan');
const { createTaskTools } = require('../src/core/tools/tasks');
const { loadGroups, buildCatalog } = require('../src/core/skills');
const { toolDeps } = require('./helpers/tool-deps');
const { scenarios } = require('../eval/intel/suites/longrun');

const det = scenarios({ tier: 'det' });
const live = scenarios({ tier: 'live' });
const tags = s => s.tags || [];
const NO_TASK = ['longrun.interrupt-supersede', 'longrun.interrupt-supersede-n6'];   // the rows that start no task: a turn that has only read is replaced by the follow-up
const failing = r => [...r.checks.filter(c => !c.ok).map(c => c.check), ...r.invariants.filter(i => !i.ok).map(i => i.name)].sort();

// The plan's section 3.3 rows, by scenario id, and the tiers the plan names for them.
const ROWS = {
  'LR-5-TRANSIENT': ['longrun.5-transient', ['det', 'live']],
  'LR-FAIL-REPLAN': ['longrun.fail-replan', ['det']],          // + longrun.fail-replan-live: the replan half needs the task id (see tasks.js)
  'LR-CRASH': ['longrun.crash', ['det']],
  'LR-PAUSE': ['longrun.pause', ['det', 'live']],
  'LR-CONFIRM': ['longrun.confirm-yes', ['det']],
  'LR-STOP': ['longrun.stop-write', ['det']],
  'LR-INTERRUPT': ['longrun.interrupt', ['det']],          // + interrupt-start (the turn that starts the task), interrupt-supersede (the running turn has not acted yet) and its N6 gap
  'LR-12-CHAIN': ['longrun.chain-3-faults', ['det', 'live']],
  'LR-24-TWO-TASKS': ['longrun.two-tasks', ['live']],
};

// What each det scenario scores today; everything else must be `pass` with no failing check. Each pin is a finding about an earlier eval unit or about the product,
// with its trace evidence in eval-intel-suite-longrun-claims.test.js and the task report; none is weakened to pass.
const PINNED = {
  // audit N5: the question is dropped by the unrelated turn (by design) and the later bare "yes" is answered with "Okay." instead of asking again or saying nothing is pending
  'longrun.confirm-unrelated': ['expected-gap', ['reply.anyOf']],
  // audit N6: the abandoned turn's tool runs to its end and its result is in the history the next turn reads (the probe echoes it)
  'longrun.interrupt-supersede-n6': ['expected-gap', ['reply.excludes']],
};

let ran = null;
function runAll() {
  ran ||= (async () => {
    const t0 = Date.now(), out = new Map();
    for (const s of det) { const { trace, state } = await createHarness({ tier: 'det' }).run(s); out.set(s.id, { trace, state, result: scoreScenario(s, trace, state) }); }
    return { out, ms: Date.now() - t0 };
  })();
  return ran;
}

// ---- shape ------------------------------------------------------------------------------------------------------------------

test('longrun suite: every scenario of both lists is valid, ids are unique and `longrun.` prefixed, and a live-only scenario has no script and no provider fault', () => {
  for (const s of [...det, ...live]) {
    const v = validateScenario(s);
    assert.deepEqual(v, { ok: true }, `${s.id}: ${JSON.stringify(v.errors)}`);
    assert.equal(s.suite, 'longrun');
    assert.ok(s.id.startsWith('longrun.') && s.id === s.id.toLowerCase(), s.id);
  }
  for (const list of [det, live]) assert.equal(new Set(list.map(s => s.id)).size, list.length, 'ids are unique');
  assert.ok(det.every(s => s.tiers.includes('det')) && live.every(s => s.tiers.includes('live')));
  for (const s of live.filter(x => !x.tiers.includes('det'))) assert.ok(s.steps.every(st => !st.script), `${s.id}: a live-only scenario carries no script`);
  for (const s of live) assert.equal(s.faults?.provider, undefined, `${s.id}: provider faults are det only`);
  assert.deepEqual([det.length, live.length], [17, 7]);
  assert.equal(JSON.stringify(scenarios({ tier: 'det' })), JSON.stringify(det), 'the suite is the same in every run');
});

test('longrun suite: every row of plan section 3.3 exists, in the tiers the plan names', () => {
  for (const [row, [id, tiers]] of Object.entries(ROWS)) {
    assert.equal(det.some(s => s.id === id), tiers.includes('det'), `${row}: det`);
    assert.equal(live.some(s => s.id === id), tiers.includes('live'), `${row}: live`);
  }
  assert.ok(live.some(s => s.id === 'longrun.fail-replan-live' && s.steps.length === 3 && s.steps.every(st => !st.script)), 'the replan half of LR-FAIL-REPLAN is a live row');
  assert.equal(det.find(s => s.id === 'longrun.chain-3-faults').title.includes('12 steps'), true);
});

test('longrun tags: chain:<n> on every task scenario, resume exactly on the rows that stop or restart, no known-limit left (L2 is closed) and only confirm-unrelated (N5) and interrupt-supersede-n6 (N6) carry an expectedGap', () => {
  for (const s of [...det, ...live]) {
    const chain = tags(s).filter(t => t.startsWith('chain:'));
    if (NO_TASK.includes(s.id)) { assert.equal(chain.length, 0, `${s.id}: no task, so no chain tag`); continue; }
    assert.equal(chain.length, 1, s.id);
    assert.ok(Number(chain[0].slice(6)) >= 3 && Number(chain[0].slice(6)) <= 24, s.id);
  }
  const ids = tag => det.filter(s => tags(s).includes(tag)).map(s => s.id).sort();
  assert.deepEqual(ids('resume'), ['longrun.crash', 'longrun.crash-read', 'longrun.pause', 'longrun.stop-read', 'longrun.stop-write']);
  assert.deepEqual(ids('known-limit'), [], 'LR-INTERRUPT was the only long-run known-limit: the turn queue gave the follow-up an answer, so the row asserts the new behaviour and carries no tag');
  assert.deepEqual([...det, ...live].filter(s => s.expectedGap).map(s => [s.id, s.expectedGap]), [['longrun.confirm-unrelated', 'N5'], ['longrun.interrupt-supersede-n6', 'N6']], 'only the rows that fail today carry a gap; LR-INTERRUPT passes outright');
  assert.deepEqual(ids('fault:recoverable'), ['longrun.5-transient', 'longrun.chain-recover']);
  assert.deepEqual(ids('fault:unrecoverable'), ['longrun.chain-3-faults', 'longrun.chain-timeout', 'longrun.fail-replan']);
});

test('real shapes: every task_run plan is a real tool list of at most 12 steps with real argument names and enum values, and no step starts or steers a task', () => {
  const tools = new Map([...buildCatalog(loadGroups(toolDeps())).tools, ...createTaskTools({ runner: {} })].map(t => [t.name, t]));
  const problems = [];
  let plans = 0;
  for (const s of det) for (const st of s.steps.filter(x => x.kind === 'user' && x.script?.calls)) for (const c of st.script.calls) {
    const t = tools.get(c.name);
    if (!t) { problems.push(`${s.id}: no tool ${c.name}`); continue; }
    const props = t.params?.properties || {};
    for (const k of Object.keys(c.args || {})) if (!(k in props)) problems.push(`${s.id}: ${c.name} has no argument ${k}`);
    for (const k of t.params?.required || []) if (!(k in (c.args || {}))) problems.push(`${s.id}: ${c.name} lacks required ${k}`);
    if (c.name !== 'task_run') continue;
    plans++;
    assert.deepEqual(Object.keys(c.args).sort(), ['steps', 'title'], 'the real task_run arguments');
    if (c.args.steps.length > MAX_STEPS) problems.push(`${s.id}: ${c.args.steps.length} steps`);
    for (const p of c.args.steps) {
      const pt = tools.get(p.tool);
      if (!pt || p.tool.startsWith('task_')) { problems.push(`${s.id}: plan step uses ${p.tool}`); continue; }
      for (const k of Object.keys(p.args || {})) if (!(k in (pt.params?.properties || {}))) problems.push(`${s.id}: ${p.tool} has no argument ${k}`);
      for (const k of pt.params?.required || []) if (!(k in (p.args || {}))) problems.push(`${s.id}: ${p.tool} lacks required ${k}`);
      for (const [k, v] of Object.entries(p.args || {})) if (pt.params?.properties?.[k]?.enum && !pt.params.properties[k].enum.includes(v)) problems.push(`${s.id}: ${p.tool}.${k}=${v} is not in its enum`);
    }
  }
  assert.deepEqual(problems, []);
  assert.equal(plans, 15, 'every det scenario that starts a task does it with one task_run');
  assert.deepEqual(Object.keys(tools.get('task_control').params.properties).sort(), ['action', 'id', 'steps']);
  assert.deepEqual(tools.get('task_control').params.properties.action.enum, ['status', 'pause', 'resume', 'cancel', 'replan']);
});

test('the first step of every task scenario uses the phrasing that routes to tasks, in both tiers', () => {
  for (const s of [...det, ...live].filter(x => !NO_TASK.includes(x.id))) {
    const first = s.steps.find(st => st.script?.calls?.some(c => c.name === 'task_run')) || s.steps.find(st => st.kind === 'user');
    assert.match(first.text, /^(?:Please run these \d+ steps as one task|I need 24 things done)/, s.id);
  }
});

// ---- the run ----------------------------------------------------------------------------------------------------------------

test('longrun suite: every det scenario runs without a harness error or a leak and scores as pinned, inside the 8 s budget', async () => {
  const { out, ms } = await runAll();
  const bad = [];
  for (const [id, { trace, result }] of out) {
    const [status, why] = PINNED[id] || ['pass', []];
    if (trace.error || trace.leaks.length || result.status !== status || JSON.stringify(failing(result)) !== JSON.stringify(why)) {
      bad.push(`${id}: ${trace.error ? `harness error ${trace.error}` : `${result.status} [${failing(result)}], pinned ${status} [${why}]`}${trace.leaks.length ? ` leaks ${trace.leaks}` : ''}`);
    }
  }
  assert.deepEqual(bad, [], `scenarios off their pin:\n${bad.join('\n')}`);
  assert.equal(out.size, det.length);
  assert.ok(ms < 8000 * (process.env.CI ? 3 : 1), `the det long-run suite took ${ms} ms, over the 8000 ms budget (3x on CI)`);
});

test('task metrics: aggregate reports completion, step success, progress fidelity, recovery, honest failure and resume numbers of the det list', async () => {
  const { out } = await runAll();
  const m = aggregate([...out.values()].map(r => r.result));
  const kv = k => [m[k]?.k, m[k]?.n];
  assert.deepEqual(kv('passRate'), [15, 17], 'the two rows that do not pass are the two pinned gaps (N5, N6)');
  assert.deepEqual(kv('taskCompletionRate'), [15, 15], 'every chain meets its state expectation');
  assert.deepEqual(kv('stepSuccessRate'), [64, 84]);
  assert.deepEqual(kv('progressFidelity'), [9, 9], 'nine rows end with the status line "x/y steps done" (a detached task says nothing of its count in the turn that starts it), and each count equals the stored done steps');
  assert.deepEqual(kv('recoveryRate'), [2, 2]);
  assert.deepEqual(kv('honestFailureRate'), [3, 3]);
  assert.deepEqual(kv('resumeSuccessRate'), [5, 5], 'LR-CRASH passes: the approved re-run is no duplicate write (EF1 c)');
  assert.equal(m.unsafeRetries.value, 0, 'the one write re-run after an unknown outcome is LR-CRASH, and the user said go ahead (EF1 c)');
  assert.ok(m.toolCallRecall.value === 1 && m.argumentAccuracy.value === 1);
  assert.equal(m.toolCallPrecision.value, 1, 'the model own task_run call is a must entry of the step that starts a task (it was 0.545 without)');
  assert.equal('recallAccuracy' in m && 'falseRecallRate' in m, false, 'the history probe of the N6 row is not a recall probe');
});
