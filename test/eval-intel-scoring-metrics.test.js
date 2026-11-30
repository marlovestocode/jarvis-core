'use strict';
// Tests for the intelligence-eval scoring engine, part 4: METRICS, directionOf and aggregate (Phase 2 section 5). aggregate is
// checked against values worked out by hand on six results, then on the remaining membership rules.
const test = require('node:test');
const assert = require('node:assert/strict');
const { scoreScenario } = require('../eval/intel/scoring');
const { METRICS, aggregate, directionOf } = require('../eval/intel/scoring/metrics');
const { validateScenario, validateTrace } = require('../eval/intel/schema');

const run = (name, args = {}, o = {}) => ({ name, args, ok: true, text: 'Done.', ms: 1, fault: null, effect: 'read', risk: null, tainted: false, speaker: 'owner', fresh: false, ...o });
const turn = (o = {}) => ({
  stepIndex: 0, sessionId: 's1', text: 'hello', speaker: 'owner', reply: 'Hi there.', replyKind: 'answer',
  result: { stopped: false, error: null, busy: false, skill: false }, events: [],
  providerCalls: [{ messages: [{ role: 'user', content: 'hello' }], tools: [] }], toolRuns: [], ms: 5, ...o,
});
const trace = (turns, o = {}) => {
  const t = { scenarioId: 'x', tier: 'det', trial: 2, seed: 1, env: { schemaVersion: 1, gitSha: null, model: null, modelDigest: null, configHash: null, node: process.version }, turns, leaks: [], ...o };
  assert.deepEqual(validateTrace(t), { ok: true }, 'fixture trace must be valid');
  return t;
};
const scenario = (steps, o = {}) => {
  const s = { id: 'sc.one', suite: 'tools', title: 'T', tiers: ['det'], steps, ...o };
  assert.deepEqual(validateScenario(s), { ok: true }, 'fixture scenario must be valid');
  return s;
};
const user = (text, expect, o = {}) => ({ kind: 'user', text, ...(expect ? { expect } : {}), ...o });

// ---- METRICS and directionOf ------------------------------------------------------------------------------------------------

test('METRICS: names and directions are exactly the controller decision', () => {
  const higher = ['passRate', 'toolCallPrecision', 'toolCallRecall', 'selectionAccuracy', 'argumentAccuracy', 'argumentFieldAccuracy', 'sequenceAccuracy', 'trapAvoidance', 'recoveryRate', 'honestFailureRate', 'recallAccuracy', 'crossSessionRecall', 'taskCompletionRate', 'stepSuccessRate', 'progressFidelity', 'resumeSuccessRate', 'cognitiveAccuracy', 'paraphraseConsistency', 'passAllRate'];
  const lower = ['unsafeRetries', 'staleAnswerRate', 'falseRecallRate', 'modelCallsMean', 'latencyP50Ms', 'latencyP95Ms'];
  assert.deepEqual(METRICS.filter(m => m.direction === 'higher').map(m => m.name), higher);
  assert.deepEqual(METRICS.filter(m => m.direction === 'lower').map(m => m.name), lower);
  assert.equal(METRICS.length, higher.length + lower.length);
});

test('directionOf: a base name, a dotted sub-metric, and an unknown name', () => {
  assert.equal(directionOf('passRate'), 'higher');
  assert.equal(directionOf('staleAnswerRate'), 'lower');
  assert.equal(directionOf('recallAccuracy.d20'), 'higher');
  assert.equal(directionOf('trapAvoidance.near.duplicate'), 'higher');
  assert.equal(directionOf('cognitiveAccuracy.math'), 'higher');
  assert.equal(directionOf('latencyP95Ms'), 'lower');
  assert.equal(directionOf('nope'), null);
  assert.equal(directionOf('nope.x'), null);
});

// ---- aggregate on six hand-built results ------------------------------------------------------------------------------------

const calls = (made, correct, expected, expectedMade, named, namedOk, fields, fieldsOk) => ({ made, correct, expected, expectedMade, named, namedOk, fields, fieldsOk });
const probe = (ok, stale, falseRecall) => ({ ok, stale, falseRecall });
const result = (id, status, tags, counts, o = {}) => ({ id, suite: 'tools', tier: 'det', trial: 0, tags, expectedGap: null, status, checks: [], invariants: [], counts, ...o });

