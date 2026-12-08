'use strict';
// Validator policy (blueprint S2). A model draft that came back with no tool call is read by these rules, in this order; the first one that
// applies and still has tries left sends the turn back for another round (COMPOSING → EXECUTING, reason = the rule's name) with its nudge
// added to the next call. The order IS the priority: it used to be the order of `continue` statements in the compose loop.
//   { name, applies(draft, c) → falsy | data, nudge(draft, c, data) → string, log(draft, c, data) → string, maxTries,
//     escalate?(c, data)   a rule that also changes the plan (the quick-chat router miss), run before the nudge is read
//     canRetry?(c)         false: the rule applies but may not fire now (the turn is being stopped)
//     spent?(draft, c)     it applies but cannot fire (tries used up, or canRetry false): a last chance to repair the draft in place }
// draft is { text }: a rule may rewrite it only through spent(). c is the compose view (see TurnView): plain values read when the check runs.
// Two limits are not about a draft and live beside the table: 'model' (a failed model call is tried once more) and 'cap' (the tool-round
// limit gives one last round with no tools); policy.take() counts them the same way.
const { unbackedClaim, ungroundedFigures, unbackedCitations, stripUnbackedCitations } = require('../brain/guard');

// Asked of a model that answered nothing: say it once more, plainly. Never saved to the chat.
const NUDGE_AFTER_TOOL = 'Answer the user now, in one or two sentences, using the tool results above.';
const NUDGE_PLAIN = "Reply to the user's last message in one or two sentences.";
// A reply that refuses ("I cannot access the queue") or asks the user to clarify, on a turn where a skill area matched and no tool was called:
// the small model gave up without trying. It is asked once more, with the names of the tools it has.
const GAVE_UP = /\b(?:I (?:cannot|can't|can not|am unable|am not able|do not have|don't have)|(?:unable|not able) to|no way to|cannot access|(?:are|do) you (?:referring|mean)|did you mean|could you (?:clarify|specify)|can you (?:clarify|specify))\b/i;
const nudgeGaveUp = names => `You answered without trying a tool, but these tools are loaded for this request: ${names.join(', ')}. Read-only questions need no confirmation. Pick the one that fits and call it now, then answer from its result. Only say you cannot do it if none of them fits.`;
const NUDGE_CLAIM = 'Your last reply said something was done, or stated what is playing, without calling a tool. Call the tool that does it or checks it now, then answer only from its result. If no tool fits, say you cannot do that.';
const nudgeGround = figs => `Your reply gave figures that appear in no tool result or message, or sit under a different label there: ${figs.join(', ')}. Answer again using only the numbers the tools returned, each next to the label the tool gave it, or say you could not confirm them.`;
const nudgeCite = bad => `Some citations point at a source that does not say that: ${bad.slice(0, 2).map(b => `"${b.sentence.replace(/\s+/g, ' ').slice(0, 120)}" (${b.reason})`).join('; ')}. Answer again from the passages: put each [n] only after a fact that passage states, and leave out what no passage says.`;
// It used to end "say plainly what you could not get": sent after a tool that worked, the small model made up a failure (2026-12-04).
const NUDGE_CAP = 'Stop calling tools. Answer the user now from the tool results above. Mention something you could not get only if a tool failed or none was called for it.';
const NUDGE_NO_MATCH = 'No tool matches this request: do not invent one. For a question you cannot answer for sure, search the web (web_research or web_search) and answer from it; never tell the user to look it up. Otherwise answer from what you know or say you cannot do it.';
// Typed text is not a transcript: "I did not catch that" on a typed request is a router miss, not a mishearing.
const REFUSAL = /\b(?:did ?n[o']?t|didn't) catch\b|\bsay it again\b/i;
const NUDGE_REDO = 'The user typed this request; it is not a mishearing. If a tool can do what they asked, call it now and answer from its result. If no tool fits, answer plainly.';
// A reply that sends the user off to search ("I'd recommend checking online", "you can look that up") on a turn where no web search ran:
// Jarvis can search, so it must (owner ask 2026-12-08: "if Jarvis is going to tell me to search something up, he should search it up himself").
const SELF_SEARCH = /\b(?:I(?:'d| would)? (?:recommend|suggest)(?:ing)? (?:you )?(?:check|search|look|visit|consult|google)|(?:you|users?) (?:can|could|may|might|should|would need to|will need to|'ll need to|need to|want to|would want to|may want to|might want to) (?:try )?(?:search|look (?:it |that |this |them |those )?up|look online|google|check (?:online|the web|local|official|with|out|a |an |the )|visit|consult|refer to)|(?:search|look|google) (?:it|that|this) (?:up|online)|try (?:searching|googling|looking (?:it |that )?up)|(?:check|search(?:ing)?|look(?:ing)?) online|a quick (?:google |web |online )?search|(?:search|check) (?:on )?(?:google|the (?:web|internet))|I (?:can(?:not|'t)|do(?:n't| not)) (?:browse|search|access) the (?:web|internet))/i;
const WEB_TOOLS = new Set(['web_research', 'web_search', 'web_open']);
const nudgeSelfSearch = tool => `Do not tell the user to search or look it up: you can search the web yourself. Call ${tool} now with the user's question in plain words, then answer from what it returns${tool === 'web_research' ? ' and name the sources' : ''}. If it finds nothing, say so.`;
const LOOKUP_ASK = /call lookup_knowledge with the query "([^"]+)"/;
const NUDGE_FREE = new Set(['more_skills', 'find_tools']);   // loading tools is not a tool the model could have used to answer
const nameOf = t => t.name || t.function?.name;
const researchTexts = c => c.messages.slice(c.turnStart).filter(m => m.role === 'tool').map(m => String(m.content));
const refusalOf = (draft, c) => c.source !== 'voice' && REFUSAL.test(draft.text);   // a refusal like "I didn't catch that" is only a router miss on typed text

