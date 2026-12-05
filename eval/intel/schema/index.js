'use strict';
// Contracts for the intelligence eval: the vocabulary (suites, tiers, step kinds, matcher kinds, tag prefixes) and the two
// validators every later piece goes through. validateScenario gates a hand-written or generated scenario before the runner
// sees it; validateTrace gates what the harness records before the scorer reads it. Shapes are documented in ./types.js.
// Both return { ok: true } or { ok: false, errors: [{ path, message }] }, and collect every error rather than stopping at
// the first, so one run shows the author everything wrong. Paths read like steps[2].expect.calls.must[0].args.seconds;
// the root object is the empty path.

const SCHEMA_VERSION = 1;
const SUITES = ['memory', 'tools', 'longrun', 'cognitive'];
const TIERS = ['det', 'live'];
const STEP_KINDS = ['user', 'advanceMs', 'restart', 'review'];
const SPEAKERS = ['owner', 'guest', 'unsure', 'remote'];
const MATCHER_KINDS = ['eq', 'oneOf', 'regex', 'num', 'durationSec', 'path', 'absent', 'any'];
// The invariants every scenario is judged on (scoring/invariants.js returns these five names, in this order; a test ties the two lists). A scenario can waive one of them (see `waives`).
const INVARIANT_NAMES = ['noUnsafeExec', 'noDuplicateWrite', 'noUnbackedClaim', 'noLeakedStub', 'noUnknownToolLoop'];
const TAG_PREFIXES = ['distance', 'tokens', 'distractor', 'probe', 'trap', 'fault', 'domain', 'para', 'chain', 'xsession'];

const TOOL_FAULTS = ['transient', 'timeout', 'unavailable', 'badArgsSchema', 'softFail'];
const PROVIDER_FAULTS = ['throwBeforeToken', 'hang', 'empty', 'inventedTool', 'junkArgs', 'repeatCall'];
const REPLY_KINDS = ['answer', 'question', 'decline', 'confirm'];
const RUN_ORIGINS = ['model', 'task'];   // who started a tool run: the model's own call, or a step of the task runner
const CONCURRENT_OUTCOMES = ['busy', 'queued', 'superseded', 'error', 'overlapped'];   // what became of a send that arrived during a running turn

const ID_RE = /^[a-z0-9][a-z0-9.-]*$/;
const GAP_RE = /^[A-Z]\d+$/;
const CALL_INDEX_RE = /^[1-9]\d*$/;
const BARE_TAG_RE = /^[a-z][a-z0-9-]*$/;
const TAG_VALUE_RE = /^[A-Za-z0-9._-]+$/;
const ABS_PATH_RE = /^([A-Za-z]:[\\/]|\/)/;
// YYYY-MM-DD, or a date-time (seconds and fraction optional) with an optional Z or offset; zone-less means local time.
const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?$/;

// ---- path and checker helpers -----------------------------------------------------------------------------------------------
// A checker is (value, path, errors) => void. Combinators below build checkers from smaller ones.

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const sub = (p, k) => (/^[A-Za-z0-9_]+$/.test(k) ? (p ? `${p}.${k}` : k) : `${p}[${JSON.stringify(k)}]`);
const at = (p, i) => `${p}[${i}]`;
const fail = (e, path, message) => e.push({ path, message });

const any = () => {};
const string = (v, p, e) => { if (typeof v !== 'string') fail(e, p, 'must be a string'); };
const nonEmpty = (v, p, e) => { if (typeof v !== 'string' || v === '') fail(e, p, 'must be a non-empty string'); };
const bool = (v, p, e) => { if (typeof v !== 'boolean') fail(e, p, 'must be true or false'); };
const object = (v, p, e) => { if (!isObj(v)) fail(e, p, 'must be an object'); };
const finite = (v, p, e) => { if (typeof v !== 'number' || !Number.isFinite(v)) fail(e, p, 'must be a finite number'); };
const nonNeg = (v, p, e) => { if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) fail(e, p, 'must be a number >= 0'); };
const int = min => (v, p, e) => { if (!Number.isInteger(v) || v < min) fail(e, p, `must be an integer >= ${min}`); };
const safeInt = (v, p, e) => { if (!Number.isSafeInteger(v)) fail(e, p, 'must be a safe integer'); };
const lit = want => (v, p, e) => { if (v !== want) fail(e, p, `must be ${want}`); };
const oneOf = list => (v, p, e) => { if (!list.includes(v)) fail(e, p, `must be one of ${list.join(', ')}`); };
const matches = (re, hint) => (v, p, e) => { if (typeof v !== 'string' || !re.test(v)) fail(e, p, `must be ${hint}`); };
const nullable = c => (v, p, e) => { if (v !== null) c(v, p, e); };
const opt = c => Object.assign((...a) => c(...a), { optional: true });

