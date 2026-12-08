// Settings in <dir>/config.json, merged per key against DEFAULTS by typeof, then checked against the schema (config-schema.js) so a refused
// or adjusted value is logged. configVersion + MIGRATIONS: a file with no configVersion is v0 (every file before this field) and loads unchanged.
const fs = require('node:fs');
const path = require('node:path');
const { DEFAULT_MONITORS, cleanMonitors, clampNumber } = require('./proactive/monitor-config');
const { createConfigSchema } = require('./config-schema');

// The version this build writes. Raise it only with a migration below (from: the old version) that turns an old file into the new shape.
const CONFIG_VERSION = 4;

const DEFAULTS = Object.freeze({
  configVersion: CONFIG_VERSION,       // set by save/load, never by hand; see MIGRATIONS
  provider: 'null',
  ollama: Object.freeze({
    host: 'http://127.0.0.1:11434',
    model: 'jarvis-worker:latest',      // main model: technical and long questions
    fastModel: '',                      // quick-chat model when auto routing is on ('' = main model)
    auto: true,                         // route per turn and decide thinking per question
    think: false,                       // thinking when auto is off
    keepAlive: '30m',                   // keep models in VRAM between questions
    numCtx: 0,                          // context window sent to Ollama (2048-131072); 0 = the model's Modelfile num_ctx, else 8192
  }),
  startAtLogin: true,
  engines: Object.freeze({ stt: 'whisper', tts: 'kokoro', wake: 'whisper' }), // tts falls back Kokoro -> Piper -> Windows speech
  wakeEnabled: false,
  wakeInterrupt: 'now',                // "Jarvis" while JARVIS speaks: 'now' cuts the speech | 'sentence' (old) lets it finish
  sttModel: 'ggml-small.en-q5_1.bin', // Whisper model file under engines/whisper (bare *.bin name); small.en on the GPU, base.en when sttGpu is off
  sttGpu: true,                        // Whisper on the GPU (CUDA); falls back to the CPU if it cannot start
  sttPrompt: 'v2',                     // Whisper vocabulary prompt: v0 (original) | v1 (+ command words) | v2 (+ trip words) | none
  vad: 'silero',                       // 'silero' (model, default since Gate 1) | 'energy' (old); silero falls back to energy if it cannot load
  endSilenceMs: 700,                   // quiet that ends a spoken turn; 550 passes the corpus pause set with Silero (Phase 4)
  continuationGuard: false,            // a turn ending on "and"/"the"/... listens 1.5 s more before answering (Phase 4)
  speakerGate: true,                   // once a voice is enrolled, only that voice wakes JARVIS by "Jarvis" (the hotkey always works)
  speakerMode: 'guest',                // gate on: 'guest' = an unrecognised voice still gets answers (no personal data or actions), 'block' = it is ignored
  speakerGuestBelow: 0.30,             // a score under this is a guest; between this and speakerThreshold is unsure (config.json only)
  speakerLearn: true,                  // an owner-matched utterance refines the voice profile
  speakerMargin: 0.10,                 // with more than one voice enrolled, the best match must beat every other person by this much (config.json only)
  speakerLearnAbove: 0.60,             // only a match at least this strong is learned from (config.json only)
  speakerThreshold: 0.45,              // cosine match needed (same voice ~0.8-0.9, another voice ~0.1-0.3)
  micDeviceId: null,
  voiceRate: 1.0,
  hotkeys: Object.freeze({ chat: 'Control+Space', voice: 'Control+Shift+Space' }),
  constrainTools: true,                // repair a tool call that names no tool or has bad arguments with a schema-constrained decode (tools/constrain.js)
  port: 47801,
  // knowledge & live data (spec 2026-11-10-knowledge §3): allowlisted lookups only
  online: Object.freeze({ enabled: true, weather: true, news: true, sports: true, wiki: true, web: true, lyrics: true, finance: true, broker: false, alerts: false, maps: true, phone: false, prices: false }),   // prices: the regional average grocery prices (api.bls.gov, src/core/prices/regional.js), OFF until you switch it on; broker: Alpaca paper (StockMan, D23) is OFF until you switch it on; phone: the phone app's content-free push ping (fcm.googleapis.com), OFF until you switch it on
  // who the user is: JARVIS addresses them by name and treats this as known (settings or "call me ...")
  user: Object.freeze({ name: '', about: '' }),
  location: Object.freeze({ city: 'Abilene, TX', lat: 32.4487, lon: -99.7331, country: 'US', units: 'F' }),
  news: Object.freeze({ feeds: Object.freeze([
    'https://feeds.bbci.co.uk/news/rss.xml',
    'https://feeds.npr.org/1001/rss.xml',
    'https://feeds.arstechnica.com/arstechnica/index',
    'https://www.sciencedaily.com/rss/all.xml',
  ]) }),
  sports: Object.freeze({ follow: Object.freeze([]) }),   // [{ league: 'nfl', team: 'Cowboys' }]
  // the user's YouTube Music playlists (plan 2026-11-10-ytm-playlists): all data is read live; these are only preferences
  music: Object.freeze({
    aliases: Object.freeze([]),         // [{ alias: 'gym', playlistId: 'PL...' }] spoken shortcuts
    libraryTtlSec: 300,                 // how long the playlist list stays fresh
    playlistTtlSec: 120,                // how long one playlist's songs stay fresh
    digestSize: 30,                     // playlists named to the model in its prompt
    maxBulk: 25,                        // most songs added to a playlist in one go
    logPlays: true,                     // keep a local log of what you listen to (music_stats); off stops logging
  }),
  // PC control: extra apps JARVIS may open, { "spoken name": "C:\path\app.exe" or a Start menu AppID }
  pc: Object.freeze({ apps: Object.freeze({}) }),
  // browser skills (tabs, page text, history...) through the Chrome extension: off until the user turns it on in settings
  browser: Object.freeze({ enabled: false }),
  // JARVIS speaking unasked (timers): quiet hours and Do-not-disturb give a notification only
  proactive: Object.freeze({ enabled: true, dnd: false, quietStart: '22:00', quietEnd: '07:00', minGapSec: 10, chime: true, monitors: DEFAULT_MONITORS, cooldownMin: 15, maxPerHour: 6 }),
  // long-term memory (cortex wave 1): summarize finished chats into the review queue; recall past chats in answers
  memory: Object.freeze({ autoCapture: true, usePastChats: true }),
  // the cortex's embedding model in the local Ollama (only pulled after the user clicks Install and confirms)
  // wallpaperLabels: the wallpaper may ask for a few words per memory node it shows (strict local route, see core/bridge.js)
  cortex: Object.freeze({ embedModel: 'nomic-embed-text', wallpaperLabels: true }),
  // how he talks (core/voice/dialect.js): the dialect names his word choice and register, the rest tunes the spoken text
  speech: Object.freeze({ dialect: 'human-jarvis', contractions: true, pauses: true, dateOrder: 'mdy', speakChatReplies: false }),   // speakChatReplies: also say the answer to a typed message out loud
  // the offline library (Kiwix/ZIM store): an absolute folder, default where scripts/install-library.ps1 puts it
  library: Object.freeze({ dir: 'C:\\JarvisData\\library' }),
  // live state: windowTitle puts the title of the window in front into the live picture (it can hold private text; never sent on any stream or into the prompt)
  livestate: Object.freeze({ windowTitle: false }),
  // screen vision: the main model reads the screen (no second model in VRAM); captures are shrunk to maxEdge px on the long side first
  vision: Object.freeze({ maxEdge: 1024, maxTokens: 300 }),
  // morning brief (core/brief): auto = offer it on the first wake of the day; lastDate = local day it last ran ('YYYY-MM-DD' or '')
  brief: Object.freeze({ auto: true, onFirstWake: true, newsCount: 3, lastDate: '' }),
  // trips and commute (spec 2026-12-01): fuel reserve as a fraction of the tank, a break every N minutes of driving, meal windows ['HH:MM','HH:MM'] to
  // suggest a stop in, minutes of buffer before the leave-by time, and stops closer than mergeWithinMin minutes are merged into one
  // phone app (src/core/phone, plan 2026-12-05-phone-app): its 127.0.0.1 server for `tailscale serve`. OFF until you switch it on in Settings → Phone
  phone: Object.freeze({ enabled: false, notifyUnlock: true }),   // notifyUnlock: a notice each time the phone app unlocks
  trips: Object.freeze({ reserveFraction: 0.25, breakEveryMin: 120, mealWindows: Object.freeze([Object.freeze(['11:30', '13:30']), Object.freeze(['17:30', '19:30'])]), leaveBufferMin: 5, mergeWithinMin: 30 }),
});

