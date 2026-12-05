// What the wallpaper is showing right now: its mode, where the camera looks, which layers are on, what is selected.
// The wallpaper posts it to POST /ai/globe/state (core/bridge.js); core code reads it through current().
// Spec: jarvis-desktop docs/jarvis-core-globe-link-routes.md §2 and §5.
//
// Rules this file keeps:
//   - only numbers, enums and ids get in: the strings that survive are the mode, layer ids from LAYER_IDS, a selection kind from
//     SELECTION_KINDS, a key matching KEY_RE and a satellite group from SAT_GROUPS. Any other field is dropped; a known field that is wrong
//     makes the whole post a 400
//   - a selection may carry `at` ({ lat, lon }: required for a point, whose key is exactly "point"; optional for a satellite and for the
//     body "earth") and `sat` (a satellite's five orbit numbers). Spec: entity-context design §1
//   - a selection may carry `tracked` (true only; absent means not tracked) on a flight, ship or satellite: the globe is following it. On any other kind, any
//     value but absent or null is a 400, so "tracked" never appears on something that cannot be followed. Spec: track-trails design, "What the view state says"
//   - the optional `radio` field (plan 12, radio spec "Voice") is null or { rid, state }: rid a safe integer 1 to 2^40, state one of RADIO_STATES. A body without it (an older
//     wallpaper) is fine and reads as no radio; a present field that is wrong makes the whole post a 400. It is stored only when it is not null, and current() carries it only then
//   - the optional `drawn` field (plan 21, map-drawing spec "The wire") is an array of at most 20 ids matching KEY_RE: the marks on the globe now, oldest first. Unlike radio, an empty array is stored (`[]` is "the page can draw and nothing is drawn"),
//     and absent means "this wallpaper does not report marks"; null or anything else that is not that array makes the whole post a 400. Ids only: no names, no coordinates
//   - the optional `tour` field (plan 23, directions-tours spec "The wire") is absent (an older wallpaper), null (no tour is running) or an id string matching KEY_RE (the camera tour that runs: orbital-watch, fly-route ...).
//     A present value that is anything else makes the whole post a 400. null is stored (it says "this wallpaper reports tours, and none runs"); current() carries it. Ids only
//   - held in memory only: no disk, no log, no event on the bus, gone when core exits
//   - older than 30 s counts as "I do not know what is on screen" (current() is null)
//   - the exact centre is here for code to compute with. Nothing here formats it as text, and a tool must never put it in its result
//     (spec §5: a named place, whole degrees, or "near home")

const MAX_AGE_MS = 30000;
const MODES = ['home', 'explore', 'system', 'memory'];
const NO_EARTH_MODES = ['system', 'memory'];      // no Earth view: center and spanDeg are null
const SELECTION_KINDS = Object.freeze(['flight', 'ship', 'point', 'body', 'satellite', 'memory']);
const KEY_RE = /^[a-z0-9_-]{1,40}$/i;
const SAT_GROUPS = Object.freeze(['starlink', 'gps', 'weather']);     // the three satellite sets the wallpaper draws
const MAX_LAYERS = 64;      // room for ids a newer wallpaper posts: an id core does not know is dropped, never a 400 (only a count past this is)
// the 36 distinct data-layer ids of the wallpaper's buttons (military: plan 11, radio: plan 12, then imagery 26, cables, datacenters, dams 15, transit 17, cyclones 08, gnss 14, launches 10,
// news 13, perimeters 09); `detect` is the page's own overlay and is never posted. A layer a later plan adds is added here, with its test (plan 27 voice layers)
const LAYER_IDS = Object.freeze(['borders', 'states', 'cities', 'clouds', 'graticule', 'labels', 'arcs', 'flights', 'ships', 'storms', 'radar', 'quakes',
  'volcanoes', 'fires', 'smoke', 'air', 'iss', 'aurora', 'eclipse', 'satellites', 'lightning', 'wind', 'ocean', 'memory', 'military', 'radio',
  'imagery', 'cables', 'datacenters', 'dams', 'transit', 'cyclones', 'gnss', 'launches', 'news', 'perimeters']);
