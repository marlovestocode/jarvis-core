// Sky Lab by voice, the moving parts: the sky_lab tool, the fast path that steers an open view without the model ("pause",
// "faster", "next stop", "what am I looking at"), and the narrator that speaks a line when a tour reaches a new stop.
// Speech to settings and words: ./skylab.js. The wire: a 'globe' bus event { op: 'skylab', id, view?, params?, cmd?, close? }
// (bridge.js GLOBE_OPS lets through only ids and numbers) and back the wallpaper's view state, whose `skylab` block carries the
// ack of that id (core/globe/view-state.js). Claim guard: a reply says something changed only when that ack, or the view itself,
// has come back; otherwise it says it cannot see that it happened.
const SL = require('./skylab');
const tours = require('./tours');

const POLL_MS = 150;
const OPEN_WAIT_MS = 9000;     // a fresh frame loads three.js and the view's data
const CMD_WAIT_MS = 3500;
const NARRATE_MS = 1000;       // how often the narrator looks at the view state while a tour runs
const QUIET_AFTER_CMD_MS = 3000;   // a stop the user just asked for is in the reply already: not narrated again
const EARTH_KM = 6371;
const rad = d => (d * Math.PI) / 180;

// great-circle distance (km) and initial bearing (degrees from north) from a to b
function distBearing(a, b) {
  const p1 = rad(a.lat), p2 = rad(b.lat), dl = rad(b.lon - a.lon);
  const h = Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  const km = 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(h)));
  const brg = (Math.atan2(Math.sin(dl) * Math.cos(p2), Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl)) * 180) / Math.PI;
  return { km, brg: (brg + 360) % 360 };
}
const fmtKm = km => (km < 10 ? km.toFixed(1) : Math.round(km).toLocaleString('en-US'));
const fmtSize = m => (m >= 1000 ? `${+(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`);

// the settings of an open, in words, for the reply (only what the request set)
function settingsWords(view, p, place) {
  const out = [];
  if (p.year != null && (view === 'sky' || view === 'close' || view === 'comet')) out.push(`in ${SL.fmtYear(p.year)}`);
  if (p.month && p.day) out.push(`on ${['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][p.month - 1]} ${p.day}`);
  if (p.hour != null) out.push(`at ${Math.floor(p.hour) % 12 || 12}${p.hour % 1 ? ':' + String(Math.round((p.hour % 1) * 60)).padStart(2, '0') : ''} ${p.hour < 12 ? 'AM' : 'PM'}`);
  if (p.dir) out.push(`looking ${p.dir}`);
  if (p.sd != null) out.push(`on day ${p.sd} after the explosion`);
  if (p.d) out.push(`a ${fmtSize(p.d)} ${p.rho === 7800 ? 'iron asteroid' : p.rho === 1000 ? 'icy comet' : 'rock'}`);
  if (p.t === 'water') out.push('into the ocean');
  if (place) out.push(place.home ? 'right on your home' : `on ${place.label}, ${fmtKm(p.km)} km from your home`);
  if (p.t != null && view === 'deeptime') out.push(p.t < 0 ? `${SL.READS.ago_gyr(-p.t)}` : `${+p.t} billion years from now`);
  if (p.lb != null) out.push(`looking back ${p.lb} billion years`);
  if (p.age != null) out.push(`with the Sun ${p.age} billion years old`);
  if (p.comet) out.push(p.comet === 'halebopp' ? 'on Comet Hale-Bopp' : "on Halley's Comet");
  if (p.sys) out.push(`at ${p.sys}`);
  if (p.at && view === 'neighbours') out.push(`from ${p.at}`);
  if (p.w) out.push(`on ${p.w === 'moon' ? 'the Moon' : p.w[0].toUpperCase() + p.w.slice(1)}`);
  return out.join(' ');
}
const BADGE_SAY = { accurate: 'accurate, from real measurements', estimate: 'an estimate', simulation: 'a simulation or illustration; say so' };