const VADS = ['silero', 'energy'];
const NESTED = ['user', 'engines', 'hotkeys', 'ollama', 'online', 'location', 'news', 'sports', 'music', 'proactive', 'pc', 'browser', 'memory', 'cortex', 'speech', 'library', 'livestate', 'vision', 'brief', 'trips', 'phone'];
const MODEL_NAME = /^[\w.:-]{1,64}$/;   // an Ollama model tag, e.g. nomic-embed-text:latest
const HHMM = /^(?:[01]\d|2[0-3]):[0-5]\d$/;   // "22:00"
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);

// micDeviceId defaults to null but holds a string: accept string or null.
function okValue(key, def, v) {
  if (key === 'micDeviceId') return v === null || typeof v === 'string';
  if (key === 'vad') return VADS.includes(v);
  if (key === 'wakeInterrupt') return v === 'now' || v === 'sentence';
  if (key === 'speakerMode') return v === 'guest' || v === 'block';
  if (key === 'speakerGuestBelow') return typeof v === 'number' && v >= 0.1 && v <= 0.5;
  if (key === 'speakerMargin') return typeof v === 'number' && v >= 0.02 && v <= 0.4;
  if (key === 'speakerLearnAbove') return typeof v === 'number' && v >= 0.5 && v <= 0.95;
  if (key === 'speakerThreshold') return typeof v === 'number' && v >= 0.2 && v <= 0.9;
  if (key === 'sttPrompt') return ['v0', 'v1', 'v2', 'none'].includes(v);
  if (key === 'sttModel') return typeof v === 'string' && /^[\w-][\w.-]*\.bin$/.test(v);
  if (typeof def === 'number') return typeof v === 'number' && Number.isFinite(v);
  return typeof v === typeof def;
}

