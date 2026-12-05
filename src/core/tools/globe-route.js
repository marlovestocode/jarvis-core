// Directions and tours on the globe (plan 23 Task 5): globe_route { from, to, mode?, fly? } and globe_tour { name }.
// Spec: jarvis-desktop docs/superpowers/specs/2026-12-01-directions-tours-design.md "The core tools"; the events: docs/jarvis-core-globe-link-routes.md (draw, tour, the view state's tour field).
// createGlobeTools (tools/globe.js) returns these after the drawing tools; the MCP surface does not list them.
//
// Rules this file keeps:
//   - HOME NEVER LEAVES THE PC. A home word at either end of a route is refused with one fixed line, before the claim guard, before any geocoder call and before any bridge call.
//     There is no prompt and no stored permission. Home words: area.js isHomeWord, "my place", "my house", "my home", and the configured city.
//   - both ends are the user's words resolved by the one geocoder call globe_focus makes; the route comes from the local routes bridge (127.0.0.1:47817) with coordinates rounded to 0.0001 degree.
//   - both tools are TRUSTED (untrusted: false): a result is a fixed sentence, the user's own words (cut with area.js `clean`), a distance and a time. Never a coordinate, never router or geocoder text.
//   - nothing is claimed that the wallpaper did not report: route confirms by `drawn` holding "route", a tour by the view state's `tour` field, both within 3 s and from a state newer than the op.
//   - the spoken time is always "without traffic".
const { findOnGlobe: findOnGlobeDefault } = require('../knowledge/globe');
const { clean, isHomeWord } = require('../globe/area');
const { fmtDistance } = require('../globe/geo');

const WAIT_MS = 3000;
const POLL_MS = 100;
const MODES = ['drive', 'walk', 'bike'];
const NOT_DRAWN = 'The wallpaper is not connected to me right now, so nothing was drawn. Tell the user plainly.';
const NOT_STARTED = 'The wallpaper is not connected to me right now, so nothing was started. Tell the user plainly.';
const HOME_LINE = "I don't send your home location to a routing server. Name a place instead.";
const OFF_LINE = 'Could not look up that place: online lookups are off.';
const GEOCODER_DOWN = 'Could not look up that place right now.';
const AMBIGUOUS = "That could be more than one place. Ask the user to say the country or state too, like 'Paris, France'.";
const NOT_A_POINT = 'Could not route to that; name a city or a landmark.';
const UNREACHABLE = "I couldn't reach the routing service. Try again in a minute.";
const NOT_RUNNING = "The route service on this PC isn't running.";
const BUSY = "I've asked the routing service a lot lately. Try again in a bit.";
const UNSEEN = "I sent the route, but I can't see from here that it was drawn.";

