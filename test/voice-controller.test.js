const test = require('node:test');
const { beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { createBus: createRawBus } = require('../src/core/bus');
const { createPresence } = require('../src/core/presence');
const { createVoiceController } = require('../src/core/voice/controller');
const { createEngineRegistries } = require('../src/core/voice/engines');
const { DEFAULTS } = require('../src/core/config');
const { SR, noise, tone } = require('./helpers/pcm');
const { createFakeClock } = require('./helpers/fake-clock');

// every wait below is fake time: the controller's timers and the test doubles' sleeps run on one clock, nothing is real-time
let clock = createFakeClock();
beforeEach(() => { clock = createFakeClock(); });
const clk = () => clock.opts();

// the same bus main.js builds: presence is the one writer of the legacy 'state' event these tests read
function createBus() { const bus = createRawBus(); createPresence({ bus }); return bus; }

const tick = (ms = 5) => clock.advance(ms);

function fakeOrchestrator(reply = 'It is noon.', bus) {
  const sends = [];
  return {
    sends,
    busy: false,
    stopped: 0,
    async send(id, text, opts) {
      sends.push({ id, text, opts });
      bus?.emit('turn.phase', { turnId: 's:0', source: 'voice', phase: 'thinking' });
      bus?.emit('turn.phase', { turnId: 's:0', source: 'voice', phase: 'idle' });   // the orchestrator ends its phase for a voice turn too; presence leaves the orb to the controller
      return { reply, stopped: false, sessionId: id || 'new-id' };
    },
    stop() { this.stopped++; },
  };
}

function fakeStt(text = 'what time is it') {
  return { id: 'fake', label: 'Fake STT', calls: [], async status() { return { ready: true }; },
    async transcribe(pcm, sr) { this.calls.push({ samples: pcm.length, sr }); return text; } };
}

// TTS that speaks until its signal aborts or `finish()` is called.
function fakeTts() {
  const tts = {
    id: 'fake', label: 'Fake TTS', spoken: [], aborted: 0, finish: null,
    async status() { return { ready: true }; },
    speak(text, { rate, signal }) {
      tts.spoken.push({ text, rate });
      let resolve;
      const done = new Promise(r => { resolve = r; });
      tts.finish = () => resolve();
      signal?.addEventListener('abort', () => { tts.aborted++; resolve(); }, { once: true });
      async function* levels() { yield 0.7; yield 0.3; }
      return { levels: levels(), done };
    },
  };
  return tts;
}

function setup({ stt = fakeStt(), tts = fakeTts(), reply } = {}) {
  const bus = createBus();
  const events = [];
  bus.on('*', e => events.push(e));
  const orchestrator = fakeOrchestrator(reply, bus);
  const vc = createVoiceController({ ...clk(),
    bus, orchestrator, engines: { stt, tts, wake: null },
    getConfig: () => ({ ...DEFAULTS, voiceRate: 1.5 }), getSessionId: () => 'sess-1',
  });
  return { bus, events, orchestrator, vc, stt, tts };
}
const states = evs => evs.filter(e => e.type === 'state').map(e => e.state);
const feedAll = (vc, frames) => { for (const f of frames) vc.feed(f, SR); };

test('controller: full voice turn calls stt, send(voice), tts', async () => {
  const { events, orchestrator, vc, stt, tts } = setup();
  vc.listen();
  feedAll(vc, [...noise(300), ...tone(1000), ...noise(900)]);
  await tick(20);
  assert.equal(stt.calls.length, 1);
  assert.equal(stt.calls[0].sr, SR);
  assert.ok(stt.calls[0].samples >= SR * 1.9);
  assert.deepEqual(orchestrator.sends.map(s => [s.id, s.text, s.opts.source]), [['sess-1', 'what time is it', 'voice']]);
  assert.deepEqual(tts.spoken, [{ text: 'It is noon.', rate: 1.5 }]);
  assert.equal(vc.speaking, true);
  assert.ok(events.some(e => e.type === 'level' && e.source === 'mic'));
  await tick(5);
  assert.ok(events.some(e => e.type === 'level' && e.source === 'tts' && e.rms === 0.7));
  tts.finish();
  await tick(5);
  assert.deepEqual(states(events), ['listening', 'thinking', 'speaking', 'idle']);
  assert.equal(vc.speaking, false);
});

test('empty transcript → idle, no send', async () => {
  const { events, orchestrator, vc } = setup({ stt: fakeStt('   ') });
  vc.listen();
  feedAll(vc, [...noise(300), ...tone(600), ...noise(900)]);
  await tick(20);
  assert.equal(orchestrator.sends.length, 0);
  assert.equal(states(events).at(-1), 'idle');
});

test('no speech before max capture → idle, no stt', async () => {
  const stt = fakeStt();
  const { events, vc } = setup({ stt });
  vc.listen();
  feedAll(vc, noise(30100));
  await tick(10);
  assert.equal(stt.calls.length, 0);
  assert.equal(states(events).at(-1), 'idle');
});

test('tts throws → reply still in chat, state idle, one log event', async () => {
  const tts = { id: 'bad', label: 'Bad', async status() { return { ready: true }; }, speak() { throw new Error('SAPI gone'); } };
  const { events, orchestrator, vc } = setup({ tts });
  for (let i = 0; i < 2; i++) {
    vc.listen();
    feedAll(vc, [...noise(300), ...tone(600), ...noise(900)]);
    await tick(20);
  }
  assert.equal(orchestrator.sends.length, 2);
  assert.equal(states(events).at(-1), 'idle');
  assert.equal(events.filter(e => e.type === 'log').length, 1);
  assert.equal(vc.speaking, false);
});

test('stt throws → state idle, log once, no send', async () => {
  const stt = { id: 'bad', label: 'Bad', async status() { return { ready: true }; }, async transcribe() { throw new Error('no recognizer'); } };
  const { events, orchestrator, vc, tts } = setup({ stt });
  vc.listen();
  feedAll(vc, [...noise(300), ...tone(600), ...noise(900)]);
  await tick(20);
  tts.finish();   // the spoken "didn't catch that"
  await tick(5);
  assert.equal(orchestrator.sends.length, 0);
  assert.equal(states(events).at(-1), 'idle');
  assert.equal(events.filter(e => e.type === 'log' && e.level === 'warn').length, 1);
});

test('cancel() while speaking stops tts and goes idle; while listening goes idle', async () => {
  const { events, vc, tts } = setup();
  vc.listen();
  feedAll(vc, [...noise(300), ...tone(600), ...noise(900)]);
  await tick(20);
  assert.equal(vc.speaking, true);
  vc.cancel();
  await tick(5);
  assert.equal(tts.aborted, 1);
  assert.equal(vc.speaking, false);
  assert.equal(states(events).at(-1), 'idle');
  vc.listen();
  vc.cancel();
  assert.equal(states(events).at(-1), 'idle');
  assert.equal(vc.active, false);
});

test('wake heard while speaking (TTS saying "Jarvis") does not cut the reply', async () => {
  const bus = createBus();
  const events = [];
  bus.on('*', e => events.push(e));
  let onWake = null;
  const wake = { id: 'w', label: 'W', async status() { return { ready: true }; }, start(fn) { onWake = fn; }, stop() {} };
  const tts = fakeTts();
  const vc = createVoiceController({ ...clk(), bus, orchestrator: fakeOrchestrator('I am Jarvis.', bus), engines: { stt: fakeStt(), tts, wake }, getConfig: () => ({ ...DEFAULTS, wakeEnabled: true }), getSessionId: () => 's' });
  vc.applyWake();
  vc.listen();
  feedAll(vc, [...noise(300), ...tone(600), ...noise(900)]);
  await tick(20);
  assert.equal(vc.speaking, true);
  onWake();
  await tick(5);
  assert.equal(vc.speaking, true);
  assert.equal(tts.aborted, 0);
});

test('spoken command while a text turn is busy is not dropped silently', async () => {
  const { events, orchestrator, vc } = setup();
  orchestrator.send = async () => { throw new Error('BUSY'); };
  vc.listen();
  feedAll(vc, [...noise(300), ...tone(600), ...noise(900)]);
  await tick(20);
  const idle = events.filter(e => e.type === 'state' && e.state === 'idle').at(-1);
  assert.match(idle.detail || '', /busy/i);
  assert.ok(events.some(e => e.type === 'log' && /what time is it/.test(e.text)));
});

test('feed while idle is ignored (no levels)', () => {
  const { events, vc } = setup();
  feedAll(vc, tone(200));
  assert.equal(events.length, 0);
});

test('engine registries ship None fallbacks that are not ready', async () => {
  const r = createEngineRegistries();
  for (const kind of ['stt', 'tts', 'wake']) {
    const none = r[kind].get('none');
    assert.ok(none, kind);
    assert.equal((await none.status()).ready, false);
  }
  await assert.rejects(r.stt.get('none').transcribe(new Int16Array(10), SR));
  assert.throws(() => r.tts.get('none').speak('x', {}));
});

test('wake engine: applyWake starts it when enabled; wake → event + listening', async () => {
  const bus = createBus();
  const events = [];
  bus.on('*', e => events.push(e));
  let onWake = null, stops = 0;
  const wake = { id: 'w', label: 'W', async status() { return { ready: true }; }, start(fn) { onWake = fn; }, stop() { stops++; onWake = null; } };
  let cfg = { ...DEFAULTS, wakeEnabled: true };
  const vc = createVoiceController({ ...clk(), bus, orchestrator: fakeOrchestrator(), engines: { stt: fakeStt(), tts: fakeTts(), wake }, getConfig: () => cfg, getSessionId: () => null });
  vc.applyWake();
  assert.equal(typeof onWake, 'function');
  onWake();
  assert.deepEqual(events.map(e => e.type), ['wake', 'state', 'voice.mode']);   // the derived state reaches '*' before the event it came from
  assert.equal(events[1].state, 'listening');
  assert.equal(events[2].mode, 'listening');
  cfg = { ...cfg, wakeEnabled: false };
  vc.applyWake();
  assert.equal(stops, 1);
});

// ---- streaming speech: speak sentence by sentence while the model is still writing ----
function streamingTts() {
  const t = { id: 'stream', label: 'S', pushes: [], ended: false, aborted: false, async status() { return { ready: true }; } };
  t.createStream = ({ signal }) => {
    let finish;
    const done = new Promise(r => { finish = r; });
    signal?.addEventListener('abort', () => { t.aborted = true; finish(); }, { once: true });
    async function* levels() { yield 0.5; }
    return { push: s => t.pushes.push({ s, at: clock.now() }), end: () => { t.ended = true; clock.setTimer(finish, 20); }, levels: levels(), done };
  };
  t.speak = () => { throw new Error('should stream'); };
  return t;
}
function streamingOrchestrator(bus, parts, gapMs = 15) {
  const o = { busy: false, stops: 0, sends: [], doneAt: 0 };
  o.stop = () => { o.stops++; o.stopped = true; };
  o.send = async (id, text, opts) => {
    o.sends.push(text); o.busy = true; o.stopped = false;
    bus.emit('turn.phase', { turnId: 's:0', source: 'voice', phase: 'thinking' });
    let reply = '';
    for (const p of parts) {
      if (o.stopped) break;
      await clock.sleep(gapMs);
      reply += p; bus.emit('token', { text: p });
    }
    o.busy = false; o.doneAt = clock.now();
    bus.emit('turn.phase', { turnId: 's:0', source: 'voice', phase: 'idle' });
    return { reply, stopped: !!o.stopped, sessionId: 's' };
  };
  return o;
}

test('streaming: first sentence is spoken before the reply finishes; markdown is cleaned', async () => {
  const bus = createBus(); const events = []; bus.on('*', e => events.push(e));
  const tts = streamingTts();
  const orc = streamingOrchestrator(bus, ['The energy is **2.48 eV**.', ' That is green ', 'light.', ' Anything else?']);
  const vc = createVoiceController({ ...clk(), bus, orchestrator: orc, engines: { stt: fakeStt(), tts, wake: null }, getConfig: () => DEFAULTS, getSessionId: () => 's' });
  vc.listen();
  feedAll(vc, [...noise(300), ...tone(600), ...noise(900)]);
  await tick(200);
  // the last two are short and both written by then, so they are read as one phrase group
  assert.deepEqual(tts.pushes.map(p => p.s), ['The energy is 2.48 electron volts.', 'That is green light. Anything else?']);
  assert.ok(tts.pushes[0].at < orc.doneAt, 'speech started before the model finished');
  assert.equal(tts.ended, true);
  const st = states(events);
  assert.ok(st.indexOf('speaking') > st.indexOf('thinking'));
  assert.equal(st.at(-1), 'idle');
  assert.ok(events.some(e => e.type === 'level' && e.source === 'tts'));
});

// ---- wake word with pre-roll: "Jarvis, what time is it" in one breath ----
function wakeSetup(sttText) {
  const bus = createBus(); const events = []; bus.on('*', e => events.push(e));
  let onWake = null;
  const wake = { id: 'w', label: 'W', async status() { return { ready: true }; }, start(fn) { onWake = fn; }, stop() {} };
  const stt = fakeStt(sttText);
  const orchestrator = fakeOrchestrator('It is noon.', bus);
  const vc = createVoiceController({ ...clk(), bus, orchestrator, engines: { stt, tts: fakeTts(), wake }, getConfig: () => ({ ...DEFAULTS, wakeEnabled: true }), getSessionId: () => 's' });
  vc.applyWake();
  return { bus, events, stt, orchestrator, vc, wake: () => onWake() };
}

test('wake: audio from just before the wake is kept, so a run-on command is transcribed whole', async () => {
  const w = wakeSetup('Jarvis, what time is it?');
  // idle: mic frames go to the ring buffer only (no levels, no VAD)
  feedAll(w.vc, [...noise(300), ...tone(1500)]);
  assert.equal(w.events.filter(e => e.type === 'level').length, 0);
  w.wake();
  feedAll(w.vc, noise(900));
  await tick(20);
  assert.ok(w.stt.calls[0].samples >= 16000 * 1.5, `pre-roll included: ${w.stt.calls[0].samples} samples`);
  assert.deepEqual(w.orchestrator.sends.map(s => s.text), ['what time is it?'], 'wake word stripped');
});

test('wake: only "Jarvis" said → keep listening for the command', async () => {
  const w = wakeSetup('Jarvis.');
  feedAll(w.vc, [...noise(300), ...tone(500)]);
  w.wake();
  feedAll(w.vc, noise(900));
  await tick(20);
  assert.equal(w.orchestrator.sends.length, 0);
  assert.equal(w.vc.mode, 'listening');
  assert.equal(states(w.events).at(-1), 'listening');
});

test('wake: ring buffer holds at most ~2.5 s', async () => {
  const w = wakeSetup('Jarvis, hi');
  feedAll(w.vc, [...noise(300), ...tone(6000)]);
  w.wake();
  feedAll(w.vc, noise(900));
  await tick(20);
  assert.ok(w.stt.calls[0].samples <= 16000 * (2.6 + 1.0), `${w.stt.calls[0].samples}`);
});

// ---- wake word heard by Whisper on the user's own mic (engine kind 'listen') ----
function listenWakeSetup(sttTexts) {
  const bus = createBus(); const events = []; bus.on('*', e => events.push(e));
  const queue = [...sttTexts];
  const stt = { id: 'w', label: 'W', calls: [], async status() { return { ready: true }; }, async transcribe(pcm) { this.calls.push(pcm.length); return queue.shift() ?? ''; } };
  const orchestrator = fakeOrchestrator('It is noon.', bus);
  const wake = { id: 'whisper', label: 'Whisper (your mic)', kind: 'listen', async status() { return { ready: true }; } };
  const vc = createVoiceController({ ...clk(), bus, orchestrator, engines: { stt, tts: fakeTts(), wake }, getConfig: () => ({ ...DEFAULTS, wakeEnabled: true }), getSessionId: () => 's' });
  vc.applyWake();
  return { bus, events, stt, orchestrator, vc };
}

test('listen-wake: "Jarvis, what time is it" while idle wakes and runs the command from the same audio', async () => {
  const w = listenWakeSetup(['Jarvis, what time is it?']);
  feedAll(w.vc, [...noise(300), ...tone(1200), ...noise(700)]);
  await tick(30);
  assert.ok(w.events.some(e => e.type === 'wake'));
  assert.deepEqual(w.orchestrator.sends.map(s => s.text), ['what time is it?']);
  assert.equal(w.stt.calls.length, 1, 'one transcription: wake + command together');
});

test('listen-wake: other speech while idle does nothing (no wake, no state change)', async () => {
  const w = listenWakeSetup(['so I told him about the game']);
  feedAll(w.vc, [...noise(300), ...tone(1200), ...noise(700)]);
  await tick(30);
  assert.equal(w.events.filter(e => e.type === 'wake' || e.type === 'state').length, 0);
  assert.equal(w.orchestrator.sends.length, 0);
  assert.equal(w.vc.mode, 'idle');
});

test('listen-wake: just "Jarvis" → chime-worthy wake, then listens for the command', async () => {
  const w = listenWakeSetup(['Jarvis.', 'open the chat']);
  feedAll(w.vc, [...noise(300), ...tone(600), ...noise(700)]);
  await tick(30);
  assert.ok(w.events.some(e => e.type === 'wake'));
  assert.equal(w.vc.mode, 'listening');
  feedAll(w.vc, [...noise(300), ...tone(800), ...noise(900)]);
  await tick(30);
  assert.deepEqual(w.orchestrator.sends.map(s => s.text), ['open the chat']);
});

test('listen-wake: idle detection is off when the wake word is disabled', async () => {
  const w = listenWakeSetup(['Jarvis, hi']);
  w.vc.applyWake.call(null);
  const vc2 = createVoiceController({ ...clk(), bus: w.bus, orchestrator: w.orchestrator, engines: { stt: w.stt, tts: fakeTts(), wake: { id: 'whisper', kind: 'listen' } }, getConfig: () => ({ ...DEFAULTS, wakeEnabled: false }), getSessionId: () => 's' });
  vc2.applyWake();
  feedAll(vc2, [...noise(300), ...tone(1200), ...noise(700)]);
  await tick(30);
  assert.equal(w.stt.calls.length, 0);
});

// ---- speaking safeguards (spec §7a): only "Jarvis" interrupts; sentences finish ----
// stt answers from a queue: first the user's question, then what is heard while JARVIS speaks.
function queueStt(texts) {
  const q = [...texts];
  return { id: 'q', label: 'Q', calls: 0, async status() { return { ready: true }; }, async transcribe() { this.calls++; return q.shift() ?? ''; } };
}
// streaming TTS with finishSentence(): the playing sentence ends 20 ms later, the rest is dropped.
function safeTts() {
  const t = { id: 'safe', label: 'S', pushes: [], aborted: false, finished: 0, async status() { return { ready: true }; } };
  t.createStream = ({ signal }) => {
    let resolve; const done = new Promise(r => { resolve = r; });
    let finishing = false;
    signal?.addEventListener('abort', () => { t.aborted = true; resolve(); }, { once: true });
    async function* levels() { yield 0.5; }
    return {
      push: s => { if (!finishing) t.pushes.push(s); },
      end: () => {},            // keeps "speaking" until finished/aborted so tests can talk over it
      finishSentence: () => { finishing = true; t.finished++; clock.setTimer(resolve, 20); return done; },
      levels: levels(), done,
    };
  };
  t.speak = () => { throw new Error('should stream'); };
  return t;
}
function safeSetup(sttTexts, parts = ['It is sunny today.', ' Highs near 80.', ' Lows near 60.', ' Winds are light.'], gap = 30, cfg = {}) {
  const bus = createBus(); const events = []; bus.on('*', e => events.push(e));
  const tts = safeTts();
  const stt = queueStt(sttTexts);
  const orc = streamingOrchestrator(bus, parts, gap);
  const vc = createVoiceController({ ...clk(), bus, orchestrator: orc, engines: { stt, tts, wake: null }, getConfig: () => ({ ...DEFAULTS, ...cfg }), getSessionId: () => 's' });
  return { bus, events, tts, stt, orc, vc };
}
async function startSpeaking(s) {
  s.vc.listen();
  feedAll(s.vc, [...noise(300), ...tone(600), ...noise(900)]);
  for (let i = 0; i < 40 && !s.vc.speaking; i++) await tick(5);
  assert.equal(s.vc.speaking, true);
}
const talk = (vc, ms = 600) => feedAll(vc, [...noise(300), ...tone(ms, 0.4), ...noise(700)]);

test('speaking: speech without "Jarvis" is ignored — no stop, no transcript turn, reply keeps playing', async () => {
  const s = safeSetup(['what is the weather', 'so I was telling my friend about it']);
  await startSpeaking(s);
  talk(s.vc);
  await tick(30);
  assert.equal(s.stt.calls, 2, 'the speaking detector did transcribe it');
  assert.equal(s.vc.speaking, true);
  assert.equal(s.tts.aborted, false);
  assert.equal(s.tts.finished, 0);
  assert.equal(s.orc.stops, 0);
  assert.deepEqual(s.orc.sends, ['what is the weather']);
});

test('speaking: loud speech alone no longer barges in', async () => {
  const s = safeSetup(['what is the weather', '']);
  await startSpeaking(s);
  feedAll(s.vc, tone(400, 0.6));
  await tick(10);
  assert.equal(s.vc.speaking, true);
  assert.equal(s.tts.aborted, false);
});

test('speaking (wakeInterrupt sentence): "Jarvis, what about tomorrow" → current sentence finishes, rest dropped, model stopped, new turn', async () => {
  const s = safeSetup(['what is the weather', 'Jarvis, what about tomorrow?'], ['It is sunny today.', ' Highs', ' near', ' 80', ' and', ' more', ' words', ' here.'], 40, { wakeInterrupt: 'sentence' });
  await startSpeaking(s);
  talk(s.vc);
  await tick(150);
  assert.equal(s.tts.finished, 1, 'finishSentence used');
  assert.equal(s.tts.aborted, false, 'the sentence was not cut');
  assert.ok(s.orc.stops >= 1, 'model stopped writing');
  assert.deepEqual(s.orc.sends, ['what is the weather', 'what about tomorrow?']);
});

for (const said of ['Jarvis stop', "Jarvis, that's enough.", 'Jarvis, shut up', 'Hey Jarvis, cancel']) {
  test(`speaking: "${said}" → immediate abort, idle, no new turn`, async () => {
    const s = safeSetup(['what is the weather', said]);
    await startSpeaking(s);
    talk(s.vc);
    await tick(15);
    assert.equal(s.tts.aborted, true);
    assert.equal(s.tts.finished, 0);
    assert.equal(s.vc.mode, 'idle');
    assert.equal(states(s.events).at(-1), 'idle');
    await tick(100);
    assert.deepEqual(s.orc.sends, ['what is the weather']);
    // one count-only failure signal (metrics/signals.js), carrying no words
    assert.deepEqual(s.events.filter(e => e.type === 'signal').map(({ kind, source, text }) => ({ kind, source, text })), [{ kind: 'stop', source: 'voice', text: undefined }]);
  });
}

test('speaking (wakeInterrupt sentence): "Jarvis" alone → current sentence finishes, then listening', async () => {
  const s = safeSetup(['what is the weather', 'Jarvis.'], undefined, undefined, { wakeInterrupt: 'sentence' });
  await startSpeaking(s);
  talk(s.vc);
  await tick(80);
  assert.equal(s.tts.finished, 1);
  assert.equal(s.tts.aborted, false);
  assert.equal(s.vc.mode, 'listening');
  assert.equal(states(s.events).at(-1), 'listening');
  assert.deepEqual(s.orc.sends, ['what is the weather']);
});

test('speaking: echo of JARVIS\'s own sentence is ignored, even one that starts with "Jarvis"', async () => {
  const s = safeSetup(['who are you', 'Jarvis here, at your service', 'I am called Jarvis by everyone'], ['Jarvis here, at your service.', ' I am called Jarvis by everyone.', ' Ask me anything at all.'], 20);
  await startSpeaking(s);
  await tick(60);
  talk(s.vc);
  await tick(30);
  talk(s.vc);
  await tick(30);
  assert.equal(s.stt.calls, 3);
  assert.equal(s.tts.aborted, false);
  assert.equal(s.tts.finished, 0);
  assert.deepEqual(s.orc.sends, ['who are you']);
});

test('Esc / stop button while speaking is still immediate (and stops the model)', async () => {
  const s = safeSetup(['what is the weather'], ['It is sunny today.', ' More', ' words', ' to', ' come.'], 40);
  await startSpeaking(s);
  s.vc.cancel();
  assert.equal(s.tts.aborted, true);
  assert.equal(s.vc.mode, 'idle');
  assert.ok(s.orc.stops >= 1);
});

test('vadFactory: builds the three VADs with their options; capture lifecycle unchanged', async () => {
  const { createVad } = require('../src/core/voice/vad');
  const made = [];
  const bus = createBus();
  const events = [];
  bus.on('*', e => events.push(e));
  const orchestrator = fakeOrchestrator(undefined, bus);
  const stt = fakeStt(), tts = fakeTts();
  const vc = createVoiceController({ ...clk(),
    bus, orchestrator, engines: { stt, tts, wake: null }, vadOptions: { silenceMs: 700 },
    getConfig: () => ({ ...DEFAULTS }), getSessionId: () => 's',
    vadFactory: opts => { made.push(opts); return createVad(opts); },
  });
  assert.deepEqual(made, [{ silenceMs: 700 }, { silenceMs: 500, maxMs: 8000 }, { silenceMs: 500, maxMs: 3000 }]);
  vc.listen();
  feedAll(vc, [...noise(300), ...tone(1000), ...noise(900)]);
  await tick(20);
  assert.equal(stt.calls.length, 1);
  tts.finish();
  await tick(5);
  assert.deepEqual(states(events), ['listening', 'thinking', 'speaking', 'idle']);
});

// Real speakers leak JARVIS's own voice back into the mic: the speaking transcript starts with its words
// and "Jarvis" lands mid-way, often misheard (measured: "It is sunny and warm today. JAVAS! Stop the south.").
test('speaking + echo: a wake word mid-transcript still stops ("…today. Javas! Stop the south.")', async () => {
  const s = safeSetup(['what is the weather', 'It is sunny today. Javas! Stop the south.']);
  await startSpeaking(s);
  talk(s.vc);
  await tick(15);
  assert.equal(s.tts.aborted, true);
  assert.equal(s.vc.mode, 'idle');
});

test('speaking + echo: "…today Jarvis what about tomorrow" → speech stops now, new turn with the command', async () => {
  const s = safeSetup(['what is the weather', 'It is sunny today Jarvis what about tomorrow'], ['It is sunny today.', ' Highs', ' near', ' 80', ' and', ' more', ' words', ' here.'], 40);
  await startSpeaking(s);
  talk(s.vc);
  await tick(150);
  assert.equal(s.tts.aborted, true);
  assert.equal(s.tts.finished, 0);
  assert.deepEqual(s.orc.sends, ['what is the weather', 'what about tomorrow']);
});

test('speaking + echo: words after the wake that are JARVIS\'s own echo → just listen, no echo sent as a question', async () => {
  const s = safeSetup(['what is the weather', 'sunny today Jarvis it is sunny today highs near'], ['It is sunny today.', ' Highs near 80.', ' Lows near 60.'], 20);
  await startSpeaking(s);
  await tick(40);
  talk(s.vc);
  await tick(120);
  assert.equal(s.vc.mode, 'listening');
  assert.deepEqual(s.orc.sends, ['what is the weather']);
});

test('speaking + echo: JARVIS saying "Jarvis" itself is not a wake, even mid-transcript', async () => {
  const s = safeSetup(['who are you', 'well I am Jarvis here at your service'], ['I am Jarvis here, at your service.', ' Ask me anything at all.'], 20);
  await startSpeaking(s);
  await tick(40);
  talk(s.vc);
  await tick(30);
  assert.equal(s.tts.aborted, false);
  assert.equal(s.tts.finished, 0);
});

test('speaking: continuous sound (echo) is checked every ~3 s, not only at the 8 s cap', async () => {
  const s = safeSetup(['what is the weather', 'It is sunny today Jarvis stop']);
  await startSpeaking(s);
  feedAll(s.vc, [...noise(300), ...tone(3600, 0.4)]);   // never quiet: no utterance end
  await tick(15);
  assert.equal(s.tts.aborted, true, 'transcribed at the 3 s window');
});

test('speaking (default: interrupt now): "Jarvis, what about tomorrow" → speech cut at once, model stopped, new turn', async () => {
  assert.equal(DEFAULTS.wakeInterrupt, 'now');
  const s = safeSetup(['what is the weather', 'Jarvis, what about tomorrow?'], ['It is sunny today.', ' Highs', ' near', ' 80', ' and', ' more', ' words', ' here.'], 40);
  await startSpeaking(s);
  talk(s.vc);
  await tick(150);
  assert.equal(s.tts.aborted, true, 'cut, not finished');
  assert.equal(s.tts.finished, 0);
  assert.ok(s.orc.stops >= 1);
  assert.deepEqual(s.orc.sends, ['what is the weather', 'what about tomorrow?']);
});

test('speaking (default): "Jarvis" alone → speech cut at once, then listening', async () => {
  const s = safeSetup(['what is the weather', 'Jarvis.']);
  await startSpeaking(s);
  talk(s.vc);
  await tick(40);
  assert.equal(s.tts.aborted, true);
  assert.equal(s.vc.mode, 'listening');
  assert.deepEqual(s.orc.sends, ['what is the weather']);
});

test('speaking: a window cut mid-phrase ("…Jarvis sto") stops speech, listens with the audio kept, and the full "Jarvis stop" ends it', async () => {
  const s = safeSetup(['what is the weather', 'It is sunny today Jarvis sto', 'today Jarvis stop']);
  await startSpeaking(s);
  feedAll(s.vc, [...noise(300), ...tone(3000, 0.4)]);   // the 3 s window closes while still talking
  await tick(15);
  assert.equal(s.tts.aborted, true, 'speech stopped on the wake');
  assert.equal(s.vc.mode, 'listening');
  feedAll(s.vc, [...tone(400, 0.4), ...noise(1200)]);   // end of the phrase, then quiet
  await tick(30);
  assert.equal(s.vc.mode, 'idle', '"Jarvis stop" heard whole: nothing more');
  assert.deepEqual(s.orc.sends, ['what is the weather']);
});

test('speaking: after a cut-window interrupt the command is taken from after the wake word', async () => {
  const s = safeSetup(['what is the weather', 'It is sunny today Jarvis what', 'sunny today Jarvis what about tomorrow']);
  await startSpeaking(s);
  feedAll(s.vc, [...noise(300), ...tone(3000, 0.4)]);
  await tick(15);
  feedAll(s.vc, [...tone(400, 0.4), ...noise(1200)]);
  await tick(60);
  assert.deepEqual(s.orc.sends, ['what is the weather', 'what about tomorrow']);
});

// Continuation guard (Phase 4): a turn that ends on a dangling word listens a little longer.
function guardSetup(texts, cfg = { continuationGuard: true }) {
  const bus = createBus(); const events = []; bus.on('*', e => events.push(e));
  const q = [...texts];
  const stt = { id: 'g', calls: [], async status() { return { ready: true }; }, async transcribe(pcm) { this.calls.push(pcm.length); return q.shift() ?? ''; } };
  const tts = fakeTts();
  const orchestrator = fakeOrchestrator('Okay.', bus);
  const vc = createVoiceController({ ...clk(), bus, orchestrator, engines: { stt, tts, wake: null }, getConfig: () => ({ ...DEFAULTS, ...cfg }), getSessionId: () => 's', continuationMs: 80 });
  return { bus, events, stt, tts, orchestrator, vc };
}
const burst = (vc, ms = 600) => feedAll(vc, [...tone(ms), ...noise(900)]);

test('continuation: "Remind me to call my." → keeps listening, more speech → whole audio re-transcribed and sent', async () => {
  const g = guardSetup(['Remind me to call my.', 'Remind me to call my mom.']);
  g.vc.listen();
  feedAll(g.vc, noise(300)); burst(g.vc);
  await tick(10);
  assert.equal(g.vc.mode, 'listening', 'reopened');
  assert.equal(g.orchestrator.sends.length, 0);
  burst(g.vc);
  await tick(20);
  assert.equal(g.stt.calls.length, 2);
  assert.ok(g.stt.calls[1] > g.stt.calls[0], 'second pass covers both parts');
  assert.deepEqual(g.orchestrator.sends.map(s => s.text), ['Remind me to call my mom.']);
});

test('continuation: a complete sentence or a question goes straight through', async () => {
  for (const t of ['What time is it?', 'Turn it up.', 'is it the one with the dog and?']) {
    const g = guardSetup([t]);
    g.vc.listen();
    feedAll(g.vc, noise(300)); burst(g.vc);
    await tick(10);
    assert.equal(g.stt.calls.length, 1, t);
    assert.deepEqual(g.orchestrator.sends.map(s => s.text), [t]);
  }
});

test('continuation: the user stays quiet → the first transcript is used, Whisper not run again', async () => {
  const g = guardSetup(['open Steam because']);
  g.vc.listen();
  feedAll(g.vc, noise(300)); burst(g.vc);
  await tick(10);
  feedAll(g.vc, noise(200));
  await tick(120);
  assert.equal(g.stt.calls.length, 1);
  assert.deepEqual(g.orchestrator.sends.map(s => s.text), ['open Steam because']);
});

test('continuation: at most 2 extensions per turn', async () => {
  const g = guardSetup(['play the', 'play the and', 'play the and the']);
  g.vc.listen();
  feedAll(g.vc, noise(300)); burst(g.vc);
  await tick(10); burst(g.vc);
  await tick(10); burst(g.vc);
  await tick(20);
  assert.equal(g.stt.calls.length, 3);
  assert.deepEqual(g.orchestrator.sends.map(s => s.text), ['play the and the']);
});

test('continuation: off by default (old behaviour)', async () => {
  const g = guardSetup(['Remind me to call my.'], {});
  g.vc.listen();
  feedAll(g.vc, noise(300)); burst(g.vc);
  await tick(10);
  assert.deepEqual(g.orchestrator.sends.map(s => s.text), ['Remind me to call my.']);
});

test('controller: announce speaks when idle and resolves true when finished', async () => {
  const { vc, tts, events } = setup();
  const p = vc.announce('Your pasta timer is done.');
  await tick();
  assert.equal(tts.spoken.at(-1).text, 'Your pasta timer is done.');
  assert.equal(vc.mode, 'speaking');
  tts.finish();
  assert.equal(await p, true);
  assert.equal(vc.mode, 'idle');
  assert.deepEqual(states(events), ['speaking', 'idle']);
});

test('controller: announce while listening returns false and says nothing', async () => {
  const { vc, tts } = setup();
  vc.listen();
  assert.equal(await vc.announce('Reminder: call mum.'), false);
  assert.equal(tts.spoken.length, 0);
  assert.equal(vc.mode, 'listening');
});

test('controller: barge-in (cancel) during announce stops TTS and resolves false', async () => {
  const { vc, tts } = setup();
  const p = vc.announce('Your pasta timer is done.');
  await tick();
  vc.cancel();
  assert.equal(await p, false);
  assert.equal(tts.aborted, 1);
  assert.equal(vc.mode, 'idle');
});

test('controller: announce without a TTS engine resolves false', async () => {
  const { vc } = setup({ tts: null });
  assert.equal(await vc.announce('Your pasta timer is done.'), false);
  assert.equal(vc.mode, 'idle');
});

// ---- spoken failures and slow tools ----
const { PRESETS, DEFAULT_ID } = require('../src/core/voice/dialect');
const LINES = PRESETS[DEFAULT_ID].lines;
const capture = vc => { vc.listen(); feedAll(vc, [...noise(300), ...tone(600), ...noise(900)]); };

test('voice: a failed transcription says so', async () => {
  const stt = { id: 'bad', label: 'Bad', async status() { return { ready: true }; }, async transcribe() { throw new Error('no recognizer'); } };
  const { tts, vc } = setup({ stt });
  capture(vc); await tick(20);
  assert.deepEqual(tts.spoken.map(s => s.text), [LINES.noHear]);
});

test('voice: BUSY says so', async () => {
  const { orchestrator, tts, vc } = setup();
  orchestrator.send = async () => { throw new Error('BUSY'); };
  capture(vc); await tick(20);
  assert.deepEqual(tts.spoken.map(s => s.text), [LINES.busy]);
});

test('voice: a turn that throws or returns an error says so; a stopped turn stays quiet', async () => {
  let { orchestrator, tts, vc } = setup();
  orchestrator.send = async () => { throw new Error('boom'); };
  capture(vc); await tick(20);
  assert.deepEqual(tts.spoken.map(s => s.text), [LINES.failed]);
  ({ orchestrator, tts, vc } = setup());
  orchestrator.send = async () => ({ reply: '', stopped: false, error: 'provider down', sessionId: 's' });
  capture(vc); await tick(20);
  assert.deepEqual(tts.spoken.map(s => s.text), [LINES.failed]);
  ({ orchestrator, tts, vc } = setup());
  orchestrator.send = async () => ({ reply: '', stopped: true, sessionId: 's' });
  capture(vc); await tick(20);
  assert.deepEqual(tts.spoken, []);
});

// a turn shaped like the gated orchestrator: tools and text-free drafts while it works, then the committed reply as one 'token'
function toolOrchestrator(bus, { toolMs }) {
  const o = { busy: false, stop() {} };
  o.send = async () => {
    bus.emit('tool', { id: 'c1', name: 'x', phase: 'start' });
    bus.emit('draft', { prob: 0.9 });
    await clock.sleep(toolMs);
    bus.emit('tool', { id: 'c1', name: 'x', phase: 'end', ok: true });
    bus.emit('token', { text: 'Done. The timer is set.' });
    bus.emit('reply', { turnId: 't', kind: 'answer', chars: 23 });
    return { reply: 'Done. The timer is set.', stopped: false, sessionId: 's' };
  };
  return o;
}

test('G10 voice: nothing is spoken while a slow tool runs (no filler); the committed reply is spoken sentence by sentence', async () => {
  const bus = createBus(); const tts = streamingTts();
  const vc = createVoiceController({ ...clk(), bus, orchestrator: toolOrchestrator(bus, { toolMs: 150 }), engines: { stt: fakeStt(), tts, wake: null }, getConfig: () => DEFAULTS, getSessionId: () => 's' });
  capture(vc);
  await tick(100);   // mid-tool: well past the old 1.5 s-scaled filler point in test time
  assert.deepEqual(tts.pushes, [], 'silent until the reply is committed');
  await tick(200);
  assert.deepEqual(tts.pushes.map(p => p.s), ['Done. The timer is set.'], 'short sentences of the committed reply are grouped, not read one by one');
});

test('voice: a model that is not running is named in the spoken failure', async () => {
  const { orchestrator, tts, vc } = setup();
  orchestrator.send = async () => ({ reply: '', stopped: false, error: 'Ollama is not running', sessionId: 's' });
  capture(vc); await tick(20);
  assert.deepEqual(tts.spoken.map(s => s.text), [LINES.noModel]);
});

// ---- per-conversation speaker verdict ----
// verdicts: scripted per verify() call: 'owner' | 'unsure' | 'guest' | null (too short) | 'throw'
function verdictSetup({ texts, verdicts, cfg = {}, confirm = false, enrolled = true, speaking = false, engine = false }) {
  const bus = createBus(); const events = []; bus.on('*', e => events.push(e));
  const q = [...verdicts]; const calls = []; let release = null;
  const speaker = {
    enrolled: () => enrolled,
    async verify(pcm, rate, o) {
      calls.push(o);
      const v = q.shift();
      if (v === 'throw') throw new Error('model gone');
      if (v === 'defer') return new Promise(res => { release = x => res({ ok: x === 'owner', score: 0.3, verdict: x, threshold: 0.45 }); });
      if (v === 'strict-error') return { ok: false, score: null, verdict: 'unsure', reason: 'error: model gone' };
      if (v === null) return { ok: true, score: null, verdict: null, reason: 'too short' };
      if (v === 'lenient-owner') return { ok: true, score: 0.5, verdict: 'unsure', threshold: 0.45 };   // what speaker.js gives a confident owner match on lenient audio
      if (v === 'lenient-unknown') return { ok: false, score: 0.2, verdict: 'unsure', threshold: 0.45 };
      return { ok: v === 'owner', score: 0.3, verdict: v, threshold: 0.45 };
    },
  };
  const sends = [];
  const tts = speaking ? safeTts() : fakeTts();
  const orchestrator = { busy: false, stop() {}, async send(id, text, opts) { sends.push({ text, opts }); if (speaking) bus.emit('token', { text: 'It is sunny today.' }); return { reply: speaking ? 'It is sunny today.' : '', stopped: false, sessionId: 's' }; } };
  let onWake = null;
  const wake = engine
    ? { id: 'kw', label: 'KW', async status() { return { ready: true }; }, start(fn) { onWake = fn; }, stop() {} }
    : { id: 'whisper', label: 'W', kind: 'listen', async status() { return { ready: true }; } };
  const vc = createVoiceController({ ...clk(),
    bus, orchestrator, speaker, confirmPending: () => confirm,
    engines: { stt: queueStt(texts), tts, wake },
    getConfig: () => ({ ...DEFAULTS, wakeEnabled: true, ...cfg }), getSessionId: () => 's',
  });
  vc.applyWake();
  return { bus, events, vc, sends, calls, tts, wakeNow: () => onWake(), release: v => release(v) };
}
const utt = () => [...noise(300), ...tone(1200), ...noise(700)];
const speakers = s => s.sends.map(x => x.opts.speaker);

test('verdict: a guest wake in guest mode is answered as a guest, not ignored', async () => {
  const s = verdictSetup({ texts: ['Jarvis, what time is it?'], verdicts: ['guest'] });
  feedAll(s.vc, utt());
  await tick(30);
  assert.deepEqual(s.sends.map(x => [x.text, x.opts.source, x.opts.speaker]), [['what time is it?', 'voice', 'guest']]);
  assert.ok(s.events.some(e => e.type === 'speaker' && e.verdict === 'guest' && e.ok === false));
  assert.ok(s.events.filter(e => e.type === 'speaker').every(e => Object.keys(e).filter(k => !['type', 't'].includes(k)).sort().join() === 'ok,score,verdict'));
});

test('verdict: block mode ignores a guest wake but lets unsure through as unsure', async () => {
  const a = verdictSetup({ texts: ['Jarvis, what time is it?'], verdicts: ['guest'], cfg: { speakerMode: 'block' } });
  feedAll(a.vc, utt());
  await tick(30);
  assert.equal(a.sends.length, 0);
  assert.equal(a.events.filter(e => e.type === 'wake').length, 0);
  assert.equal(a.vc.mode, 'idle');
  const b = verdictSetup({ texts: ['Jarvis, what time is it?'], verdicts: ['unsure'], cfg: { speakerMode: 'block' } });
  feedAll(b.vc, utt());
  await tick(30);
  assert.deepEqual(speakers(b), ['unsure']);
});

test('verdict: hotkey conversation is owner; a guest follow-up utterance sends guest for that turn', async () => {
  const s = verdictSetup({ texts: ['Jarvis.', 'what time is it'], verdicts: ['owner', 'guest'] });
  s.vc.listen();
  feedAll(s.vc, [...noise(300), ...tone(600), ...noise(900)]);
  await tick(30);
  assert.equal(s.vc.mode, 'listening');
  feedAll(s.vc, [...noise(300), ...tone(600), ...noise(900)]);
  await tick(30);
  assert.deepEqual(speakers(s), ['guest']);
  assert.deepEqual(s.calls.map(c => c.learn), [true, true]);
});

test('verdict: an owner follow-up after a guest wake still sends guest (verdict only moves down)', async () => {
  const s = verdictSetup({ texts: ['Jarvis.', 'what time is it'], verdicts: ['guest', 'owner'] });
  feedAll(s.vc, utt());
  await tick(30);
  assert.equal(s.vc.mode, 'listening');
  feedAll(s.vc, [...noise(300), ...tone(600), ...noise(900)]);
  await tick(30);
  assert.deepEqual(speakers(s), ['guest']);
});

test('verdict: a null verdict (audio too short) or a verify error keeps the conversation verdict', async () => {
  for (const mid of [null, 'throw']) {
    const s = verdictSetup({ texts: ['Jarvis.', 'what time is it'], verdicts: ['unsure', mid] });
    feedAll(s.vc, utt());
    await tick(30);
    feedAll(s.vc, [...noise(300), ...tone(600), ...noise(900)]);
    await tick(30);
    assert.deepEqual(speakers(s), ['unsure'], String(mid));
  }
  const h = verdictSetup({ texts: ['what time is it'], verdicts: [null] });
  h.vc.listen();
  feedAll(h.vc, [...noise(300), ...tone(600), ...noise(900)]);
  await tick(30);
  assert.deepEqual(speakers(h), ['owner']);
});

test('verdict: a new conversation resets it (guest wake, back to idle, hotkey is owner again)', async () => {
  const s = verdictSetup({ texts: ['Jarvis, what time is it?', 'and now'], verdicts: ['guest', 'owner'] });
  feedAll(s.vc, utt());
  await tick(30);
  s.vc.cancel();
  s.vc.listen();
  feedAll(s.vc, [...noise(300), ...tone(600), ...noise(900)]);
  await tick(30);
  assert.deepEqual(speakers(s), ['guest', 'owner']);
});

test('verdict: speakerGate off, no enrolled voice, or no speaker means owner and no check', async () => {
  for (const o of [{ cfg: { speakerGate: false } }, { enrolled: false }]) {
    const s = verdictSetup({ texts: ['Jarvis, what time is it?'], verdicts: ['guest'], ...o });
    feedAll(s.vc, utt());
    await tick(30);
    assert.deepEqual(speakers(s), ['owner']);
    assert.equal(s.calls.length, 0);
  }
});

test('verdict: a spoken yes from unsure, guest, an error or short audio does not confirm; an owner yes does', async () => {
  for (const v of ['unsure', 'guest', null, 'throw']) {
    const s = verdictSetup({ texts: ['yes'], verdicts: [v], confirm: true });
    s.vc.listen();
    feedAll(s.vc, [...noise(300), ...tone(600), ...noise(900)]);
    await tick(30);
    assert.equal(s.sends.length, 0, String(v));
    assert.ok(s.events.some(e => e.type === 'log' && /voice that is not confirmed as yours/.test(e.text)), String(v));
    assert.equal(s.vc.mode, 'idle');
    assert.equal(s.calls[0].strict, true);
  }
  const ok = verdictSetup({ texts: ['yes'], verdicts: ['owner'], confirm: true });
  ok.vc.listen();
  feedAll(ok.vc, [...noise(300), ...tone(600), ...noise(900)]);
  await tick(30);
  assert.deepEqual(speakers(ok), ['owner']);
});

test('verdict: interrupt audio is lenient and not learned; a lenient yes never confirms; the interrupt turn keeps the conversation verdict', async () => {
  const s = verdictSetup({ texts: ['Jarvis, what time is it?', 'Jarvis, what about tomorrow?'], verdicts: ['guest', 'owner'], speaking: true });
  feedAll(s.vc, utt());
  for (let i = 0; i < 40 && !s.vc.speaking; i++) await tick(5);
  assert.equal(s.vc.speaking, true);
  talk(s.vc);
  await tick(60);
  assert.deepEqual(speakers(s), ['guest', 'guest']);
  assert.equal(s.calls[1].lenient, true);
  assert.equal(s.calls[1].learn, false);

  const y = verdictSetup({ texts: ['Jarvis, what time is it?', 'Jarvis, yes'], verdicts: ['owner', 'owner'], speaking: true, confirm: true });
  feedAll(y.vc, utt());
  for (let i = 0; i < 40 && !y.vc.speaking; i++) await tick(5);
  assert.equal(y.vc.speaking, true);
  talk(y.vc);
  await tick(60);
  assert.equal(y.sends.length, 1, 'the spoken yes over the speech did not run');
});

async function bargeIn(verdicts, texts, confirm = false) {
  const s = verdictSetup({ texts, verdicts, speaking: true, confirm });
  feedAll(s.vc, utt());
  for (let i = 0; i < 40 && !s.vc.speaking; i++) await tick(5);
  assert.equal(s.vc.speaking, true);
  talk(s.vc);
  await tick(60);
  return s;
}

test('verdict: an owner barge-in the model matches leniently (ok, unsure) is the owner for that turn', async () => {
  const s = await bargeIn(['owner', 'lenient-owner'], ['Jarvis, what time is it?', 'Jarvis, pause the music']);
  assert.deepEqual(speakers(s), ['owner', 'owner']);
  assert.equal(s.calls[1].lenient, true);
});

test('verdict: a barge-in from an unknown voice (ok:false) stays unsure', async () => {
  const s = await bargeIn(['owner', 'lenient-unknown'], ['Jarvis, what time is it?', 'Jarvis, pause the music']);
  assert.deepEqual(speakers(s), ['owner', 'unsure']);
});

test('verdict: a spoken yes after a lenient owner match still cannot confirm', async () => {
  const s = await bargeIn(['owner', 'lenient-owner'], ['Jarvis, what time is it?', 'Jarvis, yes'], true);
  assert.equal(s.sends.length, 1, 'the spoken yes over the speech did not run');
});

const cap = () => [...noise(300), ...tone(600), ...noise(900)];

test('verdict: the first capture after a hotkey press stays owner (guest and block mode), though it is still verified and learned from', async () => {
  for (const cfg of [{}, { speakerMode: 'block' }]) {
    const s = verdictSetup({ texts: ['what time is it'], verdicts: ['guest'], cfg });
    s.vc.listen();
    feedAll(s.vc, cap());
    await tick(30);
    assert.deepEqual(speakers(s), ['owner'], JSON.stringify(cfg));
    assert.deepEqual(s.calls.map(c => c.learn), [true]);
  }
});

test('verdict: a keyword-engine wake is not a hotkey: its first capture is judged (guest mode: guest, block mode: ignored)', async () => {
  const g = verdictSetup({ texts: ['Jarvis, what time is it?'], verdicts: ['guest'], engine: true });
  g.wakeNow(); feedAll(g.vc, cap()); await tick(30);
  assert.deepEqual(speakers(g), ['guest']);
  const b = verdictSetup({ texts: ['Jarvis, what time is it?'], verdicts: ['guest'], engine: true, cfg: { speakerMode: 'block' } });
  b.wakeNow(); feedAll(b.vc, cap()); await tick(30);
  assert.equal(b.sends.length, 0);
});

test('verdict: the hotkey only covers the first capture; the second utterance of that conversation still downgrades', async () => {
  const s = verdictSetup({ texts: ['Jarvis.', 'what time is it'], verdicts: ['guest', 'guest'] });
  s.vc.listen();
  feedAll(s.vc, cap());
  await tick(30);
  assert.equal(s.vc.mode, 'listening');
  feedAll(s.vc, cap());
  await tick(30);
  assert.deepEqual(speakers(s), ['guest']);
});

test('verdict: a verify that finishes after the hotkey started a new conversation changes nothing', async () => {
  const s = verdictSetup({ texts: ['Jarvis, hello', 'what time is it'], verdicts: ['defer', 'owner'] });
  feedAll(s.vc, utt());
  await tick(30);
  s.vc.listen();                 // hotkey while the wake utterance is still being verified
  s.release('guest');
  await tick(10);
  assert.equal(s.vc.mode, 'listening');
  feedAll(s.vc, cap());
  await tick(30);
  assert.deepEqual(speakers(s), ['owner']);
  assert.equal(s.events.filter(e => e.type === 'speaker').length, 0, 'the late verdict emitted nothing');
});

test('verdict: a strict yes check that failed on a model error counts as no verdict (no speaker event) and does not confirm', async () => {
  const s = verdictSetup({ texts: ['yes'], verdicts: ['strict-error'], confirm: true });
  s.vc.listen();
  feedAll(s.vc, cap());
  await tick(30);
  assert.equal(s.sends.length, 0);
  assert.equal(s.events.filter(e => e.type === 'speaker').length, 0);
});

test('controller writes only voice.mode (never the legacy state event); presence is what turns it into state', async () => {
  const bus = createRawBus();
  const events = []; bus.on('*', e => events.push(e));
  const tts = fakeTts();
  const vc = createVoiceController({ ...clk(), bus, orchestrator: fakeOrchestrator('It is noon.', bus), engines: { stt: fakeStt(), tts, wake: null }, getConfig: () => ({ ...DEFAULTS }), getSessionId: () => 'sess-1' });
  vc.listen();
  feedAll(vc, [...noise(300), ...tone(1000), ...noise(900)]);
  await tick(20);
  tts.finish();
  await tick(5);
  assert.deepEqual(events.filter(e => e.type === 'voice.mode').map(e => e.mode), ['listening', 'speaking', 'idle']);
  assert.equal(events.filter(e => e.type === 'state').length, 0);
});

test('controller: a stopped or failed turn returns voice.mode to idle (the orchestrator no longer writes the orb state)', async () => {
  for (const res of [{ reply: '', stopped: true, sessionId: 's' }, { reply: '', error: 'Model timed out', sessionId: 's' }]) {
    const bus = createBus(); const events = []; bus.on('*', e => events.push(e));
    const orchestrator = { busy: false, stop() {}, async send() { return res; } };
    const vc = createVoiceController({ ...clk(), bus, orchestrator, engines: { stt: fakeStt(), tts: fakeTts(), wake: null }, getConfig: () => ({ ...DEFAULTS }), getSessionId: () => 's' });
    vc.listen();
    feedAll(vc, [...noise(300), ...tone(1000), ...noise(900)]);
    await tick(30);
    assert.ok(events.filter(e => e.type === 'voice.mode').some(e => e.mode === 'idle'), 'idle after the turn (a failure may then speak its line)');
    assert.ok(states(events).includes('idle'));
  }
});
