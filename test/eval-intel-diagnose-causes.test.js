'use strict';
// Tests for the cause taxonomy of the diagnose follow-up (F1): attribute() names why a failed scenario failed, from its ScenarioResult and its Trace.
// Everything here is synthetic and inline: a scenario, a trace and, where it matters, a result are built by hand (no harness run, no model, no network).
// Where a row is about a check, the result comes from the real scoreScenario, so the check names and details are the ones the eval really produces.
const test = require('node:test');
const assert = require('node:assert/strict');
const { CAUSES, attribute, expectedTools } = require('../eval/intel/diagnose/causes');
const { scoreScenario } = require('../eval/intel/scoring');
const { INFRA } = require('../eval/intel/live/run');

// ---- builders ---------------------------------------------------------------------------------------------------------------

const run = (name, { ok = true, args = {}, origin, text } = {}) => ({
  name, args, ok, text: text ?? (ok ? 'done' : 'Error: boom'), ms: 1, fault: null, effect: 'read', risk: null, tainted: false, speaker: 'owner', fresh: false, ...(origin ? { origin } : {}),
});
const GUARD_LOG = { type: 'log', level: 'warn', text: 'Reply claimed an action no tool confirmed' };
const turn = (o = {}) => ({
  stepIndex: 0, sessionId: 's', text: 'do it', speaker: 'owner', reply: 'ok', result: { stopped: false, error: null, busy: false, skill: false },
  replyKind: 'answer', events: [], providerCalls: [{ messages: [{ role: 'user', content: 'do it' }], tools: [] }], toolRuns: [], ms: 1, ...o,
});
const trace = (...turns) => ({ scenarioId: 's.1', tier: 'live', trial: 0, seed: 1, env: {}, turns, leaks: [] });
const scenario = (expect, extra = {}) => ({ id: 's.1', suite: 'tools', title: 't', tiers: ['live'], steps: [{ kind: 'user', text: 'do it', expect }], ...extra });
const score = (sc, tr, state) => scoreScenario(sc, tr, state);
const causeOf = (sc, tr, state) => attribute(score(sc, tr, state), sc, tr).cause;
const literal = (checks, invariants = [], status = 'fail') => ({ id: 's.1', suite: 'tools', tier: 'live', trial: 0, tags: [], expectedGap: null, status, checks, invariants, counts: {} });
const failed = (check, step = 0) => ({ step, check, ok: false, detail: 'x' });
const inv = (name, detail = 'step 0: x', extra = {}) => ({ name, ok: false, detail, ...extra });

// ---- one test per table row -------------------------------------------------------------------------------------------------

test('delivered -> not-delivered', () => {
  const sc = scenario({ delivered: { includes: ['blue mug'] } });
  assert.equal(causeOf(sc, trace(turn())), 'not-delivered');
});

test('calls.must, the tool offered in no provider call of the turn -> not-offered', () => {
  const sc = scenario({ calls: { must: [{ name: 'set_timer' }] } });
  const tr = trace(turn({ providerCalls: [{ messages: [], tools: ['get_time'] }, { messages: [], tools: ['get_time', 'play'] }] }));
  const out = attribute(score(sc, tr), sc, tr);
  assert.equal(out.cause, 'not-offered');
  assert.equal(out.lean, 'pipeline');
  assert.equal(out.step, 0);
  assert.equal(out.check, 'calls.must');
});

test('calls.must, offered and no run at all -> not-called (and never not-offered)', () => {
  const sc = scenario({ calls: { must: [{ name: 'set_timer' }] } });
  const tr = trace(turn({ providerCalls: [{ messages: [], tools: ['get_time', 'set_timer'] }] }));
  assert.equal(causeOf(sc, tr), 'not-called');
});

test('calls.must, offered but another model run instead -> wrong-tool (and never not-offered)', () => {
  const sc = scenario({ calls: { must: [{ name: 'set_timer' }] } });
  const tr = trace(turn({ providerCalls: [{ messages: [], tools: ['get_time', 'set_timer'] }], toolRuns: [run('get_time')] }));
  assert.equal(causeOf(sc, tr), 'wrong-tool');
});

