// Local event bridge for the wallpaper (spec §5). Binds 127.0.0.1 only.
//   GET  /ai/hello            { app: 'jarvis-core', version }  (port discovery)
//   GET  /ai/stream           SSE: "event: <type>\ndata: <json>"; current state + provider on connect. Structural fields only (allowlist in publicEvent): no free text
//   POST /ai/open[?mode=voice] 204; foreign Origins refused (the wallpaper sends none)
//   GET  /ai/brain[?max=&focus=1,2]   the shape of the cortex (ids, kinds, weights, links), no text
//   GET  /ai/radar, /ai/radar/<n>.png   radar frame times and images (same origin rule as labels: only a page with no Origin or file://)
//   GET  /ai/radar/conus, /ai/radar/conus/<n>.png   the US composite: fixed EPSG:4326 box, frame times, PNGs (same origin rule)
//   GET  /ai/brain/labels?ids=1,2     a few words per node: only when the user allows it, and only to a page with no Origin
//                                     or file:// (never a localhost web page or a sandboxed frame, which sends Origin: null)
//   GET  /ai/activity                 the activity journal (core/activity/journal.js): what JARVIS did, turn by turn, and background
//                                     fetches. Same origin rule as labels; the words (what was asked, arguments, results, the reply)
//                                     only while cortex.wallpaperLabels is on, else the structure alone ({ words: false })
//   GET  /ai/activity/explain?id=     JARVIS explains one entry in a few sentences ({ text }); words on only, one at a time
//   GET  /ai/media                    the playing song's title, artist and album ({} when YouTube Music has nothing)
//   GET  /ai/media/queue, /ai/media/playlists   what plays next; the playlists the song can be saved to
//   POST /ai/media                    { action, ... } control the player or save the song (core/media/wallpaper.js; JSON ≤ 1 KB,
//                                     10 a second, burst 5). The wallpaper's music player: jarvis-desktop docs/jarvis-core-media-routes.md
//   GET  /ai/trip, /ai/commute        the planned trip (the Plan) and the commute (the Commute) as JSON, {} when there is none. Same origin rule as
//                                     /ai/activity (no Origin, or file://): a plan holds where the user is going
//   GET  /ai/trip/tiles/(road|flow)/{z}/{x}/{y}.png   TomTom map and traffic tiles, z 3 to 18, cached on disk by the trips plugin (same origin rule)
//   POST /ai/globe/state              the wallpaper's view: mode, camera centre, layers on, selection (core/globe/view-state.js; JSON ≤ 2 KB,
//                                     5 a second, burst 10; 204, or 400 with the field name). Numbers, enums and ids only. Kept in memory for
//                                     30 s: never written, logged or re-broadcast. jarvis-desktop docs/jarvis-core-globe-link-routes.md §2
//   GET  /ai/globe/summary            one caption for the Explore view ("HEAVY AIR TRAFFIC OVER TEXAS"), only given a `summary` hook. { line, source: 'model' | 'template' }, 204 for nothing
//                                     to say. Free text, so a pull route and never on the stream. Same origin rule as labels, and only while cortex.wallpaperLabels is on
//                                     (403 { error: 'words off' }); 1 a second, burst 3 (429). jarvis-desktop docs/jarvis-core-view-summary-routes.md
//   GET  /ai/globe/tools, POST /ai/globe/tool   the globe over MCP, only when given an `mcp` hook (src/mcp/route.js): off unless mcp.json says so, never with an
//                                     Origin header, a bearer token that is new at every core start, no CORS headers. docs/specs/2026-12-01-globe-mcp.md
// Host/Origin rules copied from sysmon-widget/src/main/bridge.js (okHost, okOrigin).
const http = require('node:http');
const { LAYER_IDS, SELECTION_KINDS, KEY_RE, RADIO_GENRES } = require('./globe/view-state');

const HOST = '127.0.0.1';
const DEFAULT_PORTS = [47801, 47802, 47803, 47804, 47805, 47806];
const LEVEL_MIN_MS = 1000 / 30; // ≤ 30 Hz per source
const CLIENT_MAX_BUFFER = 1024 * 1024;   // bytes waiting for one client; over this it is not reading and is dropped

const okOrigin = o => !o || o === 'null' || o === 'file://' || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(o);

function listen(server, port) {
  return new Promise((res, rej) => {
    const onErr = err => { server.off('listening', onOk); rej(err); };
    const onOk = () => { server.off('error', onErr); res(); };
    server.once('error', onErr);
    server.once('listening', onOk);
    server.listen(port, HOST);
  });
}