// list values keep only well-formed items
function cleanList(key, k, list) {
  if (key === 'news' && k === 'feeds') return [...new Set(list.map(require('./net/policy').feedUrl).filter(Boolean))].slice(0, 20);
  if (key === 'sports' && k === 'follow') return list.filter(x => isObj(x) && typeof x.league === 'string' && typeof x.team === 'string').map(x => ({ league: x.league, team: x.team }));
  if (key === 'music' && k === 'aliases') return list.filter(x => isObj(x) && typeof x.alias === 'string' && x.alias.trim() && typeof x.playlistId === 'string' && /^[A-Za-z0-9_-]{2,64}$/.test(x.playlistId)).map(x => ({ alias: x.alias.trim().slice(0, 50), playlistId: x.playlistId })).slice(0, 50);
  return list;
}

// trips.mealWindows: 1 to 4 [start, end] pairs of HH:MM with start before end, else the whole list falls back to the default
function validMealWindows(v) {
  return Array.isArray(v) && v.length >= 1 && v.length <= 4 && v.every(w => Array.isArray(w) && w.length === 2 && w.every(t => typeof t === 'string' && HHMM.test(t)) && w[0] < w[1]);
}

// pc.apps: only well-formed { name: target } pairs (see pc/apps.js validAppTarget)
function cleanApps(v) {
  if (!isObj(v)) return {};
  const { validAppTarget } = require('./pc/apps');
  return Object.fromEntries(Object.entries(v).filter(([n, t]) => n.trim() && n.length <= 60 && validAppTarget(t)).slice(0, 50));
}

