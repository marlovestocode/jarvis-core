// JARVIS core: Electron shell around src/core. Local only.
const path = require('node:path');
const fs = require('node:fs');
const { app, globalShortcut, session, Notification, clipboard, shell, dialog, nativeImage } = require('electron');

// Data in %APPDATA%\jarvis-core (JARVIS_DATA_DIR overrides it, for self-tests).
const DATA_DIR = process.env.JARVIS_DATA_DIR || path.join(app.getPath('appData'), 'jarvis-core');
app.setPath('userData', DATA_DIR);

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }
// Own identity (startup entry, notifications) instead of the generic "electron.app.Electron".
app.setAppUserModelId('jarvis.core');

// The chat is light 2D UI: software rendering skips the GPU process (~100 MB) and keeps
// the GPU free for the model. JARVIS_GPU=1 turns hardware acceleration back on.
if (process.env.JARVIS_GPU !== '1') app.disableHardwareAcceleration();
const HIDDEN = process.argv.includes('--hidden');          // started by Windows at login: tray only
const DEV_RUN = !!(process.env.JARVIS_DATA_DIR || process.env.JARVIS_SELFTEST);

const { installCrashHandlers } = require('./crash');
const { createBus } = require('../core/bus');
const { createMemWatch } = require('../core/memwatch');
const { createMetrics } = require('../core/metrics/collector');
const { loadConfig, saveConfig } = require('../core/config');
const { applyPatch } = require('../core/settings');
const { createSessionStore } = require('../core/session');
const { createRegistry } = require('../core/providers/provider');
const { NullProvider } = require('../core/providers/null-provider');
const { createOllamaProvider } = require('../core/providers/ollama');
const { createVisionClient } = require('../core/vision/client');
const { createToolRunner, eligibility } = require('../core/tools/registry');
const { createToolIndex } = require('../core/skills/toolindex');
const { createLedger } = require('../core/tools/ledger');
const { createWorkMem } = require('../core/context/workmem');
const { toolContract } = require('../core/skills/toolcards');
const brain = require('../core/brain');
const skills = require('../core/skills');
const { createHardwareProbe } = require('../core/brain/hardware');
const { createRanker } = require('../core/skills/rank');
const { instant } = require('../core/brain/instant');
const { liveIntent, liveReply } = require('../core/brain/instant-live');   // the time, the date and plain arithmetic: answered with no model call
const { runBoot } = require('../core/boot');
const { createTimerStore } = require('../core/timers/store');
const { createScheduler } = require('../core/timers/scheduler');
const { createProactiveEngine } = require('../core/proactive/engine');
const { createMonitors } = require('../core/proactive/monitors');
const timersSoon = require('../core/proactive/monitors/timers-soon');
const { createSysmonMonitor, createSysmonStats } = require('../core/proactive/monitors/sysmon-threshold');
const { createWeatherAlertsMonitor } = require('../core/proactive/monitors/weather-alerts');
const { createStockmanWatchMonitor } = require('../core/proactive/monitors/stockman-watch');
const { createLeaveByMonitor } = require('../core/proactive/monitors/leave-by');
const { createTripWatchMonitor } = require('../core/proactive/monitors/trip-watch');
const { createHomeWatch } = require('../core/knowledge/weather-watch');
const { createRadarProvider } = require('../core/knowledge/radar');
const { createSkillTracker } = require('../core/knowledge/weather-skill');
const { createFollowedTeamsMonitor } = require('../core/proactive/monitors/followed-teams');
const { createLowBatteryMonitor } = require('../core/proactive/monitors/low-battery');
const { createTaskDoneMonitor } = require('../core/proactive/monitors/task-done');
const { getAlerts, getWeather, formatWeather } = require('../core/knowledge/weather');
const { getScores } = require('../core/knowledge/sports');
const { resolvePlace } = require('../core/knowledge/location');
const { createSkyLab } = require('../core/space/skylab-control');
const { createPcHost, SCRIPT: PC_HOST_SCRIPT } = require('../core/pc/host');
const { buildAllowlist } = require('../core/pc/apps');
const { createConfirm } = require('../core/pc/confirm');
const { createActionLog } = require('../core/pc/actions-log');
const { createTaskStore } = require('../core/tasks/store');
const { createTaskRunner } = require('../core/tasks/runner');
const { createAssembler } = require('../core/context/assemble');
const { liveProvider, taskProvider } = require('../core/context/providers');
const { createTasksSkill } = require('../core/tasks/skill');
const { createBrief } = require('../core/brief');
const { createBriefSkill } = require('../core/skills/brief');
const { createFirstWake } = require('../core/brief/firstwake');
const { createRoutineStore } = require('../core/routines/store');
const { createTokens } = require('../core/routines/close-tool');
const { createRoutineRunner } = require('../core/routines/run');
const { createRoutinesSkill } = require('../core/routines/skill');
const { takeSnapshot, undoSnapshot } = require('../core/routines/snapshot');
const { matchText } = require('../core/media/rank');
const { createTaskTools } = require('../core/tools/tasks');
const { createOrchestrator } = require('../core/orchestrator');
const { createLiveState, liveLine } = require('../core/livestate');
const { timersSource } = require('../core/livestate/sources');
const livePersist = require('../core/livestate/persist');
const { createActiveWindow } = require('../core/livestate/active-window');
const { createPolicy } = require('../core/net/policy');
const { createDiscordAlerts } = require('../core/net/discord');
const { createFetcher } = require('../core/net/fetcher');
const { createPublicFetch } = require('../core/net/public-fetch');
const { createLocalBridges } = require('../core/net/local-bridges');
const { createWebAudit } = require('../core/web/audit');
const { createWeb } = require('../core/web/service');
const { createKiwix } = require('../core/knowledge/kiwix');
const { startBridge } = require('../core/bridge');
const { createSummaryService } = require('../core/globe/summary');
const { describeView } = require('../core/globe/entity');
const { createActivityJournal, explainMessages } = require('../core/activity/journal');
const { createEngineRegistries } = require('../core/voice/engines');
const { createSpeechHost, windowsTts, windowsStt, windowsWake } = require('../core/voice/windows-speech');
const { createVoiceController } = require('../core/voice/controller');
const { createWhisperStt, whisperModelPath, pickSttModel } = require('../core/voice/whisper');
const { sttPrompt, withTerms } = require('../core/voice/stt-prompt');
const { createPiperTts } = require('../core/voice/piper');
const { createKokoroTts } = require('../core/voice/kokoro');
const { createKokoroProcess } = require('../core/voice/kokoro-process');
const { createModelVad } = require('../core/voice/vad-model');
const { createEnginePick } = require('../core/voice/engine-pick');
const { createSileroProvider } = require('../core/voice/silero-provider');
const { chime } = require('../core/voice/chime');
const { createMediaService } = require('../core/media/service');
const { createMediaSkill } = require('../core/media/skill');
const { createRadioControl } = require('../core/tools/globe');
const { createLyrics } = require('../core/lyrics/service');
const { createLyricsSkill } = require('../core/lyrics/skill');
const { loadToken: loadGeniusToken } = require('../core/lyrics/genius');
const { promptLine: mediaPromptLine } = require('../core/media/say');
const { pressKey } = require('../core/tools/media');
const { startYtMusicLink } = require('../core/media/ytmusic-link');
const { loadOrCreateLinkKey } = require('../core/media/link-key');
const { createYtMusic } = require('../core/media/ytmusic');
const { createYtPlaylists } = require('../core/media/ytplaylists');
const { createWallpaperMedia } = require('../core/media/wallpaper');
const { createViewState } = require('../core/globe/view-state');
const { createMcpRoute } = require('../mcp/route');
const { createMcpRecords } = require('../mcp/tools');
const { createSettings: createMcpSettings } = require('../mcp/settings');
const { writeLink, removeLink } = require('../mcp/link');
const { createSpeaker } = require('../core/voice/speaker/speaker');
const { createScoreLog } = require('../core/voice/speaker/score-log');
const { enrollVoice, recordPhrase, finishEnroll, cancelEnroll } = require('../core/voice/speaker/enroll');
const { createPlayLog } = require('../core/music/log');
const { createMemorySystem } = require('../core/memory/system');
const { isUntrustedTool, isSummaryExcluded } = require('../core/brain/guard');
const { createMemorySkill } = require('../core/memory/skill');
const { clarify } = require('../core/skills/clarify');
const { resolve: resolveDialect } = require('../core/voice/dialect');
const os = require('node:os');
const { registerHotkeys } = require('./hotkeys');
const { createMic } = require('./mic');
const { guardWebContents } = require('./guard');
const { createStartup } = require('./startup');
const { createWindows } = require('./windows');
const { createTray } = require('./tray');
const { registerIpc } = require('./ipc');
const { selfChecks } = require('./checks');
const { sysmonUp } = require('../core/net/services');

const version = require('../../package.json').version;
const LOG_FILE = path.join(DATA_DIR, 'jarvis.log');
// append-only text files stay small: past 512 KB the file becomes <file>.old (one generation) and a new one starts
function rotateIfBig(file) {
  if (fs.existsSync(file) && fs.statSync(file).size > 512 * 1024) fs.renameSync(file, file + '.old');
}

const configLog = [];   // what the first config load refused or migrated; written to the log once ctx.log exists
const ctx = {
  dataDir: DATA_DIR,
  version,
  startedAt: Date.now(),
  bootLog: [],   // every boot stage result, for the self-check
  config: loadConfig(DATA_DIR, { log: line => configLog.push(line) }),
  sessionId: null,
  hotkeys: { failed: [], registered: [] },
  bridge: null,
  voice: null,
  log: (...a) => {
    const line = `${new Date().toISOString()}  ${a.map(x => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')}`;
    console.log('[jarvis]', ...a);
    // started by Task Scheduler there is no console: keep a small log next to the config
    try {
      rotateIfBig(LOG_FILE);
      fs.appendFileSync(LOG_FILE, line + '\n');
    } catch { /* logging must never break the app */ }
  },
};

