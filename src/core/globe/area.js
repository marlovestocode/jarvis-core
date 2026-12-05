// Where a question is about: turns the tool's words (place, near_me, radius_mi) into an area the query engine can test.
//   { type: 'world' }
//   { type: 'radius',  lat, lon, mi, name, approx, ref: 'home' | 'place' }
//   { type: 'polygon', rings, bbox, name, kind: 'country' | 'state' | 'sea', label, code, country, approx: false }
// `rings` are arrays of [lat, lon]; `bbox` is { south, north, west, east } with west > east when it crosses +-180.
// Spec: jarvis-desktop docs/superpowers/specs/2026-12-01-globe-questions-design.md §4.
//
// Rules this file keeps:
//   - a country, US state (or province of nine countries) or sea is looked up in the vendored outline table (regions.json), never in the geocoder:
//     Open-Meteo does not return states, so "Texas" there is a village
//   - the geocoder (findOnGlobe) only ever gets the place name the user said. The home position is read from the `home` parameter and stays in
//     the area object for the engine to compute with; nothing here puts it into text (the phrase says "within 60 miles of home"). A near-me
//     area's lat/lon are NON-ENUMERABLE, so JSON.stringify(area) and {...area} do not carry them; read area.lat / area.lon (or refPoint) directly
//   - text that came from the geocoder (labels, names) is cleaned (control characters, quotes, backticks; 80 characters) before it is used
//
// For Task 3: the polygon areas lookupOutline/resolveArea return are SHARED (decoded once, cached): never mutate them or their rings.
// Candidates from the geocoder carry `place` = "Name, Region" (the first two parts of the label), which searchPlaces resolves on a retry;
// the full label ("Name, Region, Country") would not.
//   - a place with radius_mi is a point and skips the outline table
const { findOnGlobe } = require('../knowledge/globe');
const { titleCase } = require('./feed-words');

const DEFAULT_RADIUS_MI = Object.freeze({ flights: 60, ships: 30, transit: 15, quakes: 200, fires: 100, disasters: 300, datacenters: 60, dams: 100, cables: 150 });
const MAX_RADIUS_MI = 1250;
const MIN_RADIUS_MI = 1;
const HOME_WORDS = new Set(['', 'here', 'home', 'my area', 'my location', 'nearby', 'local', 'near me', 'overhead']);
const LINE_NOT_BOTH = 'Could not apply that: give a place or near me, not both.';
const LINE_RADIUS = 'Could not apply that: a radius only works with a city or near me.';
const LINE_TOO_BIG = "Could not apply that: that's too big or not on Earth; name a country, a US state, a sea or a city.";
const LINE_NO_HOME = "Could not answer: I don't have your home location.";
const LINE_GEOCODER = 'Could not look up that place right now. Countries, US states and seas still work.';

let REGIONS = null;
const regions = () => REGIONS || (REGIONS = require('./regions.json'));        // loaded on the first outline question

const alias = k => (Object.hasOwn(ALIAS, k) ? ALIAS[k] : null);                 // own keys only: 'constructor' is not an alias
const norm = s => String(s == null ? '' : s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().replace(/^the /, '');
const clean = (s, n = 40) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f"`]/g, '').trim().slice(0, n);

// ---- decoding and bounding ----

// packed [n, lat0, lon0, dLat1, dLon1, ..., n, ...] in 1/q degree -> arrays of [lat, lon] (the wallpaper's GlobeMath.decodePolylines)
function decodeRings(arr, q) {
  const out = []; let i = 0;
  while (i < arr.length) {
    const n = arr[i++], pts = []; let la = 0, lo = 0;
    for (let k = 0; k < n; k++) {
      if (k === 0) { la = arr[i++]; lo = arr[i++]; } else { la += arr[i++]; lo += arr[i++]; }
      pts.push([la / q, lo / q]);
    }
    out.push(pts);
  }
  return out;
}

// A region's overall box. Natural Earth splits shapes at +-180, so apart from the pole-circling ones no ring crosses it and each ring's own
// longitude interval is plain. The box is the complement of the largest empty longitude gap between the rings' intervals (merged around the
// circle); a ring with a step of more than 180 degrees of longitude (a pole edge: Antarctica, the Arctic and Southern oceans) gets all longitudes.
function regionBbox(rings) {
  let south = Infinity, north = -Infinity, circumpolar = false;
  const spans = [];
  for (const r of rings) {
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < r.length; i++) {
      const [la, ln] = r[i], nx = r[(i + 1) % r.length];
      if (la < south) south = la; if (la > north) north = la;
      if (ln < lo) lo = ln; if (ln > hi) hi = ln;
      if (Math.abs(ln - nx[1]) > 180) circumpolar = true;
    }
    spans.push([lo, hi]);
  }
  if (circumpolar) return { south, north, west: -180, east: 180 };
  spans.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const s of spans) { const l = merged[merged.length - 1]; if (l && s[0] <= l[1]) { if (s[1] > l[1]) l[1] = s[1]; } else merged.push([s[0], s[1]]); }
  let gap = merged[0][0] + 360 - merged[merged.length - 1][1], west = merged[0][0], east = merged[merged.length - 1][1];   // the gap round the back
  for (let i = 0; i + 1 < merged.length; i++) {
    const g = merged[i + 1][0] - merged[i][1];
    if (g > gap) { gap = g; west = merged[i + 1][0]; east = merged[i][1]; }
  }
  return { south, north, west, east };
}

