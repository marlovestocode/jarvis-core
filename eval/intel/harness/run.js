'use strict';
// runScenario: one scenario, one provider, one trial → { trace, state }. The trace (shape in ../schema/types.js) is what the scorer reads, the state
// ({ tasks, facts }) is what the data dir holds afterwards. Nothing here throws: any failure ends the run with trace.error.
//   model        the provider is wrapped, outermost first: a recorder (providerCalls), the fault plan (T2 wrapProvider), the provider; setStep goes to the provider itself
//   tools        buildCore wraps the tools' run() with the fault plan; each user step gets its own AbortController (chained to the scenario's) that is aborted when the
//                step ends and one tick waited, so a `timeout` stub settles inside the turn that called it; a run still in flight after that is a leak (trace.leaks)
//   clock        setup.clock and advanceMs move a Date.now offset (./clock.js), restored in `finally`; node:test's mock.timers is not used, and no timer is faked
//   network      globalThis.fetch is replaced for the whole run and restored in `finally`; every dependency gets a denied fetch (./world.js)
//   concurrent   a step's `concurrent` send is made on the macro-task after the named tool's start event; the trace records what became of it (queued after the turn, superseding it,
//                refused, or an error, outcomeOf below) and the reply it got
//   session ids  deterministic (seed, trial, counter), so two runs of the same scenario record the same ids
// Runs must be sequential: the clock and fetch patches are process-wide. dataDir (default: a fresh temp dir) is removed at the end unless keepDir.
// options for tests: onStep(core, stepIndex, sessionId, step) runs after each step; extraTools adds test-only tools; keepDir keeps the data dir.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { wrapProvider } = require('../faults');
const { buildCore } = require('./core');
const { createClock } = require('./clock');
const { envInfo } = require('./env');
const { deniedFetch } = require('./hosts');

const tick = () => new Promise(resolve => setImmediate(resolve));
const hex = (n, w) => (Math.abs(Math.trunc(n)) >>> 0).toString(16).padStart(w, '0').slice(-w);
const text = v => (typeof v === 'string' ? v : v === null || v === undefined ? '' : Array.isArray(v) ? v.map(p => (typeof p === 'string' ? p : p?.text ?? '')).join('') : typeof v === 'object' ? JSON.stringify(v) : String(v));
const offered = t => (Array.isArray(t) ? t : []).map(x => x?.name || x?.function?.name).filter(Boolean);

// records what the orchestrator hands the provider on every chat call (messages as strings, the tool names on offer), whatever the provider is
function recordCalls(provider, calls) {
  return {
    id: provider.id, label: provider.label, capabilities: provider.capabilities, status: (...a) => provider.status(...a),
    ...(provider.constrain ? { constrain: (...a) => provider.constrain(...a) } : {}),
    chat(req) {
      calls.push({ messages: (req?.messages || []).map(m => ({ role: String(m.role), content: text(m.content), ...(m.name ? { name: String(m.name) } : {}) })), tools: offered(req?.tools) });
      return provider.chat(req);
    },
  };
}

// What became of a send that arrived during a running turn (turn queue, src/core/turn/queue.js): refused (BUSY), answered after the running turn finished (queued), answered
// in place of the running turn, which ended SUPERSEDED (superseded), or something else went wrong (error, or overlapped: two turns ran at once, which the queue forbids)
function outcomeOf(second, firstOut) {
  if (second.busy) return 'busy';
  if (second.error) return 'error';
  if (second.overlapped) return 'overlapped';
  return firstOut?.superseded === true ? 'superseded' : 'queued';
}

