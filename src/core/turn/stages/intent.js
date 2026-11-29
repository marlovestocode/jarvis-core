'use strict';
// Intent (ADR A-002): discover.js decides whether the turn needs the interpreter at all (owner only, unsure or risky matches; simple read-only
// commands never wait on a model) and may act, ask or decline. It only RECOMMENDS groups: risk:'confirm', taint and GUEST_TOOLS still decide
// what runs. Any failure or a missed deadline keeps the rule result (null here). Returns what resolveSelection returns.
const { liveContext } = require('../../livestate/context');

// The owner's recent chat the interpreter reads ("do that again" needs the turn before); guest-marked turns and tool chatter stay out.
const HISTORY_TURNS = 4;
const historyTail = (messages, end) => messages.slice(0, end)
  .filter(m => (m.role === 'user' && !m.speaker) || (m.role === 'assistant' && !m.toolCalls && !m.silent && String(m.content || '').trim()))
  .slice(-HISTORY_TURNS).map(m => ({ role: m.role, content: String(m.content) }));

/** @type {import('../../types/turn').Stage} */
module.exports = {
  name: 'intent',
  deadlineMs: 4500,   // the interpreter's own budget is 4 s (skills/intent.js BUDGET_MS); this is the backstop
  required: false,
  warn: 'Intent reading failed, using the rule result',
  when: ctx => !!(ctx.picked && ctx.deps.catalog && ctx.hints?.tools !== false && ctx.deps.tools?.turn && !ctx.signal.aborted),
  fallback: null,
  async run(ctx) {
    const { deps, owner, s, turnStart } = ctx;
    // the hint is only worth its cost when recall would build it anyway (owner turn with a memory block)
    const hint = owner && deps.memoryBlock ? await ctx.turnContext() : '';
    let live = '';
    if (owner) { try { live = liveContext(ctx.snap); } catch { live = ''; } }   // the live line is a nicety: without it the interpreter reads the text alone
    return deps.resolveSelection({
      text: ctx.routeText, rule: ctx.picked, history: owner ? historyTail(s.messages, turnStart) : [], lastGroups: ctx.lastGroupsNow(), hint, live,
      memory: ctx.wmHint, catalog: deps.catalog, provider: ctx.provider, embed: deps.embed, owner, signal: ctx.signal, hints: ctx.hints,
    });
  },
};
