const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createBus } = require('../src/core/bus');
const { createLagMonitor, LAG_BUDGET_MS } = require('../src/core/metrics/lag');
const { summarize, describe, describeLag } = require('../src/core/metrics/aggregate');
const { createMetrics } = require('../src/core/metrics/collector');
const { createAnalyticsTools } = require('../src/core/tools/analytics');

const RES = 20;
const T0 = Date.UTC(2026, 10, 28, 12, 0, 0);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-lag-'));

// A stand-in for perf_hooks.monitorEventLoopDelay: feed(lagMs) records one tick (the real histogram holds tick length in ns, resolution included).
function fakeHistogram() {
  let v = [];
  const sorted = () => [...v].sort((a, b) => a - b);
  const h = {
    enabled: false, enable() { h.enabled = true; return true; }, disable() { h.enabled = false; return true; }, reset() { v = []; },
    feed(...lags) { for (const l of lags) v.push((l + RES) * 1e6); },
    get count() { return v.length; }, get min() { return v.length ? Math.min(...v) : 0; }, get max() { return v.length ? Math.max(...v) : 0; },
    percentile(p) { const s = sorted(); return s.length ? s[Math.min(s.length - 1, Math.max(0, Math.ceil(p / 100 * s.length) - 1))] : 0; },
  };
  return h;
}
const rig = ({ autostart = true, ...opts } = {}) => {
  const bus = createBus(), hist = fakeHistogram(), events = [];
  let now = T0;
  const lag = createLagMonitor({ bus, histogram: () => hist, now: () => now, add: e => events.push(e), setIntervalFn: () => ({ unref() {} }), clearIntervalFn: () => {}, ...opts });
  if (autostart) lag.start();
  return { bus, hist, events, lag, tick: ms => { now += ms; }, get now() { return now; } };
};
const rep = (n, v) => new Array(n).fill(v);

test('lag: a window is cut with p50, p99, max and the count over the budget (resolution taken out)', () => {
  const r = rig();
  r.hist.feed(...rep(90, 2), ...rep(9, 10), 120);   // 100 ticks, one of them 120 ms late
  r.tick(60000); r.lag.cut();
  assert.equal(r.events.length, 1);
  const e = r.events[0];
  assert.deepEqual([e.k, e.mode, e.n, e.p50, e.p99, e.max, e.over, e.ms], ['lag', 'idle', 100, 2, 10, 120, 1, 60000]);
  assert.equal(r.hist.count, 0, 'the histogram is reset for the next window');
  assert.equal(LAG_BUDGET_MS, 50);
});

test('lag: lag is never negative and an empty window records nothing', () => {
  const r = rig();
  r.lag.cut();
  assert.equal(r.events.length, 0);
  r.hist.feed(...rep(10, -5));   // a tick shorter than the resolution
  r.lag.cut();
  assert.equal(r.events[0].p50, 0); assert.equal(r.events[0].max, 0);
});

test('lag: the window is split by voice.mode, cut at each change between idle and not idle', () => {
  const r = rig();
  r.hist.feed(...rep(20, 1));                      // idle
  r.tick(5000);
  r.bus.emit('voice.mode', { mode: 'listening' });  // idle -> speech: the idle part is cut
  r.hist.feed(...rep(10, 3), ...rep(10, 90));       // listening
  r.tick(5000);
  r.bus.emit('voice.mode', { mode: 'speaking' });   // inside speech: no cut
  r.hist.feed(...rep(10, 60));
  r.tick(5000);
  r.bus.emit('voice.mode', { mode: 'idle' });       // speech -> idle: the speech part is cut
  assert.deepEqual(r.events.map(e => [e.mode, e.n]), [['idle', 20], ['speech', 30]]);
  const speech = r.events[1];
  assert.equal(speech.max, 90); assert.equal(speech.over, 20, 'the 90 and the 60 are over 50 ms'); assert.equal(speech.ms, 10000);
  r.hist.feed(...rep(10, 1)); r.lag.cut();
  assert.equal(r.events[2].mode, 'idle');
});

test('lag: a window cut while talking is recorded as speech', () => {
  const r = rig();
  r.bus.emit('voice.mode', { mode: 'speaking' });
  r.hist.feed(...rep(50, 4)); r.lag.cut();
  assert.equal(r.events.at(-1).mode, 'speech');
  r.hist.feed(...rep(50, 4)); r.lag.cut();
  assert.equal(r.events.at(-1).mode, 'speech', 'still talking');
});

test('lag: a speech blip with too few ticks to judge is dropped, not stored as noise', () => {
  const r = rig();
  r.bus.emit('voice.mode', { mode: 'listening' });
  r.hist.feed(...rep(3, 200));
  r.bus.emit('voice.mode', { mode: 'idle' });
  assert.equal(r.events.length, 0);
  assert.equal(r.hist.count, 0, 'and the next part starts clean');
});

