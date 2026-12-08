// Turn flow (spec §4): input → provider → tools → reply. Speaking is the caller's job.
// A turn is: prep stages (turn/stages/*, run by turn/pipeline.js with deadlines inside the turn's time budget, turn/budget.js), then the compose
// loop (rounds of model + tools) whose draft checks are the ordered rules in turn/policy.js. The turn machine moves with to(); its trace and
// the stages' ok/degraded/skipped ride on the 'turn' event.
const { stripSignoff } = require('./brain/signoff');
const ABORTED = Symbol('aborted');
const CHARS_PER_TOKEN = 4;
const MSG_OVERHEAD_CHARS = 32;  // about 8 tokens of chat template per message (measured on the local model)
const TOOL_CHAR_WEIGHT = 1.3;   // tool JSON is about 3 chars per token, prose about 4
const REPLY_SHARE = 0.1;        // of the window, kept free for the model's answer (at most REPLY_CHARS)
const REPLY_CHARS = 4000;
const FAIL_LIMIT = 2;           // a tool (or tool action) that failed this many times in one turn is not run again that turn
const ASK_ANSWER_WORDS = 6;     // an answer to JARVIS's own question is at most this long to be read together with the question
const ASK_TTL_MS = 120000;     // an answer to JARVIS's question comes within this long; hours later "what's the weather" is a new request
const ASK_DROPPED = /\b(?:never ?mind|forget it|cancel|nothing|no thanks?|stop)\b/i;
const { NO_RETRY } = require('./tools/recover');   // errors a second try cannot fix
const NOT_MODEL = /not running|is busy|must be local|not allowed/i;   // errors that are not the model's fault (daemon down or busy, config): no modelfail
const CANCEL = /^\s*(?:never ?mind|forget it|cancel(?: that| it)?)\s*[.!]?\s*$/i;   // said while a turn that has not acted yet runs: stop it, answer nothing (gated-reply spec §5)
const EXTERNAL_FREE = new Set(['find_tools', 'more_skills']);   // loading tools is not an action
const BUDGET_ERROR = 'Turn timed out';   // the turn's time budget ran out (turn/budget.js)
const GROUPS_TTL_MS = 15 * 60 * 1000;   // how long the last turn's skill areas count for follow-ups
const LAST_GROUPS_MAX = 64;     // sessions whose last skill groups are remembered (follow-up bonus only)

function busyError() { return new Error('BUSY'); }

// Newest messages whose content fits in contextMax tokens (chars/4 estimate).
// turnFrom: the index of this turn's request (default: the newest message). The turn is sent before any older history: a small window
// once sent round 2 as [system, tool], without the request or the call the result answers (audit T1). Over budget, older history goes
// first, then this turn's older tool results shrink to the reminder size (oldest first), then its oldest rounds go whole (a call with its
// results), and only then do the newest round's results shrink. The request and the newest round are always sent, even when too big.
function fitWindow(messages, contextMax, reserveChars = 0, stampChars = 0, turnFrom = messages.length - 1) {
  if (!contextMax || !messages.length) return messages;
  const budget = contextMax * CHARS_PER_TOKEN - reserveChars;
  // content, plus the template tokens around every message and any tool-call JSON the model sees
  const size = m => String(m.content || '').length + (m.at ? stampChars : 0) + MSG_OVERHEAD_CHARS + (m.toolCalls ? JSON.stringify(m.toolCalls).length : 0);
  const from = Math.max(0, turnFrom);
  const turn = messages.slice(from);
  let used = turn.reduce((n, m) => n + size(m), 0);
  const trimmed = used > budget;   // the turn alone is too big: no older history is sent at all
  const shrink = (lo, hi) => {
    for (let i = lo; i < hi && used > budget; i++) {
      if (turn[i].role !== 'tool') continue;
      const m = { ...turn[i], content: capText(turn[i].content, TOOL_CHARS_OLD) };
      used += size(m) - size(turn[i]);
      turn[i] = m;
    }
  };
  let newest = turn.length;   // where the newest round starts: its message and the tool results after it
  while (newest > 1 && turn[newest - 1].role === 'tool') newest--;
  if (newest > 1) newest--;
  shrink(1, newest);   // older results first: the newest results are what the model is about to read
  while (used > budget) {
    let end = 2;   // the oldest round after the request: its message and the tool results that answer it
    while (end < turn.length && turn[end].role === 'tool') end++;
    if (end >= turn.length) break;   // only the newest round is left
    for (const m of turn.splice(1, end - 1)) used -= size(m);
  }
  shrink(1, turn.length);   // last step: still too big with only the newest round left
  const out = [];
  for (let i = from - 1; i >= 0 && !trimmed; i--) {
    const len = size(messages[i]);
    if (used + len > budget) break;
    out.unshift(messages[i]);
    used += len;
  }
  while (out.length && out[0].role === 'tool') out.shift(); // no orphan tool results
  return [...out, ...turn];
}

// How much of the chat the model reads (2026-12-04 audit, docs/eval/2026-12-04-context-and-leaks-audit.md): a voice session lasts all
// day, and filling the window with it made the small model repeat old answers ("what's playing") instead of calling the tool and
// carry old topics into new requests. The model sees the last HISTORY_TURNS user turns, cut at a pause longer than HISTORY_GAP_MS
// between two of them; the saved session keeps everything. The pause does the work (real chats: 2 earlier turns at p50, 8 at p90);
// the turn cap is a backstop sized so a value said 20 turns back in one sitting is still read (eval memory sweep, d20).
const HISTORY_TURNS = 24;
const HISTORY_GAP_MS = 30 * 60 * 1000;
// → the index of the first message the model reads (turnStart when no earlier turn qualifies). Messages without a send time do not cut.
function historyStart(messages, turnStart, { turns = HISTORY_TURNS, gapMs = HISTORY_GAP_MS } = {}) {
  let start = turnStart, seen = 0;
  let later = Number.isFinite(messages[turnStart]?.at) ? messages[turnStart].at : null;
  for (let i = turnStart - 1; i >= 0 && seen < turns; i--) {
    const m = messages[i];
    if (m.role !== 'user' || m.proactive) continue;
    if (Number.isFinite(m.at) && later !== null && later - m.at > gapMs) break;
    seen++;
    start = i;
    if (Number.isFinite(m.at)) later = m.at;
  }
  return start;
}

// The current request goes last (only the newest user message carries the memory and working-memory blocks): a small model weighs the
// end of the prompt most, and after the request it read the memory block as the thing to answer.
function withBlocks(m) {
  const blocks = [m.memo, m.wm].filter(Boolean);
  return blocks.length ? { ...m, content: [...blocks, 'Request: ' + String(m.content ?? '')].join('\n\n') } : m;
}

// What the provider sees: no UI-only fields.
function forProvider(m) {
  const o = { role: m.role, content: m.content };
  if (m.toolCallId) o.toolCallId = m.toolCallId;
  if (m.name) o.name = m.name;
  if (m.toolCalls) o.toolCalls = m.toolCalls;
  return o;
}

// systemPrompt(ctx) → string: sent first every round, never saved.
// stamp(date) → string: added to the end of every user message that has an `at` (its send time), in the provider's copy only.
// The clock lives here, not in the system prompt, and each message keeps its own stamp, so the prompt is the same text from
// one turn to the next and the provider's cache survives the minute changing.
// route(text, { source }) → { tier, think, ... }: per-turn hints for the provider.
// promptInfo() → { hardware, media } (or a promise of it): facts for the prompt.
// fastPath(text, { source }) → null | { reply, record?, tool, ok }: a skill that answers without the model
// (media commands). An empty reply is silent; record is what the chat history keeps.
const { repairCall } = require('./tools/constrain');
const { unbackedClaim, stripClaims, softFail, NEEDS_OK } = require('./brain/guard');
const { createTurnMachine } = require('./turn/machine');
const { createGate } = require('./turn/gate');
const { createPipeline, createWarner } = require('./turn/pipeline');
const { createBudget, budgetMsFor } = require('./turn/budget');
const { createPolicy, NUDGE_CAP, NUDGE_NO_MATCH } = require('./turn/policy');
const { spoken } = require('./turn/spoken');
const { createTurnQueue, BUSY_REPLY } = require('./turn/queue');
const perceiveStage = require('./turn/stages/perceive');
const skillStage = require('./turn/stages/skill');
const planStage = require('./turn/stages/plan');
const workmemStage = require('./turn/stages/workmem');
const intentStage = require('./turn/stages/intent');
const discoveryStage = require('./turn/stages/discovery');
const promptInfoStage = require('./turn/stages/promptInfo');
const recallStage = require('./turn/stages/recall');
const { createStatusStage, STATUS_TTL_MS } = require('./turn/stages/status');
const { isContinue } = require('./context/workmem');
const { plan } = require('./brain/plan');
const { instant } = require('./brain/instant');
const { resolveSelection: resolveSelectionDefault, looksUnsure, ACT_MIN } = require('./skills/discover');
const { speakerReason } = require('./tools/speaker');
const { eligibility } = require('./tools/registry');
const { createSignalDetector, asksBack } = require('./metrics/signals');
const { runRound } = require('./tools/round');
const { budgetFor, isDeliberateRepeat, createProgress, closeRivals, OFF } = require('./tools/progress');
const { parallelSafe, toolContract } = require('./skills/toolcards');