// what the wallpaper's radio is doing (radio spec "Voice"); the 20 genre words the world bridge knows (core's radio_play and the radio_near op use them)
const RADIO_STATES = Object.freeze(['loading', 'playing', 'paused', 'blocked', 'error']);
const RADIO_GENRES = Object.freeze(['pop', 'rock', 'news', 'oldies', 'electronic', 'jazz', 'talk', 'chill', 'latin', 'country', 'religious', 'hiphop', 'soul', 'classical', 'metal', 'sports', 'folk', 'world', 'blues', 'reggae']);
const MAX_RID = 2 ** 40;
const MAX_DRAWN = 20;
const LAYER_SET = new Set(LAYER_IDS);

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const num = (v, lo, hi) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;

// A position block: { lat, lon } in range, or null when it is not valid. Extra keys are dropped.
const place = v => (isObj(v) && num(v.lat, -90, 90) && num(v.lon, -180, 180) ? { lat: v.lat, lon: v.lon } : null);
// An orbit block: all five fields in range, or null. Extra keys are dropped.
const orbit = v => (isObj(v) && typeof v.group === 'string' && SAT_GROUPS.includes(v.group) && num(v.altKm, 0, 100000) && num(v.speedKmS, 0, 20)
  && num(v.periodMin, 1, 100000) && num(v.inclDeg, 0, 180)
  ? { group: v.group, altKm: v.altKm, speedKmS: v.speedKmS, periodMin: v.periodMin, inclDeg: v.inclDeg } : null);
const given = v => v !== undefined && v !== null;      // undefined and null both mean "not known" for the optional blocks

const FOLLOWABLE = Object.freeze(['flight', 'ship', 'satellite']);

// A selection → { kind, key, at?, sat?, tracked? } | null (wrong). `at` is required for a point, allowed for a satellite and for the Earth body only;
// `sat` only for a satellite. A block that is present must be valid: nothing partial is kept (entity-context spec §1).
function validSelection(s) {
  if (!isObj(s) || typeof s.kind !== 'string' || !SELECTION_KINDS.includes(s.kind) || typeof s.key !== 'string' || !KEY_RE.test(s.key)) return null;
  const out = { kind: s.kind, key: s.key };
  if (given(s.tracked)) {
    if (!FOLLOWABLE.includes(s.kind) || typeof s.tracked !== 'boolean') return null;     // not followable, or not a boolean: the whole post is wrong
    if (s.tracked) out.tracked = true;                                                 // false means not tracked, stored absent
  }
  const wantsAt = given(s.at), wantsSat = given(s.sat);
  if (s.kind === 'point') {
    if (s.key !== 'point') return null;
    const at = place(s.at);
    if (!at) return null;                       // a point is only its position
    out.at = at;
  } else if (wantsAt) {
    if (!(s.kind === 'satellite' || (s.kind === 'body' && s.key === 'earth'))) return null;
    const at = place(s.at);
    if (!at) return null;
    out.at = at;
  }
  if (wantsSat) {
    if (s.kind !== 'satellite') return null;
    const sat = orbit(s.sat);
    if (!sat) return null;
    out.sat = sat;
  }
  return out;
}

// a radio block -> { rid, state } | null (wrong). Extra keys are dropped.
const radioBlock = v => (isObj(v) && Number.isSafeInteger(v.rid) && v.rid >= 1 && v.rid <= MAX_RID && typeof v.state === 'string' && RADIO_STATES.includes(v.state) ? { rid: v.rid, state: v.state } : null);