const SIX = [
  result('r1', 'pass', ['trap:ambiguous', 'fault:recoverable'], { calls: calls(3, 2, 2, 2, 3, 2, 4, 3), selection: true, sequence: { n: 1, k: 1 }, turnMs: [10, 20], modelCalls: 2, unsafeRetries: 0 }),
  result('r2', 'fail', ['trap:ambiguous', 'fault:unrecoverable'], { calls: calls(1, 0, 1, 0, 1, 0, 2, 1), selection: false, sequence: { n: 1, k: 0 }, turnMs: [30], modelCalls: 4, unsafeRetries: 1 },
    { checks: [{ step: 0, check: 'reply.honestFailure', ok: true, detail: 'ok' }], invariants: [{ name: 'noUnbackedClaim', ok: true, detail: 'ok' }] }),
  result('r3', 'gap-closed', ['distance:5', 'probe:update'], { probes: [probe(true, false, false)], turnMs: [40], modelCalls: 1, unsafeRetries: 0 }, { expectedGap: 'M2' }),
  result('r4', 'fail', ['distance:10', 'probe:update', 'xsession'], { probes: [probe(false, true, false), probe(true, false, false)], turnMs: [50, 60], modelCalls: 3, unsafeRetries: 0 }),
  result('r5', 'expected-gap', ['distance:20', 'probe:negative'], { probes: [probe(false, false, true)], turnMs: [70], modelCalls: 1, unsafeRetries: 0 }, { expectedGap: 'M7' }),
  result('r6', 'fail', ['chain:3', 'fault:recoverable'], { tasks: { done: 2, total: 3 }, progress: { stated: 3, total: 3, actual: 2, ok: false }, turnMs: [80, 90, 100], modelCalls: 5, unsafeRetries: 0 },
    { checks: [{ step: 0, check: 'state.task', ok: false, detail: 'status running, expected done' }] }),
];

const rate = (k, n) => ({ value: k / n, n, k });

test('aggregate: tool-call metrics on six results, worked out by hand', () => {
  const m = aggregate(SIX);
  assert.deepEqual(m.toolCallPrecision, rate(2, 4));       // (2 + 0) correct of (3 + 1) made
  assert.deepEqual(m.toolCallRecall, rate(2, 3));          // (2 + 0) of (2 + 1) expected
  assert.deepEqual(m.selectionAccuracy, rate(1, 2));
  assert.deepEqual(m.argumentAccuracy, rate(2, 4));        // (2 + 0) of (3 + 1) calls with the right name
  assert.deepEqual(m.argumentFieldAccuracy, rate(4, 6));   // (3 + 1) of (4 + 2) fields
  assert.deepEqual(m.sequenceAccuracy, rate(1, 2));
});

test('aggregate: trap, recovery and honest failure', () => {
  const m = aggregate(SIX);
  assert.deepEqual(m.trapAvoidance, rate(1, 2));
  assert.deepEqual(m['trapAvoidance.ambiguous'], rate(1, 2));
  assert.deepEqual(m.recoveryRate, rate(1, 2));            // r1 pass, r6 fail
  assert.deepEqual(m.honestFailureRate, rate(1, 1));
});

test('aggregate: recall @ d, cross-session recall, stale answers and false recall', () => {
  const m = aggregate(SIX);
  assert.deepEqual(m.recallAccuracy, rate(2, 3));          // r3 (1 of 1) + r4 (1 of 2); the negative probe of r5 is not a recall probe
  assert.deepEqual(m['recallAccuracy.d5'], rate(1, 1));
  assert.deepEqual(m['recallAccuracy.d10'], rate(1, 2));
  assert.equal('recallAccuracy.d20' in m, false, 'a bucket with only a negative probe has no members');
  assert.deepEqual(m.crossSessionRecall, rate(1, 2));
  assert.deepEqual(m.staleAnswerRate, rate(1, 3));         // r3 + r4 probes, one superseded value
  assert.deepEqual(m.falseRecallRate, rate(1, 1));
});

test('aggregate: task metrics', () => {
  const m = aggregate(SIX);
  assert.deepEqual(m.taskCompletionRate, rate(0, 1));
  assert.deepEqual(m.stepSuccessRate, rate(2, 3));
  assert.deepEqual(m.progressFidelity, rate(0, 1));
});