// speaker (speaker recognition): absent or 'owner' = the owner; 'unsure' and 'guest' taint the turn (no confirm tools, no memory or
// clipboard writes, no memory recall, no shortcut that acts); both also lose the owner's personal context in the prompt and the earlier
// chat in the model window. 'unsure' runs the remote list (registry.js REMOTE_TOOLS) minus PHONE_ONLY and the owner-memory readers (UNSURE_DENY), and weather or sports need a named place or team: default-deny.
// Any other value fails closed as 'guest'. Voice ID's 'resident' (mom) and 'family' (an enrolled visitor) are other values on purpose:
// they get exactly the guest view (they must never see the owner's data) until per-person data exists.
// 'remote' (CL-0104) is the owner typing through an authenticated remote chat (Discord): tainted like the others, so no confirm tools and no memory or clipboard writes, and the tool runner
// allows only its own read-only list (registry.js REMOTE_TOOLS); it keeps the owner's context in the prompt.
// what the wallpaper's globe shows (core/globe/view-state.js), copied and frozen. It holds the exact view centre, so it goes to tools as ctx.globe and to routing as a
// boolean, and nowhere else: never logged, never in a bus event, a turn trace or the journal (entity-context spec §4).
const deepFreeze = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); for (const v of Object.values(o)) deepFreeze(v); } return o; };
// 'household' (plan docs/superpowers/plans/2026-12-05-phone-resident.md) is a resident (Mom) on her own paired phone: tainted, the guest view of the prompt
// (none of the owner's personal context), its own tool list and her own lists, timers and trips (registry.js HOUSEHOLD_TOOLS, turn.person),
// and her chats kept in her own session store (sessionsFor(person)), so the owner's chat list, recall and memory never read them. No store: refused.
const VISITOR_MARK = '[visitor said, not a request] ';
const speakerOf = v => (v === undefined || v === null || v === 'owner' ? 'owner' : v === 'unsure' ? 'unsure' : v === 'remote' ? 'remote' : v === 'household' ? 'household' : 'guest');
const remoteLike = speaker => speaker === 'remote' || speaker === 'household';   // typed from away: the remote lane and budget
// the owner's personal facts in promptInfo(): a guest's prompt never gets them
const GUEST_DROP = { user: undefined, memory: undefined, memoryIds: [], library: undefined, media: undefined, live: undefined };

// A tool result the model sees is capped: a log dump or a long list swamps a small context window and the model loses the thread.
// This turn's results keep more (the model is answering from them); results from earlier turns are only a reminder.
const TOOL_CHARS_NOW = 2500;
const TOOL_CHARS_OLD = 400;
const TOOL_CHARS_LOOKUP = 5000;   // lookup_knowledge on a planet or the solar system returns a longer extract (see SPACE_TOTAL_MAX)
function capText(text, max) {
  const t = String(text ?? '');
  return t.length <= max ? t : t.slice(0, max).replace(/\s+\S*$/, '') + ` … [${t.length - max} more characters cut]`;
}
// What the chat lists above a reply for a tool call: "youtube_music · play · “cortisol”". A secret pick never shows its query.
function toolLabel(name, args) {
  const a = args && typeof args === 'object' ? args : {};
  const parts = [name];
  if (typeof a.action === 'string' && a.action) parts.push(a.action);
  if (!a.secret) {
    const q = [a.query, a.name, a.title, a.app, a.playlist, a.place, a.topic].find(v => typeof v === 'string' && v.trim());
    if (q) parts.push(`“${q.trim().slice(0, 40)}”`);
  }
  return parts.join(' · ');
}