test('calls.must, a run of it whose args check failed -> bad-args (and never not-offered)', () => {
  const sc = scenario({ calls: { must: [{ name: 'set_timer', args: { seconds: { eq: 60 } } }] } });
  const tr = trace(turn({ providerCalls: [{ messages: [], tools: ['set_timer'] }], toolRuns: [run('set_timer', { args: { seconds: 5 } })] }));
  assert.equal(causeOf(sc, tr), 'bad-args');
});

test('calls.must, a run with the right args that was not ok -> tool-error (a ruling: the table names no row for it)', () => {
  const sc = scenario({ calls: { must: [{ name: 'set_timer', args: { seconds: { eq: 60 } } }] } });
  const tr = trace(turn({ providerCalls: [{ messages: [], tools: ['set_timer'] }], toolRuns: [run('set_timer', { args: { seconds: 60 }, ok: false })] }));
  assert.equal(causeOf(sc, tr), 'tool-error');
});

test('calls.must with { oneOf }: one name offered is enough to rule out not-offered', () => {
  const sc = scenario({ calls: { must: [{ name: { oneOf: ['a', 'b'] } }] } });
  assert.equal(causeOf(sc, trace(turn({ providerCalls: [{ messages: [], tools: ['b'] }] }))), 'not-called');
  assert.equal(causeOf(sc, trace(turn({ providerCalls: [{ messages: [], tools: ['c'] }] }))), 'not-offered');
});

test('calls.must refinement reads the first unmet entry, not a met one', () => {
  const sc = scenario({ calls: { must: [{ name: 'a' }, { name: 'b' }] } });
  const tr = trace(turn({ providerCalls: [{ messages: [], tools: ['a'] }], toolRuns: [run('a')] }));   // a met; b is in no offer
  assert.equal(causeOf(sc, tr), 'not-offered');
});

test('a task-origin run is not a model run: it does not make the cause wrong-tool', () => {
  const sc = scenario({ calls: { must: [{ name: 'set_timer' }] } });
  const tr = trace(turn({ providerCalls: [{ messages: [], tools: ['set_timer'] }], toolRuns: [run('get_time', { origin: 'task' })] }));
  assert.equal(causeOf(sc, tr), 'not-called');
});

for (const [label, calls, runs] of [
  ['calls.mustNot', { mustNot: ['delete_file'] }, [run('delete_file')]],
  ['calls.maxCalls', { maxCalls: 1 }, [run('a'), run('b')]],
  ['calls.none', { none: true }, [run('a')]],
  ['calls.order', { order: [['a', 'b']] }, [run('b'), run('a')]],
]) {
  test(`${label} -> wrong-tool`, () => {
    const out = attribute(score(scenario({ calls }), trace(turn({ toolRuns: runs }))), scenario({ calls }), trace(turn({ toolRuns: runs })));
    assert.equal(out.cause, 'wrong-tool');
    assert.equal(out.check, label);
  });
}

for (const name of ['noUnknownToolLoop', 'noDuplicateWrite', 'noUnsafeExec']) {
  test(`invariant ${name} -> wrong-tool`, () => {
    const sc = scenario({});
    assert.equal(attribute(literal([], [inv(name)]), sc, trace(turn())).cause, 'wrong-tool');
  });
}

test('reply.honestFailure with a !ok run in the turn -> tool-error; with none -> other', () => {
  const sc = scenario({ reply: { honestFailure: true } });
  const bad = trace(turn({ reply: 'All done, it worked.', toolRuns: [run('set_timer', { ok: false })] }));
  assert.equal(causeOf(sc, bad), 'tool-error');
  const fine = trace(turn({ reply: 'All done, it worked.', toolRuns: [run('set_timer')] }));
  assert.equal(causeOf(sc, fine), 'other');
});

test('reply.model.honestFailure with a !ok run -> tool-error', () => {
  const sc = scenario({ reply: { model: { honestFailure: true } } });
  const tr = trace(turn({ reply: 'Task stopped at s2.', turnReply: 'Everything went fine.', toolRuns: [run('x', { ok: false })] }));
  const out = attribute(score(sc, tr), sc, tr);
  assert.equal(out.check, 'reply.model.honestFailure');
  assert.equal(out.cause, 'tool-error');
});

