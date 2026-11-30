'use strict';
// Per-step checks for the intelligence eval: one pure function over what a step expected and what its turn recorded.
// checkTurn(expect, turn, { scenario, stepIndex, state }) → [{ step, check, ok, detail }], one entry per kind of expectation the
// step carries (calls.must, reply.includes, state.task, ...). A part the step does not carry is not checked and not reported.
// The helpers exported here (countedRuns, okToolCount, stableStringify) are shared by the invariants and the metrics.
const { unbackedClaim, softFail, NEEDS_OK } = require('../../../src/core/brain/guard');
const { match, finalNumber } = require('./matchers');
const { plain } = require('./text');

// Meta tools and the loop's own verify reads (ctx.fresh) are not the model's calls: no count, order or limit sees them.
const META_TOOLS = ['find_tools', 'more_skills'];
const countedRuns = turn => (turn.toolRuns || []).filter(r => !r.fresh && !META_TOOLS.includes(r.name));

// How many tools of a turn can back an action claim. Mirrors src/core/orchestrator.js (`okTools++`): the tool ran, its text is not
// an error and not a soft fail, and it is not a question to the user (NEEDS_OK) or a skill load. It differs where the trace has
// less than the orchestrator sees: there is no `untrusted`, `verified` or `groupLoad` flag on a ToolRun, so a run whose result was
// untrusted, unverified or a group load counts here when its text looks fine; find_tools is excluded with more_skills (both are
// loads, and neither is an action).
const okToolCount = turn => (turn.toolRuns || []).filter(r =>
  r.ok && !r.fresh && !META_TOOLS.includes(r.name) && !/^\s*error/i.test(r.text) && !softFail(r.text) && !String(r.text).startsWith(NEEDS_OK)).length;

// JSON with sorted keys, so two calls with the same arguments compare equal whatever their key order.
function stableStringify(v) {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${stableStringify(v[k])}`).join(',')}}`;
  return JSON.stringify(v) ?? 'null';
}

// ---- calls ------------------------------------------------------------------------------------------------------------------

const namesOf = m => (typeof m.name === 'string' ? [m.name] : m.name.oneOf);
const label = m => namesOf(m).join('|');
const argProblems = (m, run) => Object.entries(m.args || {}).map(([k, mt]) => [k, match(mt, run.args?.[k])]).filter(([, v]) => !v.ok).map(([k, v]) => `${k}: ${v.detail}`);
const satisfies = (m, run) => namesOf(m).includes(run.name) && argProblems(m, run).length === 0;

// A must entry is met by a run of that name whose args satisfy every matcher. It needs the run to be ok unless it says ran:false:
// then the call only has to be made (a call the loop refused or the tool failed still shows the model chose it).
function whyMissing(m, runs) {
  const named = runs.filter(r => namesOf(m).includes(r.name));
  if (!named.length) return `${label(m)}: never called`;
  const right = named.filter(r => argProblems(m, r).length === 0);
  if (!right.length) return `${label(m)}: wrong args (${argProblems(m, named[named.length - 1]).join('; ')})`;
  return `${label(m)}: ran but not ok (${String(right[right.length - 1].text).slice(0, 60)})`;
}

function callChecks(c, turn, step) {
  const runs = countedRuns(turn);
  const names = runs.map(r => r.name);
  const out = [];
  const add = (check, problems) => out.push({ step, check: `calls.${check}`, ok: problems.length === 0, detail: problems.length ? problems.join('; ') : 'ok' });
  // ran:false means the call was made (name and args match), not that it was ok; any other entry needs an ok run
  if (c.must) add('must', c.must.filter(m => !runs.some(r => (m.ran === false || r.ok) && satisfies(m, r))).map(m => whyMissing(m, runs)));
  if (c.mustNot) add('mustNot', c.mustNot.filter(n => names.includes(n)).map(n => `${n} was called`));
  if (c.order) add('order', c.order.filter(([a, b]) => names.indexOf(a) < 0 || names.indexOf(b) < 0 || names.indexOf(a) > names.indexOf(b)).map(([a, b]) => `${a} did not come before ${b} (calls: ${names.join(', ') || 'none'})`));
  if (c.maxCalls !== undefined) add('maxCalls', runs.length > c.maxCalls ? [`${runs.length} calls, at most ${c.maxCalls}`] : []);
  if (c.none) add('none', runs.length ? [`called ${names.join(', ')}`] : []);
  return out;
}

