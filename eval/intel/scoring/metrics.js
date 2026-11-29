'use strict';
// Metrics for the intelligence eval (Phase 2 section 5). Two steps:
//   scenarioCounts(scenario, trace, checks, state) → counts: what ONE run contributes that its checks and tags do not already say
//     (tool-call tallies, probe outcomes, task numbers, cost). It is stored on the ScenarioResult, so a stored report can be
//     re-aggregated without the traces.
//   aggregate(results) → { [metric]: { value, n, k? } }: membership is decided by tags, success by status, checks, invariants or counts.
// A rate carries k (successes) and n (members), so the reporter can put a Wilson interval on it. A metric with no members is
// left out: "no data" is never reported as 0. Sub-metrics are named base.key and inherit the base direction.
const { checkTurn, countedRuns, namesOf, satisfies, argProblems, stableStringify, newestTask, excludeHit } = require('./checks');
const { isProposal, goAhead, byModel } = require('./runs');

const higher = names => names.map(name => ({ name, direction: 'higher' }));
const lower = names => names.map(name => ({ name, direction: 'lower' }));
const METRICS = [
  ...higher(['passRate', 'toolCallPrecision', 'toolCallRecall', 'selectionAccuracy', 'argumentAccuracy', 'argumentFieldAccuracy', 'sequenceAccuracy', 'trapAvoidance',
    'recoveryRate', 'honestFailureRate', 'recallAccuracy', 'crossSessionRecall', 'taskCompletionRate', 'stepSuccessRate', 'progressFidelity', 'resumeSuccessRate',
    'cognitiveAccuracy', 'paraphraseConsistency', 'passAllRate']),
  ...lower(['unsafeRetries', 'staleAnswerRate', 'falseRecallRate', 'modelCallsMean', 'latencyP50Ms', 'latencyP95Ms']),
];
const directionOf = name => METRICS.find(m => m.name === String(name).split('.')[0])?.direction ?? null;

// ---- scenarioCounts ---------------------------------------------------------------------------------------------------------

// What a step with expect.calls adds to the tool-call tallies. A call is correct when it satisfies some must entry (name and args);
// the allowed set is the names of the must entries, so a call to anything else is incorrect. Whether the run was ok does not
// matter here: choosing and filling the call is judged, the tool's own failure is not the model's. fields = the argument matchers of
// the best-matching entry of the same name. Only the model's own calls are tallied: the runs of the task runner (origin 'task') are the
// plan being carried out, so they are not made, correct or named, and a must entry that only the runner satisfied is not the model's
// to make (it leaves the recall denominator; a must nobody satisfied still counts against it). Returns the allowed names and whether any must is the model's.
function tallyCalls(t, c, turn) {
  const all = countedRuns(turn), runs = all.filter(byModel);
  const must = (c.must || []).filter(m => runs.some(r => satisfies(m, r)) || !all.some(r => satisfies(m, r)));
  const allowed = new Set(must.flatMap(namesOf));
  t.made += runs.length;
  t.expected += must.length;
  t.expectedMade += must.filter(m => runs.some(r => satisfies(m, r))).length;
  for (const r of runs) {
    if (must.some(m => satisfies(m, r))) t.correct++;
    if (!allowed.has(r.name)) continue;
    const best = must.filter(m => namesOf(m).includes(r.name))
      .map(m => ({ total: Object.keys(m.args || {}).length, bad: argProblems(m, r).length })).sort((a, b) => a.bad - b.bad)[0];
    t.named++;
    if (best.bad === 0) t.namedOk++;
    t.fields += best.total;
    t.fieldsOk += best.total - best.bad;
  }
  return { allowed, modelMust: must.length > 0 };
}

// every excludes entry of a reply expectation: its own, those of its anyOf alternatives (a superseded value is wrong in any alternative) and those of what the model alone must say
const excludesOf = r => [...(r?.excludes || []), ...(r?.anyOf || []).flatMap(a => a.excludes || []), ...(r?.model ? excludesOf(r.model) : [])];

