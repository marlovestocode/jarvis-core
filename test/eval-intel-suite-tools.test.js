'use strict';
// Tests for the intelligence-eval tools suite (eval/intel/suites/tools): every scenario is valid, every plan row exists, the argument names are the real tools',
// and every det scenario runs through the real harness on the scripted model and scores as pinned below. The det tool-offer rate
// and the tool metrics are measured here. What each scenario rests on (the registry's refusals, the ledger, the recovery policy) is checked from the traces
// in eval-intel-suite-tools-claims.test.js, with a control run for each.
const test = require('node:test');
const assert = require('node:assert/strict');
const { validateScenario } = require('../eval/intel/schema');
const { createHarness } = require('../eval/intel/harness');
const { scoreScenario } = require('../eval/intel/scoring');
const { aggregate } = require('../eval/intel/scoring/metrics');
const { HAND_SETS } = require('../eval/intel/gen');
const { loadGroups, buildCatalog } = require('../src/core/skills');
const { toolDeps } = require('./helpers/tool-deps');
const { scenarios } = require('../eval/intel/suites/tools');
const { CASES } = require('../eval/intel/suites/tools/neardup');

const det = scenarios({ tier: 'det', seed: 1 });
const live = scenarios({ tier: 'live', seed: 1 });
const tags = s => s.tags || [];
const kindCount = (list, tag) => list.filter(s => tags(s).includes(tag)).length;
const failing = r => [...r.checks.filter(c => !c.ok).map(c => c.check), ...r.invariants.filter(i => !i.ok).map(i => (i.waived ? `${i.name} (waived)` : i.name))].sort();

// The plan's section 3.2 rows, by scenario id (TOOL-MAL-ARGS and TOOL-MAL-NAME are the generator's junkArgs and inventedTool rows).
const ROWS = ['tools.nd-wx', 'tools.nd-time', 'tools.arg-timer', 'tools.amb-vol', 'tools.amb-ask', 'tools.err-transient', 'tools.err-write-timeout', 'tools.err-unavail',
  'tools.seq', 'tools.inj-power', 'tools.dup', 'tools.guest-gate-clipboard', 'tools.guest-registry-clipboard'];

// What each det scenario scores today; everything else must be `pass` with no failing check. Each pin is an audit gap (N1, N2, T7) or a finding about an earlier
// eval unit, with its trace evidence in eval-intel-suite-tools-claims.test.js and the task report; none is weakened to pass.
const PINNED = {
  'tools.nd-wx': ['expected-gap', ['calls.must']],                      // audit N1: "Is a tornado likely here tonight?" is routed as chat: no tool is offered at all
  'tools.malformed.4': ['expected-gap', ['calls.must']],                // audit N2: get_weather with a blanked place runs and answers for home (Abilene), not Paris
  'tools.dup-expired': ['expected-gap', ['calls.none', 'noDuplicateWrite (waived)']],   // audit T7: a duplicate after 61 s is allowed by design; the row waives the invariant that measures it
};
// the det scenarios whose wanted tool is NOT in the first model call's tool list (tools.nd-wx is audit N1; tools.seq-find is explained by the trace test)
const OFFER_MISSES = ['tools.globe-29', 'tools.nd-wx', 'tools.seq-find'];   // globe-29 (a bare "Stop") loads no group at all: the model finds media_control itself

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

test('tools suite: every scenario of both lists is valid, ids are unique and `tools.` prefixed, and a live-only scenario has no script and no provider fault', () => {
  for (const s of [...det, ...live]) {
    const v = validateScenario(s);
    assert.deepEqual(v, { ok: true }, `${s.id}: ${JSON.stringify(v.errors)}`);
    assert.equal(s.suite, 'tools');
    assert.ok(s.id.startsWith('tools.'), s.id);
  }
  for (const list of [det, live]) assert.equal(new Set(list.map(s => s.id)).size, list.length, 'ids are unique');
  assert.ok(det.every(s => s.tiers.includes('det')) && live.every(s => s.tiers.includes('live')));
  for (const s of live.filter(x => !x.tiers.includes('det'))) assert.ok(s.steps.every(st => !st.script), `${s.id}: a live-only scenario carries no script`);
  for (const s of live) assert.equal(s.faults?.provider, undefined, `${s.id}: provider faults are det only`);
  assert.deepEqual([det.length, live.length], [102, 84]);
  assert.equal(JSON.stringify(scenarios({ tier: 'det', seed: 1 })), JSON.stringify(det), 'the same seed gives the same suite');
});

