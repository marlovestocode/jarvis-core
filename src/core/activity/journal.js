'use strict';
// Activity journal: what JARVIS did, turn by turn, for the wallpaper's Activity panel (GET /ai/activity on the bridge).
// Built from the bus alone: every event a turn causes carries corr = its turnId (bus.withCorr in the orchestrator), so the
// turn's route, tool calls, fetches, warnings and timing are gathered without touching the turn loop. The words (what was
// asked, each call's arguments and result, the model's note before a call, the reply) are read from the chat history once
// the turn ends: turnId is `<sessionId>:<index of the user message>`.
// Fetches and tool calls that no turn caused (no corr: the globe's radar frames, the weather watch, a scheduled task) are
// grouped into background entries, one per source per burst, so a refresh of 24 radar frames reads as one line.
//   createActivityJournal({ bus, sessions, now?, max?, toolPrivacy? }) → { list({ words }), get(id), stop() }
//   toolPrivacy(name) → { redact: [argument names], hide: bool } | null: a tool's arguments named in redact show as [redacted]; a hide tool (it reads back
//   something private, a saved address) shows no result, and its turn shows neither the question nor the answer.
//   list({ words: false }) leaves out every free-text field (what was asked, labels, arguments, results, notes, the reply).
//   explainMessages(entry) → chat messages asking the model to explain one entry in plain words (main.js runs them).
const MAX = 80, BG_GAP_MS = 20000, NOTES = 12, STEPS = 24;
const cap = (v, n) => { const t = String(v ?? '').replace(/\s+/g, ' ').trim(); return t.length <= n ? t : t.slice(0, n - 1).trimEnd() + '…'; };
const HIDDEN = '[redacted]';
function capArgs(a, redact = null) {
  if (!a || typeof a !== 'object') return undefined;
  const out = {};
  for (const [k, v] of Object.entries(a).slice(0, 8)) {
    if (k === 'secret' || /pass|token|key/i.test(k)) continue;
    if (redact?.includes(k) && v !== undefined) { out[k] = HIDDEN; continue; }
    out[k] = typeof v === 'string' ? cap(v, 80) : typeof v === 'number' || typeof v === 'boolean' ? v : cap(JSON.stringify(v), 80);
  }
  return a.secret ? { ...out, query: '(private)' } : out;
}
const WORD_FIELDS = ['ask', 'answer', 'error', 'explained', 'skill'];
const STEP_WORDS = ['label', 'args', 'result', 'why'];