// The globe ops added by the core-globe-link plan (spec §3; eight of them, then the three radio ops of plan 12). Each lists the fields it REQUIRES, in the form field → check(value, event).
// An event for one of these ops is forwarded only when every required field passes; it carries nothing else. Otherwise it is
// reduced to { type, t }. The old ops (focus zoom home time) keep the flat field pass in PUBLIC_FIELDS.globe.
const GLOBE_PTS_MAX = 200;
const GLOBE_PTS_MIN = { pin: 1, line: 2, ring: 3, region: 3 };
const isId = v => typeof v === 'string' && KEY_RE.test(v) ? v : undefined;
const isKind = v => SELECTION_KINDS.includes(v) ? v : undefined;
const isOn = v => typeof v === 'boolean' ? v : undefined;
const isLatLon = p => Array.isArray(p) && p.length === 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Math.abs(p[0]) <= 90 && Math.abs(p[1]) <= 180;
// pts depend on the shape: a pin is 1 point, a line 2 to 200, a ring or region 3 to 200. One bad point (or too many) drops the lot.
const isShape = v => (typeof v === 'string' && Object.hasOwn(GLOBE_PTS_MIN, v) ? v : undefined);   // a string only: hasOwn would turn ['pin'] or an object with toString into 'pin'
const drawPts = (v, ev) => {
  const shape = isShape(ev.shape);
  if (!shape || !Array.isArray(v)) return undefined;
  const max = shape === 'pin' ? 1 : GLOBE_PTS_MAX;
  if (v.length < GLOBE_PTS_MIN[shape] || v.length > max) return undefined;
  const out = [];
  for (let i = 0; i < v.length; i++) {   // by index: a hole in a sparse array is a bad point, not something `every` skips
    if (!isLatLon(v[i])) return undefined;
    out.push([v[i][0], v[i][1]]);
  }
  return out;
};
// plan 21 (map-drawing spec, "The wire"). An op whose fields are not simply all required is a function ev -> its fields | undefined (undefined drops the event to { type, t }).
// The rule beside "every required field is valid" is "every optional field that is present is valid": a field that is there and wrong is never ignored, so the event never becomes a looser one.
const REGION_RE = /^[csm]-[a-z0-9-]{1,38}$/;
const isRegion = v => (typeof v === 'string' && REGION_RE.test(v) && require('./globe/area').isRegionId(v) ? v : undefined);   // the shape of an id, and a row of the outline table
// plan 23 (directions-tours spec "The wire" 1): a route line carries mode, min and km, all three or none, only on a line. One that is present and wrong, a partial set, or any of them on another shape drops the event
const ROUTE_MODES = ['drive', 'walk', 'bike'];
const inInt = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
function routeFields(ev, shape) {
  const n = ['mode', 'min', 'km'].filter(k => ev[k] !== undefined).length;
  if (n === 0) return {};
  if (n !== 3 || shape !== 'line') return undefined;
  return typeof ev.mode === 'string' && ROUTE_MODES.includes(ev.mode) && inInt(ev.min, 1, 10080) && inInt(ev.km, 1, 4000) ? { mode: ev.mode, min: ev.min, km: ev.km } : undefined;
}
function drawFields(ev) {
  const shape = isShape(ev.shape), id = isId(ev.id);
  if (!shape || !id) return undefined;
  const route = routeFields(ev, shape);
  if (!route) return undefined;
  const hasPts = ev.pts !== undefined, hasRegion = ev.region !== undefined;
  if (hasPts === hasRegion) return undefined;                       // both, or neither
  if (hasRegion) { const region = isRegion(ev.region); return shape === 'region' && region ? { shape, id, region } : undefined; }
  const pts = drawPts(ev.pts, ev);
  return pts ? { shape, id, pts, ...route } : undefined;
}
function clearFields(ev) {
  const hasWhat = ev.what !== undefined, hasId = ev.id !== undefined;
  if (hasWhat && hasId) return undefined;
  if (hasWhat) return ev.what === 'marks' || ev.what === 'all' ? { what: ev.what } : undefined;
  if (hasId) { const id = isId(ev.id); return id ? { id } : undefined; }
  return {};
}
// Sky Lab over the wallpaper (core/space/skylab-control.js, jarvis-desktop js/skylab-overlay.js): { id, close: true } or { id, view?, params?, cmd? } with at least
// a view or a cmd. The id comes back as the ack in the view state. Params and cmd fields are ids and numbers only; one that is present and wrong drops the event
const SL_VIEW = /^[a-z]{2,20}$/, SL_KEY = /^[a-z]{1,12}$/, SL_VAL = /^[A-Za-z0-9_.+ -]{1,40}$/;
const SL_OPS = ['open', 'press', 'pick', 'slide', 'zoom', 'turn', 'faster', 'slower', 'pause', 'play', 'next', 'prev', 'goto'];
function slFlat(o, max) {
  if (o === null || typeof o !== 'object' || Array.isArray(o)) return undefined;
  const e = Object.entries(o);
  if (e.length > max) return undefined;
  const out = {};
  for (const [k, v] of e) { if (!SL_KEY.test(k) || !((typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && SL_VAL.test(v)))) return undefined; out[k] = v; }
  return out;
}
function skylabFields(ev) {
  const id = isId(ev.id);
  if (!id) return undefined;
  if (ev.close !== undefined) return ev.close === true && ev.view === undefined && ev.cmd === undefined ? { id, close: true } : undefined;
  const out = { id };
  if (ev.view !== undefined) { if (typeof ev.view !== 'string' || !SL_VIEW.test(ev.view)) return undefined; out.view = ev.view; }
  if (ev.params !== undefined) { const p = slFlat(ev.params, 12); if (!p || !out.view) return undefined; out.params = p; }
  if (ev.cmd !== undefined) { const c = slFlat(ev.cmd, 8); if (!c || !SL_OPS.includes(c.op)) return undefined; out.cmd = c; }
  return out.view || out.cmd ? out : undefined;
}
const GLOBE_OPS = new Map([
  ['select', { kind: isKind, key: isId }],
  ['track', { kind: v => (v === 'flight' || v === 'ship' || v === 'satellite' ? v : undefined), key: isId, on: isOn }],   // a point, body or memory node cannot be followed
  ['layer', { id: v => (LAYER_IDS.includes(v) ? v : undefined), on: isOn }],
  ['style', { style: isId }],
  ['filter', { kind: isKind, field: isId, value: v => (typeof v === 'number' && Number.isFinite(v) ? v : isId(v)) }],
  ['draw', drawFields],                // plan 21: shape, id and exactly one of pts or region
  ['clear', clearFields],              // plan 21: nothing, or what, or id (never both)
  ['tour', { id: isId }],
  // plan 12 (radio spec, "Voice"): a stable station number, a genre word or nothing at all: numbers and enums, no text
  ['radio', { rid: v => (Number.isSafeInteger(v) && v >= 1 && v <= 2 ** 40 ? v : undefined) }],
  ['radio_near', { genre: v => (v === 'any' || RADIO_GENRES.includes(v) ? v : undefined) }],
  ['radio_stop', {}],
  ['skylab', skylabFields],
]);

