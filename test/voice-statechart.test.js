const test = require('node:test');
const { beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { createBus: createRawBus } = require('../src/core/bus');
const { createPresence } = require('../src/core/presence');
const { createVoiceController } = require('../src/core/voice/controller');
const { STATES, EVENTS, createMachine, voiceMode, legacyMode, top } = require('../src/core/voice/statechart');
const { DEFAULTS } = require('../src/core/config');
const { SR, noise, tone } = require('./helpers/pcm');
const { createFakeClock } = require('./helpers/fake-clock');

let clock = createFakeClock();
beforeEach(() => { clock = createFakeClock(); });

// ---- the transition table, pair by pair ----
// Written out here on purpose, apart from the table: a change to the table must change this list too.
// value: array = allowed targets ('=' stay, 'Idle' = the wanted Idle leaf); null = internal; 'drop' = expected and silent; missing = dropped, logged once.
const UP = 'Capturing.UserSpeech', WAIT = 'Capturing.ContinuationWait', PLAY = 'Speaking.Playing', WINDOW = 'Speaking.BargeInWindow', CHECK = 'Idle.WakeCheck';
const EXPECT = {};
const set = (states, o) => { for (const s of states) EXPECT[s] = { ...(EXPECT[s] || {}), ...o }; };
const IDLE = ['Idle.Off', 'Idle.WakeRing', 'Idle.WakeListen', CHECK], CAP = [UP, WAIT], SPK = [PLAY, WINDOW];
set(STATES, { frame: 'drop', wakeWord: 'drop', announce: 'drop', contTimeout: 'drop', wakeConfig: null });
set(IDLE, { listen: [UP], wakeWord: [UP], wakeConfig: ['Idle', '='], cancel: null, announce: null, speakBegin: [PLAY], speakFail: ['Idle'] });
set(['Idle.WakeRing'], { frame: null });
set(['Idle.WakeListen'], { frame: null, idleUtterance: [CHECK] });
set([CHECK], { frame: null, idleUtterance: 'drop', cancel: ['Idle'], wakeStt: ['=', 'Idle'], wakeMiss: ['Idle'], wakeJudged: ['Idle', 'AwaitingTurn', UP] });
set(CAP, { listen: [UP], cancel: ['Idle'], frame: null, captureEnd: ['Transcribing', 'Idle'] });
set([WAIT], { speechStart: [UP], contTimeout: ['Judging'] });
set(['Transcribing'], { listen: [UP], cancel: ['Idle'], frame: null, sttDone: ['Judging', WAIT, 'Idle'], sttFail: ['Idle'] });
set(['Judging'], { listen: [UP], cancel: ['Idle'], judged: ['AwaitingTurn', 'Idle', UP] });
set(['AwaitingTurn'], { listen: [UP], cancel: ['Idle'], token: ['=', PLAY], settled: ['=', 'Idle', UP], sendDone: ['=', 'Idle', PLAY], sendFail: ['Idle'], speakBegin: [PLAY], speakFail: ['Idle'] });
set(SPK, { listen: [UP], cancel: ['Idle'], frame: null, token: null, sendDone: ['=', 'Idle'], sendFail: ['Idle'], speakDone: ['Idle'], softEnded: null, softSettled: ['AwaitingTurn', UP, 'Idle'] });
set([PLAY], { windowEnd: [WINDOW] });
set([WINDOW], { windowEnd: 'drop', windowResult: [PLAY, 'Idle', 'AwaitingTurn', UP], windowFail: [PLAY] });

const WANTED_IDLE = 'Idle.WakeListen';
function machineAt(initial, forced, enters = []) {
  const actions = new Proxy({}, { get: () => () => forced });
  const logs = [];
  const m = createMachine({ initial, actions, resolve: s => (s === 'Idle' ? WANTED_IDLE : s), onEnter: (...a) => enters.push(a), log: t => logs.push(t) });
  return { m, logs };
}

test('table: every (state, event) pair is allowed with each target tested, internal, or dropped', () => {
  assert.equal(STATES.length * EVENTS.length, 11 * 28);
  let allowed = 0, dropped = 0;
  for (const state of STATES) {
    for (const type of EVENTS) {
      const want = EXPECT[state][type];
      const tag = `${state} / ${type}`;
      if (want === undefined || want === 'drop') {
        const { m, logs } = machineAt(state, undefined);
        assert.equal(m.dispatch({ type }), false, tag);
        assert.equal(m.state, state, tag);
        assert.equal(logs.length, want === undefined ? 1 : 0, `${tag}: only an event with no entry is logged`);
        dropped++;
      } else if (want === null) {
        const { m } = machineAt(state, undefined);
        assert.equal(m.dispatch({ type }), true, tag);
        assert.equal(m.state, state, `${tag}: internal`);
        assert.throws(() => machineAt(state, 'Judging').m.dispatch({ type }), /internal/, tag);
        allowed++;
      } else {
        for (const to of want) {
          const { m } = machineAt(state, to);
          assert.equal(m.dispatch({ type }), true, `${tag} -> ${to}`);
          assert.equal(m.state, to === '=' ? state : to === 'Idle' ? WANTED_IDLE : to, `${tag} -> ${to}`);
          allowed++;
        }
        const bad = STATES.find(s => !want.includes(s) && s !== state);
        assert.throws(() => machineAt(state, bad).m.dispatch({ type }), /may not go to/, `${tag} -> ${bad}`);
      }
    }
  }
  assert.ok(allowed > 100 && dropped > 100, `${allowed} allowed targets, ${dropped} dropped pairs`);
});

test('table: only a move between top-level states, or a reenter entry, counts as entering a state', () => {
  const enters = [];
  const { m } = machineAt(UP, UP, enters);
  m.dispatch({ type: 'listen' });                       // Capturing -> Capturing: listen again
  const { m: m2 } = machineAt(WAIT, UP, enters);
  m2.dispatch({ type: 'speechStart' });                 // inside Capturing
  const { m: m3 } = machineAt('Idle.WakeListen', undefined, enters);
  m3.dispatch({ type: 'speakFail' });                   // Idle -> Idle after a failed announcement
  assert.deepEqual(enters.map(([, , info]) => info.reenter), [true, false, true]);
});

test('modes: voice.mode and the public mode both come from the state, in one place', () => {
  const emitted = { 'Idle.Off': 'idle', 'Idle.WakeRing': 'idle', 'Idle.WakeListen': 'idle', 'Idle.WakeCheck': 'idle', [UP]: 'listening', [WAIT]: 'listening', Transcribing: null, Judging: null, AwaitingTurn: null, [PLAY]: 'speaking', [WINDOW]: 'speaking' };
  for (const s of STATES) {
    assert.equal(voiceMode(s), emitted[s], s);
    assert.equal(legacyMode(s), emitted[s] ?? 'working', s);
  }
  assert.deepEqual([...new Set(STATES.map(top))], ['Idle', 'Capturing', 'Transcribing', 'Judging', 'AwaitingTurn', 'Speaking']);
});

test('dispatcher: an unexpected event is counted and logged once, then at each power of ten; silent drops only counted', () => {
  const { m, logs } = machineAt('Judging', undefined);
  for (let i = 0; i < 120; i++) m.dispatch({ type: 'sttDone' });
  assert.equal(logs.length, 3, 'at 1, 10 and 100');
  assert.match(logs[0], /dropped "sttDone" in Judging$/);
  assert.match(logs[2], /\(100 times\)/);
  for (let i = 0; i < 500; i++) m.dispatch({ type: 'frame' });
  assert.equal(logs.length, 3);
  assert.deepEqual(m.stats(), { stale: 0, dropped: 620, drops: { 'Judging sttDone': 120, 'Judging frame': 500 } });
});

test('dispatcher: a stale event is dropped before the table is read; an event sent from an action runs after it', () => {
  const turn = 1;
  const seen = [];
  let m;
  const actions = {
    cancel() { seen.push('cancel'); m.dispatch({ type: 'listen', turn: 1 }); seen.push('cancel done'); },
    listen() { seen.push('listen'); },
  };
  m = createMachine({ initial: UP, actions, isStale: ev => ev.turn !== undefined && ev.turn !== turn });
  assert.equal(m.dispatch({ type: 'cancel', turn: 0 }), false);
  assert.deepEqual(seen, []);
  m.dispatch({ type: 'cancel', turn: 1 });
  assert.deepEqual(seen, ['cancel', 'cancel done', 'listen'], 'run to completion');
  assert.equal(m.stats().stale, 1);
});

// ---- the controller on the statechart ----
const states = evs => evs.filter(e => e.type === 'voice.mode').map(e => e.mode);
const bursts = (vc, ms = 600) => { for (const f of [...noise(300), ...tone(ms), ...noise(900)]) vc.feed(f, SR); };
const feedAll = (vc, frames) => { for (const f of frames) vc.feed(f, SR); };

function manual() {   // a promise the test settles
  let resolve, reject;
  const p = new Promise((a, b) => { resolve = a; reject = b; });
  return { p, resolve, reject };
}
function fakeTts() {
  const tts = { spoken: [], aborted: 0, finish: null };
  tts.speak = (text, { signal }) => {
    tts.spoken.push(text);
    let resolve;
    const done = new Promise(r => { resolve = r; });
    tts.finish = () => resolve();
    signal?.addEventListener('abort', () => { tts.aborted++; resolve(); }, { once: true });
    return { done };
  };
  return tts;
}
function rig({ stt, orchestrator, tts = fakeTts(), cfg = {}, wake = null, extra = {} } = {}) {
  const bus = createRawBus();
  createPresence({ bus });
  const events = [];
  bus.on('*', e => events.push(e));
  const sends = [];
  orchestrator = orchestrator || { busy: false, stop() {}, async send(id, text) { sends.push(text); return { reply: 'Okay.', stopped: false, sessionId: 's' }; } };
  const vc = createVoiceController({
    bus, orchestrator, engines: { stt, tts, wake }, getConfig: () => ({ ...DEFAULTS, ...cfg }), getSessionId: () => 's',
    ...clock.opts(), ...extra,
  });
  return { bus, events, vc, tts, sends, orchestrator };
}
const sttOf = (...texts) => { const q = [...texts]; return { async transcribe() { return q.shift() ?? ''; } }; };

test('stale: a transcript that arrives after cancel() is dropped; nothing is sent, nothing is emitted', async () => {
  const d = manual();
  const r = rig({ stt: { transcribe: () => d.p } });
  r.vc.listen();
  bursts(r.vc);
  assert.equal(r.vc.state, 'Transcribing');
  r.vc.cancel();
  assert.equal(r.vc.state, 'Idle.Off');
  d.resolve('what time is it');
  await clock.advance(10);
  assert.deepEqual(r.sends, []);
  assert.equal(r.vc.state, 'Idle.Off');
  assert.deepEqual(states(r.events), ['listening', 'idle']);
  assert.equal(r.vc.stats().stale, 1);
});

test('stale: a reply that finishes after the user pressed the hotkey again is ignored, and so is its speech', async () => {
  const d = manual();
  const r = rig({ stt: sttOf('what time is it'), orchestrator: { busy: true, stopped: 0, stop() { this.stopped++; }, send: () => d.p } });
  r.vc.listen();
  bursts(r.vc);
  await clock.advance(10);
  assert.equal(r.vc.state, 'AwaitingTurn');
  const before = r.orchestrator.stopped;
  r.vc.listen();                                             // talking over the reply ends it
  assert.equal(r.vc.state, UP);
  assert.equal(r.orchestrator.stopped, before + 1);
  d.resolve({ reply: 'It is noon.', stopped: false, sessionId: 's' });
  await clock.advance(10);
  assert.deepEqual(r.tts.spoken, []);
  assert.equal(r.vc.state, UP);
  assert.equal(r.vc.stats().stale, 1);
});

test('stale: a failed reply from an ended turn does not speak a failure line or change the state', async () => {
  const d = manual();
  const r = rig({ stt: sttOf('what time is it'), orchestrator: { busy: false, stop() {}, send: () => d.p } });
  r.vc.listen();
  bursts(r.vc);
  await clock.advance(10);
  r.vc.cancel();
  d.reject(new Error('boom'));
  await clock.advance(10);
  assert.deepEqual(r.tts.spoken, []);
  assert.equal(r.vc.state, 'Idle.Off');
});

test('statechart: a turn walks Capturing, Transcribing, AwaitingTurn, Speaking, Idle, and voice.mode only moves at the ends', async () => {
  const trail = [];
  const d = manual();
  const r = rig({ stt: sttOf('what time is it'), orchestrator: { busy: false, stop() {}, send: () => d.p } });
  const mark = () => { const s = r.vc.state; if (trail.at(-1) !== s) trail.push(s); };
  r.vc.listen(); mark();
  for (const f of [...noise(300), ...tone(600)]) r.vc.feed(f, SR);
  for (const f of noise(900)) { r.vc.feed(f, SR); mark(); }
  await clock.advance(10); mark();
  d.resolve({ reply: 'It is noon.', stopped: false, sessionId: 's' });
  await clock.advance(10); mark();
  r.tts.finish();
  await clock.advance(10); mark();
  assert.deepEqual(trail, ['Capturing.UserSpeech', 'Transcribing', 'AwaitingTurn', 'Speaking.Playing', 'Idle.Off']);
  assert.deepEqual(states(r.events), ['listening', 'speaking', 'idle']);
});

test('statechart: mic frames in AwaitingTurn are dropped silently (counted, not logged)', async () => {
  const d = manual();
  const r = rig({ stt: sttOf('what time is it'), orchestrator: { busy: false, stop() {}, send: () => d.p } });
  r.vc.listen();
  bursts(r.vc);
  await clock.advance(10);
  assert.equal(r.vc.state, 'AwaitingTurn');
  feedAll(r.vc, noise(200));
  assert.equal(r.vc.stats().drops['AwaitingTurn frame'], 10);
  assert.equal(r.events.filter(e => e.type === 'log').length, 0);
  r.vc.cancel();
});

test('statechart: a wake word from the engine while busy is dropped; the hotkey listens from any state; cancel returns to the wake setting', async () => {
  let onWake;
  const wake = { id: 'w', start(fn) { onWake = fn; }, stop() {} };
  const r = rig({ stt: sttOf('what time is it'), cfg: { wakeEnabled: true }, wake, orchestrator: { busy: false, stop() {}, send: () => new Promise(() => {}) } });
  r.vc.applyWake();
  assert.equal(r.vc.state, 'Idle.WakeRing');
  r.vc.listen();
  onWake();
  assert.equal(r.vc.stats().drops['Capturing.UserSpeech wakeWord'], 1);
  assert.equal(r.vc.state, UP);
  bursts(r.vc);
  await clock.advance(10);
  assert.equal(r.vc.state, 'AwaitingTurn');
  r.vc.listen();
  assert.equal(r.vc.state, UP);
  r.vc.cancel();
  assert.equal(r.vc.state, 'Idle.WakeRing', 'Idle resolves to the wake setting');
  r.vc.cancel();
  assert.equal(r.vc.state, 'Idle.WakeRing', 'cancel while idle changes nothing');
});

// ---- continuation guard on the fake clock ----
function guard(texts, continuationMs = 1500) {
  return rig({ stt: sttOf(...texts), cfg: { continuationGuard: true }, extra: { continuationMs } });
}

test('continuation: the first transcript is sent exactly continuationMs after the capture reopened (fake clock)', async () => {
  const g = guard(['Remind me to call my.'], 1500);
  g.vc.listen();
  feedAll(g.vc, noise(300)); bursts(g.vc, 600);
  await clock.advance(0);
  assert.equal(g.vc.state, WAIT);
  assert.equal(g.vc.mode, 'listening');
  assert.equal(clock.pending(), 1);
  await clock.advance(1499);
  assert.equal(g.vc.state, WAIT);
  assert.deepEqual(g.sends, []);
  await clock.advance(1);
  assert.deepEqual(g.sends, ['Remind me to call my.']);
  assert.equal(g.vc.state, 'Speaking.Playing');
  assert.deepEqual(states(g.events), ['listening', 'listening', 'speaking']);
});

test('continuation: speech that starts inside the wait moves to UserSpeech, and the timer that fires anyway is dropped', async () => {
  const g = guard(['Remind me to call my.', 'Remind me to call my mom.'], 1500);
  g.vc.listen();
  feedAll(g.vc, noise(300)); bursts(g.vc, 600);
  await clock.advance(0);
  assert.equal(g.vc.state, WAIT);
  await clock.advance(1000);
  feedAll(g.vc, tone(200));                                   // the user goes on
  assert.equal(g.vc.state, UP);
  await clock.advance(600);                                   // the old timer fires inside the new speech
  assert.equal(g.vc.state, UP);
  assert.deepEqual(g.sends, []);
  assert.equal(g.vc.stats().drops['Capturing.UserSpeech contTimeout'], 1);
  feedAll(g.vc, noise(900));                                  // the speech ends: the whole audio is transcribed again
  await clock.advance(10);
  assert.deepEqual(g.sends, ['Remind me to call my mom.']);
});

test('continuation: cancel() in the wait stops the timer; nothing is sent later', async () => {
  const g = guard(['open Steam because']);
  g.vc.listen();
  feedAll(g.vc, noise(300)); bursts(g.vc, 600);
  await clock.advance(0);
  assert.equal(g.vc.state, WAIT);
  g.vc.cancel();
  assert.equal(clock.pending(), 0, 'the timer was cleared');
  await clock.advance(5000);
  assert.deepEqual(g.sends, []);
  assert.equal(g.vc.state, 'Idle.Off');
});

// ---- timeouts on the fake clock ----
test('stt timeout: a transcription that never answers ends the turn at exactly 60 s and aborts the call', async () => {
  let signal;
  const r = rig({ tts: null, stt: { transcribe: (pcm, rate, sig) => { signal = sig; return new Promise(() => {}); } } });
  r.vc.listen();
  bursts(r.vc);
  await clock.advance(59999);
  assert.equal(r.vc.state, 'Transcribing');
  await clock.advance(1);
  assert.equal(r.vc.state, 'Idle.Off');
  assert.equal(signal.aborted, true);
  assert.deepEqual(r.events.filter(e => e.type === 'log' && e.level === 'warn').map(e => e.text), ['Speech-to-text failed: timed out after 60 s. Using text only.']);
});

test('wake check: a hung wake transcription frees the listener at exactly 30 s; a second utterance meanwhile is dropped', async () => {
  let calls = 0;
  const stt = { transcribe: () => (++calls === 1 ? new Promise(() => {}) : Promise.resolve('Jarvis')) };
  const r = rig({ stt, cfg: { wakeEnabled: true }, wake: { id: 'w', kind: 'listen' } });
  r.vc.applyWake();
  assert.equal(r.vc.state, 'Idle.WakeListen');
  feedAll(r.vc, [...noise(300), ...tone(800), ...noise(1200)]);
  await clock.advance(0);
  assert.equal(r.vc.state, CHECK);
  assert.equal(r.vc.active, false, 'a wake check does not count as active');
  feedAll(r.vc, [...noise(300), ...tone(800), ...noise(1200)]);
  assert.equal(calls, 1);
  assert.equal(r.vc.stats().drops[`${CHECK} idleUtterance`], 1);
  await clock.advance(29999);
  assert.equal(r.vc.state, CHECK);
  await clock.advance(1);
  assert.equal(r.vc.state, 'Idle.WakeListen');
  assert.equal(r.events.filter(e => e.type === 'log' && e.level === 'warn').length, 1);
  feedAll(r.vc, [...noise(300), ...tone(800), ...noise(1200)]);
  await clock.advance(0);
  assert.equal(calls, 2);
  assert.equal(r.vc.state, UP, 'just "Jarvis": listening for the command');
});

test('wake check: cancel() while a wake transcription is pending returns to listening for the wake word', async () => {
  const d = manual();
  const r = rig({ stt: { transcribe: () => d.p }, cfg: { wakeEnabled: true }, wake: { id: 'w', kind: 'listen' } });
  r.vc.applyWake();
  feedAll(r.vc, [...noise(300), ...tone(800), ...noise(1200)]);
  await clock.advance(0);
  assert.equal(r.vc.state, CHECK);
  r.vc.cancel();
  assert.equal(r.vc.state, 'Idle.WakeListen');
  d.resolve('Jarvis, what time is it');
  await clock.advance(0);
  assert.deepEqual(r.sends, [], 'the wake result arrived in a state that does not take it');
  assert.equal(r.vc.state, 'Idle.WakeListen');
});

// ---- barge-in ----
function speaking(texts, cfg = {}) {
  const tts = {
    spoken: [], aborted: false, finished: 0,
    createStream({ signal }) {
      let resolve; const done = new Promise(r => { resolve = r; });
      signal?.addEventListener('abort', () => { tts.aborted = true; resolve(); }, { once: true });
      return { push: s => tts.spoken.push(s), end() {}, finishSentence: () => { tts.finished++; clock.setTimer(resolve, 20); return done; }, levels: (async function* () { yield 0.5; })(), done };
    },
  };
  const q = [...texts], gates = [];
  const stt = { async transcribe() { const g = gates.shift(); if (g) await g.p; return q.shift() ?? ''; } };
  const sent = [];
  const orchestrator = { busy: false, stopped: 0, stop() { this.stopped++; }, async send(id, text) { sent.push(text); r.bus.emit('token', { text: 'It is sunny today. Highs near 80.' }); return { reply: 'It is sunny today. Highs near 80.', stopped: false, sessionId: 's' }; } };
  const r = rig({ stt, tts, cfg, orchestrator });
  r.sends = sent; r.gates = gates;
  return r;
}
const talk = vc => feedAll(vc, [...noise(300), ...tone(600, 0.4), ...noise(700)]);

test('barge-in: speech enters BargeInWindow while its transcript is pending; "Jarvis stop" ends in Idle; a second window meanwhile is dropped', async () => {
  const r = speaking(['what is the weather', 'Jarvis stop']);
  r.vc.listen();
  bursts(r.vc);
  await clock.advance(10);
  assert.equal(r.vc.state, PLAY);
  const gate = manual();
  r.gates.push(gate);
  talk(r.vc);
  assert.equal(r.vc.state, WINDOW);
  assert.equal(r.vc.speaking, true);
  talk(r.vc);                                                  // heard again before the first is answered
  assert.equal(r.vc.stats().drops[`${WINDOW} windowEnd`], 1);
  gate.resolve();
  await clock.advance(10);
  assert.equal(r.vc.state, 'Idle.Off');
  assert.equal(r.tts.aborted, true);
  assert.deepEqual(states(r.events), ['listening', 'speaking', 'idle']);
});

test('barge-in: speech without "Jarvis" goes back to Playing with no change of voice.mode', async () => {
  const r = speaking(['what is the weather', 'so I told him about the game']);
  r.vc.listen();
  bursts(r.vc);
  await clock.advance(10);
  talk(r.vc);
  await clock.advance(10);
  assert.equal(r.vc.state, PLAY);
  assert.deepEqual(states(r.events), ['listening', 'speaking']);
  assert.equal(r.tts.aborted, false);
});

test('barge-in: "Jarvis, <request>" cuts the speech and the old reply\'s late end does not touch the new turn', async () => {
  const r = speaking(['what is the weather', 'Jarvis, what about tomorrow?']);
  r.vc.listen();
  bursts(r.vc);
  await clock.advance(10);
  talk(r.vc);
  await clock.advance(10);
  assert.deepEqual(r.sends, ['what is the weather', 'what about tomorrow?']);
  assert.equal(r.tts.aborted, true);
  assert.ok(r.vc.stats().stale >= 1, 'the cut reply\'s end came back stale');
  assert.equal(r.vc.state, PLAY, 'the new reply is playing');
});

test('barge-in (sentence mode): a stop heard while the sentence finishes cancels, and the finished-sentence event is stale', async () => {
  const r = speaking(['what is the weather', 'Jarvis, what about tomorrow?', 'Jarvis stop'], { wakeInterrupt: 'sentence' });
  r.vc.listen();
  bursts(r.vc);
  await clock.advance(10);
  talk(r.vc);
  await clock.advance(0);
  assert.equal(r.tts.finished, 1);
  assert.equal(r.vc.state, PLAY, 'still speaking while the sentence ends');
  talk(r.vc);
  await clock.advance(0);
  assert.equal(r.vc.state, 'Idle.Off');
  await clock.advance(100);
  assert.deepEqual(r.sends, ['what is the weather']);
  assert.ok(r.vc.stats().stale >= 1);
});

// ---- the voice.mode contract ----
test('voice.mode: BUSY, a stopped turn, and a TTS that throws keep their emissions', async () => {
  let r = rig({ stt: sttOf('hi'), orchestrator: { busy: false, stop() {}, async send() { throw new Error('BUSY'); } } });
  r.vc.listen(); bursts(r.vc); await clock.advance(20);
  const modes = r.events.filter(e => e.type === 'voice.mode');
  assert.deepEqual(modes.map(e => e.mode), ['listening', 'idle', 'speaking']);   // the spoken "busy" line follows the idle
  assert.match(modes[1].detail, /Busy/);

  r = rig({ stt: sttOf('hi'), orchestrator: { busy: false, stop() {}, async send() { return { reply: '', stopped: true, sessionId: 's' }; } } });
  r.vc.listen(); bursts(r.vc); await clock.advance(20);
  assert.deepEqual(states(r.events), ['listening', 'idle']);

  const bad = { speak() { throw new Error('SAPI gone'); } };
  r = rig({ stt: sttOf('hi'), tts: bad });
  r.vc.listen(); bursts(r.vc); await clock.advance(20);
  assert.deepEqual(states(r.events), ['listening', 'idle']);
  assert.equal(r.vc.state, 'Idle.Off');
});
