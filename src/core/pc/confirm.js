// Confirmation for risky PC actions. A confirm tool does not act: it calls propose(), which keeps the
// exact action and returns the question. The user's next turn is read by handle() (chained first in
// the orchestrator's fastPath, so it only ever sees the user's own words): a plain yes runs that
// action once, no cancels, anything else or 60 s drops it.
// action: { tool, summary, args, run: async () → string | { text, undo }, undid? }
// Each pending action has an id and a fingerprint (hash of tool + canonical args). handle() re-checks the
// fingerprint, so an action object changed after the user was asked never runs. A second proposal
// replaces the first with a notice and tells the observer the first was dropped.
const crypto = require('node:crypto');
const { isYes, isNo, NEEDS_OK } = require('../brain/guard');

// Contracts (PendingAction, PendingInfo, ResolvedEvent, ReaskedEvent, Confirm): src/core/types/confirm.js
/** @typedef {import('../types/confirm').PendingAction} PendingAction */
/** @typedef {import('../types/confirm').PendingInfo} PendingInfo */
/** @typedef {import('../types/confirm').ConfirmReply} ConfirmReply */

// Stable text for any args: object keys sorted at every depth, so key order never changes it.
/** @param {unknown} args */
function canonicalArgs(args) {
  /** @param {string} _k @param {any} v */
  const sorted = (_k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v);
  try { return JSON.stringify(args, sorted) ?? 'null'; } catch { return '[unserializable]'; }
}
// The same value the task runner computes for a step's waiting proposal.
/** @param {string} tool @param {unknown} args */
const fingerprint = (tool, args) => crypto.createHash('sha256').update(`${tool}
${canonicalArgs(args)}`).digest('hex').slice(0, 16);
/** @param {{ tool?: string, args?: unknown } | null | undefined} action */
const fingerprintOf = action => fingerprint(action?.tool, action?.args);

/**
 * @param {import("../types/confirm").ConfirmOptions} opts
 * @returns {import('../types/confirm').Confirm}
 */
function createConfirm({ now = Date.now, ttlMs = 60000, actionLog = null, onResolved = null, onReasked = null }) {
  /** @type {{ action: PendingAction, at: number, id: string, fingerprint: string } | null} */
  let pending = null;
  // onResolved({ tool, summary, id, fingerprint, ok, text, declined, dropped? }): told once the action ran, the user said no,
  // or a newer proposal replaced it (dropped: true, nothing ran); a task step waits on it.
  // A string it returns is added to the reply on its own line (not for dropped)
  /** @param {import('../types/confirm').ResolvedEvent} r */
  const resolved = r => { if (!onResolved) return ''; try { const x = onResolved(r); return typeof x === 'string' ? x : ''; } catch { return ''; /* an observer must not change the answer */ } };
  /** @param {string} reply @param {string} [note] */
  const withNote = (reply, note) => (note ? `${reply}\n${note}` : reply);

  /** @param {NonNullable<typeof pending>} p @returns {PendingInfo} */
  const info = p => ({ tool: p.action.tool, summary: p.action.summary, id: p.id, fingerprint: p.fingerprint });

  /** @param {PendingAction} action */
  function propose(action) {
    const old = pending;
    pending = { action, at: now(), id: crypto.randomUUID(), fingerprint: fingerprintOf(action) };
    let notice = '';
    // The same action asked again is a refresh, not a drop. A different one drops the old: the user hears it
    // (unless it had timed out) and a task step waiting on it is told.
    if (old && old.fingerprint !== pending.fingerprint) {
      if (now() - old.at <= ttlMs) notice = `The earlier question is dropped: ${old.action.summary}. `;
      resolved({ ...info(old), ok: false, text: 'Dropped: a newer question replaced it.', declined: false, dropped: true });
    }
    return `${NEEDS_OK}${notice}${action.summary}. Say yes to confirm.`;
  }

  /** @param {string} reply @param {string} tool @param {boolean} ok @returns {ConfirmReply} */
  const say = (reply, tool, ok) => ({ reply, record: reply, tool, ok });

  /** @param {string} text @returns {Promise<ConfirmReply | null>} */
  async function handle(text) {
    if (!pending) return null;
    const { action, at } = pending;
    const base = info(pending);
    pending = null;
    if (now() - at > ttlMs) return null;
    if (isNo(text)) return say(withNote('Cancelled.', resolved({ ...base, ok: true, text: 'Cancelled.', declined: true })), action.tool, true);
    if (!isYes(text)) return null;   // something else: the question is dropped, the model takes the text
    if (fingerprintOf(action) !== base.fingerprint) {   // changed after the user was asked: not what they saw
      const out = 'I did not run that: the action changed after I asked. Ask me again.';
      return say(withNote(out, resolved({ ...base, ok: false, text: out, declined: false })), action.tool, false);
    }
    let out, ok = true, undo;
    try {
      const r = await action.run();
      out = r && typeof r === 'object' ? String(r.text) : String(r);
      undo = r && typeof r === 'object' ? r.undo : undefined;
    } catch (err) {
      ok = false;
      out = `That did not work: ${err?.message || err}.`;
    }
    const asksAgain = ok && out.startsWith(NEEDS_OK);   // e.g. still open → "force close it?"
    let note = '';
    if (asksAgain) {
      out = out.slice(NEEDS_OK.length);
      // the action proposed a follow-up question: a task step waiting on the first one now waits on this one
      if (onReasked && pending) { try { onReasked({ ...info(pending), from: action.summary, fromId: base.id, fromFingerprint: base.fingerprint }); } catch { /* observer only */ } }
    } else {
      actionLog?.write({ what: action.tool, args: action.args, result: out, ok, undo, undid: action.undid });
      note = resolved({ ...base, ok, text: out, declined: false });
    }
    return say(withNote(out, note), action.tool, ok);
  }

  return {
    propose,
    handle,
    pending: () => (pending && now() - pending.at <= ttlMs ? pending.action : null),
    pendingInfo: () => (pending && now() - pending.at <= ttlMs ? info(pending) : null),
    clear: () => { pending = null; },
  };
}

module.exports = { createConfirm, fingerprint, canonicalArgs };
