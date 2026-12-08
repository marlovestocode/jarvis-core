// Count-only failure signals (src/core/metrics/signals.js): detection, the orchestrator hooks, the collector and aggregate, and
// scripts/signals-report.js. Every text here is SYNTHETIC; nothing reads the real metrics, history or network.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createBus } = require('../src/core/bus');
const { KINDS, createSignalDetector, asksBack } = require('../src/core/metrics/signals');
const { createMetrics } = require('../src/core/metrics/collector');
const { createStore } = require('../src/core/metrics/store');
const { summarize, describe, signalLine } = require('../src/core/metrics/aggregate');
const { createSessionStore } = require('../src/core/session');
const { createRegistry } = require('../src/core/providers/provider');
const { NullProvider } = require('../src/core/providers/null-provider');
const { createToolRunner } = require('../src/core/tools/registry');
const { DEFAULTS } = require('../src/core/config');
const { createOrchestrator } = require('../src/core/orchestrator');
const { createFakeProvider } = require('./helpers/fake-provider');
const report = require('../scripts/signals-report');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'jc-signals-'));
const T0 = Date.UTC(2026, 10, 20, 12, 0, 0);

// ---- detection ----

test('detector: a correction needs an earlier owner turn; "no thanks" is not one', () => {
  const d = createSignalDetector();
  assert.deepEqual(d.observe("no, that's wrong"), [], 'nothing to correct yet');
  assert.deepEqual(d.observe('set an alarm for the purple bicycle race'), []);
  assert.deepEqual(d.observe("no, that's wrong"), ['correction']);
  assert.deepEqual(d.observe('No, thanks'), []);
  assert.deepEqual(d.observe('not what I meant'), ['correction']);
});

test('detector: a repeat is a near-same request within the last 2 owner turns, with at least 3 content tokens', () => {
  const d = createSignalDetector();
  d.observe('how tall is the purple lighthouse on zebra island');
  assert.deepEqual(d.observe('how tall is the purple lighthouse on zebra island please'), ['repeat']);
  const e = createSignalDetector();
  e.observe('play purple zebra songs');
  e.observe('what time is it in oslo');
  e.observe('remind me about the dentist tomorrow');
  assert.deepEqual(e.observe('play purple zebra songs'), [], 'three turns back is out of the window');
  const f = createSignalDetector();
  f.observe('hi there');
  assert.deepEqual(f.observe('hi there'), [], 'too few content tokens');
});

test('asksBack: a reply ending with a question', () => {
  assert.equal(asksBack('Which city do you mean?'), true);
  assert.equal(asksBack('Do you mean "Paris"?”'), true);
  assert.equal(asksBack('It is sunny. Anything else? Sure.'), false);
  assert.equal(asksBack(''), false);
});

// ---- orchestrator ----

function setup(script) {
  const dir = tmp();
  const bus = createBus();
  const events = [];
  bus.on('*', ev => events.push(ev));
  const sessions = createSessionStore(dir);
  const providers = createRegistry();
  providers.add(NullProvider);
  const fp = createFakeProvider(script);
  providers.add(fp);
  const orc = createOrchestrator({ bus, sessions, providers, tools: createToolRunner([]), getConfig: () => ({ ...DEFAULTS, provider: fp.id }) });
  const s = sessions.create(); sessions.save(s);
  return { bus, events, orc, s, signals: () => events.filter(e => e.type === 'signal').map(e => e.kind) };
}
const say = text => [{ type: 'token', text }, { type: 'done' }];

test('orchestrator: correction and repeat on owner turns, before the turn starts thinking; the events carry no text', async () => {
  const t = setup(say('The purple lighthouse is 40 metres tall.'));
  await t.orc.send(t.s.id, 'how tall is the purple lighthouse on zebra island', { source: 'text' });
  await t.orc.send(t.s.id, "no, that's wrong", { source: 'text' });
  await t.orc.send(t.s.id, 'how tall is the purple lighthouse on zebra island exactly', { source: 'text' });
  assert.deepEqual(t.signals(), ['correction', 'repeat']);
  const i = t.events.findIndex(e => e.type === 'signal' && e.kind === 'correction');
  assert.equal(t.events[i + 1].type, 'turn.phase', 'emitted just before its turn starts');
  assert.equal(t.events[i + 1].phase, 'thinking');
  const json = JSON.stringify(t.events.filter(e => e.type === 'signal'));
  for (const w of ['lighthouse', 'zebra', 'wrong', 'purple']) assert.ok(!json.includes(w), `signal events must not hold "${w}"`);
});

test('orchestrator: guest turns are not counted', async () => {
  const t = setup(say('Which lighthouse?'));
  await t.orc.send(t.s.id, 'how tall is the purple lighthouse on zebra island', { source: 'text', speaker: 'guest' });
  await t.orc.send(t.s.id, "no, that's wrong", { source: 'text', speaker: 'guest' });
  assert.deepEqual(t.signals(), []);
});

test('orchestrator: a reply that asks back with no tool is an ask-back; a stripped claim is a guard-rewrite', async () => {
  const a = setup(say('Which lighthouse do you mean?'));
  await a.orc.send(a.s.id, 'how tall is it', { source: 'text' });
  assert.deepEqual(a.signals(), ['ask-back']);
  const g = setup(say('Playing “x” by Y.'));
  await g.orc.send(g.s.id, 'play x', { source: 'text' });
  assert.deepEqual(g.signals(), ['guard-rewrite']);
});

// ---- collector and aggregate ----

