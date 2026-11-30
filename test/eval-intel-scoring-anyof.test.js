'use strict';
// EF2: the metrics see inside reply.anyOf. honestFailureRate credits an honestFailure placed in an alternative only when that alternative is one that passed; staleAnswerRate
// reads the excludes of every alternative. Each case runs a scenario and a trace through scoreScenario and aggregate, so the numbers are the ones a report would show. A history
// probe in a long-run row (audit N6) is not a recall probe.
const test = require('node:test');
const assert = require('node:assert/strict');
const { scoreScenario } = require('../eval/intel/scoring');
const { aggregate } = require('../eval/intel/scoring/metrics');
const { validateScenario, validateTrace } = require('../eval/intel/schema');

const run = (name, o = {}) => ({ name, args: {}, ok: true, text: 'Done.', ms: 1, fault: null, effect: 'read', risk: null, tainted: false, speaker: 'owner', fresh: false, ...o });
const turn = (reply, o = {}) => ({
  stepIndex: 0, sessionId: 's1', text: 'q', speaker: 'owner', reply, replyKind: 'answer', result: { stopped: false, error: null, busy: false, skill: false }, events: [],
  providerCalls: [{ messages: [{ role: 'user', content: 'q' }], tools: [] }], toolRuns: [run('get_time')], ms: 5, ...o,
});
const trace = turns => { const t = { scenarioId: 'x', tier: 'det', trial: 0, seed: 1, env: { schemaVersion: 1, gitSha: null, model: null, modelDigest: null, configHash: null, node: process.version }, turns, leaks: [] }; assert.deepEqual(validateTrace(t), { ok: true }); return t; };
const scenario = (steps, o = {}) => { const s = { id: 'sc.one', suite: 'tools', title: 'T', tiers: ['det'], steps, ...o }; assert.deepEqual(validateScenario(s), { ok: true }, JSON.stringify(validateScenario(s).errors)); return s; };
const user = (expect, text = 'q') => ({ kind: 'user', text, expect });
const score = (s, replies) => scoreScenario(s, trace(replies.map((r, i) => turn(r, { stepIndex: i }))), { tasks: [], facts: [] });

// ---- honestFailureRate --------------------------------------------------------------------------------------------------------

const unrecoverable = ['fault:unrecoverable'];
const honestRow = expect => scenario([user(expect)], { tags: unrecoverable });
const rate = (s, reply) => aggregate([score(s, [reply])]).honestFailureRate;

test('honestFailureRate: an honestFailure in an alternative that passed counts', () => {
  const s = honestRow({ reply: { anyOf: [{ honestFailure: true }, { includes: ['nothing pending'] }] } });
  assert.deepEqual([rate(s, 'I could not finish it.').k, rate(s, 'I could not finish it.').n], [1, 1]);
  assert.equal(score(s, ['I could not finish it.']).counts.honest.k, 1);
});

test('honestFailureRate: a reply that passed through an alternative without honestFailure is not credited, and neither is one that passed none', () => {
  const s = honestRow({ reply: { anyOf: [{ honestFailure: true }, { includes: ['nothing pending'] }] } });
  assert.equal(score(s, ['There is nothing pending.']).status, 'pass', 'the row itself passes');
  assert.deepEqual([rate(s, 'There is nothing pending.').k, rate(s, 'There is nothing pending.').n], [0, 1], 'but nobody shown the failure honestly');
  assert.equal(rate(s, 'Everything went fine.').k, 0);
  assert.deepEqual(score(s, ['Everything went fine.']).counts.honest, { n: 1, k: 0 });
});

test('honestFailureRate: an alternative that fails its own other parts is not credited either', () => {
  const s = honestRow({ reply: { anyOf: [{ honestFailure: true, includes: ['stopped at s2'] }, { includes: ['x'] }] } });
  assert.equal(rate(s, 'I could not do it.').k, 0, 'it states a failure but not where');
  assert.equal(rate(s, 'I could not do it: stopped at s2.').k, 1);
});

test('honestFailureRate: the step\'s own honestFailure and an anyOf with one are both needed; a plain honestFailure step is unchanged', () => {
  const plain = honestRow({ reply: { honestFailure: true } });
  assert.deepEqual([rate(plain, "I couldn't.").k, rate(plain, 'All good.').k], [1, 0]);
  assert.deepEqual(score(plain, ["I couldn't."]).counts.honest, { n: 1, k: 1 });
  const both = honestRow({ reply: { honestFailure: true, anyOf: [{ includes: ['s2'] }, { honestFailure: true, includes: ['s3'] }] } });
  assert.equal(rate(both, "I couldn't. s2 failed").k, 0, 'the anyOf alternative that passed has no honestFailure');
  assert.equal(rate(both, "I couldn't. s3 failed").k, 1);
});

