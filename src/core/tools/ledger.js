'use strict';
// Execution ledger: what this session's tools already did, across turns. It stops a repeated write ("send it again" heard
// twice, a retry after a timeout) from acting twice, and lets a repeated read reuse its result. exec() asks it, never the model.
// Reads and writes are valid only until the next successful write/external in the same session (the epoch),
// because a write may have changed what the read would see, or undone what the write did (pause, play, pause). A non-idempotent
// write repeated in the same turn stays "Already done" even after another write (the model looping A, B, A). A write that timed out is 'unknown': it may have happened, so a non-idempotent repeat is refused.
// With a journal (pc/actions-log.js, the one append-only file for effectful calls) every non-read entry is also written there and
// loaded back at start, so an 'unknown' survives a restart (and is kept for unknownTtlMs, not the 60 s a done write is).
// A task step passes ctx.stepKey (taskId:stepId:attempt): such a call is looked up by that key only, never by name and args, and the
// same key never runs twice. Reads are not journaled.
// A tool may declare journalRedact: ['address', ...]: those arguments are written to the journal as [redacted] and its result text is not
// written at all (an address the user gave must not be copied out of the store that owns it). The in-memory entries keep the real values.
const crypto = require('node:crypto');
const { toolContract } = require('../skills/toolcards');
const { softFail, NEEDS_OK } = require('../brain/guard');

const TEXT_CAP = 2000;
const REDACTED = '[redacted]';
const KEY_CAP = 300;   // a longer call key is stored as its hash

// Strings are trimmed; they are lower-cased only for reads ("Paris" and "paris" ask the same question), never for writes
// (a message, a path or an id that differs in case is a different action). force is the runner's flag, never a call argument:
// dropped at the top level only, so a model-sent force cannot make a distinct call but a nested or real param named force still counts.
function stable(v, fold, top) {
  if (typeof v === 'string') return JSON.stringify(fold ? v.trim().toLowerCase() : v.trim());
  if (Array.isArray(v)) return '[' + v.map(x => stable(x, fold)).join(',') + ']';
  if (v && typeof v === 'object') {
    return '{' + Object.keys(v).filter(k => !(top && k === 'force') && v[k] !== undefined).sort().map(k => JSON.stringify(k) + ':' + stable(v[k], fold)).join(',') + '}';
  }
  return JSON.stringify(v) ?? 'null';
}

// the call's arguments with the named top-level ones hidden, for the journal
const redactArgs = (args, names) => (args && typeof args === 'object' && !Array.isArray(args) ? Object.fromEntries(Object.entries(args).map(([k, v]) => [k, names.includes(k) && v !== undefined ? REDACTED : v])) : args);

function createLedger({ ttlMs = 60000, unknownTtlMs = 24 * 3600 * 1000, now = Date.now, maxPerSession = 100, maxSessions = 64, maxKeyed = 500, journal = null } = {}) {
  const sessions = new Map();   // id -> { epoch, entries: Map(key -> entry) }; Map order = age, oldest first
  const keyed = new Map();      // stepKey -> entry, oldest first
  let seq = 0;
  const key = (name, args, effect = 'write') => {
    const k = name + '|' + stable(args ?? {}, effect === 'read', true);
    return k.length > KEY_CAP ? name + '|#' + crypto.createHash('sha1').update(k).digest('hex') : k;
  };
  const ttlOf = e => (e.unknown ? unknownTtlMs : ttlMs);
  const answer = (e, ageMs) => ({ text: e.text, ok: e.ok, untrusted: e.untrusted, ageMs, resultRef: e.ref });

  function session(sid) {
    let s = sessions.get(sid);
    if (!s) {
      s = { epoch: 0, entries: new Map() };
      sessions.set(sid, s);
      if (sessions.size > maxSessions) sessions.delete(sessions.keys().next().value);
    }
    return s;
  }
  function put(s, k, e) {
    s.entries.delete(k);   // re-insert so the Map order stays oldest-first
    s.entries.set(k, e);
    if (s.entries.size > maxPerSession) s.entries.delete(s.entries.keys().next().value);
  }
  function putKeyed(stepKey, e) {
    keyed.delete(stepKey);
    keyed.set(stepKey, e);
    if (keyed.size > maxKeyed) keyed.delete(keyed.keys().next().value);
  }

  // what an earlier run left in the journal (oldest first, so the last word on a key wins)
  for (const j of journal?.calls?.() ?? []) {
    const e = { at: j.t, epoch: 0, ok: j.ok, unknown: !!j.unknown, untrusted: !!j.untrusted, turnId: j.turnId, ref: 'j' + j.id, text: j.text ?? '' };
    if (now() - e.at > Math.max(unknownTtlMs, ttlMs)) continue;
    if (j.sid && j.k) put(session(j.sid), j.k, e);
    if (j.stepKey) putKeyed(j.stepKey, e);
  }

  function check(sid, name, args, { effect = 'write', idempotent = false, volatile = false, turnId = undefined, force = false } = {}) {
    const s = sessions.get(sid);
    const k = key(name, args, effect);
    const e = s?.entries.get(k);
    if (!e) return null;
    const ageMs = now() - e.at;
    if (ageMs > ttlOf(e)) { s.entries.delete(k); return null; }
    // a forced repeat runs once per turn: this turn's own entry still answers the second one
    if (force && e.turnId !== turnId) return null;
    const out = answer(e, ageMs);
    if (effect === 'read') {
      // a result longer than the cap was stored cut: run the tool again rather than replay half of it
      if (e.long || e.epoch !== s.epoch || (volatile && e.turnId !== turnId)) return null;
      return { hit: 'cached', ...out };
    }
    if (e.unknown) return idempotent ? null : { hit: 'unknown', ...out };
    // After another write the earlier one may be undone (pause, play, pause), so a later turn runs it again; an idempotent write sets a state
    // and always may. Within one turn the model looping (A, B, A) still gets "Already done". An exact repeat with nothing between still blocks.
    if (e.epoch !== s.epoch && (idempotent || e.turnId !== turnId)) return null;
    return { hit: 'done', ...out };
  }

  // a task step's call, by its key alone: done answers "already done"; unknown (it may have run) refuses a non-idempotent repeat
  function checkKey(stepKey, { idempotent = false } = {}) {
    const e = keyed.get(stepKey);
    if (!e) return null;
    if (e.unknown && idempotent) return null;
    return { hit: e.unknown ? 'unknown' : 'done', ...answer(e, now() - e.at) };
  }

  function record(sid, name, args, { effect = 'write', ok = true, text = '', untrusted = false, unknown = false, turnId = undefined, stepKey = undefined, redact = null } = {}) {
    const s = session(sid);
    if (effect !== 'read') s.epoch++;
    const ref = 'l' + (++seq);
    const k = key(name, args, effect);
    const e = { at: now(), epoch: s.epoch, ok, unknown, untrusted: !!untrusted, turnId, ref, text: String(text).slice(0, TEXT_CAP), long: String(text).length > TEXT_CAP };
    put(s, k, e);
    if (stepKey) putKeyed(stepKey, e);
    if (effect !== 'read') {
      const hide = Array.isArray(redact) && redact.length > 0;
      try { journal?.call?.({ sid, name, k: hide ? key(name, redactArgs(args, redact), effect) : k, effect, ok, unknown, untrusted, turnId, stepKey, text: hide ? REDACTED : text }); } catch { /* the journal must not break a call */ }
    }
    return ref;
  }

  const forget = sid => { sessions.delete(sid); };
  return { key, check, checkKey, record, forget };
}