const okLabelOrigin = o => !o || o === 'file://';
const idList = v => String(v || '').split(',').map(Number).filter(Number.isInteger).slice(0, 48);

// dashboard = { query(opts) → summary, files: { html, js, css } } | null: the analytics page (src/ui/dashboard) and its numbers, same-origin only
// stockman = { state() → Promise<object>, files: { html, js, css } } | null: the StockMan page (src/ui/stockman) at /ai/stockman and its numbers at
//   /ai/stockman/state; same-origin only, like the analytics page. The numbers are the engine's own read-only measurements (no conversation text).
// radar = { frames() → { halfKm, times } | null, frame(i) → Buffer | null } | null: NOAA radar frames around home for the globe. Only times and the box size go out, never where home is.
// brain = { view(opts), labels(ids), labelsOn(), skills() } | null: the cortex picture for the wallpaper (skills() = the skill groups, so tools can fire their neuron)
// media = { words(), command(body) → { code, body? }, queue(), playlists() → { code, body } } | null: the wallpaper's music player (core/media/wallpaper.js)
// activity = { list({ words }), explain(id) → Promise<string | null>, wordsOn() } | null: the Activity panel's journal (core/activity/journal.js)
// trips = { plan() → Plan | null, commute() → Commute | null, tile(layer, z, x, y) → Promise<Buffer | null> } | null: the trips plugin's routes (core/trips/plugin.js)
// mcp = { owns(url), handle(req, res) } | null: the globe over MCP (src/mcp/route.js). It decides everything for its two paths itself (switches, Origin, token); only the Host rule is applied here first.
// summary = { line() → Promise<{ line, source } | null>, wordsOn() } | null: GET /ai/globe/summary (core/globe/summary.js createSummaryService). The route exists only when it is given.
// viewState = { set(body) → { ok: true } | { ok: false, field } } | null: where POST /ai/globe/state puts what the wallpaper shows (core/globe/view-state.js)
const MEDIA_BODY_MAX = 1024;
const GLOBE_BODY_MAX = 2048;
// a token bucket: take() is true while there is a token left
function bucket({ perSec, burst }) {
  let tokens = burst, at = Date.now();
  return () => {
    const t = Date.now();
    tokens = Math.min(burst, tokens + (t - at) / 1000 * perSec); at = t;
    if (tokens < 1) return false;
    tokens -= 1;
    return true;
  };
}
async function startBridge({ bus, version, onOpen = () => {}, ports = DEFAULT_PORTS, pingMs = 15000, clientMaxBuffer = CLIENT_MAX_BUFFER, brain = null, dashboard = null, stockman = null, radar = null, media = null, activity = null, trips = null, viewState = null, summary = null, mcp = null, mediaRate = { perSec: 10, burst: 5 }, globeRate = { perSec: 5, burst: 10 }, summaryRate = { perSec: 1, burst: 3 } }) {
  const clients = new Set();
  let dropped = 0;
  let port = null;
  let lastState = { type: 'state', t: Date.now(), state: 'idle' };
  let lastProvider = null;
  let lastWeather = null;      // replayed to a wallpaper that connects later, so the threat level and warning outlines are there at once
  let lastMedia = null;        // the same for the music player: what YouTube Music is doing, without waiting for the next read
  const takeMedia = bucket(mediaRate), takeGlobe = bucket(globeRate), takeSummary = bucket(summaryRate);   // POST /ai/media and POST /ai/globe/state each have their own
  let explaining = false;   // one explanation at a time: each is a model call
  const lastLevel = new Map(); // source -> time sent
  const BOOT_REPLAY_MS = 20000;
  let bootEvents = [];         // replayed to clients that connect during boot (the wallpaper often starts later)

  const okHost = h => h === `${HOST}:${port}` || h === `localhost:${port}`; // blocks DNS rebinding

  // A stalled client (a paused wallpaper) would make Node hold every event for it in memory.
  // It is dropped instead; EventSource reconnects (retry: 3000) and gets the current state again.
  function send(res, text) {
    if (res.writableLength > clientMaxBuffer) { clients.delete(res); dropped++; res.destroy(); return; }
    res.write(text);
  }
  // Any page on localhost (or a sandboxed frame, which sends Origin: null) may read this stream, so no words go out on it:
  // not the conversation, and not what a log line, a search, a timer, a heard phrase or an error message says.
  // publicEvent is an ALLOWLIST: per event type, only structural fields pass (names, phases, ids, numbers, booleans, enums).
  // Everything else is dropped, and an event type that is not listed forwards only { type, t }.
  // The wallpaper draws a spark per token and a caption per phase, not the text. The chat window reads the bus, not this.
  const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
  const bool = v => (typeof v === 'boolean' ? v : undefined);
  const word = v => (typeof v === 'string' && /^[\w.:\/@-]{1,80}$/.test(v) ? v : undefined);       // an id or name, never a sentence
  const oneOf = (...set) => v => (set.includes(v) ? v : undefined);
  const ids = v => (Array.isArray(v) ? v.filter(Number.isInteger).slice(0, 200) : undefined);
  const trail = v => (Array.isArray(v) ? v.slice(0, 200).map(p => (Array.isArray(p) ? p.slice(0, 3).map(n => (Number.isFinite(n) ? n : 0)) : [])) : undefined);
  // NWS warning outlines for the globe: up to 8 rings of up to 200 [lat, lon] pairs, each with a severity. Numbers only, no event names.
  const rings = v => (Array.isArray(v) ? v.slice(0, 8).filter(p => ['severe', 'extreme'].includes(p?.sev) && Array.isArray(p.ring)).map(p => ({ sev: p.sev, ring: p.ring.slice(0, 200).filter(q => Array.isArray(q) && Number.isFinite(q[0]) && Number.isFinite(q[1])).map(q => [q[0], q[1]]) })) : undefined);
  const PUBLIC_FIELDS = {
    state: { state: oneOf('idle', 'listening', 'thinking', 'speaking', 'error') },
    token: { prob: num },                                                          // text blanked, alts reduced to their weights below
    reasoning: { chars: num },
    tool: { id: word, name: word, phase: oneOf('start', 'end'), ok: bool, soft: bool, badArgs: bool },
    context: { used: num, max: num },
    level: { source: oneOf('mic', 'tts'), rms: num },
    wake: {},
    provider: { id: word, label: v => (typeof v === 'string' ? v.slice(0, 40) : undefined), ready: bool },
    log: { level: oneOf('debug', 'info', 'warn', 'error') },
    route: { tier: word, think: bool, model: word },
    turn: { provider: word, source: word, model: word, tier: word, think: bool, promptTokens: num, completionTokens: num, ms: num, tps: num, toolRounds: num },
    boot: { stage: word, ok: bool, ms: num },
    mic: { ok: bool },
    net: { source: word, ok: bool, cached: bool, offline: bool, stale: bool, refused: bool, ms: num, ageMs: num },
    brain: { op: word, seeds: ids, items: ids, ids, count: num, links: num, trail },
    web: { ok: bool, ms: num, bytes: num, results: num },
    timer: { id: word, kind: word, due: num, missed: bool },
    ytprompt: { kind: word, confirmed: bool },
    followup: { kind: word },
    clarify: { kind: word },
    cortex: { level: oneOf('debug', 'info', 'warn', 'error') },
    memory: { level: oneOf('ok', 'warn', 'critical'), rssMB: num, heapMB: num, externalMB: num, peakMB: num },
    modelfail: { model: word },
    speaker: { ok: bool, score: num, verdict: oneOf('owner', 'unsure', 'resident', 'family', 'guest') },
    reply: { kind: oneOf('answer', 'question', 'decline', 'confirm'), chars: num },   // the turn's reply was released by the gate: kind and length, never text
    weather: { level: oneOf('none', 'watch', 'warning', 'severe', 'extreme'), kind: oneOf('wind', 'flood', 'storm', 'alert'), etaHours: num, polys: rings },   // the threat level for home and the outlines of active warnings: structural only
    globe: { op: oneOf('focus', 'zoom', 'home', 'time', ...GLOBE_OPS.keys()), target: word, lat: num, lon: num, span: num, dir: num, mode: oneOf('jump', 'run', 'pause', 'now'), ts: num, rate: num },   // where to look: numbers and a continent name, no free text
    media: { state: oneOf('playing', 'paused', 'buffering', 'stopped'), pos: num, dur: num, track: num },   // YouTube Music's player: the song's words are only at GET /ai/media
    trip: { op: oneOf('plan', 'update', 'clear', 'show', 'fly'), id: word, rev: num },   // a planned trip changed: which, and its revision; the plan itself is at GET /ai/trip
    commute: { rev: num },   // the commute was worked out again; the numbers are at GET /ai/commute
  };
  const INTERNAL = new Set(['turn.phase', 'voice.mode', 'mic.status']);
  function publicEvent(ev) {
    // a 'draft' token (JARVIS still composing; the reply gate holds the text) reaches the wallpaper as the same blank 'token' spark as before
    const type = ev.type === 'draft' ? 'token' : ev.type;
    const out = { type, t: ev.t };
    const spec = PUBLIC_FIELDS[type];
    if (!spec) return out;
    for (const [k, ok] of Object.entries(spec)) { const v = ok(ev[k]); if (v !== undefined) out[k] = v; }
    if (type === 'globe' && GLOBE_OPS.has(out.op)) {
      // one of the new ops: only its own required fields, all of them valid, or nothing
      const spec = GLOBE_OPS.get(out.op);
      const fields = { type, t: ev.t, op: out.op };
      if (typeof spec === 'function') { const f = spec(ev); return f ? { ...fields, ...f } : { type, t: ev.t }; }
      for (const [k, ok] of Object.entries(spec)) { const v = ok(ev[k], ev); if (v === undefined) return { type, t: ev.t }; fields[k] = v; }
      return fields;
    }
    if (type === 'token') {
      out.text = '';
      if (Array.isArray(ev.alts)) out.alts = ev.alts.slice(0, 8).map(a => ({ prob: num(a?.prob) ?? 0 }));
    }
    // a fetch or tool call that no turn caused (no corr: the radar frames, the weather watch, a scheduled task) is marked, so the
    // wallpaper never draws it as JARVIS working on something the user asked
    if ((type === 'net' || type === 'tool') && ev.corr === undefined) out.bg = true;
    if (ev.type === 'boot' && ev.stage === 'done' && /^\d+ of \d+ ready$/.test(ev.detail)) out.detail = ev.detail;
    return out;
  }
  function write(res, ev) {
    const out = publicEvent(ev);
    send(res, `event: ${out.type}\ndata: ${JSON.stringify(out)}\n\n`);
  }

  const offBus = bus.on('*', ev => {
    if (INTERNAL.has(ev.type)) return;   // per-producer channels: presence turns them into the 'state' event this stream carries
    if (ev.type === 'state') lastState = ev;
    if (ev.type === 'provider') lastProvider = ev;
    if (ev.type === 'weather') lastWeather = ev;
    if (ev.type === 'media') lastMedia = ev;
    if (ev.type === 'boot') bootEvents.push(ev);
    if (ev.type === 'level') {
      const now = Date.now();
      const src = ev.source || 'mic';
      if (now - (lastLevel.get(src) ?? -Infinity) < LEVEL_MIN_MS) return;
      lastLevel.set(src, now);
    }
    for (const res of clients) write(res, ev);
  });

  function handle(req, res) {
    const origin = req.headers.origin;
    // the MCP routes decide for themselves (their own Origin rule, a token, no CORS): before okOrigin, which lets null and localhost pages in
    if (mcp && okHost(req.headers.host) && mcp.owns(req.url.split('?')[0])) return mcp.handle(req, res);
    if (!okHost(req.headers.host) || !okOrigin(origin)) { res.writeHead(403); return res.end(); }
    const cors = origin ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : {};
    const [url, query = ''] = req.url.split('?');

    if (req.method === 'POST' && url === '/ai/open') {
      // No Origin is allowed: Chromium sends none for a POST from a file:// page (the wallpaper).
      // Web pages always send one on cross-site POSTs, and foreign origins are refused above.
      const mode = new URLSearchParams(query).get('mode') === 'voice' ? 'voice' : 'chat';
      res.writeHead(204, cors); res.end();
      try { onOpen(mode); } catch { /* the app logs its own errors */ }
      return;
    }
    if (media && url === '/ai/media' && req.method === 'OPTIONS') {
      // a JSON POST from the wallpaper (a file:// page: Origin "null") is preflighted; only the allowed origins above get this far
      res.writeHead(204, { ...cors, 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '600' });
      return res.end();
    }
    if (media && url === '/ai/media' && req.method === 'POST') return mediaPost(req, res, cors);
    if (viewState && url === '/ai/globe/state') {
      // the wallpaper's JSON POST is preflighted (a file:// page sends Origin "null"); okOrigin above already decided who may get this far
      if (req.method === 'OPTIONS') { res.writeHead(204, { ...cors, 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '600' }); return res.end(); }
      if (req.method === 'POST') return globePost(req, res, cors);
      res.writeHead(405, cors); return res.end();
    }
    if (req.method !== 'GET') { res.writeHead(405, cors); return res.end(); }

    if (url === '/ai/hello') {
      res.writeHead(200, { ...cors, 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ app: 'jarvis-core', version }));
    }
    if (url === '/ai/brain' && brain) {
      const q = new URLSearchParams(query);
      let body;
      try { body = brain.view({ max: q.get('max'), focus: idList(q.get('focus')) }); } catch { res.writeHead(503, cors); return res.end(); }
      res.writeHead(200, { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      let skills = [];
      try { skills = brain.skills?.() || []; } catch { /* the picture works without them */ }
      return res.end(JSON.stringify({ ...body, labels: !!brain.labelsOn?.(), skills }));
    }
    if (radar && radar.conus && (url === '/ai/radar/conus' || /^\/ai\/radar\/conus\/\d{1,2}\.png$/.test(url))) {
      // the wallpaper is a file:// page, and Chromium (Wallpaper Engine's CEF too) sends a file page's Origin as "null", not "file://".
      // The composite is NOAA's public picture of a fixed US box with nothing of home in it, so "null" is let in here. The home loop and
      // the memory labels keep the strict rule: a sandboxed iframe on any site also sends "null".
      if (!okLabelOrigin(origin) && origin !== 'null') { res.writeHead(403, cors); return res.end(); }
      const m = /^\/ai\/radar\/conus\/(\d+)\.png$/.exec(url);
      Promise.resolve(m ? radar.conusFrame(Number(m[1])) : radar.conus()).then(out => {
        if (!out) { res.writeHead(404, cors); return res.end(); }
        if (m) { res.writeHead(200, { ...cors, 'Content-Type': 'image/png', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); return res.end(out); }
        res.writeHead(200, { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ bbox: (out.bbox || []).slice(0, 4).map(Number), w: Number(out.w) || 0, h: Number(out.h) || 0, times: (out.times || []).slice(0, 12).filter(Number.isFinite) }));
      }).catch(() => { res.writeHead(503, cors); res.end(); });
      return;
    }
    if (radar && (url === '/ai/radar' || /^\/ai\/radar\/\d{1,2}\.png$/.test(url))) {
      if (!okLabelOrigin(origin)) { res.writeHead(403, cors); return res.end(); }
      const m = /^\/ai\/radar\/(\d+)\.png$/.exec(url);
      Promise.resolve(m ? radar.frame(Number(m[1])) : radar.frames()).then(out => {
        if (!out) { res.writeHead(404, cors); return res.end(); }
        if (m) { res.writeHead(200, { ...cors, 'Content-Type': 'image/png', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); return res.end(out); }
        res.writeHead(200, { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ halfKm: Number(out.halfKm) || 0, times: (out.times || []).slice(0, 12).filter(Number.isFinite) }));
      }).catch(() => { res.writeHead(503, cors); res.end(); });
      return;
    }
    if (media && (url === '/ai/media' || url === '/ai/media/queue' || url === '/ai/media/playlists')) {
      const json = (code, body) => { res.writeHead(code, { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body ?? {})); };
      if (url === '/ai/media') { let w = null; try { w = media.words(); } catch { /* nothing to name */ } return json(200, w || {}); }
      Promise.resolve().then(() => (url === '/ai/media/queue' ? media.queue().then(b => ({ code: 200, body: b })) : media.playlists()))
        .then(r => json(r.code, r.body), () => json(503, { error: 'failed' }));
      return;
    }
    if (activity && (url === '/ai/activity' || url === '/ai/activity/explain')) {
      if (!okLabelOrigin(origin)) { res.writeHead(403, cors); return res.end(); }
      const json = (code, body) => { res.writeHead(code, { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body ?? {})); };
      let words = false;
      try { words = !!activity.wordsOn(); } catch { /* structure only */ }
      if (url === '/ai/activity') {
        try { return json(200, { words, items: activity.list({ words }) }); } catch { return json(503, { error: 'failed' }); }
      }
      if (!words) return json(403, { error: 'words off' });
      const id = new URLSearchParams(query).get('id') || '';
      if (!id || id.length > 160) return json(400, { error: 'id' });
      if (explaining) return json(429, { error: 'busy' });
      explaining = true;
      Promise.resolve().then(() => activity.explain(id))
        .then(text => (text == null ? json(404, { error: 'unknown' }) : json(200, { text: String(text).slice(0, 2000) })), () => json(503, { error: 'failed' }))
        .finally(() => { explaining = false; });
      return;
    }
    if (trips && (url === '/ai/trip' || url === '/ai/commute' || url.startsWith('/ai/trip/tiles/'))) {
      if (!okLabelOrigin(origin)) { res.writeHead(403, cors); return res.end(); }
      const json = (code, body) => { res.writeHead(code, { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body ?? {})); };
      if (url.startsWith('/ai/trip/tiles/')) {
        const m = /^\/ai\/trip\/tiles\/([a-z]+)\/(\d{1,2})\/(\d{1,6})\/(\d{1,6})\.png$/.exec(url);
        if (!m) { res.writeHead(404, cors); return res.end(); }
        const [layer, z, x, y] = [m[1], Number(m[2]), Number(m[3]), Number(m[4])];
        if (!['road', 'flow'].includes(layer) || z < 3 || z > 18 || x >= 2 ** z || y >= 2 ** z) return json(400, { error: 'tile' });
        Promise.resolve().then(() => trips.tile(layer, z, x, y)).then(buf => {
          if (!buf) return json(404, { error: 'none' });
          res.writeHead(200, { ...cors, 'Content-Type': 'image/png', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
          res.end(buf);
        }, () => json(503, { error: 'failed' }));   // no error text: it could name the provider's URL
        return;
      }
      try { return json(200, (url === '/ai/trip' ? trips.plan() : trips.commute()) || {}); } catch { return json(503, { error: 'failed' }); }
    }
    if (summary && url === '/ai/globe/summary') {
      // words about where the user is looking: the strict origin of the activity journal and the memory labels, and the same words switch. It reads feeds and may ask the model, so it has its own small bucket.
      if (!okLabelOrigin(origin)) { res.writeHead(403, cors); return res.end(); }
      const json = (code, body) => { res.writeHead(code, body ? { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } : { ...cors, 'Cache-Control': 'no-store' }); res.end(body ? JSON.stringify(body) : undefined); };
      let words = false;
      try { words = !!summary.wordsOn(); } catch { /* off */ }
      if (!words) return json(403, { error: 'words off' });
      if (!takeSummary()) return json(429, { error: 'busy' });
      Promise.resolve().then(() => summary.line()).then(out => {
        const line = out && typeof out.line === 'string' ? out.line.slice(0, 48) : '';
        if (!line) return json(204);
        json(200, { line, source: out.source === 'model' ? 'model' : 'template' });
      }, () => json(503, { error: 'failed' }));
      return;
    }
    if (url === '/ai/brain/labels' && brain) {
      if (!brain.labelsOn?.() || !okLabelOrigin(origin)) { res.writeHead(403, cors); return res.end(); }
      let body;
      try { body = brain.labels(idList(new URLSearchParams(query).get('ids'))); } catch { res.writeHead(503, cors); return res.end(); }
      res.writeHead(200, { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify(body));
    }
    // the shared HUD kit (src/ui/hud.*, palette.css) is served beside the page; a missing file is a 404, never a guess
    const KIT = { '/ai/hud.css': ['text/css; charset=utf-8', 'hudCss'], '/ai/hud.js': ['text/javascript; charset=utf-8', 'hudJs'], '/ai/palette.css': ['text/css; charset=utf-8', 'palette'] };
    if (dashboard && (url === '/ai/dashboard' || url === '/ai/dashboard.js' || url === '/ai/dashboard.css' || url === '/ai/metrics' || (KIT[url] && dashboard.files[KIT[url][1]]))) {
      // only this page itself (no Origin, or its own origin) may read the numbers: another localhost page cannot
      if (origin && origin !== `http://${HOST}:${port}` && origin !== `http://localhost:${port}`) { res.writeHead(403, cors); return res.end(); }
      const q = new URLSearchParams(query);
      if (url === '/ai/metrics') {
        const RANGE = { hour: 3600e3, day: 864e5, week: 7 * 864e5, month: 30 * 864e5 };
        const to = Date.now(), span = RANGE[q.get('range')] || RANGE.day;
        const pick = k => { const v = q.get(k); return v && v.length <= 64 ? v : null; };
        let body;
        try { body = dashboard.query({ from: to - span, to, group: pick('group'), tool: pick('tool'), source: pick('source') }); } catch { res.writeHead(503, cors); return res.end(); }
        res.writeHead(200, { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        return res.end(JSON.stringify(body));
      }
      const asset = KIT[url] ? [KIT[url][0], dashboard.files[KIT[url][1]]] : url === '/ai/dashboard' ? ['text/html; charset=utf-8', dashboard.files.html] : url === '/ai/dashboard.js' ? ['text/javascript; charset=utf-8', dashboard.files.js] : ['text/css; charset=utf-8', dashboard.files.css];
      res.writeHead(200, { 'Content-Type': asset[0], 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" });
      return res.end(asset[1]);
    }
    if (stockman && (url === '/ai/stockman' || url === '/ai/stockman.js' || url === '/ai/stockman.css' || url === '/ai/stockman/state' || (url === '/ai/vendor/echarts.js' && stockman.files.echarts) || (KIT[url] && dashboard?.files?.[KIT[url][1]]))) {
      if (origin && origin !== `http://${HOST}:${port}` && origin !== `http://localhost:${port}`) { res.writeHead(403, cors); return res.end(); }
      if (url === '/ai/stockman/state') {
        return Promise.resolve().then(() => stockman.state()).then(body => {
          res.writeHead(200, { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify(body));
        }, err => {
          // the engine may be starting, restarting or off: say so as data, so the page shows a state, not a blank
          res.writeHead(503, { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify({ error: String(err?.message || err).slice(0, 200), code: err?.code || 'UNAVAILABLE' }));
        });
      }
      const asset = KIT[url] ? [KIT[url][0], dashboard.files[KIT[url][1]]] : url === '/ai/stockman' ? ['text/html; charset=utf-8', stockman.files.html] : url === '/ai/stockman.js' ? ['text/javascript; charset=utf-8', stockman.files.js]
        // the chart library (Apache ECharts 5.6.0, vendored in src/ui/vendor with its licence): served from here, never from a CDN
        : url === '/ai/vendor/echarts.js' ? ['text/javascript; charset=utf-8', stockman.files.echarts] : ['text/css; charset=utf-8', stockman.files.css];
      res.writeHead(200, { 'Content-Type': asset[0], 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" });
      return res.end(asset[1]);
    }
    if (url === '/ai/stream') {
      res.writeHead(200, { ...cors, 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write('retry: 3000\n\n');
      write(res, lastState);
      if (lastProvider) write(res, lastProvider);
      if (lastWeather) write(res, lastWeather);
      if (lastMedia && lastMedia.state !== 'stopped') write(res, lastMedia);
      bootEvents = bootEvents.filter(e => Date.now() - e.t < BOOT_REPLAY_MS);
      for (const e of bootEvents) write(res, e);
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    res.writeHead(404, cors); res.end();
  }

  // a rate-limited POST with a small JSON body; `run(body, json)` answers it (every answer carries the CORS headers)
  function jsonPost(req, res, cors, { take, max, run }) {
    const json = (code, body) => { res.writeHead(code, body ? { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } : cors); res.end(body ? JSON.stringify(body) : undefined); };
    if (!take()) { req.resume(); return json(429); }
    const chunks = []; let size = 0, over = false;
    req.on('data', d => { if (over) return; size += d.length; if (size > max) { over = true; json(413); req.resume(); } else chunks.push(d); });
    req.on('error', () => {});
    req.on('end', () => {
      if (over) return;
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return json(400, { error: 'json' }); }
      run(body, json);
    });
  }
  // POST /ai/media: then core/media/wallpaper.js checks the action against its allow-list
  function mediaPost(req, res, cors) {
    jsonPost(req, res, cors, { take: takeMedia, max: MEDIA_BODY_MAX,
      run: (body, json) => Promise.resolve().then(() => media.command(body)).then(r => json(r.code, r.body), () => json(503, { error: 'failed' })) });
  }
  // POST /ai/globe/state: core/globe/view-state.js validates field by field. Nothing from the body is logged, emitted or echoed
  // (the 400 names only the field that was wrong).
  function globePost(req, res, cors) {
    jsonPost(req, res, cors, { take: takeGlobe, max: GLOBE_BODY_MAX,
      run: (body, json) => {
        let r;
        try { r = viewState.set(body); } catch { return json(503, { error: 'failed' }); }
        return r && r.ok ? json(204) : json(400, { error: String(r?.field || 'body').slice(0, 20) });
      } });
  }

  const server = http.createServer(handle);
  let bound = false;
  let lastErr;
  for (const p of ports) {
    try {
      port = p;
      await listen(server, p);
      bound = true;
      break;
    } catch (err) {
      lastErr = err;
      if (err.code !== 'EADDRINUSE' && err.code !== 'EACCES') break;
    }
  }
  if (!bound) {
    offBus();
    throw new Error(`bridge could not bind any port (${ports.join(', ')}): ${lastErr?.code || lastErr?.message}`);
  }

  const ping = setInterval(() => { for (const res of clients) send(res, ': ping\n\n'); }, pingMs);
  ping.unref?.();

  function close() {
    clearInterval(ping);
    offBus();
    for (const res of clients) res.end();
    clients.clear();
    return new Promise(r => server.close(() => r()));
  }

  return { port, address: server.address().address, close, clients: () => clients.size, stats: () => ({ clients: clients.size, dropped, capBytes: clientMaxBuffer }) };
}

module.exports = { startBridge, okOrigin, okLabelOrigin, DEFAULT_PORTS };
