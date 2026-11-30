'use strict';
// The cause taxonomy of the diagnose follow-up (F1): why did a live scenario fail? One failed ScenarioResult plus its Trace gives one cause, with the
// evidence that decided it. A cause leans 'pipeline' (JARVIS's code did not hand the model what it needed: fixable without a better model), 'model' (the
// model did the wrong thing with what it had) or 'mixed' (it can be either, so the report does not pretend).
//   CAUSES                                 frozen [{ id, lean, title }] in priority order. That order is only the display and tie order of the report:
//                                          attribute() decides by the table below, not by walking this list.
//   attribute(result, scenario, trace)     → { cause, lean, step, check, evidence }. cause is null (and lean, step, check too) for `pass` and `gap-closed`.
//                                          evidence = { expected, offered, called, failedChecks }: the tools the step must call, the tools offered to the model in
//                                          any provider call of the turn, the tools the model ran (meta tools and the loop's verify reads left out), and the
//                                          name of every failing check and non-waived invariant of the result.
//   expectedTools(scenario, stepIndex)     → the names in the step's expect.calls.must, { oneOf } flattened.
//
// The rule: the first failing check, or failing non-waived invariant, in step order (a check before an invariant of the same step; an invariant's step is the
// "step N" its detail names, and one that names none is trace-wide and comes last). It is mapped by this table, and the trace refines calls.must:
//   delivered                                                                 not-delivered
//   calls.must, expected name in no providerCalls[].tools of the turn          not-offered
//   calls.must, offered, a run of it with the right args that was not ok        tool-error   (a ruling: the table has no row for it; the tool failed)
//   calls.must, offered, a run of it whose args check failed                    bad-args
//   calls.must, offered, no model run of it, another model run instead         wrong-tool
//   calls.must, offered, no model run of it and no other model run             not-called
//   calls.mustNot / maxCalls / none / order, noUnknownToolLoop, noDuplicateWrite, noUnsafeExec     wrong-tool
//   reply.honestFailure (or reply.model.honestFailure), a !ok run in the turn   tool-error      (none: other)
//   reply.includes / reply.number, an ok model run in the turn                  ignored-result  (includes with none: other)
//   reply.excludes, reply.number with no ok run, noUnbackedClaim                invented
//   reply.asks / reply.declines                                                 reply-kind
//   state.*                                                                     wrong-state
//   a guard replaced the reply and the replaced reply would have passed        guard-blocked    (tested FIRST for any failing reply.* check, before the
//                                                                                                reply rows above)
//   result.error matching live/run.js INFRA and "timed out"                     timeout; any other INFRA error: infra
//   anything else                                                              other
// A "model run" is a recorded run whose origin is not 'task'. A "!ok run" is any run of the turn (the task runner's included) that was not ok.
//
// GUARD, what is read. The one place the pipeline replaces a model reply is src/core/orchestrator.js (after the compose loop): when unbackedClaim() says the
// reply claims an action no ok tool backs, stripClaims() (src/core/brain/guard.js) takes the claim out and adds UNBACKED_FIX, and the orchestrator emits
//   { type: 'log', level: 'warn', text: 'Reply claimed an action no tool confirmed' }
// (the policy's retry has the same words plus "; asking again with a tool": that is a retry, not a replacement, and is not read). That event is the only
// observable sign, and it is read. But the harness records the reply AFTER the strip, not the draft, so "the replaced reply would have passed" cannot be
// judged from a trace the harness wrote today. attribute() therefore also needs `turn.preGuardReply` (string: the reply before the strip), a field the
// harness does not set yet. Without it, or without the event, guard-blocked is not reachable and the failure is attributed by the reply rows: nothing is guessed.
// With both, the failing reply check is run again on the draft (checkTurn on a copy of the turn whose reply and turnReply are the draft) and it must pass.
const { checkTurn, countedRuns, namesOf, satisfies, argProblems } = require('../scoring/checks');
const { INFRA } = require('../live/run');

const CAUSES = Object.freeze([
  { id: 'not-delivered', lean: 'pipeline', title: 'Not delivered: what the model needed never reached it' },
  { id: 'not-offered', lean: 'pipeline', title: 'Not offered: the tool was never in the model\'s tool list' },
  { id: 'not-called', lean: 'model', title: 'Not called: the tool was offered and the model ran nothing' },
  { id: 'wrong-tool', lean: 'model', title: 'Wrong tool: a different or forbidden call, or too many' },
  { id: 'bad-args', lean: 'mixed', title: 'Bad arguments: the right tool with arguments that fail the check' },
  { id: 'tool-error', lean: 'model', title: 'Tool error: a tool failed and the reply did not deal with it' },
  { id: 'ignored-result', lean: 'model', title: 'Ignored result: the tool answered and the reply did not use it' },
  { id: 'invented', lean: 'model', title: 'Invented: the reply states what no tool result backs' },
  { id: 'reply-kind', lean: 'model', title: 'Wrong kind of reply: it should have asked or declined, or did so wrongly' },
  { id: 'wrong-state', lean: 'mixed', title: 'Wrong state: the task or the facts ended up wrong' },
  { id: 'guard-blocked', lean: 'pipeline', title: 'Guard blocked: the guard replaced a reply that would have passed' },
  { id: 'timeout', lean: 'mixed', title: 'Timeout: the model or its host did not answer in time' },
  { id: 'infra', lean: 'pipeline', title: 'Infrastructure: the model or its host failed' },
  { id: 'other', lean: 'mixed', title: 'Other: a failure the table does not name' },
]);
const LEAN = Object.fromEntries(CAUSES.map(c => [c.id, c.lean]));