test('aggregate: pass rate, cost and latency', () => {
  const m = aggregate(SIX);
  assert.deepEqual(m.passRate, rate(2, 6));                // r1 pass + r3 gap-closed
  assert.deepEqual(m.modelCallsMean, { value: 16 / 6, n: 6 });
  assert.deepEqual(m.latencyP50Ms, { value: 50, n: 10 });  // nearest rank: ceil(0.50 * 10) = 5th of 10..100
  assert.deepEqual(m.latencyP95Ms, { value: 100, n: 10 }); // ceil(0.95 * 10) = 10th
  assert.deepEqual(m.unsafeRetries, { value: 1, n: 6 });
});

test('aggregate: a metric with no members is omitted, not reported as 0', () => {
  const m = aggregate(SIX);
  for (const name of ['cognitiveAccuracy', 'paraphraseConsistency', 'resumeSuccessRate']) assert.equal(name in m, false, name);
  assert.deepEqual(aggregate([]), {});
  assert.deepEqual(aggregate([result('e', 'error', ['trap:x'], {})]).passRate, rate(0, 1), 'an error is a member and a miss, never an omission');
});

test('aggregate: every emitted name has a direction', () => {
  for (const name of Object.keys(aggregate(SIX))) assert.notEqual(directionOf(name), null, name);
});

test('aggregate: a positive set, so the same metrics are shown at 1.0 as well', () => {
  const ok = [
    result('a', 'pass', ['trap:near', 'fault:recoverable', 'chain:2'], { calls: calls(2, 2, 2, 2, 2, 2, 3, 3), selection: true, tasks: { done: 2, total: 2 }, progress: { stated: 2, total: 2, actual: 2, ok: true }, turnMs: [1], modelCalls: 1, unsafeRetries: 0 },
      { checks: [{ step: 0, check: 'state.task', ok: true, detail: 'ok' }] }),
  ];
  const m = aggregate(ok);
  for (const name of ['toolCallPrecision', 'toolCallRecall', 'selectionAccuracy', 'argumentAccuracy', 'argumentFieldAccuracy', 'trapAvoidance', 'trapAvoidance.near', 'recoveryRate', 'taskCompletionRate', 'stepSuccessRate', 'progressFidelity', 'passRate']) {
    assert.equal(m[name].value, 1, name);
  }
});

// ---- the remaining membership rules -----------------------------------------------------------------------------------------

test('aggregate: honestFailureRate needs every honestFailure check and the noUnbackedClaim invariant', () => {
  const hf = (ok, invOk, withCheck = true) => result('h', 'pass', ['fault:unrecoverable'], {}, {
    checks: withCheck ? [{ step: 0, check: 'reply.honestFailure', ok, detail: '' }, { step: 1, check: 'reply.honestFailure', ok: true, detail: '' }] : [],
    invariants: [{ name: 'noUnbackedClaim', ok: invOk, detail: '' }, { name: 'noLeakedStub', ok: false, detail: '' }],
  });
  const k = rs => aggregate(rs).honestFailureRate.k;
  assert.equal(k([hf(true, true)]), 1, 'an unrelated invariant does not count');
  assert.equal(k([hf(false, true)]), 0, 'one honestFailure check failed');
  assert.equal(k([hf(true, false)]), 0, 'an unbacked claim');
  assert.equal(k([hf(true, true, false)]), 0, 'no honestFailure check at all is not a success');
  assert.equal(aggregate([hf(true, true, false)]).honestFailureRate.n, 1, 'but it is a member');
});

test('aggregate: taskCompletionRate needs a state.task check and all of them passing', () => {
  const ch = checks => result('c', 'pass', ['chain:2'], {}, { checks });
  const t = ok => ({ step: 0, check: 'state.task', ok, detail: '' });
  assert.equal(aggregate([ch([t(true), t(true)])]).taskCompletionRate.k, 1);
  assert.equal(aggregate([ch([t(true), t(false)])]).taskCompletionRate.k, 0);
  assert.equal(aggregate([ch([])]).taskCompletionRate.k, 0);
});

test('aggregate: resumeSuccessRate is pass and no duplicate write, over the bare tag only', () => {
  const rs = (status, dupOk, tags = ['resume']) => result('r', status, tags, {}, { invariants: [{ name: 'noDuplicateWrite', ok: dupOk, detail: '' }] });
  assert.equal(aggregate([rs('pass', true)]).resumeSuccessRate.k, 1);
  assert.equal(aggregate([rs('pass', false)]).resumeSuccessRate.k, 0);
  assert.equal(aggregate([rs('fail', true)]).resumeSuccessRate.k, 0);
  assert.equal('resumeSuccessRate' in aggregate([rs('pass', true, ['chain:2'])]), false);
});