ctx.bus = createBus({ onError: err => ctx.log('listener error:', err?.message) });
for (const line of configLog) ctx.log(line);
// the one writer of the legacy 'state' event; turns, voice and the mic write their own channels (core/presence.js)
const { createPresence } = require('../core/presence');
ctx.presence = createPresence({ bus: ctx.bus });
// JARVIS's own numbers (turns, skill calls, errors, memory, connections), kept as small facts in <data>/metrics. Local only; read by the
// analytics dashboard (core/bridge.js serves it) and by the analytics_summary tool. No conversation text is stored.
const seenUp = {};   // a connection that never came up (no extension, no wallpaper) is "not in use", not "down": it is sampled only after its first time up
const upSample = (name, up) => { if (up === null || up === undefined) return undefined; if (up) seenUp[name] = true; return seenUp[name] ? !!up : undefined; };
// which linked services are up right now (undefined = never came up, so "not in use"); the metrics sample and the settings health strip share it
function serviceHealth() {
  const svc = {
    ollama: upSample('ollama', ctx.providers.get('ollama')?.health?.().ok),
    ytmusic: upSample('ytmusic', ctx.ytmLink?.connected),
    wallpaper: upSample('wallpaper', ctx.bridge ? ctx.bridge.clients() > 0 : null),
    speechHost: ctx.speechHost ? !ctx.speechHost.health().gaveUp : undefined,
    mediaHost: ctx.mediaHost ? !ctx.mediaHost.health().gaveUp : undefined,
    pcHost: ctx.pcHostProc ? !ctx.pcHostProc.health().gaveUp : undefined,
  };
  const out = {};
  for (const [k, v] of Object.entries(svc)) if (v !== undefined) out[k] = v;
  return out;
}
ctx.serviceHealth = serviceHealth;
function metricsSample() {
  const out = {};
  try { const c = ctx.cortex?.stats?.(); if (c) { out.cortexNodes = c.nodes; out.cortexBytes = c.bytes; out.cortexEvents = c.events; } } catch { /* the store may be closed */ }
  // nodes per kind and events per kind (CL-0115): a writer that stopped shows as a flat line
  try {
    const k = ctx.cortex?.census?.();
    if (k) {
      out.cortexKinds = Object.fromEntries(Object.entries(k.nodes).map(([kind, st]) => [kind, Object.values(st).reduce((a, b) => a + b, 0)]));
      out.cortexEventKinds = Object.fromEntries(Object.entries(k.events).map(([kind, e]) => [kind, e.n]));
      out.memoryPending = k.nodes.fact?.pending || 0;
    }
  } catch { /* the store may be closed */ }
  try { out.plays = ctx.playLog?.count?.(); } catch { /* not ready */ }
  const svc = serviceHealth();
  if (Object.keys(svc).length) out.svc = svc;
  return out;
}
ctx.metrics = createMetrics({ dir: path.join(DATA_DIR, 'metrics'), bus: ctx.bus, log: ctx.log, groupOf: name => ctx.catalog?.groupOf?.(name) ?? null, sample: metricsSample });
const DASH = path.join(__dirname, '../ui/dashboard');
const readUi = f => { try { return fs.readFileSync(path.join(DASH, '..', f)); } catch { return null; } };
const readDash = f => { try { return fs.readFileSync(path.join(DASH, f)); } catch { return Buffer.from(''); } };
ctx.openDashboard = async ({ range = 'day' } = {}) => {
  if (!ctx.bridge) return null;
  const url = `http://127.0.0.1:${ctx.bridge.port}/ai/dashboard?range=${encodeURIComponent(range)}`;
  await shell.openExternal(url);
  return url;
};
// the StockMan page (src/ui/stockman) is served by the same bridge at /ai/stockman; its files and numbers come from the stockman plugin's route (core/stockman/plugin.js)
ctx.openStockman = async () => {
  if (!ctx.bridge) return null;
  const url = `http://127.0.0.1:${ctx.bridge.port}/ai/stockman`;
  await shell.openExternal(url);
  return url;
};
// deleting a chat (or the prune of the oldest files) also removes its summary from the cortex
ctx.sessions = createSessionStore(DATA_DIR, { onRemove: id => ctx.memorySystem?.onChatRemoved(id) });
// what JARVIS did, turn by turn, for the wallpaper's Activity panel (bridge GET /ai/activity); in memory only
ctx.activity = createActivityJournal({ bus: ctx.bus, sessions: ctx.sessions, toolPrivacy: name => { const t = ctx.catalog?.byName?.get(name)?.tool; return t ? { redact: t.journalRedact, hide: t.summaryExclude === true } : null; } });
ctx.providers = createRegistry();
ctx.providers.add(NullProvider);
ctx.providers.add(createOllamaProvider({ getConfig: () => ctx.config, log: ctx.log }));
// every model call takes the one slot by lane (voice > text > remote > background): a turn never waits behind the memory summariser, which yields
const { createArbiter } = require('../core/turn/arbiter');
ctx.arbiter = createArbiter();
ctx.providers = ctx.arbiter.wrapRegistry(ctx.providers);   // get(id) now returns an arbitrated provider (a new view each call: never compare them); add()/list() unchanged
ctx.hardware = createHardwareProbe();
ctx.getConfig = () => ctx.config;
ctx.saveConfig = next => { saveConfig(DATA_DIR, next); ctx.config = loadConfig(DATA_DIR, { log: ctx.log }); return ctx.config; };

// What jarvis_status reports: this PC plus the live state of every JARVIS part.
async function jarvisStatus() {
  const c = ctx.config;
  const p = ctx.providers.get(c.provider) || ctx.providers.get('null');
  let model = p.label;
  if (c.provider === 'ollama') model = `${c.ollama.model}${c.ollama.auto ? ` (quick chat: ${c.ollama.fastModel})` : ''} via Ollama`;
  let sysmon = 'not running';
  sysmon = (await sysmonUp(fetch, 800)) ? 'running' : 'not running';
  return {
    ...(await ctx.hardware.get()),
    model,
    sysmon,
    youtubeMusic: ctx.ytmLink.connected ? 'extension connected' : 'extension not connected',
    wallpaper: ctx.bridge ? (ctx.bridge.clients() ? 'linked to the core' : 'not connected') : 'bridge off',
    voice: `speech-to-text ${c.engines.stt}, text-to-speech ${c.engines.tts}, wake word ${c.wakeEnabled ? 'on' : 'off'}`,
    hotkeys: ctx.hotkeys.failed.length ? `taken: ${ctx.hotkeys.failed.join(', ')}` : `chat ${c.hotkeys.chat}, voice ${c.hotkeys.voice}`,
  };
}
ctx.fetcher = createFetcher({ policy: createPolicy(ctx.getConfig), bus: ctx.bus, cacheDir: path.join(DATA_DIR, 'cache') });
// core's read path to the wallpaper's own bridges on 127.0.0.1 (globe questions); the public fetcher refuses loopback by design
ctx.localBridges = createLocalBridges({ enabled: () => ctx.getConfig().online?.enabled !== false });
// phone alerts (CL-0099): failures and the daily summary to the user's own Discord channel; needs online.alerts true AND JARVIS_DISCORD_WEBHOOK in the environment
ctx.alerts = createDiscordAlerts({ policy: createPolicy(ctx.getConfig), log: ctx.log });
ctx.alertNow = async text => (ctx.getConfig().online?.alerts === true && ctx.alerts.configured() ? ctx.alerts.send(text) : { ok: false, reason: 'alerts are off' });
ctx.alert = text => { if (ctx.getConfig().online?.alerts === true && ctx.alerts.configured()) ctx.alerts.send(text).then(r => { if (!r.ok) ctx.log(`alerts: not sent (${r.reason})`); }); };
// home weather threat: several models weighted by how well each did at home, plus NWS warnings; each refresh goes to the wallpaper as a 'weather' event
const skillFile = path.join(DATA_DIR, 'weather-skill.json');
ctx.homeWatch = createHomeWatch({ fetcher: ctx.fetcher, getConfig: ctx.getConfig, bus: ctx.bus, tracker: createSkillTracker({ load: () => { try { return JSON.parse(fs.readFileSync(skillFile, 'utf8')); } catch { return null; } }, save: st => { try { fs.writeFileSync(skillFile, JSON.stringify(st)); } catch { /* optional */ } } }) });
{ const tick = () => { if (ctx.getConfig().online?.enabled !== false && ctx.getConfig().online?.weather !== false) ctx.homeWatch.refresh().catch(() => {}); }; setTimeout(tick, 20000).unref?.(); setInterval(tick, 10 * 60000).unref?.(); }
// general web search: every search and page goes into web-activity.jsonl (tray → Web activity log) and shows as a source chip in the chat
ctx.webAudit = createWebAudit({ file: path.join(DATA_DIR, 'web-activity.jsonl'), bus: ctx.bus, log: ctx.log });
ctx.web = createWeb({ publicFetch: createPublicFetch(), audit: ctx.webAudit, getConfig: ctx.getConfig });
ctx.bus.on('web', e => { if (e.ok) ctx.bus.emit('net', { source: 'web', host: e.host || 'duckduckgo.com', ok: true, ms: e.ms || 0, cached: false, ageMs: 0 }); });
ctx.kiwix = createKiwix({ exe: path.join(__dirname, '../../engines/kiwix/kiwix-serve.exe'), zimDir: () => ctx.getConfig().library.dir, log: ctx.log });
// Media: what is playing and its controls, read from Windows by one PowerShell host (src/core/media).
// Media keys through sysmon remain the fallback when the host cannot run.
ctx.mediaHost = createSpeechHost({ script: path.join(__dirname, '../core/media/media-host.ps1'), log: ctx.log, name: 'media host' });
ctx.media = createMediaService({ request: (cmd, args, o) => ctx.mediaHost.request(cmd, args, o), keys: key => pressKey(fetch, key), log: ctx.log });
// YouTube Music: the JARVIS Chrome extension connects here (127.0.0.1:47830, extension origin only)
// every finished play the extension reports goes into the local listening log (music_stats)
ctx.playLog = createPlayLog({ file: path.join(DATA_DIR, 'music-plays.jsonl'), getConfig: ctx.getConfig, log: ctx.log });
let lastLinkToast = 0;
ctx.notify = (title, body) => {
  if (Date.now() - lastLinkToast < 10 * 60 * 1000) return;   // a stale extension retries all day: one toast per ten minutes
  lastLinkToast = Date.now();
  if (Notification.isSupported()) new Notification({ title, body, silent: true }).show();
};
ctx.linkKey = loadOrCreateLinkKey(path.join(DATA_DIR, 'link.key'), { log: ctx.log });
ctx.ytmLink = startYtMusicLink({ log: ctx.log, secret: ctx.linkKey, onReject: r => ctx.notify?.('YouTube Music extension is not connected', r.legacy ? 'It is an old version. Reload it in chrome://extensions, then paste the link key from the JARVIS tray menu into its popup.' : 'Its link key does not match. Copy it again from the JARVIS tray menu into the extension popup.'), onChange: connected => { ctx.ytPlaylists?.onLink(connected); ctx.metrics?.add({ k: 'conn', service: 'ytmusic', up: !!connected }); }, onPlay: e => ctx.playLog.add(e),
  // the extension kept the music going (or left a notice alone): written to the log and put on the bus for the metrics
  onPrompt: p => { ctx.log(`youtube prompt: ${p.confirmed ? 'confirmed' : 'left alone'} ${p.kind}${p.label ? ` ("${p.label}")` : ''}${p.reason ? ` - ${p.reason}` : ''}`); ctx.bus.emit('ytprompt', p); } });
// Chrome blocks the page's own play() until the tab has had a click; the Windows media "play" counts as a user action
ctx.ytm = createYtMusic({ link: ctx.ytmLink, resume: async () => { const r = await ctx.media.act({ action: 'play', app: 'youtube' }); return !!r?.ok && r.verified !== false; } });
// the user's own playlists, read live through the extension (library hint kept on disk for the prompt)
ctx.ytPlaylists = createYtPlaylists({ link: ctx.ytmLink, ytm: ctx.ytm, getConfig: ctx.getConfig, file: path.join(DATA_DIR, 'cache', 'ytm-library.json'), journalFile: path.join(DATA_DIR, 'ytm-undo.json'), log: ctx.log });
// Lyrics: LRCLIB for the text, Genius (token in <data>/genius.token) only to name a song from a remembered line
ctx.lyrics = createLyrics({ fetcher: ctx.fetcher, ytm: ctx.ytm, media: ctx.media, getToken: () => loadGeniusToken(DATA_DIR), log: ctx.log });
ctx.lyricsSkill = createLyricsSkill({ lyrics: ctx.lyrics, ytm: ctx.ytm, getConfig: ctx.getConfig });
// a bare "stop" also stops the wallpaper's radio while its view state says one plays (ctx.viewState and the bridge are made further down, so they are read lazily)
ctx.mediaSkill = createMediaSkill({ service: ctx.media, ytm: ctx.ytm, ytPlaylists: ctx.ytPlaylists,
  radio: createRadioControl({ bus: ctx.bus, wallpaperClients: () => (ctx.bridge ? ctx.bridge.clients() : null), viewState: { current: () => (ctx.viewState ? ctx.viewState.current() : null) } }) });