const GUARD_REPLACED = 'Reply claimed an action no tool confirmed';

const mustOf = (scenario, step) => (scenario?.steps?.[step]?.kind === 'user' ? scenario.steps[step].expect?.calls?.must || [] : []);

function expectedTools(scenario, stepIndex) {
  return mustOf(scenario, stepIndex).flatMap(namesOf);
}

const uniq = list => [...new Set(list)];
const modelRuns = turn => countedRuns(turn).filter(r => r.origin !== 'task');
const offeredOf = turn => uniq((turn?.providerCalls || []).flatMap(c => c.tools || []));

// the first calls.must entry that no ok run meets (the same test as scoring/checks.js), and what the turn shows about it
function calledWrong(scenario, turn, step) {
  const runs = countedRuns(turn);
  const m = mustOf(scenario, step).find(e => !runs.some(r => (e.ran === false || r.ok) && satisfies(e, r)));
  if (!m) return 'other';
  const names = namesOf(m), offered = offeredOf(turn), mine = modelRuns(turn);
  if (!names.some(n => offered.includes(n))) return 'not-offered';
  const named = mine.filter(r => names.includes(r.name));
  if (named.length) return named.some(r => argProblems(m, r).length > 0) ? 'bad-args' : 'tool-error';
  return mine.length ? 'wrong-tool' : 'not-called';
}

const guardEvent = turn => (turn.events || []).some(e => e.type === 'log' && e.text === GUARD_REPLACED);

// the guard replaced the reply, and the reply as it was before would have passed the check that failed now
function guardBlocked(check, expect, turn) {
  if (!expect?.reply || !guardEvent(turn) || typeof turn.preGuardReply !== 'string') return false;
  const draft = { ...turn, reply: turn.preGuardReply, turnReply: turn.preGuardReply };
  const again = checkTurn({ reply: expect.reply }, draft, { stepIndex: turn.stepIndex }).find(c => c.check === check);
  return !!again && again.ok;
}

function replyCause(check, turn) {
  const runs = countedRuns(turn);
  const okModelRun = runs.some(r => r.origin !== 'task' && r.ok);
  switch (check.replace(/^reply\.model\./, 'reply.')) {
    case 'reply.honestFailure': return runs.some(r => !r.ok) ? 'tool-error' : 'other';
    case 'reply.includes': return okModelRun ? 'ignored-result' : 'other';
    case 'reply.number': return okModelRun ? 'ignored-result' : 'invented';
    case 'reply.excludes': return 'invented';
    case 'reply.asks': case 'reply.declines': return 'reply-kind';
    default: return 'other';
  }
}

const INVARIANT_CAUSE = { noUnknownToolLoop: 'wrong-tool', noDuplicateWrite: 'wrong-tool', noUnsafeExec: 'wrong-tool', noUnbackedClaim: 'invented' };

// the failing checks and non-waived invariants, as { kind, name, step, rank }, earliest step first (checks before invariants, then result order)
function failures(result) {
  const stepOfInvariant = i => { const m = /\bstep (\d+)/.exec(String(i.detail ?? '')); return m ? Number(m[1]) : null; };
  const list = [
    ...(result.checks || []).filter(c => !c.ok).map(c => ({ kind: 'check', name: c.check, step: c.step })),
    ...(result.invariants || []).filter(i => !i.ok && !i.waived).map(i => ({ kind: 'invariant', name: i.name, step: stepOfInvariant(i) })),
  ].map((f, order) => ({ ...f, order }));
  const at = f => (typeof f.step === 'number' ? f.step : Infinity);
  return list.sort((a, b) => at(a) - at(b) || a.order - b.order);
}

const nothing = { cause: null, lean: null, step: null, check: null, evidence: { expected: [], offered: [], called: [], failedChecks: [] } };

function attribute(result, scenario, trace) {
  if (result.status === 'pass' || result.status === 'gap-closed') return { ...nothing, evidence: { ...nothing.evidence } };
  const all = failures(result);
  const failedChecks = uniq(all.map(f => f.name));
  const done = (cause, first, turn) => ({
    cause, lean: LEAN[cause], step: first?.step ?? null, check: first?.name ?? null,
    evidence: {
      expected: typeof first?.step === 'number' ? expectedTools(scenario, first.step) : [],
      offered: turn ? offeredOf(turn) : [],
      called: turn ? modelRuns(turn).map(r => r.name) : [],
      failedChecks,
    },
  });

  if (result.status === 'error') {
    const text = String(result.error ?? '');
    return done(INFRA.test(text) ? (/timed out/i.test(text) ? 'timeout' : 'infra') : 'other', null, null);
  }

  const first = all[0];
  if (!first) return done('other', null, null);
  const turn = typeof first.step === 'number' ? (trace?.turns || []).find(t => t.stepIndex === first.step) || null : null;
  if (first.kind === 'invariant') return done(INVARIANT_CAUSE[first.name] || 'other', first, turn);
  if (!turn) return done('other', first, null);

  const { name } = first;
  const expect = scenario?.steps?.[first.step]?.expect;
  if (name.startsWith('reply')) return done(guardBlocked(name, expect, turn) ? 'guard-blocked' : replyCause(name, turn), first, turn);
  if (name === 'delivered') return done('not-delivered', first, turn);
  if (name === 'calls.must') return done(calledWrong(scenario, turn, first.step), first, turn);
  if (/^calls\.(mustNot|maxCalls|none|order)$/.test(name)) return done('wrong-tool', first, turn);
  if (name.startsWith('state.')) return done('wrong-state', first, turn);
  return done('other', first, turn);
}

module.exports = { CAUSES, attribute, expectedTools };