function createSkyLab({ bus, wallpaperClients = () => null, viewState = null, fetcher = null, getConfig = () => ({}), resolvePlace = null, say = null, canSpeak = () => true,
  now = Date.now, sleep = ms => new Promise(r => setTimeout(r, ms)), setTimer = setInterval, clearTimer = clearInterval, random = Math.random } = {}) {
  let seq = 0;
  const newId = () => `sl${(++seq).toString(36)}${Math.floor(random() * 46656).toString(36)}`;
  const read = () => { try { return viewState ? viewState.current() : null; } catch { return null; } };
  const screen = () => { const v = read(); return v && v.skylab !== undefined ? v.skylab : undefined; };   // undefined: no fresh state, or a wallpaper that does not report Sky Lab
  const offline = () => { const n = wallpaperClients(); return n === 0 || (n == null && !bus); };
  let lastCmdAt = -Infinity;

  // emit and wait for the wallpaper to show it: check(skylab block, id) → true when done
  async function send(ev, check, waitMs, signal) {
    const id = newId(), before = read(), since = before && Number.isFinite(before.at) ? before.at : -Infinity;
    bus?.emit('globe', { op: 'skylab', id, ...ev });
    lastCmdAt = now();
    if (!viewState) return { seen: false };
    for (let waited = 0; ; waited += POLL_MS) {
      const v = read();
      if (v && v.at > since && v.skylab !== undefined) {
        const k = v.skylab;
        if (check(k, id)) return { seen: true, sk: k };
        if (k && k.ack && k.ack.id === id && !k.ack.ok) return { seen: true, refused: true, sk: k };
      }
      if (waited >= waitMs || signal?.aborted) return { seen: false };
      await sleep(POLL_MS);
    }
  }
  const acked = (k, id) => !!(k && k.ack && k.ack.id === id && k.ack.ok);

  // ---- narrator: while Sky Lab is open, a new stop on a playing tour gets its line spoken ----
  let narr = null;
  function narrate(on, startStop = null) {
    if (!on) { if (narr) { clearTimer(narr.timer); narr = null; } return; }
    if (!say) return;
    if (narr) { narr.stop = startStop; return; }
    narr = { stop: startStop, missing: 0, timer: setTimer(tick, NARRATE_MS) };
  }
  function tick() {
    const k = screen();
    if (k === null || (k && !k.view)) return narrate(false);
    if (!k) { if (++narr.missing > 60) narrate(false); return; }   // a minute with no state: the wallpaper is gone
    narr.missing = 0;
    if (k.stop === narr.stop) return;
    narr.stop = k.stop;
    if (!k.playing || now() - lastCmdAt < QUIET_AFTER_CMD_MS) return;
    const line = SL.lineFor(k.view, k.stop, k.read || {});
    if (line && canSpeak()) { try { Promise.resolve(say(line)).catch(() => {}); } catch { /* speech is best effort */ } }
  }

  // ---- one command on the open view ----
  async function steer(st, sk, signal) {
    if (st.describe) return { ok: true, text: SL.describe(sk) };
    if (st.close) {
      if (offline()) return { ok: false, text: 'The wallpaper is not connected, so nothing changed.' };
      const r = await send({ close: true }, k => k === null, CMD_WAIT_MS, signal);
      if (r.seen) narrate(false);
      return r.seen ? { ok: true, text: 'Sky Lab is closed.' } : { ok: false, text: "I asked Sky Lab to close, but I can't see that it did." };
    }
    if (offline()) return { ok: false, text: 'The wallpaper is not connected, so nothing changed.' };
    const r = await send({ cmd: st.cmd }, acked, CMD_WAIT_MS, signal);
    if (r.refused) return { ok: false, text: `That doesn't work in ${SL.titleOf(sk.view)}.` };
    if (!r.seen) return { ok: false, text: "I sent that to Sky Lab, but I can't see that it happened." };
    if (r.sk && r.sk.stop) narrate(true, r.sk.stop);
    return { ok: true, text: SL.didLine(st.cmd, r.sk) };
  }

  // where an impact lands: geocoded name → km and bearing from home
  async function placeParams(place) {
    if (place.home) return { km: 1, brg: 0, label: 'home' };
    const cfg = getConfig() || {}, home = cfg.location;
    if (!home || !Number.isFinite(home.lat) || !Number.isFinite(home.lon) || !resolvePlace || !fetcher) return { error: 'I need your home location set to aim it at a place.' };
    let p;
    try { p = await resolvePlace(fetcher, place.name, cfg); } catch { return { error: `I couldn't look up where ${place.name} is.` }; }
    if (p && p.candidates) return { error: `Which ${place.name}: ${p.candidates.slice(0, 4).join('; ')}?` };
    if (!p || !Number.isFinite(p.lat) || !Number.isFinite(p.lon)) return { error: `I couldn't find ${place.name}.` };
    const { km, brg } = distBearing(home, p);
    return { km: Math.max(1, Math.min(19000, Math.round(km))), brg: Math.round(brg), label: p.name || place.name };
  }

  // ---- opening a view ----
  async function open(o, facts, label, signal) {
    const params = { ...o.params };
    let place = null;
    if (o.place) {
      const pp = await placeParams(o.place);
      if (pp.error) return { ok: false, text: pp.error };
      params.km = pp.km; if (!o.place.home) params.brg = pp.brg;
      place = { home: !!o.place.home, label: pp.label };
    }
    const title = SL.titleOf(o.view), set = settingsWords(o.view, params, place);
    if (offline()) return { ok: false, text: `The wallpaper is not connected to me right now, so Sky Lab did NOT open. It would have shown ${title}.` };
    const r = await send({ view: o.view, params }, (k, id) => !!(k && k.view === o.view && acked(k, id)), OPEN_WAIT_MS, signal);
    if (!r.seen || r.refused) return { ok: false, text: `I asked the wallpaper to open ${title}${set ? ' ' + set : ''}, but I can't see that it opened. Do not say it is showing.` };
    narrate(true, r.sk.stop || null);
    const honesty = r.sk.badge ? BADGE_SAY[r.sk.badge] : label;
    const first = r.sk.stop ? SL.lineFor(o.view, r.sk.stop, r.sk.read || {}) : null;
    return { ok: true, text: `Sky Lab is showing ${title}${set ? ' ' + set : ''}${honesty ? ` (${honesty})` : ''}.${first ? ' ' + first : ''}${facts && facts.length ? ' Facts: ' + facts.join(' ') : ''}${narr ? ' I will narrate as it moves; "pause", "faster", "next stop" or "what am I looking at" steer it.' : ''}` };
  }

  // the facts a tour stop has for this view, if any (tours.js)
  const factsFor = (view, params) => { const s = tours.STOPS.find(x => x.view === view && (!x.params || Object.entries(x.params).every(([k, v]) => params[k] === v))); return s ? { facts: s.facts, label: s.label } : { facts: [], label: null }; };

  async function run(args = {}, ctx = {}) {
    const text = String(args.request ?? args.destination ?? '').trim(), action = args.action;
    const sk = screen();
    if (action === 'close') return (await steer({ close: true }, sk, ctx.signal)).text;
    if (action === 'describe') return sk && sk.view ? SL.describe(sk) : sk === undefined ? "I can't see what the wallpaper shows right now." : 'Sky Lab is not open.';
    // a command for what is open ("pause", "next stop", "go closer", "show the veil")
    const st = sk && sk.view ? SL.steerOf(text, sk) : null;
    if (st) return (await steer(st, sk, ctx.signal)).text;
    // a view with settings from the words
    const o = SL.openOf(text);
    if (o) { const f = factsFor(o.view, o.params); return (await open(o, f.facts, f.label, ctx.signal)).text; }
    // a surprise, or a named tour stop
    const s = tours.pick(text);
    if (!s) return `There is no Sky Lab view for "${text.slice(0, 60)}". Views: the sky in any year, Betelgeuse supernova, comets, Orion Nebula, impacts, black hole, rewind to the Big Bang, Andromeda collision, exoplanets, other worlds, spacecraft.`;
    return (await open({ view: s.view, params: s.params || {} }, s.facts, s.label, ctx.signal)).text;
  }

  // fast path: only while Sky Lab is open and the words are a command for it
  async function handle(text, o = {}) {
    const sk = screen();
    if (!sk || !sk.view) return null;
    const st = SL.steerOf(text, sk);
    if (!st) return null;
    const r = await steer(st, sk, o.signal);
    return { reply: r.text, record: r.text, tool: 'sky_lab', ok: r.ok };
  }

  const tool = {
    name: 'sky_lab',
    aliases: ['sky_tour', 'skylab', 'open_sky_lab'],
    effect: 'read', volatile: true, untrusted: false, timeoutMs: 20000,   // opens and steers a view, changes no data; trusted: its confirmation comes from the wallpaper's own ack
    examples: ['show me the sky in 10,000 BC', 'Betelgeuse on day 300', 'drop a 1 km rock on Dallas', 'take me somewhere amazing', 'fly me through the Orion Nebula', 'ride Halley\'s comet', 'next stop', 'what am I looking at', 'close sky lab'],
    hint: 'sky_lab: opens or steers the big Sky Lab space views on the wallpaper; pass the user\'s own words as request (e.g. "the sky in 10,000 BC", "drop a 1 km rock on Dallas", "next stop").',
    description: 'Sky Lab on the desktop wallpaper: the sky in any year, Betelgeuse exploding, comets, Orion Nebula, asteroid impacts, a black hole, the rewind to the Big Bang, Andromeda, exoplanets, standing on Mars and more. Pass the user\'s request in their words; also steers an open view and says what is on screen.',
    params: { type: 'object', properties: {
      request: { type: 'string', description: "The user's words: what to show or do." },
      action: { type: 'string', enum: ['go', 'describe', 'close'], description: 'go (default), describe what is on screen, or close.' },
    }, additionalProperties: false },
    run,
  };
  return { tool, handle, run, narrate, screen };
}

module.exports = { createSkyLab, distBearing, settingsWords };