// ---- the outline table ----

const THE_COUNTRIES = new Set(['United Kingdom', 'United Arab Emirates', 'Netherlands', 'Czech Republic', 'Philippines', 'Democratic Republic of the Congo', 'Republic of the Congo']);
const countryDisplay = n => (n === 'United States of America' ? 'the United States' : THE_COUNTRIES.has(n) ? 'the ' + n : n);

// a short list of what people say; each is a key of the table, with an optional qualifier that picks one of a clash
const ALIAS = {
  usa: { key: 'united states of america' }, us: { key: 'united states of america' }, 'u s': { key: 'united states of america' }, 'u s a': { key: 'united states of america' },
  america: { key: 'united states of america' }, 'united states': { key: 'united states of america' },
  uk: { key: 'united kingdom' }, 'u k': { key: 'united kingdom' }, britain: { key: 'united kingdom' }, 'great britain': { key: 'united kingdom' },
  uae: { key: 'united arab emirates' }, czechia: { key: 'czech republic' }, turkiye: { key: 'turkey' }, burma: { key: 'myanmar' }, holland: { key: 'netherlands' },
  drc: { key: 'democratic republic of the congo' }, 'dr congo': { key: 'democratic republic of the congo' }, 'cote d ivoire': { key: 'ivory coast' },
  'washington dc': { key: 'washington', qual: 'dc' }, 'washington d c': { key: 'washington', qual: 'dc' }, 'district of columbia': { key: 'washington', qual: 'dc' }, 'washington state': { key: 'washington', qual: 'wa' },
};

let INDEX = null;
function index() {
  if (INDEX) return INDEX;
  const R = regions(), map = new Map();
  const add = e => { const k = norm(e.name); (map.get(k) || map.set(k, []).get(k)).push(e); };
  for (const c of R.countries) add({ t: 'country', name: c[0], countryName: c[0], code: c[1], type: 'country', iso: '', packed: c[2] });
  for (const s of R.states) add({ t: 'state', name: s[0], countryName: s[1], code: String(s[3] || '').slice(0, 2), type: String(s[2] || 'region').toLowerCase(), iso: String(s[3] || ''), packed: s[4] });
  for (const m of R.marine) add({ t: 'sea', name: titleCase(m[0]), countryName: '', code: '', type: 'sea', iso: '', packed: m[2] });
  return (INDEX = map);
}

