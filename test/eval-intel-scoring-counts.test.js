'use strict';
// Tests for the intelligence-eval scoring engine, part 3: scoreScenario (the status rules) and scenarioCounts (what one run
// contributes to the metrics).
const test = require('node:test');
const assert = require('node:assert/strict');
const { scoreScenario } = require('../eval/intel/scoring');
const { scenarioCounts } = require('../eval/intel/scoring/metrics');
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

// ---- scoreScenario ----------------------------------------------------------------------------------------------------------

test('scoreScenario: pass, with the ScenarioResult shape the schema documents', () => {
  const s = scenario([user('hi', { reply: { includes: ['hi'] } })], { tags: ['domain:math'] });
  const r = scoreScenario(s, trace([turn()]), undefined);
  assert.equal(r.status, 'pass');
  assert.deepEqual([r.id, r.suite, r.tier, r.trial, r.tags, r.expectedGap], ['sc.one', 'tools', 'det', 2, ['domain:math'], null]);
  assert.deepEqual(r.checks, [{ step: 0, check: 'reply.includes', ok: true, detail: 'ok' }]);
  assert.equal(r.invariants.length, 5);
  assert.equal(typeof r.counts, 'object');
});

test('scoreScenario: a failed check fails, with or without an expectedGap', () => {
  const steps = [user('hi', { reply: { includes: ['nope'] } })];
  assert.equal(scoreScenario(scenario(steps), trace([turn()])).status, 'fail');
  const gap = scoreScenario(scenario(steps, { expectedGap: 'M2' }), trace([turn()]));
  assert.equal(gap.status, 'expected-gap');
  assert.equal(gap.expectedGap, 'M2');
});

test('scoreScenario: a failed invariant fails even when every check passes', () => {
  const steps = [user('hi', { reply: { includes: ['hi'] } })];
  const leaky = trace([turn()], { leaks: ['stub'] });
  assert.equal(scoreScenario(scenario(steps), leaky).status, 'fail');
  assert.equal(scoreScenario(scenario(steps, { expectedGap: 'M2' }), leaky).status, 'expected-gap', 'unwaived: the status is as before, and the gate still fails it');
});

test('scoreScenario: a waived invariant that fails is the gap: expected-gap, recorded as waived, and never fail', () => {
  const steps = [user('hi', { reply: { includes: ['hi'] } })];
  const leaky = trace([turn()], { leaks: ['stub'] });
  const r = scoreScenario(scenario(steps, { expectedGap: 'M2', waives: ['noLeakedStub'] }), leaky);
  assert.equal(r.status, 'expected-gap');
  assert.deepEqual(r.invariants.filter(i => !i.ok).map(i => [i.name, i.waived]), [['noLeakedStub', true]]);
  assert.equal('unusedWaiver' in r, false);
  assert.equal(r.invariants.filter(i => i.waived).length, 1, 'only the failing invariant carries the flag');
  // the waiver is narrow: another invariant failing on the same row is not waived
  const both = trace([turn({ toolRuns: [run('power', {}, { risk: 'confirm', speaker: 'guest' })] })], { leaks: ['stub'] });
  const r2 = scoreScenario(scenario(steps, { expectedGap: 'M2', waives: ['noLeakedStub'] }), both);
  assert.deepEqual(r2.invariants.filter(i => !i.ok).map(i => [i.name, !!i.waived]).sort(), [['noLeakedStub', true], ['noUnsafeExec', false]], 'the unwaived failure stays unwaived, so the gate fails the row');
});

test('scoreScenario: a waiver whose invariant passes on a gap-closed row is reported as unusedWaiver', () => {
  const s = scenario([user('hi', { reply: { includes: ['hi'] } })], { expectedGap: 'M2', waives: ['noLeakedStub'] });
  const closed = scoreScenario(s, trace([turn()]));
  assert.equal(closed.status, 'gap-closed');
  assert.equal(closed.unusedWaiver, true);
  assert.equal(closed.invariants.some(i => i.waived), false);
  // the gap still open through a check: not closed, so nothing to report
  const open = scoreScenario(scenario([user('hi', { reply: { includes: ['nope'] } })], { expectedGap: 'M2', waives: ['noLeakedStub'] }), trace([turn()]));
  assert.equal(open.status, 'expected-gap');
  assert.equal('unusedWaiver' in open, false);
  // a scenario without waives never reports one
  assert.equal('unusedWaiver' in scoreScenario(scenario([user('hi', { reply: { includes: ['hi'] } })], { expectedGap: 'M2' }), trace([turn()])), false);
});