// the tour names the user can say -> the wallpaper's ids (pinned against the wallpaper's Tours.TOURS by a test)
const TOUR_IDS = { 'orbital watch': 'orbital-watch', 'night lights': 'night-lights', 'storm tour': 'storm-tour', 'home sweep': 'home-sweep', 'solar system': 'solar-system' };
const SPOKEN = { 'orbital watch': 'the orbital watch', 'night lights': 'the night lights tour', 'storm tour': 'the storm tour', 'home sweep': 'the home sweep', 'solar system': 'the solar system tour' };
const TOUR_LIST = 'I know these tours: the orbital watch, night lights, the storm tour, the home sweep and the solar system.';
const NOUN = { drive: 'drive', walk: 'walk', bike: 'bike ride' };
const NO_ROUTE = { drive: 'There is no road route between those places.', walk: 'There is no walking route between those places.', bike: 'There is no cycling route between those places.' };
const TOO_FAR = { drive: 'That is too far to drive (over 4,000 kilometres). Try a shorter leg.', walk: 'That is too far to walk (over 200 kilometres). Try a shorter leg.', bike: 'That is too far to cycle (over 1,500 kilometres). Try a shorter leg.' };

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const finite = v => typeof v === 'number' && Number.isFinite(v);
const has = v => v !== undefined && v !== null;
const r4 = v => Math.round(v * 1e4) / 1e4 + 0;
const keyName = k => String(k).replace(/[^A-Za-z0-9_]/g, '').slice(0, 30) || 'that key';
const norm = s => String(s == null ? '' : s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const flag = v => (typeof v === 'string' ? ({ true: true, false: false })[v.trim().toLowerCase()] : v);
const duration = min => {
  if (min < 60) return `${min} minute${min === 1 ? '' : 's'}`;
  const h = Math.floor(min / 60), m = min % 60;
  return `${h} hour${h === 1 ? '' : 's'}${m ? ` ${m} minute${m === 1 ? '' : 's'}` : ''}`;
};
const words = km => fmtDistance(km, false) + ' (' + fmtDistance(km, true).replace(/ mi$/, ' miles') + ')';

function createRouteTools({ fetcher, getConfig, bus, wallpaperClients = () => null, viewState = null, localBridges, now = Date.now, sleep = ms => new Promise(r => setTimeout(r, ms)), findOnGlobe = findOnGlobeDefault } = {}) {
  const cfg = () => { try { return (getConfig && getConfig()) || {}; } catch { return {}; } };
  const online = () => cfg().online?.enabled !== false;
  const disconnected = () => wallpaperClients() === 0;
  // home words: the shared list, the household's own ways of saying it, and the configured city ("Abilene, TX" and "Abilene")
  const homeWord = raw => {
    if (isHomeWord(raw)) return true;
    const n = norm(raw);
    if (/^my (place|house|home|apartment|flat|neighbou?rhood|town|city)$/.test(n)) return true;
    const city = norm(cfg().location?.city), first = norm(String(cfg().location?.city || '').split(',')[0]);
    return !!n && (n === city || n === first);
  };

  const read = () => { try { return viewState ? viewState.current() : null; } catch { return null; } };
  const snapshot = () => { const v = read(); return { at: isObj(v) && finite(v.at) ? v.at : -Infinity }; };
  // a state counts only when it is newer than the one before the op and `seen(state)` is true
  async function confirm(snap, seen, signal) {
    for (let waited = 0; ; waited += POLL_MS) {
      const v = read();
      if (isObj(v) && finite(v.at) && v.at > snap.at) { let ok = false; try { ok = seen(v); } catch { ok = false; } if (ok) return true; }
      if (waited >= WAIT_MS || signal?.aborted) return false;
      await sleep(POLL_MS);
    }
  }

  async function pointOf(raw, said) {
    if (!online()) return { error: OFF_LINE };
    let g;
    try { g = await findOnGlobe(fetcher, raw); } catch { return { error: GEOCODER_DOWN }; }
    if (g && g.target) return { error: NOT_A_POINT };
    if (!g || g.candidates) return g && g.candidates && g.candidates.length ? { error: AMBIGUOUS } : { error: `Could not find a place called "${said}".` };
    if (!finite(g.lat) || !finite(g.lon)) return { error: `Could not find a place called "${said}".` };
    return { lat: r4(g.lat), lon: r4(g.lon), said };        // the geocoder's name is dropped: only the user's words go on
  }

  // ---- globe_route { from, to, mode?, fly? } ----
  async function route(rawArgs, ctx) {
    const args = isObj(rawArgs) ? rawArgs : {};
    for (const k of Object.keys(args)) if (!['from', 'to', 'mode', 'fly'].includes(k)) return `Could not draw a route: ${keyName(k)} is not something I can use here.`;
    // an end that is empty or missing is home too; a non-string end is a plain error
    const ends = [];
    for (const [name, v] of [['from', args.from], ['to', args.to]]) {
      if (!has(v) || (typeof v === 'string' && !v.trim())) { ends.push({ home: true }); continue; }
      if (typeof v !== 'string') return `Could not draw a route: say where ${name === 'from' ? 'from' : 'to'}.`;
      ends.push({ home: homeWord(v), raw: v.trim(), said: clean(v) });
    }
    if (ends.some(e => e.home)) return HOME_LINE;            // before everything else: no lookup, no bridge call, no event
    if (!ends.every(e => e.said)) return 'Could not draw a route: say where from and where to.';
    const modeIn = typeof args.mode === 'string' ? args.mode.trim().toLowerCase() : '';
    const mode = MODES.includes(modeIn) ? modeIn : 'drive';
    const fly = flag(args.fly);
    if (has(args.fly) && typeof fly !== 'boolean') return 'Could not draw a route: fly must be true or false.';
    if (disconnected()) return NOT_DRAWN;                    // before any lookup
    const a = await pointOf(ends[0].raw, ends[0].said); if (a.error) return a.error;
    const b = await pointOf(ends[1].raw, ends[1].said); if (b.error) return b.error;
    if (a.lat === b.lat && a.lon === b.lon) return 'Those are the same place.';
    let res;
    try { res = await localBridges.get('routes', '/routes/route', { mode, from: `${a.lat},${a.lon}`, to: `${b.lat},${b.lon}` }); } catch { res = { ok: false, reason: 'failed' }; }
    if (!isObj(res) || !res.ok) return res && res.reason === 'not running' ? NOT_RUNNING : res && res.reason === 'online lookups are off' ? OFF_LINE : UNREACHABLE;
    const body = res.body;
    if (!isObj(body)) return UNREACHABLE;
    if (body.ok === false) {
      switch (body.reason) {
        case 'no_route': return NO_ROUTE[mode];
        case 'too_far': return TOO_FAR[mode];
        case 'same_place': return 'Those are the same place.';
        case 'busy': return BUSY;
        default: return UNREACHABLE;
      }
    }
    const pts = body.pts;
    if (body.ok !== true || !Number.isInteger(body.km) || body.km < 1 || !Number.isInteger(body.min) || body.min < 1 || !Array.isArray(pts) || pts.length < 2 || !pts.every(p => Array.isArray(p) && p.length === 2 && finite(p[0]) && finite(p[1]))) return UNREACHABLE;
    const snap = snapshot();
    bus?.emit('globe', { op: 'draw', shape: 'line', id: 'route', pts, mode, min: body.min, km: body.km });
    const seen = await confirm(snap, v => Array.isArray(v.drawn) && v.drawn.includes('route'), ctx?.signal);
    if (!seen) return UNSEEN;
    let out = `Drew the ${NOUN[mode]} from ${ends[0].said} to ${ends[1].said}: ${words(body.km)}, about ${duration(body.min)} without traffic.`;
    if (fly === true) { bus?.emit('globe', { op: 'tour', id: 'fly-route' }); out += ' Flying along it now.'; }
    return out;
  }

  // ---- globe_tour { name } ----
  async function tour(rawArgs, ctx) {
    const args = isObj(rawArgs) ? rawArgs : {};
    for (const k of Object.keys(args)) if (k !== 'name') return TOUR_LIST;
    const name = typeof args.name === 'string' ? norm(args.name).replace(/^the /, '') : '';
    const known = Object.hasOwn(TOUR_IDS, name) ? name : name === 'route' || name === 'fly route' || name === 'fly the route' ? 'route' : name === 'stop' || name === 'stop the tour' ? 'stop' : null;
    if (!known) return TOUR_LIST;
    if (disconnected()) return NOT_STARTED;
    const v0 = read();
    if (known === 'route') {
      if (!(isObj(v0) && Array.isArray(v0.drawn) && v0.drawn.includes('route'))) return 'There is no route on the map. Ask for one first.';
      bus?.emit('globe', { op: 'tour', id: 'fly-route' });
      return 'Flying along the route.';        // fly-route is the marks fly-along: the page does not report it in `tour` until it moves, so this is said as an ask, not a claim
    }
    if (known === 'stop') {
      if (isObj(v0) && v0.tour === null) return 'No tour is running.';
      const snap = snapshot();
      bus?.emit('globe', { op: 'tour', id: 'stop' });
      return (await confirm(snap, v => v.tour === null, ctx?.signal)) ? 'Stopped the tour.' : "I asked the tour to stop, but I can't see from here that it did.";
    }
    const id = TOUR_IDS[known];
    const snap = snapshot();
    bus?.emit('globe', { op: 'tour', id });
    return (await confirm(snap, v => v.tour === id, ctx?.signal)) ? `Started ${SPOKEN[known]}.` : `I asked for ${SPOKEN[known]}, but I can't see from here that it started.`;
  }

  const base = { effect: 'read', volatile: true, untrusted: false, timeoutMs: 15000 };
  const s = d => ({ type: 'string', description: d });
  return [
    {
      ...base, name: 'globe_route',
      examples: ['show me the drive from Austin to Dallas', 'directions from Waco to Fort Worth', 'how do I get from Rome to Florence', 'show the walk from the station to the museum', 'bike route from Boulder to Denver', 'show the drive from Austin to Dallas and fly it'],
      hint: "globe_route: 'show me the drive from Austin to Dallas', 'directions from Waco to Fort Worth', 'walk from the station to the museum' (draws it on the globe, says km and time); never from or to home; use it, never lookup_knowledge",
      description: 'Draw a route between two named places on the globe, with its distance and time. mode: drive (default), walk or bike. fly also flies along it. Never to or from home: refused.',
      params: { type: 'object', properties: { from: s('city or landmark'), to: s('city or landmark'), mode: { type: 'string', enum: MODES, description: 'default drive' }, fly: { type: 'boolean', description: 'fly along it' } }, required: ['from', 'to'], additionalProperties: false },
      run: (a, c) => route(a, c),
    },
    {
      ...base, name: 'globe_tour',
      examples: ['play the orbital watch', 'give me a storm tour', 'solar system tour', 'home sweep', 'fly the route', 'stop the tour'],
      hint: "globe_tour: 'play the orbital watch', 'night lights tour', 'storm tour', 'home sweep', 'solar system tour', 'fly the route', 'stop the tour' (camera tours of the globe); use it, never lookup_knowledge",
      description: 'Start or stop a camera tour of the globe. name: orbital watch, night lights, storm tour, home sweep, solar system, route (fly along the route), stop.',
      params: { type: 'object', properties: { name: s('the tour, or stop') }, required: ['name'], additionalProperties: false },
      run: (a, c) => tour(a, c),
    },
  ];
}

module.exports = { createRouteTools, TOUR_IDS, HOME_LINE };
