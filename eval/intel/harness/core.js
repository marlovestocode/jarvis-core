'use strict';
// buildCore: the app's core wired EXACTLY as src/main/main.js wires it (audit finding C4: the old live eval used different wiring), over test doubles.
// The same createOrchestrator option keys, the same memory system on a cortex file, ledger, workmem, tool index, tool runner, task store/runner/skill/
// tools, context assembler, live state and fast-path chain. eval-intel-parity.test.js compares the option keys with main.js, so an option cannot be dropped.
//
// Options main.js passes that the harness cannot build from Windows, Electron or a socket, and what it passes instead:
//   promptInfo.hardware    ctx.hardware.cached() (a PowerShell probe)      -> omitted
//   promptInfo.media       ctx.media over the Windows media host           -> the real media service over ./hosts.fakeMediaHost (setup.media)
//   capsLine speaker       ctx.speaker.enrolled() (a voice model)          -> "not enrolled"; the YouTube Music link is "not connected"
//   catalog.pc             the PowerShell PC host + Electron folders       -> test/helpers/fake-pc-host + a sandbox of the four folders (setup.files)
//   catalog.ytm/ytPlaylists the Chrome-extension link                      -> the real clients over a link that is never connected
//   catalog.fetcher/web/kiwix/homeWatch  the real services                 -> the real services over a denied network (./world.js)
//   catalog.vision/self/analytics/getStatus  Electron nativeImage, metrics -> the stubs of test/helpers/tool-deps.js
//   lookup_knowledge       Wikipedia (kiwix or online)                     -> the stub knowledge host: a seeded ~2,500-character passage per query
//   timers                 the real scheduler on <data>/timers.json        -> the same, with no timer armed (nothing fires during a run)
//   memory idle timer      memorySystem.start() (5 s tick)                 -> not started; captureNow(sessionId) runs the extractor on demand (restart step)
//   embedder               Ollama nomic-embed-text                         -> createFakeEmbedder() unless buildCore gets one
//   stockman group         the financial engine                            -> excluded
//   providers              Null + Ollama, behind the model arbiter         -> Null + the provider under test, behind the same arbiter (turn/arbiter.js)
//   task runner proactive  the proactive engine: a task runs DETACHED and    -> none unless buildCore gets `proactive`: a task runs inline, inside the turn that starts it
//                          its end is announced through it                       (the long-run rows measure that mode; see the note below)
//   presence, plugins      the legacy state events; the lists and StockMan   -> not built (no UI, no idle timer); the lists store is built by ./world.js, StockMan is excluded
//                          manifests (core/plugins)
//   timeoutMs              120000 (a cold model load)                      -> the same unless modelTimeoutMs is given
//
// Detached tasks: main.js hands the task runner a proactive engine, and that is what turns detaching on (tasks/runner.js begin): task_run answers "Started task ..." at once, the
// task goes on under its own signal and its end is announced. The scenarios of the long-run suite were written for the inline mode (the turn ends when the task does, and a stop
// pauses it), so they run without `proactive`; a test passes a recording double to see the detached path (eval-intel-harness.test.js).
//
// buildCore({ dataDir, provider, scenario, record, signal, embed, modelTimeoutMs, extraTools, seedSetup, proactive }) is ASYNC (the cortex is reopened with the embedder first).
//   provider      registered under its own id, which becomes config.provider; the caller wraps it (faults, recording) as runScenario does
//   record, signal  go to the tool fault wrapper (T2 wrapTools): record(run) per settled run, signal settles `timeout` hangs. Call counts of the tool fault plan start at 1
//                 in every buildCore, so after a restart step they start again; the provider plan lives in the wrapped provider and keeps counting
//   embed         an embedder ({ id, dim, embed, status }); default createFakeEmbedder()
//   extraTools    test-only tools, in a group of their own (id evaltest); seedSetup false = do not seed setup.facts again (a rebuild over the same dir)
//   proactive     an engine-like { push(item) }: given, the task runner detaches its runs and announces their end to it
// It also returns captureNow(sessionId), inFlight() / inFlightNames() (tool runs not settled yet, for the leak report), orchestratorKeys and taskRunnerKeys (the option keys it
// passed, compared with main.js by eval-intel-parity.test.js).
const fs = require('node:fs');
const path = require('node:path');
const { AsyncLocalStorage } = require('node:async_hooks');
const { createBus } = require('../../../src/core/bus');
const { loadConfig, saveConfig } = require('../../../src/core/config');
const { createSessionStore } = require('../../../src/core/session');
const { createRegistry } = require('../../../src/core/providers/provider');
const { NullProvider } = require('../../../src/core/providers/null-provider');
const { createToolRunner, eligibility } = require('../../../src/core/tools/registry');
const { createToolIndex } = require('../../../src/core/skills/toolindex');
const { createLedger } = require('../../../src/core/tools/ledger');
const { createWorkMem } = require('../../../src/core/context/workmem');
const { toolContract } = require('../../../src/core/skills/toolcards');
const { loadGroups, buildCatalog } = require('../../../src/core/skills');
const { createFakeEmbedder } = require('../../../src/core/cortex/embedder');
const { createMemorySystem } = require('../../../src/core/memory/system');
const { createMemorySkill } = require('../../../src/core/memory/skill');
const { isUntrustedTool } = require('../../../src/core/brain/guard');
const { createTaskStore } = require('../../../src/core/tasks/store');
const { createTaskRunner } = require('../../../src/core/tasks/runner');
const { createArbiter } = require('../../../src/core/turn/arbiter');
const { createTasksSkill } = require('../../../src/core/tasks/skill');
const { createTaskTools } = require('../../../src/core/tools/tasks');
const { createOrchestrator } = require('../../../src/core/orchestrator');
const { wrapTools } = require('../faults');
const { buildWorld } = require('./world');
const { knowledgePassage } = require('./hosts');
const { wireOrchestrator } = require('./wire');

