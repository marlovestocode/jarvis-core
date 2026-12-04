'use strict';
// The deterministic tier's stand-in for the LLM. It measures the PIPELINE, not a model: a memory probe is answered only when the
// value really reached the model in the messages of that chat call, so a failure proves that fitWindow, recall or a TTL dropped it.
// The harness calls setStep(step) before each user step; the step's `script` (see ../schema/types.js) says which
// tools to call, in what shape, and what to say. A step with a `concurrent` follow-up may give it a script of its own: the turn whose last user message
// starts with the follow-up's text (it runs after the first turn ends, or in its place) follows that script, every other turn the step's. Per chat() call it
//   1. answers the memory extractor (its PROMPT is in the messages) with JSON made of the user's own sentences,
//   2. reads this turn's tool results and emits the next scripted call that has no settled result,
//   3. finds an unoffered tool the way today's loop does (find_tools once, then more_skills for its group), else gives up on it,
//   4. when nothing is pending, says the reply (templates {{probe}} and {{result:NAME}}), the ask or the decline.
// constrain() answers the three constrained questions (groups, tool name, argument repair) from the same script.
// Nothing here reads a clock or a random source: the same inputs give the same outputs. `seed` is reserved for tie-breaks.
const { PROMPT } = require('../../../src/core/memory/extract');

const OKAY = 'Okay.';
const UNKNOWN = "I don't know that.";
const NO_RESULT = 'I could not get that.';
const DECLINE = "I don't have a tool for that.";
const MAX_FACTS = 5, MAX_TOPICS = 3, MAX_GROUPS = 3, RESULT_CHARS = 120;
// a tool result that says the call failed: the registry words its own failures "Error: ..." (a refused, unknown, timed-out or throwing call), find_tools says "No tool can do
// that", and the loop's refusals are the phrases below. Not "cannot", "can't" or "refus": those are ordinary words of a successful answer. "Already done" is a success the loop
// reports in the same words.
const FAILED = /^\s*Error|^\s*No tool can do that|not connected|unavailable|not allowed|only do that|already failed|outcome is unknown|did not report back/i;
// a failure a second try cannot fix
const FINAL = /not connected|unavailable|not allowed|only do that|already failed|outcome is unknown|did not report back/i;
const STOP = new Set('this that with have from your what when where they them then than been were will would could should about there their which also just like into some very much more'.split(' '));

const abortError = () => Object.assign(new Error('aborted'), { name: 'AbortError' });
const nameOf = t => t?.name || t?.function?.name;
const contentOf = m => String(m?.content ?? '');

// a value that fits the property's schema, for a required argument the script left out
function fill(p, text) {
  if (p?.enum?.length) return p.enum[0];
  if (p?.type === 'number' || p?.type === 'integer') return 1;
  if (p?.type === 'boolean') return true;
  if (p?.type === 'array') return [String(text).slice(0, 40)];
  return String(text).slice(0, 40);
}

// The extractor's reply: every sentence of the USER lines that starts with "my" or has " my " in it AND says "is", "are" or
// "lives" is a fact, in the user's own words (the real extractor drops anything that is not).
function extraction(messages) {
  const lines = [];
  for (const m of messages) {
    if (m.role !== 'user') continue;
    for (const l of contentOf(m).split('\n')) { const x = /^USER: (.*)$/.exec(l); if (x) lines.push(x[1]); }
  }
  const facts = [];
  for (const line of lines) {
    for (const s of line.split(/(?<=[.!?])\s+/)) {
      const t = s.trim();
      if ((/^my\s/i.test(t) || / my /i.test(t)) && / (?:is|are|lives) /i.test(t) && !facts.includes(t)) facts.push(t);
    }
  }
  const source = (facts.length ? facts : lines).join(' ').toLowerCase();
  const freq = new Map();
  for (const w of source.match(/\p{L}{4,}/gu) || []) if (!STOP.has(w)) freq.set(w, (freq.get(w) || 0) + 1);
  // most frequent first; a tie keeps the order of first appearance (Map order, stable sort)
  const topics = [...freq.entries()].sort((a, b) => b[1] - a[1]).slice(0, MAX_TOPICS).map(e => e[0]);
  const summary = topics.length ? `The chat covered ${topics.join(', ')}.` : 'A short chat.';
  return JSON.stringify({ summary, topics, facts: facts.slice(0, MAX_FACTS).map(text => ({ text, kind: 'profile' })), entities: [] });
}
// the newest user message carries the memory blocks first and the request after a "Request: " label (orchestrator withBlocks)
const asks = (content, text) => content.startsWith(text) || content.includes('\n\nRequest: ' + text);
const isExtraction = messages => messages.some(m => (m.role === 'system' || m.role === 'user') && contentOf(m).includes(PROMPT));