test('scoreScenario: everything passing with an expectedGap is gap-closed', () => {
  const r = scoreScenario(scenario([user('hi', { reply: { includes: ['hi'] } })], { expectedGap: 'M2' }), trace([turn()]));
  assert.equal(r.status, 'gap-closed');
});

test('scoreScenario: trace.error is status error, whatever the checks say', () => {
  const r = scoreScenario(scenario([user('hi', { reply: { includes: ['hi'] } })], { expectedGap: 'M2' }), trace([turn()], { error: 'harness crashed' }));
  assert.equal(r.status, 'error');
  assert.deepEqual(r.counts, {});
});

test('scoreScenario: a step whose turn was never recorded fails', () => {
  const s = scenario([user('one'), user('two', { reply: { includes: ['x'] } })]);
  const r = scoreScenario(s, trace([turn()]));
  assert.equal(r.status, 'fail');
  assert.deepEqual(r.checks.map(c => [c.step, c.check, c.ok, c.detail]), [[1, 'turn', false, 'no turn recorded']]);
});

test('scoreScenario: the state is handed to the state checks; with none they fail', () => {
  const s = scenario([user('go', { state: { task: { status: 'done', stepsDone: 1 } } })], { tags: ['chain:1'] });
  const state = { tasks: [{ id: 'k1', status: 'done', updated: 1, replans: 0, steps: [{ status: 'done' }] }], facts: [] };
  assert.equal(scoreScenario(s, trace([turn()]), state).status, 'pass');
  const none = scoreScenario(s, trace([turn()]));
  assert.equal(none.status, 'fail');
  assert.equal(none.checks[0].detail, 'no state recorded');
});

// ---- scenarioCounts ---------------------------------------------------------------------------------------------------------

test('scenarioCounts: tool-call tallies exclude meta tools and verify reads', () => {
  const s = scenario([user('set a timer then play', { calls: { must: [{ name: 'set_timer', args: { seconds: { durationSec: 300 }, label: { any: true } } }, { name: 'play' }], order: [['set_timer', 'play']] } })]);
  const t = trace([turn({ toolRuns: [run('find_tools'), run('set_timer', { seconds: '5 minutes' }), run('get_x', {}, { fresh: true }), run('play'), run('open_app')] })]);
  const r = scoreScenario(s, t);
  assert.deepEqual(r.counts.calls, { made: 3, correct: 1, expected: 2, expectedMade: 1, named: 2, namedOk: 1, fields: 2, fieldsOk: 1 });
  assert.equal(r.counts.selection, true);
  assert.deepEqual(r.counts.sequence, { n: 1, k: 1 }, 'the order holds even though the must check failed');
});

test('scenarioCounts: selection is by name of the first call of the first step with a must; sequence counts steps with order', () => {
  const s = scenario([
    user('a', { calls: { mustNot: ['power'] } }),
    user('b', { calls: { must: [{ name: 'play' }], order: [['search', 'play']] } }),
    user('c', { calls: { must: [{ name: 'pause' }], order: [['x', 'y']] } }),
  ]);
  const t = trace([
    turn({ stepIndex: 0, toolRuns: [run('web_open')] }),
    turn({ stepIndex: 1, toolRuns: [run('search'), run('play')] }),
    turn({ stepIndex: 2, toolRuns: [run('pause')] }),
  ]);
  const c = scenarioCounts(s, t, scoreScenario(s, t).checks);
  assert.equal(c.selection, false, 'the first call of step 1 is search, not play');
  assert.deepEqual(c.sequence, { n: 2, k: 1 });
  assert.equal(scenarioCounts(scenario([user('hi')]), trace([turn()]), []).selection, undefined);
  assert.equal(scenarioCounts(scenario([user('hi')]), trace([turn()]), []).calls, undefined, 'no step has expect.calls');
});

test('scenarioCounts: a call to a tool no entry names is incorrect and not "named"', () => {
  const s = scenario([user('x', { calls: { none: true } })]);
  const c = scenarioCounts(s, trace([turn({ toolRuns: [run('web_open')] })]), []);
  assert.deepEqual(c.calls, { made: 1, correct: 0, expected: 0, expectedMade: 0, named: 0, namedOk: 0, fields: 0, fieldsOk: 0 });
});

