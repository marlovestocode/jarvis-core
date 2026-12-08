// Voice turn (spec §4): listen → VAD → STT → chat turn → TTS.
// While speaking (spec §7a) only "Jarvis, …" interrupts: "Jarvis, stop" stops at once, "Jarvis, <request>"
// lets the current sentence finish and then handles the request; anything else (other people, games,
// JARVIS's own echo) is ignored. Loudness alone never interrupts.
// engines.{stt,tts,wake} may be engine objects or functions returning the current engine.
//
// Control flow is the statechart in ./statechart.js: every input (mic frame, hotkey, wake word, timer, async result) is an
// event sent to dispatch(); the table says which are allowed in the current state, and an async result that started in a
// turn / epoch that has since ended is dropped there. The functions below are the table's actions plus the I/O they start.
// `now`, `setTimer`, `clearTimer` are injectable (tests drive a fake clock); the defaults are the real ones.
const { createVad } = require('./vad');
const { createTrace } = require('./trace');
const { isYes } = require('../brain/guard');
const { speakable, createSentenceSplitter } = require('./speech-text');
const { resolve: resolveDialect } = require('./dialect');
const { createMachine, top, voiceMode, legacyMode } = require('./statechart');

const SPEAKING_GAIN = 3; // speaker echo is mostly under the ×3 threshold, so Whisper is not run on it
const MAX_BUFFER_MS = 31000;
const RING_MS = 2500;          // while the wake word is on: the last 2.5 s of mic audio
const IDLE_MAX_MS = 8000;      // Whisper wake: longest idle utterance checked for "Jarvis"
const WAKE_PREFIX = /^\s*(?:(?:hey|ok|okay|hi|yo)[\s,]+)?jarvis\b[\s,.!?:;-]*/i;
const STOP_WORDS = /^(?:stop|quiet|enough|cancel|shut up|that'?s enough|be quiet|never ?mind)\b/i;
const SPEAK_MAX_MS = 3000;     // while speaking, audio is checked in 3 s windows: JARVIS's own echo keeps an
const SPEAK_OVERLAP_MS = 1000; // "utterance" open, so waiting for silence delayed a wake by up to 8 s; 1 s overlap keeps a split "Jarvis"
// While speaking the wake word can be anywhere: the echo of JARVIS's reply comes first in the transcript.
// Speaking-only, because only speech is stopped: also the mishearings Whisper gave over echo ("Javas", "Java's").
const WAKE_ANY = /\b(?:(?:hey|ok|okay|hi|yo)[\s,]+)?(?:jarvis|jarvas|jervis|javis|javas|javus|java's)\b[\s,.!?:;-]*/gi;

// A speech-to-text call that never answers must not hold the controller. Whisper splits audio into 14 s chunks, so the
// 31 s capture is 3 inferences (~0.1-0.3 s each); the rest is a cold server start (30 s) and a possible CPU restart.
const STT_CAPTURE_TIMEOUT_MS = 60000;
const STT_WAKE_TIMEOUT_MS = 30000;   // idle (≤ 8 s) and speaking (≤ 3 s) windows are one inference each

const MODEL_DOWN = /not running|not ready|no model|ECONNREFUSED|unreachable|couldn't reach/i;   // the model server is down: say so
const norm = t => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// Continuation guard: a turn that ends on one of these words was probably cut by a pause, not finished.
// Whisper usually adds a period anyway ("Remind me to call my."), so a trailing "."/"…" does not count
// as finished; "?" and "!" do.
const DANGLING = new Set(['and', 'but', 'or', 'so', 'because', 'then', 'the', 'a', 'an', 'to', 'of', 'with', 'for', 'like', 'um', 'uh', 'my', 'your', 'that', 'if']);
const CONT_MAX_EXT = 2, CONT_MAX_MS = 20000;
function dangling(text) {
  const t = String(text || '').trim();
  if (!t || /[?!]$/.test(t)) return false;
  return DANGLING.has(norm(t).split(' ').pop());
}

const UP = 'Capturing.UserSpeech', WAIT = 'Capturing.ContinuationWait', PLAY = 'Speaking.Playing', AWAIT = 'AwaitingTurn';
const IDLE_LEAF = { off: 'Idle.Off', ring: 'Idle.WakeRing', listen: 'Idle.WakeListen' };
const NO_GATE = Object.freeze({ noGate: true });   // no enrolled voice or gate off: nothing to verify
const RANK = { owner: 0, unsure: 1, resident: 2, family: 3, guest: 4 };   // a conversation's verdict only moves right

function concat(list) {
  const n = list.reduce((s, c) => s + c.length, 0);
  const out = new Int16Array(n);
  let o = 0;
  for (const c of list) { out.set(c, o); o += c.length; }
  return out;
}
function lastMs(list, ms, sampleRate) {   // the frames covering the last `ms` of a chunk list
  const out = [];
  for (let i = list.length - 1, t = 0; i >= 0 && t < ms; i--) { out.unshift(list[i]); t += list[i].length / sampleRate * 1000; }
  return out;
}
// After a "Jarvis", the rest of the transcript may be more echo: keep it only if most of its words
// are not JARVIS's own (else '' → just listen). Stop words are checked before this.
function dropEcho(rest, own) {
  if (STOP_WORDS.test(rest)) return rest;
  const words = norm(rest).split(' ').filter(Boolean);
  const mine = new Set(own.split(' '));
  return words.filter(w => !mine.has(w)).length * 2 >= words.length ? rest : '';
}

function createVoiceController({ bus, orchestrator, engines, getConfig, getSessionId, setSessionId = () => {}, vadOptions, vadFactory = createVad, writeTrace = () => {}, continuationMs = 1500, speaker = null, confirmPending = () => false, now = () => performance.now(), setTimer = setTimeout, clearTimer = clearTimeout }) {
  const vad = vadFactory(vadOptions);
  const trace = createTrace({ now });   // per-turn timing; summary goes to the log + writeTrace at turn end
  const pick = k => (typeof engines[k] === 'function' ? engines[k]() : engines[k]);
  let chunks = [];
  let chunkMs = 0;
  let rate = 16000;
  let op = null;               // AbortController for the running stt/tts step
  let turn = 0;                // bumps on cancel/listen/new turn: async results tagged with an older one are stale
  let epoch = 0;               // bumps whenever a conversation starts or ends: a verify that finishes late must not touch the next one
  const logged = new Set();
  let wakeOn = null, wakeKind = 'off';   // wakeKind: off | ring (keyword engine, pre-roll) | listen (Whisper on our mic) → the Idle leaf
  let ring = [], ringMs = 0;
  const idleVad = vadFactory({ silenceMs: 500, maxMs: IDLE_MAX_MS });
  let idleChunks = [], idleMs = 0;
  const speakVad = vadFactory({ silenceMs: 500, maxMs: SPEAK_MAX_MS });
  let spChunks = [], spMs = 0;
  let stripWake = false;       // the current capture began with a spoken interrupt (data: how its transcript is read)
  let ext = 0, held = null, contTimer = null, during = null, duringMs = 0;   // continuation guard: extensions, first transcript, wait timer, frames heard while transcribing
  let current = null;          // the TTS stream/handle now speaking
  let spoken = '';             // what JARVIS has said this turn (echo check)
  let lastSend = Promise.resolve();
  let convo = null;            // this conversation's speaker verdict: owner | unsure | guest; null = no conversation yet. Only ever moves down.
  let hotkeyTurn = false;      // the next capture was started by the hotkey / button: the user, whatever the voice model says
  let tc = null;               // the running chat turn's I/O: { my, tts, streaming, stream, splitter, text, off }

  // ---- machine glue ----
  const dispatch = ev => machine.dispatch(ev);
  const fresh = my => my === turn;
  const stale = ev => (ev.turn !== undefined && ev.turn !== turn) || (ev.epoch !== undefined && ev.epoch !== epoch);
  let machine;   // built after the actions
  const state = () => machine.state;
  const inIdle = () => top(state()) === 'Idle';

  // the one place voice.mode is emitted: entering a state that has a mode (a move inside Capturing or Speaking is not an entry).
  // Entering Idle ends the conversation, unless the transition says `keep` (a turn that stopped or failed keeps it, as before).
  function onEnter(next, prev, { detail, keep, reenter }) {
    const entered = top(next) !== top(prev) || reenter;
    if (entered && top(next) === 'Idle' && !keep) { endTrace(); convo = null; epoch++; hotkeyTurn = false; }
    const mode = voiceMode(next);
    if (mode && entered) bus.emit('voice.mode', detail ? { mode, detail } : { mode });   // presence.js turns this into the legacy 'state' event
  }
  function endTrace() {
    if (trace.empty) return;
    trace.mark('turn_end');
    const sum = trace.summary();
    trace.reset();
    if (sum.marks.first_audio === undefined) return;   // no audio was produced: nothing to time
    bus.emit('log', { level: 'debug', text: 'voice-timing ' + JSON.stringify(sum) });
    try { writeTrace(sum); } catch { /* tracing must never break a turn */ }
  }
  function logOnce(kind, err) {
    if (logged.has(kind)) return;
    logged.add(kind);
    bus.emit('log', { level: 'warn', text: `${kind} failed: ${err?.message || err}. Using text only.` });
  }
  function logHung(kind, err) {
    if (logged.has(kind)) return;
    logged.add(kind);
    bus.emit('log', { level: 'warn', text: `${kind}: speech-to-text ${err.message}; listening again.` });
  }
  function abortOp() { if (op) { op.abort(); op = null; } }
  // the short lines JARVIS says himself (failure, busy, slow tool): wording is the dialect's
  const line = key => resolveDialect(getConfig().speech).lines?.[key] || '';
  // say a failure line after the turn ended in silence; the same guards as any speech (stale turn, no TTS)
  async function sayLine(key, my) {
    const text = line(key);
    if (!text || !fresh(my) || !pick('tts')) return;
    await speak(text, my);
  }
  // transcribe(), but gives up after `ms`: aborts the call (engines that take a signal stop) and rejects.
  function transcribeWithin(audio, sampleRate, ms, ac) {
    let timer;
    const hung = new Promise((_, reject) => { timer = setTimer(() => { ac.abort(); reject(Object.assign(new Error(`timed out after ${ms / 1000} s`), { timedOut: true })); }, ms); });
    ac.signal.addEventListener('abort', () => clearTimer(timer), { once: true });   // cancel(): nothing left to time
    const call = (async () => pick('stt').transcribe(audio, sampleRate, ac.signal))();
    return Promise.race([call, hung]).finally(() => clearTimer(timer));
  }

  // ---- listening / cancelling (shared bodies of several transitions) ----
  // reopen the mic for a fresh capture; `fromIdle` starts a conversation (owner: the hotkey is the user, a keyword wake is verified on its first capture)
  function doListen(fromIdle) {
    hotkeyTurn = false;
    if (fromIdle) { convo = 'owner'; epoch++; }   // a mid-conversation listen keeps the verdict
    stripWake = false;
    ext = 0; held = null; during = null; clearTimer(contTimer);
    abortOp();
    if (orchestrator.busy) orchestrator.stop({ local: true }); // talking over JARVIS ends the reply it is writing
    turn++;
    trace.reset();
    chunks = []; chunkMs = 0;
    vad.reset(); vad.setGain(1);
  }
  function doCancel(from) {
    held = null; during = null; clearTimer(contTimer);
    turn++;
    abortOp();
    if (['Transcribing', 'Judging', 'AwaitingTurn', 'Speaking'].includes(top(from)) && orchestrator.busy) orchestrator.stop({ local: true });
    current = null;
    convo = null; epoch++; hotkeyTurn = false;
  }

  // ---- speaker verdict per conversation (config.speakerGate, and only once a voice is enrolled) ----
  // The wake utterance sets the conversation verdict (hotkey = owner); every later utterance can only lower it
  // (owner > unsure > resident > family > guest). Too-short audio (null), a thrown check, or a strict check's model error keeps the verdict; a model error otherwise makes the voice 'unsure' (or 'guest' with several people enrolled). In `block` mode a guest
  // utterance is ignored; in `guest` mode it proceeds as a guest. Never carries words: the bus event has no text.
  const gateActive = () => !!(speaker && getConfig().speakerGate && speaker.enrolled());
  // the model call: NO_GATE, null (error / too short) or the speaker's answer. Applied by applyVerdict() when the result event is accepted.
  async function verify(audio, sampleRate, { lenient = false, strict = false, learn = false } = {}) {
    if (!gateActive()) return NO_GATE;
    try { return await speaker.verify(audio, sampleRate, { lenient, strict, learn }); } catch { return null; }
  }
  // -> { ignored, verdict (effective), raw (this utterance's own verdict, or null) }
  // `hotkey`: the utterance is still verified (so the profile learns) but its verdict changes nothing.
  function applyVerdict(r, { strict = false, hotkey = false, lenient = false } = {}) {
    if (r === NO_GATE) return { ignored: false, verdict: 'owner', raw: 'owner' };
    let raw = r ? (r.verdict === undefined ? (r.ok ? 'owner' : 'guest') : r.verdict) : null;
    if (r && strict && /^error/.test(r.reason || '')) raw = null;   // a strict check that failed on a model error says nothing about the voice
    if (hotkey) return { ignored: false, verdict: convo ?? 'owner', raw };
    if (raw === 'guest' && getConfig().speakerMode === 'block') {
      bus.emit('speaker', { ok: false, score: r.score, verdict: raw });
      bus.emit('log', { level: 'info', text: `Ignored a voice that is not yours (match ${r.score}${r.threshold !== undefined ? ', needs ' + r.threshold : ''})` });
      return { ignored: true, verdict: convo ?? 'owner', raw };
    }
    // a confident owner match on lenient audio (a barge-in with JARVIS's voice mixed in) comes back 'unsure' with ok:true: the owner for this turn,
    // but `raw` stays 'unsure' so a spoken yes still cannot confirm a risky action. An unknown voice (ok:false) stays unsure.
    const eff = lenient && r && r.ok === true && raw === 'unsure' ? 'owner' : raw;
    if (eff) {
      if (convo === null || RANK[eff] > RANK[convo]) convo = eff;
      if (eff !== 'owner') bus.emit('speaker', { ok: false, score: r.score, verdict: eff });
    }
    return { ignored: false, verdict: convo ?? 'owner', raw };
  }
  // A risky action waits for a yes: when it comes by voice only a confident, non-lenient owner match confirms it
  // (no pass on errors or short audio). Without an enrolled voice there is nothing to check against.
  // Starts the check; its answer comes back as `judged`.
  function startGate(text, audio, lenient, my) {
    const yes = confirmPending() && isYes(text);
    const hotkey = hotkeyTurn && !lenient;   // the first capture of a hotkey press is the user, whatever the voice model says
    hotkeyTurn = false;
    const opts = { lenient, strict: yes, learn: !lenient, hotkey };
    const at = epoch;
    verify(audio, rate, opts).then(r => dispatch({ type: 'judged', turn: my, epoch: at, text, r, opts, yes }));
  }

  // ---- the chat turn ----
  // `text` is what the user said (the verdict decided who). → the state to go to: AwaitingTurn, or back to listening / idle
  function beginTurn(text, my, verdict) {
    const said = text;
    text = text.replace(WAKE_PREFIX, '').trim();
    if (!text && WAKE_PREFIX.test(said)) { doListen(false); return UP; }   // just "Jarvis": wait for the command
    if (!text) return 'Idle';

    // Speech starts only from the committed reply: the orchestrator's reply gate (src/core/turn/gate.js) emits it once, whole,
    // after every check passed. Engines with createStream still speak it sentence by sentence, so the first sentence plays while
    // the rest is synthesized. While JARVIS works the voice stays quiet (no filler line); the 'thinking' state and the orb show it.
    spoken = '';
    const tts = pick('tts');
    const streaming = typeof tts?.createStream === 'function';
    const t = tc = { my, tts, streaming, stream: null, splitter: streaming ? createSentenceSplitter({ minChars: 40 }) : null, text, off: null, released: false };
    // one listener for the turn: the reply's tokens come back as `token` events (timing, and sentences for a streaming engine)
    t.off = bus.on('token', ev => dispatch({ type: 'token', turn: my, text: ev.text }));
    let sending;
    try { sending = Promise.resolve(orchestrator.send(getSessionId(), text, { source: 'voice', speaker: verdict })); } catch (err) { sending = Promise.reject(err); }
    lastSend = sending.then(() => {}, () => {});
    sending.then(res => {
      t.off();
      if (res?.sessionId) setSessionId(res.sessionId);
      dispatch({ type: 'sendDone', turn: my, res });
    }, err => { t.off(); dispatch({ type: 'sendFail', turn: my, err }); });
    return AWAIT;
  }
  // → true when this call opened the speech stream (the first sentence)
  function feedText(s) {
    const t = tc;
    const text = speakable(s, { dialect: resolveDialect(getConfig().speech) });
    if (!t || !text) return false;
    let began = false;
    if (!t.stream) {
      op = new AbortController();
      try { t.stream = t.tts.createStream({ rate: getConfig().voiceRate, signal: op.signal }); } catch (err) { logOnce('Text-to-speech', err); return false; }
      enterSpeaking(t.stream, op.signal);
      began = true;
    }
    spoken += ' ' + text;
    t.stream.push(text);
    return began;
  }
  // Speech is starting: listen for "Jarvis" over the echo and show real voice levels.
  function enterSpeaking(handle, signal, fin) {
    trace.mark('first_audio');
    current = handle;
    resetSpeaking();
    (async () => {
      try { for await (const v of handle.levels || []) { if (fin?.done || signal.aborted) break; bus.emit('level', { source: 'tts', rms: v }); } } catch { /* cosmetic */ }
    })();
  }
  // Speaks `text` whole (failure lines, announcements, a non-streaming engine's reply).
  // → true when the speech played to the end; false when TTS failed or was cut (barge-in, cancel)
  async function speak(text, my) {
    const ac = new AbortController();
    const fin = { done: false };
    let handle;
    try {
      handle = pick('tts').speak(text, { rate: getConfig().voiceRate, signal: ac.signal });
    } catch (err) {
      logOnce('Text-to-speech', err);
      dispatch({ type: 'speakFail', turn: my });
      return false;
    }
    if (!dispatch({ type: 'speakBegin', turn: my, handle, ac, fin, text })) ac.abort();
    let failed = false;
    try {
      await handle.done;
    } catch (err) {
      failed = true;
      if (!ac.signal.aborted) logOnce('Text-to-speech', err);
    }
    fin.done = true;
    dispatch({ type: 'speakDone', turn: my });
    return !failed && !ac.signal.aborted && fresh(my);
  }

  // ---- speaking: only "Jarvis, …" interrupts ----
  function resetSpeaking() { spChunks = []; spMs = 0; speakVad.reset(); speakVad.setGain(SPEAKING_GAIN); }
  // what was heard in a speaking window → the state to go to
  function bargeIn(said, cut, v) {
    const n = norm(said), own = norm(spoken);
    if (!n || own.includes(n)) return PLAY;                         // its own voice through the speakers
    const hits = [...said.matchAll(WAKE_ANY)];
    const ownWakes = (own.match(/\bjarvis\b/g) || []).length;       // JARVIS saying "Jarvis" is echo, not a wake
    if (hits.length <= ownWakes) return PLAY;                       // not for JARVIS: keep speaking
    const hit = hits[ownWakes];
    const rest = dropEcho(said.slice(hit.index + hit[0].length).trim(), own);
    bus.emit('wake', { text: said });
    if (STOP_WORDS.test(rest)) {                                    // "Jarvis, stop": now, mid-word
      bus.emit('log', { level: 'info', text: 'Stopped by voice: "' + said + '"' });
      bus.emit('signal', { kind: 'stop', source: 'voice' });   // a count for metrics/signals.js; no words
      doCancel(PLAY);
      return 'Idle';
    }
    if (gateActive() && confirmPending() && isYes(rest)) {          // lenient audio never confirms a risky action
      bus.emit('log', { level: 'info', text: 'Ignored a spoken yes from a voice that is not confirmed as yours' });
      return PLAY;
    }
    if (getConfig().wakeInterrupt === 'sentence') return softInterrupt(rest, v);   // old: finish the sentence first
    if (rest && !cut) return interruptNow(rest, v);
    return interruptListen();
  }
  // "Jarvis, <command>" heard whole while speaking: cut the speech and run the command (after the stopped reply settles).
  function interruptNow(rest, v) {
    const my = ++turn;
    abortOp();
    if (orchestrator.busy) orchestrator.stop({ local: true });
    current = null;
    lastSend.then(() => dispatch({ type: 'settled', turn: my, text: rest, verdict: v }));
    return AWAIT;
  }
  // "Jarvis" heard but the command is missing or was cut by the window: stop speaking, listen, and replay
  // the audio held since the window (≥ 1 s overlap) so the words already said are transcribed whole,
  // now without JARVIS talking over them. The wake word is stripped from that transcript.
  function interruptListen() {
    const heard = spChunks;
    resetSpeaking();
    current = null;
    doListen(false);
    stripWake = true;
    for (const c of heard) feed(c, rate);
    return UP;
  }
  // "Jarvis, <request>": the model stops writing, the sentence being spoken ends, then the request runs.
  function softInterrupt(rest, v) {
    const my = ++turn;                 // the old turn's async steps stand down
    if (orchestrator.busy) orchestrator.stop({ local: true });
    const handle = current;
    (async () => {
      try {
        if (typeof handle?.finishSentence === 'function') await handle.finishSentence();
        else abortOp();                // an engine without sentence control: stop now
      } catch { /* ended anyway */ }
      dispatch({ type: 'softEnded', turn: my, rest, v });
    })();
    return PLAY;
  }

  // ---- the table's actions ----
  const feed = (pcm, sampleRate) => { dispatch({ type: 'frame', pcm, rate: sampleRate }); };
  const actions = {
    noop() {},
    listen(ev, from) { doListen(top(from) === 'Idle'); if (ev.hotkey) hotkeyTurn = true; },
    cancel(ev, from) { doCancel(from); },
    cancelIdle() { doCancel(IDLE_LEAF.off); },
    announce() { turn++; trace.reset(); },
    wakeConfig(ev, from) {
      wakeKind = !wakeOn ? 'off' : wakeOn.kind === 'listen' ? 'listen' : 'ring';
      if (top(from) !== 'Idle') return undefined;
      return from === 'Idle.WakeCheck' && wakeKind === 'listen' ? '=' : 'Idle';   // a wake check in flight stays
    },

    // Whisper wake word on our own mic: while idle, each short utterance is transcribed; one that starts with "Jarvis" wakes,
    // and the rest of it is the command.
    wakeWord() {                                  // keyword engine heard the wake word (only offered while idle)
      bus.emit('wake', {});
      const pre = ring; ring = []; ringMs = 0;
      doListen(true);
      trace.mark('wake_heard');
      for (const c of pre) feed(c, 16000);        // start the capture from just before the wake word
    },
    ringFrame({ pcm, rate: sr }) {                // keep a short history so "Jarvis, <command>" in one breath is not lost
      ring.push(pcm); ringMs += pcm.length / sr * 1000;
      while (ringMs > RING_MS && ring.length > 1) { const c = ring.shift(); ringMs -= c.length / sr * 1000; }
    },
    idleFrame({ pcm, rate: sr }) {
      const r = idleVad.push(pcm, sr);
      idleChunks.push(pcm); idleMs += pcm.length / sr * 1000;
      while (idleMs > IDLE_MAX_MS + RING_MS && idleChunks.length > 1) { const c = idleChunks.shift(); idleMs -= c.length / sr * 1000; }
      if (r !== 'end' && r !== 'max') return;
      const heard = idleVad.heard;
      const endedAt = trace.now();
      const audio = concat(idleChunks);
      idleChunks = []; idleMs = 0; idleVad.reset();
      if (heard) dispatch({ type: 'idleUtterance', audio, rate: sr, endedAt });
    },
    idleUtterance({ audio, rate: sr, endedAt }) {
      transcribeWithin(audio, sr, STT_WAKE_TIMEOUT_MS, new AbortController()).then(
        t => dispatch({ type: 'wakeStt', said: String(t || '').trim(), audio, rate: sr, endedAt }),
        err => dispatch({ type: 'wakeMiss', err }));
    },
    wakeStt({ said, audio, rate: sr, endedAt }) {
      if (!WAKE_PREFIX.test(said)) return 'Idle';   // not for JARVIS: forget it
      convo = null; epoch++;                        // a new conversation starts here
      const at = epoch;
      verify(audio, sr, { lenient: false }).then(r => dispatch({ type: 'wakeJudged', epoch: at, r, said, rate: sr, endedAt }));
      return '=';
    },
    wakeMiss({ err }) { if (err?.timedOut) logHung('Wake word listening', err); },
    wakeJudged({ r, said, rate: sr, endedAt }) {
      const j = applyVerdict(r);
      if (j.ignored) return 'Idle';                 // someone else said it (block mode)
      bus.emit('wake', { text: said });
      trace.reset(); trace.mark('speech_end', endedAt); trace.mark('wake_heard'); trace.mark('stt_done');
      const my = ++turn;
      rate = sr;
      return beginTurn(said, my, j.verdict);
    },

    captureFrame({ pcm, rate: sr }, from) {
      const r = vad.push(pcm, sr);
      if (r === 'start') { trace.mark('speech_start'); if (from === WAIT) dispatch({ type: 'speechStart' }); }
      if (r === 'end' || r === 'max') trace.mark('speech_end');
      bus.emit('level', { source: 'mic', rms: vad.rms });
      rate = sr;
      chunks.push(pcm);
      chunkMs += (pcm.length / sr) * 1000;
      while (chunkMs > MAX_BUFFER_MS && chunks.length) { const c = chunks.shift(); chunkMs -= (c.length / sr) * 1000; }
      if (r === 'end' || r === 'max') dispatch({ type: 'captureEnd', heard: vad.heard });
    },
    captureEnd({ heard }) {
      const my = ++turn;
      if (!heard) return 'Idle';
      const parts = chunks, partsMs = chunkMs;
      const pcm = concat(chunks);
      chunks = []; chunkMs = 0;
      if (getConfig().continuationGuard) { during = []; duringMs = 0; }
      op = new AbortController();
      transcribeWithin(pcm, rate, STT_CAPTURE_TIMEOUT_MS, op).then(
        text => dispatch({ type: 'sttDone', turn: my, text: String(text || '').trim(), pcm, parts, partsMs }),
        err => dispatch({ type: 'sttFail', turn: my, err }));
    },
    duringFrame({ pcm, rate: sr }) {              // speech that goes on while the guard's transcript is pending
      if (!during) return;
      during.push(pcm); duringMs += pcm.length / sr * 1000;
      // same cap as the capture: a speech-to-text call that never answers must not hold the mic stream for ever
      while (duringMs > MAX_BUFFER_MS && during.length > 1) { const c = during.shift(); duringMs -= c.length / sr * 1000; }
    },
    sttFail({ err, turn: my }) {
      logOnce('Speech-to-text', err);
      during = null;
      return { to: 'Idle', after: () => sayLine('noHear', my) };
    },
    sttDone({ text, pcm, parts, partsMs, turn: my }) {
      const lenient = stripWake;                  // a capture opened by a spoken interrupt has JARVIS's voice mixed in
      trace.mark('stt_done');
      if (getConfig().continuationGuard && ext < CONT_MAX_EXT && partsMs < CONT_MAX_MS && dangling(text)) {
        extend(parts, partsMs, text);
        return WAIT;
      }
      during = null; held = null;
      if (stripWake) {                            // capture opened by a spoken interrupt: keep only what follows the wake word
        stripWake = false;
        const hits = [...text.matchAll(WAKE_ANY)];
        if (hits.length) { const h = hits.at(-1); text = text.slice(h.index + h[0].length).trim(); }
        if (STOP_WORDS.test(text)) return 'Idle';
      }
      startGate(text, pcm, lenient, my);
      return 'Judging';
    },
    contTimeout({ parts }) {                      // quiet for continuationMs: the first transcript stands
      const text = held ?? ''; held = null;
      const my = ++turn;
      startGate(text, concat(parts), stripWake, my);
    },
    judged({ r, opts, yes, text, turn: my }) {
      const j = applyVerdict(r, opts);
      if (j.ignored) return 'Idle';
      if (yes && j.raw !== 'owner') {
        bus.emit('log', { level: 'info', text: 'Ignored a spoken yes from a voice that is not confirmed as yours' });
        return 'Idle';
      }
      return beginTurn(text, my, j.verdict);
    },
    settled({ text, verdict, turn: my }) { return beginTurn(text, my, verdict); },

    token({ text }, from) {
      trace.mark('first_token');                  // timing only (now: reply committed); works for non-streaming TTS too
      if (tc) tc.released = true;   // the gate released this turn's reply (a failed turn's honest partial is spoken only then)
      if (!tc?.streaming) return undefined;
      let began = false;
      for (const s of tc.splitter.push(text)) began = feedText(s) || began;
      return began && from === AWAIT ? PLAY : undefined;
    },
    sendDone({ res, turn: my }, from) {
      const t = tc;
      // a failed turn whose reply went out through the gate (out of time or steps, with what was confirmed) speaks that, not the generic failure
      const partial = !!(res.error && !res.stopped && t.released && res.reply?.trim());
      if (!partial && (res.error || res.stopped || !res.reply || !res.reply.trim())) {
        if (t.stream) abortOp();
        // the orchestrator ended the turn's phase; presence leaves a voice turn's end to this controller: an error or stop only returns the orb to idle
        const quiet = !!(res.error || res.stopped);
        const say = res.error && !res.stopped;
        return { to: 'Idle', keep: quiet, after: say ? () => sayLine(MODEL_DOWN.test(String(res.error)) ? 'noModel' : 'failed', my) : undefined };
      }
      if (!t.streaming) return { to: '=', after: () => speak(res.reply, my) };
      let began = false;
      for (const s of t.splitter.flush()) began = feedText(s) || began;
      if (!t.stream) return 'Idle';
      const stream = t.stream;
      stream.end();
      (async () => {
        try { await stream.done; } catch (err) { if (!op?.signal.aborted) logOnce('Text-to-speech', err); }
        dispatch({ type: 'speakDone', turn: my });
      })();
      return began && from === AWAIT ? PLAY : '=';
    },
    sendFail({ err, turn: my }) {
      if (err?.message === 'BUSY') {
        bus.emit('log', { level: 'warn', text: `Heard "${tc.text}" while a reply was still running; say it again when it finishes.` });
        return { to: 'Idle', detail: 'Busy: say it again when the reply finishes', after: () => sayLine('busy', my) };
      }
      bus.emit('log', { level: 'warn', text: `Voice turn failed: ${err?.message || err}` });
      return { to: 'Idle', after: () => sayLine(MODEL_DOWN.test(err?.message || '') ? 'noModel' : 'failed', my) };
    },
    speakBegin({ handle, ac, fin, text }) {
      op = ac;
      spoken = ' ' + text;
      enterSpeaking(handle, ac.signal, fin);
    },
    speakFail() {},
    speakDone() { op = null; },

    speakingFrame({ pcm, rate: sr }) {            // each utterance over the ×3 threshold is transcribed; only "Jarvis, …" counts
      const r = speakVad.push(pcm, sr);
      bus.emit('level', { source: 'mic', rms: speakVad.rms });
      spChunks.push(pcm); spMs += pcm.length / sr * 1000;
      while (spMs > SPEAK_MAX_MS + RING_MS && spChunks.length > 1) { const c = spChunks.shift(); spMs -= c.length / sr * 1000; }
      if (r !== 'end' && r !== 'max') return;
      const heard = speakVad.heard;
      const audio = concat(spChunks);
      const tail = r === 'max' ? lastMs(spChunks, SPEAK_OVERLAP_MS, sr) : [];
      resetSpeaking();
      for (const c of tail) { spChunks.push(c); spMs += c.length / sr * 1000; }   // a window cut mid-"Jarvis" is seen whole next time
      if (heard) dispatch({ type: 'windowEnd', turn, audio, rate: sr, cut: r === 'max' });   // the window closed while sound went on: the phrase may be split
    },
    windowEnd({ audio, rate: sr, cut, turn: my }) {
      transcribeWithin(audio, sr, STT_WAKE_TIMEOUT_MS, new AbortController()).then(async t => {
        const said = String(t || '').trim();
        // JARVIS's own voice is mixed into this audio, so the bar is a little lower than for the idle wake
        const judge = !!speaker && [...said.matchAll(WAKE_ANY)].length > 0;
        const at = epoch;
        const r = judge ? await verify(audio, sr, { lenient: true }) : undefined;
        dispatch({ type: 'windowResult', turn: my, epoch: judge ? at : undefined, said, cut, judge, r });
      }, err => dispatch({ type: 'windowFail', turn: my, err }));
    },
    windowResult({ said, cut, judge, r }) {
      let v = convo ?? 'owner';
      if (judge) {
        const j = applyVerdict(r, { lenient: true });
        if (j.ignored) return PLAY;
        v = j.verdict;
      }
      return bargeIn(said, cut, v);
    },
    windowFail({ err }) { if (err.timedOut) logHung('Interrupt listening', err); },
    softEnded({ rest, v, turn: my }) {
      op = null; current = null;
      lastSend.then(() => dispatch({ type: 'softSettled', turn: my, rest, v }));   // let the stopped reply settle before the next turn
    },
    softSettled({ rest, v, turn: my }) {
      if (!rest) { doListen(false); return UP; }
      return beginTurn(rest, my, v);
    },
  };
  machine = createMachine({
    initial: IDLE_LEAF.off, actions, isStale: stale,
    resolve: s => (s === 'Idle' ? IDLE_LEAF[wakeKind] : s),
    onEnter, log: text => bus.emit('log', { level: 'debug', text }),
  });

  // Reopen the capture (audio kept) for up to continuationMs. New speech → the whole audio is transcribed
  // again when it ends; none → the transcript we already have is used, without running Whisper again.
  function extend(parts, partsMs, text) {
    ext++; held = text;
    const late = during || []; during = null;
    chunks = parts; chunkMs = partsMs;
    vad.reset(); vad.setGain(1);
    const my = turn;
    clearTimer(contTimer);
    contTimer = setTimer(() => dispatch({ type: 'contTimeout', turn: my, parts }), continuationMs);
    for (const c of late) feed(c, rate);          // queued behind this transition, so they land in ContinuationWait
  }

  // Start or stop the wake word engine to match config.wakeEnabled.
  function applyWake() {
    const want = !!getConfig().wakeEnabled;
    const engine = pick('wake');
    if (wakeOn && (!want || wakeOn !== engine)) { try { wakeOn.stop?.(); } catch { /* ignore */ } wakeOn = null; }
    if (want && engine?.kind === 'listen' && !wakeOn) {   // Whisper wake: our own mic, handled by idleFrame
      wakeOn = engine; idleVad.reset(); idleChunks = []; idleMs = 0;
    } else if (want && engine && !wakeOn) {
      try {
        // while speaking, our own TTS can say "Jarvis": interrupts are the speaking detector's job (wakeWord is dropped unless idle)
        engine.start(() => { dispatch({ type: 'wakeWord' }); });
        wakeOn = engine;
      } catch (err) { logOnce('Wake word', err); }
    }
    dispatch({ type: 'wakeConfig' });
  }

  // Proactive speech (timers): only when idle, through the normal speaking path so "Jarvis, stop"
  // and Esc cut it like any reply. → true only when it was spoken to the end.
  async function announce(text) {
    if (!String(text || '').trim() || !dispatch({ type: 'announce' })) return false;
    return speak(String(text), turn);
  }

  return {
    listen: () => { dispatch({ type: 'listen', hotkey: true }); },
    feed, applyWake, announce,
    cancel: () => { dispatch({ type: 'cancel' }); },
    get speaking() { return top(state()) === 'Speaking'; },
    get active() { return !inIdle(); },
    get mode() { return legacyMode(state()); },
    get state() { return state(); },   // the statechart leaf, e.g. 'Speaking.Playing' (read-only; tests and diagnostics)
    stats: () => ({ captureMs: Math.round(chunkMs), pendingMs: during ? Math.round(duringMs) : 0, capMs: MAX_BUFFER_MS, ...machine.stats() }),
  };
}

module.exports = { createVoiceController, SPEAKING_GAIN, STOP_WORDS, WAKE_PREFIX };