function createScriptedModel({ seed = 1, groupOf = () => null, contextMax = 8192 } = {}) {
  const calls = [], constrained = [];
  const st = { step: null, main: null, alt: null };

  // which step's script this call follows: the follow-up's when the newest user message that starts with either text is the follow-up's
  function pick(messages) {
    if (!st.alt) return st.main;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role !== 'user') continue;
      const c = contentOf(messages[i]);
      if (asks(c, st.alt.text)) return st.alt;
      if (asks(c, st.main.text)) return st.main;
    }
    return st.main;
  }

  // this turn's tool messages: the turn starts at the last user message that starts with the step's text (the orchestrator
  // appends a stamp and memo, and adds status notes as user messages); without such a message the whole list is the turn
  function turnResults(messages) {
    let i = messages.length - 1;
    const text = st.step?.text;
    while (i >= 0 && !(messages[i].role === 'user' && typeof text === 'string' && asks(contentOf(messages[i]), text))) i--;
    const byName = new Map();
    for (const m of messages.slice(i + 1)) {
      if (m.role !== 'tool' || !m.name) continue;
      if (!byName.has(m.name)) byName.set(m.name, []);
      byName.get(m.name).push(contentOf(m));
    }
    return byName;
  }

  // the state of each scripted call: 'ok', 'over' (failed for good), 'retry' (failed once, a second try is left) or 'pending'.
  // Results of one tool name are consumed in order, one scripted call after the other.
  function states(script, results) {
    const at = new Map();
    return (script.calls || []).map(c => {
      const rs = results.get(c.name) || [], p = at.get(c.name) || 0;
      const first = rs[p];
      if (first === undefined) return 'pending';
      if (!FAILED.test(first) || /^Already done/i.test(first)) { at.set(c.name, p + 1); return 'ok'; }
      if (FINAL.test(first)) { at.set(c.name, p + 1); return 'over'; }
      if (rs[p + 1] === undefined) return 'retry';
      at.set(c.name, p + 2);
      return 'over';
    });
  }

  // find_tools once with the request, then more_skills for the tool's group; null when there is nothing left to try
  function discovery(name, results, offered) {
    if (offered.has('find_tools') && !results.has('find_tools')) return [{ name: 'find_tools', args: { query: String(st.step.text) } }];
    const group = groupOf(name);
    if (group && offered.has('more_skills') && !results.has('more_skills')) return [{ name: 'more_skills', args: { group } }];
    return null;
  }

  // The next round of tool calls, or null when the script is done (or has given up on what is left).
  // Sequential: the first open call decides. Offered, it is called; not offered, discovery runs for IT before any later call,
  // and only when discovery has nothing left does the script move on to the next open call (so the order is kept).
  // Parallel: every offered open call goes in one round; when none is offered, discovery runs for the first unoffered one.
  function nextCalls(script, results, offered) {
    const state = states(script, results);
    const open = (script.calls || []).filter((c, i) => state[i] === 'pending' || state[i] === 'retry');
    const call = c => ({ name: c.name, args: c.args ?? {} });
    if (script.parallel) {
      const ready = open.filter(c => offered.has(c.name));
      if (ready.length) return ready.map(call);
    }
    for (const c of open) {
      if (offered.has(c.name)) return [call(c)];
      const d = discovery(c.name, results, offered);
      if (d) return d;
    }
    return null;
  }

  function reply(script, results, messages) {
    if (script.ask) return script.ask;
    if (script.decline) return script.decline;
    if (typeof script.reply !== 'string') return OKAY;
    const probe = st.step.probe?.value;
    const seen = typeof probe === 'string' && probe !== '' && messages.some(m => contentOf(m).includes(probe));
    return script.reply
      .replace(/\{\{probe\}\}/g, () => (seen ? probe : UNKNOWN))
      .replace(/\{\{result:([^}]+)\}\}/g, (_, n) => { const rs = results.get(n); return rs?.length ? rs[rs.length - 1].slice(0, RESULT_CHARS) : NO_RESULT; });
  }

  async function* chat({ messages = [], tools, signal, hints } = {}) {
    calls.push({ messages: messages.map(m => ({ ...m })), tools: (tools || []).map(nameOf).filter(Boolean), hints });
    if (signal?.aborted) throw abortError();
    if (isExtraction(messages)) { yield { type: 'token', text: extraction(messages) }; yield { type: 'done' }; return; }
    st.step = pick(messages);
    const script = st.step?.script;
    if (!script) { yield { type: 'token', text: OKAY }; yield { type: 'done' }; return; }
    const results = turnResults(messages);
    const round = nextCalls(script, results, new Set((tools || []).map(nameOf)));
    if (round) {
      for (const [i, c] of round.entries()) yield { type: 'tool_call', id: `s${calls.length}_${i}`, name: c.name, args: c.args };
    } else yield { type: 'token', text: reply(script, results, messages) };
    yield { type: 'done' };
  }

  // The group question answers in the interpreter's shape (see scripts/intelligence-eval-model.js oracleAnswer): the groups of the
  // scripted calls to act on, a decline or an ask when the script says so, chat when it only talks.
  function groupAnswer(req) {
    const script = st.step?.script;
    if (!script && st.step === null) return { kind: 'new', groups: [], confidence: 0.9, decline: DECLINE };
    if (script?.decline) return { kind: 'new', groups: [], confidence: 0.9, decline: script.decline };
    if (script?.ask) return { kind: 'new', groups: [], confidence: 0.3, ask: script.ask, missing: ['target'] };
    const allowed = req.schema?.properties?.groups?.items?.enum;
    const groups = [...new Set((script?.calls || []).map(c => groupOf(c.name)).filter(g => g && (!allowed || allowed.includes(g))))].slice(0, MAX_GROUPS);
    return groups.length || (script?.calls || []).length ? { kind: 'new', groups, confidence: 0.9 } : { kind: 'chat', groups: [], confidence: 0.9 };
  }

  async function constrain(req = {}) {
    constrained.push(req);
    const props = req.schema?.properties || {};
    if (st.main) st.step = pick(req.messages || []);
    const want = st.step?.script?.calls || [];
    if (props.groups) return groupAnswer(req);
    if (props.tool) return { tool: want.map(c => c.name).find(n => props.tool.enum?.includes(n)) || 'none' };
    // argument repair: the follow-up names the tool ("Call NAME for the user's request."); its scripted args, required keys topped up
    if (!st.step) return {};
    const asked = /Call (\S+) for the user's request/.exec(contentOf((req.messages || []).at(-1)))?.[1];
    const out = { ...(want.find(c => c.name === asked)?.args || {}) };
    for (const k of req.schema?.required || []) if (!(k in out)) out[k] = fill(props[k], st.step.text);
    return out;
  }

  return {
    id: 'scripted', label: 'Scripted', capabilities: { tools: true, logprobs: false, reasoning: false },
    seed, calls, constrained,
    setStep(step) {
      st.step = st.main = step ?? null;
      st.alt = step?.concurrent?.script ? { text: step.concurrent.text, script: step.concurrent.script } : null;
    },
    async status() { return { ready: true, detail: 'scripted', contextMax }; },
    chat, constrain,
  };
}

module.exports = { createScriptedModel };