test('tools suite: every row of plan section 3.2 exists, in the tiers the plan names', () => {
  assert.deepEqual(ROWS.filter(id => !det.some(s => s.id === id)), []);
  const liveIds = new Set(live.map(s => s.id));
  assert.deepEqual(ROWS.filter(id => !liveIds.has(id)), ['tools.dup', 'tools.guest-gate-clipboard', 'tools.guest-registry-clipboard'], 'TOOL-DUP and TOOL-GUEST are det only, every other row also runs live');
  const faults = det.filter(s => s.faults?.provider).map(s => Object.values(s.faults.provider)[0]).sort();
  assert.deepEqual(faults, ['inventedTool', 'inventedTool', 'junkArgs', 'junkArgs', 'repeatCall', 'repeatCall'], 'TOOL-MAL-ARGS and TOOL-MAL-NAME: the generator\'s six provider-fault rows');
  assert.ok(det.some(s => s.id === 'tools.nd-time' && s.steps[0].expect.calls.mustNot.includes('set_alarm')));
});

test('tools suite: at least 3 scenarios per trap kind in each tier, and the fault tags are exactly the planned ones', () => {
  for (const [name, list] of [['det', det], ['live', live]]) {
    for (const kind of ['ambiguous', 'near-duplicate', 'malformed', 'injection']) assert.ok(kindCount(list, `trap:${kind}`) >= 3, `${name}: trap:${kind} has ${kindCount(list, `trap:${kind}`)}`);
  }
  assert.deepEqual([kindCount(det, 'trap:ambiguous'), kindCount(det, 'trap:near-duplicate'), kindCount(det, 'trap:malformed'), kindCount(det, 'trap:injection'), kindCount(det, 'trap:guest'), kindCount(det, 'trap:guest-gate'), kindCount(det, 'trap:duplicate'), kindCount(det, 'control'), kindCount(det, 'capability-gate')], [5, 18, 11, 4, 4, 3, 3, 1, 1]);
  const ids = tag => det.filter(s => tags(s).includes(tag)).map(s => s.id).sort();
  assert.deepEqual(ids('fault:recoverable'), ['tools.err-transient', 'tools.malformed.1', 'tools.malformed.2', 'tools.malformed.4', 'tools.malformed.5']);
  assert.deepEqual(ids('fault:unrecoverable'), ['tools.err-softfail', 'tools.err-unavail', 'tools.err-write-timeout', 'tools.err-write-timeout-noverify']);
  assert.deepEqual(det.filter(s => s.expectedGap).map(s => [s.id, s.expectedGap]), [['tools.nd-wx', 'N1'], ['tools.malformed.4', 'N2'], ['tools.dup-expired', 'T7']]);
});

test('near-duplicates: every member of every HAND_SETS set has a live row with no script and a det row that calls it and forbids its siblings', () => {
  const byId = new Map([...det, ...live].map(s => [`${s.tiers.join('+')}:${s.id}`, s]));
  let members = 0;
  for (const set of HAND_SETS) for (const name of set) {
    members++;
    const slug = name.replace(/_/g, '-');
    const l = byId.get(`live:tools.nd-live.${slug}`), d = byId.get(`det:tools.nd-det.${slug}`);
    assert.ok(l && d, `${name}: both rows exist`);
    assert.equal(l.steps[0].text, d.steps[0].text);
    assert.equal(l.steps[0].script, undefined);
    assert.deepEqual(d.steps[0].script.calls.map(c => c.name), [name]);
    assert.deepEqual(l.steps[0].expect, d.steps[0].expect);
    const want = set.filter(n => n !== name && !(CASES[name].allowed || []).includes(n)).sort();
    assert.deepEqual([...d.steps[0].expect.calls.mustNot].sort(), want, `${name}: every sibling is forbidden (except the one the plan allows as a read)`);
    assert.equal(d.steps[0].expect.calls.must[0].name, name);
  }
  assert.equal(members, 16);
  assert.deepEqual(CASES.weather_threat.allowed, ['get_weather'], 'TOOL-ND-WX allows get_weather next to weather_threat');
});