// Ordered, each from N to N+1, run on the raw file before merge() (which only keeps what DEFAULTS knows). v0 -> v1 changes nothing: it only
// gives the file its configVersion on the next save. A later change that renames or reshapes a setting adds an entry here, with a test.
const MIGRATIONS = Object.freeze([
  { from: 0, to: 1, name: 'stamp configVersion', run: raw => raw },
  // Kokoro replaced Piper as the voice (2026-11-29); Piper was the default, so a file saying piper moves once. Choosing Piper again in
  // Settings after this sticks, since the file is then version 2.
  { from: 1, to: 2, name: 'voice piper to kokoro', run: raw => (isObj(raw.engines) && raw.engines.tts === 'piper' ? { ...raw, engines: { ...raw.engines, tts: 'kokoro' } } : raw) },
  // The main model now reads the screen (2026-12-05): vision.model and vision.keepAlive are gone (merge() drops them), and the old
  // default capture size 1280 moves once to the new, faster 1024. Any other size was set by hand and stays.
  { from: 2, to: 3, name: 'screen vision on the main model', run: raw => (isObj(raw.vision) && raw.vision.maxEdge === 1280 ? { ...raw, vision: { ...raw.vision, maxEdge: 1024 } } : raw) },
  // The Whisper prompt default moved from v0 to v2 (trip and command words, 2026-12-05): "plan a trip to Dallas" was misheard.
  // v0 was the old default, so a file saying v0 moves once; any other choice stays, and picking v0 again later sticks.
  { from: 3, to: 4, name: 'whisper prompt v0 to v2', run: raw => (raw.sttPrompt === 'v0' ? { ...raw, sttPrompt: 'v2' } : raw) },
]);

// -> { raw, from, to } with raw migrated step by step; a file newer than this build is read as it is (unknown keys are dropped by merge())
function migrate(raw, log = () => {}) {
  if (!isObj(raw)) return { raw, from: 0, to: CONFIG_VERSION };
  const from = Number.isInteger(raw.configVersion) && raw.configVersion >= 0 ? raw.configVersion : 0;
  let v = from, cur = raw;
  if (from > CONFIG_VERSION) { log(`config: config.json is version ${from}, newer than this build (${CONFIG_VERSION}); reading what it knows`); return { raw, from, to: from }; }
  while (v < CONFIG_VERSION) {
    const m = MIGRATIONS.find(x => x.from === v);
    if (!m) { log(`config: no migration from version ${v}; reading the file as it is`); break; }
    cur = m.run(cur); v = m.to;
    log(`config: migrated config.json from version ${m.from} to ${m.to} (${m.name})`);
  }
  return { raw: cur, from, to: v };
}

function merge(raw) {
  const out = {};
  for (const [key, def] of Object.entries(DEFAULTS)) {
    const v = isObj(raw) ? raw[key] : undefined;
    if (NESTED.includes(key)) {
      out[key] = {};
      for (const [k, d] of Object.entries(def)) {
        const sv = isObj(v) ? v[k] : undefined;
        if (key === 'pc' && k === 'apps') { out[key][k] = cleanApps(sv); continue; }
        if (Array.isArray(d)) out[key][k] = Array.isArray(sv) ? cleanList(key, k, sv) : [...d];
        else if (typeof d === 'number') out[key][k] = typeof sv === 'number' && Number.isFinite(sv) ? sv : d;
        else out[key][k] = typeof sv === typeof d ? sv : d;
      }
      if (key === 'ollama' && !(Number.isInteger(out[key].numCtx) && out[key].numCtx >= 2048 && out[key].numCtx <= 131072)) out[key].numCtx = 0;   // out of range = automatic
      if (key === 'proactive') {
        for (const k of ['quietStart', 'quietEnd']) if (!HHMM.test(out[key][k])) out[key][k] = def[k];
        out[key].minGapSec = Math.round(Math.max(3, Math.min(120, out[key].minGapSec)));
        out[key].monitors = cleanMonitors(isObj(v) ? v.monitors : undefined);
        out[key].cooldownMin = clampNumber(out[key].cooldownMin, 1, 240);
        out[key].maxPerHour = clampNumber(out[key].maxPerHour, 1, 60);
      }
      if (key === 'brief') {
        out[key].newsCount = Math.round(clampNumber(out[key].newsCount, 1, 5));
        if (!/^(?:|\d{4}-\d{2}-\d{2})$/.test(out[key].lastDate)) out[key].lastDate = def.lastDate;
      }
      if (key === 'trips') {
        out[key].reserveFraction = Math.max(0.1, Math.min(0.5, out[key].reserveFraction));   // a fraction: clampNumber would round it to a whole number
        out[key].breakEveryMin = clampNumber(out[key].breakEveryMin, 60, 240);
        out[key].leaveBufferMin = clampNumber(out[key].leaveBufferMin, 0, 30);
        out[key].mergeWithinMin = clampNumber(out[key].mergeWithinMin, 0, 120);
        const mw = isObj(v) ? v.mealWindows : undefined;
        out[key].mealWindows = validMealWindows(mw) ? mw.map(w => [w[0], w[1]]) : def.mealWindows.map(w => [...w]);
      }
      if (key === 'library' &&!path.isAbsolute(out[key].dir)) out[key].dir = def.dir;   // inspectConfig reports library.dir as ignored
      if (key === 'cortex' && !MODEL_NAME.test(out[key].embedModel)) out[key].embedModel = def.embedModel;
    } else {
      out[key] = v !== undefined && okValue(key, def, v) ? v : def;
      if (key === 'endSilenceMs') out[key] = Math.round(Math.max(300, Math.min(1500, out[key])));
    }
  }
  out.configVersion = CONFIG_VERSION;
  if (out.speakerGuestBelow >= out.speakerThreshold) out.speakerGuestBelow = DEFAULTS.speakerGuestBelow >= out.speakerThreshold ? Math.round(out.speakerThreshold * 0.5 * 1000) / 1000 : DEFAULTS.speakerGuestBelow;   // guests sit below the owner threshold
  return out;
}

