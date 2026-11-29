'use strict';
// Working memory (owner only): the block saved on the user message (the UI shows it; only the newest user message renders it to the model, so
// a finished task's results never ride into the next one) and the hint the interpreter gets (entities only). A guest or unsure turn reads
// nothing. The orchestrator applies the block; this only reads. Returns { block, hint }.

/** @type {import('../../types/turn').Stage} */
module.exports = {
  name: 'workmem',
  deadlineMs: 100,   // sync
  required: false,
  warn: 'Working memory failed, continuing without it',
  when: ctx => !!ctx.deps.workmem && ctx.owner,
  fallback: () => ({ block: null, hint: '' }),
  run(ctx) {
    const { workmem } = ctx.deps;
    const goOn = ctx.deps.fn.isContinue(ctx.text) || ctx.fu?.kind === 'continue';
    return { block: workmem.block(ctx.s.id, { speaker: ctx.speaker, cont: goOn }) || null, hint: workmem.hint(ctx.s.id, { speaker: ctx.speaker }) };
  },
};
