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
// Host/Origin rules copied from sysmon-widget/src/main/bridge.js (okHost, okOrigin).
const http = require('node:http');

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
const MEDIA_BODY_MAX = 1024;
async function startBridge({ bus, version, onOpen = () => {}, ports = DEFAULT_PORTS, pingMs = 15000, clientMaxBuffer = CLIENT_MAX_BUFFER, brain = null, dashboard = null, stockman = null, radar = null, media = null, activity = null, trips = null, mediaRate = { perSec: 10, burst: 5 } }) {
  const clients = new Set();
  let dropped = 0;
  let port = null;
  let lastState = { type: 'state', t: Date.now(), state: 'idle' };
  let lastProvider = null;
  let lastWeather = null;      // replayed to a wallpaper that connects later, so the threat level and warning outlines are there at once
  let lastMedia = null;        // the same for the music player: what YouTube Music is doing, without waiting for the next read
  let tokens = mediaRate.burst, tokensAt = Date.now();   // POST /ai/media: a token bucket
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
    globe: { op: oneOf('focus', 'zoom', 'home', 'time'), target: word, lat: num, lon: num, span: num, dir: num, mode: oneOf('jump', 'run', 'pause', 'now'), ts: num, rate: num },   // where to look: numbers and a continent name, no free text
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

  // POST /ai/media: rate-limited, a small JSON body, then core/media/wallpaper.js checks the action against its allow-list
  function mediaPost(req, res, cors) {
    const json = (code, body) => { res.writeHead(code, body ? { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } : cors); res.end(body ? JSON.stringify(body) : undefined); };
    const t = Date.now();
    tokens = Math.min(mediaRate.burst, tokens + (t - tokensAt) / 1000 * mediaRate.perSec); tokensAt = t;
    if (tokens < 1) { req.resume(); return json(429); }
    tokens -= 1;
    const chunks = []; let size = 0, over = false;
    req.on('data', d => { if (over) return; size += d.length; if (size > MEDIA_BODY_MAX) { over = true; json(413); req.resume(); } else chunks.push(d); });
    req.on('error', () => {});
    req.on('end', () => {
      if (over) return;
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return json(400, { error: 'json' }); }
      Promise.resolve().then(() => media.command(body)).then(r => json(r.code, r.body), () => json(503, { error: 'failed' }));
    });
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
