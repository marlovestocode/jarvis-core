'use strict';
// The phone app's server (plan docs/superpowers/plans/2026-12-05-phone-app.md). Binds 127.0.0.1 only: `tailscale serve` is the one
// way in, and it brings HTTPS (the ts.net certificate), the Tailscale login header and the tunnel. Nothing listens on a LAN or public address.
// Every request goes through gate.check first; a refused one gets the fixed REFUSAL text, nothing else.
//   GET  /, /app.js, /app.css, /sw.js, /manifest.webmanifest, /icons/*    the PWA (a fixed table: no path from the URL reaches the disk)
//   GET  /api/hello                    { paired } so the app knows whether to show "pair" or "unlock"
//   POST /api/pair/start  { code }     WebAuthn create options     | a wrong code is a strike
//   POST /api/pair/finish { ...cred }  { device }
//   POST /api/unlock/start             WebAuthn get options
//   POST /api/unlock/finish { ...sig } { token, device }             | a bad signature is a strike
//   POST /api/lock                     ends the session (and the turn that phone has running: the reply is dropped, the stream ends with { stopped: true })
//   POST /api/chat { text, length? }   { reply }  (Authorization: Bearer <token>) a 'remote' turn, read-only tools only (remote/chat.js)
//                                      With Accept: application/x-ndjson: one JSON line per step ({ status: tool name, label }), then { reply }.
//                                      Only the finished reply is ever sent: it is released by the turn's claim guard, never token by token.
//                                      { reply, sources: [{ n?, title, site, url }] } when the turn searched the web: the pages it read, cards under the answer.
//   POST /api/tile { kind }            { kind, ok, text, at } a home tile (tiles.js: a fixed table of read-only tools)
//   POST /api/panic                    the phone's own lock-down button: every session ends and phone access pauses until the owner resumes it;
//                                      the running turns end with it (owner: all phones' turns, a resident: her own phones'; abortTurns)
//   POST /api/voice { audio }          hold-to-talk (Phase 2): audio is base64 16 kHz mono 16-bit PCM, at most 30 s. Whisper on the PC turns it
//                                      into text, then the same turn as /api/chat; NDJSON: { heard }, step lines, { reply }. When Whisper is
//                                      unsure: { heard, unsure: true } then { reply: '', unsure: true } and no turn runs (the phone asks)
//   POST /api/speak { text, rate? }    audio/wav of the text in Jarvis's own voice (Kokoro on the PC), for a reply the phone reads aloud;
//                                      rate 0.7 to 1.6 (the phone's speaking speed, 1 = his own pace)
//   length? on /api/chat and /api/voice: 'short' or 'detailed', the phone's answer-length setting (anything else: the usual answer)
//   POST /api/photo { image, text }    a JPEG (base64, at most 1.5 MB) and an optional question; the main local model describes it. Kept in memory
//                                      for that one look, never written to disk; the answer is untrusted text about the photo, shown as text
//   POST /api/push/key                 { key } the VAPID public key the phone subscribes with (Phase 3)
//   POST /api/push/subscribe { endpoint }   this phone's push address (only fcm.googleapis.com is accepted); pings carry no text
//   POST /api/push/unsubscribe
//   POST /api/inbox                    { items } what Jarvis had for the phone (reminders, leave-by, storms, refused devices) that THIS device has not had yet;
//                                      each paired device gets each item once (a second phone is not emptied by the first)
//   POST /api/here { lat, lon }        { text } the weather where the phone is (Phase 4); rounded to about 1 km, used for that one lookup, not kept
//   POST /api/globe                    { home } the home pin for the light globe (Phase 5)
// The native Android app (native.js, plan docs/superpowers/plans/2026-12-05-phone-native.md) sends Origin https://<this host> too:
//   POST /api/pair/start { code, native: true }   { challenge, rpId }
//   POST /api/pair/native { challenge, key, widgetKey, signature, widgetSignature, name }   { device }   | a bad answer is a strike
//   POST /api/unlock/start { native: true }        { challenge }
//   POST /api/unlock/native { deviceId, challenge, signature }   { token, device, idleMs }   | a bad signature is a strike
//   POST /api/widget/start                         { challenge }
//   POST /api/widget { deviceId, challenge, signature }   the widget key's read: weather and alert names at home, PC health numbers, headline titles (not on a resident's phone), and how many inbox
//                                      items wait (a count, never their text; phoneAsks: how many of them are a task waiting on the phone). No session; nothing personal.     | a bad signature is a strike
//   POST /api/weather                  { ok, forecast, alerts, glance, at } home weather as data: now, 24 hours, 7 days, air quality, alerts in full,
//                                      and the lines Jarvis put on the weather card (glance.js)
//   POST /api/inbox/wait               like /api/inbox, but waits up to 25 s for something to arrive (the app's live connection)
// Actions from the native app (owner-approved 2026-12-05: the phone may change lists and run routines while unlocked). A risky one needs a
// fresh fingerprint: the answer is { confirm, action } and the app signs that action text with the main key (pairing.checkConfirm).
//   POST /api/confirm/start                        { challenge } for one confirmation
//   POST /api/routines                             { routines: [{ name, text, closes, lastRun }] }
//   POST /api/routine/run { name, challenge?, signature? }   runs it ({ ok, text }); one that closes apps needs the confirmation first
//   POST /api/routine/undo { name }                puts back what its last run changed
//   POST /api/lists                                { lists: [{ name, count }] }
//   POST /api/list { name }                        { name, items }
//   POST /api/list/add { name, items }   /api/list/remove { name, item }   the same store the list tools use
//   POST /api/list/clear { name, challenge?, signature? }    needs the confirmation, like list_clear asks first on the PC
//   POST /api/trip                                 { plan, commute } the planned trip and the commute as data, or nulls; plan.map: the route,
//                                                  ends, stops and weather points for the phone's trip globe
//   POST /api/news { section? }                    { sections, section, items: [{ title, source, link, published, summary }] } the News screen: sections
//                                                  built from the user's own feed sites only (knowledge/news.js newsSections); headlines are quoted text
//   POST /api/map { layer, z, x, y }               image/png: a road ('road') or traffic ('flow') tile from the PC's tile cache, zoom 2 to 17
// Grocery prices on the lists (src/core/prices; owner-approved 2026-12-05, kept apart from StockMan). With the price book on the PC:
//   POST /api/list { name }                        also { priced, usuals }: each item's best known price, totals at the usual stores, the usual items not on it
//   POST /api/list/remove { name, item, bought }   bought: true when checked off in the store, so it counts toward the usual items
//   POST /api/list/usual { name, all? }            puts the usual items (those due again, or all) on the list: { added, dupes, total }
//   POST /api/list/suggest { text }                { names } known items for what is being typed
//   POST /api/price { item }                       { name, buys: [{ store, price, date }], regional } one item's price history
//   POST /api/price/stores { store?, pin? }        { stores, receipts } the usual stores; with store + pin ('pin' | 'hide' | null) changes one
//   POST /api/receipt/read { image }               a receipt photo (JPEG, like /api/photo) → a draft { store, date, lines, total, sum }; nothing saved
//   POST /api/receipt/save { store, date, lines }  the draft as the owner fixed it → { id, store, date, lines, total }
//   POST /api/receipt/undo { id }                  takes a saved receipt back out
// Agent mode (owner only): a request planned in a phone chat is saved as a held task (tasks/runner.js start hold) and runs only
// after the owner taps Approve. A plan with any step that acts, and every waiting yes of a running task, also needs the fingerprint.
//   POST /api/tasks                                { tasks: [{ id, title, status, hold, done, total, updated }] } newest first, at most 12
//   POST /api/task { id }                          one task as a checklist: { id, title, status, hold, steps: [{ id, label, tool, status, acts, result }],
//                                                  needs: 'plan' | 'step' | 'resume' | 'phone' | null, question, request }
//                                                  request: { step, kind, why, from, of, expires } while a phone_ask step waits on the phone (else null)
//   POST /api/task/plan { text, here? }            a phone chat turn asked to plan the request with task_run (same answer as /api/chat)
//   POST /api/task/approve { id, challenge?, signature? }   needs 'plan' or 'resume': runs it; needs 'step': answers the waiting question yes
//   POST /api/task/pause { id }   /api/task/cancel { id }   stop it (no fingerprint: stopping never acts)
//   POST /api/task/answer { id, step, kind, value?, image?, lat?, lon?, acc?, challenge?, signature? }   answers a phone_ask step (2026-12-08):
//                                                  kind code (value: 3-10 of A-Z a-z 0-9 -), photo (image: a JPEG like /api/photo, described in one line and
//                                                  saved with the task), location (lat, lon: kept exact, he approved sending it) or ok. Always needs the
//                                                  fingerprint over action task:<id>:<step>:phone:<first 16 hex of sha256(kind + x)>, x = the code, the
//                                                  photo's sha256 hex, "<lat>,<lon>" each with 6 decimals, or nothing for ok. Then the task runs on
//   POST /api/task/decline { id, step }            the step fails and so does the task (no fingerprint: declining never acts)
//   POST /api/errors { app, entries }              the app's private crash and error reports (errors.js), sent with one tap → { ok, saved }
// The PC's music on the phone (owner only, 2026-12-08; music.js): the phone builds its own player from it (a media session on the lock
// screen and the Now Bar, the Music page with synced lyrics). Lock-screen controls work while the app is locked, like any music app's,
// so they use the widget key, never the main key: /api/music/start gives a challenge, /api/music/pass { deviceId, challenge, signature }
// (the widget key's 'music' signature) a pass good for these music routes only, from that tailnet address, for 30 minutes. An unlocked
// app's session token works on them too. A resident's phone gets 403. Panic, unpair and unpair-all end every pass (endMusicPasses).
//   POST /api/music { wait?, since? }              { ok, source, app, playing, track: { id, title, artist, album, art, duration }, position, at,
//                                                  volume, muted, like, repeat, next, can, sig }; wait: true holds up to 25 s until sig differs
//   POST /api/music/control { action, value? }     play pause toggle next prev | seek (seconds) | volume (0..1) | mute (bool) | like (LIKE,
//                                                  DISLIKE, INDIFFERENT) | repeat (none, list, track) | shuffle → the same answer, or { ok: false, error }
//   POST /api/music/lyrics                         { ok, id, title, artist, lines: [{ t (ms), text }], plain } | { ok: false, reason }
// Listening on the phone (listen.js): the PC's own sound, streamed to the phone, which plays it like a music app. Starting needs the
// unlocked app (a session): /api/music/listen/start gives a ticket good for 12 hours from that phone's tailnet address, so the stream can
// reconnect from the lock screen or after a dropped network without the fingerprint. Panic and unpair end tickets and streams.
//   POST /api/music/listen/start                   { ticket, until }   (session only)
//   POST /api/music/listen { quality }             application/octet-stream with no end: 'high' 16-bit PCM, 'saver' IMA ADPCM, 'opus' Opus (listen.js)
//                                                  Authorization: Bearer <ticket or session>; a phone's new stream ends its old one
// Timers, alarms and reminders, one set for the PC and the phone (timers/sync.js, spec docs/specs/2026-12-08-phone-timers-sync.md). The phone rings
// its copy itself, so these only keep the two lists the same. A resident's phone gets her own timers.
//   POST /api/timers { ops?, follow? }             (unlocked) the phone's changes first, then { timers: [{ id, kind, label, due, created, repeat? }], at }
//   POST /api/timers/sync { deviceId, challenge, signature, ops, follow? }   the same with the widget key, for the background check: ops is the
//                                                  JSON text of the changes and the signature ('timers') covers its SHA-256; the list has no
//                                                  labels ({ named }), since nothing personal goes out without the fingerprint
//   POST /api/timers/ring { deviceId, challenge, signature, id, due }   as the phone's alarm goes off: { ring: 'phone' | 'pc' } ('pc': you are
//                                                  at the PC and Jarvis said it there, so the phone stays quiet). Signed 'timers-ring' over "id:due".
//   Both widget-key routes take their challenge from /api/widget/start.
// "Jarvis knows" (owner only, 2026-12-08): what Jarvis has learned about the owner (memory/facts.js), to read, fix and delete from the phone.
// Opening it needs a fresh fingerprint ({ confirm, action: 'memory:open' }); that opens it for this session for 10 minutes (each use
// extends it), and the changes below work only while it is open. A resident's phone gets 403. "Forget everything" stays on the PC.
//   POST /api/memory { challenge?, signature? }    { items, pending, stats } items: [{ id, text, tier, from, created, updated }], newest first
//   POST /api/memory/edit { id, text?, tier? }     fixes the words, or moves it between 'profile' (always in mind) and 'note'
//   POST /api/memory/forget { id }                 deletes one thing he knows
//   POST /api/memory/approve { id, text? }  /api/memory/reject { id }   a guess from past chats: keep it (as written, or fixed) or drop it
//   POST /api/memory/add { text }                  "remember that…" typed on the phone
// StockMan at a glance (owner only, 2026-12-08): the paper-trading sandbox's status, today's result and the kill switch (stockman/jarvis/glance.js).
// A resident's phone gets 403 here and nothing about StockMan on its widget. Flipping the kill switch needs a fresh fingerprint (owner OK 2026-12-08,
// both ways): the action is 'stockman:pause' or 'stockman:resume'. Paper money only.
//   POST /api/stockman                             { glance, canSwitch } (glance.js buildGlance shape)
//   POST /api/stockman/switch { on, challenge?, signature? }   on: false pauses paper orders (kill switch on), true resumes them → { ok, text, glance }
//   /api/widget also carries { stockman } for the owner: status, mode, equity, today, positions, market open (glance.js widgetGlance)
// A resident's phone (pairing.js roles; plan docs/superpowers/plans/2026-12-05-phone-resident.md): lists, inbox and trip are her own (personal),
// her tiles run as her household turn, and routines, the price book and receipts, the PC and Jarvis tiles and the owner's weather-card lines
// are refused (403) or left out. Her panic button ends her own sessions only.
// While phone access is paused (panic), pair, unlock, chat and tiles answer 423; the app shows why.
// POSTs need Content-Type application/json, a body ≤ 16 KB (voice 1.4 MB, photo 2.1 MB) and an Origin equal to https://<this host>.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { REFUSAL } = require('./gate');
const { NEEDS_OK, NEEDS_PHONE } = require('../brain/guard');
const { rpOf } = require('./pairing');
const { widgetGlance } = require('../stockman/jarvis/glance');
const { b64u, sha256 } = require('./webauthn');
const sha256u = text => b64u(sha256(Buffer.from(text, 'utf8')));