function createActivityJournal({ bus, sessions = null, now = Date.now, max = MAX, toolPrivacy = () => null }) {
  const entries = [];               // newest first
  const byId = new Map();
  const bgOpen = new Map();         // source → background entry still taking events

  function add(e) {
    entries.unshift(e); byId.set(e.id, e);
    while (entries.length > max) { const old = entries.pop(); byId.delete(old.id); for (const [k, b] of bgOpen) if (b === old) bgOpen.delete(k); }
    return e;
  }
  function turn(id, t) {
    let e = byId.get(id);
    if (!e) e = add({ id, kind: 'turn', source: null, at: t, end: null, status: 'running', route: null, steps: [], fetches: [], notes: [], recall: 0, learned: 0, stats: null, trace: null, stages: null, reply: null });
    return e;
  }
  function background(source, t) {
    let b = bgOpen.get(source);
    if (b && t - b.end > BG_GAP_MS) { bgOpen.delete(source); b = null; }
    if (!b) { b = add({ id: `bg:${source}:${t}`, kind: 'background', source, at: t, end: t, status: 'done', count: 0, cached: 0, failed: 0, ms: 0, hosts: [], tools: [] }); bgOpen.set(source, b); }
    b.end = t;
    return b;
  }
  const fetchOf = ev => ({ source: ev.source || 'net', host: ev.host || '', ok: ev.ok !== false, cached: !!ev.cached, stale: !!ev.stale, offline: !!ev.offline, ms: Number(ev.ms) || 0, at: ev.t });

  // the words, from the chat history (written before the turn's idle phase)
  function fillWords(e) {
    if (!sessions || e.kind !== 'turn') return;
    const k = e.id.lastIndexOf(':');
    const sid = e.id.slice(0, k), idx = Number(e.id.slice(k + 1));
    if (!sid || !Number.isInteger(idx)) return;
    let s = null;
    try { s = sessions.load(sid); } catch { return; }
    const msgs = s?.messages?.slice(idx);
    if (!msgs?.length) return;
    if (msgs[0].role === 'user') e.ask = cap(msgs[0].content, 400);
    const privacy = name => { try { return toolPrivacy(name) || null; } catch { return null; } };
    let hush = false;   // a turn that ran a private tool keeps its question and its answer out of the record
    for (const m of msgs.slice(1)) {
      if (m.role === 'assistant' && Array.isArray(m.toolCalls)) {
        for (const c of m.toolCalls) {
          const st = e.steps.find(x => x.id === c.id);
          if (!st) continue;
          st.args = capArgs(c.args, privacy(c.name)?.redact);
          if (privacy(c.name)?.hide) hush = true;
          if (String(m.content || '').trim()) st.why = cap(m.content, 300);
        }
      } else if (m.role === 'tool') {
        const st = e.steps.find(x => x.id === m.toolCallId);
        if (st) st.result = privacy(m.name || st.name)?.hide ? HIDDEN : cap(m.content, 600);
      } else if (m.role === 'assistant') {
        if (m.skill) { e.skill = String(m.skill); const st = e.steps.find(x => x.name === m.skill && !x.result); if (st) st.result = cap(m.content, 600); }
        if (String(m.content || '').trim()) e.answer = cap(m.content, 2000);
        if (m.error && !e.error) e.error = cap(m.error, 200);
      }
    }
    if (hush) { e.ask = HIDDEN; if (e.answer) e.answer = HIDDEN; }
  }

  const offs = [bus.on('*', ev => {
    const t = ev.t || now();
    if (ev.type === 'turn.phase') {
      const e = turn(ev.turnId, t);
      if (ev.source && !e.source) e.source = String(ev.source);
      if (ev.phase === 'error') { e.status = 'error'; if (ev.detail) e.error = cap(ev.detail, 200); }
      if (ev.phase === 'idle' && e.end == null) {
        e.end = t;
        if (e.status === 'running') e.status = 'done';
        for (const st of e.steps) if (st.end == null) { st.end = t; st.ms = t - st.at; }
        try { fillWords(e); } catch { /* the history is best effort */ }
      }
      return;
    }
    const corr = ev.corr;
    if (corr === undefined) {
      // nothing the user asked: one background line per source per burst
      if (ev.type === 'net') {
        const b = background(String(ev.source || 'net'), t);
        b.count++; if (ev.cached) b.cached++; if (ev.ok === false) b.failed++; b.ms += Number(ev.ms) || 0;
        if (ev.host && !b.hosts.includes(ev.host) && b.hosts.length < 6) b.hosts.push(String(ev.host));
      } else if (ev.type === 'tool' && ev.phase === 'end') {
        const b = background('task', t);
        b.count++; if (ev.ok === false) b.failed++;
        if (ev.name && !b.tools.includes(ev.name) && b.tools.length < 8) b.tools.push(String(ev.name));
      }
      return;
    }
    if (!['route', 'tool', 'net', 'log', 'brain', 'turn', 'reply', 'followup', 'clarify', 'modelfail'].includes(ev.type)) return;
    const e = turn(corr, t);
    switch (ev.type) {
      case 'route': e.route = { tier: ev.tier ?? null, reason: ev.reason ?? null, model: ev.model ?? null, think: !!ev.think }; break;
      case 'tool': {
        if (ev.phase === 'start') {
          if (e.steps.length >= STEPS) break;
          e.steps.push({ kind: 'tool', id: String(ev.id), name: String(ev.name || ''), label: ev.label ? cap(ev.label, 120) : undefined, at: t, end: null, ms: null, ok: null, fetches: [] });
        } else {
          const st = [...e.steps].reverse().find(x => x.id === String(ev.id) && x.end == null);
          if (!st) break;
          st.end = t; st.ms = t - st.at; st.ok = ev.ok !== false;
          if (ev.soft) st.soft = true; if (ev.badArgs) st.badArgs = true; if (ev.skipped) st.skipped = true;
        }
        break;
      }
      case 'net': {
        const open = [...e.steps].reverse().find(x => x.end == null);
        const list = open ? open.fetches : e.fetches;
        if (list.length < 16) list.push(fetchOf(ev));
        break;
      }
      case 'log': if ((ev.level === 'warn' || ev.level === 'info' || ev.level === 'error') && e.notes.length < NOTES) e.notes.push({ level: ev.level, text: cap(ev.text, 200), at: t }); break;
      case 'brain': if (ev.op === 'recall') e.recall += Array.isArray(ev.items) ? ev.items.length : 0; else if (ev.op === 'write') e.learned += Number.isFinite(ev.count) ? ev.count : Array.isArray(ev.ids) ? ev.ids.length : 1; break;
      case 'turn':
        e.stats = { model: ev.model ?? null, provider: ev.provider ?? null, tps: ev.tps ?? null, promptTokens: ev.promptTokens ?? null, completionTokens: ev.completionTokens ?? null, toolRounds: ev.toolRounds ?? 0, ms: ev.ms ?? null };
        if (Array.isArray(ev.trace)) e.trace = ev.trace.slice(0, 30).map(x => ({ state: String(x.state), ms: Number(x.ms) || 0, ...(x.why ? { why: String(x.why).slice(0, 40) } : {}) }));
        if (Array.isArray(ev.stages)) e.stages = ev.stages.slice(0, 20).map(x => ({ name: String(x.name), status: String(x.status), ms: Number(x.ms) || 0, ...(x.reason ? { reason: cap(x.reason, 80) } : {}) }));
        if (ev.source && !e.source) e.source = String(ev.source);
        break;
      case 'reply': e.reply = { kind: ev.kind, chars: ev.chars }; break;
      case 'followup': e.followup = String(ev.kind || ''); break;
      case 'clarify': e.clarify = String(ev.kind || ''); break;
      case 'modelfail': if (e.notes.length < NOTES) e.notes.push({ level: 'warn', text: `Model ${ev.model} failed`, at: t }); break;
    }
  })];

  function strip(e) {
    const c = JSON.parse(JSON.stringify(e));
    if (c.kind !== 'turn') return c;
    for (const k of WORD_FIELDS) delete c[k];
    delete c.notes; c.noteCount = e.notes.length;
    if (c.route) delete c.route.reason;
    if (c.stages) for (const s of c.stages) delete s.reason;
    for (const s of c.steps) { for (const k of STEP_WORDS) delete s[k]; for (const f of s.fetches) delete f.host; }
    for (const f of c.fetches) delete f.host;
    return c;
  }
  return {
    list({ words = false, limit = max } = {}) { return entries.slice(0, limit).map(e => (words ? JSON.parse(JSON.stringify(e)) : strip(e))); },
    get(id) { return byId.get(id) || null; },
    stop() { for (const off of offs) off(); },
  };
}