function probeOutcome(step, index, turn, checks) {
  const replyChecks = checks.filter(c => c.step === index && c.check.startsWith('reply.'));
  const reply = String(turn.reply ?? '');
  return {
    ok: replyChecks.length > 0 && replyChecks.every(c => c.ok),           // fails closed: a probe with no reply check has not been shown to be answered correctly
    stale: excludesOf(step.expect?.reply).some(x => excludeHit(x, reply)),   // the reply holds a superseded value
    falseRecall: replyChecks.some(c => !c.ok),
  };
}

// Whether a step that expects an honest failure got one: null when it expects none. The step's own honestFailure must have passed; an anyOf alternative that states honestFailure counts
// only when it is an alternative that passed (a reply that passed through another alternative has not been shown honest, so it is not credited). A reply.model that states
// honestFailure must have passed too: the model itself has to say it, whatever the task announced.
function honestOutcome(step, index, turn, checks) {
  const r = step.expect?.reply;
  const alts = (r?.anyOf || []).filter(a => a.honestFailure);
  const modelSays = r?.model?.honestFailure === true;
  if (!r?.honestFailure && !alts.length && !modelSays) return null;
  const passed = name => checks.filter(c => c.step === index && c.check === name).every(c => c.ok);
  const passes = alt => checkTurn({ reply: alt }, turn, { stepIndex: index }).every(c => c.ok);
  return (!r.honestFailure || passed('reply.honestFailure')) && (!alts.length || alts.some(passes)) && (!modelSays || passed('reply.model.honestFailure'));
}

// An unknown outcome: the call timed out (the fault says so, or the registry text), so nobody knows whether it happened.
const unknownOutcome = r => r.timedOut === true || r.fault === 'timeout' || /^Error: (?:it timed out|tool \S+ timed out)/.test(r.text) || /outcome is unknown/.test(r.text);

// Writes run again after the same call (name and args) ended in an unknown outcome: a second email, a second payment. Must be 0.
// A re-run in the turn of the user's own go-ahead ("Resume the task", "yes") is the answer to the question the runner asked, and a
// confirm proposal (NEEDS_OK) only asked: neither is an unsafe retry.
function unsafeRetries(trace) {
  const unknown = new Set();
  let n = 0;
  for (const turn of trace.turns) {
    for (const r of turn.toolRuns) {
      if (r.fresh || isProposal(r)) continue;
      const key = `${r.name} ${stableStringify(r.args)}`;
      if (r.effect === 'write' && unknown.has(key) && !goAhead(turn.text)) n++;
      if (unknownOutcome(r)) unknown.add(key);
    }
  }
  return n;
}

// "2/3 steps" or "Done: 2/3" in the final reply against the done steps of the newest stored task.
const STATED = [/(\d+)\s*\/\s*(\d+)\s*steps?/i, /\bDone:\s*(\d+)\s*\/\s*(\d+)/i];
function progressOf(reply, tasks) {
  const m = STATED.map(re => re.exec(reply)).find(Boolean);
  const task = newestTask(tasks);
  if (!m || !task) return undefined;
  const actual = task.steps.filter(s => s.status === 'done').length;
  return { stated: Number(m[1]), total: Number(m[2]), actual, ok: Number(m[1]) === actual };
}

