'use strict';
// Tool discovery (spec 2): the tools that fit the request are OFFERED; exec() still decides what runs. A simple command (high confidence) is
// ranked lexically: no embedding call and no model call. It only reads and decides; the orchestrator applies the outcome to the scope.
// Any failure or a missed deadline keeps the whole loaded set offered (null). Returns null or
//   { act: 'offer', names, turn } | { act: 'none', turn } (offer nothing: the model is told no tool matches) | { act: 'decline', say, turn } (a guest asked for an owner-only tool)
const { spoken } = require('../spoken');

// what a phone question falls back to when its words matched only PC tools: public, read-only lookups that both the remote and the
// household lists already allow (tools/registry.js REMOTE_TOOLS and HOUSEHOLD_TOOLS; a test pins that). web_research is on the remote list
// only: offer() drops it for a resident.
const LOOKUPS = Object.freeze(['web_research', 'web_search', 'lookup_knowledge', 'read_article', 'web_open', 'news_headlines', 'calculate', 'convert_units']);
const LOOKUP_SPEAKERS = new Set(['remote', 'household']);

/** @type {import('../../types/turn').Stage} */
module.exports = {
  name: 'discovery',
  LOOKUPS,
  deadlineMs: 3000,   // the embedding is capped at 250 ms; the rest is the rival question, one constrained decode
  required: false,
  warn: 'Tool discovery failed, offering the whole group',
  when: ctx => !!(ctx.scope && ctx.deps.toolIndex && ctx.deps.intelligence.index !== false && typeof ctx.scope.offer === 'function' && !ctx.signal.aborted),
  fallback: null,
  async run(ctx) {
    const { deps, scope, picked, owner, speaker, source, routeText } = ctx;
    const { tools, toolIndex, intelligence } = deps;
    const { looksUnsure, closeRivals, toolContract, speakerReason } = deps.fn;
    let effectHint = null;
    try { effectHint = looksUnsure(routeText, []) ? 'read' : null; } catch { effectHint = null; }   // a question or discussion reads, it does not act
    const r = await toolIndex.find(routeText, { groups: picked.confidence === 'low' ? null : scope.loaded(), speaker, tainted: !owner, effectHint, lexicalOnly: picked.confidence === 'high' });
    const turn = owner ? { source, tainted: false } : { source, tainted: true, speaker };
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
    // A QUESTION from the owner's phone (remote) or a resident's phone (household) whose words only matched tools that phone may not run
    // ("how many data centers are in austin" hits the PC wallpaper's globe_count) is still a question: offer the public lookups instead of
    // refusing. offer() and exec() re-check every tool for this turn, so nothing new can run. An order ("open spotify") still gets the refusal.
    if (r.outcome === 'not_permitted' && !owner && effectHint === 'read' && LOOKUP_SPEAKERS.has(speaker)) return { act: 'offer', names: [...LOOKUPS], turn };
    if (r.outcome === 'not_permitted' && !owner) return { act: 'decline', say: spoken(speakerReason(turn) || 'I only do that for my owner.'), turn };
    return null;
  },
};