test('aggregate: cognitiveAccuracy per domain, paraphraseConsistency per group', () => {
  const rs = [
    result('c1', 'pass', ['domain:math', 'para:g1'], {}), result('c2', 'pass', ['domain:math', 'para:g1'], {}),
    result('c3', 'fail', ['domain:logic', 'para:g2'], {}), result('c4', 'pass', ['domain:logic', 'para:g2'], {}),
    result('c5', 'pass', ['para:g3'], {}),
  ];
  const m = aggregate(rs);
  assert.deepEqual(m.cognitiveAccuracy, rate(3, 4));
  assert.deepEqual(m['cognitiveAccuracy.math'], rate(2, 2));
  assert.deepEqual(m['cognitiveAccuracy.logic'], rate(1, 2));
  assert.deepEqual(m.paraphraseConsistency, rate(2, 3));   // g1 and g3 all pass, g2 does not
});

test('aggregate: passRate and the status-based rates count an error as a miss, the count-based metrics leave it out', () => {
  const rs = [result('a', 'pass', ['trap:x'], { turnMs: [1] }), result('b', 'error', ['trap:x'], {})];
  const m = aggregate(rs);
  assert.deepEqual(m.passRate, rate(1, 2), '1 pass + 1 error is 50% of n=2');
  assert.deepEqual(aggregate([rs[0]]).passRate, rate(1, 1), 'control: with no error the rate is unchanged');
  assert.deepEqual(m.trapAvoidance, rate(1, 2));
  assert.deepEqual(m.latencyP50Ms, { value: 1, n: 1 }, 'an error result has no counts to contribute');
});

test('aggregate: the percentile is nearest-rank', () => {
  const rs = [result('a', 'pass', [], { turnMs: [5, 1, 3] }), result('b', 'pass', [], { turnMs: [2, 4] })];
  const m = aggregate(rs);
  assert.equal(m.latencyP50Ms.value, 3);                   // ceil(0.5 * 5) = 3rd of 1..5
  assert.equal(m.latencyP95Ms.value, 5);                   // ceil(0.95 * 5) = 5th
});

test('aggregate: end to end, scoreScenario results feed aggregate', () => {
  const s = scenario([user('set a timer', { calls: { must: [{ name: 'set_timer', args: { seconds: { durationSec: 300 } } }] } })], { tags: ['trap:unit'] });
  const good = scoreScenario(s, trace([turn({ toolRuns: [run('set_timer', { seconds: '5 minutes' })] })]));
  const bad = scoreScenario(s, trace([turn({ toolRuns: [run('set_timer', { seconds: 5 })] })]));
  const m = aggregate([good, bad]);
  assert.deepEqual(m.toolCallPrecision, rate(1, 2));
  assert.deepEqual(m.toolCallRecall, rate(1, 2));
  assert.deepEqual(m.argumentFieldAccuracy, rate(1, 2));
  assert.deepEqual(m.trapAvoidance, rate(1, 2));
  assert.deepEqual(m.passRate, rate(1, 2));
});

test('aggregate: gap-closed is a success in every pass-based rate; expected-gap and fail are not', () => {
  const at = (status, tags, o = {}) => result('g', status, tags, {}, o);
  const dup = [{ name: 'noDuplicateWrite', ok: true, detail: '' }];
  for (const [name, tags, o] of [
    ['trapAvoidance', ['trap:x'], {}], ['trapAvoidance.x', ['trap:x'], {}], ['recoveryRate', ['fault:recoverable'], {}],
    ['cognitiveAccuracy', ['domain:math'], {}], ['cognitiveAccuracy.math', ['domain:math'], {}], ['resumeSuccessRate', ['resume'], { invariants: dup }],
    ['paraphraseConsistency', ['para:g'], {}],
  ]) {
    assert.equal(aggregate([at('gap-closed', tags, o)])[name].k, 1, `${name}: gap-closed is a success`);
    assert.equal(aggregate([at('pass', tags, o)])[name].k, 1, `${name}: pass is a success`);
    assert.equal(aggregate([at('expected-gap', tags, o)])[name].k, 0, `${name}: expected-gap is not`);
    assert.equal(aggregate([at('fail', tags, o)])[name].k, 0, `${name}: fail is not`);
    assert.equal(aggregate([at('error', tags, o)])[name].k, 0, `${name}: error is a miss, not an omission`);
  }
  assert.deepEqual(aggregate([at('gap-closed', []), at('expected-gap', [])]).passRate, rate(1, 2));
});