test('lag: start enables the histogram and a timer cuts the window; stop disables it and flushes what is left', () => {
  let tickFn = null, cleared = 0;
  const r = rig({ autostart: false, setIntervalFn: (fn, ms) => { tickFn = fn; assert.equal(ms, 60000); return { unref() {} }; }, clearIntervalFn: () => { cleared++; } });
  r.lag.start();
  assert.equal(r.hist.enabled, true);
  r.hist.feed(...rep(30, 2)); tickFn();
  assert.equal(r.events.length, 1);
  r.hist.feed(...rep(30, 2));
  r.lag.stop();
  assert.equal(r.hist.enabled, false); assert.equal(cleared, 1); assert.equal(r.events.length, 2);
  r.lag.start(); r.lag.start();   // a second start does nothing
  assert.equal(r.lag.running(), true);
});

test('lag: a missing or throwing histogram makes the monitor a safe no-op', () => {
  const logs = [];
  const l = createLagMonitor({ histogram: () => { throw new Error('no perf_hooks'); }, add: () => assert.fail('nothing to add'), log: m => logs.push(m) });
  assert.doesNotThrow(() => { l.start(); l.cut(); l.stop(); });
  assert.equal(l.running(), false);
  assert.match(logs.join(), /event loop lag/);
});

test('lag: the real histogram works (smoke): start, block the loop a little, cut', async () => {
  const events = [];
  const l = createLagMonitor({ add: e => events.push(e), resolutionMs: 10, windowMs: 3600e3 });
  l.start();
  await new Promise(r => setTimeout(r, 150));
  const t0 = Date.now(); while (Date.now() - t0 < 120);   // a 120 ms block
  await new Promise(r => setTimeout(r, 40));
  l.stop();
  assert.ok(events.length >= 1);
  assert.ok(events[0].max >= 60, 'the block is seen: ' + events[0].max);
  assert.ok(events[0].over >= 1);
});

const lagEv = (i, mode, o = {}) => ({ t: T0 - 3600e3 + i * 60e3, k: 'lag', mode, n: 3000, p50: 1, p99: 8, max: 20, over: 0, ms: 60000, ...o });
const RANGE = { from: T0 - 3600e3, to: T0 };

test('aggregate: lag is summarised per mode, with the decision verdict from speech windows', () => {
  const quiet = [0, 1, 2, 3].map(i => lagEv(i, 'speech')).concat([4, 5].map(i => lagEv(i, 'idle', { p99: 3 })));
  const q = summarize(quiet, RANGE).lag;
  assert.equal(q.speech.windows, 4); assert.equal(q.speech.p99Ms, 8); assert.equal(q.speech.windowsOverBudget, 0);
  assert.equal(q.idle.windows, 2); assert.equal(q.idle.p99Ms, 3);
  assert.equal(q.verdict, 'not-needed');
  assert.equal(q.budgetMs, 50);

  const slow = [0, 1, 2, 3].map(i => lagEv(i, 'speech', i < 2 ? { p99: 90, max: 400, over: 90 } : {}));
  const s = summarize(slow, RANGE).lag;
  assert.equal(s.speech.windowsOverBudget, 2); assert.equal(s.speech.worstP99Ms, 90); assert.equal(s.speech.maxMs, 400);
  assert.equal(s.speech.over, 180); assert.equal(s.speech.samples, 12000); assert.equal(s.speech.overPct, 1.5);
  assert.equal(s.verdict, 'justified', 'half the speech windows had p99 above 50 ms');

  assert.equal(summarize([lagEv(0, 'speech'), lagEv(1, 'speech')], RANGE).lag.verdict, 'not-enough-data', 'too few speech windows to decide');
  const none = summarize([], RANGE).lag;
  assert.deepEqual([none.speech, none.idle, none.verdict], [null, null, 'not-enough-data']);
});

test('aggregate: lag series give the worst p99 per bucket and null where nothing was measured; filters leave lag alone', () => {
  const evs = [lagEv(1, 'speech', { p99: 30 }), lagEv(1, 'speech', { p99: 70 }), lagEv(2, 'idle', { p99: 4 })];
  const s = summarize(evs, { ...RANGE, bucketMs: 60e3, group: 'media', source: 'text' });
  assert.equal(s.series.lagSpeechP99.length, s.series.t.length);
  assert.equal(s.series.lagSpeechP99[1], 70); assert.equal(s.series.lagIdleP99[2], 4);
  assert.equal(s.series.lagSpeechP99[0], null); assert.equal(s.series.lagIdleP99[1], null);
  assert.equal(s.lag.speech.windows, 2);
});

