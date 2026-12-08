// Watches the event bus and writes what JARVIS does to the local metrics store. Reads only facts that are already events
// (a turn finished, a tool ran, a prompt was confirmed); it stores names, counts, timings and sizes, never what was said.
// Every 60 s it also takes one sample of the parts that have no events: process memory, memory-store size, and whether each
// connection is up (the share of samples that are up is the dashboard's uptime). start() also starts the event-loop lag monitor
// (lag.js: main-thread delay split by voice activity, to decide whether VAD/audio needs its own process); lag: false turns it off.
//   createMetrics({ dir, bus, groupOf(toolName), sample() → { svc, cortexNodes, ... }, usage(), lag }) → { add, query, summary, lagSummary, flush, close, start, stop, stats }
const { createStore } = require('./store');
const { summarize, describe, describeLag } = require('./aggregate');
const { createLagMonitor } = require('./lag');
const { KINDS: SIGNAL_KINDS } = require('./signals');

const SAMPLE_MS = 60000;
const MAX_OPEN_TOOLS = 200;

// a turn's pipeline stages as { name: ms } (ran ones only) and the names that degraded; never a stage's reason, which can quote text
function stageTimes(stages) {
  if (!Array.isArray(stages) || !stages.length) return {};
  const st = {}, deg = [];
  for (const x of stages) {
    if (!x || typeof x.name !== 'string' || x.status === 'skipped' || !Number.isFinite(x.ms)) continue;
    st[x.name] = (st[x.name] || 0) + Math.round(x.ms);
    if (x.status === 'degraded') deg.push(x.name);
  }
  return Object.keys(st).length ? { st, ...(deg.length && { deg }) } : {};
}

function createMetrics({ dir, bus = null, now = Date.now, groupOf = () => null, sample = () => ({}), usage = () => process.memoryUsage(), sampleMs = SAMPLE_MS, flushMs, maxDays, lag = {}, log = () => {} } = {}) {
  const store = createStore({ dir, now, flushMs, maxDays, log });
  const open = new Map();   // tool call id → start time (a call that never ends is dropped when the map grows)
  let timer = null;
  const offs = [];

  const add = ev => { try { store.add({ t: now(), ...ev }); } catch (err) { log('metrics: ' + err.message); } };
  // the route tier and skill group of the latest turn, for the signals (signals.js). A turn starts at turn.phase 'thinking'; a correction
  // or repeat is emitted just before that, so it is stamped with the turn it corrects; stop, guard-rewrite and ask-back with their own turn.
  let turnCtx = { group: null, tier: null };

  function onTool(ev) {
    if (ev.phase === 'start') {
      open.set(ev.id, now());
      if (open.size > MAX_OPEN_TOOLS) open.delete(open.keys().next().value);
      return;
    }
    if (ev.phase !== 'end') return;
    const t0 = open.get(ev.id);
    open.delete(ev.id);
    const group = groupOf(ev.name) || null;
    if (group) turnCtx.group = group;
    add({ k: 'tool', name: String(ev.name || 'unknown'), group, ok: ev.ok !== false, ms: t0 === undefined ? null : now() - t0, soft: ev.soft ? 1 : undefined, bad: ev.badArgs ? 1 : undefined });
  }

  function takeSample() {
    try {
      const u = usage();
      const extra = sample() || {};
      add({ k: 'sample', rssMB: Math.round(u.rss / 1048576), heapMB: Math.round(u.heapUsed / 1048576), ...extra });
    } catch (err) { log('metrics sample: ' + err.message); }
  }

  if (bus) {
    offs.push(bus.on('turn', e => add({ k: 'turn', source: e.source || null, via: e.via || undefined, tier: e.tier || null, model: e.model || null, think: e.think ? 1 : 0, ms: e.ms, firstTextMs: Number.isFinite(e.firstTextMs) ? e.firstTextMs : undefined, tps: e.tps ?? undefined, promptTokens: e.promptTokens || 0, completionTokens: e.completionTokens || 0, toolRounds: e.toolRounds || 0, ...stageTimes(e.stages) })));
    let lastProvider = null;   // the provider event comes every turn: only a change of ready/not ready is a connection event
    offs.push(bus.on('provider', e => { if (e.id !== 'ollama' || lastProvider === !!e.ready) return; lastProvider = !!e.ready; add({ k: 'conn', service: 'ollama', up: !!e.ready }); }));
    offs.push(bus.on('tool', onTool));
    offs.push(bus.on('route', e => { turnCtx.tier = e.tier || null; add({ k: 'route', tier: e.tier || null, reason: e.reason || null }); }));
    offs.push(bus.on('signal', e => { if (SIGNAL_KINDS.includes(e.kind)) add({ k: 'signal', kind: e.kind, group: turnCtx.group, tier: turnCtx.tier, source: e.source || null }); }));
    offs.push(bus.on('clarify', e => add({ k: 'clarify', kind: e.kind, reason: e.reason })));
    offs.push(bus.on('ytprompt', e => add({ k: 'ytprompt', kind: e.kind, confirmed: !!e.confirmed })));
    offs.push(bus.on('turn.phase', e => { if (e.phase === 'thinking') turnCtx = { group: null, tier: null }; if (e.phase === 'error') add({ k: 'err', where: 'turn', detail: String(e.detail || '').slice(0, 80) }); }));
    offs.push(bus.on('log', e => { if (e.level === 'warn' || e.level === 'error') add({ k: 'warn', text: String(e.text || '').slice(0, 80) }); }));
  }

  // lag: false = off; an object overrides the monitor's options (tests inject a histogram). It listens to voice.mode on the same bus.
  const lagMonitor = lag === false ? null : createLagMonitor({ bus, add, now, log, ...lag });

  function start() { if (!timer) { timer = setInterval(takeSample, sampleMs); timer.unref?.(); takeSample(); lagMonitor?.start(); } }
  function stop() { clearInterval(timer); timer = null; lagMonitor?.stop(); }
  function close() { stop(); for (const off of offs.splice(0)) { try { off(); } catch { /* bus gone */ } } store.close(); }

  // opts: { from, to, bucketMs, group, tool, source }; range defaults to the last 24 hours
  function query(opts = {}) {
    const to = Number.isFinite(opts.to) ? opts.to : now();
    const from = Number.isFinite(opts.from) ? opts.from : to - 864e5;
    return summarize(store.read(from, to), { ...opts, from, to });
  }

  return { add, query, summary: opts => describe(query(opts)), lagSummary: opts => describeLag(query(opts)), flush: () => store.flush(), close, start, stop, sampleNow: takeSample, stats: () => ({ ...store.stats(), openTools: open.size }) };
}

module.exports = { createMetrics, SAMPLE_MS };
