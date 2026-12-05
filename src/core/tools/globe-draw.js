// Drawing on the globe (plan 21, map-drawing spec "Resolving and drawing: the core tools"): globe_outline, globe_distance, globe_pin, globe_circle, globe_clear.
// Spec: jarvis-desktop docs/superpowers/specs/2026-12-01-map-drawing-design.md; the events: docs/jarvis-core-globe-link-routes.md §3 (draw, clear) and §2 (drawn).
// createGlobeTools (tools/globe.js) returns these after its own tools, so the globe group loads them; the MCP surface (src/mcp/surface.js) does not list them.
//
// Rules this file keeps:
//   - all five are TRUSTED (untrusted: false): a result holds no outside text. A place is named by the words the user said (cut with area.js `clean`) or by a name from the vendored outline
//     table, never by anything the geocoder returned; an ambiguous geocoder name gets one fixed line with no candidate labels. So "I dropped a pin" can be backed by the result.
//   - a result never holds a coordinate. Home is "home". Pins, circle points and arc ends are numbers inside the `draw` event only, rounded to 0.01 degree (the page keeps the same).
//   - nothing is claimed that the wallpaper did not report: each tool emits its op, then waits up to 3 s for a view state NEWER than the one before the op whose `drawn` shows it.
//     No state, an older wallpaper (no `drawn`) or a timeout says "I asked ... but I can't confirm that it did".
//   - the claim guard (link spec §4): wallpaperClients() === 0 says nothing was drawn and sends nothing. The point tools check it BEFORE the geocoder, so a closed wallpaper costs no lookup.
//   - an outline is a region id (area.js regionIdOf), never points: the page has the geometry. A place the table does not have (a city, a county, a lake) is not outlined: a circle is offered.
//   - the lookups made are the one geocoder call globe_focus makes (findOnGlobe, only the words the user said); outline and clear make none, so they work with online lookups off.
const { findOnGlobe: findOnGlobeDefault } = require('../knowledge/globe');
const { lookupOutline, regionIdOf, outlineName, clean, isHomeWord } = require('../globe/area');
const { haversineKm, kmToMi, fmtDistance, circlePoints, arcPoints } = require('../globe/geo');

const MIN_CIRCLE_KM = 1;
const MAX_CIRCLE_KM = 5000;
const SAME_PLACE_KM = 1;
const MAX_MARKS = 20;
const WAIT_MS = 3000;
const POLL_MS = 100;

const NOT_DRAWN = 'The wallpaper is not connected to me right now, so nothing was drawn. Tell the user plainly.';
const NOT_CLEARED = 'The wallpaper is not connected to me right now, so nothing was cleared. Tell the user plainly.';
const OFF_LINE = 'Could not look up that place: online lookups are off.';
const GEOCODER_DOWN = 'Could not look up that place right now.';
const AMBIGUOUS = "That could be more than one place. Ask the user to say the country or state too, like 'Paris, France'.";
const NOT_A_POINT = 'Could not measure to that; name a city or a landmark.';
const SAME_PLACE = 'Those are the same place.';
const CANT_OUTLINE = (said) => `Could not outline ${said}: I only have outlines for countries, US states and provinces, and seas. I can draw a circle around it instead; tell me how big.`;
const REMOVED_OLDEST = ` The map holds ${MAX_MARKS} marks, so I removed the oldest one.`;
const FILTER_UNSEEN = " I can't see from here whether the plane filter and tracking cleared.";

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const finite = v => typeof v === 'number' && Number.isFinite(v);
const has = v => v !== undefined && v !== null;
const round2 = v => Math.round(v * 100) / 100 + 0;       // 0.01 degree, and never -0
const pt = (lat, lon) => [round2(lat), round2(lon)];
const keyName = k => String(k).replace(/[^A-Za-z0-9_]/g, '').slice(0, 30) || 'that key';
const sameList = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]);
const words = km => fmtDistance(km, false) + ' (' + fmtDistance(km, true).replace(/ mi$/, ' miles') + ')';          // "344 km (213 miles)": both units, the tag's rounding
const flag = v => (typeof v === 'string' ? ({ true: true, false: false })[v.trim().toLowerCase()] : v);

