// Harness wave 2, task 1: an 'unsure' voice is default-deny (the remote tool list, minus the owner's memory readers), sees this turn only,
// gets the guest prompt, and a missing or broken speaker model makes an enrolled voice 'unsure', never the owner. Synthetic data only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createBus } = require('../src/core/bus');
const { createSessionStore } = require('../src/core/session');
const { createRegistry } = require('../src/core/providers/provider');
const { NullProvider } = require('../src/core/providers/null-provider');
const { createToolRunner, eligibility, REMOTE_TOOL_NAMES, PHONE_ONLY_NAMES } = require('../src/core/tools/registry');
const { DEFAULTS } = require('../src/core/config');
const { createOrchestrator } = require('../src/core/orchestrator');
const { systemPrompt } = require('../src/core/brain/prompt');
const { createSpeaker } = require('../src/core/voice/speaker/speaker');
const { createFakeProvider } = require('./helpers/fake-provider');

const UNSURE = { source: 'voice', tainted: true, speaker: 'unsure' };
const mk = (name, extra = {}) => ({ name, description: name, params: {}, async run() { ran.push(name); return 'RAN'; }, ...extra });
let ran = [];

test('unsure turn: owner-data and PC tools are refused with the unsure line; remote-list read tools run', async () => {
  ran = [];
  const refused = ['clipboard_read', 'browser_history_search', 'read_document', 'memory_about', 'open_app', 'set_alarm', 'recall_chats'];
  const allowed = ['get_time', 'get_weather'];
  const runner = createToolRunner([...refused, ...allowed].map(n => mk(n)));
  for (const n of refused) {
    const r = await runner.run(n, {}, { turn: { ...UNSURE } });
    assert.equal(r.ok, false, n);
    assert.match(r.text, /not sure it's you|can't be sure it's you/, n);
  }
  assert.deepEqual(ran, []);
  // get_weather needs a named place for an unsure voice (task 2: never the owner's home)
  for (const n of allowed) assert.equal((await runner.run(n, n === 'get_weather' ? { place: 'Dallas' } : {}, { turn: { ...UNSURE } })).text, 'RAN', n);
  assert.deepEqual(ran, allowed);
});

test('unsure turn: PHONE_ONLY tools are refused (unsure is never the phone)', async () => {
  ran = [];
  const runner = createToolRunner(PHONE_ONLY_NAMES.map(n => mk(n)));
  for (const n of PHONE_ONLY_NAMES) assert.equal((await runner.run(n, {}, { turn: { ...UNSURE } })).ok, false, n);
  assert.deepEqual(ran, []);
});

test('eligibility hides what an unsure turn would be refused, and offers what it may run', () => {
  for (const n of ['clipboard_read', 'browser_history_search', 'read_document', 'memory_about', 'open_app', 'vehicle_set']) assert.equal(eligibility({ name: n }, UNSURE), 'unsure', n);
  for (const n of ['get_time', 'get_weather']) assert.equal(eligibility({ name: n }, UNSURE), null, n);
  // owner and remote are unchanged
  assert.equal(eligibility({ name: 'open_app' }, { speaker: 'owner' }), null);
  assert.equal(eligibility({ name: 'memory_about' }, { speaker: 'remote', tainted: true }), null);
  assert.ok(REMOTE_TOOL_NAMES.includes('get_time'));
});

// ---- the orchestrator: window and prompt ----
function orcSetup(script) {
  const bus = createBus();
  const sessions = createSessionStore(fs.mkdtempSync(path.join(os.tmpdir(), 'jc-w2t1-')));
  const providers = createRegistry();
  const fp = createFakeProvider(script);
  providers.add(NullProvider);
  providers.add(fp);
  const info = { user: { name: 'Zelda', about: 'I build kites', city: 'Springfield' }, memory: 'likes tea', memoryIds: [] };
  const orc = createOrchestrator({ bus, sessions, providers, tools: createToolRunner([mk('get_time')]), getConfig: () => ({ ...DEFAULTS, provider: fp.id }), systemPrompt, promptInfo: () => ({ ...info }) });
  const s = sessions.create(); sessions.save(s);
  return { orc, fp, s, sessions };
}
const say = text => [{ type: 'token', text }, { type: 'done' }];

test('unsure turn: the earlier owner chat is not in the model window; the system prompt has no owner name or profile', async () => {
  const c = orcSetup([say('Noted.'), say('Hello.'), say('Welcome back.')]);
  await c.orc.send(c.s.id, 'my locker code is KITE4412', { source: 'text' });
  await c.orc.send(c.s.id, 'what is my locker code', { source: 'voice', speaker: 'unsure' });
  const unsure = c.fp.calls[1].messages;
  assert.ok(!unsure.some(m => /KITE4412|Noted\./.test(String(m.content))), 'earlier chat leaked');
  assert.ok(unsure.some(m => String(m.content).includes('what is my locker code')));
  const sys = unsure[0].content;
  for (const p of ['Zelda', 'I build kites', 'Springfield', 'likes tea']) assert.ok(!sys.includes(p), `system prompt leaks ${p}`);
  // an owner turn right after still sees its history and its name
  await c.orc.send(c.s.id, 'and now?', { source: 'text' });
  const owner = c.fp.calls[2].messages;
  assert.ok(owner.some(m => String(m.content).includes('KITE4412')));
  assert.ok(owner[0].content.includes('Zelda'));
});

// ---- the speaker model ----
const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jsw2-')), 'voiceprint.json');
const secs = n => new Int16Array(Math.round(16000 * n)).map((_, i) => (i % 40) * 300 - 6000);
const axis = i => { const v = new Array(256).fill(0); v[i] = 1; return v; };
function fakeOrt(voice) {
  class Tensor { constructor(type, data, dims) { this.type = type; this.data = data; this.dims = dims; } }
  return { Tensor, InferenceSession: { create: async () => ({ run: async () => { if (voice.fail) throw new Error('boom'); return { embs: { data: Float32Array.from(voice.vec) } }; } }) } };
}
function speakerWith({ enrolled, modelThere, people = 1, logs = [] }) {
  const file = tmpFile();
  if (enrolled && people > 1) fs.writeFileSync(file, JSON.stringify({ prints: [axis(0), axis(0), axis(0), axis(1), axis(1), axis(1)], ids: ['a', 'a', 'a', 'b', 'b', 'b'], names: { a: 'A', b: 'B' }, roles: { a: 'owner', b: 'family' }, at: 'x' }));
  else if (enrolled) fs.writeFileSync(file, JSON.stringify({ prints: [axis(0), axis(0), axis(0)], at: 'x' }));
  const voice = { vec: axis(0) };
  const sp = createSpeaker({ ort: fakeOrt(voice), modelPath: 'm', profileFile: file, exists: () => modelThere, getConfig: () => ({}), log: t => logs.push(t) });
  return { sp, voice, logs };
}

test('enrolled voices + model missing: the verdict is unsure (not ok), logged once; a strict check fails closed', async () => {
  const { sp, logs } = speakerWith({ enrolled: true, modelThere: false });
  for (let i = 0; i < 3; i++) { const r = await sp.verify(secs(2), 16000); assert.deepEqual([r.ok, r.verdict], [false, 'unsure']); }
  const st = await sp.verify(secs(2), 16000, { strict: true });
  assert.deepEqual([st.ok, st.verdict], [false, 'unsure']);
  assert.match(st.reason, /^error/);
  assert.deepEqual(logs, ['speaker model unavailable: unknown voices get limited tools']);
});

test('enrolled voices + embedding error: unsure, not owner', async () => {
  const { sp, voice } = speakerWith({ enrolled: true, modelThere: true });
  voice.fail = true;
  const r = await sp.verify(secs(2), 16000);
  assert.deepEqual([r.ok, r.verdict], [false, 'unsure']);
  assert.match(r.reason, /boom/);
});

test('two or more people enrolled + model missing or embed error: guest (as when the model cannot tell people apart); strict still fails closed', async () => {
  const down = speakerWith({ enrolled: true, modelThere: false, people: 2 });
  const r = await down.sp.verify(secs(2), 16000);
  assert.deepEqual([r.ok, r.verdict], [false, 'guest']);
  const st = await down.sp.verify(secs(2), 16000, { strict: true });
  assert.deepEqual([st.ok, st.verdict], [false, 'guest']);
  assert.match(st.reason, /^error/);
  const broken = speakerWith({ enrolled: true, modelThere: true, people: 2 });
  broken.voice.fail = true;
  const e = await broken.sp.verify(secs(2), 16000);
  assert.deepEqual([e.ok, e.verdict], [false, 'guest']);
  assert.match(e.reason, /^error: boom/);
});

test('no voice enrolled: the gate is off and the verdict is owner, model or not', async () => {
  for (const modelThere of [true, false]) {
    const { sp, logs } = speakerWith({ enrolled: false, modelThere });
    const r = await sp.verify(secs(2), 16000);
    assert.deepEqual([r.ok, r.verdict], [true, 'owner']);
    assert.deepEqual(logs, []);
  }
});

test('voice controller: an enrolled speaker with a missing model keeps the gate active, so the verdict reaches the turn as unsure', async () => {
  const { createVoiceController } = require('../src/core/voice/controller');
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/core/voice/controller.js'), 'utf8');
  assert.match(src, /gateActive = \(\) => !!\(speaker && getConfig\(\)\.speakerGate && speaker\.enrolled\(\)\)/);   // availability is deliberately not part of it
  assert.equal(typeof createVoiceController, 'function');
});

test('prompt: an unsure speaker is told the owner cannot be confirmed, a guest that they are not the owner', () => {
  const { systemPrompt } = require('../src/core/brain/prompt');
  for (const brief of [false, true]) {
    const u = systemPrompt({ guest: 'unsure', brief });
    assert.match(u, /can't confirm the speaker is the owner/);
    assert.doesNotMatch(u, /is not the owner of this PC/);
    assert.match(systemPrompt({ guest: true, brief }), /is not the owner of this PC/);
  }
});