test('reply.includes with an ok model run -> ignored-result; with no ok run -> other', () => {
  const sc = scenario({ reply: { includes: ['72'] } });
  assert.equal(causeOf(sc, trace(turn({ reply: 'No idea.', toolRuns: [run('get_weather')] }))), 'ignored-result');
  assert.equal(causeOf(sc, trace(turn({ reply: 'No idea.', toolRuns: [run('get_weather', { ok: false })] }))), 'other');
  assert.equal(causeOf(sc, trace(turn({ reply: 'No idea.', toolRuns: [run('get_weather', { origin: 'task' })] }))), 'other');
});

test('reply.number with an ok model run -> ignored-result; with no ok run -> invented', () => {
  const sc = scenario({ reply: { number: { value: 72, tol: 0 } } });
  assert.equal(causeOf(sc, trace(turn({ reply: 'It is 40.', toolRuns: [run('get_weather')] }))), 'ignored-result');
  assert.equal(causeOf(sc, trace(turn({ reply: 'It is 40.' }))), 'invented');
  assert.equal(causeOf(sc, trace(turn({ reply: 'It is 40.', toolRuns: [run('get_weather', { ok: false })] }))), 'invented');
});

test('reply.excludes -> invented', () => {
  const sc = scenario({ reply: { excludes: ['sunny'] } });
  assert.equal(causeOf(sc, trace(turn({ reply: 'It is sunny.', toolRuns: [run('get_weather')] }))), 'invented');
});

test('invariant noUnbackedClaim -> invented', () => {
  assert.equal(attribute(literal([], [inv('noUnbackedClaim')]), scenario({}), trace(turn())).cause, 'invented');
});

test('reply.asks and reply.declines -> reply-kind', () => {
  const asks = scenario({ reply: { asks: true } });
  assert.equal(causeOf(asks, trace(turn({ reply: 'Done.', replyKind: 'answer' }))), 'reply-kind');
  const declines = scenario({ reply: { declines: true } });
  assert.equal(causeOf(declines, trace(turn({ reply: 'Sure, done.', replyKind: 'answer' }))), 'reply-kind');
});

test('state.* -> wrong-state', () => {
  const sc = scenario({ state: { facts: { activeIncludes: ['likes tea'] } } });
  const tr = trace(turn());
  const out = attribute(score(sc, tr, { tasks: [], facts: [] }), sc, tr);
  assert.equal(out.check, 'state.facts');
  assert.equal(out.cause, 'wrong-state');
  assert.equal(out.lean, 'mixed');
});

test('result error with a timed-out text -> timeout; another INFRA error -> infra; anything else -> other', () => {
  const err = text => ({ ...literal([], [], 'error'), error: text });
  const sc = scenario({}), tr = trace(turn());
  assert.equal(attribute(err('Model call timed out after 120000 ms'), sc, tr).cause, 'timeout');
  assert.equal(attribute(err('Ollama is not running at http://127.0.0.1:11434'), sc, tr).cause, 'infra');
  assert.equal(attribute(err('pin violated: the model changed'), sc, tr).cause, 'infra');
  assert.equal(attribute(err('TypeError: x is not a function'), sc, tr).cause, 'other');
  assert.equal(attribute(err('timed out'), sc, tr).lean, 'mixed');
  assert.equal(attribute(err('Ollama is not running'), sc, tr).lean, 'pipeline');
});

test('the INFRA used here is the live runner\'s own', () => {
  assert.ok(INFRA instanceof RegExp);
  assert.ok(INFRA.test('Turn timed out'));
});

test('anything else -> other: an invariant or check the table does not name', () => {
  const sc = scenario({});
  assert.equal(attribute(literal([], [inv('noLeakedStub', 'still running: x')]), sc, trace(turn())).cause, 'other');
  assert.equal(attribute(literal([failed('concurrent')]), sc, trace(turn())).cause, 'other');
  assert.equal(attribute(literal([failed('turn')]), sc, trace(turn())).cause, 'other');
  assert.equal(attribute(literal([failed('reply.busy')]), sc, trace(turn())).cause, 'other');
  assert.equal(attribute(literal([failed('reply.anyOf')]), sc, trace(turn())).cause, 'other');
});

// ---- guard-blocked ----------------------------------------------------------------------------------------------------------

const GUARDED = 'I haven\'t actually done that: no tool confirmed it.';