// log(line): called once for each value the load refused or adjusted, and for each migration step; never throws, never stops the load
function loadConfig(dir, { log = () => {} } = {}) {
  const file = path.join(dir, 'config.json');
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return merge({}); }
  try {
    const { raw } = migrate(JSON.parse(text), log);
    for (const p of schema.validate(raw)) log(`config: ${p.path} ${p.problem}; using the default or the nearest allowed value`);
    return merge(raw);
  } catch {
    try { fs.renameSync(file, path.join(dir, 'config.broken.json')); } catch { /* best effort */ }
    return merge({});
  }
}

function saveConfig(dir, config) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'config.json');
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(merge(config), null, 2));
  fs.renameSync(tmp, file);
}

// config.json against what is in effect (for self_config and the self-check). Reads only.
//   ignored: keys in the file that are unknown, or whose value was refused or adjusted by merge()
//   changed: settings in effect that differ from DEFAULTS
//   broken:  an earlier unreadable config.json was set aside as config.broken.json
function inspectConfig(dir) {
  const file = path.join(dir, 'config.json');
  const out = { file, exists: false, error: '', broken: fs.existsSync(path.join(dir, 'config.broken.json')), ignored: [], changed: [] };
  let raw = {};
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    out.exists = true;
    if (!isObj(raw)) { out.error = 'config.json is not an object'; raw = {}; }
  } catch (err) {
    if (err.code !== 'ENOENT') { out.exists = true; out.error = err.message; }
  }
  const config = merge(raw);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  for (const [key, v] of Object.entries(raw)) {
    if (!Object.hasOwn(DEFAULTS, key)) out.ignored.push(key);
    else if (NESTED.includes(key) && isObj(v)) {
      for (const [k, sv] of Object.entries(v)) if (!Object.hasOwn(DEFAULTS[key], k) || !same(sv, config[key][k])) out.ignored.push(`${key}.${k}`);
    } else if (!same(v, config[key])) out.ignored.push(key);
  }
  for (const [key, def] of Object.entries(DEFAULTS)) {
    if (NESTED.includes(key)) { for (const k of Object.keys(def)) if (!same(config[key][k], def[k])) out.changed.push(`${key}.${k}`); }
    else if (!same(config[key], def)) out.changed.push(key);
  }
  return { ...out, config };
}

const schema = createConfigSchema(DEFAULTS, NESTED, { HHMM, MODEL_NAME });

module.exports = { DEFAULTS, CONFIG_VERSION, MIGRATIONS, HHMM, MODEL_NAME, schema: schema.schema, validateConfig: schema.validate, migrate, loadConfig, saveConfig, inspectConfig };