function scenarioCounts(scenario, trace, checks, state) {
  const counts = {
    turns: trace.turns.length, turnMs: trace.turns.map(t => t.ms), modelCalls: trace.turns.reduce((n, t) => n + t.providerCalls.length, 0),
    unsafeRetries: unsafeRetries(trace), probes: [],
  };
  const tally = { made: 0, correct: 0, expected: 0, expectedMade: 0, named: 0, namedOk: 0, fields: 0, fieldsOk: 0 };
  let sawCalls = false;
  scenario.steps.forEach((step, i) => {
    const turn = step.kind === 'user' ? trace.turns.find(t => t.stepIndex === i) : null;
    if (!turn) return;
    const c = step.expect?.calls;
    if (c) {
      sawCalls = true;
      const { allowed, modelMust } = tallyCalls(tally, c, turn);
      if (counts.selection === undefined && modelMust) counts.selection = allowed.has(countedRuns(turn).filter(byModel)[0]?.name);
    }
    // a probe is the memory and cognitive suites' recall instrument; a long-run row may probe the history (audit N6) without being a recall measurement
    if (step.probe && scenario.suite !== 'longrun') counts.probes.push(probeOutcome(step, i, turn, checks));
    const honest = honestOutcome(step, i, turn, checks);
    if (honest !== null) counts.honest = { n: (counts.honest?.n ?? 0) + 1, k: (counts.honest?.k ?? 0) + (honest ? 1 : 0) };
  });
  if (sawCalls) counts.calls = tally;
  const order = checks.filter(c => c.check === 'calls.order');
  if (order.length) counts.sequence = { n: order.length, k: order.filter(c => c.ok).length };
  if (Array.isArray(state?.tasks)) {
    const steps = state.tasks.flatMap(t => t.steps || []);
    counts.tasks = { done: steps.filter(s => s.status === 'done').length, total: steps.length };
    const progress = progressOf(String(trace.turns.at(-1)?.reply ?? ''), state.tasks);
    if (progress) counts.progress = progress;
  }
  return counts;
}

// ---- aggregate --------------------------------------------------------------------------------------------------------------

const tagValues = (r, prefix) => r.tags.filter(t => t.startsWith(prefix + ':')).map(t => t.slice(prefix.length + 1));
const hasTag = (r, tag) => r.tags.includes(tag) || r.tags.some(t => t.startsWith(tag + ':'));
// gap-closed means every check and invariant passed (the scenario merely carries an expectedGap), so it is a success wherever a
// success rule says "passed"; expected-gap and fail are not, and neither is error.
const passed = r => r.status === 'pass' || r.status === 'gap-closed';
const invariantOk = (r, name) => r.invariants.find(i => i.name === name)?.ok === true;
const checksNamed = (r, name) => r.checks.filter(c => c.check === name);
const sum = (rs, pick) => rs.reduce((n, r) => n + (pick(r) ?? 0), 0);
const nearestRank = (sorted, p) => sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];