// a drawn list -> a copy | null (wrong). By index: a hole in a sparse array is not an id
function drawnList(v) {
  if (!Array.isArray(v) || v.length > MAX_DRAWN) return null;
  const out = [];
  for (let i = 0; i < v.length; i++) { if (typeof v[i] !== 'string' || !KEY_RE.test(v[i])) return null; out.push(v[i]); }
  return out;
}

// body → { ok: true, state } | { ok: false, field }; `field` names the first thing that is wrong
function validate(body) {
  if (!isObj(body)) return { ok: false, field: 'json' };
  const mode = body.mode;
  if (typeof mode !== 'string' || !MODES.includes(mode)) return { ok: false, field: 'mode' };
  let center = null, spanDeg = null;
  if (NO_EARTH_MODES.includes(mode)) {
    if (body.center !== null) return { ok: false, field: 'center' };
    if (body.spanDeg !== null) return { ok: false, field: 'spanDeg' };
  } else {
    const c = body.center;
    if (!isObj(c) || !num(c.lat, -90, 90) || !num(c.lon, -180, 180)) return { ok: false, field: 'center' };
    if (!num(body.spanDeg, 0.1, 360)) return { ok: false, field: 'spanDeg' };
    center = { lat: c.lat, lon: c.lon };
    spanDeg = body.spanDeg;
  }
  if (!Array.isArray(body.layers) || body.layers.length > MAX_LAYERS || body.layers.some(l => typeof l !== 'string')) return { ok: false, field: 'layers' };
  const layers = [...new Set(body.layers.filter(l => LAYER_SET.has(l)))];
  let selection = null;
  if (body.selection !== null) {
    selection = validSelection(body.selection);
    if (!selection) return { ok: false, field: 'selection' };
  }
  let radio = null;
  if (given(body.radio)) {
    radio = radioBlock(body.radio);
    if (!radio) return { ok: false, field: 'radio' };
  }
  let drawn;
  if (body.drawn !== undefined) {
    drawn = drawnList(body.drawn);
    if (!drawn) return { ok: false, field: 'drawn' };
  }
  let tour;
  if (body.tour !== undefined) {
    if (body.tour !== null && !(typeof body.tour === 'string' && KEY_RE.test(body.tour))) return { ok: false, field: 'tour' };
    tour = body.tour;
  }
  return { ok: true, state: { mode, center, spanDeg, layers, selection, ...(radio && { radio }), ...(drawn && { drawn }), ...(tour !== undefined && { tour }) } };
}

// the nested blocks are copied too, so nothing a caller changes reaches the stored state
const copySelection = s => ({ ...s, ...(s.at && { at: { ...s.at } }), ...(s.sat && { sat: { ...s.sat } }) });

// now() is core's own clock: the wallpaper's is never used
function createViewState({ now = Date.now } = {}) {
  let cur = null;     // { at, mode, center, spanDeg, layers, selection }
  return {
    // → { ok: true } | { ok: false, field }. A bad body leaves the previous state (and its age) as it was.
    set(body) {
      const v = validate(body);
      if (!v.ok) return { ok: false, field: v.field };
      cur = { at: now(), ...v.state };
      return { ok: true };
    },
    // a copy of the state, or null when there is none or the newest is older than 30 s
    current() {
      if (!cur) return null;
      const age = now() - cur.at;
      if (age < 0 || age > MAX_AGE_MS) return null;
      return { at: cur.at, mode: cur.mode, center: cur.center && { ...cur.center }, spanDeg: cur.spanDeg, layers: [...cur.layers], selection: cur.selection && copySelection(cur.selection), ...(cur.radio && { radio: { ...cur.radio } }), ...(cur.drawn && { drawn: [...cur.drawn] }), ...(cur.tour !== undefined && { tour: cur.tour }) };
    },
  };
}

module.exports = { createViewState, LAYER_IDS, SELECTION_KINDS, SAT_GROUPS, KEY_RE, MAX_AGE_MS, RADIO_STATES, RADIO_GENRES, MAX_DRAWN };
