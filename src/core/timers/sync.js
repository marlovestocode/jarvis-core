'use strict';
// One set of timers, alarms and reminders for the PC and the phone app (plan docs/specs/2026-12-08-phone-timers-sync.md).
// The PC's store (store.js) is the shared list. The phone keeps its own copy and rings it itself (AlarmManager), so a timer
// rings on the phone even when the PC is off or out of reach. What the phone changed while away comes in as ops:
//   { op: 'add', id, kind, label, due, repeat? }   a timer the phone made, under the phone's own id ('p…'), so both sides name it alike
//   { op: 'cancel', id }                           cancelled on the phone
//   { op: 'done', id, due }                        it rang on the phone; the PC lets it go quietly (a repeat moves to its next time)
// Each list the phone takes marks those timers as on that phone (store.js phones), so the PC knows which device rings:
//   ringFor({ id, due, phones, missed }) → 'pc' | 'phone'
//     missed (the PC was off)     'phone' when a phone had it (it rang there), else 'pc' (said as missed, as before)
//     you are at the PC           'pc': Jarvis says it out loud; the phone posts a quiet "rang on your PC" instead of ringing
//     you are away from the PC    'phone' when a phone has it: the PC stays quiet (a desktop notification only)
//     no phone has it yet         'pc'
// The answer is kept per timer for a while, so the PC's own firing and the phone's "should I ring?" never disagree.
const { KINDS, PHONE_ID } = require('./store');
const { validRepeat } = require('./recur');

const MAX_OPS = 20;
const MAX_TIMERS = 60;
const LABEL_MAX = 120;
const TIMER_MAX_MS = 7 * 864e5;
const LATER_MAX_MS = 400 * 864e5;
const KEEP_MS = 15 * 60e3;   // a ring decision is remembered this long

const str = (v, n) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, n) : '');

function createTimerSync({ schedulerFor, atPc = () => false, now = Date.now, log = () => {} }) {
  if (typeof schedulerFor !== 'function') throw new TypeError('timer sync needs schedulerFor');
  const decided = new Map();   // `${id}:${due}` → { who, at }

  // ops from one phone → { applied, refused }; an op that no longer fits (already gone, already added) is skipped, not refused
  function apply(device, ops) {
    const sch = schedulerFor(device);
    if (!sch) return { applied: 0, refused: 0 };
    let applied = 0, refused = 0;
    for (const op of (Array.isArray(ops) ? ops : []).slice(0, MAX_OPS)) {
      const id = typeof op?.id === 'string' ? op.id : '';
      try {
        if (op?.op === 'add') {
          if (!PHONE_ID.test(id)) { refused++; continue; }
          if (sch.get(id)) continue;   // sent twice (the answer was lost): already here
          const kind = KINDS.includes(op.kind) ? op.kind : null;
          const due = Number(op.due);
          const repeat = op.repeat && validRepeat(op.repeat) ? op.repeat : null;
          const label = str(op.label, LABEL_MAX);
          if (!kind || !Number.isFinite(due) || due < now() - 60 * 60e3 || due > now() + (kind === 'timer' ? TIMER_MAX_MS : LATER_MAX_MS) || (kind === 'reminder' && !label) || sch.list().length >= MAX_TIMERS) { refused++; continue; }
          sch.add({ id, kind, label, due, ...(repeat ? { repeat } : {}), phones: [device.id] });
          applied++;
        } else if (op?.op === 'cancel') {
          if (sch.cancel({ id }).length) applied++;
        } else if (op?.op === 'done') {
          const t = sch.get(id);
          // only that time: a repeat that already moved on (or a timer set again) stays
          if (t && t.due === Number(op.due)) { sch.done(id); applied++; }
        } else refused++;
      } catch (err) { refused++; log(`timer sync: ${op?.op} failed: ${String(err?.message || err).slice(0, 120)}`); }
    }
    if (applied || refused) log(`timer sync: ${device.name || device.id} sent ${applied} change(s)${refused ? `, ${refused} refused` : ''}`);
    return { applied, refused };
  }

  // the list as one phone gets it. labels: false for the widget key's background read (nothing personal without the fingerprint).
  // follow: the phone rings these itself, so they are marked as on that phone.
  function view(device, { labels = true, follow = true } = {}) {
    const sch = schedulerFor(device);
    if (!sch) return { timers: [], at: now() };
    const out = [];
    for (const t of sch.list()) {
      if (follow) { try { sch.mark(t.id, device.id); } catch { /* the list still goes out */ } }
      out.push({ id: t.id, kind: t.kind, due: t.due, created: t.created, ...(t.repeat ? { repeat: t.repeat } : {}), ...(labels ? { label: t.label } : { named: !!t.label }) });
    }
    return { timers: out, at: now() };
  }

  function ringFor({ id, due, phones = [], missed = false }) {
    const key = `${id}:${due}`;
    for (const [k, d] of decided) if (now() - d.at > KEEP_MS) decided.delete(k);
    const kept = decided.get(key);
    if (kept) return kept.who;
    const followed = Array.isArray(phones) && phones.length > 0;
    let present = false;
    try { present = atPc() === true; } catch { /* unknown: as if away */ }
    const who = missed ? (followed ? 'phone' : 'pc') : present ? 'pc' : followed ? 'phone' : 'pc';
    decided.set(key, { who, at: now() });
    return who;
  }

  // the phone's question as its alarm goes off: is this one ringing on the PC instead?
  function ask(device, { id, due }) {
    if (device.role === 'resident') return 'phone';   // the PC never says a resident's timers out loud
    const sch = schedulerFor(device);
    const t = sch?.get(String(id || ''));
    const d = Number(due);
    if (!Number.isFinite(d)) return 'phone';
    // already fired here (gone from the store) or not known: the decision kept from the PC's firing, else the phone rings
    const key = `${id}:${d}`;
    if (!t || t.due !== d) return decided.get(key)?.who || 'phone';
    return ringFor({ id: t.id, due: t.due, phones: [...(t.phones || []), device.id] });
  }

  return { apply, view, ringFor, ask };
}

module.exports = { createTimerSync, MAX_OPS, MAX_TIMERS };