// ---- region ids (plan 21, map-drawing spec "Region ids"): how an outline is named on the wire. A kind letter, a dash, a slug, cut to 40 characters. The wallpaper builds the same id from
// its own table with the same rule; test/fixtures/region-ids.json pins the list of all 649 (one id per row, table order) and both repos check it. Never a coordinate.
//   country c- + the name   state or province s- + its ISO 3166-2 code   sea m- + the name
const REGION_LETTER = { country: 'c', state: 's', sea: 'm' };
const slug = s => String(s == null ? '' : s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const regionId = (kind, key) => (Object.hasOwn(REGION_LETTER, kind) ? `${REGION_LETTER[kind]}-${slug(key)}`.slice(0, 40) : null);
const IDS = new WeakMap();                                                       // area -> its region id (areas are shared and never mutated: nothing is added to them)
let ID_SET = null;
// is this one of the 649 ids of the table? (the bridge checks a draw's region with it: a well-formed id the table does not have is no outline)
function isRegionId(id) {
  if (typeof id !== 'string') return false;
  if (!ID_SET) { const R = regions(); ID_SET = new Set([...R.countries.map(c => regionId('country', c[0])), ...R.states.map(s => regionId('state', s[3])), ...R.marine.map(m => regionId('sea', m[0]))]); }
  return ID_SET.has(id);
}
const regionIdOf = area => (area && typeof area === 'object' && IDS.has(area) ? IDS.get(area) : null);
// how a table outline is said aloud: "Texas", "the United States", "the Gulf of Mexico" (the table's own words, never the geocoder's)
const outlineName = area => (area.kind === 'country' ? countryDisplay(area.name) : area.kind === 'sea' ? `the ${area.name}` : area.name);

const article = t => (/^[aeio]/.test(t) ? 'an' : 'a');
function labelOf(e) {
  if (e.t === 'country') return `${e.name}, the country`;
  if (e.t === 'sea') return `${e.name}, a sea`;
  return `${e.name}, ${article(e.type)} ${e.type} in ${countryDisplay(e.countryName)}`;
}
const placeOf = e => `${e.name}, ${e.type}`;

function qualifies(e, qualKey) {
  const q = alias(qualKey) ? alias(qualKey).key : qualKey;
  if (!q) return true;
  const iso = e.iso ? norm(e.iso) : '';
  return q === norm(e.type) || q === norm(e.countryName) || q === norm(e.code) || (iso && (q === iso || q === iso.split(' ').pop()));
}

function areaOf(e) {
  if (e.area) return e.area;
  const rings = decodeRings(e.packed, regions().q);
  e.area = { type: 'polygon', rings, bbox: regionBbox(rings), name: e.name, kind: e.t === 'sea' ? 'sea' : e.t, label: labelOf(e), code: e.code, country: e.countryName, approx: false };
  IDS.set(e.area, regionId(e.t, e.t === 'country' ? e.name : e.t === 'state' ? e.iso : e.name));
  return e.area;
}

// text -> null (not in the table) | { area } | { candidates: [{ label, place }] }   Sync: no network.
function lookupOutline(text) {
  const [headRaw, ...rest] = String(text == null ? '' : text).split(',');
  let key = norm(headRaw), qual = norm(rest.join(' '));
  if (!key) return null;
  const al = alias(key);
  if (al) { key = al.key; qual = qual || al.qual || ''; }
  let list = index().get(key);
  if (!list) return null;
  if (qual) { list = list.filter(e => qualifies(e, qual)); if (!list.length) return null; }
  if (list.length === 1) return { area: areaOf(list[0]) };
  return { candidates: list.map(e => ({ label: labelOf(e), place: placeOf(e) })) };
}

const phraseOfPolygon = a => (a.kind === 'country' ? `inside the outline of ${countryDisplay(a.name)}` : a.kind === 'state' ? `inside the state outline of ${a.name}` : `over the ${a.name}`);

// ---- resolving a question's words ----

const askLine = (head, candidates) => `Which ${clean(head)} did the user mean? Candidates: ${candidates.map(c => c.label).join('; ')}. Ask before answering.`;
// a point on the user's own state or sea outline name ("Texas" with a radius) must not be a same-named village abroad: the geocoder's top hit
// has to be in the outline's country (the label's last part), and a sea has no such place at all
const sameCountry = (a, b) => { const na = norm(a), nb = norm(b); return !!na && (na === nb || (alias(na) !== null && alias(na).key === nb)); };
const isThatPlace = (outline, label) => { if (outline.kind === 'sea') return false; const p = String(label).split(', '); return p.length >= 2 && sameCountry(p[p.length - 1], outline.country); };
const placeName = label => { const p = String(label).split(', '); return (p.length >= 3 ? p.slice(0, -1) : p).join(', '); };     // "Houston, Texas, United States" -> "Houston, Texas"
const AREA_FEATURE = /^(PCL|ADM|SEA|OCN|GULF|BAY|STRT|CONT)/;                                                                  // a country, region or water body, not a point

// args { place?, near_me?, radius_mi?, layer? }, deps { fetcher, home: { lat, lon } | null, findOnGlobe? }
// -> { area, phrase } | { error, message, candidates? }.  Never throws.
async function resolveArea(args = {}, deps = {}) {
  const { place, near_me, radius_mi, layer } = args || {};
  const { fetcher, home } = deps || {};
  const find = (deps && deps.findOnGlobe) || findOnGlobe;
  const hasPlace = place !== undefined && place !== null;
  const text = hasPlace ? String(place).trim() : '';
  const homeWord = hasPlace && HOME_WORDS.has(norm(text));
  const wantsRadius = radius_mi !== undefined && radius_mi !== null;
  if (wantsRadius && !(typeof radius_mi === 'number' && Number.isFinite(radius_mi))) return { error: 'BAD_AREA', message: 'Could not apply that: radius_mi must be a number of miles.' };
  const radius = wantsRadius ? Math.min(MAX_RADIUS_MI, Math.max(MIN_RADIUS_MI, Math.round(radius_mi))) : null;

  if (near_me === true && hasPlace && !homeWord) return { error: 'BOTH', message: LINE_NOT_BOTH };
  if (near_me === true || homeWord) {
    if (!home || !Number.isFinite(home.lat) || !Number.isFinite(home.lon)) return { error: 'NO_HOME', message: LINE_NO_HOME };
    const mi = radius ?? (Object.hasOwn(DEFAULT_RADIUS_MI, layer) ? DEFAULT_RADIUS_MI[layer] : DEFAULT_RADIUS_MI.flights);
    const area = { type: 'radius', mi, name: 'home', approx: false, ref: 'home' };
    Object.defineProperty(area, 'lat', { value: home.lat, enumerable: false });      // home stays out of JSON, spreads and logs
    Object.defineProperty(area, 'lon', { value: home.lon, enumerable: false });
    return { area, phrase: `within ${mi} miles of home` };
  }
  if (!hasPlace) return wantsRadius ? { error: 'RADIUS_NEEDS_POINT', message: LINE_RADIUS } : { area: { type: 'world', approx: false }, phrase: null };

  const table = lookupOutline(text);                                    // computed for a radius too: to tell "Texas" from a city and from nothing found
  const outline = wantsRadius && table && table.area && table.area.kind !== 'country' ? table.area : null;
  if (!wantsRadius && table) {
    if (table.candidates) return { error: 'AMBIGUOUS', message: askLine(text.split(',')[0], table.candidates), candidates: table.candidates };
    return { area: table.area, phrase: phraseOfPolygon(table.area) };
  }

  if (!fetcher || typeof fetcher.getJson !== 'function') return { error: 'GEOCODER', message: LINE_GEOCODER };
  let g;
  try { g = await find(fetcher, text); } catch { return { error: 'GEOCODER', message: LINE_GEOCODER }; }
  if (g && g.target) return { error: 'TOO_BIG', message: LINE_TOO_BIG };
  if (!g || g.candidates) {
    const c = g && g.candidates ? g.candidates : [];
    if (!c.length) return table && wantsRadius ? { error: 'RADIUS_NEEDS_POINT', message: LINE_RADIUS } : { error: 'NOT_FOUND', message: `Could not find a place called "${clean(text)}".` };
    const labels = c.map(l => clean(l, 80)).filter(Boolean);
    const fit = outline ? labels.filter(l => isThatPlace(outline, l)) : labels;
    if (!fit.length) return { error: 'RADIUS_NEEDS_POINT', message: LINE_RADIUS };
    const candidates = fit.map(label => ({ label, place: label.split(', ').slice(0, 2).join(', ') }));   // searchPlaces filters on one region part
    return { error: 'AMBIGUOUS', message: askLine(text.split(',')[0], candidates), candidates };
  }
  if (wantsRadius && AREA_FEATURE.test(g.kind || '')) return { error: 'RADIUS_NEEDS_POINT', message: LINE_RADIUS };
  const gname = clean(g.name, 80);
  if (outline && !isThatPlace(outline, gname)) return { error: 'RADIUS_NEEDS_POINT', message: LINE_RADIUS };
  const mi = radius ?? Math.min(185, Math.max(6, Math.round(g.span * 69 / 4)));
  const approx = wantsRadius ? false : !/^PPL/.test(g.kind || '');
  const name = placeName(gname);
  return { area: { type: 'radius', lat: g.lat, lon: g.lon, mi, name, approx, ref: 'place' }, phrase: `${approx ? 'roughly ' : ''}within ${mi} miles of ${name}` };
}

// the point "closest" is measured from: home for near me, the named point for a city, none for outlines and the world
function refPoint(area) {
  return area && area.type === 'radius' && Number.isFinite(area.lat) && Number.isFinite(area.lon) ? { lat: area.lat, lon: area.lon } : null;
}

// the words that mean home as a place (also the empty string); the MCP route (src/mcp/route.js) refuses them from an outside client
const isHomeWord = text => HOME_WORDS.has(norm(text));

module.exports = { lookupOutline, resolveArea, refPoint, decodeRings, regionBbox, regionId, regionIdOf, isRegionId, outlineName, clean, DEFAULT_RADIUS_MI, MAX_RADIUS_MI, HOME_WORDS, isHomeWord };