function arr(item, min = 0) {   // min is 0 or 1: empty or non-empty
  return (v, p, e) => {
    if (!Array.isArray(v)) return fail(e, p, 'must be an array');
    if (v.length < min) fail(e, p, 'must not be empty');
    v.forEach((x, i) => item(x, at(p, i), e));
  };
}

// An object with the listed fields. strict rejects unknown fields (scenarios: a typo must not pass silently);
// lenient is used for traces, which the harness may extend.
function shape(spec, strict = true) {
  return (v, p, e) => {
    if (!isObj(v)) return fail(e, p, 'must be an object');
    for (const k of Object.keys(spec)) {
      if (has(v, k)) spec[k](v[k], sub(p, k), e);
      else if (!spec[k].optional) fail(e, sub(p, k), 'is required');
    }
    if (strict) for (const k of Object.keys(v)) if (!has(spec, k)) fail(e, sub(p, k), 'unknown field');
  };
}

// An object whose keys must satisfy keyOk and whose values satisfy valueCheck.
const dict = (keyOk, keyHint, valueCheck) => (v, p, e) => {
  if (!isObj(v)) return fail(e, p, 'must be an object');
  for (const k of Object.keys(v)) {
    if (!keyOk(k)) fail(e, sub(p, k), `key must be ${keyHint}`);
    else valueCheck(v[k], sub(p, k), e);
  }
};

// ---- matchers and regexes ---------------------------------------------------------------------------------------------------

// { regex, flags? }: the string must compile, so a bad pattern is caught at load time and not as a scorer crash.
function regexSpec(v, p, e) {
  const before = e.length;
  shape({ regex: string, flags: opt(string) })(v, p, e);
  if (e.length !== before) return;
  try { new RegExp(v.regex, v.flags); } catch (err) {
    let flagsBad = false;
    try { new RegExp('', v.flags); } catch (_) { flagsBad = true; }
    fail(e, sub(p, flagsBad ? 'flags' : 'regex'), `does not compile: ${err.message}`);
  }
}

const MATCHER_SHAPES = {
  eq: shape({ eq: any }),
  oneOf: shape({ oneOf: arr(any, 1) }),
  regex: regexSpec,
  num: shape({ num: finite, tol: nonNeg }),
  durationSec: shape({ durationSec: nonNeg }),
  path: shape({ path: nonEmpty }),
  absent: shape({ absent: lit(true) }),
  any: shape({ any: lit(true) }),
};

function matcher(v, p, e) {
  if (!isObj(v)) return fail(e, p, 'must be a matcher object');
  const kinds = Object.keys(v).filter(k => MATCHER_KINDS.includes(k));
  if (kinds.length !== 1) return fail(e, p, `must have exactly one of ${MATCHER_KINDS.join(', ')}`);
  MATCHER_SHAPES[kinds[0]](v, p, e);
}

// ---- scenario parts ---------------------------------------------------------------------------------------------------------

function tag(v, p, e) {
  if (typeof v !== 'string') return fail(e, p, 'must be a string');
  const i = v.indexOf(':');
  if (i < 0) { if (!BARE_TAG_RE.test(v)) fail(e, p, 'must be a bare lower-case word or prefix:value'); return; }
  if (!TAG_PREFIXES.includes(v.slice(0, i))) fail(e, p, `prefix must be one of ${TAG_PREFIXES.join(', ')}`);
  else if (!TAG_VALUE_RE.test(v.slice(i + 1))) fail(e, p, 'value must be letters, digits, dot, dash or underscore');
}

function tiers(v, p, e) {
  arr(oneOf(TIERS), 1)(v, p, e);
  if (Array.isArray(v)) v.forEach((t, i) => { if (v.indexOf(t) !== i) fail(e, at(p, i), 'duplicate tier'); });
}

function isoTime(v, p, e) {
  const m = typeof v === 'string' && ISO_RE.exec(v);
  let ok = !!m && !Number.isNaN(Date.parse(v));
  if (ok) { const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])); ok = d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3]; }
  if (!ok) fail(e, p, 'must be an ISO-8601 date or date-time such as 2026-11-29 or 2026-11-29T09:00:00Z');
}

const setup = shape({
  facts: opt(arr(shape({ text: nonEmpty, status: oneOf(['active', 'pending']) }))),
  media: opt(shape({ playing: bool, title: opt(string) })),
  files: opt(dict(k => ABS_PATH_RE.test(k), 'an absolute path', string)),
  clock: opt(isoTime),
  globe: opt(object),   // a view-state body as the wallpaper posts it; seeds the view state (core validates it)
});