test('collector: a signal is stored with the group and tier of the turn it is about, and nothing else', () => {
  const dir = tmp();
  const bus = createBus();
  let now = T0;
  const m = createMetrics({ dir, bus, now: () => now, groupOf: n => (n === 'get_weather' ? 'weather' : null), lag: false });
  bus.emit('turn.phase', { phase: 'thinking' });
  bus.emit('route', { tier: 'fast' });
  bus.emit('tool', { id: 1, name: 'get_weather', phase: 'start' });
  bus.emit('tool', { id: 1, name: 'get_weather', phase: 'end', ok: true });
  bus.emit('signal', { kind: 'correction', source: 'voice', text: 'purple zebra' });   // a stray field is never stored
  bus.emit('turn.phase', { phase: 'thinking' });
  bus.emit('route', { tier: 'deep' });
  bus.emit('signal', { kind: 'ask-back', source: 'text' });
  bus.emit('signal', { kind: 'made-up' });
  m.flush();
  const lines = fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]), 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(e => e.k === 'signal');
  assert.deepEqual(lines.map(({ t, ...e }) => e), [
    { k: 'signal', kind: 'correction', group: 'weather', tier: 'fast', source: 'voice' },
    { k: 'signal', kind: 'ask-back', group: null, tier: 'deep', source: 'text' },
  ]);
  assert.ok(!fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]), 'utf8').includes('zebra'));
  m.close();
});

test('aggregate: totals.signals by kind, top groups, and the describe line', () => {
  const ev = (i, o) => ({ t: T0 + i * 1000, k: 'signal', ...o });
  const evs = [
    { t: T0, k: 'turn', source: 'text', ms: 100 },
    ev(1, { kind: 'correction', group: 'weather', tier: 'fast', source: 'text' }),
    ev(2, { kind: 'correction', group: 'weather', tier: 'fast', source: 'voice' }),
    ev(3, { kind: 'repeat', group: 'music', tier: 'fast', source: 'voice' }),
    ev(4, { kind: 'ask-back', group: null, tier: 'deep', source: 'text' }),
  ];
  const s = summarize(evs, { from: T0 - 1000, to: T0 + 10000 });
  assert.deepEqual(s.totals.signals, { correction: 2, repeat: 1, stop: 0, 'guard-rewrite': 0, 'ask-back': 1 });
  assert.deepEqual(s.signals.groups.map(g => [g.id, g.total]), [['weather', 2], ['music', 1], ['tier:deep', 1]]);
  assert.match(describe(s), /failure signals: 2 corrections, 1 repeat, 0 stops, 0 guard rewrites, 1 ask-back/);
  assert.equal(summarize(evs, { from: T0 - 1000, to: T0 + 10000, source: 'voice' }).totals.signals.correction, 1);
  assert.equal(signalLine({ correction: 0 }), '');
  assert.deepEqual(KINDS, ['correction', 'repeat', 'stop', 'guard-rewrite', 'ask-back']);
});

// ---- report script ----

test('signals-report: counts only, stubs for the worst pairs, reads the store without writing to it', () => {
  const metrics = tmp(), out = path.join(tmp(), 'stubs');
  const st = createStore({ dir: metrics, now: () => T0 });
  const add = (dt, o) => st.add({ t: T0 - dt, k: 'signal', source: 'voice', ...o });
  add(1000, { kind: 'correction', group: 'weather', tier: 'fast' });
  add(2000, { kind: 'correction', group: 'weather', tier: 'fast' });
  add(3000, { kind: 'repeat', group: 'music', tier: 'fast' });
  add(4000, { kind: 'stop', group: null, tier: 'deep' });
  add(9 * 864e5, { kind: 'repeat', group: 'old', tier: 'fast' });   // outside --days 7
  st.close();
  const before = fs.readdirSync(metrics).map(f => [f, fs.statSync(path.join(metrics, f)).mtimeMs, fs.readFileSync(path.join(metrics, f), 'utf8')]);
  const logs = [];
  const r = report.main({ argv: ['--metrics', metrics, '--out', out, '--stubs', '2'], now: T0, log: l => logs.push(l) });
  assert.equal(r.total, 4);
  assert.deepEqual(r.groups.map(g => g.id), ['weather', 'music', 'tier:deep']);
  assert.deepEqual(r.written.map(f => path.basename(f)).sort(), ['signal-music-repeat.json', 'signal-weather-correction.json']);
  const stub = JSON.parse(fs.readFileSync(path.join(out, 'signal-weather-correction.json'), 'utf8'));
  assert.equal(stub.group, 'weather'); assert.equal(stub.tier, 'fast'); assert.equal(stub.kind, 'correction'); assert.equal(stub.count, 2);
  assert.equal(stub.synthetic, ''); assert.equal(stub.note, report.NOTE); assert.match(stub.note, /never paste real chat/);
  assert.deepEqual(stub.steps, [{ kind: 'user', text: '' }]);
  assert.ok(logs.join('\n').includes('2 correction'));
  const after = fs.readdirSync(metrics).map(f => [f, fs.statSync(path.join(metrics, f)).mtimeMs, fs.readFileSync(path.join(metrics, f), 'utf8')]);
  assert.deepEqual(after, before, 'the metrics folder is unchanged');
  assert.throws(() => report.parseArgs(['--days', 'x']), /whole number/);
  assert.equal(report.main({ argv: ['--metrics', metrics, '--out', out, '--stubs', '0'], now: T0, log: () => {} }).written.length, 0);
});