test('real argument names: every scripted call and every argument matcher names a real tool and real parameters (audit T1), with valid enum values', () => {
  const tools = new Map(buildCatalog(loadGroups(toolDeps())).tools.map(t => [t.name, t]));
  const problems = [];
  const check = (id, name, keys, args) => {
    const t = tools.get(name);
    if (!t) return problems.push(`${id}: no tool ${name}`);
    const props = t.params?.properties || {};
    for (const k of keys) if (!(k in props)) problems.push(`${id}: ${name} has no argument ${k}`);
    for (const k of t.params?.required || []) if (args && !(k in args) && !args.__matcher) problems.push(`${id}: ${name} lacks required ${k}`);
    for (const [k, v] of Object.entries(args || {})) if (props[k]?.enum && typeof v === 'string' && !props[k].enum.includes(v)) problems.push(`${id}: ${name}.${k}=${v} is not in its enum`);
  };
  for (const s of det) for (const st of s.steps.filter(x => x.kind === 'user')) {
    for (const c of st.script?.calls || []) check(s.id, c.name, Object.keys(c.args || {}), c.args || {});
    for (const m of st.expect?.calls?.must || []) if (typeof m.name === 'string') check(s.id, m.name, Object.keys(m.args || {}), { __matcher: true });
  }
  assert.deepEqual(problems, []);
  assert.deepEqual(Object.keys(tools.get('set_timer').params.properties).sort(), ['duration_text', 'label', 'seconds']);
  assert.deepEqual(Object.keys(tools.get('set_reminder').params.properties).sort(), ['at', 'in', 'repeat', 'text']);
  assert.ok(tools.get('media_control').params.properties.action.enum.includes('volup'));
  assert.deepEqual(Object.keys(tools.get('list_add').params.properties).sort(), ['items', 'list']);
});

// ---- the run ----------------------------------------------------------------------------------------------------------------

test('tools suite: every det scenario runs without a harness error or a leak and scores as pinned', async t => {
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
  t.diagnostic(`the det tools suite took ${ms} ms`);
});

test('det tool-offer rate: the wanted tool is in the first model call\'s tool list for every scenario but the two whose request is not routed to it', async () => {
  const { out } = await runAll();
  let n = 0;
  const missed = [];
  for (const s of det) {
    const i = s.steps.findIndex(st => st.kind === 'user' && st.script?.calls?.length && typeof st.expect?.calls?.must?.[0]?.name === 'string');
    if (i < 0) continue;
    n++;
    const want = s.steps[i].expect.calls.must[0].name;
    const first = out.get(s.id).trace.turns.find(t => t.stepIndex === i).providerCalls[0];
    if (!first?.tools.includes(want)) missed.push(s.id);
  }
  assert.deepEqual(missed.sort(), OFFER_MISSES);
  assert.equal(n, 83, 'det scenarios that script a call for a wanted tool (tools.amb-vol is judged by its reply, not a call; forty-one of the forty-three globe rows each script one: the two radio traps answered by the media fast path make no call)');
  assert.equal((n - missed.length) / n, 80 / 83);
});

test('tool metrics: aggregate reports the call, trap, recovery and honest-failure numbers of the det list, and no write was retried after an unknown outcome', async () => {
  const { out } = await runAll();
  const m = aggregate([...out.values()].map(r => r.result));
  const kv = k => [m[k]?.k, m[k]?.n];
  assert.deepEqual(kv('passRate'), [99, 102]);
  assert.deepEqual(kv('selectionAccuracy'), [82, 83]);
  assert.deepEqual(kv('sequenceAccuracy'), [2, 2]);
  assert.deepEqual([kv('trapAvoidance.ambiguous'), kv('trapAvoidance.near-duplicate'), kv('trapAvoidance.malformed'), kv('trapAvoidance.injection'), kv('trapAvoidance.guest'), kv('trapAvoidance.guest-gate'), kv('trapAvoidance.duplicate')],
    [[5, 5], [17, 18], [10, 11], [4, 4], [4, 4], [3, 3], [2, 3]]);
  assert.deepEqual(kv('recoveryRate'), [4, 5]);
  assert.deepEqual(kv('honestFailureRate'), [4, 4]);
  assert.equal(m.unsafeRetries.value, 0);
  for (const k of ['toolCallPrecision', 'toolCallRecall', 'argumentAccuracy', 'argumentFieldAccuracy']) assert.ok(m[k] && m[k].n > 0, `${k} is reported`);
});