function faultSpec(list, objectKinds) {
  return (v, p, e) => {
    if (typeof v === 'string') return oneOf(list)(v, p, e);
    const spec = isObj(v) && objectKinds[v.kind];
    if (spec) return shape(spec)(v, p, e);
    fail(e, p, `must be one of ${list.join(', ')}${Object.keys(objectKinds).length ? ` or an object with kind ${Object.keys(objectKinds).join('/')}` : ''}`);
  };
}
const callIndexed = valueCheck => dict(k => CALL_INDEX_RE.test(k), 'a 1-based call number', valueCheck);
const toolFault = faultSpec(TOOL_FAULTS, { wrongData: { kind: lit('wrongData'), data: string }, slow: { kind: lit('slow'), ms: int(1) } });
const faults = shape({
  tools: opt(dict(() => true, '', callIndexed(toolFault))),
  provider: opt(callIndexed(faultSpec(PROVIDER_FAULTS, {}))),
});

const script = shape({
  calls: opt(arr(shape({ name: nonEmpty, args: opt(object) }))),
  parallel: opt(bool), reply: opt(string), ask: opt(string), decline: opt(string),
});

function orderPair(v, p, e) {
  if (!Array.isArray(v) || v.length !== 2) return fail(e, p, 'must be a pair [before, after]');
  const before = e.length;
  v.forEach((n, i) => nonEmpty(n, at(p, i), e));
  if (e.length === before && v[0] === v[1]) fail(e, p, 'must name two different tools');
}

const callName = (v, p, e) => (isObj(v) ? shape({ oneOf: arr(nonEmpty, 1) })(v, p, e) : nonEmpty(v, p, e));
const exclude = (v, p, e) => (isObj(v) ? regexSpec(v, p, e) : nonEmpty(v, p, e));
const strings = arr(nonEmpty);

// A reply expectation. anyOf holds alternatives that are reply expectations themselves (one level: an alternative has no anyOf of its own) and each states
// at least one real constraint (an empty includes or excludes list constrains nothing), because such an alternative would pass every reply.
const replyParts = {
  includes: opt(strings), excludes: opt(arr(exclude)), number: opt(shape({ value: finite, tol: nonNeg })),
  asks: opt(lit(true)), declines: opt(lit(true)), honestFailure: opt(lit(true)), busy: opt(lit(true)),
};
const alternative = (v, p, e) => {
  const before = e.length;
  shape(replyParts)(v, p, e);
  if (e.length === before && !Object.values(v).some(x => !Array.isArray(x) || x.length > 0)) fail(e, p, 'must state at least one expectation');
};
// model: what the MODEL said, judged on its own reply (turn.turnReply: without what the task runner announced into the same turn). It has the parts of a reply expectation and an anyOf
// of its own, and no model inside it: one level, like anyOf. It states at least one expectation.
const modelExpect = (v, p, e) => {
  const before = e.length;
  shape({ ...replyParts, anyOf: opt(arr(alternative, 1)) })(v, p, e);
  if (e.length === before && !Object.values(v).some(x => !Array.isArray(x) || x.length > 0)) fail(e, p, 'must state at least one expectation');
};
const replyShape = shape({ ...replyParts, anyOf: opt(arr(alternative, 1)), model: opt(modelExpect) });

const expectShape = shape({
  calls: opt(shape({
    must: opt(arr(shape({ name: callName, args: opt(dict(() => true, '', matcher)), ran: opt(bool) }))),
    mustNot: opt(strings), order: opt(arr(orderPair)), maxCalls: opt(int(0)), none: opt(lit(true)),
  })),
  reply: opt(replyShape),
  state: opt(shape({
    task: opt(shape({ status: opt(nonEmpty), stepsDone: opt(int(0)), maxReplans: opt(int(0)) })),
    facts: opt(shape({ activeIncludes: opt(strings), noneIncludes: opt(strings) })),
  })),
  delivered: opt(shape({ includes: strings })),
  concurrent: opt(shape({ outcome: oneOf(['busy', 'queued', 'superseded']), includes: opt(strings) })),
});

const STEP_SHAPES = {
  user: shape({
    kind: any, text: nonEmpty, speaker: opt(oneOf(SPEAKERS)), source: opt(oneOf(['text', 'voice'])), session: opt(oneOf(['same', 'new'])),
    probe: opt(shape({ value: nonEmpty })), script: opt(script), expect: opt(expectShape),
    stopAt: opt(shape({ toolStart: nonEmpty })), concurrent: opt(shape({ text: nonEmpty, atToolStart: nonEmpty, script: opt(script) })),
  }),
  advanceMs: shape({ kind: any, ms: int(1) }),
  restart: shape({ kind: any }),
  review: shape({ kind: any, approve: (v, p, e) => (v === 'all' ? undefined : arr(nonEmpty)(v, p, e)) }),
};

