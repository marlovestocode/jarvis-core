'use strict';
// Voice statechart (blueprint S4): the states, the one transition table, and the dispatcher.
//
//   Idle (Off | WakeRing | WakeListen | WakeCheck)   no turn; the wake word may be listened for
//   Capturing (UserSpeech | ContinuationWait)        the mic is open ("listening")
//   Transcribing   speech-to-text of the capture     Judging  speaker check
//   AwaitingTurn   the orchestrator is writing the reply
//   Speaking (Playing | BargeInWindow)               reply audio; BargeInWindow = a heard window is being checked for "Jarvis"
//
// Added to the blueprint list, because the code needs them: Idle.Off (no wake word on: mic frames are dropped) and
// Idle.WakeCheck (one wake-word transcription in flight; it replaces the old `idleBusy` flag, as BargeInWindow replaces `spBusy`).
//
// The table is data: state → event → { to, act, reenter }.
//   to      allowed targets, first = default; '=' = stay; 'Idle' = whichever Idle leaf the wake word setting wants;
//           null = internal (no state change, nothing emitted)
//   act     name of the controller action; it may pick another allowed target (return it, or { to, detail, keep, after })
//   reenter a self transition still counts as entering the state (listen again, idle after a failed speech)
//   drop    expected and silent (high-rate or routine: mic frames, a wake from the engine while busy)
// A state looks its entry up on itself, then its parent ('Capturing'), then '*'. No entry = dropped, counted, logged once.
// Async results are events carrying the turn / epoch they started in; dispatch() drops a stale one before the table is read.

const IDLE_LEAVES = ['Idle.Off', 'Idle.WakeRing', 'Idle.WakeListen'];
const STATES = [
  'Idle.Off', 'Idle.WakeRing', 'Idle.WakeListen', 'Idle.WakeCheck',
  'Capturing.UserSpeech', 'Capturing.ContinuationWait',
  'Transcribing', 'Judging', 'AwaitingTurn',
  'Speaking.Playing', 'Speaking.BargeInWindow',
];
const EVENTS = [
  'listen', 'wakeWord', 'wakeConfig', 'cancel', 'announce', 'frame',
  'speechStart', 'captureEnd', 'sttDone', 'sttFail', 'contTimeout', 'judged',
  'idleUtterance', 'wakeStt', 'wakeMiss', 'wakeJudged',
  'windowEnd', 'windowResult', 'windowFail', 'softEnded', 'softSettled', 'settled',
  'token', 'sendDone', 'sendFail', 'speakBegin', 'speakFail', 'speakDone',
];

const DROP = { drop: true };
const t = (to, act, extra) => ({ to: to === null ? null : [].concat(to), act, ...extra });
const UP = 'Capturing.UserSpeech', WAIT = 'Capturing.ContinuationWait', CHECK = 'Idle.WakeCheck';
const PLAY = 'Speaking.Playing', WINDOW = 'Speaking.BargeInWindow';

const TABLE = {
  '*': {
    frame: DROP, wakeWord: DROP, announce: DROP, contTimeout: DROP,
    wakeConfig: t(null, 'wakeConfig'),
  },
  Idle: {
    listen: t(UP, 'listen'),
    wakeWord: t(UP, 'wakeWord'),
    wakeConfig: t(['Idle', '='], 'wakeConfig'),
    cancel: t(null, 'cancelIdle'),
    announce: t(null, 'announce'),
    speakBegin: t(PLAY, 'speakBegin'),
    speakFail: t('Idle', 'speakFail', { reenter: true }),
  },
  'Idle.Off': { frame: DROP },
  'Idle.WakeRing': { frame: t(null, 'ringFrame') },
  'Idle.WakeListen': {
    frame: t(null, 'idleFrame'),
    idleUtterance: t(CHECK, 'idleUtterance'),
  },
  [CHECK]: {
    frame: t(null, 'idleFrame'),
    idleUtterance: DROP,
    cancel: t('Idle', 'cancelIdle'),
    wakeStt: t(['=', 'Idle'], 'wakeStt'),
    wakeMiss: t('Idle', 'wakeMiss'),
    wakeJudged: t(['Idle', 'AwaitingTurn', UP], 'wakeJudged'),
  },
  Capturing: {
    listen: t(UP, 'listen', { reenter: true }),
    cancel: t('Idle', 'cancel'),
    frame: t(null, 'captureFrame'),
    captureEnd: t(['Transcribing', 'Idle'], 'captureEnd'),
  },
  [UP]: {},
  [WAIT]: {
    speechStart: t(UP, 'noop'),
    contTimeout: t('Judging', 'contTimeout'),
  },
  Transcribing: {
    listen: t(UP, 'listen'),
    cancel: t('Idle', 'cancel'),
    frame: t(null, 'duringFrame'),
    sttDone: t(['Judging', WAIT, 'Idle'], 'sttDone'),
    sttFail: t('Idle', 'sttFail'),
  },
  Judging: {
    listen: t(UP, 'listen'),
    cancel: t('Idle', 'cancel'),
    judged: t(['AwaitingTurn', 'Idle', UP], 'judged'),
  },
  AwaitingTurn: {
    listen: t(UP, 'listen'),
    cancel: t('Idle', 'cancel'),
    token: t(['=', PLAY], 'token'),
    settled: t(['=', 'Idle', UP], 'settled'),
    sendDone: t(['=', 'Idle', PLAY], 'sendDone'),
    sendFail: t('Idle', 'sendFail'),
    speakBegin: t(PLAY, 'speakBegin'),
    speakFail: t('Idle', 'speakFail'),
  },
  Speaking: {
    listen: t(UP, 'listen'),
    cancel: t('Idle', 'cancel'),
    frame: t(null, 'speakingFrame'),
    token: t(null, 'token'),
    sendDone: t(['=', 'Idle'], 'sendDone'),
    sendFail: t('Idle', 'sendFail'),
    speakDone: t('Idle', 'speakDone'),
    softEnded: t(null, 'softEnded'),
    softSettled: t(['AwaitingTurn', UP, 'Idle'], 'softSettled'),
  },
  [PLAY]: { windowEnd: t(WINDOW, 'windowEnd') },
  [WINDOW]: {
    windowEnd: DROP,
    windowResult: t([PLAY, 'Idle', 'AwaitingTurn', UP], 'windowResult'),
    windowFail: t(PLAY, 'windowFail'),
  },
};

