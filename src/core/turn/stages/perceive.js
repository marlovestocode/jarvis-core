'use strict';
// Perceive: one live-state snapshot per turn, and the short follow-up it lets us resolve ("do it again", "pause").
// Only the owner continues the owner's actions. A failure leaves the turn as if live state were not there.
const { resolveFollowUp } = require('../../livestate/followup');
const { degraded } = require('../pipeline');

/** @type {import('../../types/turn').Stage} */
module.exports = {
  name: 'perceive',
  deadlineMs: 100,   // sync: the deadline only guards a live source that turns out to be slow
  required: false,
  warn: 'Live state failed, continuing without it',
  when: ctx => !!ctx.deps.live,
  fallback: () => ({ snap: null, fu: null }),
  run(ctx) {
    const snap = ctx.deps.live.snapshot();
    try {
      return { snap, fu: ctx.owner ? resolveFollowUp(ctx.text, snap) || null : null };
    } catch (err) {
      return degraded(err?.message || err, { snap, fu: null });
    }
  },
};