function createDrawTools({ fetcher, getConfig, bus, wallpaperClients = () => null, viewState = null, now = Date.now, sleep = ms => new Promise(r => setTimeout(r, ms)), findOnGlobe = findOnGlobeDefault } = {}) {
  const cfg = () => { try { return (getConfig && getConfig()) || {}; } catch { return {}; } };
  const online = () => cfg().online?.enabled !== false;
  const homePoint = () => { const l = cfg().location; return finite(l?.lat) && finite(l?.lon) ? { lat: l.lat, lon: l.lon } : null; };
  const disconnected = () => wallpaperClients() === 0;
  let counter = 0;
  // a kind letter, the time in base 36 and one counter character: a core restart never reuses an id the page still holds, and an id never holds a coordinate
  const newId = kind => `${kind}-${Math.floor(now()).toString(36)}${(counter++ % 36).toString(36)}`;

  const read = () => { try { return viewState ? viewState.current() : null; } catch { return null; } };
  const snapshot = () => { const v = read(); return { at: isObj(v) && finite(v.at) ? v.at : -Infinity, drawn: isObj(v) && Array.isArray(v.drawn) ? v.drawn : null }; };
  // a state counts only when it is newer than the snapshot (or the same instant with a different list), reports `drawn`, and `seen(drawn)` is true
  async function confirm(snap, seen, signal) {
    for (let waited = 0; ; waited += POLL_MS) {
      const v = read();
      if (isObj(v) && finite(v.at) && Array.isArray(v.drawn) && (v.at > snap.at || (v.at === snap.at && !sameList(v.drawn, snap.drawn)))) {
        let ok = false;
        try { ok = seen(v.drawn); } catch { ok = false; }
        if (ok) return true;
      }
      if (waited >= WAIT_MS || signal?.aborted) return false;
      await sleep(POLL_MS);
    }
  }
  // after a confirmed draw: the page dropped the oldest mark to make room (the snapshot held 20 and its first id is gone)
  const droppedOldest = (snap, drawn) => snap.drawn && snap.drawn.length >= MAX_MARKS && !drawn.includes(snap.drawn[0]);

  // the arguments: only the listed keys, nothing is ignored
  function onlyKeys(rawArgs, allowed, verb) {
    const args = isObj(rawArgs) ? rawArgs : {};
    for (const k of Object.keys(args)) if (!allowed.includes(k)) return { error: `Could not ${verb}: ${keyName(k)} is not something I can use here.` };
    return { args };
  }
  const text = (v, verb, need) => (typeof v === 'string' && clean(v) ? { said: clean(v), raw: v.trim() } : { error: `Could not ${verb}: ${need}` });

  // one end of a line, a pin or a circle centre -> { lat, lon, home, said } | { error }.
  // A home word is home (never a lookup); anything else is the one geocoder call, with only the words the user said.
  async function pointOf(raw, said, verb) {
    if (isHomeWord(raw)) {
      const h = homePoint();
      return h ? { lat: h.lat, lon: h.lon, home: true, said: 'home' } : { error: `Could not ${verb}: I don't have your home location.` };
    }
    if (!online()) return { error: OFF_LINE };
    let g;
    try { g = await findOnGlobe(fetcher, raw); } catch { return { error: GEOCODER_DOWN }; }
    if (g && g.target) return { error: NOT_A_POINT };
    if (!g || g.candidates) return g && g.candidates && g.candidates.length ? { error: AMBIGUOUS } : { error: `Could not find a place called "${said}".` };
    if (!finite(g.lat) || !finite(g.lon)) return { error: `Could not find a place called "${said}".` };
    return { lat: g.lat, lon: g.lon, home: false, said };       // the geocoder's name is dropped here: only the user's words go on
  }

  // ---- globe_outline { place } ----
  async function outline(rawArgs, ctx) {
    const k = onlyKeys(rawArgs, ['place'], 'outline'); if (k.error) return k.error;
    const p = text(k.args.place, 'outline', 'say a country, a US state or a sea.'); if (p.error) return p.error;
    const found = lookupOutline(p.raw);
    if (!found) return CANT_OUTLINE(p.said);
    if (found.candidates) return `That could be more than one place: ${found.candidates.map(c => c.label).join('; ')}. Ask the user which one, or to say the country or state too.`;   // the table's own labels, not a service's words
    const id = regionIdOf(found.area);
    if (!id) return `Could not outline ${p.said}.`;
    if (disconnected()) return NOT_DRAWN;
    const name = outlineName(found.area);
    const snap = snapshot();
    bus?.emit('globe', { op: 'draw', shape: 'region', id, region: id });
    let seenDrawn = null;
    const ok = await confirm(snap, d => { const s = d.includes(id); if (s) seenDrawn = d; return s; }, ctx?.signal);
    if (!ok) return `I asked the globe to outline ${name}, but I can't confirm that it did (the wallpaper may be an old version or not showing the Earth).`;
    return `Outlined ${name} on the globe.${droppedOldest(snap, seenDrawn) ? REMOVED_OLDEST : ''}`;
  }

  // the answer of a point-or-shape draw: the sentence is true whatever the page did (a distance is arithmetic); the page's part is only said when seen
  async function drawAndSay(op, id, sentence, unsure, ctx) {
    const snap = snapshot();
    bus?.emit('globe', op);
    let seenDrawn = null;
    const ok = await confirm(snap, d => { const s = d.includes(id); if (s) seenDrawn = d; return s; }, ctx?.signal);
    if (!ok) return unsure(sentence);
    return `${sentence}${droppedOldest(snap, seenDrawn) ? REMOVED_OLDEST : ''}`;
  }

  // ---- globe_distance { to, from? } ----
  async function distance(rawArgs, ctx) {
    const k = onlyKeys(rawArgs, ['to', 'from'], 'measure'); if (k.error) return k.error;
    const to = text(k.args.to, 'measure', 'say where to.'); if (to.error) return to.error;
    let from = { said: 'home', raw: 'home' };
    if (has(k.args.from)) { from = text(k.args.from, 'measure', 'say where from.'); if (from.error) return from.error; }
    if (disconnected()) return NOT_DRAWN;                                         // before any lookup
    const a = await pointOf(from.raw, from.said, 'measure'); if (a.error) return a.error;
    const b = await pointOf(to.raw, to.said, 'measure'); if (b.error) return b.error;
    const km = haversineKm(a.lat, a.lon, b.lat, b.lon);
    if (km < SAME_PLACE_KM) return SAME_PLACE;
    const id = newId('l');
    const pts = arcPoints(pt(a.lat, a.lon), pt(b.lat, b.lon)).map(p => pt(p[0], p[1]));
    const cap = s => s[0].toUpperCase() + s.slice(1);
    const sentence = `${cap(a.said)} to ${b.said} is ${words(km)} in a straight line over the surface.`;
    return drawAndSay({ op: 'draw', shape: 'line', id, pts }, id, sentence, s => `${s} I asked the globe to draw it, but I can't confirm that it did (the wallpaper may be an old version or not showing the Earth).`, ctx);
  }

  // ---- globe_pin { place } ----
  async function pin(rawArgs, ctx) {
    const k = onlyKeys(rawArgs, ['place'], 'pin'); if (k.error) return k.error;
    const p = text(k.args.place, 'pin', 'say where to put it.'); if (p.error) return p.error;
    if (disconnected()) return NOT_DRAWN;
    const a = await pointOf(p.raw, p.said, 'pin'); if (a.error) return a.error;
    const id = newId('p');
    return drawAndSay({ op: 'draw', shape: 'pin', id, pts: [pt(a.lat, a.lon)] }, id, a.home ? 'Pinned home.' : `Pinned ${a.said}.`,
      s => `I asked the globe to drop the pin, but I can't confirm that it did (the wallpaper may be an old version or not showing the Earth).`, ctx);
  }

  // ---- globe_circle { place?, near_me?, radius_km?, radius_mi? } ----
  async function circle(rawArgs, ctx) {
    const k = onlyKeys(rawArgs, ['place', 'near_me', 'radius_km', 'radius_mi'], 'draw a circle'); if (k.error) return k.error;
    const args = k.args;
    if (has(args.radius_km) && has(args.radius_mi)) return 'Could not draw a circle: give the radius in kilometres or in miles, not both.';
    if (!has(args.radius_km) && !has(args.radius_mi)) return 'Could not draw a circle: say how big (a radius in kilometres or miles).';
    const given = has(args.radius_km) ? args.radius_km : args.radius_mi;
    const r = typeof given === 'string' && given.trim() !== '' ? Number(given) : given;
    if (!finite(r)) return 'Could not draw a circle: the radius must be a number.';
    const useMiles = !has(args.radius_km);
    const km = useMiles ? r / kmToMi(1) : r;
    if (km < MIN_CIRCLE_KM || km > MAX_CIRCLE_KM) return `Could not draw that: a circle must be between ${MIN_CIRCLE_KM} and ${MAX_CIRCLE_KM.toLocaleString('en-US')} kilometres across its radius.`;
    const near = flag(args.near_me);
    if (has(args.near_me) && typeof near !== 'boolean') return 'Could not draw a circle: near_me must be true or false.';
    const placeGiven = has(args.place) && !(typeof args.place === 'string' && !args.place.trim());
    let centre;                                                                    // { raw, said }
    if (placeGiven) {
      const p = text(args.place, 'draw a circle', 'say where to centre it.'); if (p.error) return p.error;
      if (near === true && !isHomeWord(p.raw)) return 'Could not draw a circle: give a place or near me, not both.';
      centre = p;
    } else centre = { raw: 'home', said: 'home' };                                  // near me, or nothing: around home
    if (disconnected()) return NOT_DRAWN;
    const c = await pointOf(centre.raw, centre.said, 'draw a circle'); if (c.error) return c.error;
    const id = newId('r');
    const pts = circlePoints(c.lat, c.lon, km).map(p => pt(p[0], p[1]));
    const size = useMiles ? `${fmtDistance(km, true).replace(/ mi$/, ' miles')} (${fmtDistance(km, false)})` : words(km);
    return drawAndSay({ op: 'draw', shape: 'ring', id, pts }, id, `Drew a circle of radius ${size} around ${c.home ? 'home' : c.said}.`,
      s => `I asked the globe to draw a circle of radius ${size} around ${c.home ? 'home' : c.said}, but I can't confirm that it did (the wallpaper may be an old version or not showing the Earth).`, ctx);
  }

  // ---- globe_clear { last?, everything? } ----
  async function clear(rawArgs, ctx) {
    const k = onlyKeys(rawArgs, ['last', 'everything'], 'clear'); if (k.error) return k.error;
    const one = name => { const b = flag(k.args[name]); return has(k.args[name]) && typeof b !== 'boolean' ? { error: `Could not clear: ${name} must be true or false.` } : { value: b === true }; };
    const last = one('last'); if (last.error) return last.error;
    const every = one('everything'); if (every.error) return every.error;
    if (last.value && every.value) return 'Could not apply that: say clear the map, remove the last one, or clear everything.';
    if (disconnected()) return NOT_CLEARED;
    const snap = snapshot();
    const empty = snap.drawn !== null && snap.drawn.length === 0;
    const unsure = what => `I asked the globe to ${what}, but I can't confirm that it did (the wallpaper may be an old version).`;
    if (last.value) {
      if (!snap.drawn) return "Could not remove the last one: I can't see what is on the globe right now.";
      if (empty) return 'The map has nothing on it.';
      const id = snap.drawn[snap.drawn.length - 1];
      bus?.emit('globe', { op: 'clear', id });
      return (await confirm(snap, d => !d.includes(id), ctx?.signal)) ? 'Removed the last mark.' : unsure('remove the last mark');
    }
    if (every.value) {                                                              // a bare clear also resets the plane filter and tracking, so it is sent even with nothing drawn
      bus?.emit('globe', { op: 'clear' });
      return (await confirm(snap, d => d.length === 0, ctx?.signal)) ? `The map is clear.${FILTER_UNSEEN}` : `${unsure('clear everything')}${FILTER_UNSEEN}`;
    }
    if (empty) return 'The map has nothing on it.';
    bus?.emit('globe', { op: 'clear', what: 'marks' });
    return (await confirm(snap, d => d.length === 0, ctx?.signal)) ? 'The map is clear.' : unsure('clear the map');
  }

  const base = { effect: 'read', volatile: true, untrusted: false, timeoutMs: 15000 };
  const s = d => ({ type: 'string', description: d });
  return [
    {
      ...base, name: 'globe_outline',
      examples: ['outline Texas', 'outline Japan on the map', 'trace the border of France', 'highlight the Gulf of Mexico', 'outline the United Kingdom'],
      hint: "globe_outline: 'outline Texas', 'trace the border of France', 'highlight the Gulf of Mexico' (a country, US state or sea on the globe); use it, never lookup_knowledge",
      description: 'Draw the outline of a country, a US state or province, or a sea on the globe. A city, county, lake or park cannot be outlined; a circle can be drawn instead.',
      params: { type: 'object', properties: { place: s('country, US state or sea, e.g. Texas, Japan, Gulf of Mexico') }, required: ['place'], additionalProperties: false },
      run: (args, ctx) => outline(args, ctx),
    },
    {
      ...base, name: 'globe_distance',
      examples: ['how far is Paris from London', 'how far is Tokyo from here', 'distance between Rome and Berlin', 'how far apart are Cairo and Nairobi', 'how far is Denver from Chicago'],
      hint: "globe_distance: 'how far is Paris from London', 'how far is Tokyo from here'; draws the line on the globe and gives km and miles; use it, never lookup_knowledge",
      description: 'The straight-line distance over the surface between two places, drawn as an arc on the globe, in kilometres and miles. from is home when left out.',
      params: { type: 'object', properties: { to: s('city or landmark, e.g. Tokyo, Mount Everest'), from: s('city or landmark; omit for home') }, required: ['to'], additionalProperties: false },
      run: (args, ctx) => distance(args, ctx),
    },
    {
      ...base, name: 'globe_pin',
      examples: ['drop a pin on Mount Everest', 'put a pin in Paris', 'pin Tokyo on the map', 'drop a pin on home', 'pin the Eiffel Tower'],
      hint: "globe_pin: 'drop a pin on Mount Everest', 'put a pin in Paris', 'pin Tokyo on the map' (the globe, not a browser tab); use it, never lookup_knowledge",
      description: 'Drop a pin on a place on the globe. Home, here or near me pins home.',
      params: { type: 'object', properties: { place: s('city or landmark, or home') }, required: ['place'], additionalProperties: false },
      run: (args, ctx) => pin(args, ctx),
    },
    {
      ...base, name: 'globe_circle',
      examples: ['draw a 200 km circle around home', 'draw a 50 mile circle around Denver', 'a 100 kilometer circle around me', 'draw a 500 mile circle around Paris', 'circle of 20 miles around here'],
      hint: "globe_circle: 'draw a 200 km circle around home', 'a 50 mile circle around Denver'; give the radius in kilometres or miles; use it, never lookup_knowledge",
      description: 'Draw a circle of a given radius (1 to 5,000 km) on the globe around a place or around home (near_me, or no place). Give radius_km or radius_mi, not both.',
      params: { type: 'object', properties: { place: s('city or landmark; omit for home'), near_me: { type: 'boolean', description: 'around me' }, radius_km: { type: 'number', description: 'kilometres' }, radius_mi: { type: 'number', description: 'miles' } }, additionalProperties: false },
      run: (args, ctx) => circle(args, ctx),
    },
    {
      ...base, name: 'globe_clear',
      examples: ['clear the map', 'clear the drawings', 'remove the last one', 'undo that', 'clear everything on the globe'],
      hint: "globe_clear: 'clear the map', 'remove the pins', 'remove the last one', 'clear everything on the globe' (drawings only, not the plane filter); use it, never lookup_knowledge",
      description: 'Remove the drawings (outlines, lines, pins, circles) from the globe. last true removes only the newest. everything true also resets the plane filter and tracking.',
      params: { type: 'object', properties: { last: { type: 'boolean', description: 'only the newest mark' }, everything: { type: 'boolean', description: 'also the plane filter and tracking' } }, additionalProperties: false },
      run: (args, ctx) => clear(args, ctx),
    },
  ];
}

module.exports = { createDrawTools, MAX_CIRCLE_KM, MIN_CIRCLE_KM };