const HOST = '127.0.0.1';
const DEFAULT_PORT = 47820;
const BODY_MAX = 16 * 1024;
const DRAIN_MAX = 3 * 1024 * 1024;
const VOICE_RATE = 16000, VOICE_SEC = 30;
const VOICE_BYTES = VOICE_RATE * 2 * VOICE_SEC;
const PHOTO_BYTES = 1536 * 1024;
const ROUTE_MAX = { '/api/voice': Math.ceil(VOICE_BYTES * 4 / 3) + 4096, '/api/photo': Math.ceil(PHOTO_BYTES * 4 / 3) + 8192, '/api/receipt/read': Math.ceil(PHOTO_BYTES * 4 / 3) + 8192, '/api/task/answer': Math.ceil(PHOTO_BYTES * 4 / 3) + 8192, '/api/receipt/save': 64 * 1024, '/api/errors': 256 * 1024 };
const B64 = /^[A-Za-z0-9+/]*={0,2}$/;
const SPEAK_MAX = 1200;
const TEXT_MAX = 2000;
// what a resident's phone gets for the owner's things (routines, the price book, the PC and Jarvis tiles)
const NOT_HERE = 'That is not on this phone.';
const OWNER_ONLY = new Set(['/api/tasks', '/api/task', '/api/task/approve', '/api/task/pause', '/api/task/cancel', '/api/task/answer', '/api/task/decline', '/api/list/usual', '/api/list/suggest', '/api/price', '/api/price/stores', '/api/receipt/read', '/api/receipt/save', '/api/receipt/undo']);
const MEMORY_OPEN_MS = 10 * 60000;   // "Jarvis knows" stays open this long after the fingerprint, from its last use
const MEMORY_WHY = { empty: 'Write something first.', long: 'Keep it under 200 characters.', secret: 'That looks like a password, code or card number, so Jarvis will not keep it.',
  meta: 'That is about Jarvis, not about you, so he will not keep it.', incomplete: 'That sentence looks cut off. Finish it and try again.', full: 'His memory is full. Delete something first.',
  not_found: 'That is already gone.', tier: 'Pick always or sometimes.', invalid: 'Jarvis could not save that.' };
const RESIDENT_TILES = new Set(['weather', 'alerts', 'news', 'lists']);
const MAP_ZMAX = 17, MAP_DAY = 4000;   // trip globe map tiles: deepest zoom, and tiles one phone may pull a day
const NEWS_WIDGET_MS = 10 * 60000;   // the widgets' headlines: the feeds are read at most this often
const STOCKMAN_MS = 60000;   // StockMan's glance is read from the engine at most this often (the card can ask for a fresh one)
const PAUSED = 'Phone access is paused. Resume it on the PC (Settings → PHONE) or send `resume phone` to the Discord bot.';

const STATIC = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/app.css', ['app.css', 'text/css; charset=utf-8']],
  ['/sw.js', ['sw.js', 'text/javascript; charset=utf-8']],
  ['/manifest.webmanifest', ['manifest.webmanifest', 'application/manifest+json']],
  ['/icons/icon.svg', ['icons/icon.svg', 'image/svg+xml']],
  ['/icons/icon-192.png', ['icons/icon-192.png', 'image/png']],
  ['/icons/icon-512.png', ['icons/icon-512.png', 'image/png']],
  ['/icons/maskable-512.png', ['icons/maskable-512.png', 'image/png']],
  ['/rec-worklet.js', ['rec-worklet.js', 'text/javascript; charset=utf-8']],
  ['/globe.js', ['globe.js', 'text/javascript; charset=utf-8']],
  ['/globe-earth.png', ['globe-earth.png', 'image/png']],
]);

const SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; manifest-src 'self'; worker-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'microphone=(self), camera=(self), geolocation=(self), publickey-credentials-get=(self), publickey-credentials-create=(self)',
  'Strict-Transport-Security': 'max-age=31536000',
};