async function runScenario({ scenario, provider, tier = 'det', trial = 0, seed = 1, dataDir, keepDir = false, modelTimeoutMs, extraTools = [], embed, onStep } = {}) {
  const trace = { scenarioId: String(scenario?.id ?? ''), tier, trial, seed, env: envInfo({}), turns: [], leaks: [] };
  const realFetch = globalThis.fetch;
  let dir = dataDir, clock = null;
  const scenarioAc = new AbortController();
  let core = null, sessionId = null, coreSeq = 0, sessionSeq = 0;
  let stepAc = new AbortController();
  let runs = [];
  const calls = [];
  const reported = new Set();
  // the signal tool stubs see: whichever step is running now; wrapTools only reads aborted and add/removeEventListener from it
  const stepSignal = { get aborted() { return stepAc.signal.aborted; }, addEventListener: (...a) => stepAc.signal.addEventListener(...a), removeEventListener: (...a) => stepAc.signal.removeEventListener(...a) };
  const holder = { groupOf: name => core?.catalog?.groupOf(name) ?? null };
  let inner = null, state = { tasks: [], facts: [] };

  // det: the scripted model answers at once, so a provider `hang` fault must end in seconds; live keeps main.js's 120000 for a cold model load
  const build = async seedSetup => {
    core = await buildCore({ dataDir: dir, provider: model, scenario, record: r => runs.push(r), signal: stepSignal, embed, extraTools, seedSetup, modelTimeoutMs: modelTimeoutMs ?? (tier === 'det' ? 2000 : 120000) });
    coreSeq++;
    return core;
  };
  const collectLeaks = () => { for (const f of core?.inFlight() || []) { const key = `${coreSeq}:${f.id}`; if (!reported.has(key)) { reported.add(key); trace.leaks.push(f.name); } } };
  const newSession = () => { const s = core.sessions.create(); s.id = `${hex(seed, 8)}-${hex(trial, 4)}-4000-8000-${hex(++sessionSeq, 12)}`; core.sessions.save(s); return s.id; };
  let model = null;

  async function userStep(i, step) {
    if (!sessionId || step.session === 'new') sessionId = newSession();
    const source = step.source || 'text';
    inner.setStep?.(step, { scenario });
    const from = { events: core.events.length, calls: calls.length };
    runs = [];
    stepAc = new AbortController();
    const chain = () => stepAc.abort('scenario ended');
    scenarioAc.signal.addEventListener('abort', chain, { once: true });
    let stopped = false, concurrent = null, firstDone = false;
    const off = core.bus.on('tool', ev => {
      if (ev.phase !== 'start') return;
      if (step.stopAt && !stopped && ev.name === step.stopAt.toolStart) { stopped = true; core.orc.stop(); }
      if (step.concurrent && !concurrent && ev.name === step.concurrent.atToolStart) {
        // The follow-up is sent on the next macro-task, the way a message from the chat box arrives: inside the start event itself the turn has not yet marked that it
        // started a write, so a send made there would replace a turn that is about to act. firstDone says whether the first turn had ended by then (the scenario needs a slow
        // fault on that tool to keep it running), and whether it had ended when the follow-up was answered.
        concurrent = new Promise(resolve => setImmediate(() => {
          if (firstDone) return resolve({ busy: false, error: 'the running turn had ended before the follow-up was sent', reply: '', overlapped: false });
          core.orc.send(sessionId, step.concurrent.text, { source, speaker: step.speaker })
            .then(o => resolve({ busy: false, error: null, reply: String(o?.reply ?? ''), overlapped: !firstDone }), e => resolve({ busy: e?.message === 'BUSY', error: String(e?.message || e), reply: '', overlapped: false }));
        }));
      }
    });
    const t0 = performance.now();
    let out = null, thrown = null;
    const first = core.orc.send(sessionId, step.text, { source, speaker: step.speaker });
    first.then(() => { firstDone = true; }, () => { firstDone = true; });
    try { out = await first; } catch (e) { thrown = e; }
    const ms = Math.round(performance.now() - t0);
    off();
    const second = concurrent ? await concurrent : step.concurrent ? { busy: false, error: `no tool start event named ${step.concurrent.atToolStart}`, reply: '', overlapped: false } : null;
    stepAc.abort('step ended');   // settles every hang this step started, so each one is recorded in this turn
    scenarioAc.signal.removeEventListener('abort', chain);
    await tick();
    collectLeaks();
    const events = core.events.slice(from.events).map(e => ({ ...e }));
    const done = events.find(e => e.type === 'reply');
    trace.turns.push({
      stepIndex: i, sessionId, text: step.text, speaker: step.speaker || 'owner', reply: String(out?.reply ?? ''),
      result: { stopped: !!out?.stopped, error: thrown ? String(thrown.message || thrown) : out?.error ? String(out.error) : null, busy: thrown?.message === 'BUSY', skill: !!out?.skill, superseded: out?.superseded === true },
      replyKind: done?.kind ?? null, events, providerCalls: calls.slice(from.calls).map(c => ({ messages: c.messages, tools: c.tools })), toolRuns: runs.slice(),
      ...(second ? { concurrent: { busy: second.busy, error: second.error, outcome: outcomeOf(second, out), reply: second.reply } } : {}), ms,
    });
    if (thrown) throw thrown;
  }

  async function restart() {
    // the user switched away and the chat was captured (the idle timer is not run here); then the process "restarts" over the same data dir
    for (const meta of core.sessions.list()) if (core.sessions.load(meta.id)?.messages?.length) await core.captureNow(meta.id);
    await core.dispose();
    await build(false);
  }

  function review(approve) {
    const mem = core.memorySystem.memory;
    const wants = approve === 'all' ? null : approve.map(s => String(s).toLowerCase());
    for (const f of mem.pending()) if (!wants || wants.some(w => f.text.toLowerCase().includes(w))) mem.approve(f.id);
  }

  const readState = () => ({
    tasks: core.taskStore.list().map(t => core.taskStore.get(t.id)).filter(Boolean),
    facts: [...core.memorySystem.memory.active({ limit: 500 }).map(f => ({ text: f.text, status: 'active' })), ...core.memorySystem.memory.pending().map(f => ({ text: f.text, status: 'pending' }))],
  });

  try {
    dir = dir || fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-eval-'));
    clock = createClock({ start: scenario.setup?.clock });
    clock.install();
    globalThis.fetch = deniedFetch;
    inner = typeof provider === 'function' ? provider({ seed, groupOf: holder.groupOf, scenario, trial }) : provider;
    model = recordCalls(wrapProvider(inner, scenario.faults?.provider), calls);
    await build(true);
    trace.env = envInfo({ model: inner.model ?? inner.id ?? null, modelDigest: inner.modelDigest ?? null, config: core.config });
    for (const [i, step] of scenario.steps.entries()) {
      if (step.kind === 'user') await userStep(i, step);
      else if (step.kind === 'restart') await restart();
      else if (step.kind === 'review') review(step.approve);
      else if (step.kind === 'advanceMs') clock.advance(step.ms);
      else throw new Error(`unknown step kind ${step.kind}`);
      await onStep?.(core, i, sessionId, step);
    }
    scenarioAc.abort('scenario ended');
    await tick();
    collectLeaks();
    state = readState();
  } catch (err) {
    trace.error = String(err?.message || err);
    try { state = readState(); } catch { /* no core to read */ }
  } finally {
    scenarioAc.abort('scenario ended');
    clock?.restore();
    globalThis.fetch = realFetch;
    try { await core?.dispose(); } catch { /* closing is best effort */ }
    try { if (!keepDir && dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* a cleanup failure must never reject the run */ }
  }
  return { trace, state };
}

module.exports = { runScenario, recordCalls };
