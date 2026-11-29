'use strict';
// Prompt facts (hardware, what is playing, the memory profile, ...): promptInfo() → { hardware, media, memory, memoryIds, ... } for the system
// prompt. Without it the prompt is the plain one. memoryIds also tells recall which facts the profile already carries. Starts as soon as
// the route is fixed and runs beside recall and the provider status.
/** @type {import('../../types/turn').Stage} */
module.exports = {
  name: 'promptInfo',
  deadlineMs: 1500,   // main.js caps the media read at 600 ms; the rest is local
  required: false,
  warn: 'Prompt facts failed, using the plain prompt',
  when: ctx => !!ctx.deps.systemPrompt,
  fallback: () => ({}),
  run: async ctx => (await ctx.deps.promptInfo({ source: ctx.source, hints: ctx.hints })) || {},
};