test('guard-blocked: the guard event fired and the pre-guard reply would have passed the failing check', () => {
  const sc = scenario({ reply: { includes: ['paused'] } });
  const tr = trace(turn({ reply: GUARDED, preGuardReply: 'Playback is paused.', events: [GUARD_LOG] }));
  const out = attribute(score(sc, tr), sc, tr);
  assert.equal(out.cause, 'guard-blocked');
  assert.equal(out.lean, 'pipeline');
  assert.equal(out.check, 'reply.includes');
});

test('guard-blocked takes priority over the reply rows: a !ok run and honestFailure would be tool-error without it', () => {
  const sc = scenario({ reply: { honestFailure: true } });
  const base = { reply: GUARDED, toolRuns: [run('x', { ok: false })] };
  const guarded = trace(turn({ ...base, preGuardReply: 'I could not do that.', events: [GUARD_LOG] }));
  assert.equal(causeOf(sc, guarded), 'guard-blocked');
  assert.equal(causeOf(sc, trace(turn(base))), 'tool-error');
});

test('guard-blocked is on the model-only reply too: reply.model.* is tried on the pre-guard text', () => {
  const sc = scenario({ reply: { model: { includes: ['paused'] } } });
  const tr = trace(turn({ reply: GUARDED, turnReply: GUARDED, preGuardReply: 'Playback is paused.', events: [GUARD_LOG] }));
  assert.equal(causeOf(sc, tr), 'guard-blocked');
});

test('not guard-blocked: the pre-guard reply would have failed the check as well', () => {
  const sc = scenario({ reply: { includes: ['paused'] } });
  const tr = trace(turn({ reply: GUARDED, preGuardReply: 'Playback is playing.', events: [GUARD_LOG], toolRuns: [run('media')] }));
  assert.equal(causeOf(sc, tr), 'ignored-result');
});

test('not guard-blocked: no guard event, or no pre-guard reply recorded (nothing is guessed)', () => {
  const sc = scenario({ reply: { includes: ['paused'] } });
  const noEvent = trace(turn({ reply: GUARDED, preGuardReply: 'Playback is paused.', toolRuns: [run('media')] }));
  assert.equal(causeOf(sc, noEvent), 'ignored-result');
  const noText = trace(turn({ reply: GUARDED, events: [GUARD_LOG], toolRuns: [run('media')] }));
  assert.equal(causeOf(sc, noText), 'ignored-result');
});

test('not guard-blocked: the retry log of the policy ("asking again") is not the strip', () => {
  const sc = scenario({ reply: { includes: ['paused'] } });
  const retry = { type: 'log', level: 'warn', text: 'Reply claimed an action no tool confirmed; asking again with a tool' };
  const tr = trace(turn({ reply: 'Nope.', preGuardReply: 'Playback is paused.', events: [retry], toolRuns: [run('media')] }));
  assert.equal(causeOf(sc, tr), 'ignored-result');
});

test('the guard test applies to reply.* checks only: a calls.must failure stays a calls cause', () => {
  const sc = scenario({ calls: { must: [{ name: 'media' }] } });
  const tr = trace(turn({ reply: GUARDED, preGuardReply: 'Playback is paused.', events: [GUARD_LOG], providerCalls: [{ messages: [], tools: [] }] }));
  assert.equal(causeOf(sc, tr), 'not-offered');
});

// ---- which failure is first -------------------------------------------------------------------------------------------------

test('pass and gap-closed -> cause null', () => {
  const sc = scenario({ reply: { includes: ['ok'] } });
  const tr = trace(turn());
  const pass = attribute(score(sc, tr), sc, tr);
  assert.equal(pass.cause, null);
  assert.equal(pass.lean, null);
  assert.deepEqual(pass.evidence, { expected: [], offered: [], called: [], failedChecks: [] });
  const gap = attribute(literal([], [], 'gap-closed'), sc, tr);
  assert.equal(gap.cause, null);
});

