// The query engine behind "how many planes are over Texas?": counts, lists and ranks the live feeds' records. Pure: no network, no timers, no
// config, no clock (the follow-up memory is given one). Distances are miles. The tools (a later task) turn a result into a sentence.
// Spec: jarvis-desktop docs/superpowers/specs/2026-12-01-globe-questions-design.md §2, §3 and §6.
//
//   adapt(layer, body)                     -> { records, ctx, unavailable, capped, ageMs, source }     (the bridge body as the engine reads it)
//   runQuery(records, query, ctx)          -> Result | { error: 'BAD_QUERY', detail } | { error: 'FIELD_UNAVAILABLE', field, reason }
//   createFollowUp({ now })                -> { keep(result, nowMs), refine(q, nowMs), first(nowMs), peek(nowMs) }
//
// ctx (from adapt, and kept with a result for follow-ups): t (the bridge's answer time, what ageMin counts from), bridgeSource / milState / milAgeMs (flights: the body's
// `source` and the military feed's state and age), unavailableReasons ({ field: text }: a reason this body gives, read before the field's own), dataAt (when the data itself was
// read: the flights/ships snapshot time, or a world source's own `at`), ageMs and stale (the data's age when the body was read, and whether it is old: both are the freshness
// envelope's, kept for older callers), env (the freshness envelope of the feed this body is: globe/feed-words.js, plan 25) and milEnv (flights: the military list's), source,
// emergencies, dests, unavailable, capped.
// The follow-up memory keeps the envelope and the time core read the list (one clock: core's, for the time since), so a list is judged at its effective age, never against the
// bridge's clock.
// For Task 3: on a ships body without `dests`, a null destination or flag means "the feed does not send it" (ctx.unavailable says so), not "none
// reported": the engine refuses a filter on it, but an item built from such a body shows null.
//
// Rules this file keeps:
//   - rows stay raw: the engine never maps 12,000 rows to objects, only the (at most 10) items it returns
//   - a value a feed does not give is null: it never matches a filter, sorts last, is never shown as 0, and is counted in `missing`
//     (except fields flagged noMissing, where null means "none")
//   - a filter or sort the feed cannot answer is an error naming the field: the filter is never silently dropped, no partial answer
//   - a result keeps its full matching set (non-enumerable `matched`) so a follow-up re-sorts all of it, not only the rows that were spoken
const { normaliseDestination, matchDestination } = require('./destination');
const { envelope, aged, FRESH_MS } = require('./feed-words');

const R_MI = 3958.8;
const RAD = Math.PI / 180;
const M_PER_FT = 0.3048;
const MS_PER_KT = 0.514444;
const FLIGHT_CAP = 12000;                 // tools/flights-bridge.js sends at most this many rows
const SHIP_CAP = 20000;                   // tools/ships-bridge.js MAX_SHIPS
const EMERGENCY_CODES = ['7500', '7600', '7700'];
const STALE_MS = { flights: FRESH_MS.flights, ships: FRESH_MS.ships };   // an alias of the one table in feed-words.js, until the last import has moved
const KEEP_MS = 5 * 60000;                // a kept result expires this long after it was kept
const MAX_SNAPSHOT_AGE_MS = 10 * 60000;   // and is never served when the data it came from is older than this
const ALL_OPS = ['eq', 'ne', 'gt', 'lt', 'between', 'in', 'prefix'];
const NUM_OPS = ['eq', 'ne', 'gt', 'lt', 'between', 'in'];
const STR_OPS = ['eq', 'ne', 'in', 'prefix'];

// ---- geometry ----

function haversineMi(lat1, lon1, lat2, lon2) {
  const p1 = lat1 * RAD, p2 = lat2 * RAD, dp = (lat2 - lat1) * RAD, dl = (lon2 - lon1) * RAD;
  const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * R_MI * Math.asin(Math.min(1, Math.sqrt(a)));
}

// A box holding the circle: { south, north, west, east }, west > east when it crosses +-180. A circle that reaches a pole, or is wider than
// the globe, covers all longitudes. The box is only a prefilter: the distance test decides.
function bboxOfCircle(lat, lon, mi) {
  const r = mi / R_MI, dLat = r / RAD;
  const south = Math.max(-90, lat - dLat), north = Math.min(90, lat + dLat);
  if (Math.abs(lat) * RAD + r >= Math.PI / 2) return { south, north, west: -180, east: 180 };
  const dLon = Math.asin(Math.sin(r) / Math.cos(lat * RAD)) / RAD;
  if (!(dLon < 180)) return { south, north, west: -180, east: 180 };
  let west = lon - dLon, east = lon + dLon;
  if (west < -180) west += 360;
  if (east > 180) east -= 360;
  return { south, north, west, east };
}