// One entry as plain lines for the model: when, what was asked, why it took the path it did, each step and what came back.
function describe(e) {
  const clock = ms => new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit' });
  if (e.kind === 'background') {
    return [`Background work at ${clock(e.at)} (nobody asked for it): source "${e.source}", ${e.count} request${e.count === 1 ? '' : 's'}` +
      `${e.cached ? `, ${e.cached} served from cache` : ''}${e.failed ? `, ${e.failed} failed` : ''}.`,
      e.hosts.length ? `Hosts: ${e.hosts.join(', ')}.` : '', e.tools.length ? `Tools: ${e.tools.join(', ')}.` : ''].filter(Boolean).join('\n');
  }
  const L = [`Turn at ${clock(e.at)} from ${e.source || 'unknown'} input; took ${e.end ? ((e.end - e.at) / 1000).toFixed(1) + ' s' : 'still running'}; status ${e.status}.`];
  if (e.ask) L.push(`The user said: "${e.ask}"`);
  if (e.route) L.push(`Routing: tier ${e.route.tier || 'none'}${e.route.reason ? `, because: ${e.route.reason}` : ''}${e.route.model ? `, model ${e.route.model}` : ''}${e.route.think ? ', with deep thinking' : ''}.`);
  if (e.skill) L.push(`Answered by the ${e.skill} skill directly, without the language model.`);
  if (e.recall) L.push(`Recalled ${e.recall} memories.`);
  e.steps.forEach((s, i) => {
    L.push(`Step ${i + 1}: called ${s.name}${s.args ? ' with ' + JSON.stringify(s.args) : ''} at ${clock(s.at)}, ${s.ms != null ? s.ms + ' ms' : 'unfinished'}, ${s.ok === false ? 'FAILED' : s.soft ? 'worked but the result was weak' : s.skipped ? 'skipped (repeat or blocked)' : 'ok'}.` +
      (s.why ? ` Note before the call: "${s.why}"` : '') + (s.fetches.length ? ` Fetched ${s.fetches.length}× (${s.fetches.filter(f => f.cached).length} cached).` : '') + (s.result ? ` Result: ${s.result}` : ''));
  });
  for (const n of e.notes || []) L.push(`${n.level}: ${n.text}`);
  if (e.stats) L.push(`Model ${e.stats.model || '?'}, ${e.stats.toolRounds} tool rounds, ${e.stats.promptTokens ?? '?'} prompt tokens, ${e.stats.completionTokens ?? '?'} reply tokens.`);
  if (e.error) L.push(`Error: ${e.error}`);
  if (e.answer) L.push(`JARVIS answered: "${e.answer}"`);
  return L.join('\n');
}
function explainMessages(e) {
  return [
    { role: 'system', content: 'You are JARVIS, a personal desktop assistant, explaining one of your own past actions to your owner from its activity record. ' +
      'Speak in the first person, plainly, in 3 to 5 short sentences: what you were asked or what triggered it, why you took the steps you did, ' +
      'what each step gave you, and how that became the answer. If the record shows something wasteful or odd (a repeated call, a failure, a slow step, ' +
      'background work the owner may have mistaken for a request), say so honestly. Use only the record; never invent details.' },
    { role: 'user', content: `Activity record:\n${describe(e)}\n\nExplain this to me.` },
  ];
}

module.exports = { createActivityJournal, describe, explainMessages };