/** @type {ReadonlyArray<import('../types/turn').PolicyRule>} */
const RULES = Object.freeze([
  {
    // an empty answer (often right after a tool) is a model hiccup, not a reply: ask once more, then fall back to the last tool result
    name: 'empty',
    maxTries: 1,
    applies: (d, c) => !d.text.trim() && !c.question,
    canRetry: c => !c.aborted,
    nudge: (d, c) => (c.toolRounds > 0 ? NUDGE_AFTER_TOOL : NUDGE_PLAIN),
    log: () => 'Model answered nothing; asking again',
    spent(d, c) {
      const lastTool = [...c.messages].reverse().find(m => m.role === 'tool');
      if (c.toolRounds > 0 && lastTool && !/^error/i.test(String(lastTool.content))) d.text = c.capText(lastTool.content, 400);
    },
  },
  {
    // the router took this for quick chat (no tools) but the reply claims an action or refuses a typed request: a router miss. Redo the turn as a tool turn once.
    name: 'escalate',
    maxTries: 1,
    applies: (d, c) => {
      if (!(!c.useTools && c.hints?.tools === false && c.toolsCapable && c.hasTools && c.toolRounds === 0 && !c.error)) return false;
      const refusal = refusalOf(d, c);
      return unbackedClaim(d.text, c.okTools) || refusal ? { refusal } : false;
    },
    escalate: (c, data) => c.escalate(data.refusal),
    nudge: (d, c, data) => (data.refusal ? NUDGE_REDO : NUDGE_CLAIM),
    log: (d, c, data) => (data.refusal ? 'Quick chat refused a typed request; redoing the turn with tools' : 'Quick chat claimed an action; redoing the turn with tools'),
  },
  {
    // the model claimed an action or a media state without calling any tool: make it use a tool rather than leave a claim
    name: 'claim',
    maxTries: 1,
    applies: (d, c) => !!c.useTools && c.toolRounds === 0 && !c.error && unbackedClaim(d.text, c.okTools),
    nudge: () => NUDGE_CLAIM,
    log: () => 'Reply claimed an action no tool confirmed; asking again with a tool',
  },
  {
    // globe_focus moved the globe and asked for a description via lookup_knowledge, but the small model answered from memory (and invented an excuse): ask once for the lookup
    name: 'describe',
    maxTries: 1,
    applies: (d, c) => {
      if (!(c.toolRounds > 0 && !c.error && !c.stopped)) return false;
      const turnTools = c.messages.slice(c.turnStart).filter(m => m.role === 'tool');
      const ask = turnTools.map(m => LOOKUP_ASK.exec(String(m.content))).filter(Boolean).pop();
      return ask && !turnTools.some(m => m.name === 'lookup_knowledge') && (c.useTools || []).some(t => nameOf(t) === 'lookup_knowledge') ? ask[1] : false;
    },
    nudge: (d, c, query) => `Call lookup_knowledge with the query "${query}" now, then describe it from the passages it returns. Do not answer from memory.`,
    log: () => 'Globe moved but the description was not looked up; asking for the lookup',
  },
  {
    // a refusal ("I cannot access the queue") on a turn where a skill area matched and no tool was tried: ask once more, with the names of the tools
    name: 'gaveUp',
    maxTries: 1,
    applies: (d, c) => {
      if (!(c.useTools && c.toolRounds === 0 && !c.error && !c.stopped && d.text.trim() && GAVE_UP.test(d.text) && (c.picked || []).some(id => id !== 'core' && id !== 'knowledge'))) return false;
      const names = (c.useTools || []).map(nameOf).filter(n => n && !NUDGE_FREE.has(n));
      return names.length ? names : false;
    },
    nudge: (d, c, names) => nudgeGaveUp(names),
    log: () => 'Reply gave up without trying a tool; asking again with the tool names',
  },
  {
    // the reply tells the user to search or look it up, and no web search ran this turn: run it ourselves (owner ask 2026-12-08)
    name: 'selfSearch',
    maxTries: 1,
    applies: (d, c) => {
      if (!(c.useTools && c.webTool && !c.error && !c.stopped && !c.question && d.text.trim() && SELF_SEARCH.test(d.text))) return false;
      return c.messages.slice(c.turnStart).some(m => m.role === 'tool' && WEB_TOOLS.has(m.name)) ? false : c.webTool;
    },
    nudge: (d, c, tool) => nudgeSelfSearch(tool),
    log: () => 'Reply told the user to search it up; asking for the web search',
  },
  {
    // text chat, after tools ran: a precise figure in the answer that no tool result or message contains is checked once
    name: 'ground',
    maxTries: 1,
    applies: (d, c) => {
      if (!(c.toolRounds > 0 && !c.error && d.text.trim())) return false;
      const evidence = c.messages.slice(c.turnStart).filter(m => m.role === 'tool' || m.role === 'user').map(m => String(m.content));
      const figs = ungroundedFigures(d.text, evidence);
      return figs.length ? figs : false;
    },
    nudge: (d, c, figs) => nudgeGround(figs),
    log: (d, c, figs) => `Reply had figures no tool result contains (${figs.join(', ')}); asking again`,
  },
  {
    // after web_research: each [n] in the reply must point at a source whose passage says what the sentence says (owner OK 2026-12-08).
    // Asked once; if the next draft still fails, the unbacked sentences are taken out before the reply goes out.
    name: 'cite',
    maxTries: 1,
    applies: (d, c) => {
      if (!(c.toolRounds > 0 && !c.error && d.text.trim())) return false;
      const bad = unbackedCitations(d.text, researchTexts(c));
      return bad.length ? bad : false;
    },
    nudge: (d, c, bad) => nudgeCite(bad),
    log: (d, c, bad) => `Reply cited sources that do not back it (${[...new Set(bad.map(b => `[${b.n}]`))].join(', ')}); asking again`,
    spent(d, c) { d.text = stripUnbackedCitations(d.text, researchTexts(c)); },
  },
]);