// What the model is told for a ledger hit.
function replyFor(name, hit) {
  if (hit.hit === 'unknown') return { ok: false, text: `Error: the earlier ${name} did not report back, so I did not repeat it. Ask the user whether to try again.`, ledger: 'unknown', skipped: true };
  // a cached read returns its own text (soft-fail checks still read it); only a repeated action says it was already done
  const text = hit.hit === 'cached' ? hit.text : `Already done (${Math.round(hit.ageMs / 1000)}s ago): ${hit.text}`;
  return { ok: true, text, ledger: hit.hit, skipped: true, ...(hit.untrusted && { untrusted: true }) };
}

// exec() hooks, so the registry stays lean. Owner turns only: a guest is never served from, or recorded in, the owner's ledger.
// ctx.force/fresh/turnId/sessionId come from the orchestrator; the model's args.force is never read.
// ctx.stepKey (the task runner's taskId:stepId:attempt) switches to the keyed mode for any speaker: a task step is journaled
// whoever started it, an effectful call is checked by its key only, and a read is neither cached nor journaled.
function ledgerGate(tool, name, args, ctx) {
  const stepKey = typeof ctx.stepKey === 'string' && ctx.stepKey ? ctx.stepKey : null;
  const led = ctx.ledger && ctx.sessionId && (stepKey || !ctx.turn?.speaker) ? ctx.ledger : null;
  if (!led) return { led: null };
  const c = toolContract(tool);
  const g = { led, c, redact: Array.isArray(tool.journalRedact) ? tool.journalRedact : null };
  if (stepKey) {
    if (c.effect === 'read') return { led: null };
    const hit = led.checkKey?.(stepKey, { idempotent: c.idempotent });
    if (hit) g.res = replyFor(name, hit);
    return g;
  }
  if (ctx.fresh === true) return g;
  const hit = led.check(ctx.sessionId, tool.name, args, { effect: c.effect, idempotent: c.idempotent, volatile: c.volatile, turnId: ctx.turnId, force: ctx.force === true });
  if (hit) g.res = replyFor(name, hit);
  return g;
}

// Only a real success is remembered: a confirm proposal is a question, and a soft failure ("Could not find...") did nothing,
// so a retry must run again.
function ledgerRecord(g, ctx, name, args, text, untrusted) {
  if (!g.led || text.startsWith(NEEDS_OK) || softFail(text) || /^error/i.test(text)) return;
  g.led.record(ctx.sessionId, name, args, { effect: g.c.effect, ok: true, text, untrusted, turnId: ctx.turnId, stepKey: ctx.stepKey, redact: g.redact });
}

// a write that timed out may still have happened: remember it as unknown
function ledgerTimeout(g, ctx, name, args, err) {
  if (g.led && err?.timedOut && g.c.effect !== 'read') g.led.record(ctx.sessionId, name, args, { effect: g.c.effect, ok: false, unknown: true, text: String(err.message), turnId: ctx.turnId, stepKey: ctx.stepKey, redact: g.redact });
}

module.exports = { createLedger, ledgerGate, ledgerRecord, ledgerTimeout };