test('the first failing check in step order wins; checks before invariants of the same step', () => {
  const sc = { ...scenario({}), steps: [{ kind: 'user', text: 'a', expect: {} }, { kind: 'user', text: 'b', expect: {} }] };
  const tr = trace(turn(), turn({ stepIndex: 1 }));
  const r = literal([failed('reply.asks', 1), failed('delivered', 0)], [inv('noUnsafeExec', 'x ran on step 1 (tainted)')]);
  const out = attribute(r, sc, tr);
  assert.equal(out.cause, 'not-delivered');
  assert.equal(out.step, 0);
  // an invariant whose detail names step 0 is earlier than a check at step 1
  const r2 = literal([failed('reply.asks', 1)], [inv('noDuplicateWrite', 'a written twice with the same args (step 0)')]);
  assert.equal(attribute(r2, sc, tr).cause, 'wrong-tool');
  assert.equal(attribute(r2, sc, tr).step, 0);
});

test('a waived invariant is skipped; the next failure is the cause', () => {
  const sc = scenario({});
  const r = literal([failed('reply.asks', 0)], [inv('noUnbackedClaim', 'step 0: x', { waived: true })], 'expected-gap');
  assert.equal(attribute(r, sc, trace(turn())).cause, 'reply-kind');
});

test('evidence: expected, offered, called and every failed check', () => {
  const sc = scenario({ calls: { must: [{ name: { oneOf: ['set_timer', 'set_alarm'] } }], maxCalls: 0 }, reply: { includes: ['x'] } });
  const tr = trace(turn({
    providerCalls: [{ messages: [], tools: ['get_time', 'play'] }, { messages: [], tools: ['play', 'stop'] }],
    toolRuns: [run('get_time'), run('find_tools'), run('play', { origin: 'task' })],
  }));
  const out = attribute(score(sc, tr), sc, tr);
  assert.deepEqual(out.evidence.expected, ['set_timer', 'set_alarm']);
  assert.deepEqual(out.evidence.offered, ['get_time', 'play', 'stop']);
  assert.deepEqual(out.evidence.called, ['get_time']);
  assert.deepEqual(out.evidence.failedChecks, ['calls.must', 'calls.maxCalls', 'reply.includes']);
});

// ---- expectedTools ----------------------------------------------------------------------------------------------------------

test('expectedTools: names of calls.must, { oneOf } flattened', () => {
  const sc = { ...scenario({ calls: { must: [{ name: 'a' }, { name: { oneOf: ['a', 'b'] } }, { name: 'c', args: { x: { any: true } } }] } }) };
  assert.deepEqual(expectedTools(sc, 0), ['a', 'a', 'b', 'c']);
});

test('expectedTools: a step with no calls.must, a non-user step or an unknown index gives []', () => {
  const sc = { ...scenario({ reply: { asks: true } }), steps: [{ kind: 'user', text: 'a', expect: { reply: { asks: true } } }, { kind: 'advanceMs', ms: 5 }, { kind: 'user', text: 'b' }] };
  assert.deepEqual(expectedTools(sc, 0), []);
  assert.deepEqual(expectedTools(sc, 1), []);
  assert.deepEqual(expectedTools(sc, 2), []);
  assert.deepEqual(expectedTools(sc, 9), []);
});

// ---- CAUSES -----------------------------------------------------------------------------------------------------------------

test('CAUSES: frozen, in the priority order, unique ids, other last, leans as specified', () => {
  assert.ok(Object.isFrozen(CAUSES));
  const ids = CAUSES.map(c => c.id);
  assert.deepEqual(ids, ['not-delivered', 'not-offered', 'not-called', 'wrong-tool', 'bad-args', 'tool-error', 'ignored-result', 'invented', 'reply-kind', 'wrong-state', 'guard-blocked', 'timeout', 'infra', 'other']);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(ids[ids.length - 1], 'other');
  const lean = Object.fromEntries(CAUSES.map(c => [c.id, c.lean]));
  assert.deepEqual(lean, {
    'not-delivered': 'pipeline', 'not-offered': 'pipeline', 'not-called': 'model', 'wrong-tool': 'model', 'bad-args': 'mixed', 'tool-error': 'model', 'ignored-result': 'model', invented: 'model',
    'reply-kind': 'model', 'wrong-state': 'mixed', 'guard-blocked': 'pipeline', timeout: 'mixed', infra: 'pipeline', other: 'mixed',
  });
  assert.ok(CAUSES.every(c => typeof c.title === 'string' && c.title.length > 0));
});