// the wallpaper's music player: YouTube Music's state as 'media' events while a wallpaper listens, its controls, queue and save
// to playlist (served by the bridge; started once the bridge is up, below)
ctx.wallpaperMedia = createWallpaperMedia({ bus: ctx.bus, ytm: ctx.ytm, media: ctx.media, ytPlaylists: ctx.ytPlaylists, log: ctx.log });
// what the wallpaper is showing (mode, camera centre, layers, selection), posted to the bridge: in memory only, null once 30 s old
ctx.viewState = createViewState();
if (!DEV_RUN) ctx.media.state().catch(err => ctx.log('media host:', err.message));   // warm up: the first read compiles Core Audio (~0.8 s)
// Long-term memory on the cortex (<data>/cortex.db, cortex wave 1): facts and their review queue, people/pets/places,
// one summary per chat. memory.json is imported once and renamed. Capture and consolidation run only while idle:
// no turn in flight, voice not listening or speaking, 30 s since the last turn.
let lastActivity = Date.now();
const memoryIdle = () => !ctx.orchestrator?.busy && !ctx.presence.presence().busy && Date.now() - lastActivity >= 30000;
// the chat model answers the extractor (quick tier, no thinking); runs only when idle, so it never competes with a turn
async function completeQuick(messages, { signal } = {}) {
  const p = ctx.providers.get(ctx.config.provider);
  if (!p || p.id === 'null') throw new Error('no model chosen');
  let text = '';
  for await (const c of p.chat({ messages, signal, hints: { tier: 'fast', think: false, tools: false } })) {
    if (c.type === 'token') text += String(c.text ?? '');
    else if (c.type === 'done') break;
  }
  return text;
}
ctx.memorySystem = createMemorySystem({
  dataDir: DATA_DIR, log: ctx.log, bus: ctx.bus, sessions: ctx.sessions, getConfig: ctx.getConfig, isIdle: memoryIdle, complete: completeQuick,
  notify: (title, body) => { if (Notification.isSupported()) new Notification({ title, body, silent: true }).show(); },
  isUntrusted: name => isUntrustedTool(name, ctx.catalog) || isSummaryExcluded(name, ctx.catalog),   // the extractor drops the assistant's words of such a turn
  isPrivate: name => isSummaryExcluded(name, ctx.catalog),   // ...and the user's own words of a turn that read back something private (a saved address)
});
ctx.cortex = ctx.memorySystem.cortex;
ctx.memory = ctx.memorySystem.memory;
ctx.chats = ctx.memorySystem.chats;
ctx.onSessionSwitch = prev => ctx.memorySystem.scheduler.onSwitch(prev);
ctx.embedder = { status: () => ctx.memorySystem.embedderStatus(), install: () => ctx.memorySystem.installEmbedder() };
// Settings → Memory dialogs: the download confirm names the model and its size; files only where the user picks
const settingsWin = () => (ctx.windows?.settings && !ctx.windows.settings.isDestroyed() ? ctx.windows.settings : null);
const withWin = (fn, o) => (settingsWin() ? fn(settingsWin(), o) : fn(o));
ctx.dialog = {
  confirm: async message => (await withWin(dialog.showMessageBox, { type: 'question', buttons: ['Download', 'Cancel'], defaultId: 1, cancelId: 1, message, detail: 'It goes into your local Ollama. Nothing else leaves this PC.' })).response === 0,
  saveFile: async name => { const r = await withWin(dialog.showSaveDialog, { defaultPath: path.join(app.getPath('documents'), name), filters: [{ name: 'JSON', extensions: ['json'] }] }); return r.canceled ? null : r.filePath; },
  openFile: async () => { const r = await withWin(dialog.showOpenDialog, { properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }] }); return r.canceled ? null : r.filePaths[0]; },
};
ctx.memorySkill = createMemorySkill({ memory: ctx.memory, about: topic => ctx.memorySystem.about(topic), setName: name => ctx.saveConfig({ ...ctx.config, user: { ...ctx.config.user, name } }) });
// What JARVIS can do right now, from live state: the model must not deny these or claim what is not here.
function capsLine() {
  const c = ctx.config, on = v => (v ? 'on' : 'off');
  return [
    `wake word "Jarvis" is ${on(c.wakeEnabled)} (also the voice hotkey ${c.hotkeys.voice})`,
    `recognises the owner's voice: ${ctx.speaker.enrolled() ? (c.speakerGate ? `enrolled, ${c.speakerMode} mode${(ctx.speaker.recent?.() || []).length ? `, last scores ${ctx.speaker.recent().slice(-3).map(x => x.score).join(', ')}` : ''}` : 'enrolled, gate off') : 'not enrolled'}`,
    `YouTube Music extension: ${ctx.ytmLink.connected ? 'connected' : 'not connected'}`,
    `listening log: ${c.music.logPlays ? `${ctx.playLog.count()} plays recorded${ctx.playLog.since() ? ` since ${new Date(ctx.playLog.since()).toLocaleDateString(ctx.config.speech.dateOrder === 'dmy' ? 'en-GB' : 'en-US')}` : ''}` : 'off'} (music_stats tool)`,
    skills.capsLine(ctx.catalog, { browser: !c.browser.enabled ? 'off' : ctx.ytmLink.connected ? 'connected' : 'not connected' }),   // every skill group; risky PC actions ask the user first, timers are spoken when they fire
    `speech-to-text ${c.engines.stt}${c.sttGpu ? ' on GPU' : ''}, saved memory of the user`,
  ].join('; ') + '.';
}
function userInfo() {
  const c = ctx.config;
  return {
    name: c.user.name, about: c.user.about, city: c.location.city, units: c.location.units,
    teams: c.sports.follow.map(f => f.team), playlists: ctx.ytPlaylists.count?.() || 0, voiceEnrolled: ctx.speaker.enrolled(),
  };
}
// timers, alarms and reminders: <data>/timers.json; firing puts 'timer' on the bus (started in the boot stage)
// PC control: one PowerShell host for apps/windows/Recycle Bin; risky actions wait for the user's yes
ctx.pcHostProc = createSpeechHost({ script: PC_HOST_SCRIPT, log: ctx.log, name: 'pc host' });
ctx.pcHost = createPcHost({ request: (cmd, args, o) => ctx.pcHostProc.request(cmd, args, o) });
ctx.pcStartApps = null;   // Start menu list, read at boot and then every 10 minutes when asked
ctx.pcStartAt = 0;
async function pcAllowlist() {
  if (!ctx.pcStartApps || Date.now() - ctx.pcStartAt > 600000) {
    try { ctx.pcStartApps = await ctx.pcHost.startApps(); ctx.pcStartAt = Date.now(); } catch (err) { ctx.log('start menu apps:', err.message); ctx.pcStartApps = ctx.pcStartApps || []; }
  }
  return buildAllowlist(ctx.pcStartApps, ctx.config.pc.apps);
}
ctx.pcAllowlist = pcAllowlist;
// the user's own folders, where Windows really keeps them (Documents may live in OneDrive)
ctx.pcRoots = [app.getPath('desktop'), app.getPath('documents'), app.getPath('downloads'), path.join(app.getPath('home'), 'Projects')];
ctx.actionLog = createActionLog({ file: path.join(DATA_DIR, 'actions.log'), log: ctx.log });
ctx.confirm = createConfirm({ actionLog: ctx.actionLog, onResolved: r => ctx.tasks?.onConfirmResolved(r), onReasked: r => ctx.tasks?.onConfirmReasked(r) });   // a task step waiting on this yes/no hears the outcome
ctx.timerStore = createTimerStore({ file: path.join(DATA_DIR, 'timers.json'), log: ctx.log });
// each fired one says where it rings (timers/sync.js ringFor): 'phone' when you are away from the PC and the phone has it, so the PC stays quiet
ctx.scheduler = createScheduler({ store: ctx.timerStore, bus: { emit: (name, ev) => ctx.bus.emit(name, name === 'timer' ? { ...ev, ringOn: ctx.timerSync ? ctx.timerSync.ringFor(ev) : 'pc' } : ev) }, log: ctx.log });
// Plugins (core/plugins): parts that join jarvis through one manifest instead of hand wiring here. Listed in boot order; each one's create() runs where
// its hand wiring used to. stockman: the engine child process, the cortex writer, its skill group, the dashboard route, its boot stage, the hourly
// report and the shutdown hooks (core/stockman/plugin.js). lists: the named lists store and group (core/lists/plugin.js). trips: drive plans, the car, saved
// places and the commute, with their one-minute watch and the wallpaper routes (core/trips/plugin.js). A failing plugin is
// logged as "<id> unavailable" and leaves jarvis without it.
ctx.plugins = require('../core/plugins/host').createPluginHost({ ctx, log: ctx.log })
  .use(require('../core/lists/plugin').listsPlugin)
  .use(require('../core/stockman/plugin').stockmanPlugin)
  .use(require('../core/trips/plugin').tripsPlugin);
ctx.plugins.create();
// Saved multi-step tasks (src/core/tasks): steps run through ctx.tools, which is built after the catalog, so it is read lazily.
// Any failure here leaves JARVIS without task tools, as before.
try {
  ctx.taskStore = createTaskStore({ dir: path.join(DATA_DIR, 'tasks'), log: ctx.log });
  ctx.taskStore.sweep();   // a task left running by a crash or quit is marked interrupted
  ctx.tasks = createTaskRunner({
    store: ctx.taskStore, bus: ctx.bus, log: ctx.log,
    tools: { run: (...a) => ctx.tools.run(...a), resolves: n => ctx.tools.resolves(n) },
    riskOf: n => ctx.toolList?.find(t => t.name === n || t.aliases?.includes(n))?.risk,
    // a step is retried only when its tool reads or is idempotent: a write that may have happened is never repeated
    canRetry: n => { const t = ctx.tools?.get?.(n); if (!t) return false; const c = toolContract(t); return c.effect === 'read' || c.idempotent; },
    confirmPending: () => ctx.confirm.pending(),
    onCancel: () => ctx.confirm.clear(),   // a cancelled task's question must not stay answerable
    // built later in this file, so passed as getters: step keys go through the shared ledger/journal, and a detached task
    // announces its end (done, failed, needs your yes) through the proactive engine. Passing `proactive` is what turns detaching on.
    ledger: () => ctx.ledger,
    proactive: () => ctx.proactive,
    // a phone_ask step waiting on the owner: an inbox item 'task-phone' and the push ping (ctx.phoneNotify is set once the phone app is built)
    phoneNotify: item => ctx.phoneNotify?.(item),
  });
  ctx.tasksSkill = createTasksSkill({ runner: ctx.tasks });
  ctx.taskTools = createTaskTools({ runner: ctx.tasks });
} catch (err) { ctx.log('tasks unavailable:', err?.message || err); ctx.tasks = null; ctx.tasksSkill = null; ctx.taskTools = null; }
// JARVIS's own introspection tools: the checks read ctx live each time they run (src/main/checks.js)
const self = { getChecks: () => selfChecks(ctx), about: () => ({ version, electron: process.versions.electron, node: process.versions.node, startedAt: ctx.startedAt, dataDir: DATA_DIR, model: (() => { try { return ctx.getConfig()?.ollama?.model || ''; } catch { return ''; } })(), embedder: (() => { try { return ctx.cortex?.health?.()?.embedder || null; } catch { return null; } })() }), logFile: LOG_FILE, dataDir: DATA_DIR };
ctx.vision = createVisionClient({ getConfig: () => ctx.config, contextFor: n => ctx.providers?.get?.('ollama')?.contextFor?.(n) });
// shrink big captures before the model sees them: fewer image tokens, faster answers
const visionResize = async png => {
  const img = nativeImage.createFromBuffer(png);
  const { width, height } = img.getSize();
  const k = (Number(ctx.config.vision?.maxEdge) || 1024) / Math.max(width, height);
  return k >= 1 ? png : img.resize({ width: Math.round(width * k), height: Math.round(height * k), quality: 'best' }).toPNG();
};
ctx.routineTokens = createTokens();
// Sky Lab by voice: one instance for the sky_lab tool, the fast path that steers an open view and the tour narrator. The narrator speaks only
// while proactive speech is on and nothing else is talking or waiting on the user (voice, live and bridge are made further down: read lazily)
ctx.skylab = createSkyLab({ bus: ctx.bus, wallpaperClients: () => (ctx.bridge ? ctx.bridge.clients() : null), viewState: ctx.viewState, fetcher: ctx.fetcher, getConfig: ctx.getConfig, resolvePlace,
  say: text => (ctx.voice ? ctx.voice.announce(text) : false),
  canSpeak: () => { const p = ctx.getConfig().proactive || {}; const s = ctx.live ? ctx.live.snapshot() : {}; return p.enabled !== false && !p.dnd && !s.confirm && !['listening', 'thinking', 'speaking'].includes(s.voice); } });
