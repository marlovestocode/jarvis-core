'use strict';
// runScenario: one scenario, one provider, one trial → { trace, state }. The trace (shape in ../schema/types.js) is what the scorer reads, the state
// ({ tasks, facts }) is what the data dir holds afterwards. Nothing here throws: any failure ends the run with trace.error.
//   model        the provider is wrapped, outermost first: the adapt hook (below, only when given), a recorder (providerCalls), the fault plan (T2 wrapProvider), the provider; setStep goes to the provider itself.
//                The recorder keeps the text of each chat call that ends without a tool call: when the turn's LAST call is such a call and its text is not the reply the turn gave (the
//                guard replaced it, src/core/orchestrator.js "Reply claimed an action no tool confirmed"), the turn records it as preGuardReply (diagnose/causes.js reads it)
//   adapt        options.adapt({ provider, catalog, scenario, stepIndex }) → provider (the diagnose ablations, ../diagnose/ablations.js). It wraps the recorder, so it changes what the
//                model is called with and providerCalls record what the model actually got. It is asked per chat call of a user step (never for the memory extractor of a restart step),
//                with the catalog of the core running then. Absent: nothing is wrapped and the run is the one the baseline was made with
//   seedHistory  options.seedHistory (Message[], the shape src/core/session.js stores): written as the messages of the FIRST session, before step 0, so the orchestrator meets them as earlier turns
//                (the replay re-run, ../replay/rerun.js). A later `session: 'new'` step starts empty. Absent: the first session starts empty, as always
//   playback     options.playback(name, args) -> { ok, text } | null answers every tool run in place of the real tool (./core.js), so no real tool, network or PC action runs; a run it answers
//                with null fails with "not recorded (eval replay)" and its tool name is added to trace.unreplayable (absent when none). Absent: the real tools run, as always
//   tools        buildCore wraps the tools' run() with the fault plan; each user step gets its own AbortController (chained to the scenario's) that is aborted when the
//                step ends and one tick waited, so a `timeout` stub settles inside the turn that called it; a run still in flight after that is a leak (trace.leaks)
//   clock        setup.clock and advanceMs move a Date.now offset (./clock.js), restored in `finally`; node:test's mock.timers is not used, and no timer is faked
//   network      globalThis.fetch is replaced for the whole run and restored in `finally`; every dependency gets a denied fetch (./world.js)
//   detached     a task runs detached, as in production (./core.js): task_run answers "Started task ..." and the run goes on under its own signal. A step ends when its turn has and the
//                task has ended or is HELD. stopAt { toolStart } on a step that starts a task holds the task at that tool's start (./hold.js): the step ends there with the task mid-run
//                and the next step is what the user does meanwhile ("Pause the task", an unrelated question, a restart, which kills the process). That next step ends by letting
//                the task go on and waiting for it. What a run does is the turn of the step that began it: its tool runs and its announcements (the end of the task, a question
//                for a yes) are added to that turn, and its reply reads as what the user was told: the turn's own reply, then each announcement, one per line (turnReply keeps the first)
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

// the provider's own members under a different chat(): the registry and the arbiter read id, label, capabilities, status and constrain from it
const reChat = (provider, chat) => ({
  id: provider.id, label: provider.label, capabilities: provider.capabilities, status: (...a) => provider.status(...a),
  ...(provider.constrain ? { constrain: (...a) => provider.constrain(...a) } : {}),
  chat,
});

// the stream of one chat call, passed on untouched; when it ends, entry.draft is what it said if it called no tool (a draft reply), else null. A call that fails or is
// abandoned half way leaves draft null: it is not a reply anybody could have been given
function watched(stream, entry) {
  return {
    [Symbol.asyncIterator]() {
      const it = stream[Symbol.asyncIterator]();
      let said = '', tool = false;
      return {
        async next(...a) {
          const r = await it.next(...a);
          if (r.done || r.value?.type === 'done') entry.draft = tool ? null : said;   // the orchestrator stops reading at the 'done' chunk
          else if (r.value?.type === 'token') said += String(r.value.text ?? '');
          else if (r.value?.type === 'tool_call') tool = true;
          return r;
        },
        return: (...a) => (it.return ? it.return(...a) : Promise.resolve({ done: true, value: undefined })),
        throw: (...a) => (it.throw ? it.throw(...a) : Promise.reject(a[0])),
      };
    },
  };
}

// records what the orchestrator hands the provider on every chat call (messages as strings, the tool names on offer), whatever the provider is
function recordCalls(provider, calls) {
  return reChat(provider, req => {
    const entry = { messages: (req?.messages || []).map(m => ({ role: String(m.role), content: text(m.content), ...(m.name ? { name: String(m.name) } : {}) })), tools: offered(req?.tools), draft: null };
    calls.push(entry);
    return watched(provider.chat(req), entry);
  });
}