test('describe: the lag line says how it went while talking and what it means; describeLag is the short answer', () => {
  const evs = [0, 1, 2, 3].map(i => lagEv(i, 'speech', { p99: 80, max: 300, over: 60 })).concat([{ t: T0 - 1000, k: 'turn', ms: 900, source: 'voice', tier: 'deep' }]);
  const s = summarize(evs, RANGE);
  assert.match(describe(s), /event loop lag while talking.*80 ms/);
  const text = describeLag(s);
  assert.match(text, /talking/); assert.match(text, /80 ms/); assert.match(text, /audio.*(own process|move)/i);
  assert.match(describeLag(summarize([], RANGE)), /No event loop lag recorded/);
  assert.match(describeLag(summarize([lagEv(0, 'speech')], RANGE)), /Not enough/i);
  assert.ok(!/event loop lag/.test(describe(summarize([{ t: T0 - 1000, k: 'turn', ms: 900 }], RANGE))), 'no lag data, no lag sentence');
});

test('collector: start runs the lag monitor on the bus, events are stored as k lag, and no text is kept', async () => {
  const bus = createBus(), hist = fakeHistogram();
  let now = T0, tickFn = null;
  const m = createMetrics({ dir: tmp(), bus, now: () => now, sampleMs: 3600e3, lag: { histogram: () => hist, setIntervalFn: fn => { tickFn = fn; return { unref() {} }; } } });
  m.start();
  bus.emit('voice.mode', { mode: 'listening', detail: 'private words' });
  hist.feed(...rep(40, 70)); now += 10000;
  bus.emit('voice.mode', { mode: 'idle' });
  hist.feed(...rep(40, 1)); now += 10000; tickFn();
  const q = m.query({ from: T0 - 1000, to: T0 + 60000 });
  assert.equal(q.lag.speech.windows, 1); assert.equal(q.lag.speech.p99Ms, 70); assert.equal(q.lag.idle.windows, 1);
  assert.match(m.lagSummary({ from: T0 - 1000, to: T0 + 60000 }), /talking/);
  assert.ok(!JSON.stringify(q).includes('private words'));
  m.close();
  assert.equal(hist.enabled, false);
});

test('collector: lag can be switched off, and then nothing is measured', () => {
  const hist = fakeHistogram();
  const m = createMetrics({ dir: tmp(), sampleMs: 3600e3, lag: false });
  m.start();
  assert.equal(m.query().lag.verdict, 'not-enough-data');
  m.close();
  assert.equal(hist.enabled, false);
});

test('tools: analytics_summary topic lag answers about event loop lag; the default answer is unchanged', async () => {
  const bus = createBus(), hist = fakeHistogram();
  const m = createMetrics({ dir: tmp(), bus, lag: { histogram: () => hist } });
  bus.emit('turn', { source: 'voice', tier: 'deep', ms: 900 });
  const [summary] = createAnalyticsTools({ metrics: m });
  assert.match(await summary.run({ range: 'day' }), /^Last day: 1 conversation turn/);
  assert.match(await summary.run({ range: 'day', topic: 'lag' }), /^Last day: No event loop lag recorded/);
  assert.match(summary.description, /event loop lag/i);
  assert.deepEqual(summary.params.properties.topic.enum, ['overview', 'lag']);
  m.close();
});

test('lag: a long stall is noted with the bus events just before it (names only, never text)', () => {
  let t = T0, watch = null;
  const logs = [];
  const r = rig({ autostart: false, now: () => t, log: m => logs.push(m), watchFn: (fn, ms) => { watch = fn; assert.equal(ms, 250); return { unref() {} }; }, clearWatchFn: () => { watch = null; } });
  r.lag.start();
  t += 250; watch();
  assert.equal(r.events.filter(e => e.k === 'stall').length, 0, 'an on-time tick is not a stall');
  t += 240;   // the bus events come just before the next tick is due, then the loop blocks for 2 s
  r.bus.emit('tool', { name: 'big_files', phase: 'start' });
  r.bus.emit('log', { level: 'info', text: 'secret words' });
  t += 10 + 2000; watch();
  const st = r.events.filter(e => e.k === 'stall');
  assert.equal(st.length, 1);
  assert.equal(st[0].ms, 2000);
  assert.equal(st[0].mode, 'idle');
  assert.deepEqual(st[0].before, ['tool:big_files 10ms', 'log 10ms']);
  assert.doesNotMatch(JSON.stringify(st) + logs.join(), /secret/);
  assert.match(logs.join(), /event loop stalled 2000 ms; before it: tool:big_files/);
  r.lag.stop();
  assert.equal(watch, null, 'stop clears the watch timer');
});