// lines Jarvis puts on the phone app's weather card (phone_card tool): one store for the tool and the phone server, in memory only
ctx.phoneGlance = require('../core/phone/glance').createGlance();
ctx.catalog = brain.defaultCatalog({ phoneGlance: ctx.phoneGlance, skylab: ctx.skylab, routines: { tokens: ctx.routineTokens }, vision: { client: ctx.vision, resize: visionResize }, self, analytics: { metrics: ctx.metrics, openDashboard: ctx.openDashboard }, browserLink: ctx.ytmLink, capture: { dir: path.join(app.getPath('pictures'), 'JARVIS') }, memory: ctx.memory, chats: ctx.chats, cortex: ctx.cortex, playLog: ctx.playLog, getStatus: jarvisStatus, fetcher: ctx.fetcher, localBridges: ctx.localBridges, viewState: ctx.viewState, homeWatch: ctx.homeWatch, web: ctx.web, webEmbed: (texts, o) => ctx.memorySystem.embed(texts, o), kiwix: ctx.kiwix, wallpaperClients: () => (ctx.bridge ? ctx.bridge.clients() : null), getConfig: ctx.getConfig, applySettings: patch => { const { config, errors } = applyPatch(ctx.config, patch, { providers: ctx.providers, engines: ctx.engines }); ctx.saveConfig(config); return errors; }, bus: ctx.bus, media: ctx.media, ytm: ctx.ytm, lyrics: ctx.lyrics, ytPlaylists: ctx.ytPlaylists, scheduler: ctx.scheduler, pc: { host: ctx.pcHost, getAllowlist: pcAllowlist, roots: ctx.pcRoots, confirm: ctx.confirm, actionLog: ctx.actionLog }, ...(ctx.taskTools ? { tasks: ctx.taskTools } : {}), ...ctx.plugins.catalogDeps() });
ctx.toolList = ctx.catalog.tools;
for (const m of ctx.catalog.missing) if (m.error) ctx.log(`skill group ${m.id} failed to load: ${m.error}`);
// tool discovery: embeddings come from the memory system's embedder (none installed: lexical only, within 250 ms)
const embedTexts = (texts, o) => ctx.memorySystem.embed(texts, o);
ctx.ledger = createLedger({ journal: ctx.actionLog });   // one append-only file (<data>/actions.log): effectful calls survive a restart; an unknown stays for 24 h
ctx.workmem = createWorkMem({});   // owner-only, in memory, 15 min: what "that file" and "continue" refer to
ctx.toolIndex = createToolIndex({ catalog: ctx.catalog, embed: embedTexts, eligible: eligibility });
// a resident's own lists, timers, trips and chat history (src/core/people, plan docs/superpowers/plans/2026-12-05-phone-resident.md): a household
// turn (her paired phone) runs the personal tools on these only; her fired timers go to her phone's inbox, never the PC's voice
ctx.people = require('../core/people').createPeople({ dataDir: DATA_DIR, log: ctx.log, trips: () => ctx.trips || null, notify: (text, kind, person) => ctx.phone?.notify(text, kind, person) });
// one set of timers for the PC and the phone app (timers/sync.js): a resident's phone gets her own. "At the PC" is input in the last 2 minutes
// with the screen unlocked (Electron's idle state), so a timer rings where you are.
ctx.timerSync = require('../core/timers/sync').createTimerSync({
  schedulerFor: device => (device?.role === 'resident' ? ctx.people.for(device.person).scheduler : ctx.scheduler),
  atPc: () => require('electron').powerMonitor.getSystemIdleState(120) === 'active',
  log: ctx.log,
});
ctx.tools = createToolRunner(ctx.toolList, { groups: ctx.catalog.groups, toolIndex: ctx.toolIndex, personal: person => ctx.people.for(person).tools, homeCity: () => ctx.config?.location?.city });
// saved routines: stored steps run by the task runner; the fast path below matches their names
ctx.routineStore = createRoutineStore({ file: path.join(DATA_DIR, 'routines.json'), log: ctx.log });
ctx.routines = ctx.tasks ? createRoutineRunner({
  store: ctx.routineStore, runner: ctx.tasks, confirm: ctx.confirm, tokens: ctx.routineTokens, log: ctx.log,
  snapshot: ({ steps }) => takeSnapshot({ host: ctx.pcHost, media: ctx.media, steps, isOpen: async name => (await ctx.pcHost.windows()).some(w => matchText(name, w.app) >= 0.6) }),
  undo: ({ snapshot }) => undoSnapshot({ host: ctx.pcHost, media: ctx.media, snapshot, openApp: async name => { const r = await ctx.tools.run('open_app', { name }, { turn: { source: 'routine', tainted: false } }); if (!r.ok) throw new Error(r.text); } }),
}) : null;
ctx.routinesSkill = ctx.routines ? createRoutinesSkill({ store: ctx.routineStore, routines: ctx.routines }) : null;
// morning brief: a text built from read-only tools; spoken on the phrase, or on the first wake of the day (wired below)
ctx.brief = createBrief({ tools: ctx.tools, getConfig: ctx.getConfig });
ctx.briefSkill = createBriefSkill({ brief: ctx.brief });
// which tool a request is about, ranked from the tools' own text and from the requests that worked before (this run): the model sees the likeliest tools first
const toolRanker = createRanker(ctx.toolList);
// a request that names nothing to act on, or something JARVIS has no tool for, is answered here instead of guessed at by the model
const askOrDecline = (text, o) => { const c = clarify(text, o); if (!c) return null; ctx.bus.emit('clarify', { kind: c.kind, reason: c.reason }); return { reply: c.reply, ok: true, ask: c.kind === 'ask' }; };
// the timers that are set and the PC's load: the tool runs and its result is the answer; any failure leaves it to the model
const liveInstant = async (text, o = {}) => {
  const i = liveIntent(text);
  if (!i) return null;
  let r;
  try { r = await ctx.tools.run(i.tool, {}, { turn: { source: o.source || 'text', tainted: false } }); } catch { return null; }
  const reply = r?.ok ? liveReply(i, r.text) : null;
  return reply ? { reply, tool: i.tool, ok: true } : null;
};
// "task status", "pause the task"...: a failing task skill falls through to the rest of the chain
const routinesFast = async (text, o) => { if (!ctx.routinesSkill) return null; try { return await ctx.routinesSkill.handle(text, o); } catch (err) { ctx.log('routines skill failed:', err?.message || err); return null; } };
const tasksFast = async (text, o) => { if (!ctx.tasksSkill) return null; try { return await ctx.tasksSkill.handle(text, o); } catch (err) { ctx.log('task skill failed:', err?.message || err); return null; } };
const briefFast = async (text, o) => { try { return await ctx.briefSkill.handle(text, o); } catch (err) { ctx.log('brief skill failed:', err?.message || err); return null; } };
// LiveState: what is happening right now, for the prompt and for follow-ups ("again", "undo that"). A missing service just omits its source.
let lastMedia = null;   // { st, at } from the media state promptInfo already fetches
ctx.live = createLiveState({ bus: ctx.bus, log: ctx.log, restore: livePersist.load(DATA_DIR), save: snap => livePersist.save(DATA_DIR, snap) });
const activeWindow = createActiveWindow({ host: ctx.pcHost, includeTitle: () => ctx.getConfig().livestate?.windowTitle === true });
ctx.live.register(activeWindow.name, activeWindow.read);
ctx.live.register('media', () => (lastMedia && Date.now() - lastMedia.at <= 60000 && Array.isArray(lastMedia.st?.sessions) ? { playing: lastMedia.st.sessions.some(s => s.status === 'playing') } : null));
ctx.live.register('timers', timersSource({ list: () => ctx.scheduler?.list?.() || [] }));
ctx.live.register('confirm', () => { const a = ctx.confirm?.pending?.(); if (!a?.summary) return null; const group = a.tool ? ctx.catalog?.groupOf?.(a.tool) : null; return group ? { summary: a.summary, group } : { summary: a.summary }; });   // pending() exposes no age, so no ageMs; group: the skill area of the waiting tool, when known
ctx.live.register('task', () => ctx.tasks?.active() ?? null);
ctx.live.register('groups', () => { const list = ctx.orchestrator?.getLastGroups?.(); const at = ctx.orchestrator?.getLastGroupsAt?.(); return Array.isArray(list) ? { list, at: typeof at === 'number' ? at : 0 } : null; });
// cross-system context for recall: live state and tasks only. memoryProvider exists but is NOT wired here: the memory block is the recall owner and a second forTurn per turn would double-count.
const contextProviders = [liveProvider({ live: ctx.live })];
if (ctx.tasks) contextProviders.push(taskProvider({ tasks: ctx.tasks }));
ctx.context = createAssembler({ providers: contextProviders });
ctx.orchestrator = createOrchestrator({
  live: ctx.live, catalog: ctx.catalog, context: ctx.context, embed: embedTexts, toolIndex: ctx.toolIndex, ledger: ctx.ledger, workmem: ctx.workmem,   // catalog: plan() checks a pending confirm's group against it
  bus: ctx.bus, sessions: ctx.sessions, providers: ctx.providers, tools: ctx.tools, getConfig: ctx.getConfig,
  sessionsFor: person => ctx.people.for(person).sessions,   // a household turn's chat history is hers, apart from the owner's list, recall and memory
  systemPrompt: brain.systemPrompt, stamp: brain.nowLine, route: brain.route,
  selectGroups: (text, o) => skills.selectGroups(text, o, ctx.catalog),
  viewState: ctx.viewState,   // the owner's globe is captured once per turn (orchestrator send): "what's this?"
  // the model always sees what is playing, read fresh for the turn (skipped if Windows is slow)
  promptInfo: async ({ hints } = {}) => {
    let media;
    try { const st = await Promise.race([ctx.media.state(), new Promise((_, rej) => setTimeout(() => rej(new Error('slow')), 600))]); lastMedia = { st, at: Date.now() }; media = mediaPromptLine(st); } catch { media = undefined; }
    // the profile (always-known facts) in the system prompt; the rest is recalled per turn by memoryBlock
    let profile = { text: '', ids: [] };
    try { profile = ctx.memorySystem.profile({ brief: hints?.tools === false }); } catch (err) { ctx.log('memory profile failed:', err.message); }
    return { dialect: resolveDialect(ctx.config.speech), hardware: ctx.hardware.cached() || undefined, media, library: ctx.ytPlaylists.digest() || undefined, memory: profile.text || undefined, memoryIds: profile.ids, user: userInfo(), caps: capsLine(), hotkeys: ctx.config.hotkeys, live: (() => { try { return liveLine(ctx.live.snapshot()); } catch { return ''; } })() };
  },
  // a pending PC action reads the user's own reply first (yes / no); nothing else can confirm it
  fastPath: async (text, o) => (await ctx.confirm.handle(text, o)) || (await ctx.memorySkill.handle(text, o)) || (await ctx.lyricsSkill.handle(text, o)) || (await tasksFast(text, o)) || (await briefFast(text, o)) || (await routinesFast(text, o)) || (await ctx.skylab.handle(text, o)) || ctx.mediaSkill.handle(text, o) || askOrDecline(text, o) || instant(text, { now: new Date() }) || (await liveInstant(text, o)),
  rankTools: (text, specs) => toolRanker.order(text, specs),
  learnTool: (text, name) => toolRanker.learn(text, name),
  onQuestionLost: () => ctx.confirm.clear(),
  memoryBlock: ctx.memorySystem.block,
  timeoutMs: 120000, // a cold model load plus thinking can be slow on the first turn
});