const top = state => state.split('.')[0];

// the entry that applies to `state` for `type`, or undefined
function lookup(state, type) {
  for (const key of [state, top(state), '*']) {
    const e = TABLE[key]?.[type];
    if (e) return e;
  }
  return undefined;
}

// voice.mode derived from the state (presence turns it into the orb; main.js toggles the mic on it).
// null: Transcribing / Judging / AwaitingTurn emit nothing; the last emitted mode still stands (the orchestrator's turn.phase shows "thinking").
const EMITS = { Idle: 'idle', Capturing: 'listening', Speaking: 'speaking' };
const voiceMode = state => EMITS[top(state)] ?? null;
// the controller's public `mode`: the emitted mode, or 'working' for the three states between
const legacyMode = state => EMITS[top(state)] ?? 'working';

// Dispatcher: run-to-completion (an event sent from an action is queued behind the current one).
//   actions   name → (event, from) => undefined | target | { to, detail, keep, after }
//   isStale   (event) => bool: an async result from a turn / epoch that has ended
//   resolve   'Idle' → the Idle leaf now wanted
//   onEnter   (next, prev, { detail, keep, reenter }) after the state is set; `after` hooks run when it returns
//   log       text => void, for the first drop of a (state, event) pair and then each power of ten
function createMachine({ initial, actions, isStale = () => false, resolve = s => s, onEnter = () => {}, log = () => {} }) {
  let state = initial;
  let running = false;
  const queue = [];
  const drops = new Map();
  let stale = 0;

  function drop(type, quiet) {
    const key = `${state} ${type}`;
    const n = (drops.get(key) || 0) + 1;
    drops.set(key, n);
    if (!quiet && Math.log10(n) % 1 === 0) log(`voice: dropped "${type}" in ${state}${n > 1 ? ` (${n} times)` : ''}`);
  }

  function step(ev) {
    if (isStale(ev)) { stale++; return false; }
    const e = lookup(state, ev.type);
    if (!e || e.drop) { drop(ev.type, !!e); return false; }
    const from = state;
    const res = e.act && actions[e.act] ? actions[e.act](ev, from) : undefined;
    const r = typeof res === 'string' ? { to: res } : res || {};
    if (e.to === null) {
      if (r.to !== undefined) throw new Error(`voice: "${ev.type}" in ${from} is internal but chose ${r.to}`);
    } else {
      const want = r.to ?? e.to[0];
      if (!e.to.includes(want) && !(want === from && e.to.includes('='))) throw new Error(`voice: "${ev.type}" in ${from} may not go to ${want}`);
      const next = resolve(want === '=' ? from : want);
      state = next;
      onEnter(next, from, { detail: r.detail, keep: !!r.keep, reenter: !!e.reenter });
    }
    if (r.after) r.after();
    return true;
  }

  function dispatch(ev) {
    if (running) { queue.push(ev); return true; }
    running = true;
    let ok = false;
    try {
      ok = step(ev);
      while (queue.length) step(queue.shift());
    } finally { running = false; queue.length = 0; }
    return ok;
  }

  return {
    dispatch,
    get state() { return state; },
    stats: () => ({ stale, dropped: [...drops.values()].reduce((a, b) => a + b, 0), drops: Object.fromEntries(drops) }),
  };
}

module.exports = { STATES, EVENTS, IDLE_LEAVES, TABLE, lookup, top, voiceMode, legacyMode, createMachine };
