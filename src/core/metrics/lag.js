// Main-thread event-loop lag, split by voice activity. Measures first, so the audio/VAD move to an Electron utilityProcess
// (blueprint section 7) is only done if the numbers say so.
//
// DECISION RULE: if the p99 of the event-loop lag WHILE TALKING (voice.mode is not 'idle') is often above ~50 ms (in 20 % or more of
// the one-minute speech windows, with at least 3 windows), the main thread is too busy for in-process VAD/audio and the move is
// justified. If it stays under 50 ms, leave the audio where it is. aggregate.js turns the stored windows into that verdict
// (lag.verdict); ask JARVIS "show event loop lag" (analytics_summary, topic lag) or read the dashboard panel.
//
// How: perf_hooks.monitorEventLoopDelay ticks every ~20 ms and is cheap (no per-frame work, nothing on the audio path). One histogram
// runs all the time; it is read and reset when voice goes idle <-> not idle and every minute, and each part becomes one small event
//   { k: 'lag', mode: 'speech' | 'idle', n: ticks, p50, p99, max: ms, over: ticks over 50 ms, ms: length of the part }
// Only numbers are stored, never what was said. Lag is the tick length minus the tick resolution, never below 0 (on Windows the
// timer itself adds up to ~15 ms, so a quiet loop reads a few ms, not 0).
//   createLagMonitor({ bus, add(ev), now, log, histogram, resolutionMs, windowMs, setIntervalFn, clearIntervalFn })
//     → { start, stop, cut, running }
const LAG_BUDGET_MS = 50;
const RESOLUTION_MS = 20;
const WINDOW_MS = 60000;
const MIN_TICKS = 5;   // a part shorter than this (about 100 ms) says nothing: dropped

const defaultHistogram = ({ resolution }) => require('node:perf_hooks').monitorEventLoopDelay({ resolution });

function createLagMonitor({ bus = null, add = () => {}, now = Date.now, log = () => {}, histogram = defaultHistogram, resolutionMs = RESOLUTION_MS, windowMs = WINDOW_MS,
  setIntervalFn = setInterval, clearIntervalFn = clearInterval, budgetMs = LAG_BUDGET_MS } = {}) {
  let hist = null;
  try { hist = histogram({ resolution: resolutionMs }); } catch (err) { log('event loop lag not measured: ' + err.message); }
  let talking = false, segStart = now(), timer = null, on = false;
  const offs = [];

  // ms of lag from a histogram value in ns
  const lagMs = ns => Math.max(0, Math.round((ns / 1e6 - resolutionMs) * 10) / 10);

  // ticks over the budget: the histogram has no direct count, so find (by bisection) the share of ticks at or under it
  function over(n) {
    const limit = (budgetMs + resolutionMs) * 1e6;
    if (hist.percentile(100) <= limit) return 0;
    if (hist.min > limit) return n;
    let lo = 0, hi = 100;   // percentile() takes (0, 100]
    for (let i = 0; i < 16; i++) { const mid = (lo + hi) / 2; if (hist.percentile(mid) <= limit) lo = mid; else hi = mid; }
    return Math.round(n * (100 - lo) / 100);
  }

  // close the current part: store it under the mode it was measured in, and start the next one clean
  function cut() {
    if (!hist) return;
    try {
      const n = hist.count;
      if (n >= MIN_TICKS) {
        add({ k: 'lag', mode: talking ? 'speech' : 'idle', n, p50: lagMs(hist.percentile(50)), p99: lagMs(hist.percentile(99)), max: lagMs(hist.max), over: over(n), ms: Math.max(0, now() - segStart) });
      }
    } catch (err) { log('event loop lag: ' + err.message); }
    try { hist.reset(); } catch { /* nothing to reset */ }
    segStart = now();
  }

  function onMode(ev) {
    const next = !!ev && ev.mode !== 'idle';
    if (next === talking) return;   // a move inside speech (listening <-> speaking) is not a new part
    cut();
    talking = next;
  }

  function start() {
    if (on || !hist) return;
    try { hist.enable(); } catch (err) { log('event loop lag: ' + err.message); return; }
    on = true; segStart = now();
    if (bus) offs.push(bus.on('voice.mode', onMode));
    timer = setIntervalFn(cut, windowMs); timer?.unref?.();
  }

  function stop() {
    if (!on) return;
    on = false;
    clearIntervalFn(timer); timer = null;
    for (const off of offs.splice(0)) { try { off(); } catch { /* bus gone */ } }
    cut();
    try { hist.disable(); } catch { /* already off */ }
  }

  return { start, stop, cut, running: () => on };
}

module.exports = { createLagMonitor, LAG_BUDGET_MS, RESOLUTION_MS, WINDOW_MS, MIN_TICKS };