// Limits that are not about a draft: a failed model call ('model') and the tool-round limit ('cap'), one each per turn.
const LIMITS = Object.freeze({ model: 1, cap: 1 });

/**
 * One per turn: counts what has fired so far.
 * @param {ReadonlyArray<import('../types/turn').PolicyRule>} [rules]
 * @returns {import('../types/turn').Policy}
 */
function createPolicy(rules = RULES) {
  /** @type {Map<string, number>} */
  const tries = new Map();
  const used = name => tries.get(name) || 0;
  return {
    // the first rule that applies and may fire → { rule, nudge, log }, counted; null → the draft stands
    check(draft, c) {
      for (const r of rules) {
        const data = r.applies(draft, c);
        if (!data) continue;
        if (used(r.name) >= r.maxTries || (r.canRetry && !r.canRetry(c))) { if (r.spent) r.spent(draft, c); continue; }
        tries.set(r.name, used(r.name) + 1);
        if (r.escalate) r.escalate(c, data);
        return { rule: r.name, nudge: r.nudge(draft, c, data), log: r.log(draft, c, data) };
      }
      return null;
    },
    // 'model' / 'cap': true (and counted) while the limit has room
    take(name) {
      if (used(name) >= (LIMITS[name] ?? 1)) return false;
      tries.set(name, used(name) + 1);
      return true;
    },
    mark(name) { tries.set(name, Math.max(used(name), 1)); },
    fired: name => used(name) > 0,
    tries: used,
  };
}

module.exports = { RULES, LIMITS, createPolicy, NUDGE_CAP, NUDGE_NO_MATCH, SELF_SEARCH };