function matchesBbox(b, lat, lon) {
  if (lat < b.south || lat > b.north) return false;
  return b.west <= b.east ? lon >= b.west && lon <= b.east : lon >= b.west || lon <= b.east;
}

// rings (arrays of [lat, lon]) -> flat typed arrays with their own boxes, cached per rings array
const COMPILED = new WeakMap();
function compileRings(rings) {
  let c = COMPILED.get(rings);
  if (c) return c;
  c = rings.map(r => {
    const pts = new Float64Array(r.length * 2);
    let south = Infinity, north = -Infinity, west = Infinity, east = -Infinity;
    for (let i = 0; i < r.length; i++) {
      const la = r[i][0], lo = r[i][1];
      pts[2 * i] = la; pts[2 * i + 1] = lo;
      if (la < south) south = la; if (la > north) north = la; if (lo < west) west = lo; if (lo > east) east = lo;
    }
    return { pts, n: r.length, south, north, west, east };
  });
  COMPILED.set(rings, c);
  return c;
}

// even-odd over all rings (so holes work). A ring whose box does not hold the point is crossed an even number of times by a ray along the
// parallel, so skipping it is exact. A horizontal edge (a pole-circling ring's 360 degree edge) is never crossed by that ray.
function inRings(rings, lat, lon) {
  let inside = false;
  for (const r of rings) {
    if (lat < r.south || lat > r.north || lon < r.west || lon > r.east) continue;
    const p = r.pts;
    for (let i = 0, j = r.n - 1; i < r.n; j = i++) {
      const yi = p[2 * i], xi = p[2 * i + 1], yj = p[2 * j], xj = p[2 * j + 1];
      if ((yi > lat) !== (yj > lat) && lon < (xj - xi) * (lat - yi) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}

// area -> (lat, lon) => boolean, or null when the area is malformed
function areaTest(area) {
  if (!area || area.type === 'world') return () => true;
  if (area.type === 'radius') {
    const { lat, lon, mi } = area;
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(mi) || mi <= 0) return null;
    const box = bboxOfCircle(lat, lon, mi);
    return (la, lo) => matchesBbox(box, la, lo) && haversineMi(lat, lon, la, lo) <= mi;
  }
  if (area.type === 'polygon') {
    if (!Array.isArray(area.rings)) return null;
    const rings = compileRings(area.rings), box = area.bbox;
    return (la, lo) => (!box || matchesBbox(box, la, lo)) && inRings(rings, la, lo);
  }
  return null;
}
function pointInArea(area, lat, lon) { const t = areaTest(area); return t ? t(lat, lon) : false; }

// ---- manifests: what each layer's records carry ----
// field: { type, ops, get(row, ctx) -> number|string|null, noMissing?, values?, valuesReason?, unavailableReason?, compile?(op, value, ctx) }
// A field with no ops is shown, not filtered.

const finite = v => typeof v === 'number' && Number.isFinite(v);
const text = v => (typeof v === 'string' && v.trim() ? v.trim() : null);
const numField = (get, extra) => ({ type: 'number', ops: NUM_OPS, get, ...extra });
const strField = (get, extra) => ({ type: 'string', ops: STR_OPS, get, ...extra });
const shown = get => ({ type: 'string', ops: [], get });

// Keep in step with classify() in jarvis-desktop tools/ships-bridge.js (a test pins ten codes). Type 0 is "no static report heard yet": null.
function shipClassOf(code) {
  if (code === null || code === undefined) return null;
  const c = Math.round(+code);
  if (!Number.isFinite(c) || c === 0) return null;
  if (!(c >= 20 && c <= 99)) return 'other';
  const tens = Math.floor(c / 10);
  if (tens === 7) return 'cargo';
  if (tens === 8) return 'tanker';
  if (tens === 6) return 'passenger';
  const named = { 30: 'fishing', 31: 'tug', 32: 'tug', 35: 'military', 36: 'pleasure', 37: 'pleasure', 52: 'tug', 55: 'military' };
  return named[c] || 'other';
}

const callsignOf = r => text(r[1]);
const FLIGHTS = {
  id: r => r[0], lat: r => r[2], lon: r => r[3],
  fields: {
    callsign: strField(callsignOf, { noMissing: true }),
    airlinePrefix: strField(r => { const c = callsignOf(r); return c && /^[A-Z]{3}[0-9]/.test(c) ? c.slice(0, 3) : null; }, { noMissing: true }),
    altitudeFt: numField(r => (finite(r[4]) && r[4] !== 0 ? r[4] / M_PER_FT : null)),     // barometric; the bridge writes 0 for "none reported"
    speedKt: numField(r => (finite(r[6]) && r[6] !== 0 ? r[6] / MS_PER_KT : null)),
    squawk: { type: 'string', ops: ['eq', 'in'], noMissing: true, values: EMERGENCY_CODES, valuesReason: 'I only see the emergency codes 7500, 7600 and 7700',
      unavailableReason: 'the flights feed is not sending squawk codes yet', get: (r, ctx) => (ctx.emergencies ? ctx.emergencies.get(String(r[0]).toLowerCase()) || null : null) },
    // row[8] is the bridge's military flag (1 or 0), present only while the wallpaper has the MILITARY layer on; 0 on every row of a feed that is off is NOT "not military",
    // so adapt() makes this field unavailable unless body.mil.state is 'ok'. A row with no column 8 is null: never counted as "not military", counted as missing.
    military: { type: 'boolean', ops: ['eq'], get: r => (r[8] === 1 ? true : r[8] === 0 ? false : null), unavailableReason: 'the military feed is not answering right now',
      compile(op, value) {
        if (typeof value !== 'boolean') return { error: 'BAD_QUERY', detail: 'military needs true or false' };
        return r => (r[8] === 1 ? value === true : r[8] === 0 ? value === false : false);
      } },
  },
  unavailable: {
    verticalFpm: 'climb and descent rates come one plane at a time',
    typeCode: 'aircraft types come one plane at a time',
  },
};

const destOf = (r, ctx) => { const i = r[8]; const d = finite(i) && i > 0 && ctx.dests ? ctx.dests[i - 1] : null; return d ? d.name || d.locode : null; };
const SHIPS = {
  id: r => r[0], lat: r => r[2], lon: r => r[3],
  fields: {
    name: shown(r => text(r[1])),
    shipClass: strField(r => shipClassOf(r[6])),
    speedKt: numField(r => (finite(r[5]) ? r[5] / MS_PER_KT : null)),                       // 0 is kept: it means "not moving" and "none reported"
    destination: { type: 'string', ops: ['eq'], get: destOf, unavailableReason: 'the ships feed is not sending destinations yet',
      compile(op, value) {
        const q = typeof value === 'string' ? normaliseDestination(value) : null;
        if (!q) return { error: 'BAD_QUERY', detail: 'destination needs a place name' };
        return (r, ctx) => { const i = r[8]; return finite(i) && i > 0 && ctx.dests ? matchDestination(q, ctx.dests[i - 1]) : false; };
      } },
    flag: strField(r => { const f = text(r[9]); return f ? f.toUpperCase() : null; }, { unavailableReason: 'the ships feed is not sending flags yet' }),
  },
  unavailable: {},
};

const ageMin = (rec, ctx, key) => (finite(rec[key]) && finite(ctx.t) ? (ctx.t - rec[key]) / 60000 : null);
const QUAKES = {
  id: r => r.id, lat: r => r.lat, lon: r => r.lon,
  fields: { mag: numField(r => (finite(r.mag) ? r.mag : null)), ageMin: numField((r, ctx) => ageMin(r, ctx, 'time'), { unit: 'min' }), place: shown(r => text(r.place)) },
  unavailable: {},
};
const FIRES = {
  id: r => r.id, lat: r => r.lat, lon: r => r.lon,
  fields: {
    acres: numField(r => (finite(r.acres) ? r.acres : null)),
    contained: numField(r => (finite(r.contained) ? r.contained : null), { unit: '%' }),
    name: shown(r => text(r.name)), county: shown(r => text(r.county)), state: shown(r => text(r.state)), near: shown(r => text(r.near)),
  },
  unavailable: {},
};
const DISASTERS = {
  id: r => r.id, lat: r => r.lat, lon: r => r.lon,
  fields: {
    alertLevel: strField(r => text(r.level)), eventType: strField(r => text(r.type)), ageMin: numField((r, ctx) => ageMin(r, ctx, 'time'), { unit: 'min' }),
    title: shown(r => text(r.title)), country: shown(r => text(r.country)),
  },
  unavailable: {},
};
// Transit (plan 17): the transit bridge's /transit rows are [id, routeIdx, lat, lon, bearing|null, speedMs|null, ageS, delayS|null, dir|null], routeIdx 1-based into body.routes
// ([routeId, short, long, modeCode, colour]; 0 = no route), modeCode 0 other, 1 bus, 2 tram, 3 metro, 4 train, 5 ferry (jarvis-desktop tools/transit-bridge.js). `route` matches the route's
// SHORT name (its id when it has none), exactly and without regard to case or surrounding spaces, never a prefix: "7" does not match "70". Route names are the agency's text: the engine
// keeps them raw; the tool speaks only the short name and the mode, cut down.
const TRANSIT_MODES = ['other', 'bus', 'tram', 'metro', 'train', 'ferry'];
const routeOf = (r, ctx) => (Number.isInteger(r[1]) && r[1] >= 1 && ctx.routes ? ctx.routes[r[1] - 1] : null) || null;
const routeShort = (r, ctx) => { const x = routeOf(r, ctx); return x ? text(x[1]) || text(x[0]) : null; };
const routeKey = s => s.trim().toLowerCase();
const TRANSIT = {
  id: r => r[0], lat: r => r[2], lon: r => r[3],
  fields: {
    route: { type: 'string', ops: ['eq', 'in'], get: routeShort,
      compile(op, value) {
        if (op === 'in') { if (!(Array.isArray(value) && value.length && value.every(x => typeof x === 'string' && x.trim()))) return { error: 'BAD_QUERY', detail: 'route needs route names' }; }
        else if (!(typeof value === 'string' && value.trim())) return { error: 'BAD_QUERY', detail: 'route needs a route name' };
        const want = new Set((op === 'in' ? value : [value]).map(routeKey));
        return (r, ctx) => { const s = routeShort(r, ctx); return s !== null && want.has(routeKey(s)); };
      } },
    mode: strField((r, ctx) => { const x = routeOf(r, ctx); return TRANSIT_MODES[x && Number.isInteger(x[3]) && x[3] >= 0 && x[3] < TRANSIT_MODES.length ? x[3] : 0]; }, { ops: ['eq', 'in'] }),   // no static route list: everything is `other`
    speedKt: numField(r => (finite(r[5]) ? r[5] / MS_PER_KT : null)),                       // null when the feed gave none: never 0
    delayMin: numField(r => (finite(r[7]) ? r[7] / 60 : null), { unit: 'min', unavailableReason: 'the transit feed is not sending delays' }),   // 0 is "on time"; negative is early
    routeName: shown((r, ctx) => { const x = routeOf(r, ctx); return x ? text(x[2]) : null; }),
  },
  unavailable: {},
};
// Static infrastructure lists (plan 27): the records come from globe/infra.js (files on this PC, no feed, no age). A value the list does not have is null: it never matches a filter and is counted in `missing`.
// The names, operators and reservoirs are outside text (OpenStreetMap volunteers, Global Dam Watch authors): the engine keeps them raw and the tool cuts them down before speaking.
const DATACENTERS = {
  id: r => r.id, lat: r => r.lat, lon: r => r.lon,
  fields: { itMw: numField(r => (finite(r.itMw) ? r.itMw : null), { unit: 'MW' }), year: numField(r => (finite(r.year) ? r.year : null)), operator: shown(r => text(r.operator)), name: shown(r => text(r.name)) },
  unavailable: {},
};
const DAMS = {
  id: r => r.id, lat: r => r.lat, lon: r => r.lon,
  fields: {
    heightM: numField(r => (finite(r.heightM) ? r.heightM : null), { unit: 'm' }), capacityMcm: numField(r => (finite(r.capacityMcm) ? r.capacityMcm : null), { unit: 'million m3' }), year: numField(r => (finite(r.year) ? r.year : null)),
    name: shown(r => text(r.name)), reservoir: shown(r => text(r.reservoir)), country: shown(r => text(r.country)), use: shown(r => text(r.use)),
  },
  unavailable: {},
};
const CABLES = {
  id: r => r.id, lat: r => r.lat, lon: r => r.lon,
  fields: { landings: numField(r => (finite(r.landings) ? r.landings : null)), name: shown(r => text(r.name)) },
  unavailable: {},
};
const STATIC_LAYERS = ['datacenters', 'dams', 'cables'];
const MANIFESTS = { flights: FLIGHTS, ships: SHIPS, transit: TRANSIT, quakes: QUAKES, fires: FIRES, disasters: DISASTERS, datacenters: DATACENTERS, dams: DAMS, cables: CABLES };
const manifestOf = layer => (typeof layer === 'string' && Object.hasOwn(MANIFESTS, layer) ? MANIFESTS[layer] : null);     // own keys only: 'constructor' is not a layer

// ---- adapt ----

const arr = v => (Array.isArray(v) ? v : []);

// a bridge body -> what the engine reads. Rows are not copied.
function adapt(layer, body) {
  if (!manifestOf(layer)) throw new Error(`unknown layer: ${layer}`);
  const b = body && typeof body === 'object' ? body : {};
  const ctx = { t: finite(b.t) ? b.t : null, dataAt: null, ageMs: null, stale: false, env: null, milEnv: null, source: null, emergencies: null, dests: null, unavailable: new Set(), unavailableReasons: {}, capped: false, bridgeSource: null, milState: null, milAgeMs: null, routes: null, blocked: null };
  let records, ageMs = null, source;
  if (layer === 'flights') {
    records = arr(b.planes); source = 'flights';
    ctx.env = envelope('flights', b); ctx.milEnv = envelope('military', b);
    ageMs = ctx.env.ageMs; ctx.dataAt = ctx.t; ctx.stale = ctx.env.stale;
    if (Array.isArray(b.emergencies)) {
      ctx.emergencies = new Map();
      for (const e of b.emergencies) if (Array.isArray(e) && typeof e[0] === 'string' && EMERGENCY_CODES.includes(String(e[1]))) ctx.emergencies.set(e[0].toLowerCase(), String(e[1]));
    } else ctx.unavailable.add('squawk');
    // where the planes came from (the bridge's `source`: 'opensky', 'adsb.lol-mil-only' or 'none'; an old bridge sends none) and the military feed's own state and age
    ctx.bridgeSource = typeof b.source === 'string' ? b.source : null;
    const mil = b.mil !== null && typeof b.mil === 'object' && !Array.isArray(b.mil) ? b.mil : null;
    ctx.milState = mil && typeof mil.state === 'string' ? mil.state : null;
    ctx.milAgeMs = mil && finite(mil.age) && mil.age >= 0 ? mil.age : null;
    if (ctx.milState !== 'ok') {                                                          // per body: the flag means something only while the military feed answers
      ctx.unavailable.add('military');
      ctx.unavailableReasons.military = mil ? 'the military feed is not answering right now' : 'the military feed is off: the MILITARY layer has to be on in the globe';
    }
    ctx.capped = Math.max(finite(b.count) ? b.count : 0, records.length) >= FLIGHT_CAP;
  } else if (layer === 'ships') {
    records = arr(b.ships); source = 'ships';
    ctx.env = envelope('ships', b);
    ageMs = ctx.env.ageMs; ctx.dataAt = ctx.t; ctx.stale = ctx.env.stale;
    if (Array.isArray(b.dests)) ctx.dests = b.dests.map(normaliseDestination);          // once, here, not once per row
    else { ctx.unavailable.add('destination'); ctx.unavailable.add('flag'); }
    ctx.capped = Math.max(finite(b.count) ? b.count : 0, records.length) >= SHIP_CAP;
  } else if (layer === 'transit') {
    records = arr(b.vehicles); source = 'transit'; ctx.routes = arr(b.routes);
    ctx.env = envelope('transit', b);
    ageMs = ctx.env.ageMs; ctx.dataAt = ctx.t; ctx.stale = ctx.env.stale;
    // a body that is not a held answer at all: said plainly, with nothing listed (the tool refuses with this text). The bridge reports `unconfigured` with no request ever made, `offline` after
    // its own failures, and `asleep` when the layer is off in the wallpaper (a bare read never wakes it, so what it holds is old and is not served as a list).
    if (b.configured === false || b.state === 'unconfigured') ctx.blocked = 'transit is not set up';
    else if (b.state === 'offline') ctx.blocked = 'the transit feed is not answering';
    else if (b.asleep === true) ctx.blocked = 'the transit layer is off, turn it on in the globe';
    // delays come from a second feed that many agencies do not publish: with none on any row the field is unavailable, never 0
    if (!records.some(r => Array.isArray(r) && finite(r[7]))) { ctx.unavailable.add('delayMin'); ctx.unavailableReasons.delayMin = 'the transit feed is not sending delays'; }
  } else if (STATIC_LAYERS.includes(layer)) {
    records = arr(b.records); source = layer;                                           // a file on this PC: no bridge, no age (ctx.env stays null), nothing is old
  } else {
    const key = layer === 'disasters' ? 'gdacs' : layer;
    source = key;
    const s = b.sources && b.sources[key];
    ctx.env = envelope(layer, b);
    ageMs = ctx.env ? ctx.env.ageMs : null;
    ctx.dataAt = s && finite(s.at) ? s.at : ctx.t;                               // when the data was fetched, not when the bridge answered (b.t)
    ctx.stale = !!(ctx.env && ctx.env.stale);
    if (layer === 'quakes') records = arr(b.quakes);
    else if (layer === 'disasters') records = arr(b.gdacs && b.gdacs.alerts);
    else {
      const f = b.fires || {};
      records = arr(f.us).concat(arr(f.other).filter(o => o && typeof o === 'object').map(o => ({ id: o.id, name: o.title, county: null, state: null, near: null, lat: o.lat, lon: o.lon, acres: o.acres, contained: null })));
    }
  }
  ctx.ageMs = ageMs; ctx.source = source;
  return { records, ctx, unavailable: ctx.unavailable, capped: ctx.capped, ageMs, stale: ctx.stale, source, blocked: ctx.blocked };
}

// ---- runQuery ----

const bad = detail => ({ error: 'BAD_QUERY', detail });
const unavailable = (field, reason) => ({ error: 'FIELD_UNAVAILABLE', field, reason });

// a field name -> { f } | { error }
function pickField(M, ctx, name) {
  if (typeof name !== 'string') return bad('a field must be a name');
  if (Object.prototype.hasOwnProperty.call(M.unavailable, name)) return unavailable(name, M.unavailable[name]);
  const f = Object.prototype.hasOwnProperty.call(M.fields, name) ? M.fields[name] : null;
  if (!f) return unavailable(name, 'the feed does not carry that');
  if (ctx.unavailable && ctx.unavailable.has(name)) {                                  // a reason this body gave (ctx.unavailableReasons) comes before the field's own
    const own = ctx.unavailableReasons && Object.hasOwn(ctx.unavailableReasons, name) ? ctx.unavailableReasons[name] : null;
    return unavailable(name, own || f.unavailableReason || 'the feed does not carry that');
  }
  return { f };
}

// one where item -> { get, pred, name, f } | { error }
function compileWhere(M, ctx, w) {
  if (!w || typeof w !== 'object') return bad('a filter must be { field, op, value }');
  const picked = pickField(M, ctx, w.field);
  if (picked.error) return picked;
  const f = picked.f, { op, value } = w;
  if (!ALL_OPS.includes(op)) return bad(`unknown operator ${String(op)}`);
  let v = value;
  if (f.values) {                                       // value-level availability: only some values can be answered at all
    const one = x => (typeof x === 'string' || finite(x)) && f.values.includes(String(x));
    const ok = op === 'eq' ? one(v) : op === 'in' ? Array.isArray(v) && v.every(one) : false;
    if (!ok) return unavailable(w.field, f.valuesReason);
    v = op === 'in' ? v.map(String) : String(v);
  }
  if (!f.ops.includes(op)) return bad(`${w.field} does not support ${op}`);
  if (f.compile) { const pred = f.compile(op, v, ctx); return pred.error ? pred : { name: w.field, f, pred }; }
  const get = f.get;
  if (f.type === 'number') {
    if ((op === 'between') ? !(Array.isArray(v) && v.length === 2 && v.every(finite)) : op === 'in' ? !(Array.isArray(v) && v.every(finite)) : !finite(v)) return bad(`${w.field} needs a number`);
    let pred;
    if (op === 'eq') pred = (r, c) => { const x = get(r, c); return x !== null && x === v; };
    else if (op === 'ne') pred = (r, c) => { const x = get(r, c); return x !== null && x !== v; };
    else if (op === 'gt') pred = (r, c) => { const x = get(r, c); return x !== null && x > v; };
    else if (op === 'lt') pred = (r, c) => { const x = get(r, c); return x !== null && x < v; };
    else if (op === 'between') pred = (r, c) => { const x = get(r, c); return x !== null && x >= v[0] && x <= v[1]; };
    else pred = (r, c) => { const x = get(r, c); return x !== null && v.includes(x); };
    return { name: w.field, f, pred };
  }
  const lower = s => s.toLowerCase();
  if (op === 'in') { if (!(Array.isArray(v) && v.every(x => typeof x === 'string'))) return bad(`${w.field} needs text`); }
  else if (typeof v !== 'string') return bad(`${w.field} needs text`);
  let pred;
  if (op === 'eq') { const q = lower(v); pred = (r, c) => { const x = get(r, c); return x !== null && lower(x) === q; }; }
  else if (op === 'ne') { const q = lower(v); pred = (r, c) => { const x = get(r, c); return x !== null && lower(x) !== q; }; }
  else if (op === 'prefix') { const q = lower(v); pred = (r, c) => { const x = get(r, c); return x !== null && lower(x).startsWith(q); }; }
  else { const set = new Set(v.map(lower)); pred = (r, c) => { const x = get(r, c); return x !== null && set.has(lower(x)); }; }
  return { name: w.field, f, pred };
}

const clampLimit = n => (finite(n) ? Math.min(10, Math.max(1, Math.floor(n))) : 5);

function buildItem(M, row, ctx, distMi) {
  const item = { id: M.id(row), lat: M.lat(row), lon: M.lon(row) };
  for (const [name, f] of Object.entries(M.fields)) item[name] = ctx.unavailable && ctx.unavailable.has(name) ? null : f.get(row, ctx);
  if (distMi !== undefined) item.distMi = distMi;
  return item;
}

function runQuery(records, q, ctx) {
  q = q || {}; ctx = ctx || {};
  const M = manifestOf(q.layer);
  if (!M) return bad('unknown layer');
  const op = q.op || 'list';
  if (!['count', 'list', 'max', 'min'].includes(op)) return bad(`unknown op ${String(op)}`);
  const area = q.area === undefined || q.area === null ? { type: 'world' } : q.area;
  const inside = areaTest(area);
  if (!inside) return bad('the area is not valid');
  if (q.where !== undefined && !Array.isArray(q.where)) return bad('where must be a list');

  const preds = [], used = new Map();                    // field name -> field, for the missing counts
  const use = (name, f) => { if (!f.noMissing && !used.has(name)) used.set(name, f); };
  for (const w of q.where || []) {
    const c = compileWhere(M, ctx, w);
    if (c.error) return c;
    preds.push(c.pred); use(c.name, c.f);
  }

  // an ordering or aggregate field: a number or text field the feed carries, and not a value-restricted one
  const orderField = name => {
    const p = pickField(M, ctx, name);
    if (p.error) return p;
    if (p.f.values) return unavailable(name, p.f.valuesReason);
    if (p.f.type === 'boolean') return bad(`${name} cannot be ordered or aggregated`);
    if (!p.f.ops.length) return bad(`${name} cannot be ordered or aggregated`);
    return p;
  };
  let sort = null;
  if (q.sort) {
    const s = q.sort;
    if (s.field === 'distance') {
      if (!s.from || !finite(s.from.lat) || !finite(s.from.lon)) return bad('sort by distance needs a point');
      sort = { distance: true, from: s.from };
    } else {
      const p = orderField(s.field);
      if (p.error) return p;
      if (s.dir !== 'asc' && s.dir !== 'desc') return bad('sort dir must be asc or desc');
      sort = { f: p.f, dir: s.dir };
      use(s.field, p.f);
    }
  }
  let aggField = null;
  if (op === 'max' || op === 'min') {
    const p = orderField(q.field);
    if (p.error) return p;
    if (p.f.type !== 'number') return bad(`${q.field} is not a number`);
    aggField = p.f; use(q.field, p.f);
  }
  let groupField = null;
  if (q.groupBy !== undefined && q.groupBy !== null) {
    const p = orderField(q.groupBy);
    if (p.error) return p;
    groupField = p.f; use(q.groupBy, p.f);
  }

  const matched = [], missing = {}, usedList = [...used];
  for (const [name] of usedList) missing[name] = 0;
  let inArea = 0;
  const nPred = preds.length;
  for (let i = 0; i < records.length; i++) {
    const row = records[i];
    if (row === null || typeof row !== 'object') continue;                                // a malformed row is skipped, never thrown on
    const lat = M.lat(row), lon = M.lon(row);
    if (!finite(lat) || !finite(lon) || !inside(lat, lon)) continue;
    inArea++;
    for (let k = 0; k < usedList.length; k++) if (usedList[k][1].get(row, ctx) === null) missing[usedList[k][0]]++;
    let ok = true;
    for (let k = 0; k < nPred; k++) if (!preds[k](row, ctx)) { ok = false; break; }
    if (ok) matched.push(row);
  }

  const result = { layer: q.layer, total: matched.length, inArea, items: [], missing, area, approx: q.approx !== undefined ? !!q.approx : !!area.approx, capped: !!ctx.capped };
  const idOf = M.id;
  if (op === 'list') {
    const limit = clampLimit(q.limit === undefined ? 5 : q.limit);
    let ordered = matched, dist = null;
    if (sort) {
      const keyed = matched.map(row => ({ row, id: String(idOf(row)), key: sort.distance ? haversineMi(sort.from.lat, sort.from.lon, M.lat(row), M.lon(row)) : sort.f.get(row, ctx) }));
      const sign = sort.dir === 'desc' ? -1 : 1;
      const strs = !sort.distance && sort.f.type === 'string';
      if (strs) for (const k of keyed) if (k.key !== null) k.key = String(k.key).toLowerCase();
      keyed.sort((a, b) => {
        if (a.key === null || b.key === null) return a.key === b.key ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : a.key === null ? 1 : -1;    // null last, either direction
        if (a.key !== b.key) return (a.key < b.key ? -1 : 1) * sign;
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      });
      ordered = keyed.map(k => k.row);
      if (sort.distance) dist = keyed;
    }
    for (let i = 0; i < ordered.length && i < limit; i++) result.items.push(buildItem(M, ordered[i], ctx, dist ? dist[i].key : undefined));
  } else if (op === 'max' || op === 'min') {
    let best = null, bestV = null, bestId = null;
    const sign = op === 'max' ? 1 : -1;
    for (const row of matched) {
      const v = aggField.get(row, ctx);
      if (v === null) continue;
      const id = String(idOf(row));
      if (best === null || (v - bestV) * sign > 0 || (v === bestV && id < bestId)) { best = row; bestV = v; bestId = id; }
    }
    result.value = bestV;
    if (best !== null) result.items.push(buildItem(M, best, ctx, sort && sort.distance ? haversineMi(sort.from.lat, sort.from.lon, M.lat(best), M.lon(best)) : undefined));
  }
  if (groupField) {
    const groups = {};
    for (const row of matched) { const v = groupField.get(row, ctx); if (v !== null) groups[String(v)] = (groups[String(v)] || 0) + 1; }
    result.groups = groups;
  }
  Object.defineProperty(result, 'matched', { value: matched, enumerable: false });       // the full matching set, for the follow-up
  Object.defineProperty(result, 'ctx', { value: ctx, enumerable: false });
  const military = Array.isArray(q.where) && q.where.some(w => w && w.field === 'military' && w.op === 'eq' && w.value === true);
  Object.defineProperty(result, 'feed', { value: military ? 'military' : q.layer, enumerable: false });     // which feed's age judges this answer: the military list for a military question
  return result;
}

// ---- follow-up memory ----

// Keeps the last result a tool spoke: the full matching rows, the layer, area and ctx. Expires KEEP_MS after it was kept, and is never served when the list's effective age
// (the freshness envelope's age when it was read plus the time since, core's clock both ways) is over MAX_SNAPSHOT_AGE_MS: a chain of refinements cannot keep stale planes alive,
// and the bridge's clock is never subtracted from core's. `readAt` (when core read the list), the feed that judges it ('military' after a military question or only_military,
// else the layer) and its envelope are kept from the first read through every refinement. Memory only.
function createFollowUp({ now } = {}) {
  const clock = typeof now === 'function' ? now : Date.now;
  let kept = null;

  const effectiveAge = (k, nowMs) => (k.env && finite(k.env.ageMs) && k.env.ageMs >= 0 ? k.env.ageMs : 0) + (nowMs - k.readAt);
  function usable(nowMs) {
    if (!kept) return { error: 'NO_FOLLOWUP', reason: 'empty' };
    if (nowMs - kept.keptAt > KEEP_MS) return { error: 'NO_FOLLOWUP', reason: 'expired' };
    if (effectiveAge(kept, nowMs) > MAX_SNAPSHOT_AGE_MS) return { error: 'NO_FOLLOWUP', reason: 'stale' };
    return null;
  }
  // the feed that judges this result and its envelope: a military question (or a refinement to military planes) is the military list's, whatever the first read was
  function judged(result, prev) {
    const feed = result.feed === 'military' ? 'military' : prev ? prev.feed : result.layer;
    const ctx = result.ctx || {};
    const env = prev && prev.feed === feed ? prev.env : (feed === 'military' ? ctx.milEnv : ctx.env) || null;
    return { feed, env };
  }
  function store(result, nowMs, prev) {
    const { feed, env } = judged(result, prev);
    kept = { layer: result.layer, area: result.area, approx: result.approx, ctx: result.ctx, matched: result.matched, inArea: result.inArea, keptAt: nowMs,
      readAt: prev ? prev.readAt : nowMs, feed, env, first: result.items[0] || null };
  }

  function keep(result, nowMs = clock()) {
    if (!result || result.error || !result.matched) return false;
    if (!result.matched.length) { kept = null; return false; }        // the last thing spoken was "none": there is no list to refine
    store(result, nowMs, null);
    return true;
  }

  // re-sorts or re-filters the kept rows (no request), then keeps that result again
  function refine(query, nowMs = clock()) {
    const u = usable(nowMs);
    if (u) return u;
    const res = runQuery(kept.matched, { op: 'list', ...(query || {}), layer: kept.layer, area: { type: 'world' } }, kept.ctx);
    if (res.error) return res;
    res.area = kept.area; res.inArea = kept.inArea; res.approx = kept.approx;
    res.listAgeMs = nowMs - kept.readAt;
    if (res.matched.length) store(res, nowMs, kept);
    res.env = aged(judged(res, kept).env, res.listAgeMs);                 // the feed's envelope as of now: its age at the first read plus the time since
    return res;
  }

  // the first item last spoken, for "show me that one"
  function first(nowMs = clock()) {
    const u = usable(nowMs);
    if (u) return u;
    if (!kept.first) return { error: 'NO_FOLLOWUP', reason: 'nothing spoken' };
    return { item: kept.first, layer: kept.layer, ctx: kept.ctx };
  }

  // what is kept, without touching it: for a follow-up that needs the layer and the area before it can build its query
  function peek(nowMs = clock()) {
    const u = usable(nowMs);
    if (u) return u;
    return { layer: kept.layer, area: kept.area, approx: kept.approx, ctx: kept.ctx, inArea: kept.inArea, size: kept.matched.length };
  }

  return { keep, refine, first, peek };
}

module.exports = { adapt, runQuery, createFollowUp, haversineMi, bboxOfCircle, matchesBbox, pointInArea, areaTest, shipClassOf, TRANSIT_MODES, STATIC_LAYERS, MANIFESTS, STALE_MS };