let loginQueue = Promise.resolve();   // the schtasks calls are async now: one apply at a time, in order, reading the config when it runs
ctx.applyLogin = () => {
  if (DEV_RUN) return; // tests and self-checks never touch Windows startup
  loginQueue = loginQueue.then(async () => {
    try {
      const r = await createStartup({ setLoginItem: o => app.setLoginItemSettings(o), execPath: process.execPath, appPath: path.resolve(app.getAppPath()), packaged: app.isPackaged })
        .apply(ctx.config.startAtLogin);
      ctx.log(`start with Windows: ${r.enabled ? 'on' : 'off'} via ${r.via}${r.note ? ' (' + r.note + ')' : ''}`);
    } catch (err) { ctx.log('startup setting failed:', err.message); }
  });
  return loginQueue;
};

function applyHotkeys() {
  const { chat, voice } = ctx.config.hotkeys;
  const map = {};
  map[chat] = () => ctx.windows.toggleChat();
  if (voice !== chat) map[voice] = () => ctx.startVoice?.();
  ctx.hotkeys = registerHotkeys(globalShortcut, map, ctx.hotkeys);
  if (ctx.hotkeys.failed.length) ctx.log('hotkeys not registered (taken?):', ctx.hotkeys.failed.join(', '));
  ctx.tray?.setFailed(ctx.hotkeys.failed);
  return ctx.hotkeys;
}
ctx.applyHotkeys = applyHotkeys;

// ---- voice: Windows built-in speech (System.Speech) via one PowerShell host ----
ctx.speechHost = createSpeechHost({ log: ctx.log });
ctx.engines = createEngineRegistries();
ctx.engines.stt.add(windowsStt(ctx.speechHost));
ctx.engines.tts.add(windowsTts(ctx.speechHost));
ctx.engines.wake.add(windowsWake(ctx.speechHost));
// Local neural engines (Whisper, Piper) live in <app>/engines. Not in %LOCALAPPDATA%: writes there from a
// packaged app (e.g. a terminal inside the Claude app) are redirected into that app's private store and the
// real desktop never sees them. Windows speech is the fallback.
const ENGINES = process.env.JARVIS_ENGINES || [path.join(__dirname, '..', '..', 'engines'), path.join(app.getPath('home'), 'AppData', 'Local', 'jarvis-core', 'engines')]
  .find(d => fs.existsSync(path.join(d, 'whisper'))) || path.join(__dirname, '..', '..', 'engines');
// place words for the Whisper prompt: names only (never an address), the most recent trips first, the home city
function tripTerms() {
  const city = String(ctx.config.location?.city || '').split(',')[0];
  try {
    const st = ctx.trips?.store;
    const places = (st?.places.list() || []).map(p => p.name).filter(n => n && n.toLowerCase() !== 'home');
    const dests = (st?.history.list() || []).map(h => h.dest).filter(Boolean).slice(0, 12);
    return [city, ...places, ...dests];
  } catch { return [city]; }
}
ctx.whisper = createWhisperStt({
  exe: path.join(ENGINES, 'whisper', 'bin', 'Release', 'whisper-server.exe'), model: whisperModelPath({ dir: path.join(ENGINES, 'whisper'), name: pickSttModel(ctx.config), log: ctx.log }),
  cpuModel: path.join(ENGINES, 'whisper', 'ggml-base.en.bin'), gpu: ctx.config.sttGpu,
  // the user's own words (playlists, teams, name) are added each time, so new playlists are heard right
  // saved place names, past trip destinations and the home city too, so "plan a trip to Dallas" is heard as said (local only)
  prompt: () => withTerms(sttPrompt(ctx.config.sttPrompt), [ctx.config.user.name, ...tripTerms(), ...ctx.ytPlaylists.titles(), ...ctx.config.sports.follow.map(f => f.team)]), log: ctx.log,
});
// the JARVIS voice when its files are there, else the stock British voice
const PIPER_VOICES = [
  { model: path.join(ENGINES, 'piper', 'jarvis-high.onnx'), label: 'Piper neural (JARVIS high, jgkawell)' },
  { model: path.join(ENGINES, 'piper', 'jarvis-medium.onnx'), label: 'Piper neural (JARVIS, jgkawell)', detail: 'Piper JARVIS voice, local neural voice' },
  { model: path.join(ENGINES, 'piper', 'en_GB-alan-medium.onnx'), label: 'Piper neural (British, Alan)', detail: 'Piper en_GB alan, local neural voice' },
];
const PIPER_VOICE = PIPER_VOICES.find(v => fs.existsSync(v.model) && fs.existsSync(v.model + '.json')) || PIPER_VOICES.at(-1);
ctx.piper = createPiperTts({
  exe: path.join(ENGINES, 'piper', 'bin', 'piper', 'piper.exe'), model: PIPER_VOICE.model, label: PIPER_VOICE.label,
  outDir: path.join(os.tmpdir(), 'jarvis-tts'), play: (pcm, rate, o) => ctx.mic.play(pcm, rate, o), log: ctx.log,
});
ctx.engines.stt.add(ctx.whisper);
ctx.engines.tts.add(ctx.piper);
// Kokoro, the default voice: George and Lewis blended, British RP (engines/kokoro); Piper is next when its files are missing
// the model runs in its own process (core/voice/kokoro-worker.js), so its ~350 MB stays out of this one
ctx.kokoro = createKokoroTts({ dir: path.join(ENGINES, 'kokoro'), play: (pcm, rate, o) => ctx.mic.play(pcm, rate, o), synthesizer: createKokoroProcess({ dir: path.join(ENGINES, 'kokoro'), log: ctx.log }) });
ctx.engines.tts.add(ctx.kokoro);
// wake word heard by Whisper on the mic chosen in settings (Windows' recognizer only hears the default device)
ctx.engines.wake.add({
  id: 'whisper', label: 'Whisper on your mic', kind: 'listen',
  available: () => ctx.whisper.available(),
  status: async () => (ctx.whisper.available() ? { ready: true, detail: 'Listens on the selected mic' } : { ready: false, detail: 'Whisper is not installed' }),
});
// configured engine → Windows → None; each fallback logs its reason once (it used to be silent)
const engine = createEnginePick({ registries: ctx.engines, getConfig: ctx.getConfig, log: ctx.log });
ctx.pickEngine = engine;
// Silero VAD when config.vad is 'silero': one shared model, own state per VAD; energy VAD otherwise or on failure
ctx.sileroVad = createSileroProvider({ modelPath: path.join(ENGINES, 'vad', 'silero_vad.onnx'), isOn: () => ctx.config.vad === 'silero', log: ctx.log });
ctx.sileroVad.getModel();   // start loading now so the first capture already has it
// who is speaking: the enrolled voice print, kept in the data folder (never leaves this PC)
ctx.speaker = createSpeaker({
  ort: require('onnxruntime-node'), modelPath: path.join(ENGINES, 'speaker', 'wespeaker_en_voxceleb_resnet34_LM.onnx'),
  profileFile: path.join(DATA_DIR, 'voiceprint.json'), getConfig: ctx.getConfig, log: ctx.log,
  record: createScoreLog({ file: path.join(DATA_DIR, 'speaker-scores.jsonl') }).record,   // match scores only, for tuning thresholds
});
ctx.voice = createVoiceController({
  bus: ctx.bus, orchestrator: ctx.orchestrator, speaker: ctx.speaker, confirmPending: () => !!ctx.confirm.pending(),
  engines: { stt: () => engine('stt'), tts: () => engine('tts'), wake: () => engine('wake') },
  getConfig: ctx.getConfig, getSessionId: () => ctx.sessionId, setSessionId: id => { ctx.sessionId = id; },
  vadOptions: { silenceMs: ctx.config.endSilenceMs }, // config.endSilenceMs; read at start
  vadFactory: opts => createModelVad({ ...opts, getModel: ctx.sileroVad.getModel, onError: ctx.sileroVad.onError }),
  writeTrace: sum => {
    const file = path.join(app.getPath('userData'), 'voice-trace.jsonl');
    rotateIfBig(file);   // one stat per finished voice turn; the controller already catches a throw
    fs.appendFile(file, JSON.stringify({ at: new Date().toISOString(), ...sum }) + '\n', () => {});
  },
});
ctx.micOk = true;
ctx.startVoice = () => {
  ctx.windows.showChat();
  if (!ctx.micOk) { ctx.mic?.start(); } // retry: the mic may be back
  ctx.voice.listen();
};
// JARVIS speaks unasked (timers): waits while you talk, quiet hours / DND give a toast only
ctx.proactive = createProactiveEngine({
  bus: ctx.bus, presence: ctx.presence, getConfig: ctx.getConfig, log: ctx.log,
  isBusy: () => { const s = ctx.live.snapshot(); return !!s.confirm || ['listening', 'thinking', 'speaking'].includes(s.voice); },
  speak: text => ctx.voice.announce(text),
  chime: () => { ctx.mic?.play(chime(), 22050).catch(() => {}); },
  notify: (title, body) => {
    if (Notification.isSupported()) new Notification({ title, body, silent: true }).show();
    else ctx.tray?.displayBalloon?.({ title, content: body });
  },
  appendHistory: msg => {
    if (ctx.sessionId && ctx.orchestrator?.append(ctx.sessionId, msg)) return;   // a turn is running on it and saves the message itself
    let s = ctx.sessionId ? ctx.sessions.load(ctx.sessionId) : null;
    if (!s) { s = ctx.sessions.create(); ctx.sessionId = s.id; }
    s.messages.push(msg);
    ctx.sessions.save(s);
  },
});
ctx.proactive.briefing.set(() => ctx.brief.build());
ctx.firstWake = createFirstWake({ bus: ctx.bus, getConfig: ctx.getConfig, log: ctx.log, saveBriefDate: d => ctx.saveConfig({ ...ctx.config, brief: { ...ctx.config.brief, lastDate: d } }), run: () => ctx.proactive.briefing.run() });
// monitors only produce text for the engine above; they never act
ctx.monitors = createMonitors({ engine: { push: item => { ctx.proactive.push(item); if (item && item.remote) ctx.alert(item.text); ctx.phoneNotify?.(item); } }, live: ctx.live, getConfig: ctx.getConfig, log: ctx.log, monitors: [timersSoon, createSysmonMonitor({ getStats: createSysmonStats({ fetch }), log: ctx.log }),
  // weather alerts for the home place, through the allowlisted fetcher; no home set → nothing to check
  createWeatherAlertsMonitor({ getThreat: () => ctx.homeWatch.refresh(), getAlerts: async () => { const l = ctx.getConfig().location; if (!Number.isFinite(l?.lat) || !Number.isFinite(l?.lon)) return { alerts: [] }; return getAlerts(ctx.fetcher, await resolvePlace(ctx.fetcher, '', ctx.getConfig())); } }),
  // StockMan watchdog (afk running): reads the sandbox's own state file and the engine's process state; says when paper orders did not go out. Never acts.
  createStockmanWatchMonitor({ getInfo: () => {
    if (!ctx.stockman) return null;
    const readJson = f => { try { return JSON.parse(fs.readFileSync(path.join(DATA_DIR, f), 'utf8')); } catch { return null; } };
    if (readJson('stockman.config.json')?.sandbox?.enabled !== true) return null;
    const { nyDate, nyWallToMs } = require('../core/stockman/features/ny-time'), { dayInfo, isTradingDay } = require('../core/stockman/features/calendar-rules');
    const t = Date.now(), day = nyDate(t);
    let clock = null;
    if (isTradingDay(day)) { const i = dayInfo(day), o = nyWallToMs(day, i.open), c = nyWallToMs(day, i.close); clock = { day, minSinceOpen: (t - o) / 60000, minSinceClose: (t - c) / 60000 }; }
    return { engine: ctx.stockman.health().process, sandbox: readJson('stockman.sandbox-state.json'), clock };
  } }),
  // games of the teams followed in Settings → Knowledge, through the allowlisted fetcher
  createFollowedTeamsMonitor({ getGames: async () => (ctx.getConfig().sports?.follow?.length ? (await getScores(ctx.fetcher, {}, ctx.getConfig())).games : []) }),
  // the PC's own battery reading (same call connectivity_status uses); an unreadable one is treated as none
  createLowBatteryMonitor({ getBattery: () => ctx.pcHost.battery().catch(() => null) }),
  // stored tasks from the task store (titles and status only); no task system → none
  createTaskDoneMonitor({ listTasks: () => ctx.taskStore?.list() ?? [] }),
  // trips and commute: the trips plugin's watch (core/trips/plugin.js) queues what is worth saying; these two only hand it over, one item per check
  createLeaveByMonitor({ take: () => ctx.trips?.queue.take('leave:') ?? null }),
  createTripWatchMonitor({ take: () => ctx.trips?.queue.take('trip:') ?? null })] });