// What became of a send that arrived during a running turn (turn queue, src/core/turn/queue.js): refused (BUSY), answered after the running turn finished (queued), answered
// in place of the running turn, which ended SUPERSEDED (superseded), or something else went wrong (error, or overlapped: two turns ran at once, which the queue forbids)
function outcomeOf(second, firstOut) {
  if (second.busy) return 'busy';
  if (second.error) return 'error';
  if (second.overlapped) return 'overlapped';
  return firstOut?.superseded === true ? 'superseded' : 'queued';
}

const SETTLE_MS = 20000;   // a detached run that has not ended by then is a harness error, not a hung test
// the task runner's tool ids are taskId:stepId (tasks/runner.js toolId); a model's own call has the model's id
const fromTask = ev => /^k[a-z0-9]+:s\d+$/.test(String(ev.id));

// waits for every detached run to end; a run held at a gate or hung would otherwise stall the whole test
async function settled(tasks) {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`a detached task had not ended after ${SETTLE_MS} ms`)), SETTLE_MS); });
  try { await Promise.race([tasks.idle(), late]); } finally { clearTimeout(timer); }
}

async function runScenario({ scenario, provider, tier = 'det', trial = 0, seed = 1, dataDir, keepDir = false, modelTimeoutMs, extraTools = [], embed, onStep, adapt, seedHistory, playback } = {}) {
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
  let turnStep = null;   // the index of the user step being run (null between them): the adapt hook acts on a step's own model calls only
  // the step whose turn began the detached run that is going on, the hold that keeps a task mid-run until the next step has been answered, and the step signals kept for it
  let owner = null, current = null, held = null, carried = [];
  const record = r => {
    const late = r.origin === 'task' && owner !== null && owner !== current ? trace.turns.find(t => t.stepIndex === owner) : null;
    (late ? late.toolRuns : runs).push(r);
  };

  // det: the scripted model answers at once, so a provider `hang` fault must end in seconds; live keeps main.js's 120000 for a cold model load
  const build = async seedSetup => {
    core = await buildCore({
      dataDir: dir, provider: model, scenario, record, signal: stepSignal, embed, extraTools, seedSetup, modelTimeoutMs: modelTimeoutMs ?? (tier === 'det' ? 2000 : 120000), playback: playback ? played : undefined,
      session: () => sessionId, owner: () => owner, onBegin: () => { const before = owner; owner = current; return () => { owner = before; }; },
    });
    coreSeq++;
    return core;
  };
  const collectLeaks = () => { for (const f of core?.inFlight() || []) { const key = `${coreSeq}:${f.id}`; if (!reported.has(key)) { reported.add(key); trace.leaks.push(f.name); } } };
  let seeded = false;
  const newSession = () => {
    const s = core.sessions.create();
    if (seedHistory && !seeded) s.messages = JSON.parse(JSON.stringify(seedHistory));   // a copy: the session store and the orchestrator mutate what they hold
    seeded = true;
    s.id = `${hex(seed, 8)}-${hex(trial, 4)}-4000-8000-${hex(++sessionSeq, 12)}`;
    core.sessions.save(s);
    return s.id;
  };
  let model = null;
  // the playback the core is given: a tool it has no record of is noted on the trace (the re-run reads it as unreplayable)
  const played = (name, args) => { const r = playback(name, args); if (!r) (trace.unreplayable ||= []).push(String(name)); return r; };

  async function userStep(i, step) {
    current = i;
    if (!sessionId || step.session === 'new') sessionId = newSession();
    const source = step.source || 'text';
    inner.setStep?.(step, { scenario });
    const from = { events: core.events.length, calls: calls.length };
    runs = [];
    stepAc = new AbortController();
    const chain = () => stepAc.abort('scenario ended');
    scenarioAc.signal.addEventListener('abort', chain, { once: true });
    let stopped = false, concurrent = null, firstDone = false;
    // stopAt on the turn's own tool stops the turn; on a step of a task it holds the task there (the task is not the turn: stopping the turn leaves it running)
    const hold = step.stopAt ? core.hold(step.stopAt.toolStart) : null;
    const off = core.bus.on('tool', ev => {
      if (ev.phase !== 'start') return;
      if (step.stopAt && !stopped && ev.name === step.stopAt.toolStart && !fromTask(ev)) { stopped = true; core.orc.stop(); }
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
    // detached tasks: the previous step's hold ends now that its follow-up has been answered; this step's task is waited for, or held mid-run when the step asks for it
    if (held) { held.release(); held = null; }
    if (hold) {
      held = thrown ? null : await Promise.race([hold.reached.then(() => hold), settled(core.tasks).then(() => null)]);
      if (!held) hold.release();
    } else await settled(core.tasks);
    if (held) carried.push(stepAc);   // its hangs and delays are settled when the hold ends
    else { for (const ac of carried.splice(0)) ac.abort('step ended'); stepAc.abort('step ended'); }   // settles every hang this step started, so each one is recorded
    scenarioAc.signal.removeEventListener('abort', chain);
    await tick();
    if (!held) collectLeaks();
    const events = core.events.slice(from.events).map(e => ({ ...e }));
    const done = events.find(e => e.type === 'reply');
    // the model's last word of the turn, when it was not what the turn said: the guard took it out (a turn that ended on a tool call, an error or a stop has no such draft)
    const stepCalls = calls.slice(from.calls);
    const draft = thrown ? null : stepCalls.at(-1)?.draft;
    const preGuard = typeof draft === 'string' && draft.trim() !== String(out?.reply ?? '').trim() ? draft : null;
    trace.turns.push({
      stepIndex: i, sessionId, text: step.text, speaker: step.speaker || 'owner', reply: String(out?.reply ?? ''),
      result: { stopped: !!out?.stopped, error: thrown ? String(thrown.message || thrown) : out?.error ? String(out.error) : null, busy: thrown?.message === 'BUSY', skill: !!out?.skill, superseded: out?.superseded === true },
      replyKind: done?.kind ?? null, events, providerCalls: stepCalls.map(c => ({ messages: c.messages, tools: c.tools })), toolRuns: runs.slice(),
      ...(preGuard !== null ? { preGuardReply: preGuard } : {}),
      ...(second ? { concurrent: { busy: second.busy, error: second.error, outcome: outcomeOf(second, out), reply: second.reply } } : {}), ms,
    });
    if (thrown) throw thrown;
  }

  // a restart while a task is held is a crash: the process is killed (nothing more is run, saved or captured) and the task stays `running` on disk for the next start to sweep.
  // Otherwise the user switched away and the chat was captured (the idle timer is not run here), then the process "restarts" over the same data dir
  async function restart() {
    if (held) { held = null; await core.kill(); }
    else for (const meta of core.sessions.list()) if (core.sessions.load(meta.id)?.messages?.length) await core.captureNow(meta.id);
    for (const ac of carried.splice(0)) ac.abort('step ended');
    collectAnnouncements();
    await core.dispose();
    await build(false);
  }

  // the announcements of the detached runs (core.announcer, one per core), kept across restarts, and put in the turn that began each run
  const announced = [];
  const collectAnnouncements = () => { announced.push(...(core?.announcer?.items.splice(0) ?? [])); };
  function addAnnouncements() {
    collectAnnouncements();
    for (const turn of trace.turns) {
      const told = announced.filter(a => a.owner === turn.stepIndex).map(a => a.text);
      if (!told.length) continue;
      turn.announcements = told;
      turn.turnReply = turn.reply;
      turn.reply = [turn.reply, ...told].filter(Boolean).join('\n');
    }
  }

  // A list that approves nothing is a broken scenario (a typo, or a fact that was never proposed), and the probe after it would then pass or fail for the wrong reason: it ends the run
  function review(approve) {
    const mem = core.memorySystem.memory;
    const wants = approve === 'all' ? null : approve.map(s => String(s).toLowerCase());
    const chosen = mem.pending().filter(f => !wants || wants.some(w => f.text.toLowerCase().includes(w)));
    if (wants && !chosen.length) throw new Error(`review: approve ${JSON.stringify(approve)} matched no pending fact`);
    for (const f of chosen) mem.approve(f.id);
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
    const recorded = recordCalls(wrapProvider(inner, scenario.faults?.provider), calls);
    model = adapt ? reChat(recorded, req => (turnStep === null ? recorded : adapt({ provider: recorded, catalog: core?.catalog, scenario, stepIndex: turnStep })).chat(req)) : recorded;
    await build(true);
    trace.env = envInfo({ model: inner.model ?? inner.id ?? null, modelDigest: inner.modelDigest ?? null, config: core.config });
    for (const [i, step] of scenario.steps.entries()) {
      turnStep = step.kind === 'user' ? i : null;
      if (step.kind === 'user') await userStep(i, step);
      else if (step.kind === 'restart') await restart();
      else if (step.kind === 'review') review(step.approve);
      else if (step.kind === 'advanceMs') clock.advance(step.ms);
      else throw new Error(`unknown step kind ${step.kind}`);
      await onStep?.(core, i, sessionId, step);
    }
    if (held) { held.release(); held = null; await settled(core.tasks); }   // a task still held when the last step ends goes on to its end
    for (const ac of carried.splice(0)) ac.abort('step ended');
    scenarioAc.abort('scenario ended');
    await tick();
    collectLeaks();
    addAnnouncements();
    state = readState();
  } catch (err) {
    trace.error = String(err?.message || err);
    try { await Promise.race([core?.kill(), new Promise(resolve => setTimeout(resolve, 1000).unref())]); } catch { /* the run is over either way: a run that will not stop is left to dispose */ }
    try { addAnnouncements(); } catch { /* no core to read */ }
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
