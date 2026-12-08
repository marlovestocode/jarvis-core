'use strict';
// Pure plan logic for the persistent task runner: validation, whole-value reference resolution, expect checks.
const { softFail } = require('../brain/guard');
const { speakerReason } = require('../tools/speaker');
const safe = require('./safe-match');

const MAX_STEPS = 12;
const EXPECT_KEYS = ['nonEmpty', 'contains', 'startsWith', 'matches'];   // matches: old files only, behind the safe-match gate
const MAX_MARKER = 200;
const TASK_TOOLS = new Set(['task_run', 'task_control']);   // a task cannot start or steer tasks

/** @typedef {import('../types/tasks').Task} Task */
/** @typedef {import('../types/tasks').Step} Step */
/** @typedef {import('../types/tasks').Expect} Expect */
/** @typedef {import('../types/tasks').Ref} Ref */
/** @typedef {import('../types/tasks').PlanCheck} PlanCheck */
/** @typedef {import('../types/tasks').ExpectCheck} ExpectCheck */

/** @param {any} v @returns {v is Ref} */
const isRef = v => v && typeof v === 'object' && !Array.isArray(v) && typeof v.$ref === 'string';

// Calls fn(ref) for every whole-value ref nested anywhere in args.
/** @param {any} v @param {(ref: Ref) => void} fn */
function eachRef(v, fn) {
  if (isRef(v)) fn(v);
  else if (Array.isArray(v)) v.forEach(x => eachRef(x, fn));
  else if (v && typeof v === 'object') Object.values(v).forEach(x => eachRef(x, fn));
}

// Text after the first literal marker (case-insensitive) up to end of line; null when the marker is absent.
/** @param {string} text @param {string} marker @returns {string | null} */
function afterMarker(text, marker) {
  const at = text.toLowerCase().indexOf(marker.toLowerCase());
  if (at < 0) return null;
  const rest = text.slice(at + marker.length);
  const nl = rest.search(/\r?\n/);
  return (nl < 0 ? rest : rest.slice(0, nl)).trim();
}

/** @param {unknown} m */
const MAX_LABEL = 80;
const badMarker = m => typeof m !== 'string' || !m || m.length > MAX_MARKER;

// speaker: turn.speaker of a speaker-tainted turn ('unsure' | 'guest'): the refusal says that instead of "untrusted content"
/**
 * @param {unknown} steps  the model's step list, checked here
 * @param {{ resolves?: (name: string) => boolean, riskOf?: (name: string) => string | undefined, tainted?: boolean, speaker?: string }} [opts]
 * @returns {PlanCheck}
 */
function validatePlan(steps, { resolves, riskOf, tainted, speaker } = {}) {
  if (!Array.isArray(steps) || !steps.length) return { ok: false, text: 'Plan needs at least one step: [{ tool, args?, expect? }].' };
  if (steps.length > MAX_STEPS) return { ok: false, text: `Plan has ${steps.length} steps; the limit is ${MAX_STEPS}. Split it into smaller tasks.` };
  /** @type {Step[]} */
  const out = [];
  for (let i = 0; i < steps.length; i++) {
    const id = `s${i + 1}`;
    const s = steps[i];
    if (!s || typeof s !== 'object' || typeof s.tool !== 'string' || !s.tool) return { ok: false, text: `Step ${id} needs a "tool" name.` };
    if (TASK_TOOLS.has(s.tool)) return { ok: false, text: `Step ${id} uses "${s.tool}": a task cannot start or control another task. Put the steps in this plan instead.` };
    if (!resolves(s.tool)) return { ok: false, text: `Step ${id} uses unknown tool "${s.tool}". Use only tools you have.` };
    if (tainted && riskOf(s.tool) === 'confirm') {
      const why = speakerReason({ speaker });
      return { ok: false, text: why ? `Step ${id} uses "${s.tool}": ${why}` : `Step ${id} uses "${s.tool}", which needs the user's OK, and this plan was influenced by untrusted content. Do that action directly with the user instead.` };
    }
    if (s.args != null && (typeof s.args !== 'object' || Array.isArray(s.args))) return { ok: false, text: `Step ${id} args must be an object.` };
    const args = s.args ?? {};
    let refErr = null;
    eachRef(args, r => {
      if (refErr) return;
      const n = /^s(\d+)$/.exec(r.$ref);
      if (!n || Number(n[1]) >= i + 1 || Number(n[1]) < 1) refErr = `Step ${id} refers to "${r.$ref}", which is not an earlier step. A ref must name a step before it (s1..s${i}).`;
      else if (r.pick != null && typeof r.pick !== 'string') refErr = `Step ${id} has a ref to ${r.$ref} whose "pick" is not a string.`;
      else if (r.after !== undefined && r.pick != null) refErr = `Step ${id} has a ref to ${r.$ref} with both "pick" and "after". Use one.`;
      else if (r.after !== undefined && badMarker(r.after)) refErr = `Step ${id} has a ref to ${r.$ref} whose "after" must be a non-empty text of at most ${MAX_MARKER} characters.`;
      else if (typeof r.pick === 'string' && r.pick.startsWith('/')) {
        const c = safe.parseSlash(r.pick);
        if (!c.ok) refErr = `Step ${id} has a regex pick on ${r.$ref} that is refused: ${c.why}. Use {"$ref":"${r.$ref}","after":"<text before the value>"} to take the rest of that line.`;
      }
    });
    if (refErr) return { ok: false, text: refErr };
    if (s.expect !== undefined) {
      const e = s.expect;
      if (!e || typeof e !== 'object' || Array.isArray(e)) return { ok: false, text: `Step ${id} expect must be an object with exactly one of ${EXPECT_KEYS.join(', ')}.` };
      const keys = Object.keys(e);
      const unknown = keys.find(k => !EXPECT_KEYS.includes(k));
      if (unknown) return { ok: false, text: `Step ${id} expect has unknown key "${unknown}". Use exactly one of ${EXPECT_KEYS.join(', ')}.` };
      if (keys.length !== 1) return { ok: false, text: `Step ${id} expect must have exactly one of ${EXPECT_KEYS.join(', ')}, got ${keys.length}.` };
      if (e.startsWith !== undefined && badMarker(e.startsWith)) return { ok: false, text: `Step ${id} expect.startsWith must be a non-empty text of at most ${MAX_MARKER} characters.` };
      if (e.matches !== undefined) {
        const c = safe.compile(e.matches);
        if (!c.ok) return { ok: false, text: `Step ${id} expect.matches is refused (not a valid or safe regex): ${c.why}. Use expect.startsWith or expect.contains instead.` };
      }
    }
    // label: the few words the phone's checklist shows for this step ("Check Saturday's weather"); optional, plain text only
    const label = typeof s.label === 'string' ? s.label.replace(/\s+/g, ' ').trim().slice(0, MAX_LABEL) : '';
    out.push({ id, tool: s.tool, args, expect: s.expect, ...(label ? { label } : {}), status: 'pending', attempts: 0, result: null });
  }
  return { ok: true, steps: out };
}