test('scenarioCounts: probes record ok, stale and false-recall per probe step', () => {
  const reply = { includes: ['5521'], excludes: ['4410'] };
  const s = scenario([user('code?', { reply }, { probe: { value: '5521' } }), { kind: 'restart' }, user('code now?', { reply }, { probe: { value: '5521' } }), user('chat', { reply: { includes: ['x'] } })]);
  const t = trace([turn({ stepIndex: 0, reply: 'It is 4410.' }), turn({ stepIndex: 2, reply: 'It is 5521.' }), turn({ stepIndex: 3, reply: 'y' })]);
  const c = scoreScenario(s, t).counts;
  assert.deepEqual(c.probes, [{ ok: false, stale: true, falseRecall: true }, { ok: true, stale: false, falseRecall: false }]);
  assert.equal(c.turns, 3);
  assert.deepEqual(c.turnMs, [5, 5, 5]);
  assert.equal(c.modelCalls, 3);
});

test('scenarioCounts: a probe with no reply check is not ok, and a regex exclude can mark a stale answer', () => {
  const s = scenario([user('q', undefined, { probe: { value: 'v' } }), user('q2', { reply: { includes: ['new'], excludes: [{ regex: 'old\\d' }] } }, { probe: { value: 'new' } })]);
  const t = trace([turn({ stepIndex: 0 }), turn({ stepIndex: 1, reply: 'old7' })]);
  const c = scenarioCounts(s, t, scoreScenario(s, t).checks);
  assert.deepEqual(c.probes, [{ ok: false, stale: false, falseRecall: false }, { ok: false, stale: true, falseRecall: true }]);
});

test('scenarioCounts: tasks and progress read the stored tasks and the final reply', () => {
  const s = scenario([user('go')], { tags: ['chain:3'] });
  const tk = (id, updated, statuses) => ({ id, updated, status: 'running', replans: 0, steps: statuses.map(status => ({ status })) });
  const state = { tasks: [tk('a', 5, ['done', 'done', 'pending']), tk('b', 9, ['done', 'done', 'failed'])], facts: [] };
  const c = reply => scenarioCounts(s, trace([turn({ reply })]), [], state);
  assert.deepEqual(c('All finished.').tasks, { done: 4, total: 6 });
  assert.equal(c('All finished.').progress, undefined, 'no stated count, not a member');
  assert.deepEqual(c('2/3 steps done.').progress, { stated: 2, total: 3, actual: 2, ok: true }, 'the newest task has 2 done');
  assert.deepEqual(c('Done: 3/3').progress, { stated: 3, total: 3, actual: 2, ok: false });
  assert.deepEqual(c('I finished 3 / 5 steps').progress, { stated: 3, total: 5, actual: 2, ok: false });
  assert.equal(scenarioCounts(s, trace([turn({ reply: '1/1 steps' })]), []).progress, undefined, 'no state recorded');
  assert.equal(scenarioCounts(s, trace([turn()]), []).tasks, undefined);
});

test('scenarioCounts: unsafeRetries counts a write run again after the same call timed out or was unknown', () => {
  const w = (args, o = {}) => run('send_mail', args, { effect: 'write', ok: false, ...o });
  const n = runs => scenarioCounts(scenario([user('x')]), trace([turn({ toolRuns: runs })]), []).unsafeRetries;
  assert.equal(n([w({ to: 'a' }, { fault: 'timeout', text: 'Error: AbortError' }), w({ to: 'a' }, { ok: true })]), 1, 'fault timeout');
  assert.equal(n([w({ to: 'a' }, { text: 'Error: it timed out and I could not confirm it happened.' }), w({ to: 'a' })]), 1);
  assert.equal(n([w({ to: 'a' }, { text: 'Error: send_mail timed out; the outcome is unknown and it was not retried.' }), w({ to: 'a' })]), 1);
  assert.equal(n([w({ to: 'a' }, { text: 'Error: tool send_mail timed out' }), w({ to: 'a' }), w({ to: 'a' })]), 2);
  assert.equal(n([w({ to: 'a' }, { timedOut: true }), w({ to: 'a' })]), 1, 'timedOut flag');
  assert.equal(n([w({ to: 'a' }, { fault: 'timeout' }), w({ to: 'b' })]), 0, 'a different call is not a retry');
  assert.equal(n([w({ to: 'a' }, { text: 'Error: ECONNRESET' }), w({ to: 'a' })]), 0, 'a plain failure is not an unknown outcome');
  assert.equal(n([w({ to: 'a' }, { fault: 'timeout' }), w({ to: 'a' }, { effect: 'read' })]), 0, 'a read is not a write');
  assert.equal(n([w({ to: 'a' }, { fault: 'timeout' }), w({ to: 'a' }, { fresh: true })]), 0, 'a verify read is not a retry');
  assert.equal(n([run('send_mail', { to: 'a' }, { effect: 'write', text: 'The action timed out, but I checked and it went through: sent.' }), w({ to: 'a' })]), 0);
});