const EXCLUDED_GROUPS = ['stockman'];

// the memory facts a scenario starts with, through the memory system's own APIs: active = the user's "remember", pending = a proposal
function seedFacts(memory, facts = []) {
  for (const f of facts) {
    const r = f.status === 'pending' ? memory.propose({ text: f.text, tier: 'profile' }) : memory.add(f.text);
    if (r.skipped && r.skipped !== 'duplicate') throw new Error(`setup fact "${f.text}" was not stored: ${r.skipped}`);
    if (r.ok === false) throw new Error(`setup fact "${f.text}" was not stored: ${r.reason}`);
  }
}

// Whatever was opened before a failure (event listener, cortex, temp dir of the doubles) is released here, so a throw while building leaves nothing open
// (an open cortex file would keep the data dir from being removed on Windows) and the caller gets the original error.
async function buildCore(options = {}) {
  const opened = {};
  try { return await assemble(options, opened); } catch (err) {
    try { opened.offEvents?.(); } catch { /* best effort */ }
    try { opened.memorySystem?.close(); } catch { /* already closed */ }
    try { require('../../../src/core/livestate/persist').flush(); } catch { /* best effort */ }
    try { opened.world?.cleanup(); } catch { /* best effort */ }
    throw err;
  }
}

async function assemble({ dataDir, provider, scenario = {}, record = () => {}, signal, embed, modelTimeoutMs = 120000, extraTools = [], seedSetup = true, proactive = null } = {}, opened) {
  if (!dataDir || !provider) throw new TypeError('buildCore needs a dataDir and a provider');
  fs.mkdirSync(dataDir, { recursive: true });
  const setup = scenario.setup || {};
  const log = () => {};   // main.js writes jarvis.log; a run's log would only be noise
  const bus = createBus({ onError: () => {} });
  const events = [];
  const offEvents = bus.on('*', ev => events.push(ev));
  opened.offEvents = offEvents;
  const ctx = { dataDir };

  ctx.config = { ...loadConfig(dataDir), provider: provider.id };
  saveConfig(dataDir, ctx.config);
  ctx.config = loadConfig(dataDir);
  ctx.getConfig = () => ctx.config;
  ctx.saveConfig = next => { saveConfig(dataDir, next); ctx.config = loadConfig(dataDir); return ctx.config; };
  ctx.bus = bus;
  ctx.sessions = createSessionStore(dataDir, { onRemove: id => ctx.memorySystem?.onChatRemoved(id) });
  ctx.providers = createRegistry();
  ctx.arbiter = createArbiter();
  ctx.providers = ctx.arbiter.wrapRegistry(ctx.providers);   // every model call takes the one slot by lane, as in main.js
  ctx.providers.add(NullProvider);
  ctx.providers.add(provider);

  // ---- memory: a cortex file in the data dir, the fake embedder, extractor answered by the provider under test ----
  const embedder = embed || createFakeEmbedder();
  async function completeQuick(messages, { signal: sig } = {}) {
    const p = ctx.providers.get(ctx.config.provider);
    if (!p || p.id === 'null') throw new Error('no model chosen');
    let text = '';
    for await (const c of p.chat({ messages, signal: sig, hints: { tier: 'fast', think: false, tools: false } })) {
      if (c.type === 'token') text += String(c.text ?? '');
      else if (c.type === 'done') break;
    }
    return text;
  }
  ctx.memorySystem = createMemorySystem({
    dataDir, log, bus, sessions: ctx.sessions, getConfig: ctx.getConfig, isIdle: () => true, complete: completeQuick, notify: () => {},
    isUntrusted: name => isUntrustedTool(name, ctx.catalog), makeEmbedder: () => embedder,
  });
  opened.memorySystem = ctx.memorySystem;
  await ctx.memorySystem.ready;   // the cortex is reopened with the embedder before anything is written
  ctx.cortex = ctx.memorySystem.cortex;
  ctx.memory = ctx.memorySystem.memory;
  ctx.chats = ctx.memorySystem.chats;
  if (seedSetup) seedFacts(ctx.memory, setup.facts);
  ctx.memorySkill = createMemorySkill({ memory: ctx.memory, about: topic => ctx.memorySystem.about(topic), setName: name => ctx.saveConfig({ ...ctx.config, user: { ...ctx.config.user, name } }) });

  // ---- the world around the core (hosts, network, files), tasks and the catalog ----
  const hooks = {};
  const world = buildWorld({ dataDir, bus, getConfig: ctx.getConfig, setup, log, hooks });
  opened.world = world;
  Object.assign(ctx, { ...world, tools: null });
  ctx.taskStore = createTaskStore({ dir: path.join(dataDir, 'tasks'), log });
  ctx.taskStore.sweep();   // a task left running by a crash or quit is marked interrupted
  const runnerOptions = {
    store: ctx.taskStore, bus, log,
    tools: { run: (...a) => ctx.tools.run(...a), resolves: n => ctx.tools.resolves(n) },
    riskOf: n => ctx.toolList?.find(t => t.name === n || t.aliases?.includes(n))?.risk,
    canRetry: n => { const t = ctx.tools?.get?.(n); if (!t) return false; const c = toolContract(t); return c.effect === 'read' || c.idempotent; },
    confirmPending: () => ctx.confirm.pending(),
    onCancel: () => ctx.confirm.clear(),
    ledger: () => ctx.ledger,   // the one shared ledger: a task step's key goes through the same journal as a turn's call
    proactive: () => proactive,   // main.js: () => ctx.proactive, which turns detaching on; here only when a test passes one
  };
  ctx.tasks = createTaskRunner(runnerOptions);
  hooks.tasks = ctx.tasks;
  ctx.tasksSkill = createTasksSkill({ runner: ctx.tasks });
  ctx.taskTools = createTaskTools({ runner: ctx.tasks });

  const deps = {
    routines: { tokens: ctx.routineTokens }, vision: { client: ctx.vision.client, resize: async png => png }, self: ctx.self, analytics: ctx.analytics, browserLink: ctx.browserLink,
    capture: { dir: path.join(dataDir, 'pc', 'Pictures') }, memory: ctx.memory, chats: ctx.chats, cortex: ctx.cortex, playLog: ctx.playLog, getStatus: ctx.getStatus,
    fetcher: ctx.fetcher, homeWatch: ctx.homeWatch, web: ctx.web, kiwix: ctx.kiwix, wallpaperClients: () => null, getConfig: ctx.getConfig, applySettings: ctx.applySettings,
    bus, media: ctx.media, ytm: ctx.ytm, lyrics: ctx.lyrics, ytPlaylists: ctx.ytPlaylists, scheduler: ctx.scheduler, lists: ctx.lists, pc: ctx.pc, tasks: ctx.taskTools,
  };
  const loaded = loadGroups(deps);
  const groups = loaded.filter(g => !EXCLUDED_GROUPS.includes(g.id)).map(g => ({
    ...g, tools: g.tools.map(t => (t.name === 'lookup_knowledge' ? { ...t, run: async args => knowledgePassage(String(args?.query ?? '')) } : t)),
  }));
  if (extraTools.length) groups.push({ id: 'evaltest', label: 'Test-only tools of the eval harness', triggers: [{ words: extraTools.flatMap(t => [t.name, ...t.name.split('_')]), w: 3 }], tools: extraTools });
  groups.missing = loaded.missing || [];
  ctx.catalog = buildCatalog(groups);
  ctx.toolList = ctx.catalog.tools;

  // ---- faults: the tools' run() is wrapped (never the registry); the runner dispatches to the wrapped copies, and its groups hold the same copies ----
  // Who started a run: the task runner calls tools.run with its own ctx (a stepKey: tasks/runner.js), the model and the fast paths do not. wrapTools records a run
  // from inside t.run, where only this wrapper has the ctx, so the origin travels to the record through the call's async context (parallel calls cannot mix it up).
  const originOf = new AsyncLocalStorage();
  const faulted = wrapTools(ctx.toolList, scenario.faults?.tools, { record: r => record({ ...r, origin: originOf.getStore() ?? 'model' }), signal, effectOf: t => toolContract(t).effect, riskOf: t => t.risk ?? null });
  const flying = new Map();   // run id -> tool name, for the leak report (wrapTools only counts)
  let runId = 0;
  const wrapped = new Map(faulted.tools.map(t => [t.name, { ...t, run: async (args, c) => {
    const id = ++runId; flying.set(id, t.name);
    try { return await originOf.run(c?.stepKey ? 'task' : 'model', () => t.run(args, c)); } finally { flying.delete(id); }
  } }]));
  const runnerGroups = ctx.catalog.groups.map(g => ({ ...g, tools: g.tools.map(t => wrapped.get(t.name) ?? t) }));

  ctx.embedTexts = (texts, o) => ctx.memorySystem.embed(texts, o);
  ctx.ledger = createLedger({ journal: ctx.actionLog });   // the action log file of the data dir: an unknown write survives the restart step
  ctx.workmem = createWorkMem({});   // owner-only, in memory, 15 min; a restart resets it
  ctx.toolIndex = createToolIndex({ catalog: ctx.catalog, embed: ctx.embedTexts, eligible: eligibility });
  ctx.tools = createToolRunner([...wrapped.values()], { groups: runnerGroups, toolIndex: ctx.toolIndex });

  const orchestratorOptions = wireOrchestrator({ ctx, groups: ctx.catalog.groups, timeoutMs: modelTimeoutMs, log });
  const orc = createOrchestrator(orchestratorOptions);
  ctx.orc = orc;

  // The memory capture path (scheduler -> extractor) is not run by an idle timer here (too slow and nondeterministic). captureNow runs it for one chat the way
  // the scheduler would: only a chat that is ready (4+ messages, 2+ from the user, no newer summary), through the extractor, facts proposed as pending.
  const captureAc = new AbortController();
  async function captureNow(sessionId) {
    const s = ctx.sessions.load(sessionId);
    if (!s || !ctx.memorySystem.scheduler.ready(s)) return { captured: false };
    const r = await ctx.memorySystem.extractor.run(s, { signal: captureAc.signal, alive: () => !!ctx.sessions.load(sessionId) });
    return { captured: true, ...r };
  }

  let disposed = false;
  async function dispose() {
    if (disposed) return;
    disposed = true;
    captureAc.abort();
    offEvents();
    try { ctx.memorySystem.close(); } catch { /* already closed */ }
    try { require('../../../src/core/livestate/persist').flush(); } catch { /* best effort */ }
    world.cleanup();
  }

  return {
    orc, bus, sessions: ctx.sessions, tasks: ctx.tasks, taskStore: ctx.taskStore, memorySystem: ctx.memorySystem, workmem: ctx.workmem, ledger: ctx.ledger,
    catalog: ctx.catalog, tools: ctx.tools, events, dispose, captureNow, config: ctx.config, media: ctx.media, confirm: ctx.confirm, live: ctx.live,
    orchestratorKeys: Object.keys(orchestratorOptions), taskRunnerKeys: Object.keys(runnerOptions), missingGroups: groups.missing, inFlight: () => [...flying].map(([id, name]) => ({ id, name })), inFlightNames: () => [...flying.values()],
  };
}

module.exports = { buildCore, EXCLUDED_GROUPS };