function createPhoneServer({
  gate, pairing, chat, staticDir, port = DEFAULT_PORT, log = () => {}, isPaused = () => false, onUnlock = () => {}, onPanic = () => {}, tiles = null,
  voice = null, speak = null, photo = null, push = null, inbox = null, here = null, globe = null, weather = null, glance = null,
  routines = null, lists: ownerLists = null, trip = null, prices: ownerPrices = null, receipt = null, mapTile = null, news = null, pc = null, personal = null,
  errors = null,
  memory = null,
  music = null,
  tap = null,
  tasks = null,
  stockman = null,
  timers = null,
}) {
  for (const [n, v] of Object.entries({ gate, pairing, chat })) if (!v) throw new TypeError(`phone server needs ${n}`);
  const busy = new Set();   // device ids with a chat turn running
  const turns = new Map();   // device id → AbortController of its running turn (panic, lock and unpair end it: abortTurns)
  const waiting = new Set();   // device ids with an inbox wait open (one each)
  const INBOX_WAIT_MS = 25000;
  const MUSIC_WAIT_MS = 25000;
  const MUSIC_PASS_MS = 30 * 60000;
  const musicPasses = new Map();   // pass → { deviceId, key (the tailnet address it was given to), until }
  const musicWaiting = new Set();   // device ids with a music wait open (one each)
  const LISTEN_TICKET_MS = 12 * 3600000;
  const listenTickets = new Map();   // ticket → { deviceId, key, until }
  const listening = new Map();   // device id → stop() of its stream
  let server = null;

  function send(res, status, body, type = 'application/json; charset=utf-8', extra = {}) {
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': type, 'Content-Length': buf.length, ...extra });
    res.end(buf);
  }
  const refuse = res => send(res, 403, REFUSAL, 'text/plain; charset=utf-8', { 'Cache-Control': 'no-store', Connection: 'close' });
  const json = (res, status, obj) => send(res, status, obj, 'application/json; charset=utf-8', { 'Cache-Control': 'no-store' });

  function readJson(req, max = BODY_MAX) {
    return new Promise(resolve => {
      const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      if (type !== 'application/json') { req.resume(); return resolve({ error: 'json only' }); }
      const chunks = []; let size = 0, done = false;
      req.on('data', c => {
        size += c.length;
        if (size > DRAIN_MAX) { req.destroy(); return; }   // past this it is not a phone, stop reading
        if (done) return;
        if (size > max) { done = true; chunks.length = 0; return resolve({ error: 'too large' }); }   // keep draining so the answer can be read
        chunks.push(c);
      });
      req.on('end', () => {
        if (done) return;
        done = true;
        try { const v = JSON.parse(Buffer.concat(chunks).toString('utf8')); resolve(v && typeof v === 'object' && !Array.isArray(v) ? { body: v } : { error: 'not an object' }); } catch { resolve({ error: 'bad json' }); }
      });
      req.on('error', () => { if (!done) { done = true; resolve({ error: 'read failed' }); } });
    });
  }

  function serveStatic(res, pathname) {
    const entry = STATIC.get(pathname);
    if (!entry || !staticDir) return false;
    let buf;
    try { buf = fs.readFileSync(path.join(staticDir, entry[0])); } catch { return false; }
    // the service worker and the page must not be cached across updates without a check; icons can be
    const cache = pathname.startsWith('/icons/') ? 'public, max-age=86400' : 'no-cache';
    send(res, 200, buf, entry[1], { 'Cache-Control': cache, ...(pathname === '/sw.js' ? { 'Service-Worker-Allowed': '/' } : {}) });
    return true;
  }

  // one phone turn: the text comes from getText (typed, or what Whisper heard), then the remote chat; streams steps when asked
  // where the phone is, when the owner's app sent it with a trip question (owner OK 2026-12-06): a plain point or nothing, never logged
  const hereOf = v => (v && typeof v === 'object' && Number.isFinite(v.lat) && Number.isFinite(v.lon) && Math.abs(v.lat) <= 90 && Math.abs(v.lon) <= 180 ? { lat: v.lat, lon: v.lon } : null);
  // the phone's Voice settings: an answer length (only these two words reach the turn) and a speaking speed (clamped; not a number: 1)
  const lengthOf = v => (v === 'short' || v === 'detailed' ? { length: v } : {});
  const rateOf = v => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1.6, Math.max(0.7, v)) : 1);

  // ...and only with a message about a drive: any other message's turn never gets it (the app checks too)
  const TRIP_WORDS = /\b(?:trip|drive|driving|route|directions?|how far|distance|miles|traffic|commute|leave|eta|navigate|get to|head(?:ing)? to|from here)\b/i;

  // the web pages a turn read, shown as cards under the answer: http(s) only, short fields, at most six
  const sourcesOf = list => (Array.isArray(list) ? list : []).filter(x => x && typeof x.url === 'string' && /^https?:\/\/[^\s@/]+(?:\/\S*)?$/.test(x.url)).slice(0, 6)
    .map(x => ({ ...(Number.isInteger(x.n) && x.n > 0 && x.n < 100 ? { n: x.n } : {}), title: String(x.title || x.site || '').slice(0, 140), site: String(x.site || '').slice(0, 80), url: x.url.slice(0, 600) }));

  async function runTurn(req, res, device, getText, extra = {}) {
    if (busy.has(device.id)) return json(res, 429, { error: 'still answering the last message' });
    busy.add(device.id);
    const ac = new AbortController();
    turns.set(device.id, ac);
    const stream = /application\/x-ndjson/.test(String(req.headers.accept || ''));
    // once the turn is aborted (panic, lock, unpair) nothing more is written for it but the closing line
    const line = obj => { if (ac.signal.aborted && !obj.stopped) return; try { res.write(`${JSON.stringify(obj)}\n`); } catch { /* the phone went away */ } };
    const lines = [];   // not streaming: the heard text still goes back, in the one JSON answer
    const put = stream ? line : obj => lines.push(obj);
    if (stream) res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    const onStatus = stream ? s => { if (s && typeof s.status === 'string') line({ status: s.status.slice(0, 60), label: String(s.label || '').slice(0, 80) }); } : () => {};
    const finish = (obj, status = 200) => { if (stream) { line(obj); return res.end(); } return json(res, status, Object.assign({}, ...lines, obj)); };
    try {
      const text = await getText(put);
      // null: getText already answered (Whisper was unsure; the phone asks the owner to check what it heard)
      if (text === null) return finish({ reply: '', unsure: true });
      if (text === LOCAL) return finish({ reply: '', local: true });   // the phone handles it (a smart reminder)
      if (!text) return finish({ reply: '', heard: '', error: "I didn't catch that. Try again." });
      // the signal goes into the chat call (the orchestrator stops the turn); the race answers at once even if the chat does not look at it
      if (ac.signal.aborted) return finish({ reply: '', stopped: true });   // ended while the words were still being heard
      const gone = new Promise(resolve => ac.signal.addEventListener('abort', () => resolve(null), { once: true }));
      const reply = await Promise.race([chat(text, device, onStatus, { ...extra, here: extra.here && TRIP_WORDS.test(text) ? extra.here : null }, ac.signal), gone]);
      if (ac.signal.aborted) return finish({ reply: '', stopped: true });
      if (reply && typeof reply === 'object') { const sources = sourcesOf(reply.sources); return finish({ reply: typeof reply.reply === 'string' ? reply.reply : '', ...(sources.length ? { sources } : {}) }); }
      return finish({ reply: typeof reply === 'string' ? reply : '' });
    } catch (err) {
      if (ac.signal.aborted) return finish({ reply: '', stopped: true });
      log(`phone: turn failed: ${String(err?.message || err).slice(0, 160)}`);
      return finish({ error: 'Something went wrong on the PC. Try again.' }, 500);
    } finally { busy.delete(device.id); if (turns.get(device.id) === ac) turns.delete(device.id); }
  }
  // end the running turns of these device ids (null: all of them); returns how many were running
  // ends the lock screen's music passes: every one (panic, unpair all, stop) or those of these devices (unpair)
  function endMusicPasses(ids = null) {
    const want = ids == null ? null : new Set([...ids].map(String));
    for (const [k, v] of musicPasses) if (!want || want.has(v.deviceId)) musicPasses.delete(k);
    for (const [k, v] of listenTickets) if (!want || want.has(v.deviceId)) listenTickets.delete(k);
    for (const [d, stop] of [...listening]) if (!want || want.has(d)) { listening.delete(d); stop(); }
  }
  // the device behind a listen request: a session, or a live listen ticket from the address it was given to
  function listenDevice(token, id) {
    const s = pairing.session(token, id);
    if (s) return s;
    const v = token ? listenTickets.get(token) : null;
    if (!v) return null;
    if (v.until <= Date.now() || v.key !== id.key) { listenTickets.delete(token); return null; }
    return pairing.list().find(x => x.id === v.deviceId) || null;
  }
  // the device behind a music request: an unlocked app's session, or a live music pass from the address it was given to
  function musicDevice(token, id) {
    const s = pairing.session(token, id);
    if (s) return s;
    const v = token ? musicPasses.get(token) : null;
    if (!v) return null;
    if (v.until <= Date.now() || v.key !== id.key) { musicPasses.delete(token); return null; }
    const d = pairing.list().find(x => x.id === v.deviceId);
    if (!d) { musicPasses.delete(token); return null; }
    return d;
  }

  function abortTurns(ids = null) {
    const want = ids == null ? null : new Set([...ids].map(String));
    let n = 0;
    for (const [id, ac] of turns) if ((!want || want.has(id)) && !ac.signal.aborted) { ac.abort('closed'); n++; }
    return n;
  }

  // home weather as data for the native app; the text the alerts carry is the NWS's, shown as text only
  // (the lines Jarvis put on the card are the owner's: a resident's phone gets none)
  async function weatherData(device = null) {
    if (!weather) return { ok: false, error: 'Not available.' };
    try { const w = await weather(); return { ok: true, forecast: w.forecast || null, alerts: Array.isArray(w.alerts) ? w.alerts : [], glance: glance && device?.role !== 'resident' ? glance.get() : [], at: Date.now() }; }
    catch (err) { log(`phone: weather failed: ${String(err?.message || err).slice(0, 120)}`); return { ok: false, error: 'Not available right now.', at: Date.now() }; }
  }
  // what a widget may show without the fingerprint: now and today's weather at home, alert names, how many inbox items wait, and (owner
  // OK 2026-12-06) PC health numbers and the newest headlines' titles. Nothing personal: lists, reminders and trips stay behind the unlock.
  // A resident's widget gets her own inbox count and no PC numbers or headlines (the PC and the feeds are the owner's).
  const round = v => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : null);
  async function widgetPc(device) {
    if (!pc || device?.role === 'resident') return null;
    const s = await pc().catch(() => null);   // sysmon down: Jarvis itself still answered, so up stays true
    const part = p => (p && (round(p.load) != null || round(p.temp) != null) ? { load: round(p.load), temp: round(p.temp) } : null);
    const vols = Array.isArray(s?.disk?.volumes) ? s.disk.volumes.filter(v => v && Number.isFinite(v.pct)) : [];
    const fullest = vols.length ? vols.reduce((a, b) => (b.pct > a.pct ? b : a)) : null;
    return {
      up: true, cpu: part(s?.cpu), gpu: part(s?.gpu), ram: round(s?.mem?.pct),
      disk: fullest ? { mount: String(fullest.mount || '').replace(/[\\:]+$/, '').slice(0, 8), pct: round(fullest.pct) } : null,
      net: s?.net ? { rx: round(s.net.rx), tx: round(s.net.tx) } : null,
      uptime: Math.round(os.uptime()), jarvisUp: Math.round(process.uptime()),
    };
  }
  // the first section's newest 8 and every other section's newest 4, each with its first line; the feeds are read at most every 10 minutes
  let newsCache = null;
  async function widgetNews(device) {
    // a resident's phone gets none: the sections come from the owner's own feeds
    if (!news || device?.role === 'resident') return null;
    if (newsCache && Date.now() - newsCache.at < NEWS_WIDGET_MS) return newsCache;
    const n = await news('').catch(() => null);
    if (!n || !Array.isArray(n.items)) return newsCache;
    const text = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
    const story = i => ({ title: text(i.title, 200), source: text(i.source, 60), published: i.published ? text(i.published, 40) : null, summary: text(i.summary, 180) });
    const names = (n.sections || []).map(x => text(x, 40)).slice(0, 8);
    const rest = await Promise.all(names.filter(s => s && s !== n.section).map(s => news(s)
      .then(r => ({ name: s, items: (r?.items || []).slice(0, 4).map(story) })).catch(() => ({ name: s, items: [] }))));
    newsCache = { sections: names, section: text(n.section, 40), items: n.items.slice(0, 8).map(story), more: rest.filter(r => r.items.length), at: Date.now() };
    return newsCache;
  }
  // StockMan at a glance (owner only): one read of the engine's dashboard shared by the card and the widget for a minute
  let stockCache = null;
  async function stockGlance(maxAge = STOCKMAN_MS) {
    if (!stockman) return null;
    if (stockCache && Date.now() - stockCache.at < maxAge) return stockCache.glance;
    const glance = await stockman.glance();
    stockCache = { at: Date.now(), glance };
    return glance;
  }
  async function widgetStock(device) {
    if (!stockman || device?.role === 'resident') return null;
    try { return widgetGlance(await stockGlance()); } catch { return null; }
  }
  async function widgetData(device) {
    const [w, pcNow, headlines, stock] = await Promise.all([weatherData(device), widgetPc(device), widgetNews(device), widgetStock(device)]);
    const f = w.forecast;
    return {
      ok: w.ok,
      weather: f ? { place: f.place, units: f.units, current: f.current, today: f.days?.[0] || null, tomorrow: f.days?.[1] || null, hourly: (f.hourly || []).slice(0, 12), days: (f.days || []).slice(0, 3), aqi: f.aqi || null } : null,
      alerts: (w.alerts || []).map(a => ({ event: a.event, severity: a.severity, ends: a.ends || null })),
      waiting: inboxOf(device)?.size(device?.id) || 0,
      phoneAsks: inboxOf(device)?.size(device?.id, 'task-phone') || 0,   // tasks waiting on this phone (a count): the app's background check notifies at once
      pc: pcNow,
      news: headlines,
      stockman: stock,
      at: Date.now(),
    };
  }

  // each person's own inbox: the owner's is `inbox`, a resident's comes from personal (plan 2026-12-05-phone-resident.md)
  const inboxOf = device => (device?.role === 'resident' ? personal?.inbox(device.person) || null : inbox);
  const nameOf = v => String(v ?? '').trim().replace(/\s+/g, ' ').slice(0, 60);
  // map tiles a phone may pull a day: TomTom's free tier is shared with the wallpaper (JARVIS stops at 40,000 tiles a day)
  const mapUse = new Map();
  function mapBudget(deviceId) {
    const day = new Date().toDateString();
    const u = mapUse.get(deviceId);
    if (!u || u.day !== day) { mapUse.set(deviceId, { day, n: 1 }); return true; }
    return ++u.n <= MAP_DAY;
  }
  // { confirm, action } to ask for, null when the signature for this action verifies, or a refusal already sent
  function confirmed(body, device, id, rp, res, action, question) {
    if (device.kind !== 'native') { json(res, 400, { error: 'Do this on the PC.' }); return false; }
    if (!body.signature) { json(res, 200, { confirm: question, action }); return false; }
    const r = pairing.checkConfirm(id, body, rp, device.id, action);
    if (!r.ok) { gate.record(id, `confirmation refused: ${r.why}`); json(res, 401, { error: r.why }); return false; }
    return true;
  }
  // ---- agent mode: the task runner's tasks as a checklist on the phone ----
  const TASK_ID = /^[a-z0-9]{4,24}$/;
  const clipText = (v, n) => { const t = String(v ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
  // the steps a run would still call: their tools and args, hashed, so the fingerprint signs exactly the plan the phone showed
  const planFp = task => require('node:crypto').createHash('sha256').update(JSON.stringify(task.steps.filter(s => s.status !== 'done' && s.status !== 'skipped').map(s => [s.id, s.tool, s.args]))).digest('hex').slice(0, 16);
  // the question confirm holds now, when it is this task's waiting step (the same match the runner's reconcile makes)
  function waitingQuestion(task) {
    if (task.status !== 'awaiting_confirm') return null;
    const p = tasks.confirm?.pendingInfo?.();
    const asked = task.steps.find(s => s.asked);
    return p && asked && (asked.askedFp ? p.fingerprint === asked.askedFp : (asked.askedFor ?? null) === (p.summary ?? null)) ? { step: asked, summary: String(p.summary || ''), fingerprint: p.fingerprint } : null;
  }
  function taskView(task) {
    const q = waitingQuestion(task);
    const open = !['done', 'cancelled', 'failed', 'running'].includes(task.status);
    const asking = task.status === 'awaiting_phone' ? task.steps.find(s => s.phone) : null;
    const needs = task.hold && task.status === 'planned' ? 'plan' : q ? 'step' : asking ? 'phone' : open && task.status !== 'awaiting_confirm' && task.status !== 'awaiting_phone' ? 'resume' : null;
    const p = asking?.phone;
    return {
      id: task.id, title: clipText(task.title, 120), status: task.status, hold: !!task.hold, created: task.created, updated: task.updated,
      steps: task.steps.map(s => ({ id: s.id, label: clipText(s.label || '', 80), tool: s.tool, status: s.status, acts: tasks.acts(s.tool), asked: !!s.asked, result: s.result ? clipText(s.result.text, 400) : '', ok: s.result ? !!s.result.ok : null })),
      needs, question: q ? clipText(q.summary, 300) : null,
      request: p ? { step: asking.id, kind: p.kind, why: clipText(p.why, 160), from: p.from ? clipText(p.from, 40) : null, of: p.of ? clipText(p.of, 60) : null, expires: p.expires } : null,
    };
  }
  // ---- borrowing the phone mid-task: the answer to a phone_ask step, signed with the fingerprint over exactly what is sent ----
  const sha256 = v => require('node:crypto').createHash('sha256').update(v).digest('hex');
  const CODE = /^[A-Za-z0-9-]{3,10}$/;
  // { answer, x } for the runner and the fingerprint, or { why } when the body does not fit the kind
  function phoneAnswer(kind, body) {
    if (kind === 'code') {
      const value = typeof body.value === 'string' ? body.value.trim() : '';
      return CODE.test(value) ? { answer: { kind, value }, x: value } : { why: 'A code is 3 to 10 letters, digits or dashes.' };
    }
    if (kind === 'photo') {
      const img = jpegOf(body.image, '/api/task/answer');
      return img ? { answer: { kind, image: img }, x: sha256(img) } : { why: 'image must be a JPEG of at most 1.5 MB' };
    }
    if (kind === 'location') {
      const { lat, lon } = body;
      if (typeof lat !== 'number' || typeof lon !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return { why: 'That location is not a real place.' };
      return { answer: { kind, lat, lon }, x: `${lat.toFixed(6)},${lon.toFixed(6)}` };
    }
    return kind === 'ok' ? { answer: { kind }, x: '' } : { why: 'unknown kind' };
  }
  async function answerTask(p, body, device, id, rp, res, task) {
    const tid = task.id;
    const step = task.status === 'awaiting_phone' ? task.steps.find(s => s.phone) : null;
    if (!step || String(body.step ?? '') !== step.id) return json(res, 409, { error: 'This task is not waiting for the phone there any more. Look again.', task: taskView(task) });
    if (p === '/api/task/decline') {
      const r = tasks.runner.declinePhone(tid, step.id);
      log(`phone: task ${tid} step ${step.id} declined from ${device.name}`);
      const now = loadTask(tid);
      return json(res, 200, { ok: !!r.ok, text: clipText(r.text, 300), task: now ? taskView(now) : null });
    }
    const kind = String(body.kind ?? '');
    if (kind !== step.phone.kind) return json(res, 400, { error: `This step asks for ${step.phone.kind}, not ${clipText(kind, 20) || 'nothing'}.` });
    const a = phoneAnswer(kind, body);
    if (a.why) return json(res, 400, { error: a.why });
    const words = { code: `Send the code ${a.answer.value}`, photo: 'Send this photo', location: 'Send where you are', ok: 'Approve the next step' }[kind];
    if (!confirmed(body, device, id, rp, res, `task:${tid}:${step.id}:phone:${sha256(kind + a.x).slice(0, 16)}`, `${words} to "${clipText(task.title, 50)}"`)) return undefined;
    // a photo gets one plain line from the main local model, best effort: without it the step still has the saved file
    if (kind === 'photo' && photo) {
      try { a.answer.description = clipText(String(await photo(a.answer.image, 'Say in one plain line what this photo shows. Read any important number or text exactly.') || '').split('\n').find(x => x.trim()) || '', 200); } catch (err) { log(`phone: task photo not described: ${String(err?.message || err).slice(0, 80)}`); }
    }
    const r = await tasks.runner.answerPhone(tid, step.id, a.answer);
    if (!r.accepted) return json(res, 409, { error: clipText(r.text, 300), task: (t => (t ? taskView(t) : null))(loadTask(tid)) });
    log(`phone: task ${tid} step ${step.id} answered (${kind}) from ${device.name}`);
    const now = loadTask(tid);
    return json(res, 200, { ok: true, text: clipText(String(r.text || '').replace(NEEDS_OK, '').replace(NEEDS_PHONE, ''), 300), task: now ? taskView(now) : null });
  }
  // reads a task through the runner first, so a question that timed out shows as paused (status() reconciles and saves)
  const loadTask = tid => { if (!TASK_ID.test(tid)) return null; try { tasks.runner.status(tid); } catch { /* the read below still answers */ } return tasks.store.get(tid); };
  const phoneTaskTurn = () => ({ source: 'phone', tainted: true, speaker: 'remote', channel: 'phone', readOutside: false });
  async function taskAction(p, body, device, id, rp, res) {
    if (!tasks) return json(res, 503, { error: 'Tasks are not available on the PC.' });
    if (p === '/api/tasks') {
      const list = tasks.store.headers().slice(0, 12).map(h => { const t = h.status === 'awaiting_confirm' || h.status === 'awaiting_phone' || h.status === 'planned' ? loadTask(h.id) : null; return { id: h.id, title: clipText(h.title, 120), status: t?.status || h.status, hold: !!t?.hold, done: h.done, total: h.total, updated: h.updated }; });
      return json(res, 200, { tasks: list });
    }
    const tid = String(body.id ?? '');
    const task = loadTask(tid);
    if (!task) return json(res, 404, { error: 'There is no such task.' });
    if (p === '/api/task') return json(res, 200, taskView(task));
    if (p === '/api/task/pause' || p === '/api/task/cancel') {
      const r = p === '/api/task/pause' ? tasks.runner.pause(tid) : tasks.runner.cancel(tid);
      log(`phone: task ${tid} ${p.slice(10)} from ${device.name}`);
      const now = loadTask(tid);
      return json(res, 200, { ok: !!r.ok, text: clipText(r.text, 300), task: now ? taskView(now) : null });
    }
    if (p === '/api/task/answer' || p === '/api/task/decline') return answerTask(p, body, device, id, rp, res, task);
    if (p !== '/api/task/approve') return json(res, 404, { error: 'not found' });
    const view = taskView(task);
    if (view.needs === 'step') {
      const q = waitingQuestion(task);
      // the fingerprint signs this one question: a different one asked meanwhile no longer verifies
      if (!confirmed(body, device, id, rp, res, `task:${tid}:${q.step.id}:${q.fingerprint}`, `Approve: ${clipText(q.summary, 80)}`)) return undefined;
      const again = waitingQuestion(loadTask(tid) || task);
      if (!again || again.fingerprint !== q.fingerprint) return json(res, 409, { error: 'That question changed or timed out. Look again before approving.' });
      log(`phone: task ${tid} step ${q.step.id} approved from ${device.name}`);
      const r = await tasks.confirm.handle('yes');
      const now = loadTask(tid);
      return json(res, 200, { ok: !!r?.ok, text: clipText(r?.reply || 'Done.', 300), task: now ? taskView(now) : null });
    }
    if (view.needs !== 'plan' && view.needs !== 'resume') return json(res, 409, { error: `This task is ${task.status}; there is nothing to approve.`, task: view });
    // a plan that only reads runs on the tap; one with a step that acts (adds, sets, sends) also needs the fingerprint over the exact steps
    const acting = task.steps.filter(s => s.status !== 'done' && s.status !== 'skipped' && tasks.acts(s.tool));
    if (acting.length && !confirmed(body, device, id, rp, res, `task:${tid}:run:${planFp(task)}`, `Run "${clipText(task.title, 50)}"`)) return undefined;
    log(`phone: task ${tid} ${view.needs === 'plan' ? 'approved' : 'resumed'} from ${device.name}`);
    const r = await tasks.runner.resume(tid, { turn: phoneTaskTurn(), approved: true });
    const now = loadTask(tid);
    return json(res, 200, { ok: !!r.ok, text: clipText(String(r.text || '').replace(NEEDS_OK, ''), 300), task: now ? taskView(now) : null });
  }

  async function action(p, body, device, id, rp, res) {
    // a resident (plan 2026-12-05-phone-resident.md) has her own lists and trip, and no routines or price book (the PC's and the owner's)
    const own = device.role === 'resident';
    const lists = own ? personal?.lists(device.person) || null : ownerLists;
    const prices = own ? null : ownerPrices;
    if (p === '/api/trip') {
      const t = own ? (personal?.trip ? await personal.trip(device.person) : null) : (trip ? await trip() : null);
      return json(res, 200, { plan: t?.plan || null, commute: t?.commute || null, at: Date.now() });
    }
    if (own && (p.startsWith('/api/routine') || OWNER_ONLY.has(p))) return json(res, 403, { error: NOT_HERE });
    if (p.startsWith('/api/routine')) {
      if (!routines) return json(res, 503, { error: 'Routines are not available on the PC.' });
      if (p === '/api/routines') return json(res, 200, { routines: routines.list() });
      const name = nameOf(body.name);
      const r = routines.list().find(x => x.name.toLowerCase() === name.toLowerCase());
      if (!r) return json(res, 404, { error: `There is no routine called "${name}".` });
      if (p === '/api/routine/undo') { const u = await routines.undo(r.name); log(`phone: routine ${r.name} undone`); return json(res, 200, { ok: !!u?.ok, text: String(u?.text || '') }); }
      if (r.closes && !confirmed(body, device, id, rp, res, `routine:${r.name}`, r.text)) return undefined;
      log(`phone: routine ${r.name} run from ${device.name}`);
      const out = await routines.run(r.name, { confirmed: r.closes });
      return json(res, 200, { ok: !!out?.ok, text: String(out?.text || '') });
    }
    if (p.startsWith('/api/price') || p.startsWith('/api/receipt') || p === '/api/list/suggest') return priceAction(p, body, device, res);
    if (p === '/api/tasks' || p.startsWith('/api/task/') || p === '/api/task') return taskAction(p, body, device, id, rp, res);
    if (!lists) return json(res, 503, { error: 'Lists are not available on the PC.' });
    if (p === '/api/lists') return json(res, 200, { lists: lists.names() });
    const name = nameOf(body.name);
    if (!name) return json(res, 400, { error: 'Which list?' });
    if (p === '/api/list') {
      const l = lists.get(name) || { name, items: [] };
      if (!prices) return json(res, 200, l);
      const est = prices.priceList(l.name) || { items: [], stores: [] };
      return json(res, 200, { ...l, priced: est, usuals: prices.book.usuals(l.name, { exclude: l.items, limit: 16 }) });
    }
    if (p === '/api/list/usual') {
      if (!prices) return json(res, 503, { error: 'Prices are not available on the PC.' });
      const r = prices.addUsual(name, { all: body.all === true });
      log(`phone: usual items added to ${name} from ${device.name}`);
      const text = r.none ? 'No usual items yet. Check items off in the store or scan a receipt, and Jarvis learns them.'
        : r.added.length ? `Added ${r.added.length} usual item${r.added.length === 1 ? '' : 's'}.` : 'Your usual items are already on the list.';
      return json(res, 200, { ok: true, ...r, text });
    }
    if (p === '/api/list/add') {
      const items = (Array.isArray(body.items) ? body.items : [body.items]).filter(x => typeof x === 'string' && x.trim()).slice(0, 50);
      if (!items.length) return json(res, 400, { error: 'Nothing to add.' });
      try { return json(res, 200, { ok: true, ...lists.add(name, items) }); } catch (err) { return json(res, 400, { error: String(err.message).slice(0, 120) }); }
    }
    if (p === '/api/list/remove') {
      const item = String(body.item ?? '').slice(0, 200);
      const r = body.bought === true && prices ? prices.checkOff(name, item) : lists.remove(name, item);
      return json(res, 200, { ok: !!r.removed?.length, ...r });
    }
    const l = lists.get(name);
    if (!l) return json(res, 404, { error: `There is no ${name} list.` });
    if (!confirmed(body, device, id, rp, res, `clear:${l.name}`, `Clear the ${l.name} list? Its ${l.items.length} item${l.items.length === 1 ? '' : 's'} will be gone.`)) return undefined;
    log(`phone: list ${l.name} cleared from ${device.name}`);
    return json(res, 200, { ok: true, ...lists.clear(l.name) });
  }

  // Grocery prices: the price book is written only through its own verbs (book.js); a receipt is read in memory and saved only as the owner
  // confirmed it. Names and prices from the phone are cleaned and bounded by the book.
  async function priceAction(p, body, device, res) {
    const prices = ownerPrices;
    if (!prices) return json(res, 503, { error: 'Prices are not available on the PC.' });
    const book = prices.book;
    if (p === '/api/list/suggest') return json(res, 200, { names: book.suggest(String(body.text ?? '').slice(0, 60)) });
    if (p === '/api/price') {
      const item = String(body.item ?? '').trim().slice(0, 80);
      if (!item) return json(res, 400, { error: 'Which item?' });
      return json(res, 200, { ...(book.history(item) || { name: item, buys: [] }), regional: prices.regionalPrice(item) });
    }
    if (p === '/api/price/stores') {
      if (typeof body.store === 'string' && body.store.trim()) {
        const how = body.pin === 'pin' || body.pin === 'hide' ? body.pin : null;
        try { book.pinStore(body.store.slice(0, 40), how); } catch (err) { return json(res, 400, { error: String(err.message).slice(0, 120) }); }
      }
      return json(res, 200, { stores: book.usualStores(8), receipts: book.receipts(10) });
    }
    if (p === '/api/receipt/read') {
      if (!receipt) return json(res, 503, { error: 'Reading receipts is not available on the PC.' });
      const img = jpegOf(body.image, '/api/receipt/read');
      if (!img) return json(res, 400, { error: 'image must be a JPEG of at most 1.5 MB' });
      if (busy.has(device.id)) return json(res, 429, { error: 'still answering the last message' });
      busy.add(device.id);
      try { return json(res, 200, { ok: true, ...(await receipt(img)) }); }
      catch (err) { return json(res, 200, { ok: false, error: String(err?.message || 'I could not read that receipt.').slice(0, 300) }); }
      finally { busy.delete(device.id); }
    }
    if (p === '/api/receipt/save') {
      try {
        const r = book.addReceipt({ store: body.store, date: body.date, lines: Array.isArray(body.lines) ? body.lines.slice(0, 80) : [], list: typeof body.list === 'string' ? body.list : 'grocery' });
        log(`phone: receipt saved from ${device.name} (${r.lines} lines)`);
        return json(res, 200, { ok: true, ...r });
      } catch (err) { return json(res, 400, { error: String(err.message).slice(0, 120) }); }
    }
    if (p === '/api/receipt/undo') {
      const r = book.removeReceipt(String(body.id ?? '').slice(0, 40));
      return r.found ? json(res, 200, { ok: true, ...r }) : json(res, 404, { error: 'That receipt is not in the price book.' });
    }
    return json(res, 404, { error: 'not found' });
  }

  const bearer = req => { const m = /^Bearer ([A-Za-z0-9_-]{20,100})$/.exec(String(req.headers.authorization || '')); return m ? m[1] : null; };

  // "Jarvis knows" (owner only): session token → when the fingerprint-opened page closes
  const memoryOpen = new Map();
  const memoryItem = i => ({ id: i.id, text: i.text, tier: i.tier, from: i.sessionId ? 'chat' : 'you', created: i.created, updated: i.updated });
  const memoryWhy = r => MEMORY_WHY[r?.reason] || MEMORY_WHY.invalid;
  async function memoryAction(p, body, device, token, id, rp, res) {
    if (device.role === 'resident') return json(res, 403, { error: NOT_HERE });
    if (!memory) return json(res, 503, { error: 'Memory is not available on the PC.' });
    const t = Date.now();
    for (const [k, until] of memoryOpen) if (until <= t) memoryOpen.delete(k);
    if (!memoryOpen.has(token)) {
      if (p !== '/api/memory') return json(res, 403, { error: 'Open Jarvis knows again with your fingerprint.', reopen: true });
      if (!confirmed(body, device, id, rp, res, 'memory:open', 'Show what Jarvis knows about you')) return undefined;
      log(`phone: memory opened from ${device.name}`);
    }
    memoryOpen.set(token, t + MEMORY_OPEN_MS);
    const factId = Number(body.id);
    const needId = p !== '/api/memory' && p !== '/api/memory/add';
    if (needId && !(Number.isSafeInteger(factId) && factId > 0)) return json(res, 400, { error: 'Which one?' });
    const text = typeof body.text === 'string' ? body.text.slice(0, 400) : undefined;
    let r;
    switch (p) {
      case '/api/memory': return json(res, 200, { items: memory.active({ limit: 500 }).map(memoryItem), pending: memory.pending().map(memoryItem), stats: memory.stats(), openMs: MEMORY_OPEN_MS });
      case '/api/memory/edit': {
        const tier = body.tier === 'profile' || body.tier === 'note' ? body.tier : undefined;
        if (text === undefined && tier === undefined) return json(res, 400, { error: 'Nothing to change.' });
        r = memory.edit(factId, { text, tier }); break;
      }
      case '/api/memory/forget': r = memory.remove(factId); if (r.ok) log(`phone: a memory was deleted from ${device.name}`); break;
      case '/api/memory/approve': r = memory.approve(factId, text === undefined ? {} : { text }); break;
      case '/api/memory/reject': r = memory.reject(factId); break;
      case '/api/memory/add': if (text === undefined) return json(res, 400, { error: MEMORY_WHY.empty }); r = memory.add(text); break;
      default: return json(res, 404, { error: 'not found' });
    }
    return json(res, 200, r.ok ? { ok: true, ...(r.duplicate && { duplicate: true }) } : { ok: false, error: memoryWhy(r) });
  }

  async function handle(req, res) {
    const door = gate.check(req, { tiles: req.method === 'POST' && String(req.url).split('?')[0] === '/api/map', paired: id => pairing.live?.(bearer(req), id) === true });
    if (door.slow) return json(res, 429, { error: 'slow down' });
    if (!door.ok) return refuse(res);
    const id = door.id;
    const rp = rpOf(req.headers.host);
    if (!rp) { gate.strike(id, 'bad Host header'); return refuse(res); }
    let url;
    try { url = new URL(req.url, rp.origin); } catch { return json(res, 400, { error: 'bad url' }); }
    const p = url.pathname;

    if (req.method === 'GET' || req.method === 'HEAD') {
      if (p === '/api/hello') return json(res, 200, { app: 'jarvis-phone', paired: pairing.list().length > 0, paused: isPaused() === true });
      if (serveStatic(res, p)) return;
      return json(res, 404, { error: 'not found' });
    }
    if (req.method !== 'POST') return json(res, 405, { error: 'method not allowed' });
    // a page on another origin cannot post here (the WebAuthn origin check covers pairing, this covers chat)
    if (req.headers.origin !== rp.origin) { gate.strike(id, 'foreign Origin'); return refuse(res); }
    const { body, error } = await readJson(req, ROUTE_MAX[p] || BODY_MAX);
    if (error) return json(res, 400, { error });

    if (isPaused() === true && p !== '/api/lock') return json(res, 423, { error: PAUSED, paused: true });

    switch (p) {
      case '/api/pair/start': {
        if (body.native === true) {
          const r = pairing.startPairNative(id, body.code, rp);
          if (!r.ok) { if (/code/.test(r.why)) gate.strike(id, r.why); else gate.record(id, r.why); return json(res, 400, { error: r.why }); }
          return json(res, 200, { challenge: r.challenge, rpId: r.rpId });
        }
        const r = pairing.startPair(id, body.code, rp);
        if (!r.ok) { if (/code/.test(r.why)) gate.strike(id, r.why); else gate.record(id, r.why); return json(res, 400, { error: r.why }); }
        return json(res, 200, r.options);
      }
      case '/api/pair/finish': {
        const r = pairing.finishPair(id, body, rp, body.name);
        if (!r.ok) { gate.strike(id, `pairing failed: ${r.why}`); return json(res, 400, { error: r.why }); }
        log(`phone: paired ${r.device.name}`);
        return json(res, 200, { device: r.device });
      }
      case '/api/pair/native': {
        const r = pairing.finishPairNative(id, body, rp, body.name);
        if (!r.ok) { gate.strike(id, `pairing failed: ${r.why}`); return json(res, 400, { error: r.why }); }
        log(`phone: paired ${r.device.name} (native app)`);
        return json(res, 200, { device: r.device });
      }
      case '/api/unlock/native': {
        const r = pairing.finishUnlockNative(id, body, rp);
        if (!r.ok) { gate.strike(id, `unlock failed: ${r.why}`); return json(res, 401, { error: r.why }); }
        try { onUnlock(r.device); } catch (err) { log(`phone: unlock notice failed: ${err.message}`); }
        return json(res, 200, { token: r.token, device: r.device, idleMs: r.idleMs });
      }
      case '/api/widget/start': {
        const r = pairing.startNative(id, rp, 'widget');
        return r.ok ? json(res, 200, { challenge: r.challenge }) : json(res, 400, { error: r.why });
      }
      case '/api/widget': {
        const r = pairing.checkWidget(id, body, rp);
        if (!r.ok) { gate.strike(id, `widget read refused: ${r.why}`); return json(res, 401, { error: r.why }); }
        return json(res, 200, await widgetData(r.device));
      }
      case '/api/timers': {
        const device = pairing.session(bearer(req), id);
        if (!device) return json(res, 401, { error: 'locked' });
        if (!timers) return json(res, 503, { error: 'Timers are not available on the PC.' });
        if (body.ops !== undefined) timers.apply(device, body.ops);
        return json(res, 200, timers.view(device, { labels: true, follow: body.follow !== false }));
      }
      case '/api/timers/sync': {
        if (typeof body.ops !== 'string' || body.ops.length > 12000) return json(res, 400, { error: 'bad ops' });
        const r = pairing.checkWidget(id, body, rp, 'timers', sha256u(body.ops));
        if (!r.ok) { gate.strike(id, `timer sync refused: ${r.why}`); return json(res, 401, { error: r.why }); }
        if (!timers) return json(res, 503, { error: 'Timers are not available on the PC.' });
        let ops;
        try { ops = JSON.parse(body.ops); } catch { return json(res, 400, { error: 'bad ops' }); }
        timers.apply(r.device, ops);
        return json(res, 200, timers.view(r.device, { labels: false, follow: body.follow !== false }));
      }
      case '/api/timers/ring': {
        const tid = String(body.id ?? '').slice(0, 40), due = Number(body.due);
        const r = pairing.checkWidget(id, body, rp, 'timers-ring', `${tid}:${body.due}`);
        if (!r.ok) { gate.strike(id, `timer ring refused: ${r.why}`); return json(res, 401, { error: r.why }); }
        if (!timers) return json(res, 200, { ring: 'phone' });
        return json(res, 200, { ring: timers.ask(r.device, { id: tid, due }) });
      }
      case '/api/weather': {
        const device = pairing.session(bearer(req), id);
        if (!device) return json(res, 401, { error: 'locked' });
        return json(res, 200, await weatherData(device));
      }
      case '/api/confirm/start': {
        const device = pairing.session(bearer(req), id);
        if (!device) return json(res, 401, { error: 'locked' });
        if (device.kind !== 'native') return json(res, 400, { error: 'only the app can confirm' });
        const r = pairing.startNative(id, rp, 'confirm');
        return r.ok ? json(res, 200, { challenge: r.challenge }) : json(res, 400, { error: r.why });
      }
      case '/api/news': {
        const device = pairing.session(bearer(req), id);
        if (!device) return json(res, 401, { error: 'locked' });
        if (!news) return json(res, 503, { error: 'News is not available on the PC.' });
        try { return json(res, 200, await news(typeof body.section === 'string' ? body.section.slice(0, 40) : '')); }
        catch (err) { log(`phone: news failed: ${String(err?.message || err).slice(0, 120)}`); return json(res, 200, { sections: [], section: '', items: [], error: /lookups are off/.test(String(err?.message)) ? 'News lookups are off on the PC.' : 'News is not available right now.' }); }
      }
      case '/api/map': {
        // a road or traffic map tile for the trip globe, from the PC's own TomTom tile cache (src/core/trips/tiles.js): no new host
        const device = pairing.session(bearer(req), id);
        if (!device) return json(res, 401, { error: 'locked' });
        if (!mapTile) return json(res, 503, { error: 'Maps are not available on the PC.' });
        const { layer, z, x, y } = body;
        if (!['road', 'flow'].includes(layer) || ![z, x, y].every(Number.isInteger) || z < 2 || z > MAP_ZMAX || x < 0 || y < 0 || x >= 2 ** z || y >= 2 ** z) return json(res, 400, { error: 'bad tile' });
        if (!mapBudget(device.id)) return json(res, 429, { error: 'map tile limit for today' });
        try {
          const png = await mapTile(layer, z, x, y);
          return png ? send(res, 200, png, 'image/png', { 'Cache-Control': 'private, max-age=3600' }) : json(res, 404, { error: 'no tile' });
        } catch (err) { log(`phone: map tile failed: ${String(err?.code || err?.name || 'error')}`); return json(res, 502, { error: 'no tile' }); }
      }
      case '/api/routines': case '/api/routine/run': case '/api/routine/undo':
      case '/api/lists': case '/api/list': case '/api/list/add': case '/api/list/remove': case '/api/list/clear':
      case '/api/list/usual': case '/api/list/suggest': case '/api/price': case '/api/price/stores':
      case '/api/receipt/read': case '/api/receipt/save': case '/api/receipt/undo':
      case '/api/tasks': case '/api/task': case '/api/task/approve': case '/api/task/pause': case '/api/task/cancel': case '/api/task/answer': case '/api/task/decline':
      case '/api/trip': {
        const device = pairing.session(bearer(req), id);
        if (!device) return json(res, 401, { error: 'locked' });
        try { return await action(p, body, device, id, rp, res); }
        catch (err) { log(`phone: ${p} failed: ${String(err?.message || err).slice(0, 120)}`); return json(res, 500, { error: 'Something went wrong on the PC. Try again.' }); }
      }
      case '/api/stockman': case '/api/stockman/switch': {
        const device = pairing.session(bearer(req), id);
        if (!device) return json(res, 401, { error: 'locked' });
        if (device.role === 'resident') return json(res, 403, { error: NOT_HERE });
        if (!stockman) return json(res, 503, { error: 'StockMan is not available on the PC.' });
        const canSwitch = typeof stockman.pause === 'function' && typeof stockman.resume === 'function';
        try {
          if (p === '/api/stockman') return json(res, 200, { glance: await stockGlance(body.fresh === true ? 5000 : STOCKMAN_MS), canSwitch });
          if (!canSwitch) return json(res, 403, { error: 'Paper orders cannot be switched from the phone.' });
          if (typeof body.on !== 'boolean') return json(res, 400, { error: 'Pause or resume?' });
          const action = body.on ? 'stockman:resume' : 'stockman:pause';
          if (!confirmed(body, device, id, rp, res, action, body.on ? "Switch StockMan's paper orders back on" : "Stop StockMan's paper orders now")) return undefined;
          const r = await (body.on ? stockman.resume() : stockman.pause());
          log(`phone: StockMan paper orders ${body.on ? 'resumed' : 'paused'} from ${device.name}${r?.ok ? '' : ' (failed)'}`);
          stockCache = null;
          let glance = null;
          try { glance = await stockGlance(); } catch { /* the switch itself is the answer */ }
          return json(res, 200, { ok: !!r?.ok, text: String(r?.text || '').slice(0, 200), glance });
        } catch (err) { log(`phone: ${p} failed: ${String(err?.message || err).slice(0, 120)}`); return json(res, 502, { error: 'StockMan did not answer. Try again.' }); }
      }
      case '/api/memory': case '/api/memory/edit': case '/api/memory/forget': case '/api/memory/approve': case '/api/memory/reject': case '/api/memory/add': {
        const token = bearer(req);
        const device = pairing.session(token, id);
        if (!device) return json(res, 401, { error: 'locked' });
        try { return await memoryAction(p, body, device, token, id, rp, res); }
        catch (err) { log(`phone: ${p} failed: ${String(err?.message || err).slice(0, 120)}`); return json(res, 500, { error: 'Something went wrong on the PC. Try again.' }); }
      }
      case '/api/inbox/wait': {
        const device = pairing.session(bearer(req), id);
        if (!device) return json(res, 401, { error: 'locked' });
        const inbox = inboxOf(device);
        if (!inbox) return json(res, 200, { items: [] });
        if (waiting.has(device.id)) return json(res, 429, { error: 'already waiting' });
        waiting.add(device.id);
        let gone = false;
        res.on('close', () => { gone = true; });
        try { if (!inbox.size(device.id)) await inbox.wait(INBOX_WAIT_MS); } finally { waiting.delete(device.id); }
        if (gone) return undefined;   // the phone left: what arrived stays for its next ask
        return json(res, 200, { items: inbox.take(device.id) });
      }
      case '/api/unlock/start': {
        if (body.native === true) {
          const r = pairing.startNative(id, rp, 'unlock');
          return r.ok ? json(res, 200, { challenge: r.challenge }) : json(res, 400, { error: r.why });
        }
        const r = pairing.startUnlock(id, rp);
        return r.ok ? json(res, 200, r.options) : json(res, 400, { error: r.why });
      }
      case '/api/unlock/finish': {
        const r = pairing.finishUnlock(id, body, rp);
        if (!r.ok) { gate.strike(id, `unlock failed: ${r.why}`); return json(res, 401, { error: r.why }); }
        try { onUnlock(r.device); } catch (err) { log(`phone: unlock notice failed: ${err.message}`); }
        return json(res, 200, { token: r.token, device: r.device, idleMs: r.idleMs });
      }
      case '/api/lock': {
        const tok = bearer(req);
        // lock ends this phone's own running turn too (the session is looked up before it ends)
        // even when the session has already expired: it only ever reaches the device that token belonged to
        const lockedId = tok ? pairing.endSession(tok) : null;
        if (lockedId && body.auto !== true) abortTurns([lockedId]);   // the PWA's automatic lock (idle or hidden) ends the session only: a slow answer still arrives on the next unlock
        return json(res, 200, { ok: true });
      }
      case '/api/task/plan': {
        // agent mode: the owner's request, planned by the model as a held task (tools/tasks.js) or answered directly; same answer as /api/chat
        const device = pairing.session(bearer(req), id);
        if (!device) { gate.record(id, 'task plan without a live session'); return json(res, 401, { error: 'locked' }); }
        if (device.role === 'resident') return json(res, 403, { error: NOT_HERE });
        if (!tasks) return json(res, 503, { error: 'Tasks are not available on the PC.' });
        const text = typeof body.text === 'string' ? body.text.trim() : '';
        if (!text || text.length > TEXT_MAX - 300) return json(res, 400, { error: `text must be 1 to ${TEXT_MAX - 300} characters` });
        const ask = `Agent mode. Plan this as a task with task_run: a short title, and for each step a tool, its args and a label of a few plain words. It is saved on my phone for me to approve, so do not run any step yourself first. If one quick lookup answers it, just answer instead. My request: ${text}`;
        return runTurn(req, res, device, async () => ask, { here: hereOf(body.here) });
      }
      case '/api/chat': {
        const device = pairing.session(bearer(req), id);
        if (!device) { gate.record(id, 'chat without a live session'); return json(res, 401, { error: 'locked' }); }
        const text = typeof body.text === 'string' ? body.text.trim() : '';
        if (!text || text.length > TEXT_MAX) return json(res, 400, { error: `text must be 1 to ${TEXT_MAX} characters` });
        return runTurn(req, res, device, async () => text, { here: hereOf(body.here), ...lengthOf(body.length) });
      }
      case '/api/voice': {
        const device = pairing.session(bearer(req), id);
        if (!device) { gate.record(id, 'voice without a live session'); return json(res, 401, { error: 'locked' }); }
        if (!voice) return json(res, 503, { error: 'Voice is not available on the PC.' });
        const pcm = pcmOf(body.audio);
        if (!pcm) return json(res, 400, { error: `audio must be 16 kHz 16-bit PCM, 0.3 to ${VOICE_SEC} seconds` });
        return runTurn(req, res, device, async line => {
          const r = voice.hear ? await voice.hear(pcm, VOICE_RATE) : { text: await voice.transcribe(pcm, VOICE_RATE), unsure: false };
          const heard = String(r?.text || '').trim().slice(0, TEXT_MAX);
          // a guess Whisper is unsure of is not acted on: the phone shows it to fix or send ("playing a script to Dallas")
          if (heard && r.unsure) { line({ heard, unsure: true }); return null; }
          // a smart reminder ("remind me to ... when I get home", "let me know when it stops raining"): the phone keeps it on
          // the phone (Reminders.kt), so only the words go back and nothing runs here. Only when the phone says it can.
          if (heard && body.localReminders === true && isPhoneReminder(heard)) { line({ heard, local: 'reminder' }); return LOCAL; }
          line({ heard });
          return heard;
        }, { here: hereOf(body.here), ...lengthOf(body.length) });
      }
      case '/api/speak': {
        const device = pairing.session(bearer(req), id);
        if (!device) return json(res, 401, { error: 'locked' });
        const text = typeof body.text === 'string' ? body.text.trim().slice(0, SPEAK_MAX) : '';
        if (!text) return json(res, 400, { error: 'no text' });
        if (!speak) return json(res, 503, { error: 'Jarvis\'s voice is not available on the PC.' });
        try {
          const out = await speak(text, { rate: rateOf(body.rate) });
          if (!out || !(out.pcm instanceof Int16Array) || !out.pcm.length) return json(res, 503, { error: 'Jarvis\'s voice is not available on the PC.' });
          return send(res, 200, wavBytes(out.pcm, out.rate), 'audio/wav', { 'Cache-Control': 'no-store' });
        } catch (err) {
          log(`phone: speak failed: ${String(err?.message || err).slice(0, 160)}`);
          return json(res, 503, { error: 'Jarvis\'s voice is not available on the PC.' });
        }
      }
      case '/api/photo': {
        const device = pairing.session(bearer(req), id);
        if (!device) { gate.record(id, 'photo without a live session'); return json(res, 401, { error: 'locked' }); }
        if (!photo) return json(res, 503, { error: 'Photos are not available on the PC.' });
        const img = jpegOf(body.image);
        if (!img) return json(res, 400, { error: 'image must be a JPEG of at most 1.5 MB' });
        const q = typeof body.text === 'string' ? body.text.trim().slice(0, 500) : '';
        if (busy.has(device.id)) return json(res, 429, { error: 'still answering the last message' });
        busy.add(device.id);
        try { return json(res, 200, { reply: String(await photo(img, q) || '').slice(0, 4000) }); }
        catch (err) { return json(res, 200, { reply: String(err?.message || 'I could not look at the photo.').slice(0, 300) }); }
        finally { busy.delete(device.id); }
      }
      case '/api/push/key': {
        if (!pairing.session(bearer(req), id)) return json(res, 401, { error: 'locked' });
        if (!push) return json(res, 503, { error: 'Push alerts are not available.' });
        return json(res, 200, { key: push.publicKey(), on: push.enabled() });
      }
      case '/api/push/subscribe': {
        const device = pairing.session(bearer(req), id);
        if (!device) return json(res, 401, { error: 'locked' });
        if (!push) return json(res, 503, { error: 'Push alerts are not available.' });
        const r = push.subscribe(device.id, body.endpoint);
        return r.ok ? json(res, 200, { ok: true, on: push.enabled() }) : json(res, 400, { error: r.why });
      }
      case '/api/push/unsubscribe': {
        const device = pairing.session(bearer(req), id);
        if (!device) return json(res, 401, { error: 'locked' });
        push?.unsubscribe(device.id);
        return json(res, 200, { ok: true });
      }
      case '/api/inbox': {
        const device = pairing.session(bearer(req), id);
        if (!device) return json(res, 401, { error: 'locked' });
        const inbox = inboxOf(device);
        return json(res, 200, { items: inbox ? inbox.take(device.id) : [] });
      }
      case '/api/here': {
        if (!pairing.session(bearer(req), id)) return json(res, 401, { error: 'locked' });
        const lat = Number(body.lat), lon = Number(body.lon);
        if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return json(res, 400, { error: 'bad location' });
        if (!here) return json(res, 503, { error: 'Not available.' });
        // about 1 km: enough for the weather, and all that leaves the PC
        const r2 = v => Math.round(v * 100) / 100;
        try { return json(res, 200, { ok: true, text: String(await here(r2(lat), r2(lon)) || '').slice(0, 1200), at: Date.now() }); }
        catch (err) { log(`phone: here failed: ${String(err?.message || err).slice(0, 120)}`); return json(res, 200, { ok: false, text: 'Not available right now.', at: Date.now() }); }
      }
      case '/api/globe': {
        if (!pairing.session(bearer(req), id)) return json(res, 401, { error: 'locked' });
        return json(res, 200, globe ? globe() : {});
      }
      case '/api/tile': {
        const device = pairing.session(bearer(req), id);
        if (!device) return json(res, 401, { error: 'locked' });
        const kind = String(body.kind || '');
        if (device.role === 'resident' && !RESIDENT_TILES.has(kind)) return json(res, 403, { error: NOT_HERE });
        const t = tiles ? await tiles.get(kind, device) : null;
        return t ? json(res, 200, t) : json(res, 404, { error: 'unknown tile' });
      }
      case '/api/errors': {
        const device = pairing.session(bearer(req), id);
        if (!device) return json(res, 401, { error: 'locked' });
        if (!errors) return json(res, 404, { error: 'not found' });
        const r = errors.save(device, body);
        if (!r.ok) return json(res, 400, { error: r.why });
        if (r.saved) log(`phone: ${r.saved} error report(s) from ${device.name}${r.crashes ? ` (${r.crashes} crash or freeze)` : ''}, in ${path.basename(errors.file)}`);
        return json(res, 200, { ok: true, saved: r.saved });
      }
      case '/api/music/start': {
        if (!music) return json(res, 404, { error: 'not found' });
        const r = pairing.startNative(id, rp, 'music');
        return r.ok ? json(res, 200, { challenge: r.challenge }) : json(res, 400, { error: r.why });
      }
      case '/api/music/pass': {
        if (!music) return json(res, 404, { error: 'not found' });
        const r = pairing.checkWidget(id, body, rp, 'music');
        if (!r.ok) { gate.strike(id, `music pass refused: ${r.why}`); return json(res, 401, { error: r.why }); }
        if (r.device.role === 'resident') return json(res, 403, { error: NOT_HERE });
        endMusicPasses([r.device.id]);   // one pass per phone: the newest
        const pass = require('node:crypto').randomBytes(32).toString('base64url');
        const until = Date.now() + MUSIC_PASS_MS;
        musicPasses.set(pass, { deviceId: r.device.id, key: id.key, until });
        return json(res, 200, { pass, until });
      }
      case '/api/music/listen/start': {
        const device = pairing.session(bearer(req), id);
        if (!device) return json(res, 401, { error: 'locked' });
        if (device.role === 'resident') return json(res, 403, { error: NOT_HERE });
        if (!tap) return json(res, 503, { error: 'Listening is not available on the PC.' });
        for (const [k, v] of listenTickets) if (v.deviceId === device.id) listenTickets.delete(k);   // one ticket per phone
        const ticket = require('node:crypto').randomBytes(32).toString('base64url');
        const until = Date.now() + LISTEN_TICKET_MS;
        listenTickets.set(ticket, { deviceId: device.id, key: id.key, until });
        log(`phone: ${device.name} started listening to the PC`);
        return json(res, 200, { ticket, until });
      }
      case '/api/music/listen': {
        const device = listenDevice(bearer(req), id);
        if (!device) return json(res, 401, { error: 'locked' });
        if (device.role === 'resident') return json(res, 403, { error: NOT_HERE });
        if (!tap) return json(res, 503, { error: 'Listening is not available on the PC.' });
        listening.get(device.id)?.();
        const stop = require('./listen').streamTo(res, tap, { quality: ['saver', 'opus'].includes(body.quality) ? body.quality : 'high', log });
        listening.set(device.id, stop);
        res.on('close', () => { if (listening.get(device.id) === stop) listening.delete(device.id); });
        return undefined;
      }
      case '/api/music': case '/api/music/control': case '/api/music/lyrics': {
        const device = musicDevice(bearer(req), id);
        if (!device) return json(res, 401, { error: 'locked' });
        if (device.role === 'resident') return json(res, 403, { error: NOT_HERE });
        if (!music) return json(res, 503, { error: 'Music is not available on the PC.' });
        try {
          if (p === '/api/music/control') {
            const r = await music.control({ action: body.action, value: body.value });
            if (r.ok === false && !r.sig) return json(res, 400, { error: r.error });
            return json(res, 200, r);
          }
          if (p === '/api/music/lyrics') return json(res, 200, await music.lyrics());
          if (body.wait !== true) return json(res, 200, await music.now());
          if (musicWaiting.has(device.id)) return json(res, 429, { error: 'already waiting' });
          musicWaiting.add(device.id);
          const ac = new AbortController();
          res.on('close', () => ac.abort());
          try {
            const st = await music.wait(typeof body.since === 'string' ? body.since.slice(0, 600) : '', MUSIC_WAIT_MS, ac.signal);
            return ac.signal.aborted ? undefined : json(res, 200, st);
          } finally { musicWaiting.delete(device.id); }
        } catch (err) { log(`phone: ${p} failed: ${String(err?.message || err).slice(0, 120)}`); return json(res, 500, { error: 'Something went wrong on the PC. Try again.' }); }
      }
      case '/api/panic': {
        const device = pairing.session(bearer(req), id);
        if (!device) return json(res, 401, { error: 'locked' });
        onPanic(device);
        // a resident's button locks her own phone only; the owner's pauses all phone access
        return json(res, 200, { ok: true, paused: device.role !== 'resident' });
      }
      default: return json(res, 404, { error: 'not found' });
    }
  }

  function start() {
    if (server) return Promise.resolve(server.address());
    server = http.createServer((req, res) => {
      handle(req, res).catch(err => { log(`phone: request failed: ${err.message}`); try { if (!res.headersSent) json(res, 500, { error: 'server error' }); else res.end(); } catch { /* gone */ } });
    });
    server.headersTimeout = 10000;
    server.requestTimeout = 120000;   // a chat turn can take a while; the turn budget ends it first
    server.keepAliveTimeout = 5000;
    server.maxHeadersCount = 50;
    return new Promise((resolve, reject) => {
      server.once('error', err => { server = null; reject(err); });
      server.listen(port, HOST, () => { log(`phone: listening on ${HOST}:${server.address().port} (reach it only through tailscale serve)`); resolve(server.address()); });
    });
  }

  function stop() { abortTurns(); endMusicPasses(); if (server) { server.close(); server.closeAllConnections?.(); server = null; } }

  return { start, stop, handle, abortTurns, endMusicPasses, address: () => server?.address() ?? null };
}

// base64 → Int16Array of 16 kHz mono PCM, or null (odd length, under 0.3 s or over the limit)
function pcmOf(b64) {
  if (typeof b64 !== 'string' || !b64 || b64.length > ROUTE_MAX['/api/voice'] || !B64.test(b64)) return null;
  const buf = Buffer.from(b64, 'base64');
  if (buf.length % 2 || buf.length < VOICE_RATE * 2 * 0.3 || buf.length > VOICE_BYTES) return null;
  const pcm = new Int16Array(buf.length / 2);
  for (let i = 0; i < pcm.length; i++) pcm[i] = buf.readInt16LE(i * 2);
  return pcm;
}

// base64 → a JPEG Buffer (checked by its first bytes), or null
function jpegOf(b64, route = '/api/photo') {
  if (typeof b64 !== 'string' || !b64 || b64.length > ROUTE_MAX[route] || !B64.test(b64)) return null;
  const buf = Buffer.from(b64, 'base64');
  if (buf.length < 100 || buf.length > PHOTO_BYTES || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) return null;
  return buf;
}

// 16-bit mono PCM → a WAV file
function wavBytes(pcm, rate) {
  const data = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8); h.write('fmt ', 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

// A smart reminder the phone keeps itself (android Reminders.kt parse): an ask and a trigger about home or rain. The phone checks
// the words again and sends them back as a typed message if it can't make one, so loose here costs only a round trip.
const LOCAL = Symbol('local');
const REMINDER_ASK = /\b(?:remind me|ping me|notify me|let me know)\b/i;
const REMINDER_ON = /\b(?:when|once|as soon as|after|before|if)\b.{0,40}\b(?:home|house|my place|leave|leaving|head out|rain\w*|dry)\b/i;
function isPhoneReminder(text) { return REMINDER_ASK.test(text) && REMINDER_ON.test(text); }

module.exports = { isPhoneReminder, pcmOf, jpegOf, wavBytes, VOICE_RATE, VOICE_SEC, createPhoneServer, DEFAULT_PORT, HOST, STATIC, SECURITY_HEADERS, TEXT_MAX, PAUSED };