/**
 * @param {string} id
 * @param {string} text
 * @param {string} pick
 * @returns {{ ok: boolean, value?: string, text?: string }}
 */
function pickValue(id, text, pick) {
  if (pick.startsWith('/')) {
    const c = safe.parseSlash(pick);
    if (!c.ok) return { ok: false, text: `Step ${id}: regex pick refused: ${c.why}. Replan with {"$ref":"${id}","after":"<text before the value>"}.` };
    const m = c.re.exec(safe.clip(text));
    if (!m) return { ok: false, text: `Step ${id}: pick ${pick} matched nothing in its result. Check the result format and adjust the pick.` };
    return { ok: true, value: m[1] !== undefined ? m[1] : m[0] };
  }
  let data;
  try { data = JSON.parse(text); } catch { return { ok: false, text: `Step ${id}: pick "${pick}" needs JSON, but its result is not JSON. Use a /regex/ pick or no pick.` }; }
  const parts = pick.match(/[^.[\]]+/g) || [];
  for (const p of parts) {
    if (data == null || typeof data !== 'object' || !(p in Object(data))) return { ok: false, text: `Step ${id}: pick "${pick}" found nothing at "${p}" in its JSON result.` };
    data = data[p];
  }
  if (data === undefined) return { ok: false, text: `Step ${id}: pick "${pick}" found nothing in its JSON result.` };
  return { ok: true, value: typeof data === 'string' ? data : JSON.stringify(data) };
}

/**
 * @param {any} args
 * @param {Map<string, string>} results  finished steps' text by step id
 * @returns {{ ok: boolean, args?: any, text?: string }}
 */
function resolveRefs(args, results) {
  let err = null;
  const walk = v => {
    if (err) return v;
    if (isRef(v)) {
      if (!results.has(v.$ref)) { err = { ok: false, text: `Step ${v.$ref} has no result yet, so it cannot be referenced.` }; return v; }
      const text = String(results.get(v.$ref));
      if (v.after !== undefined) {
        if (badMarker(v.after)) { err = { ok: false, text: `Step ${v.$ref}: "after" must be a non-empty text of at most ${MAX_MARKER} characters.` }; return v; }
        const got = afterMarker(text, v.after);
        if (!got) { err = { ok: false, text: `Step ${v.$ref}: "${v.after}" was not found in its result, or nothing follows it on that line. Check the result format and adjust "after".` }; return v; }
        return got;
      }
      if (v.pick == null) return text;
      const p = pickValue(v.$ref, text, String(v.pick));
      if (!p.ok) { err = p; return v; }
      return p.value;
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  const resolved = walk(args);
  return err || { ok: true, args: resolved };
}

/**
 * @param {Expect | undefined} expect
 * @param {{ ok?: boolean, text?: unknown } | null | undefined} result
 * @returns {ExpectCheck}
 */
function check(expect, result) {
  const text = String(result?.text ?? '');
  if (!expect) {
    if (!result?.ok) return { ok: false, why: `the tool reported an error: ${text.slice(0, 200)}` };
    if (softFail(text)) return { ok: false, why: `the tool said it did nothing: ${text.slice(0, 200)}` };
    return { ok: true };
  }
  if (expect.nonEmpty) return text.trim() ? { ok: true } : { ok: false, why: 'the result was empty' };
  if (expect.contains !== undefined) {
    return text.toLowerCase().includes(String(expect.contains).toLowerCase()) ? { ok: true } : { ok: false, why: `the result did not contain "${expect.contains}"` };
  }
  if (expect.startsWith !== undefined) {
    const want = String(expect.startsWith);
    return text.trimStart().toLowerCase().startsWith(want.toLowerCase()) ? { ok: true } : { ok: false, why: `the result did not start with "${want}"` };
  }
  if (expect.matches !== undefined) {
    const c = safe.compile(expect.matches);
    if (!c.ok) return { ok: false, why: `expect.matches is refused (${c.why}): ${String(expect.matches).slice(0, 80)}. Replan with expect.startsWith or expect.contains` };
    return c.re.test(safe.clip(text)) ? { ok: true } : { ok: false, why: `the result did not match /${expect.matches}/` };
  }
  return { ok: false, why: 'expect has no nonEmpty, contains, startsWith or matches' };
}

module.exports = { MAX_STEPS, validatePlan, resolveRefs, check };
