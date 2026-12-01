'use strict';
// Skill fast path: a skill that answers without the model (media commands, a pending confirm's yes, timers). Not the owner: none of the
// skill chain runs (it can resolve a pending confirm, save a name or a note, control media, tasks or timers); only the pure-read instant
// answers (time, date, arithmetic, units, days) stay, and the rest goes to the model.
// No deadline of its own: a skill may be mid-action (a confirmed tool is running), and cutting it would let the model repeat it.
// The turn budget still ends it. Returns null (ask the model) or { reply, record?, tool, ok, ask? }.

/** @type {import('../../types/turn').Stage} */
module.exports = {
  name: 'skill',
  deadlineMs: null,
  required: false,
  warn: 'Skill failed, asking the model',
  when: ctx => !!ctx.deps.fastPath,
  fallback: null,
  run: ctx => (ctx.owner
    ? ctx.deps.fastPath(ctx.routeText, { source: ctx.source, lastGroups: ctx.recentGroups(), signal: ctx.signal, ...(ctx.globe?.selection ? { selection: true } : {}) })   // selection: a bare "what's this" is the globe's, not the media skill's
    : ctx.deps.fn.instant(ctx.routeText, { now: new Date() })),
};