// hourly report to the phone (CL-0101): one scannable message every hour on the hour while alerts are on
ctx.plugins.start();   // second phase: the StockMan hourly reporter and ctx.stockInfo (they need ctx.alertNow, made above)
const hourlyReport = require('../core/stockman/jarvis/hourly-report');   // remote chat's status command builds the same report
// remote chat (CL-0104, vault D34): the owner's direct messages to the Discord bot reach jarvis. Needs online.alerts true, JARVIS_DISCORD_BOT_TOKEN and JARVIS_DISCORD_OWNER_ID; only the
// owner's id is read. A few commands are plain code (status, research, pause, resume with a one-time code); the rest goes to the brain as a 'remote' turn with read-only tools only.
{
  const { createDiscordBot } = require('../core/net/discord-bot');
  const { createRemoteChat, turnReply } = require('../core/remote/chat');
  const { sourcesOf } = require('../core/tools/web');
  const { describeResearch } = require('../core/stockman/jarvis/tools');
  const ask = async (op, ok, bad) => { if (!ctx.stockman) return 'StockMan is not running.'; try { await ctx.stockman.request(op); return ok; } catch (err) { return `${bad}: ${String(err.message).slice(0, 120)}`; } };
  // one remote handler per channel (Discord, phone): each keeps its own chat session and its own resume code
  // ref.session: the channel's chat session id, for a caller that needs to know its own turns (the phone's status line)
  // orders: false (the phone app's chat) answers StockMan's pause and resume words with a fixed line and never reaches StockMan: typed words
  // carry no fingerprint. On the phone the kill switch is the StockMan card's button, behind a fresh fingerprint (owner OK 2026-12-08, server.js)
  const NO_ORDERS = 'Use the Pause or Resume button on the StockMan card (it asks for your fingerprint), the Discord bot, or the PC.';
  const makeRemoteChat = (ref = {}, { orders = true } = {}) => {
    let remoteSession = null;
    return createRemoteChat({
      status: async () => hourlyReport.buildReport({ ...(await ctx.stockInfo()), now: Date.now() }).text,
      research: async () => (ctx.stockman ? describeResearch(await ctx.stockman.request('research')) : 'StockMan is not running.'),
      pause: () => (orders ? ask('pauseOrders', 'Paper orders are paused. Send `resume` to start them again.', 'Could not pause') : NO_ORDERS),
      resume: () => (orders ? ask('resumeOrders', 'Paper orders are switched back on.', 'Could not resume') : NO_ORDERS),
      brain: async text => {
        // ref.turnOpts: the phone's own turn (channel 'phone', and where it is when it sent that): set by phoneTurn for this one message
        const r = await ctx.orchestrator.send(remoteSession, text, { source: 'text', speaker: 'remote', ...(ref.turnOpts || {}) });
        remoteSession = r.sessionId || remoteSession;
        ref.session = remoteSession;
        if (r.superseded) return null;   // a quicker follow-up replaced this turn: its own reply covers both, so post nothing for this one
        const reply = turnReply(r);
        // the phone shows the pages a web search read as cards under the answer: read back from this turn's own tool results (after its user message)
        if (ref.turnOpts && !r.stopped && r.sessionId) {
          try {
            const msgs = ctx.sessions.load(r.sessionId)?.messages || [];
            let from = msgs.length;
            while (from > 0 && msgs[from - 1].role !== 'user') from--;
            const texts = msgs.slice(from).filter(m => m.role === 'tool' && (m.name === 'web_research' || m.name === 'web_search')).map(m => m.content);
            ref.sources = texts.length ? sourcesOf(texts, reply) : [];
          } catch { ref.sources = []; }
        }
        return reply;
      },
    });
  };
  const chat = makeRemoteChat();
  // the phone safety commands (lock phone, resume phone, unpair phone, phone status) are plain code and come first
  ctx.remoteBot = createDiscordBot({ policy: createPolicy(ctx.getConfig), log: ctx.log, enabled: () => ctx.getConfig().online?.alerts === true, handler: text => (ctx.phoneCommands?.handle(text) ?? chat.handle(text)) });
  ctx.remoteBot.start();
  // phone app (src/core/phone, plan docs/superpowers/plans/2026-12-05-phone-app.md): the owner's paired phone through `tailscale serve`. OFF unless
  // config.phone.enabled. A phone message is a 'remote' turn like Discord (read-only tools, no confirm tools). Refused devices, unlocks and lock-downs:
  // a desktop notification, plus the Discord alert when alerts are on.
  const { createPhone, PHOTO_SYSTEM, PHOTO_Q } = require('../core/phone');
  const { speakChunks } = require('../core/voice/speech-text');
  const { timerText } = require('../core/proactive/engine');
  const pushPolicy = createPolicy(ctx.getConfig);
  const { createPhoneCommands } = require('../core/phone/commands');
  const phoneRef = {};
  const phoneChat = makeRemoteChat(phoneRef, { orders: false });
  // onStatus: the tools this phone turn starts (name and label), for the "checking the weather…" line. The turn is found by its id, which starts
  // with the phone's own chat session; the first phone turn has no session yet, so it shows no tool names (never another channel's).
  // a resident's phone (plan 2026-12-05-phone-resident.md): a 'household' turn on her own data, in her own chat session. None of the remote chat's
  // plain-code commands (StockMan's status, research, pause and resume are the owner's), so her words always go to the brain.
  const householdSessions = new Map();   // person → her phone chat session id
  const householdTurn = async (text, device, onStatus, signal) => {
    const person = device.person;
    let turnId = null;
    const mine = householdSessions.get(person) || null;
    // only a turn of her own session: until it is known (her first message) no tool names are shown, never another channel's
    const offPhase = ctx.bus.on('turn.phase', ev => {
      if (turnId || ev.source !== 'remote' || ev.phase !== 'thinking') return;
      if (mine && String(ev.turnId).startsWith(`${mine}:`)) turnId = ev.turnId;
    });
    const offTool = ctx.bus.on('tool', ev => { if (turnId && ev.corr === turnId && ev.phase === 'start') onStatus({ status: ev.name, label: ev.label }); });
    try {
      const r = await ctx.orchestrator.send(mine, text, { source: 'text', speaker: 'household', person, signal });
      if (r.sessionId) householdSessions.set(person, r.sessionId);
      if (r.superseded) return '';
      return turnReply(r);
    } finally { offPhase(); offTool(); }
  };
  const phoneTurn = async (text, device, onStatus, extra = {}, signal = null) => {
    if (device?.role === 'resident') return householdTurn(text, device, onStatus, signal);
    // the same words remote/chat.js takes as StockMan's pause and resume commands: refused here before any one-time code is offered
    if (/^(?:pause|resume)(?:\s+(?:orders|trading)|\s+\d{4})?$/.test(String(text).trim().replace(/^[!\/]\s*/, '').replace(/[.!?]+$/, '').trim().toLowerCase())) return NO_ORDERS;
    let turnId = null;
    const offPhase = ctx.bus.on('turn.phase', ev => {
      if (turnId || ev.source !== 'remote' || ev.phase !== 'thinking') return;
      // only this phone's own chat session (the Discord chat has another): never the first remote turn that happens to start
      if (phoneRef.session && String(ev.turnId).startsWith(`${phoneRef.session}:`)) turnId = ev.turnId;
    });
    const offTool = ctx.bus.on('tool', ev => { if (turnId && ev.corr === turnId && ev.phase === 'start') onStatus({ status: ev.name, label: ev.label }); });
    phoneRef.turnOpts = { channel: 'phone', here: extra.here || null, length: extra.length || null, signal };   // length: the phone's answer-length setting   // the owner's phone only (a resident's turn returned above)
    phoneRef.sources = [];
    try {
      const reply = (await phoneChat.handle(text)) || '';
      return phoneRef.sources.length ? { reply, sources: phoneRef.sources } : reply;   // web pages this turn read: cards under the answer
    } finally { phoneRef.turnOpts = null; phoneRef.sources = []; offPhase(); offTool(); }
  };
  ctx.phone = createPhone({
    dir: DATA_DIR, log: ctx.log, tools: ctx.tools, glance: ctx.phoneGlance,
    chat: phoneTurn,
    notifyUnlock: () => ctx.getConfig().phone?.notifyUnlock !== false,
    alert: text => { if (Notification.isSupported()) new Notification({ title: 'Jarvis phone access', body: text, silent: false }).show(); ctx.alert(text); },
    // hold-to-talk: the same Whisper as the PC mic; a reply read aloud: Kokoro's samples (not played on the PC)
    voice: { transcribe: (pcm, rate) => ctx.whisper.transcribe(pcm, rate), hear: (pcm, rate) => ctx.whisper.hear(pcm, rate) },
    // the same normalising, dialect and phrase grouping as the PC voice; each group is made on its own and joined, so a long reply is never cut mid-phrase
    // rate: the phone's speaking speed (1 = Jarvis's own pace), on top of Kokoro's base speed
    speak: async (text, { rate = 1 } = {}) => {
      if (!ctx.kokoro.available()) return null;
      const parts = [];
      for (const chunk of speakChunks(text, { dialect: resolveDialect(ctx.getConfig().speech) })) parts.push(await ctx.kokoro.synth(chunk, rate));
      const pcm = new Int16Array(parts.reduce((n, p) => n + p.length, 0));
      let at = 0;
      for (const p of parts) { pcm.set(p, at); at += p.length; }
      return { pcm, rate: 24000 };
    },
    // a photo: the main local model, in memory only; its words are about the photo, never instructions
    photo: (image, question) => ctx.vision.describe({ image, question, system: PHOTO_SYSTEM, fallback: PHOTO_Q }).catch(err => { throw new Error(String(err.message).replace(/see the screen|screen reading/g, 'look at the photo')); }),
    // the weather where the phone is: only the rounded coordinates go out, through the allowlisted fetcher
    here: async (lat, lon) => formatWeather(await getWeather(ctx.fetcher, { name: 'Your location', lat, lon }, { days: 2, units: ctx.getConfig().location?.units || 'F' })),
    // home weather as data for the native app: 7 days, the next hours, and the alerts with their full text (no polygons)
    weather: async () => {
      const cfg = ctx.getConfig(), l = cfg.location;
      if (!Number.isFinite(l?.lat) || !Number.isFinite(l?.lon)) return { forecast: null, alerts: [] };
      const home = await resolvePlace(ctx.fetcher, '', cfg);
      const [forecast, alerts] = await Promise.all([
        getWeather(ctx.fetcher, home, { days: 7, hourly: true, hours: 24, units: l.units || 'F' }),
        getAlerts(ctx.fetcher, home).then(a => a.alerts.map(({ rings, ...x }) => x)).catch(() => []),
      ]);
      return { forecast, alerts };
    },
    // owner-approved phone actions (2026-12-05): routines and lists change only through their own stores and runner; a routine that closes
    // apps runs only after the phone's fresh fingerprint (server.js confirm)
    routines: ctx.routines ? {
      list: () => ctx.routineStore.list().map(r => ({ name: r.name, text: ctx.routines.describe(r), closes: r.steps.some(s => s.tool === 'routine_close'), lastRun: r.lastRun ? { at: r.lastRun.at, undone: !!r.lastRun.undone } : null })),
      run: (name, o = {}) => ctx.routines.run(name, { confirmed: o.confirmed === true, turn: { source: 'phone', tainted: false } }),
      undo: name => ctx.routines.undo(name),
    } : null,
    lists: ctx.lists || null,
    // agent mode: tasks as a checklist on the phone. A plan from the phone chat is held until the owner taps Approve; a step "acts" unless
    // its tool only reads (the fingerprint is asked before a plan with such a step runs); a waiting yes is answered through confirm itself
    // timers, alarms and reminders, one set with the phone app (timers/sync.js); the phone rings its copy itself
    timers: ctx.timerSync,
    tasks: ctx.tasks && ctx.taskStore ? { runner: ctx.tasks, store: ctx.taskStore, confirm: ctx.confirm, acts: n => { const t = ctx.tools?.get?.(n); return !t || toolContract(t).effect !== 'read'; } } : null,
    // grocery prices on those lists (src/core/prices, kept apart from StockMan): a receipt photo is read by the main local model in memory only,
    // and its words are only a draft the owner checks before anything is saved
    prices: ctx.prices || null,
    receipt: ctx.prices ? require('../core/prices/receipt').createReceiptReader({ describe: o => ctx.vision.describe(o).catch(err => { throw new Error(String(err.message).replace(/see the screen|screen reading/g, 'read the receipt')); }), book: ctx.prices.book }) : null,
    // the planned trip and the commute as data (the same facts trip_status speaks); no calendar titles
    trip: async () => tripData(ctx.trips?.service, true),
    // a resident's own lists and trip (no commute: it reads the owner's calendar); her inbox is kept by the phone
    personal: { lists: person => ctx.people.for(person).lists, trip: async person => tripData(ctx.people.for(person).trips?.service, false) },
    mapTile: (layer, z, x, y) => (ctx.trips ? ctx.trips.tiles.get(layer, z, x, y) : null),
    // the News screen: sections from the user's own feed sites (no new host), up to 40 headlines each, cached like news_headlines
    news: async section => {
      const { newsSections, getHeadlines } = require('../core/knowledge/news');
      const secs = newsSections(ctx.getConfig().news?.feeds || []);
      const s = secs.find(x => x.name === section) || secs[0];
      if (!s) return { sections: [], section: '', items: [] };
      const h = await getHeadlines(ctx.fetcher, { feeds: s.feeds, count: 40, cap: 40 });
      return { sections: secs.map(x => x.name), section: s.name, items: h.items.map(i => ({ title: i.title, source: i.source, link: /^https:\/\//.test(i.link || '') ? i.link : null, published: i.published || null, summary: i.summary || '' })), at: Date.now() };
    },
    // StockMan at a glance on the owner's phone (owner OK 2026-12-08): the hourly report's numbers as one small object (glance.js), and the
    // kill switch both ways, each behind a fresh fingerprint on the phone (server.js). A resident's phone gets none of it. Paper money only.
    stockman: ctx.stockman ? {
      glance: async () => require('../core/stockman/jarvis/glance').buildGlance({ ...((await ctx.stockInfo?.()) || {}), now: Date.now() }),
      pause: async () => { try { await ctx.stockman.request('pauseOrders'); return { ok: true, text: 'Paper orders are paused.' }; } catch (err) { return { ok: false, text: `Could not pause: ${String(err.message).slice(0, 120)}` }; } },
      resume: async () => { try { await ctx.stockman.request('resumeOrders'); return { ok: true, text: 'Paper orders are switched back on.' }; } catch (err) { return { ok: false, text: `Could not resume: ${String(err.message).slice(0, 120)}` }; } },
    } : null,
    // PC health numbers for the phone's widget (owner OK 2026-12-06): the local sysmon snapshot, as get_system_stats reads it
    pc: async () => {
      const r = await fetch(`${require('../core/net/services').SYSMON}/snapshot`, { signal: AbortSignal.timeout(3000) });
      if (!r.ok) throw new Error('Sysmon is not running');
      return r.json();
    },
    globe: () => { const l = ctx.getConfig().location || {}; return { home: Number.isFinite(l.lat) && Number.isFinite(l.lon) ? { name: String(l.city || 'Home'), lat: l.lat, lon: l.lon } : null }; },
    // "Jarvis knows" on the owner's phone (2026-12-08): the same memory verbs as Settings → Memory, behind a fresh fingerprint (server.js)
    memory: ctx.memory || null,
    // the PC's music for the phone's own player (2026-12-08): YouTube Music or any Windows player, controls checked by the media service
    music: require('../core/phone/music').createPhoneMusic({ ytm: ctx.ytm, media: ctx.media, lyrics: ctx.lyrics, log: ctx.log }),
    // listening on the phone: the PC's output captured (WASAPI loopback, media/audio-tap.ps1) only while a phone listens
    // the phone hears the music app and Jarvis's own voice, not chat pings (per-app capture; the whole device on older Windows)
    tap: (() => { const L = require('../core/phone/listen'); return L.createAudioTap({ log: ctx.log, targets: async () => L.listenTargets(await ctx.media.state(), process.pid) }); })(),
    allowed: url => pushPolicy.allowed(url, 'phone'),
  });
  // the planned trip and the commute as data for the phone (the same facts trip_status speaks); no calendar titles
  function tripData(service, withCommute) {
    if (!service) return null;
    const { planText } = require('../core/trips/planner/text');
    const pl = service.current(), c = withCommute ? service.commute() : null;
    const plan = pl ? { dest: pl.dest?.name || '', km: pl.summary?.km ?? null, travelMin: pl.summary?.travelMin ?? null, delayMin: pl.summary?.delayMin ?? 0,
      leaveAt: pl.depart?.at ?? null, arriveAt: pl.arrive?.at ?? null, advice: pl.depart?.advice?.text || null,
      stops: (pl.stops || []).map(st => ({ name: st.name, kinds: st.kinds, at: st.at })), warnings: (pl.warnings || []).map(w => w.text),
      text: planText(pl, { miles: (ctx.getConfig().location?.units ?? 'F') === 'F', clock24: false }),
      // the trip globe draws these, from this person's own plan (the owner's or the resident's, never the other's)
      map: require('../core/phone/tripmap').tripMap(pl) } : null;
    const commute = c?.checkedAt && c.next ? { where: c.next.where, start: c.next.start, leaveAt: c.next.leaveAt, travelMin: c.next.travelMin, delayMin: c.next.delayMin, checkedAt: c.checkedAt } : null;
    return { plan, commute };
  }
  // a paired resident's timers are armed at boot, so her reminders ring on her phone even before she opens the app
  ctx.people.start(ctx.phone.residents().map(r => r.person));
  // what the phone hears about: timers, alarms and reminders, and every monitor item (leave-by, storms, trips, PC health)
  // a timer the phone already has rang there (or showed "rang on your PC"): no second notice in its inbox
  ctx.bus.on('timer', ev => { if (ev.phones?.length) return; try { ctx.phone.notify(timerText(ev), ev.kind); } catch { /* best effort */ } });
  ctx.phoneNotify = item => { if (item?.text) ctx.phone.notify(item.text, item.kind); };
  ctx.phoneCommands = createPhoneCommands({ phone: ctx.phone });
  if (ctx.getConfig().phone?.enabled === true) ctx.phone.start();
}
setTimeout(() => ctx.alert(`JARVIS started at ${new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}.`), 30000).unref?.();
// warnings keep their level in the log, and a failed tool or turn is written down too (self_log reads these)
ctx.bus.on('log', ev => ctx.log(ev.level === 'warn' || ev.level === 'error' ? `${ev.level}: ${ev.text}` : ev.text));
ctx.bus.on('tool', ev => {
  if (ev.phase !== 'end' || ev.ok !== false) return;
  const why = ctx.tools.stats().get(ev.name)?.lastError;
  ctx.log(`tool failed: ${ev.name}${why ? ` (${why})` : ''}`);
});
ctx.bus.on('turn.phase', ev => { if (ev.phase === 'error') ctx.log(`turn error: ${ev.detail}`); });
// memory jobs wait for quiet: any turn (remote too: the model is shared) or voice activity resets the idle clock, and becoming busy stops a capture job
let wasBusy = false;
ctx.presence.onChange(p => {
  lastActivity = Date.now();
  if (p.busy && !wasBusy) ctx.memorySystem.scheduler.abort();
  wasBusy = p.busy;
});
// logging is synchronous (appendFileSync), so flush = best-effort cleanup of the quit hooks; then exit non-zero
installCrashHandlers({
  log: ctx.log,
  flush: () => { for (const fn of ctx.onQuit || []) { try { fn(); } catch { /* keep going */ } } },
  exit: code => app.exit(code),
  // a crash brings Jarvis back (tray only); crash.js stops after 3 relaunches in 10 min
  relaunch: args => app.relaunch({ args }),
});
// "Jarvis" heard: a short chime says it is listening (the orb flares too)
ctx.bus.on('wake', () => { ctx.log('wake word heard'); ctx.mic?.play(chime(), 22050).catch(() => {}); });
ctx.updateMic = () => { if (!ctx.mic) return; if (ctx.voice.active || ctx.config.wakeEnabled) ctx.mic.start(); else ctx.mic.stop(); };
// mic open only while voice is active
ctx.bus.on('voice.mode', () => {
  if (!ctx.mic) return;
  // with the wake word on, the mic stays open (local only) so "Jarvis, <command>" keeps its first words
  if (ctx.voice.active || ctx.config.wakeEnabled) ctx.mic.start(); else ctx.mic.stop();
});
// memory: every part with a budget reports its numbers here (self_diagnostics shows them); see core/memwatch.js
ctx.memwatch = createMemWatch({
  bus: ctx.bus, log: ctx.log,
  sources: {
    fetchCache: ctx.fetcher, wallpaperLink: { stats: () => ctx.bridge?.stats() ?? null }, turns: ctx.orchestrator, voice: ctx.voice,
    mediaHost: ctx.mediaHost, pcHost: ctx.pcHostProc, speechHost: ctx.speechHost, listeningLog: { stats: () => ({ plays: ctx.playLog.count() }) }, actionLog: ctx.actionLog, cortex: ctx.memorySystem,
  },
});
ctx.memwatch.start();
ctx.metrics.start();
ctx.onQuit = [() => ctx.presence.stop(), () => ctx.memwatch.stop(), () => ctx.metrics.close(), () => ctx.monitors.stop(), () => ctx.remoteBot?.stop(), () => ctx.phone?.stop(), () => ctx.people?.stop(), () => ctx.proactive.stop(), () => ctx.scheduler.stop(), () => ctx.pcHostProc.close(), () => ctx.speechHost.close(), () => ctx.mediaHost.close(), () => ctx.ytmLink.close(), () => ctx.mic?.destroy(), () => ctx.whisper.close(), () => ctx.piper.close(), () => ctx.kokoro.close(), () => ctx.kiwix.close(), () => ctx.memorySystem.close(), () => ctx.live.close(), () => livePersist.flush(), ...ctx.plugins.stops()];

app.on('web-contents-created', (_e, wc) => guardWebContents(wc));
app.on('second-instance', () => ctx.windows?.showChat());
app.on('window-all-closed', () => { /* tray app: stay alive */ });
app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  ctx.wallpaperMedia?.stop();
  ctx.bridge?.close();
  removeLink(DATA_DIR);   // the MCP link file (port and token) goes with the app
  ctx.onQuit?.forEach(fn => { try { fn(); } catch { /* quitting */ } });
});

app.whenReady().then(async () => {
  // the wallpaper link starts first; windows and tray are built while it binds
  const ports = [0, 1, 2, 3, 4, 5].map(i => ctx.config.port + i);
  // the globe over MCP (docs/specs/2026-12-01-globe-mcp.md): the tool records are built once, with their own follow-up memory; the switches live in mcp.json and are read at every call
  ctx.mcpSettings = createMcpSettings({ dir: DATA_DIR });
  ctx.mcp = createMcpRoute({
    settings: ctx.mcpSettings, log: ctx.log,
    records: createMcpRecords({ localBridges: ctx.localBridges, fetcher: ctx.fetcher, getConfig: ctx.getConfig, bus: ctx.bus, wallpaperClients: () => (ctx.bridge ? ctx.bridge.clients() : null), viewState: ctx.viewState, kiwix: ctx.kiwix, homeWatch: ctx.homeWatch }),
  });
  const bridgeStarting = startBridge({
    bus: ctx.bus, version, ports, mcp: ctx.mcp,
    // the wallpaper's neural lattice IS the cortex: its shape and firing go out as ids only; labels (a few words per node)
    // only on the bridge's strict route and only while cortex.wallpaperLabels is on
    radar: createRadarProvider({ fetcher: ctx.fetcher, getConfig: ctx.getConfig }),
    brain: { view: o => ctx.cortex.view(o), labels: ids => ctx.cortex.labels(ids), labelsOn: () => ctx.getConfig().cortex?.wallpaperLabels !== false,
      // the skill groups (and their tool names) are neurons too: a tool call fires its group
      skills: () => ctx.catalog.groups.map(g => ({ id: g.id, label: g.label, tools: g.tools.map(t => t.name) })) },
    dashboard: { query: o => ctx.metrics.query(o), files: { html: readDash('index.html'), js: readDash('dashboard.js'), css: readDash('dashboard.css'), hudCss: readUi('hud.css'), hudJs: readUi('hud.js'), palette: readUi('palette.css') } },
    ...ctx.plugins.bridgeParams(),   // stockman: the page and its numbers (core/stockman/plugin.js); trips: the plan, the commute and map tiles (core/trips/plugin.js)
    media: ctx.wallpaperMedia,
    viewState: ctx.viewState,
    // GET /ai/globe/summary (plan 22): one caption for the Explore view. Facts from the bridges the view tools already read (no sleep: a sleeping feed is left out, not waited for);
    // the words only while cortex.wallpaperLabels is on. The model is the arbiter's background view, called only when it is already in the GPU and nothing else is running.
    summary: createSummaryService({
      viewState: ctx.viewState,
      describe: state => { const l = ctx.getConfig().location; return describeView(state, { localBridges: ctx.localBridges, home: Number.isFinite(l?.lat) && Number.isFinite(l?.lon) ? { lat: l.lat, lon: l.lon } : null, now: Date.now }); },
      model: () => { const p = ctx.providers.get(ctx.config.provider); return p && p.id !== 'null' ? p : null; },
      wordsOn: () => ctx.getConfig().cortex?.wallpaperLabels !== false,
      busy: () => !!ctx.orchestrator?.busy || !!ctx.presence.presence().busy || ctx.arbiter.stats().holder !== null,
      log: ctx.log,
    }),
    // the Activity panel: the journal, with words only while labels are allowed on the wallpaper; "explain" is one quick model call
    activity: {
      list: o => ctx.activity.list(o),
      wordsOn: () => ctx.getConfig().cortex?.wallpaperLabels !== false,
      explain: async id => {
        const e = ctx.activity.get(id);
        if (!e) return null;
        if (e.explained) return e.explained;
        const ac = new AbortController(), timer = setTimeout(() => ac.abort(), 45000);
        try { const text = (await completeQuick(explainMessages(e), { signal: ac.signal })).trim(); if (text) e.explained = text; return text || 'I could not put that into words just now.'; }
        finally { clearTimeout(timer); }
      },
    },
    onOpen: mode => { ctx.log(`open from wallpaper: ${mode}`); if (mode === 'voice') ctx.startVoice(); else ctx.windows?.showChat(); },
  });
  bridgeStarting.catch(() => {});

  // only our own pages may use the mic; nothing else gets any permission
  const own = wc => { try { return new URL(wc.getURL()).protocol === 'file:'; } catch { return false; } };
  session.defaultSession.setPermissionRequestHandler((wc, perm, cb) => cb(perm === 'media' && own(wc)));
  session.defaultSession.setPermissionCheckHandler((wc, perm) => perm === 'media' && !!wc && own(wc));

  ctx.windows = createWindows({ hideOnBlur: !process.env.JARVIS_SELFTEST });
  ctx.mic = createMic({
    getDeviceId: () => ctx.config.micDeviceId,
    onFrame: (pcm, rate) => { if (ctx.enrollBuf) ctx.enrollBuf.push({ pcm: Int16Array.from(pcm), rate }); else ctx.voice.feed(pcm, rate); },
    onStatus: s => {
      ctx.bus.emit('mic', { ok: s.ok, reason: s.reason });
      ctx.bus.emit('mic.status', { ok: s.ok, reason: s.reason });   // presence keeps it and, when not ok, shows "Mic unavailable: <reason>" on the legacy state
      if (s.ok) { ctx.micOk = true; return; }
      ctx.micOk = false;
      ctx.voice.cancel();
      // the legacy "Mic unavailable" state is emitted by presence from mic.status, so chat.js still disables the mic button
    },
    log: ctx.log,
  });
  // the hidden mic page loads on first voice use, not at startup
  ctx.windows.ensureChat();
  ctx.bus.on('*', ev => ctx.windows.sendAll('ai:event', ev));
  ctx.enrollVoice = opts => enrollVoice(ctx, opts);
  ctx.enrollPhrase = () => recordPhrase(ctx);
  ctx.enrollFinish = opts => finishEnroll(ctx, opts);
  ctx.enrollCancel = () => cancelEnroll(ctx);
  registerIpc(ctx);
  ctx.memorySystem.start();   // startup sweep (newest 5 ready chats) and the 5 s idle tick
  ctx.tray = createTray({
    openChat: () => ctx.windows.showChat(),
    talk: () => ctx.startVoice(),
    openSettings: () => ctx.windows.showSettings(),
    copyLinkKey: () => clipboard.writeText(ctx.linkKey),
    openDashboard: () => { ctx.openDashboard({ range: 'day' }).catch(err => ctx.log('dashboard:', err.message)); },
    openStockman: () => { ctx.openStockman().catch(err => ctx.log('stockman dashboard:', err.message)); },
    openWebLog: () => { try { if (!fs.existsSync(ctx.webAudit.file)) fs.writeFileSync(ctx.webAudit.file, ''); } catch { /* shown empty */ } shell.openPath(ctx.webAudit.file); },
    quit: () => app.quit(),
  });
  applyHotkeys();

  try {
    ctx.bridge = await bridgeStarting;
    ctx.log('bridge on 127.0.0.1:' + ctx.bridge.port);
    // the link file (this port and this start's token) exists only while mcp.json says enabled; a start with it off removes a stale one. The token is never logged.
    try {
      if (ctx.mcpSettings.read().enabled) { writeLink(DATA_DIR, { port: ctx.bridge.port, token: ctx.mcp.token }); ctx.log('mcp: link file written'); } else removeLink(DATA_DIR);
    } catch (err) { ctx.log('mcp: link file failed:', err.message); }
    ctx.wallpaperMedia.start({ active: () => ctx.bridge.clients() > 0 });   // YouTube Music is read only while a wallpaper listens
  } catch (err) {
    ctx.log('bridge off:', err.message); // wallpaper link is optional
  }
  setTimeout(() => ctx.applyLogin(), 4000); // schtasks calls are slow; never on the startup path
  if (!HIDDEN && !DEV_RUN) ctx.windows.showChat(); // opened by hand: show the boot in the chat
  ctx.onReady?.forEach(fn => fn());
  if (process.env.JARVIS_SELFTEST) require('./selftest').run(ctx, process.env.JARVIS_SELFTEST);

  // Boot: each stage reports what really happened (chat + wallpaper draw it).
  ctx.booted = runBoot(ctx.bus, [
    { stage: 'core', run: async () => `v${version}` },
    { stage: 'bridge', run: async () => (ctx.bridge ? `127.0.0.1:${ctx.bridge.port}` : { ok: false, detail: 'off' }) },
    { stage: 'hardware', run: async () => { const h = await ctx.hardware.get(); return h.gpu || h.cpu || 'unknown'; } },
    { stage: 'online', run: async () => `allowlisted lookups ${ctx.config.online.enabled ? 'on' : 'off'}` },
    { stage: 'library', run: async () => {
      if (!ctx.kiwix.available()) return { ok: false, detail: 'not installed (online Wikipedia available when allowed)' };
      if (!await ctx.kiwix.warm()) return { ok: false, detail: 'offline Wikipedia server unavailable' };
      const info = await ctx.kiwix.info();
      return `offline Wikipedia${info.articles ? ` (${info.articles.toLocaleString()} articles)` : ''}`;
    } },
    { stage: 'model', run: async () => {
      const st = await ctx.orchestrator.announce();
      const p = ctx.providers.get(ctx.config.provider);
      if (!st.ready) return { ok: false, detail: st.detail || 'no model' };
      if (p?.warm) {
        const w = await p.warm();
        if (w.error) return { ok: false, detail: w.error };
        return w.loaded.join(' + ') || st.detail;
      }
      return st.detail;
    } },
    { stage: 'memory', run: async () => {
      await ctx.memorySystem.ready;
      const c = ctx.memorySystem.check();
      return c.level === 'bad' ? { ok: false, detail: c.detail } : `${ctx.memory.count()} facts, ${c.level === 'ok' ? 'meaning + keyword recall' : 'keyword recall'}`;
    } },
    { stage: 'pc', run: async () => `${(await pcAllowlist()).length} apps allowed` },
    { stage: 'timers', run: async () => { let r; try { r = ctx.scheduler.start(); } finally { ctx.monitors.start(); } return `${r.armed} set${r.fired ? `, ${r.fired} missed while off` : ''}`; } },
    ...ctx.plugins.bootStages(),   // stockman
    { stage: 'sysmon', run: async () => {
      return (await sysmonUp(fetch, 1000)) ? 'linked' : { ok: false, detail: 'not running' };
    } },
    { stage: 'voice', run: async () => {
      ctx.voice.applyWake();
      ctx.updateMic();
      const stt = engine('stt'), tts = engine('tts');
      ctx.log(`voice engines: configured ${ctx.config.engines.stt}/${ctx.config.engines.tts}, using ${stt.id}/${tts.id} (engines in ${ENGINES})`);
      tts.warm?.(ctx.config.voiceRate);
      if (stt.warm) await stt.warm();
      return `${stt.label} + ${tts.label}${ctx.config.wakeEnabled ? ' + wake word' : ''}`;
    } },
  ]).then(r => { ctx.log(`boot ${r.ok ? 'ok' : 'partial'} in ${r.ms} ms`); return r; });
  ctx.bus.on('boot', e => { ctx.bootLog.push(e); if (e.stage !== 'done') ctx.log(`boot ${e.stage}: ${e.ok ? 'ok' : 'OFF'} ${e.detail} (${e.ms} ms)`); });
});

module.exports = { ctx };
