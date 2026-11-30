'use strict';
// Recall (owner only): the memory block for this turn. The cross-system context (what is on screen, the active task) nudges recall, quick chat
// (brief) skips it, and live state alone is the fallback when the assembler has nothing. The assembler call is started at once (the intent
// stage may already have started it: it runs once per turn), then recall waits for the prompt facts, because the profile ids in them are
// excluded from the recalled items. Returns { memo, ids } for the orchestrator to put on the user message, or null when nothing was recalled.
const { liveContext } = require('../../livestate/context');

/** @type {import('../../types/turn').Stage} */
module.exports = {
  name: 'recall',
  deadlineMs: 2500,   // assembler (300 ms per provider) + the prompt facts it waits for (1.5 s at most) + the cortex query
  required: false,
  warn: 'Memory recall failed',
  when: ctx => !!ctx.deps.memoryBlock && ctx.owner,
  fallback: null,
  async run(ctx) {
    const { s, turnStart, hints } = ctx;
    const prev = s.messages.slice(0, turnStart).reverse().find(m => m.role === 'user' && !m.speaker);
    const contextP = hints?.tools !== false ? ctx.turnContext() : null;   // started before the wait: it overlaps with the prompt facts
    const info = ctx.infoP ? await ctx.infoP : {};
    let context = contextP ? await contextP : '';
    if (contextP && !context) context = liveContext(ctx.snap);
    const r = await ctx.deps.memoryBlock.forTurn({ text: ctx.text, previousUserText: prev ? String(prev.content) : '', brief: hints?.tools === false, profileIds: info.memoryIds || [], sessionId: s.id, ...(context ? { context } : {}) });
    return r?.memo ? { memo: String(r.memo), ids: [...(r.ids || [])] } : null;
  },
};