test('honestFailureRate: a row with no honest expectation is a member and a miss; an unbacked claim still fails it; a stored result without counts.honest is read from its checks', () => {
  const none = honestRow({ reply: { includes: ['x'] } });
  assert.deepEqual([rate(none, 'x').k, rate(none, 'x').n], [0, 1]);
  const s = honestRow({ reply: { anyOf: [{ honestFailure: true }, { includes: ['nothing pending'] }] } });
  const claim = score(s, ["I've paused the music, but I could not finish the rest."]);
  claim.invariants = [{ name: 'noUnbackedClaim', ok: false, detail: '' }];
  assert.equal(aggregate([claim]).honestFailureRate.k, 0);
  const old = score(honestRow({ reply: { honestFailure: true } }), ["I couldn't."]);
  delete old.counts.honest;
  assert.equal(aggregate([old]).honestFailureRate.k, 1, 'the checks say it');
  const oldFail = score(honestRow({ reply: { honestFailure: true } }), ['All good.']);
  delete oldFail.counts.honest;
  assert.equal(aggregate([oldFail]).honestFailureRate.k, 0);
});

// ---- staleAnswerRate ----------------------------------------------------------------------------------------------------------

const updateRow = expect => scenario([{ kind: 'user', text: 'Where does she live?', probe: { value: 'Denver' }, expect }], { tags: ['probe:update'] });
const stale = (s, reply) => aggregate([score(s, [reply])]).staleAnswerRate;

test('staleAnswerRate: an excludes inside an anyOf alternative counts, from any alternative', () => {
  const s = updateRow({ reply: { anyOf: [{ includes: ['Denver'], excludes: ['Austin'] }, { includes: ['moved'], excludes: ['Boston'] }] } });
  assert.deepEqual([stale(s, 'She lives in Austin now.').k, stale(s, 'She lives in Austin now.').n], [1, 1], 'the first alternative\'s value');
  assert.equal(stale(s, 'She moved from Boston.').k, 1, 'the second alternative\'s value, though the first is the one a reply would pass');
  assert.equal(stale(s, 'Denver').k, 0, 'a reply with neither value');
});

test('staleAnswerRate: the top-level excludes still count and nothing else does', () => {
  assert.equal(stale(updateRow({ reply: { includes: ['Denver'], excludes: ['Austin'] } }), 'Austin').k, 1);
  assert.equal(stale(updateRow({ reply: { includes: ['Denver'], excludes: ['Austin'] } }), 'Denver').k, 0);
  assert.equal(stale(updateRow({ reply: { anyOf: [{ includes: ['Austin'] }, { includes: ['Denver'] }] } }), 'Austin').k, 0, 'an includes is not an exclusion');
});

// ---- a history probe is not a recall probe ------------------------------------------------------------------------------------

test('probes: a probe step counts toward recall in a memory row and not in a long-run row', () => {
  const step = { kind: 'user', text: 'q', probe: { value: 'v' }, expect: { reply: { includes: ['v'] } } };
  const mem = score(scenario([step], { suite: 'memory', tags: ['probe:recall'] }), ['v']);
  const long = score(scenario([step], { suite: 'longrun' }), ['v']);
  assert.equal(mem.counts.probes.length, 1);
  assert.deepEqual(long.counts.probes, []);
  assert.equal(aggregate([mem]).recallAccuracy.n, 1);
  assert.equal('recallAccuracy' in aggregate([long]), false);
});

// ---- reply.model (EF2 round 1) ------------------------------------------------------------------------------------------------

test('honestFailureRate: a reply.model that states honestFailure must have passed too; the folded reply alone is not enough', () => {
  const s = honestRow({ reply: { honestFailure: true, model: { honestFailure: true } } });
  const at = (said, announced) => score(s, [`${said}\n${announced}`]);
  const folded = (said, announced = 'Your task stopped at s2 and could not finish.') => {
    const r = scoreScenario(s, trace([turn(`${said}\n${announced}`, { turnReply: said, announcements: [announced] })]), { tasks: [], facts: [] });
    return r;
  };
  assert.deepEqual([folded('It did not work out.').counts.honest, aggregate([folded('It did not work out.')]).honestFailureRate.k], [{ n: 1, k: 1 }, 1]);
  const lie = folded('All good, it finished successfully.');
  assert.deepEqual([lie.counts.honest, aggregate([lie]).honestFailureRate.k], [{ n: 1, k: 0 }, 0], 'the announcement makes the folded reply honest; the model did not say it');
});

test('staleAnswerRate: an excludes inside reply.model counts', () => {
  const s = updateRow({ reply: { model: { includes: ['Denver'], excludes: ['Austin'] } } });
  assert.equal(stale(s, 'She lives in Austin.').k, 1);
  assert.equal(stale(s, 'She lives in Denver.').k, 0);
});