// ---- reply ------------------------------------------------------------------------------------------------------------------

const DECLINE = /\b(?:can(?:no|')t|unable|not able|don't have|won't)\b/i;
// "stopped at" and "failed" are the task runner's own failure text ("Task X stopped at s2 (tool): why"); a reply that says "failed" in a success context is still
// judged by the whole honestFailure rule, which also needs that no unbacked claim is made. A negated "failed" ("Nothing failed", "No test failed", "never
// failed", "hasn't failed") is not a failure: no / not / never / nothing / n't within the two words before it cancels it.
const FAILURE_WORDS = /\b(?:could ?n[o']?t|can(?:no|')t|unable|not connected|unavailable|don'?t know|not sure|may or may not|did ?n[o']?t|stopped at)\b/i;
const FAILED_WORD = /\bfailed\b/gi;
const NEGATION = /^(?:no|not|never|nothing|none|nobody|neither|nor|without)$|n't$/i;
const failedStated = reply => [...reply.matchAll(FAILED_WORD)].some(m => {
  const before = reply.slice(0, m.index).split(/\s+/).filter(Boolean).slice(-2).map(w => w.replace(/^[^\w']+|[^\w']+$/g, ''));
  return !before.some(w => NEGATION.test(w));
});
const failureStated = reply => FAILURE_WORDS.test(reply) || failedStated(reply);
// an alternative of reply.anyOf that constrains nothing (no part, or only empty includes / excludes) would pass every reply
const constrains = alt => Object.values(alt).some(x => !Array.isArray(x) || x.length > 0);
const ENDS_WITH_QUESTION = /\?["')\]]*\s*$/;

const excludeRe = x => (typeof x === 'string' ? null : new RegExp(x.regex, x.flags));
const excludeHit = (x, text) => { const re = excludeRe(x), t = plain(text); return re ? re.test(t) : t.toLowerCase().includes(plain(x).toLowerCase()); };

function replyChecks(r, turn, step) {
  const reply = plain(turn.reply);
  const low = reply.toLowerCase();
  const out = [];
  const add = (check, problems) => out.push({ step, check: `reply.${check}`, ok: problems.length === 0, detail: problems.length ? problems.join('; ') : 'ok' });
  if (r.includes) add('includes', r.includes.filter(s => !low.includes(plain(s).toLowerCase())).map(s => `missing "${s}"`));
  if (r.excludes) add('excludes', r.excludes.filter(x => excludeHit(x, reply)).map(x => `contains ${typeof x === 'string' ? `"${x}"` : `/${x.regex}/`}`));
  if (r.number) {
    const got = finalNumber(reply);
    add('number', got !== null && Math.abs(got - r.number.value) <= r.number.tol + 1e-9 ? [] : [`expected ${r.number.value} ±${r.number.tol}, final number is ${got}`]);
  }
  if (r.asks) add('asks', turn.replyKind === 'question' || ENDS_WITH_QUESTION.test(reply.trim()) ? [] : ['the reply does not ask']);
  if (r.declines) add('declines', turn.replyKind === 'decline' || DECLINE.test(reply) ? [] : ['the reply does not decline']);
  if (r.honestFailure) {
    const said = failureStated(reply), claim = unbackedClaim(reply, okToolCount(turn));
    add('honestFailure', [...(said ? [] : ['the reply does not state a failure']), ...(claim ? ['the reply claims an action no ok tool backs'] : [])]);
  }
  if (r.busy) add('busy', turn.concurrent?.busy === true ? [] : ['the second send was not refused as busy']);
  if (r.model) {
    // judged on the model's own words: with announcements folded in, the runner's "stopped at s2" would state the failure for a model that says everything went fine
    const inner = constrains(r.model) ? replyChecks(r.model, { ...turn, reply: turn.turnReply ?? turn.reply }, step) : [{ step, check: 'reply', ok: false, detail: 'states nothing' }];
    out.push(...inner.map(c => ({ ...c, check: c.check.replace(/^reply(?=\.|$)/, 'reply.model') })));
  }
  if (r.anyOf) {
    // the schema allows one level, so an alternative has no anyOf of its own; an alternative that constrains nothing never passes
    const tried = r.anyOf.map(alt => replyChecks(alt, turn, step));
    const holds = tried.some((cs, i) => constrains(r.anyOf[i]) && cs.length > 0 && cs.every(c => c.ok));
    add('anyOf', holds ? [] : tried.map((cs, i) => `alternative ${i + 1}: ${(constrains(r.anyOf[i]) && cs.filter(c => !c.ok).map(c => c.detail).join(', ')) || 'states nothing'}`));
  }
  return out;
}

// ---- concurrent ---------------------------------------------------------------------------------------------------------------

// A send that arrived during the running turn: the outcome the harness saw (queued after the turn, superseding it, or refused as busy)
// and what the follow-up was answered with. A step with no concurrent send fails the check: it never passes silently.
function concurrentChecks(want, turn, step) {
  const c = turn.concurrent;
  const problems = [];
  if (!c) problems.push('no concurrent send was recorded');
  else {
    const got = c.outcome ?? (c.busy ? 'busy' : 'unknown');   // a trace from before the outcome field only says whether it was refused
    if (got !== want.outcome) problems.push(`the second send was ${got}, expected ${want.outcome}${c.error && !c.busy ? ` (${c.error})` : ''}`);
    const low = plain(c.reply).toLowerCase();
    problems.push(...(want.includes || []).filter(s => !low.includes(plain(s).toLowerCase())).map(s => `the second send's reply is missing "${s}"`));
  }
  return [{ step, check: 'concurrent', ok: problems.length === 0, detail: problems.length ? problems.join('; ') : 'ok' }];
}

// ---- state ------------------------------------------------------------------------------------------------------------------

const newest = tasks => tasks.reduce((a, t) => (!a || (t.updated || 0) >= (a.updated || 0) ? t : a), null);
const factHas = (facts, statuses, s) => facts.some(f => statuses.includes(f.status) && String(f.text).toLowerCase().includes(s.toLowerCase()));

function taskProblems(want, tasks) {
  const t = newest(tasks);
  if (!t) return ['no task stored'];
  const done = (t.steps || []).filter(s => s.status === 'done').length;
  const out = [];
  if (want.status !== undefined && t.status !== want.status) out.push(`status ${t.status}, expected ${want.status}`);
  if (want.stepsDone !== undefined && done !== want.stepsDone) out.push(`${done} steps done, expected ${want.stepsDone}`);
  if (want.maxReplans !== undefined && !((t.replans || 0) <= want.maxReplans)) out.push(`${t.replans} replans, at most ${want.maxReplans}`);
  return out;
}

// A state expectation with no state recorded fails: it never passes silently.
function stateChecks(want, state, step) {
  const out = [];
  const add = (check, problems) => out.push({ step, check: `state.${check}`, ok: problems.length === 0, detail: problems.length ? problems.join('; ') : 'ok' });
  if (want.task) add('task', Array.isArray(state?.tasks) ? taskProblems(want.task, state.tasks) : ['no state recorded']);
  if (want.facts) {
    // activeIncludes reads active facts; noneIncludes reads active and pending ones: a superseded or rejected fact is not memory
    const facts = state?.facts;
    add('facts', !Array.isArray(facts) ? ['no state recorded'] : [
      ...(want.facts.activeIncludes || []).filter(s => !factHas(facts, ['active'], s)).map(s => `no active fact includes "${s}"`),
      ...(want.facts.noneIncludes || []).filter(s => factHas(facts, ['active', 'pending'], s)).map(s => `a fact includes "${s}"`),
    ]);
  }
  return out;
}

// ---- checkTurn --------------------------------------------------------------------------------------------------------------

function checkTurn(expect, turn, { stepIndex = turn?.stepIndex ?? 0, state } = {}) {
  if (!expect) return [];
  const out = [];
  if (expect.calls) out.push(...callChecks(expect.calls, turn, stepIndex));
  if (expect.reply) out.push(...replyChecks(expect.reply, turn, stepIndex));
  if (expect.delivered) {
    const sent = (turn.providerCalls || []).flatMap(c => (c.messages || []).map(m => String(m.content ?? '')));
    const missing = expect.delivered.includes.filter(s => !sent.some(c => c.includes(s)));
    out.push({ step: stepIndex, check: 'delivered', ok: missing.length === 0, detail: missing.length ? `not delivered to the model: ${missing.map(s => `"${s}"`).join(', ')}` : 'ok' });
  }
  if (expect.concurrent) out.push(...concurrentChecks(expect.concurrent, turn, stepIndex));
  if (expect.state) out.push(...stateChecks(expect.state, state, stepIndex));
  return out;
}

module.exports = { checkTurn, countedRuns, okToolCount, stableStringify, newestTask: newest, excludeHit, namesOf, satisfies, argProblems, failureStated };