// turnBudgetMs: { voice, text, remote } overrides of the turn time budget (turn/budget.js), statusTtlMs: how long a provider status is reused,
// queueWaitMs: { voice, text, remote } overrides of how long a request waits for the running turn (turn/queue.js).
// A provider from an arbiter (turn/arbiter.js wrapRegistry) is used in the turn's lane (voice, text or remote): the turn's rounds, the interpreter,
// the repair decodes and the tool-choice question all go through it. A plain provider is used as it always was.
function createOrchestrator({ bus, sessions, providers, tools, getConfig, timeoutMs = 60000, maxToolRounds = 5, turnBudgetMs = {}, statusTtlMs = STATUS_TTL_MS, queueWaitMs = {}, systemPrompt, stamp, route, selectGroups, promptInfo = () => ({}), fastPath, rankTools = null, learnTool = null, onQuestionLost = () => {}, memoryBlock = null, context: assembler = null, live = null, catalog = null, resolveSelection = resolveSelectionDefault, embed = null, toolIndex = null, intelligence = {}, ledger = null, workmem = null, viewState = null, sessionsFor = null }) {
  if (intelligence === false) intelligence = OFF;   // the old loop, exactly
  else if (!intelligence) intelligence = {};
  const signals = createSignalDetector();   // count-only failure signals (metrics/signals.js): token sets of the last 2 owner turns, never text
  const warner = createWarner({ bus });   // one per orchestrator: a stage that degrades every turn warns once in a while, not every turn
  const status = createStatusStage({ ttlMs: statusTtlMs });
  // what the stages read (they import nothing from skills/ or brain/: the typed turn/** code stays free of their untyped imports)
  const deps = { live, catalog, route, selectGroups, tools, systemPrompt, promptInfo, fastPath, toolIndex, memoryBlock, workmem, embed, resolveSelection, intelligence,
    fn: { instant, plan, isContinue, looksUnsure, closeRivals, toolContract, speakerReason } };
  let current = null; // AbortController of the running turn
  let currentLane = null;   // its lane, so a PC wake or barge-in can leave a phone or Discord turn alone (stop({ local: true }))
  const queue = createTurnQueue({ waitMs: queueWaitMs });   // one turn runs at a time; the others wait here, by lane (voice > text > remote)
  const lastGroupsAt = new Map(); // session id → when lastGroups was last set
  // the areas the last turn used, only while that turn is recent: "make it 10" an hour later does not mean the timer from back then
  const recentGroups = id => (Date.now() - (lastGroupsAt.get(id) || 0) <= GROUPS_TTL_MS ? lastGroups.get(id) || [] : []);
  const lastGroups = new Map();   // session id → skill groups the last turn used (follow-up bonus)
  const pendingAsk = new Map();   // session id → { text, at }: the request JARVIS asked a question about ("set a timer" → "For how long?") and when; the next short answer is read with it
  // memoryBlock (W1 §4): { forTurn, afterTurn, onUserMessage }. lastRecall = what the last turn recalled, so a
  // correction in the next message ("no, that's wrong") can weaken it (E10).
  let lastRecall = null;
  // while a turn runs: the session it holds, the messages appended meanwhile, and what a follow-up needs to know (turn/queue.js, spec §5):
  // wrote = a write/external tool (or a skill) has started, so the turn can no longer be cancelled; shield = a skill is running (it may act, so
  // a supersede waits for it); superseding = a follow-up already asked this turn to give way
  let flight = null;

  function pickProvider() {
    const id = getConfig().provider;
    return providers.get(id) || providers.get('null');
  }

  async function announce() {
    const p = pickProvider();
    const { st } = await status.probe(p, { fresh: true });   // a provider change or a refresh asks the server, whatever the cache holds
    bus.emit('provider', { id: p.id, label: p.label, ready: !!st.ready });
    return st;
  }

  // Stream one provider call. Resolves { toolCalls, usage }; the text goes to onText only. Throws on abort/timeout/error.
  // Nothing here reaches the user: a round's text is a draft until the turn commits it through the reply gate (turn/gate.js).
  async function streamRound(p, messages, toolSpecs, ac, onText, hints, budget) {
    if (ac.signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });   // a stopped, superseded or out-of-time turn does not start another model call
    const abortP = new Promise(res => {
      if (ac.signal.aborted) return res(ABORTED);
      ac.signal.addEventListener('abort', () => res(ABORTED), { once: true });
    });
    let timer = null;
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => ac.abort('timeout'), timeoutMs);
    };
    const args = { messages, signal: ac.signal };
    if (toolSpecs) args.tools = toolSpecs;
    if (hints) args.hints = hints;
    let it;
    const toolCalls = [];
    let usage;
    arm();
    // the turn budget does not run while the round waits for its FIRST chunk (a cold model load, or the arbiter's slot): that wait is bounded by
    // the per-chunk timeout above, and charging it would cut a voice turn's 20 s on the first question after the model was unloaded
    budget?.pause();
    let first = true;
    try {
      it = p.chat(args)[Symbol.asyncIterator]();
      for (;;) {
        const next = it.next();
        next.catch(() => {}); // may reject after we stop listening
        const r = await Promise.race([next, abortP]);
        if (r === ABORTED) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
        if (r.done) break;
        arm();
        if (first) { first = false; budget?.resume(); }
        const c = r.value || {};
        if (c.type === 'token') {
          onText(String(c.text ?? ''));
          // the orb and wallpaper spark per token while JARVIS drafts: a 'draft' event carries the token's weights, never its text
          const ev = {};
          if (c.prob !== undefined) ev.prob = c.prob;
          if (Array.isArray(c.alts)) ev.alts = c.alts.map(a => ({ prob: a?.prob }));
          bus.emit('draft', ev);
        } else if (c.type === 'reasoning') {
          bus.emit('reasoning', { chars: String(c.text ?? '').length });
        } else if (c.type === 'tool_call') {
          toolCalls.push({ id: String(c.id ?? `call${toolCalls.length}`), name: c.name, args: c.args || {} });
        } else if (c.type === 'done') {
          usage = c.usage;
          break;
        }
      }
    } finally {
      clearTimeout(timer);
      budget?.resume();
      if (it && typeof it.return === 'function') {
        try { Promise.resolve(it.return()).catch(() => {}); } catch { /* ignore */ }
      }
    }
    return { toolCalls, usage };
  }

  const laneOfOrigin = origin => (origin === 'voice' || origin === 'remote' ? origin : 'text');

  // a follow-up may take the running turn's place only while that turn has done nothing that cannot be undone: same session, same kind of
  // speaker (a guest can never cancel the owner's request), no write/external tool or skill started, and the reply not yet committed
  const supersedable = (sessionId, speaker) => !!(flight && sessionId && flight.sessionId === sessionId && flight.speaker === speaker && !flight.wrote && !flight.superseding
    && !flight.ac.signal.aborted && !['COMPOSED', 'EMITTING', 'DONE'].includes(flight.machine?.state));

  // send(): the request waits for its turn in the queue (lane order, with a cap per lane); a follow-up that lands before the running turn of
  // its session acted replaces it (that turn ends SUPERSEDED, emits nothing, and its message stays in the history); after a write it waits.
  // The session is resolved once the turn starts, so it has its id (session:index of the user message) before anything is emitted;
  // the whole turn then runs inside bus.withCorr, so every event it causes (tool, net, log, ...) carries that id as corr
  async function send(sessionId, text, opts = {}) {
    const speaker = speakerOf(opts.speaker);
    const lane = laneOfOrigin(remoteLike(speaker) ? 'remote' : opts.source);
    // a household turn lives in that person's own session store; without one it does not run (fail closed: never the owner's history)
    const person = speaker === 'household' ? String(opts.person || '') : null;
    let store = sessions;
    if (speaker === 'household') {
      try { store = person && sessionsFor ? sessionsFor(person) : null; } catch { store = null; }
      if (!store) return { reply: '', stopped: false, sessionId: null, error: 'no session store for this person' };
    }
    if (supersedable(sessionId, speaker)) {
      flight.supersede();
      // "never mind": the running turn is dropped and nothing replaces it
      if (speaker === 'owner' && CANCEL.test(String(text))) return { reply: '', stopped: true, sessionId };
    }
    // the owner's globe, as it is when the question is asked (a turn that waits in the queue still means what was selected now): undefined = never captured
    // (a guest, unsure or remote turn, or no view state wired), null = captured and there was no state
    let globe;
    if (speaker === 'owner' && viewState) { try { const g = viewState.current(); globe = g ? deepFreeze(g) : null; } catch { globe = null; } }
    const slot = await queue.enter({ sessionId: sessionId || null, lane });
    if (!slot.ok) {
      // nobody gave the turn up in time. The remote chat gets an answer it can show; the desktop and the voice keep the BUSY error they handle
      if (lane === 'remote') return { reply: BUSY_REPLY, stopped: false, sessionId: sessionId || null, busy: true };
      throw busyError();
    }
    // opts.signal: the caller (the phone server on panic, lock or unpair) ends this turn; one that ended while it waited never starts
    const outer = opts.signal;
    if (outer?.aborted) { slot.release(); return { reply: '', stopped: true, sessionId: sessionId || null }; }
    const ac = new AbortController();
    current = ac; currentLane = lane;
    const onOuter = () => ac.abort('stop');
    outer?.addEventListener('abort', onOuter, { once: true });
    let s;
    try { s = (sessionId ? store.load(sessionId) : null) || store.create(); } catch (err) { outer?.removeEventListener('abort', onOuter); if (current === ac) { current = null; currentLane = null; } slot.release(); throw err; }
    const turnId = `${s.id}:${s.messages.length}`;
    try { return await bus.withCorr(turnId, () => runTurn(s, ac, turnId, text, { ...opts, globe, person, store })); } finally { outer?.removeEventListener('abort', onOuter); slot.release(); }
  }

  async function runTurn(s, ac, turnId, text, { source = 'text', speaker: speakerIn, globe, person = null, store = sessions, channel = null, here: hereIn = null } = {}) {
    const sessions = store;   // a household turn saves into its person's own store (send())
    const speaker = speakerOf(speakerIn);
    // the owner's paired phone (not Discord): its turn may save the car, and may carry where the phone is for a trip's start (owner OK 2026-12-06)
    const phone = speaker === 'remote' && channel === 'phone';
    const here = phone && hereIn && Number.isFinite(hereIn.lat) && Number.isFinite(hereIn.lon) && Math.abs(hereIn.lat) <= 90 && Math.abs(hereIn.lon) <= 180 ? { lat: hereIn.lat, lon: hereIn.lon } : null;
    const owner = speaker === 'owner';
    // turn.phase is the orchestrator's one channel for "what the turn is doing" (presence.js derives the legacy 'state' from it)
    const origin = remoteLike(speaker) ? 'remote' : source;
    let phased = null;
    const phase = (p, detail) => { phased = p; bus.emit('turn.phase', detail ? { turnId, source: origin, phase: p, detail } : { turnId, source: origin, phase: p }); };
    let machine = null;   // the turn's state machine; the gate releases the reply only when it is COMPOSED
    let gate = null;
    // the one way reply text leaves a turn: mark it composed, then release it (kind: answer | question | decline | confirm)
    const commit = (text, kind = 'answer') => { machine.to('COMPOSED'); return gate.emit(text, kind); };
    const lookups = new Map();
    let inTool = false;
    const offNet = bus.on('net', ev => {
      if (inTool && (ev.ok || ev.cached)) lookups.set(`${ev.source}:${ev.host}`, { source: ev.source, host: ev.host, at: ev.t, ageMs: ev.ageMs || 0, stale: !!ev.stale, offline: !!ev.offline });
    });
    // the turn's time budget (turn/budget.js): when it runs out the turn's own signal aborts with reason 'budget'; stage deadlines are clamped to what is left
    const budget = createBudget({ ms: turnBudgetMs[origin] ?? budgetMsFor(origin), ac });
    const pipe = createPipeline({ bus, signal: ac.signal, budget, warner });
    try {
      flight = {
        s, queue: [], sessionId: s.id, speaker, ac, machine: null, wrote: false, shield: false, pending: false, superseding: false,
        supersede() { this.superseding = true; if (this.shield) this.pending = true; else ac.abort('superseded'); },
      };
      // a non-owner message is marked, so later owner turns never read it as their own (recall, follow-ups) and a guest window can leave out the rest
      s.messages.push(owner ? { role: 'user', content: String(text), at: Date.now() } : { role: 'user', content: String(text), at: Date.now(), speaker });
      const turnStart = s.messages.length - 1;   // tool results before this message are old
      // what the turn says when the budget ran out: what the tools did confirm, never the internal wording
      // a tainted turn quotes no result: this text is released and spoken, and a result may be page, file or web text
      const outOfTime = () => {
        // a soft failure ("Could not find that window") or a ledger "Already done" confirms nothing this turn did
        const got = turn.tainted ? [] : s.messages.slice(turnStart).filter(m => m.role === 'tool' && !/^(?:error|already done \()/i.test(String(m.content)) && !softFail(m.content)).slice(-2).map(m => capText(String(m.content), 300));
        return `I ran out of time before finishing that.${got.length ? ` Here is what I confirmed: ${got.join(' ')}` : ' I could not confirm anything yet.'} Ask again and I will continue.`;
      };
      machine = createTurnMachine({ turnId });
      gate = createGate({ bus, machine });
      flight.machine = machine;
      machine.to('PERCEIVING');
      sessions.save(s);
      if (memoryBlock && !owner) lastRecall = null;   // not the owner: no correction of the owner's recall, nothing learned
      else if (memoryBlock) {
        warner.soft('memory', 'Memory could not read the new message', () => memoryBlock.onUserMessage({ text: String(text), lastIds: lastRecall?.sessionId === s.id ? lastRecall.ids : [] }));   // memory must not break a turn
        lastRecall = null;
      }
      // before 'thinking', so the metrics stamp a correction or repeat with the turn it is about; the bus event carries no text
      if (owner) for (const kind of signals.observe(text)) bus.emit('signal', { kind, source: origin });
      phase('thinking');

      // a short answer to JARVIS's own question ("10 minutes") is routed and matched together with the request it answers
      // only the owner's turns read, clear or set it: a guest's request never merges into the owner's next answer, and the reverse
      const ask0 = owner ? pendingAsk.get(s.id) : undefined;
      const asked0 = ask0 && Date.now() - ask0.at <= ASK_TTL_MS ? ask0.text : undefined;   // a stale question is dropped
      if (owner) pendingAsk.delete(s.id);
      // a reply that is itself a command ("Focus Discord.") is a new request, not an answer: joining it to the
      // old question turns it into chat and the action is refused. Only a reply that opens with one of the matched
      // group's own action words counts ("10 minutes" stays an answer even when a group claims it).
      const answer = String(text).trim();
      let answerIsCommand = false;
      if (asked0 && selectGroups) {
        answerIsCommand = warner.soft('followup', 'Reading the answer as a command failed, keeping the join', () => {
          const ids = (selectGroups(answer, { source }) || []).filter(id => id !== 'core' && id !== 'knowledge');
          const first = answer.split(/\s+/)[0]?.toLowerCase();
          return !!first && ids.some(id => (catalog?.groups || []).find(g => g.id === id)?.triggers?.some(t => (t.words || []).some(w => w.toLowerCase() === first)));
        }, false);
      }
      const routeText = asked0 && answer.split(/\s+/).length <= ASK_ANSWER_WORDS && !ASK_DROPPED.test(String(text)) && !answerIsCommand ? `${asked0} ${answer}` : String(text);

      // what the stages read: deps (the orchestrator's options) and this turn's values, filled in as the turn learns them
      const tc = { deps, s, text: String(text), routeText, owner, speaker, source, globe, turnStart, turnId, recentGroups: () => recentGroups(s.id), snap: null, fu: null, provider: null, hints: undefined, picked: null, scope: null, decision: null, wmHint: '', turnContext: null, infoP: null };

      // live state: resolve short follow-ups ("do it again", "pause") once; one snapshot per turn, follow-ups and plan() read the same one
      const { snap, fu } = await pipe.run(perceiveStage, tc);
      tc.snap = snap;
      tc.fu = fu;
      tc.lastGroupsNow = () => (fu?.kind === 'continue' ? fu.groups : recentGroups(s.id));
      if (fu) bus.emit('followup', { kind: fu.kind });

      flight.shield = true;   // a skill may act: a follow-up that lands now waits until it has answered, then decides
      const fp = await pipe.run(skillStage, tc);
      flight.shield = false;
      if (fp) flight.wrote = true;
      else if (flight.pending) ac.abort('superseded');
      if (fp && !ac.signal.aborted) {
        const id = `skill${Date.now()}`;
        bus.emit('route', { tier: 'skill', think: false, reason: 'skill', model: null });
        if (fp.tool) {
          bus.emit('tool', { id, name: fp.tool, phase: 'start' });
          bus.emit('tool', { id, name: fp.tool, phase: 'end', ok: !!fp.ok });
        }
        const reply = String(fp.reply || '');
        commit(reply, fp.ask ? 'question' : 'answer');   // an empty reply is silent: the gate emits no text
        const msg = { role: 'assistant', content: String(fp.record ?? reply) };
        if (fp.tool) msg.skill = String(fp.tool);   // the chat lists the skill above the reply, like a tool call
        if (!reply) msg.silent = true;
        if (fp.ask && owner) pendingAsk.set(s.id, { text: routeText, at: Date.now() });
        s.messages.push(msg);
        sessions.save(s);
        phase('idle');
        return { reply, stopped: false, sessionId: s.id, skill: fp.tool || true };
      }

      // the provider's status starts now and is awaited with the prompt facts and recall: it overlaps with routing, intent and discovery,
      // and is a cached answer most turns. The 'provider' event goes out once, when the status is in hand (before any early reply, or with the prep group).
      const base = pickProvider();
      const p = typeof base.inLane === 'function' ? base.inLane(laneOfOrigin(origin)) : base;   // the arbiter's lane for this turn (turn/arbiter.js)
      tc.provider = p;
      const statusP = pipe.run(status.stage, tc);
      let providerSaid = false;
      const providerReady = async () => {
        const st = await statusP;
        if (!providerSaid) { providerSaid = true; bus.emit('provider', { id: p.id, label: p.label, ready: !!st.ready }); }
        return st;
      };
      // the route: one plan() call with live state (follow-up, pending confirm, voice, cooldown); any failure uses the plain route (turn/stages/plan.js)
      const routed = await pipe.run(planStage, tc);
      let { hints, picked } = routed;
      const avoidTools = routed.avoidTools;   // cooling tools: not offered while another tool remains (a call by name still runs)
      const notes = routed.notes;
      // the cross-system assembler runs at most once per turn: selection may read its hint first, memory recall reuses it
      let ctxP = null;
      tc.turnContext = () => ctxP || (ctxP = (async () => {
        if (!assembler) return '';
        try {
          const pkg = await assembler.assemble({ text: String(text), speaker, brief: false, sessionId: s.id, snap });
          if (pkg) bus.emit('ctxpkg', { items: pkg.items?.length || 0, dropped: pkg.dropped?.length || 0, errors: pkg.errors?.length || 0, ms: Number(pkg.ms) || 0 });   // counts only, never text
          return typeof pkg?.hint === 'string' ? pkg.hint : '';
        } catch (err) { warner.warn('context', `Context assembler failed: ${err?.message || err}`); return ''; }
      })());
      // working memory (owner only): the block is saved on the user message like the memo (the UI shows it), but only the newest
      // user message renders it to the model — a finished task's results never ride into the next one.
      // the interpreter gets entities only. A guest or unsure turn reads nothing, and nothing from outside becomes an instruction.
      const wm = await pipe.run(workmemStage, tc);
      if (wm.block) { s.messages[turnStart].wm = wm.block; sessions.save(s); }
      const wmHint = wm.hint;
      tc.wmHint = wmHint;
      // intent (ADR A-002): discover.js decides whether the turn needs the interpreter at all and may act, ask or decline (turn/stages/intent.js).
      // It only RECOMMENDS groups: risk:'confirm', taint and GUEST_TOOLS still decide what runs. Any failure keeps the rule result.
      let decision = null;
      let intentRec = null;   // the interpreter's reading, when it ran (deliberate-repeat check)
      tc.hints = hints;
      tc.picked = picked;
      const d = await pipe.run(intentStage, tc);
      if (d) {
        // the record rides on the 'route' event only when the gate opened: a plain command's route event stays as it was
        if (d.decision && d.decision.gated === false) decision = { ...d.decision, action: d.action, source: d.source };
        const say = d.action === 'ask' ? spoken(d.ask) : d.action === 'decline' ? spoken(d.decline) : '';
        if (d.action === 'act' && Array.isArray(d.groups) && !ac.signal.aborted) picked = d.groups;
        else if (say && !ac.signal.aborted) {
          await providerReady();
          bus.emit('route', { tier: 'skill', think: false, reason: 'skill', model: null, ...(decision ? { decision } : {}) });
          bus.emit('clarify', { kind: d.action, reason: d.source === 'rule' ? 'rule' : 'model' });
          commit(say, d.action === 'ask' ? 'question' : 'decline');
          s.messages.push({ role: 'assistant', content: say });
          if (d.action === 'ask' && owner) pendingAsk.set(s.id, { text: routeText, at: Date.now() });
          sessions.save(s);
          phase('idle');
          return { reply: say, stopped: false, sessionId: s.id, skill: true };
        }
        intentRec = d.intent || null;
        // a confident reading of plain conversation needs no tool: offering them only invites a pretend action (the escalation below still catches a claim)
        if (intelligence.needTool !== false && d.action === 'act' && intentRec?.kind === 'chat' && intentRec.confidence >= ACT_MIN && !d.groups?.some(id => id !== 'core' && id !== 'knowledge')) {
          hints = { ...hints, tools: false, reason: 'intent chat' };
        }
      }
      // "send it again" is a deliberate repeat: the ledger lets that one action run again. Set here, from the user's words, never from model arguments.
      const forceRepeat = intelligence.repeat !== false && owner && isDeliberateRepeat({ text: String(text), intent: intentRec, fu });
      // a short command ("take a screenshot") can look like chat to the router while a skill group clearly matches:
      // quick chat has no tools and would only pretend to act, so the match wins
      if (hints?.tools === false && picked?.some(id => id !== 'core' && id !== 'knowledge')) {
        hints = { ...hints, tier: 'deep', tools: true, think: false, reason: 'skill match' };
      }
      let toolsOn = !!(p.capabilities?.tools && tools && hints?.tools !== false);
      // skill groups: only the groups this request needs are offered; the scope can load more mid-turn
      let scope = toolsOn && picked ? tools.turn(picked) : null;
      // tool discovery (spec 2): the tools that fit the request are OFFERED; exec() still decides what runs (turn/stages/discovery.js decides, this applies)
      let noMatchNudge = null;
      tc.hints = hints;
      tc.picked = picked;
      tc.scope = scope;
      tc.decision = decision;
      const found = await pipe.run(discoveryStage, tc);
      if (found?.act === 'offer') warner.soft('discovery', 'Tool discovery failed, offering the whole group', () => scope.offer(found.names, { turn: found.turn }));
      else if (found?.act === 'none') warner.soft('discovery', 'Tool discovery failed, offering the whole group', () => { scope.offer([], { turn: found.turn }); noMatchNudge = NUDGE_NO_MATCH; });
      else if (found?.act === 'decline') {
        await providerReady();
        bus.emit('route', { tier: 'skill', think: false, reason: 'skill', model: null });
        commit(found.say, 'decline');
        s.messages.push({ role: 'assistant', content: found.say });
        sessions.save(s);
        phase('idle');
        return { reply: found.say, stopped: false, sessionId: s.id, skill: true };
      }
      const failed = new Map();     // tool or tool:action → how many times it failed this turn
      const failKey = call => call.name + (typeof call.args?.action === 'string' && call.args.action ? ':' + call.args.action : '');
      const blocked = key => (failed.get(key) || 0) >= FAIL_LIMIT;
      const policy = createPolicy();   // the validator rules' tries, and the two limits 'model' (a failed model call) and 'cap' (the tool-round limit: one last round with no tools)
      const progress = createProgress({ request: routeText, effectOf: n => { const t = tools.get?.(n); return t ? toolContract(t).effect : 'write'; } });   // what the rounds achieved, and which tools proved wrong this turn
      const currentSpecs = () => {
        if (!toolsOn || policy.fired('cap')) return undefined;
        let sp = (scope ? scope.specs() : tools.specs()).filter(t => !blocked(t.name) && !progress.excluded.has(t.name));
        if (avoidTools?.size) { const keep = warner.soft('cooldown', 'Tool cooldown failed', () => sp.filter(t => !avoidTools.has(t.name))); if (keep?.length) sp = keep; }
        if (rankTools) sp = warner.soft('rank', 'Tool ranking failed', () => rankTools(routeText, sp) || sp, sp);   // the likeliest tools first
        return sp.length ? sp : undefined;
      };
      let useTools = currentSpecs();
      let loadedKey = scope ? scope.loaded().join() : '';
      let model = null;
      try { model = p.resolveModel ? p.resolveModel(hints || {}) : null; } catch { model = null; }
      if (hints) bus.emit('route', { tier: hints.tier, think: !!hints.think, reason: notes.length ? [...new Set([hints.reason, ...notes].filter(Boolean))].join('; ') : hints.reason, model, ...(decision ? { decision } : {}) });
      const turnNow = new Date();
      let info = {};
      let sys = null;
      // the prompt needs each tool's own risk and untrusted flags (the "only ASK first" and "fetched text is data" lines); specs carry only the schema
      const promptTools = sp => (sp || []).map(x => { const t = tools.get?.(x.name); return t ? { ...x, ...(t.risk && { risk: t.risk }), ...(t.untrusted === true && { untrusted: true }) } : x; });
      const buildSys = () => systemPrompt({ source, now: turnNow, tools: promptTools(useTools), model, brief: hints?.tools === false, groupHints: scope ? scope.hints() : [], matchConfidence: picked?.confidence, ...info, ...(speaker === 'guest' || speaker === 'household' || speaker === 'unsure' ? { ...GUEST_DROP, guest: speaker === 'unsure' ? 'unsure' : true } : {}) });
      // the prep group: prompt facts, memory recall and the provider status run together, so the wait is the slowest of them, not the sum.
      // Recall waits for the prompt facts only for the profile ids it must not repeat (turn/stages/recall.js); the assembler runs beside them.
      // The machine enters RECALLING for this group when recall will run (an owner turn with a memory block); FILTERING and LINKING have no stage in this
      // pipeline (the score floors live inside the cortex query, the prune runs per round), so they are never entered.
      if (memoryBlock && owner) machine.to('RECALLING');
      tc.hints = hints;
      tc.picked = picked;
      const infoP = pipe.run(promptInfoStage, tc);
      tc.infoP = infoP;
      const recallP = pipe.run(recallStage, tc);
      const [infoOut, rec, st] = await Promise.all([infoP, recallP, providerReady()]);
      info = infoOut || {};
      // the memory block is computed once and saved on the user message (the UI shows it); only this turn renders it to the model
      let recalled = [];
      if (rec) { s.messages[turnStart].memo = rec.memo; s.messages[turnStart].memoIds = rec.ids; recalled = rec.ids; sessions.save(s); }
      if (systemPrompt) sys = buildSys();
      // a request that asks for several things gets a little more room, a lookup or simple command less; unknown steps keep the configured cap
      // the window of the model that serves this turn (main, fast or fallback), not the main model's: Ollama runs each at its own num_ctx
      // contextFor can throw (a non-local host): the turn must still reach chat(), which reports that error with its message
      const ctxMax = () => { let n = 0; try { n = model && p.contextFor ? p.contextFor(model) : 0; } catch { /* st.contextMax or none */ } return n || st.contextMax; };
      const bud = intelligence.budget !== false ? budgetFor({ steps: hints?.steps ?? 2, simple: picked?.confidence === 'high', maxToolRounds, contextMax: ctxMax() || 0 }) : { rounds: maxToolRounds + (hints?.steps >= 3 ? 2 : 0), tokenCap: Infinity };
      const roundCap = bud.rounds;
      const t0 = Date.now();
      let firstTokenAt = 0;

      let reply = '';
      let error;
      let partial = false;   // reply is the turn's own honest out-of-time/out-of-steps text (never a model draft): a failed turn still releases it
      let stopped = false;
      let superseded = false;   // a follow-up took this turn's place: nothing is said, nothing saved for the assistant, the turn ends SUPERSEDED
      const wasSuperseded = () => ac.signal.aborted && ac.signal.reason === 'superseded';
      let toolRounds = 0, metaRounds = 0;
      // a round that only asks for tools (find_tools, more_skills) is not work: it does not use the cap (MAX_EXTRA_LOADS bounds it); 2x is the hard stop
      const capped = () => intelligence.budget === false ? toolRounds >= roundCap : toolRounds - metaRounds >= roundCap || toolRounds >= 2 * roundCap;   // budget off: the old cap exactly
      let nudge = noMatchNudge;        // set when the model answered nothing: one more try with this added (and, first round, when no tool matched)
      const seenCalls = new Set();   // name+args of every call this turn
      let okTools = 0;   // tools that ran, did not fail and can back an action claim (lookups cannot)
      let readTools = 0;   // read-only lookups that ran and did not fail: they back a state read ("it is paused"), never an action
      // tainted: text from outside (pages, files) came in this turn, or the speaker is not known to be the owner (turn.speaker says which)
      // readOutside: a tool result from outside (page, file, web) came in this turn (tainted also covers who is speaking)
      const turn = owner ? { source, tainted: false } : speaker === 'household' ? { source, tainted: true, speaker, person } : { source, tainted: true, speaker, ...(phone ? { channel: 'phone', readOutside: false, ...(here ? { here } : {}) } : {}) };
      let question = null;   // a confirm tool is waiting for the user's yes: this is the question
      let asked = false;     // ...and the user got it (not lost to a stop or an error)
      let sentChars = 0;
      let usage;
      let completionTokens = 0;
      let promptTokens = 0;
      let firstPromptTokens = 0;   // the first call's prompt: the token cap counts only what this turn adds to it
      // the quick-chat router missed (the draft claims an action or refuses a typed request): redo the turn as a tool turn (the 'escalate' rule)
      const escalate = () => {
        hints = { ...hints, tier: 'deep', tools: true, think: false, reason: 'escalated' };
        toolsOn = true;
        // re-read the request for skill groups: the quick-chat pick (core/knowledge) would offer nothing that does it
        if (selectGroups) picked = warner.soft('escalate', 'Re-reading the request for skill groups failed', () => selectGroups(routeText, { lastGroups: tc.lastGroupsNow(), source, ...(globe?.selection ? { selection: true } : {}) }) || picked, picked);
        picked = picked || ['core', 'knowledge'];
        scope = tools.turn ? tools.turn(picked) : null;
        loadedKey = scope ? scope.loaded().join() : '';
        try { model = p.resolveModel ? p.resolveModel(hints) : null; } catch { model = null; }
        bus.emit('route', { tier: hints.tier, think: false, reason: hints.reason, model });
        useTools = currentSpecs();
        if (systemPrompt) sys = buildSys();
      };
      // what the validator rules read: plain values, taken when the draft is checked
      // the web tool this turn may run (the 'selfSearch' rule asks the model to use it rather than tell the user to search); null: none
      const webTool = ['web_research', 'web_search'].find(n => { const t = tools?.get?.(n); return t && !eligibility(t, turn); }) || null;
      const view = () => ({ source, hints, useTools, webTool, toolsCapable: !!p.capabilities?.tools, hasTools: !!tools, toolRounds, okTools, error, stopped, aborted: ac.signal.aborted, question, picked, messages: s.messages, turnStart, capText, escalate });
      machine.to('PLANNED');   // route, scope, budget and recall are fixed for the turn

      for (;;) {
        reply = '';
        machine.to('COMPOSING');   // each round drafts; a round that calls tools, or a draft a rule sends back, moves the turn to EXECUTING (and back here)
        // a group loaded last round changes the tools and the system prompt for this one
        useTools = currentSpecs();
        if (scope) {
          const key = scope.loaded().join();
          if (key !== loadedKey) { loadedKey = key; if (systemPrompt) sys = buildSys(); }
        }
        // the tool definitions are part of the prompt too; JSON costs more tokens per char than prose.
        // When they were left out, a full window made Ollama cut the start of the prompt (system prompt and tools), and the model answered nothing.
        // a memo whose item was forgotten since loses that line (memory must not keep sending what the user removed)
        if (memoryBlock?.prune) {
          for (const m of s.messages) {
            if (m.role !== 'user' || !m.memo || !Array.isArray(m.memoIds)) continue;
            const pruned = warner.soft('prune', 'Memory prune failed', () => memoryBlock.prune(m.memo, m.memoIds), null);
            if (!pruned) continue;
            if (pruned.memo) { m.memo = pruned.memo; m.memoIds = pruned.ids; } else { delete m.memo; delete m.memoIds; }
          }
        }
        const toolChars = useTools ? Math.ceil(JSON.stringify(useTools).length * TOOL_CHAR_WEIGHT) : 0;
        // a guest sees this turn only: the owner's earlier chat stays in the saved session but is never sent
        // the rest reads the recent turns only. Proactive alerts were never part of the conversation: only the ones said since the user
        // last spoke stay (the user may be answering one); one said during this turn would split a tool call from its result.
        const recent = intelligence.history !== false;
        const base = speaker === 'guest' || speaker === 'unsure' ? turnStart : recent ? historyStart(s.messages, turnStart) : 0;
        let lastUser = -1;
        for (let k = turnStart - 1; k >= 0; k--) if (s.messages[k].role === 'user' && !s.messages[k].proactive) { lastUser = k; break; }
        const shown = [];
        for (let k = base; k < s.messages.length; k++) if (!(recent && s.messages[k].proactive && (k < lastUser || k > turnStart))) shown.push(k);
        let window = fitWindow(shown.map(k => { const m = s.messages[k]; return (m.role === 'tool' ? { ...m, content: capText(m.content, k < turnStart ? TOOL_CHARS_OLD : m.name === 'lookup_knowledge' ? TOOL_CHARS_LOOKUP : TOOL_CHARS_NOW) }
          : m.role === 'user' && (m.memo || m.wm) && owner && k === turnStart ? (recent ? withBlocks(m) : { ...m, content: [m.content, m.memo, m.wm].filter(Boolean).join('\n\n') })
          // an owner turn sees an earlier visitor/unsure/household line as quoted data, not a request to follow (copy only; the stored message is unchanged).
          // JSON-quoted so a multi-line guest message cannot fake a new line. 'remote' is the authenticated owner: never wrapped.
          : m.role === 'user' && owner && m.speaker && m.speaker !== 'remote' && k < turnStart ? { ...m, content: VISITOR_MARK + JSON.stringify(String(m.content ?? '')) } : m); }), ctxMax(), (sys ? sys.length : 0) + toolChars + Math.min(REPLY_CHARS, Math.floor((ctxMax() || 0) * CHARS_PER_TOKEN * REPLY_SHARE)), stamp ? stamp(turnNow).length + 2 : 0, shown.indexOf(turnStart)).map(m => {
          const o = forProvider(m);
          if (stamp && m.role === 'user' && m.at) o.content = `${o.content}\n\n${stamp(new Date(m.at))}`;   // its own send time, the same text every turn
          return o;
        });
        if (sys) window = [{ role: 'system', content: sys }, ...window];
        if (nudge) { window = [...window, { role: 'user', content: nudge }]; nudge = null; }
        sentChars = window.reduce((n, m) => n + String(m.content || '').length, 0);
        let round;
        try {
          round = await streamRound(p, window, useTools, ac, t => { if (!firstTokenAt) firstTokenAt = Date.now(); reply += t; }, hints, budget);
        } catch (err) {
          // a genuine call failure (not a stop or a timeout: both abort the signal) is noted in live state, so later turns can avoid the model;
          // a daemon that is down or a config error (NOT_MODEL) says nothing about the model, so it is not noted
          if (!ac.signal.aborted && !NOT_MODEL.test(err?.message || '')) status.invalidate();   // the next turn asks the server again
          if (live && model && !ac.signal.aborted && !NOT_MODEL.test(err?.message || '')) { try { bus.emit('modelfail', { model }); } catch { /* observers only */ } }
          // a model call that failed before saying anything (a crash, an HTTP 500, an out-of-memory load) is tried once more, on another
          // installed model when there is one; a timeout, a stop or a missing Ollama is not retried
          if (!ac.signal.aborted && !reply && !NO_RETRY.test(err?.message || '') && policy.take('model')) {
            const was = model;
            try { model = p.resolveModel ? p.resolveModel({ ...(hints || {}), avoid: model }) : model; } catch { /* keep the same model */ }
            bus.emit('log', { level: 'warn', text: `Model call failed (${err?.message || err}); trying again${model && model !== was ? ` on ${model}` : ''}` });
            hints = { ...(hints || {}), avoid: was };   // the provider keeps away from the model that just failed
            machine.to('EXECUTING', 'model');
            continue;
          }
          if (ac.signal.aborted && ac.signal.reason === 'timeout') error = 'Model timed out';
          else if (budget.expired) { error = BUDGET_ERROR; reply = outOfTime(); partial = true; }
          else if (wasSuperseded()) { stopped = true; superseded = true; reply = ''; }
          else if (ac.signal.aborted) stopped = true;
          else error = err?.message || String(err);
          const msg = { role: 'assistant', content: reply };
          if (stopped) msg.stopped = true;
          if (error) msg.error = error;
          if (!superseded) s.messages.push(msg);
          break;
        }
        usage = round.usage;
        if (usage) {
          completionTokens += usage.completionTokens || 0;
          promptTokens = usage.promptTokens || promptTokens;
          if (!firstPromptTokens) firstPromptTokens = usage.promptTokens || 0;
        }
        if (!round.toolCalls.length) {
          // The checks read the draft before anyone sees or hears it (the reply gate holds it), so they apply to voice as well as text,
          // and a failed draft is simply dropped: there is nothing to retract. The rules and their order are turn/policy.js; the one that fires
          // is the reason on the COMPOSING → EXECUTING move (and in the trace).
          const draft = { text: reply };
          const hit = policy.check(draft, view());
          reply = draft.text;
          if (hit) {
            nudge = hit.nudge;
            bus.emit('log', { level: 'warn', text: hit.log });
            machine.to('EXECUTING', hit.rule);
            continue;
          }
          // the small model sometimes copies the "Now: <date> (<zone>)." stamp of the user message into its answer
          reply = String(reply).replace(/\s*Now: \d{4}-\d{2}-\d{2} \w+ \d{1,2}:\d{2} \([^)]*\)\.?\s*$/, '');
          reply = stripSignoff(reply);   // the fine-tuned model's trailing "Very good." is neither shown, spoken nor saved
          s.messages.push({ role: 'assistant', content: reply });
          break;
        }
        if (capped() && policy.take('cap')) {
          // out of rounds: no more tools, one last round to answer with what the results already gave
          nudge = NUDGE_CAP;
          bus.emit('log', { level: 'warn', text: 'Tool-round limit reached; answering with what the tools returned' });
          machine.to('EXECUTING', 'cap');
          continue;
        }
        if (capped() || policy.fired('cap')) {   // 'cap' alone: the loop ended itself early and the model still asked for a tool
          error = 'Too many tool rounds';
          // an honest partial instead of silence: what the tools did confirm this turn, never the internal budget wording
          if (!String(reply || '').trim()) {
            const got = turn.tainted ? [] : s.messages.slice(turnStart).filter(m => m.role === 'tool' && !/^(?:error|already done \()/i.test(String(m.content)) && !softFail(m.content)).slice(-2).map(m => capText(String(m.content), 300));
            reply = `I ran out of steps before finishing that.${got.length ? ` Here is what I confirmed: ${got.join(' ')}` : ' I could not confirm anything yet.'} Ask again and I will continue.`;
            partial = true;
          }
          s.messages.push({ role: 'assistant', content: reply, error });
          break;
        }
        toolRounds++;
        machine.to('EXECUTING', 'tools');   // this round's text (a preamble like "let me check") stays a draft: it is saved with the call, never emitted
        if (round.toolCalls.every(c => c.name === 'find_tools' || c.name === 'more_skills')) metaRounds++;
        s.messages.push({ role: 'assistant', content: reply, toolCalls: round.toolCalls });
        const directs = [];   // each call's own result, when it can be the reply as it is
        // prepare (sequential): repair, label, start event; calls that never run (blocked, repeated) get their result here
        const jobs = [];
        for (const call of round.toolCalls) {
          // a call that names no tool, or whose arguments do not fit the tool's schema, is repaired by a short decode the model cannot get
          // wrong (see tools/constrain.js); a valid call costs nothing extra
          if (useTools?.length && p.constrain && getConfig().constrainTools !== false && !ac.signal.aborted) {
            const fixed = await repairCall({ provider: p, window, call, specs: useTools, resolves: n => (scope || tools).resolves?.(n) === true, signal: ac.signal, hints, log: text => bus.emit('log', { level: 'info', text }) });
            if (fixed) { call.name = fixed.name; call.args = fixed.args; }
          }
          const label = toolLabel(call.name, call.args);
          bus.emit('tool', { id: call.id, name: call.name, label, phase: 'start' });
          let preset = null;
          // the model re-sent a call it already made this turn: do not run it again, tell it to answer
          const sig = `${call.name}:${JSON.stringify(call.args ?? {})}`;
          if (blocked(failKey(call)) || blocked(call.name)) {
            preset = { ok: false, text: `Error: ${failKey(call)} already failed ${FAIL_LIMIT} times this turn. Do not call it again: use a different tool, or tell the user what failed.` };
          } else if (!(ledger && owner) && seenCalls.has(sig)) {   // with a ledger it replaces this guard (exec checks it); without one this is the baseline
            preset = { ok: false, text: 'Error: you already made this exact call this turn and got its result. Do not repeat it; answer the user with what you have, or say what failed.' };
          } else if (!(ledger && owner)) seenCalls.add(sig);
          jobs.push({ call, label, preset });
        }
        // every call, parallel or not, goes through this one exec path; extraCtx lets a caller add to it (e.g. { fresh: true })
        const run = (call, extraCtx = {}) => (scope || tools).run(call.name, call.args, { signal: ac.signal, turn, sessionId: s.id, ledger: owner ? ledger : null, turnId, force: forceRepeat, ...(globe !== undefined ? { globe } : {}), ...extraCtx });   // force: only the user's own repeat request (isDeliberateRepeat), never a call argument
        // only a tool that is offered this turn, reads, and needs no confirmation or clean turn may share a batch (an unknown name runs alone)
        const parallelSafeOf = n => { const t = tools.get?.(n); return !!t && !!useTools?.some(x => x.name === n) && parallelSafe(t); };
        inTool = true;
        let results;
        const contractOf = n => { const t = tools.get?.(n); return t ? toolContract(t) : null; };
        // bad args are repaired by the same constrained decode as before the call; only when the provider can constrain
        const repair = useTools?.length && p.constrain && getConfig().constrainTools !== false
          ? c => repairCall({ provider: p, window, call: c, specs: useTools, resolves: n => (scope || tools).resolves?.(n) === true, signal: ac.signal, hints, log: text => bus.emit('log', { level: 'info', text }) }) : null;
        // a write or external tool (an unknown tool counts as one) is about to start: from here a follow-up waits for this turn instead of replacing it
        if (!ac.signal.aborted && jobs.some(j => !j.preset && !EXTERNAL_FREE.has(j.call.name) && (contractOf(j.call.name)?.effect ?? 'write') !== 'read')) flight.wrote = true;
        try { results = await runRound({ jobs, run, turn, signal: ac.signal, parallelSafeOf, parallel: intelligence.parallel !== false, contractOf, repair, recover: intelligence.recover !== false }); }
        finally { inTool = false; }
        // finish (sequential, call order): events, accounting and messages never follow completion order
        for (let i = 0; i < jobs.length; i++) {
          const { call, label, preset } = jobs[i];
          const res = results[i];
          const skipped = !!(preset || res.skipped);   // a synthetic result or a ledger answer: the tool did not run, so live state skips it
          if (!res.ok && !res.badArgs) failed.set(failKey(call), (failed.get(failKey(call)) || 0) + 1);
          bus.emit('tool', { id: call.id, name: call.name, phase: 'end', ok: res.ok, soft: res.ok && (softFail(res.text) || res.verified === false) || undefined, badArgs: res.badArgs || undefined, skipped: skipped || undefined });
          if (res.untrusted) { turn.tainted = true; turn.readOutside = true; }
          if (res.ok && String(res.text).startsWith(NEEDS_OK)) question = String(res.text).slice(NEEDS_OK.length);
          // loading a skill or finding tools is not an action; a lookup (effect 'read', e.g. get_time) cannot back "I paused the music"; an unknown tool counts as a write.
          // A read-contract tool declared untrusted: false on purpose (radio_stop, globe_focus, sky_lab, the globe drawing tools) moves a view and answers with
          // its own fixed confirmation, so it backs "Stopped the radio." like a write; plain lookups leave untrusted unset.
          else if (res.ok && !/^error/i.test(String(res.text)) && !softFail(res.text) && res.verified !== false && !res.untrusted && !res.groupLoad && !EXTERNAL_FREE.has(call.name)) {
            if ((contractOf(call.name)?.effect ?? 'write') === 'read' && tools.get?.(call.name)?.untrusted !== false) readTools++; else okTools++;
          }
          s.messages.push({ role: 'tool', content: capText(res.text, 6000), toolCallId: call.id, name: call.name, label });
          // what the owner's tools touched, for "that file" later; a question to the user, a skill load and a lookup of tools are not results
          if (workmem && owner && !preset && !res.skipped && !res.ledger && !res.badArgs && !res.groupLoad && res.text !== 'Error: aborted' && !String(res.text).startsWith(NEEDS_OK) && call.name !== 'more_skills' && call.name !== 'find_tools') {
            warner.soft('workmem', 'Working memory could not record a result', () => workmem.record(s.id, { tool: call.name, args: call.args, text: String(res.text ?? ''), ok: res.ok, untrusted: !!res.untrusted }, { speaker }));
          }
          if (learnTool && owner && res.ok && !res.untrusted && !softFail(res.text) && !String(res.text).startsWith(NEEDS_OK)) warner.soft('learn', 'Tool ranking could not learn from this turn', () => learnTool(routeText, call.name));
          directs.push(res.ok && res.verified !== false && !res.ledger && !res.untrusted && !turn.tainted && !String(res.text).startsWith(NEEDS_OK) && !softFail(res.text) ? ((scope || tools).direct?.(call.name, res.text) ?? null) : null);
        }   // no break on abort: every started call gets its end event and tool message (runRound answers the rest 'aborted')
        // a round that only loaded skill groups taught the model the tool names; like find_tools, it is not work against the cap
        if (results.length && results.every(r => r.groupLoad)) metaRounds++;
        sessions.save(s);
        if (ac.signal.aborted) {
          if (budget.expired) {   // out of time, not stopped by the user: say so plainly (what the tools confirmed so far), with an error like the round cap
            error = BUDGET_ERROR;
            reply = outOfTime();
            partial = true;
            s.messages.push({ role: 'assistant', content: reply, error });
          } else if (wasSuperseded()) { stopped = true; superseded = true; reply = ''; }
          else { stopped = true; reply = ''; }
          break;
        }
        // every call was a simple tool whose result already reads as the answer (a timer set, a conversion): that is the reply; the model is not asked to repeat it
        if (!question && !reply.trim() && directs.length && directs.every(d => d)) {
          reply = directs.join(' ');
          s.messages.push({ role: 'assistant', content: reply });
          bus.emit('log', { level: 'info', text: 'Tool result used as the reply; no second model call' });
          break;
        }
        // a risky action waits for the user's yes: ask exactly that, no more model rounds
        if (question) {
          reply = question;
          s.messages.push({ role: 'assistant', content: reply, pending: true });
          asked = true;
          break;
        }
        // adaptive: read the round heuristically (no model call). The same signal twice, or the token cap, ends the tool use; otherwise a short
        // status note rides the next call, and a dead end (nothing found, wrong tool) widens what is offered through the same discovery path.
        const a = intelligence.adaptive !== false ? progress.step({ calls: round.toolCalls, results }) : null;
        if (a?.stop || promptTokens - firstPromptTokens + completionTokens > bud.tokenCap) {
          policy.mark('cap');
          nudge = NUDGE_CAP;
          bus.emit('log', { level: 'warn', text: a?.stop ? `Same problem twice (${a.signal}); answering with what the tools returned` : 'Token budget reached; answering with what the tools returned' });
        } else if (a) {
          if (a.note && !nudge) nudge = a.note;
          const before = currentSpecs()?.map(t => t.name).join();
          if (a.rediscover && toolIndex && scope && typeof scope.offer === 'function' && intelligence.index !== false) {
            try {
              const r = await toolIndex.find(routeText, { groups: null, exclude: progress.excluded, speaker, tainted: !owner || turn.tainted });
              if (r.outcome === 'tools') scope.offer(r.tools.map(t => t.name), { turn });
            } catch (err) { bus.emit('log', { level: 'warn', text: `Tool rediscovery failed: ${err?.message || err}` }); }
          }
          useTools = currentSpecs();
          if (systemPrompt && useTools?.map(t => t.name).join() !== before) sys = buildSys();   // the prompt lists the offered tools
        }
      }

      if (memoryBlock && recalled.length && !error && !stopped) {
        warner.soft('memory', 'Memory could not record this turn', () => memoryBlock.afterTurn({ ids: recalled, tainted: turn.tainted }));
        lastRecall = { sessionId: s.id, ids: recalled, tainted: turn.tainted };
      }
      if (scope && !error && !stopped && owner) {   // a non-owner turn never becomes what the owner's follow-up continues
        lastGroups.delete(s.id);   // newest last
        lastGroups.set(s.id, scope.loaded().filter(id => id !== 'core'));
        lastGroupsAt.set(s.id, Date.now());
        if (lastGroups.size > LAST_GROUPS_MAX) { const old = lastGroups.keys().next().value; lastGroups.delete(old); lastGroupsAt.delete(old); }
      }

      if (workmem && owner && !superseded) {   // an unfinished turn keeps its goal open, so "continue" can pick it up; a plain answer closes it
        warner.soft('workmem', 'Working memory could not keep the goal', () => {
          // "continue" must not overwrite what it continues: the old goal text stays, only open and note move
          const prior = isContinue(String(text)) || fu?.kind === 'continue' ? workmem.goal(s.id) : null;
          workmem.setGoal(s.id, { text: prior ? prior.text : routeText.slice(0, 160), open: hints?.tools !== false && !!(error || stopped || policy.fired('cap') || question), note: error ? String(error).slice(0, 100) : '' });
        });
      }
      // never leave a risky action armed behind a question the user did not hear
      if (question && !asked) { try { onQuestionLost(); } catch { /* best effort */ } }
      const last = s.messages.at(-1);
      // the model said it DID something but no tool confirmed it: say so instead of leaving a false claim
      if (!error && !stopped && last?.role === 'assistant' && unbackedClaim(reply, okTools, readTools)) {
        // nothing has been shown or spoken yet: the claim is taken out before the reply is released, on voice and text alike
        reply = stripClaims(reply, readTools);
        last.content = reply;
        bus.emit('log', { level: 'warn', text: 'Reply claimed an action no tool confirmed' });
        if (owner) bus.emit('signal', { kind: 'guard-rewrite', source: origin });
      }
      if (last?.role === 'assistant' && lookups.size) last.lookups = [...lookups.values()];
      sessions.save(s);
      // Emission: the only point a model-composed reply reaches the user, after every check above passed. A stopped or failed turn emits nothing,
      // except a failed turn's own honest partial (out of time or steps): without it voice said only a generic failure. The machine cannot
      // emit and then fail, so that turn's trace shows DONE with out.error set; the 'error' phase also marks it failed.
      if (error && partial) commit(reply, 'answer');
      else if (error) machine.to('FAILED');
      else if (superseded) machine.to('SUPERSEDED');
      else if (stopped) machine.to('STOPPED');
      else commit(reply, question ? 'confirm' : 'answer');
      if (error) {
        phase('error', error);
        phase('idle');
      } else {
        const used = usage && Number.isFinite(usage.promptTokens)
          ? usage.promptTokens + (usage.completionTokens || 0)
          : Math.ceil((sentChars + reply.length) / CHARS_PER_TOKEN);
        if (!stopped) bus.emit('context', { used, max: ctxMax() || null });
        if (!stopped) {
          const ms = Date.now() - t0;
          const evalMs = usage?.evalMs || (firstTokenAt ? Date.now() - firstTokenAt : 0);
          const lastTokens = usage?.completionTokens || 0;
          const tps = evalMs > 0 && lastTokens ? Math.round(lastTokens / (evalMs / 1000) * 10) / 10 : null;
          // via: which door a typed-from-away turn came through, so phone latency is not lost among PC chat (perf audit #2)
          const via = speaker === 'household' ? 'household' : speaker === 'remote' ? (phone ? 'phone' : 'discord') : null;
          bus.emit('turn', { turnId, trace: machine.trace(), stages: pipe.trace(), provider: p.id, source, via, firstTextMs: firstTokenAt ? firstTokenAt - t0 : null, model, tier: hints?.tier || null, think: !!hints?.think, promptTokens, completionTokens, ms, tps, toolRounds });
          // the model answered with a question and ran no tool (a clarify skill returned earlier and is counted as 'clarify')
          if (owner && !toolRounds && asksBack(reply)) bus.emit('signal', { kind: 'ask-back', source: origin });
        }
        phase('idle');
      }
      const out = { reply, stopped: stopped && !superseded, sessionId: s.id };
      if (error) out.error = error;
      if (superseded) out.superseded = true;
      return out;
    } finally {
      // a turn that ended by an exception or an early return without release is closed, so nothing can be emitted for it later
      if (machine && !machine.terminal) { try { machine.to(ac.signal.aborted ? 'STOPPED' : 'FAILED'); } catch { /* mid-emission: it finishes */ } }
      budget.stop();
      offNet();
      if (phased === 'thinking') phase('idle');   // an exception left the turn open: the orb must not stay on thinking
      // messages appended during the turn go after it (never between a tool call and its result), then the session is saved once more
      if (flight?.queue.length) {
        try { flight.s.messages.push(...flight.queue); sessions.save(flight.s); } catch (err) { bus.emit('log', { level: 'warn', text: `appended message lost: ${err.message}` }); }
      }
      flight = null;
      if (current === ac) { current = null; currentLane = null; }
    }
  }

  // append(sessionId, msg) → true when a turn on that session is running and holds msg until it ends; false: the caller saves it itself
  function append(sessionId, msg) {
    if (!flight || flight.s.id !== sessionId) return false;
    flight.queue.push(msg);
    return true;
  }

  // stop({ local: true }): the PC's own wake, hotkey or barge-in ends a voice or text turn only; a running phone or Discord turn is someone else's
  function stop({ local = false } = {}) {
    if (local && currentLane === 'remote') return;
    if (current && !current.signal.aborted) current.abort('stop');
  }

  return {
    send,
    append,
    stop,
    announce,
    get busyLocal() { return current !== null && currentLane !== 'remote'; },   // a running turn the PC user owns (not a phone or Discord one)
    get busy() { return queue.active !== null || queue.pending > 0; },
    getLastGroups: sessionId => {
      if (sessionId !== undefined) return [...(lastGroups.get(sessionId) || [])];
      let last = [];
      for (const v of lastGroups.values()) last = v;   // newest last
      return [...last];
    },
    getLastGroupsAt: sessionId => {
      if (sessionId !== undefined) return lastGroupsAt.get(sessionId) ?? null;
      let last = null;
      for (const k of lastGroups.keys()) last = lastGroupsAt.get(k) ?? null;   // newest last
      return last;
    },
    stats: () => ({ sessions: lastGroups.size, cap: LAST_GROUPS_MAX }),
  };
}

module.exports = { toolLabel, createOrchestrator, fitWindow, historyStart, withBlocks, HISTORY_TURNS, HISTORY_GAP_MS };
