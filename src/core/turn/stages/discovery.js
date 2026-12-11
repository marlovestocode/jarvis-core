'use strict';
// Tool discovery (spec 2): the tools that fit the request are OFFERED; exec() still decides what runs. A simple command (high confidence) is
// ranked lexically: no embedding call and no model call. It only reads and decides; the orchestrator applies the outcome to the scope.
// Any failure or a missed deadline keeps the whole loaded set offered (null). Returns null or
//   { act: 'offer', names, turn } | { act: 'none', turn } (offer nothing: the model is told no tool matches) | { act: 'decline', say, turn } (a guest asked for an owner-only tool)
const { spoken } = require('../spoken');

/** @type {import('../../types/turn').Stage} */
module.exports = {
  name: 'discovery',
  deadlineMs: 3000,   // the embedding is capped at 250 ms; the rest is the rival question, one constrained decode
  required: false,
  warn: 'Tool discovery failed, offering the whole group',
  when: ctx => !!(ctx.scope && ctx.deps.toolIndex && ctx.deps.intelligence.index !== false && typeof ctx.scope.offer === 'function' && !ctx.signal.aborted),
  fallback: null,
  async run(ctx) {
    const { deps, scope, picked, owner, speaker, channel = null, source, routeText } = ctx;
    const { tools, toolIndex, intelligence } = deps;
    const { looksUnsure, closeRivals, toolContract, speakerReason } = deps.fn;
    let effectHint = null;
    try { effectHint = looksUnsure(routeText, []) ? 'read' : null; } catch { effectHint = null; }   // a question or discussion reads, it does not act
    const r = await toolIndex.find(routeText, { groups: picked.confidence === 'low' ? null : scope.loaded(), speaker, channel, tainted: !owner, effectHint, lexicalOnly: picked.confidence === 'high' });
    const turn = owner ? { source, tainted: false } : { source, tainted: true, speaker, ...(channel ? { channel } : {}) };   // channel 'phone': the paired phone's own tools (PHONE_ONLY) are offered
    if (r.outcome === 'tools') {
      let names = r.tools.map(t => t.name);
      // two write tools that fit equally well: one constrained question, only when no model call was made for this turn yet
      const rivals = intelligence.disambiguate !== false && owner && !ctx.decision && picked.confidence !== 'high'
        ? closeRivals(r.tools, n => { const t = tools.get?.(n); return t ? toolContract(t).effect : 'read'; }) : null;
      if (rivals) {
        const pick = await toolIndex.disambiguate({ provider: ctx.provider, text: routeText, candidates: rivals.map(n => ({ name: n, summary: tools.get?.(n)?.description })), signal: ctx.signal });
        if (pick) names = names.filter(n => !rivals.includes(n) || n === pick);
      }
      return { act: 'offer', names, turn };
    }
    // zero overlap on a simple command or without embeddings proves nothing ("make it louder"): only a hybrid miss or an unmatched rule narrows to nothing
    if (r.outcome === 'none' && (r.mode === 'hybrid' || picked.confidence === 'low')) return { act: 'none', turn };
    if (r.outcome === 'not_permitted' && !owner) return { act: 'decline', say: spoken(speakerReason(turn) || 'I only do that for my owner.'), turn };
    return null;
  },
};