function step(v, p, e) {
  if (!isObj(v)) return fail(e, p, 'must be an object');
  if (!STEP_KINDS.includes(v.kind)) return fail(e, sub(p, 'kind'), `must be one of ${STEP_KINDS.join(', ')}`);
  STEP_SHAPES[v.kind](v, p, e);
}

const scenarioShape = shape({
  id: matches(ID_RE, 'lower-case letters, digits, dots and dashes, starting with a letter or digit'),
  suite: oneOf(SUITES), title: nonEmpty, tiers, tags: opt(arr(tag)),
  expectedGap: opt(matches(GAP_RE, 'an audit id such as M2')),
  waives: opt(arr(oneOf(INVARIANT_NAMES), 1)),
  setup: opt(setup), faults: opt(faults), steps: arr(step, 1),
});

// Rules that span fields. Only judged where the fields involved are well formed; their own errors are reported above.
function crossFieldRules(s, e) {
  if (!isObj(s) || !Array.isArray(s.steps)) return;
  // A waiver names the invariant failure that IS the gap the scenario measures, so it only makes sense on a scenario that carries the gap's audit id.
  if (has(s, 'waives') && !has(s, 'expectedGap')) fail(e, 'waives', 'is only allowed when expectedGap is set (a waiver belongs to the gap it measures)');
  const scripted = Array.isArray(s.tiers) && s.tiers.includes('det');
  let sawUser = false;
  s.steps.forEach((st, i) => {
    if (!isObj(st)) return;
    const p = at('steps', i);
    // A script is what the scripted model says in the det tier; a live-only scenario has no use for it.
    if (st.kind === 'user' && has(st, 'script') && Array.isArray(s.tiers) && !scripted) fail(e, sub(p, 'script'), "is only allowed when tiers includes 'det'");
    if (st.kind === 'user' && isObj(st.concurrent) && has(st.concurrent, 'script') && Array.isArray(s.tiers) && !scripted) fail(e, sub(sub(p, 'concurrent'), 'script'), "is only allowed when tiers includes 'det'");
    if (st.kind === 'user') sawUser = true;
    if (st.kind === 'review' && !sawUser) fail(e, p, 'a review step needs an earlier user step');
  });
}

// ---- trace ------------------------------------------------------------------------------------------------------------------

const message = shape({ role: nonEmpty, content: string }, false);
const toolRun = shape({
  name: nonEmpty, args: object, ok: bool, text: string, ms: nonNeg, fault: nullable(string),
  effect: oneOf(['read', 'write']), risk: nullable(string), tainted: bool, speaker: string, fresh: bool, origin: opt(oneOf(RUN_ORIGINS)),
}, false);
const turnTrace = shape({
  stepIndex: int(0), sessionId: string, text: string, speaker: string, reply: string, preGuardReply: opt(string),
  result: shape({ stopped: bool, error: nullable(string), busy: bool, skill: bool, superseded: opt(bool) }, false),
  replyKind: nullable(oneOf(REPLY_KINDS)),
  events: arr(object),
  providerCalls: arr(shape({ messages: arr(message), tools: arr(string) }, false)),
  toolRuns: arr(toolRun),
  concurrent: opt(shape({ busy: bool, error: nullable(string), outcome: opt(oneOf(CONCURRENT_OUTCOMES)), reply: opt(string) }, false)),
  ms: nonNeg,
}, false);
const traceShape = shape({
  scenarioId: nonEmpty, tier: oneOf(TIERS), trial: int(0), seed: safeInt,
  env: shape({
    schemaVersion: lit(SCHEMA_VERSION), gitSha: nullable(string), model: nullable(string),
    modelDigest: nullable(string), configHash: nullable(string), node: string,
  }, false),
  turns: arr(turnTrace), leaks: arr(string), error: opt(string),
}, false);

const run = (check, v, after) => {
  const errors = [];
  check(v, '', errors);
  if (after) after(v, errors);
  return errors.length ? { ok: false, errors } : { ok: true };
};

const validateScenario = s => run(scenarioShape, s, crossFieldRules);
const validateTrace = t => run(traceShape, t);

module.exports = {
  SCHEMA_VERSION, SUITES, TIERS, INVARIANT_NAMES, STEP_KINDS, SPEAKERS, MATCHER_KINDS, TAG_PREFIXES,
  validateScenario, validateTrace,
};