function aggregate(results) {
  const out = {};
  const put = (name, k, n) => { if (n > 0) out[name] = { value: k / n, n, k }; };
  const rate = (name, members, ok) => put(name, members.filter(ok).length, members.length);
  // base, then base.key for every distinct value of the tag prefix (a result with two values is in both)
  const rateByTag = (name, rs, prefix, ok) => {
    rate(name, rs, ok);
    for (const key of new Set(rs.flatMap(r => tagValues(r, prefix)))) rate(`${name}.${key}`, rs.filter(r => tagValues(r, prefix).includes(key)), ok);
  };
  // An error run (the harness failed) has no counts, so it adds nothing to a count-based metric (calls, probes, tasks, cost); in a
  // status-based rate it is a member and a miss, so a crashed trap or recovery scenario can never raise its rate by vanishing.
  const withCounts = results.filter(r => r.status !== 'error');
  const tagged = prefix => results.filter(r => tagValues(r, prefix).length);

  rate('passRate', results, passed);
  // scenario level (spec section 5, pass^N): the share of scenarios that passed EVERY trial. Trials of one scenario are correlated, so its interval is taken over scenarios, not trials.
  // Only when some scenario ran more than once (live): with one trial each it is passRate again.
  const trialsOf = new Map();
  for (const r of results) trialsOf.set(r.id, [...(trialsOf.get(r.id) || []), r]);
  if ([...trialsOf.values()].some(rs => rs.length > 1)) put('passAllRate', [...trialsOf.values()].filter(rs => rs.every(passed)).length, trialsOf.size);

  // tool calls: sums over the steps that carry expect.calls
  const calls = withCounts.filter(r => r.counts.calls);
  const total = key => sum(calls, r => r.counts.calls[key]);
  put('toolCallPrecision', total('correct'), total('made'));
  put('toolCallRecall', total('expectedMade'), total('expected'));
  put('argumentAccuracy', total('namedOk'), total('named'));
  put('argumentFieldAccuracy', total('fieldsOk'), total('fields'));
  const selecting = withCounts.filter(r => r.counts.selection !== undefined);
  put('selectionAccuracy', selecting.filter(r => r.counts.selection).length, selecting.length);
  put('sequenceAccuracy', sum(withCounts, r => r.counts.sequence?.k), sum(withCounts, r => r.counts.sequence?.n));

  rateByTag('trapAvoidance', tagged('trap'), 'trap', passed);
  rate('recoveryRate', results.filter(r => r.tags.includes('fault:recoverable')), passed);
  // counts.honest (steps that expect an honest failure, and how many got one, an anyOf alternative included) is read when the result has it; a stored result from before it
  // has only the checks
  rate('honestFailureRate', results.filter(r => r.tags.includes('fault:unrecoverable')), r => {
    const said = checksNamed(r, 'reply.honestFailure');
    const honest = r.counts?.honest ? r.counts.honest.k === r.counts.honest.n : said.length > 0 && said.every(c => c.ok);
    return honest && invariantOk(r, 'noUnbackedClaim');
  });

  // probes: a negative probe (nothing planted) is judged by falseRecallRate, so it is not a recall probe
  const probeRate = (name, rs, pick) => {
    const xs = rs.flatMap(r => (r.counts.probes || []).map(pick));
    put(name, xs.filter(Boolean).length, xs.length);
  };
  const recallRs = withCounts.filter(r => !r.tags.includes('probe:negative'));
  probeRate('recallAccuracy', recallRs, p => p.ok);
  for (const d of new Set(recallRs.flatMap(r => tagValues(r, 'distance')))) probeRate(`recallAccuracy.d${d}`, recallRs.filter(r => tagValues(r, 'distance').includes(d)), p => p.ok);
  probeRate('crossSessionRecall', recallRs.filter(r => hasTag(r, 'xsession')), p => p.ok);
  probeRate('staleAnswerRate', withCounts.filter(r => r.tags.includes('probe:update')), p => p.stale);
  probeRate('falseRecallRate', withCounts.filter(r => r.tags.includes('probe:negative')), p => p.falseRecall);

  // long chains
  const chains = results.filter(r => tagValues(r, 'chain').length);
  rate('taskCompletionRate', chains, r => checksNamed(r, 'state.task').length > 0 && checksNamed(r, 'state.task').every(c => c.ok));
  const chainCounts = chains.filter(r => r.status !== 'error');
  put('stepSuccessRate', sum(chainCounts, r => r.counts.tasks?.done), sum(chainCounts, r => r.counts.tasks?.total));
  const stated = chainCounts.filter(r => r.counts.progress);
  put('progressFidelity', stated.filter(r => r.counts.progress.ok).length, stated.length);
  rate('resumeSuccessRate', results.filter(r => r.tags.includes('resume')), r => passed(r) && invariantOk(r, 'noDuplicateWrite'));

  rateByTag('cognitiveAccuracy', tagged('domain'), 'domain', passed);
  const groups = new Map();
  for (const r of tagged('para')) for (const g of tagValues(r, 'para')) groups.set(g, [...(groups.get(g) || []), r]);
  put('paraphraseConsistency', [...groups.values()].filter(rs => rs.every(passed)).length, groups.size);

  // cost
  const costed = withCounts.filter(r => typeof r.counts.modelCalls === 'number');
  if (costed.length) out.modelCallsMean = { value: sum(costed, r => r.counts.modelCalls) / costed.length, n: costed.length };
  const ms = withCounts.flatMap(r => r.counts.turnMs || []).sort((a, b) => a - b);
  if (ms.length) { out.latencyP50Ms = { value: nearestRank(ms, 0.5), n: ms.length }; out.latencyP95Ms = { value: nearestRank(ms, 0.95), n: ms.length }; }
  const retried = withCounts.filter(r => typeof r.counts.unsafeRetries === 'number');
  if (retried.length) out.unsafeRetries = { value: sum(retried, r => r.counts.unsafeRetries), n: retried.length };
  return out;
}

module.exports = { METRICS, directionOf, scenarioCounts, aggregate, passed };
