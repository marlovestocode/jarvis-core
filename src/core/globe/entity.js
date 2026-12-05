// "What's this?": what a plane, ship, satellite, point, body or memory selected on the globe is, and what the globe is showing, from the same
// local bridges the wallpaper's cards read. Spec: jarvis-desktop docs/superpowers/specs/2026-12-01-entity-context-design.md §2 and §3.
//
//   describeEntity(sel, deps) -> Promise<Entity | Missing>
//     sel:  { kind, key, at?, sat? }     the selection captured at the start of the turn (view-state.js shape)
//     deps: { localBridges, home: { lat, lon } | null, now() }
//     Entity  = { kind, title, facts: Array<[label, value]>, notes: string[], sources: string[], ageMs: number | null, stale: boolean, env, lead: string }   (ageMs, stale and env: the freshness of that one contact, the feed's age plus its own row age)
//     Missing = { missing: true, kind, why: 'gone' | 'warming' | 'not-running' | 'off' | 'unconfigured' | 'old' | 'bad' }
//   describeView(state, deps) -> Promise<View>        never throws; a failed read becomes a note
//     View = { mode, where: 'home' | 'near-home' | 'place' | 'none', place, placeKind: 'state' | 'country' | 'sea' | 'coords' | null, staleLayers: string[] (counted layers whose data is stale), spanDeg, sizeText, layersOn, counts, capped, clause, notes }   (clause: one freshness clause for every counted layer that is old)
//   entityText(entity) -> string   viewText(view) -> string   missingLine(missing) -> string        (pure: the sentence templates)
//
// Rules this file keeps:
//   - the only requests are GETs through the local bridge client: /flights, /flights/aircraft, /flights/state, /flights/route, /ships, /ships/info
//     and /world. No url or host of its own, no timers, no files. A satellite, a body and a memory make no request at all
//   - a position is never said as coordinates: a named place, "near home" (within 30 miles of home), or whole degrees as the last resort.
//     No distance from home, no bearing
//   - a value a feed does not give is left out: no box, no zero (altitude 0 and ground speed 0 mean "not reported"). A read that failed is a
//     note, never a made-up fact. An entity is Missing only when no read gave anything
//   - everything a bridge sends is outside text: callsigns, registrations, names, destinations, statuses are held to a pattern or a whitelist,
//     and any other text is stripped of control characters, quotes and backticks and cut to 80 characters before it is used
//   - the spoken units are the questions spec's: feet to the nearest 100, knots, miles to the nearest 5, "magnitude 4.8", describeAge
const { adapt, runQuery, haversineMi } = require('./query');
const { normaliseDestination } = require('./destination');
const { placeOf, countryName } = require('./place');
const { bodyOf } = require('./bodies');
const { LAYER_IDS } = require('./view-state');
const { describeAge } = require('../knowledge/age');
const { cleanText: clean, titleCase, whyOf, missingLine, envelope, clause, awaitFreshPoll, WAKE_PICK } = require('./feed-words');

const M_PER_FT = 0.3048;
const MS_PER_KT = 0.514444;
const FT_PER_M = 3.28084;
const MI_PER_KM = 0.621371;
const MPH_PER_KMS = 2236.94;
const FPM_PER_MS = 196.8504;
const MI_PER_DEG = 69;
const COUNT_MAX_SPAN = 36;                  // counts need a radius of at most 1,250 miles (the query engine's limit): 36 degrees is 1,242
const QUAKE_NEAR_MI = 100;
const MAX_DEST = 20;                        // AIS destinations are 20 characters by protocol

// the military address blocks the flights bridge knows (US ADF7C8-AFFFFF, UK 43C000-43CFFF). Keep in step with MIL_BLOCKS in jarvis-desktop
// tools/flights-bridge.js: used when the aircraft read timed out, because the block is known from the address alone.
const milBlockOf = hex => { const n = parseInt(hex, 16); return n >= 0xadf7c8 && n <= 0xafffff ? 'US' : n >= 0x43c000 && n <= 0x43cfff ? 'GB' : null; };

const SQUAWK_WORDS = Object.freeze({ 7500: 'unlawful interference', 7600: 'radio failure', 7700: 'general emergency' });
const NAV_STATUS = Object.freeze(['UNDER WAY (ENGINE)', 'AT ANCHOR', 'NOT UNDER COMMAND', 'RESTRICTED MANOEUVRABILITY', 'CONSTRAINED BY DRAUGHT', 'MOORED', 'AGROUND', 'FISHING', 'UNDER WAY SAILING']);
// the ships bridge's classify() texts -> a noun; anything else is "vessel". Keep in step with classify() in tools/ships-bridge.js.
const TYPE_NOUN = Object.freeze({ CARGO: 'cargo ship', TANKER: 'tanker', PASSENGER: 'passenger ship', FISHING: 'fishing vessel', TUG: 'tug', 'TUG (TOWING)': 'tug', SAILING: 'sailing vessel',
  'PLEASURE CRAFT': 'pleasure craft', 'PILOT VESSEL': 'pilot vessel', 'SEARCH & RESCUE': 'search and rescue vessel', 'LAW ENFORCEMENT': 'law-enforcement vessel', MILITARY: 'vessel that broadcasts a military type' });
const CLASS_NOUN = Object.freeze({ cargo: 'cargo ship', tanker: 'tanker', passenger: 'passenger ship', fishing: 'fishing vessel', tug: 'tug', military: 'vessel that broadcasts a military type', pleasure: 'pleasure craft', other: 'vessel' });
const SAT_WORDS = Object.freeze({ starlink: 'a Starlink satellite', gps: 'a GPS satellite', weather: 'a weather satellite' });
const COMPASS = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'];

// what a layer is called when the view is described; the layers a view does not describe are silent (a test holds the two to LAYER_IDS)
const LAYER_WORDS = Object.freeze({ flights: 'planes', ships: 'ships', quakes: 'earthquakes', fires: 'wildfires', storms: 'storms', radar: 'weather radar', lightning: 'lightning', smoke: 'smoke',
  air: 'air quality', wind: 'wind', ocean: 'sea temperature', clouds: 'clouds', aurora: 'the aurora', volcanoes: 'volcanoes', iss: 'the space station', eclipse: 'eclipse paths',
  satellites: 'satellites', memory: 'memory', military: 'the military aircraft layer', radio: 'radio stations',
  imagery: 'satellite imagery', cables: 'undersea cables', datacenters: 'data centers', dams: 'dams', transit: 'transit', cyclones: 'storm tracks', gnss: 'GPS interference',
  launches: 'rocket launches', news: 'news', perimeters: 'fire perimeters' });
const SILENT_LAYERS = Object.freeze(['borders', 'states', 'cities', 'graticule', 'labels', 'arcs']);
const COUNTABLE = ['flights', 'ships', 'quakes', 'fires'];
const COUNT_WORDS = { flights: ['plane', 'planes', 'Planes', 'flights feed'], ships: ['ship', 'ships', 'Ships', 'ships feed'], quakes: ['earthquake', 'earthquakes', 'Earthquakes', 'quake feed'], fires: ['wildfire', 'wildfires', 'Wildfires', 'fire feed'] };

// ---- small helpers ----

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const finite = v => typeof v === 'number' && Number.isFinite(v);
const num = (v, lo, hi) => finite(v) && v >= lo && v <= hi;
const fmt = n => n.toLocaleString('en-US');
// "an": a vowel, or a letter said with a vowel sound before a digit, hyphen, space or slash (an F-16, an F/A-18, an M1)
const article = s => (/^[aeio]/i.test(s) || /^[fhlmnrsx][-\s0-9/]/i.test(s) ? 'an' : 'a');
// altitude to the nearest 100 ft and speed to the whole knot; a figure that rounds to zero is null (it is never said as "0 ft", "-0 ft" or "0 kt")
const ftOf = m => { const ft = Math.round(m / M_PER_FT / 100) * 100; return ft === 0 ? null : ft; };
const ktOf = ms => { const kt = Math.round(ms / MS_PER_KT); return kt === 0 ? null : kt; };
const compass = deg => COMPASS[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
const milesNear = d => (d < 3 ? 'under 5 miles' : `about ${Math.round(d / 5) * 5} miles`);
const missing = (kind, why) => ({ missing: true, kind, why });
const validAt = a => isObj(a) && num(a.lat, -90, 90) && num(a.lon, -180, 180);

// "over the North Atlantic Ocean", "near home", "at around 0° N, 122° E": how a place reads after a verb
function overPhrase(p, word = 'over') {
  if (p.nearHome) return 'near home';
  if (p.kind === 'coords') return p.text;
  return p.text ? `${word} ${p.text}` : null;
}

const normDeps = d => {
  const x = isObj(d) ? d : {};
  const h = x.home;
  return { localBridges: x.localBridges, home: isObj(h) && finite(h.lat) && finite(h.lon) ? { lat: h.lat, lon: h.lon } : null, now: typeof x.now === 'function' ? x.now : Date.now,
    sleep: typeof x.sleep === 'function' ? x.sleep : null, signal: x.signal || null };
};

// one client call; the client never throws, but a broken or missing one must not either
async function read(d, name, path, query) {
  try {
    const r = await d.localBridges.get(name, path, query);
    return isObj(r) ? r : { ok: false, reason: 'failed' };
  } catch { return { ok: false, reason: 'failed' }; }
}

const FEEDS = { flights: { bridge: 'flights', path: '/flights', rows: 'planes' }, ships: { bridge: 'ships', path: '/ships', rows: 'ships' } };

// the flights or ships snapshot -> { body, rows, ageMs, stale, env } | { why }. A snapshot past the ceiling (globe/feed-words.js CEILING_MS) is a failed read: { why: 'old' }.
// A stale read wakes the bridge: with a sleep and a health route in the deps it waits up to 3 s for the bridge's own data time to move and reads once more (R7, as the count and list tools do).
// A stale read with no known age never wakes (there is no instant to wait past). Only after that wait may a disconnected ships feed be called "not updating" (R4).
async function snapshot(d, layer) {
  const f = FEEDS[layer];
  const load = async () => {
    const res = await read(d, f.bridge, f.path);
    if (!res.ok) return { why: whyOf(res) };
    const b = res.body;
    if (!isObj(b)) return { why: 'bad' };
    if (b.configured === false) return { why: 'unconfigured' };
    const rows = b[f.rows];
    if (!Array.isArray(rows)) return { why: 'bad' };
    if (rows.length === 0) return { why: 'warming' };               // configured and empty: the first poll has not finished
    return { body: b, rows };
  };
  let got = await load();
  if (got.why) return got;
  let env = envelope(layer, got.body);
  let waited = false;
  if (env.stale && finite(env.answeredAt) && d.sleep && d.localBridges && typeof d.localBridges.health === 'function') {
    waited = true;
    const moved = await awaitFreshPoll({ name: f.bridge, since: env.answeredAt, pick: WAKE_PICK[layer], health: n => d.localBridges.health(n), sleep: d.sleep, now: d.now, signal: d.signal });
    if (moved) { const again = await load(); if (!again.why) { got = again; env = envelope(layer, got.body); } }
  }
  if (layer === 'ships' && waited) env = envelope('ships', got.body, { settled: true });
  if (env.tooOld) return { why: 'old' };
  return { body: got.body, rows: got.rows, ageMs: env.ageMs, stale: env.stale, env, settled: waited };
}

// how old one contact's data is: the feed's age plus the row's own age (its seconds are the 8th column of a plane's and a ship's row)
const contactEnv = (layer, snap, row) => (snap.body ? (row ? envelope(layer, snap.body, { ageS: row[7], settled: snap.settled === true }) : snap.env) : null);

const entity = (kind, title, parts) => ({ kind, title, facts: [], notes: [], sources: [], ageMs: null, stale: false, env: null, lead: '', ...parts });

// ---- flights ----

const STILL_LOADING = 'Aircraft details are still loading (the database downloads on the first lookup); ask again in a minute.';
const HEX6 = /^[0-9a-f]{6}$/i;
const REG_RE = /^[A-Z0-9-]{1,10}$/i;
const CODE_RE = /^[A-Z0-9]{3,4}$/;

// an airport -> "Name (IATA)" | "Name" | "IATA" | null
function airport(a) {
  if (!isObj(a)) return null;
  const name = clean(a.name);
  const code = [a.iata, a.icao].find(c => typeof c === 'string' && CODE_RE.test(c)) || '';
  return name && code ? `${name} (${code})` : name || code || null;
}

// the aircraft database's answer -> how the aircraft is described (spec §3.1's table)
function aircraftOf(hex, a, db, readOk, why) {
  const out = { phrase: null, facts: [], notes: [], colon: false };
  const loading = db === 'unavailable' || why === 'warming';
  const dbWords = loading ? 'the aircraft database is still loading' : "I can't read the aircraft database right now";
  const blockWords = code => {
    const c = code || milBlockOf(hex);
    return c === 'US' ? 'a US military block' : c === 'GB' ? 'a UK military block' : 'a military address block';
  };
  const byAddress = code => {                                   // a military block, and the database has not been read
    out.phrase = `a military aircraft by its address: its transponder address is in ${blockWords(code)}; ${dbWords}, so I can't say what type it is`;
    out.colon = true;
    out.facts.push(['military', 'by its address']);
    out.notes.push(loading ? STILL_LOADING : 'Aircraft details are not available right now.');
  };
  if (isObj(a) && a.source === 'block') {
    if (db === 'ready') {
      out.phrase = `an unlisted military aircraft: its transponder address is in ${blockWords(a.country)}, but the aircraft database has no entry for it, so I can't say what type it is`;
      out.colon = true;
      out.facts.push(['military', 'unlisted military aircraft']);
    } else byAddress(a.country);
  } else if (isObj(a) && a.source === 'hex') {
    const country = countryName(a.country);
    out.phrase = 'an aircraft that is not in the aircraft database' + (country ? `; its address is registered to ${country}` : '');
    out.colon = !!country;
  } else if (isObj(a)) {
    const model = clean(a.model), type = typeof a.type === 'string' && /^[A-Z0-9-]{2,6}$/i.test(a.type.trim()) ? a.type.trim().toUpperCase() : '';
    const reg = typeof a.reg === 'string' && REG_RE.test(a.reg.trim()) ? a.reg.trim() : '';
    const owner = a.owner ? titleCase(clean(a.owner)) : '';
    const military = a.military === true;
    let base;
    if (model) base = `${article(model)} ${model}${military ? ', a military aircraft' : ''}`;
    else if (type) base = military ? `a military aircraft of type ${type}` : `an aircraft of type ${type}`;
    else base = military ? 'a military aircraft' : 'an aircraft';
    const details = [reg && `registration ${reg}`, owner && `operated by ${owner}`].filter(Boolean);
    out.phrase = base + (details.length ? ` (${details.join(', ')})` : '');
    if (model || type) out.facts.push(['aircraft', (model || type) + (reg ? `, registration ${reg}` : '')]);
    if (owner) out.facts.push(['operator', owner]);
    if (military) out.facts.push(['military', 'yes']);
  } else if (readOk && db === 'ready') {
    out.phrase = "an aircraft with no entry in the aircraft database, and I can't place its address";
  } else if (milBlockOf(hex)) {
    byAddress(null);
  } else {
    out.notes.push(loading || !readOk && why === 'warming' ? STILL_LOADING : 'Aircraft details are not available right now.');
  }
  return out;
}

async function describeFlight(sel, d) {
  if (!HEX6.test(sel.key)) return missing('flight', 'bad');             // not an address: nothing to ask the bridges
  const hex = sel.key.toLowerCase();
  const snap = await snapshot(d, 'flights');
  if (snap.why === 'off') return missing('flight', 'off');
  const row = snap.rows ? snap.rows.find(r => Array.isArray(r) && String(r[0]).toLowerCase() === hex) || null : null;
  const callsign = row && typeof row[1] === 'string' ? row[1].trim().toUpperCase() : '';
  const asked = /^[A-Z0-9]{3,8}$/.test(callsign);
  const [ac, st, rt] = await Promise.all([
    read(d, 'flights', '/flights/aircraft', { icao24: hex }),
    read(d, 'flights', '/flights/state', { icao24: hex }),
    asked ? read(d, 'flights', '/flights/route', { callsign }) : null,
  ]);
  const acRead = ac.ok && isObj(ac.body);
  const a = acRead && isObj(ac.body.aircraft) ? ac.body.aircraft : null;
  const state = st.ok && isObj(st.body) && isObj(st.body.state) ? st.body.state : null;
  const routeOk = !!(rt && rt.ok && isObj(rt.body));
  const route = routeOk && isObj(rt.body.route) ? rt.body.route : null;
  if (!row && !state && !a) return missing('flight', snap.why || 'gone');

  const title = /^[A-Z0-9]{1,8}$/.test(callsign) ? callsign : hex.toUpperCase();
  const notes = [], facts = [['callsign', title]], sources = [];
  const ac2 = aircraftOf(hex, a, acRead ? ac.body.db : null, acRead, acRead ? null : whyOf(ac));
  facts.push(...ac2.facts);
  notes.push(...ac2.notes);

  let routeText = null;
  if (asked && !routeOk) notes.push('The route is not available right now.');
  else if (asked && !route) notes.push("I don't have a route for this callsign.");
  else if (route) {
    const from = airport(route.origin), to = airport(route.dest);
    if (from && to) { routeText = `from ${from} to ${to}`; facts.push(['route', routeText]); }
    else notes.push("I don't have a route for this callsign.");
  }

  const sentences = [];
  let first = true;
  const subj = () => { if (first) { first = false; return title; } return 'It'; };
  if (ac2.phrase) {
    const inline = routeText && !ac2.colon;
    sentences.push(`${subj()} is ${ac2.phrase}${inline ? `, flying ${routeText}, the scheduled route for that callsign` : ''}.`);
    if (routeText && !inline) sentences.push(`The scheduled route for that callsign is ${routeText}.`);
  } else if (routeText) sentences.push(`The scheduled route for ${title} is ${routeText}.`);

  if (row) {
    // the bridge writes 0 for "none reported", so a raw 0 is left out; so is anything that rounds to 0 (under 50 ft, under half a knot):
    // the bridge drops planes on the ground, so a figure that small is not a height or a speed worth saying
    const alt = finite(row[4]) && row[4] !== 0 ? ftOf(row[4]) : null;
    const kt = finite(row[6]) && row[6] !== 0 ? ktOf(row[6]) : null;
    const bits = [];
    if (alt !== null) facts.push(['altitude', `${fmt(alt)} ft`]);
    if (kt !== null) facts.push(['speed', `${kt} kt`]);
    if (alt !== null || kt !== null) bits.push([alt !== null && `at ${fmt(alt)} ft`, kt !== null && `doing ${kt} kt`].filter(Boolean).join(' '));
    if (finite(row[5]) && !(row[5] === 0 && row[6] === 0)) { const w = compass(row[5]); facts.push(['heading', w]); bits.push(`heading ${w}`); }     // track 0 with speed 0 is the bridge's "none", not north
    if (state && finite(state.vrate)) {
      const fpm = state.vrate * FPM_PER_MS;
      const v = Math.abs(fpm) < 100 ? 'level' : `${fpm > 0 ? 'climbing' : 'descending'} at ${fmt(Math.round(Math.abs(fpm) / 100) * 100)} ft/min`;
      facts.push(['vertical', v]);
      bits.push(v === 'level' ? 'flying level' : v);
    }
    const p = finite(row[2]) && finite(row[3]) ? placeOf(row[2], row[3], { home: d.home }) : null;
    const over = p && overPhrase(p);
    if (over) { facts.push(['over', p.nearHome ? 'near home' : p.text]); bits.push(over); }
    if (bits.length) sentences.push(`${subj()} is ${bits.join(', ')}.`);
  } else if (snap.why === 'old') notes.push("The flights feed is too old to say where it is now.");
  else if (snap.why) notes.push("I can't read the flight positions right now, so I can't say where it is, how high or how fast it is.");
  else notes.push("That plane is no longer in the flights feed, so I can't say where it is now.");

  const sq = state && typeof state.squawk === 'string' ? state.squawk : null;
  if (sq && Object.hasOwn(SQUAWK_WORDS, sq)) {                       // only the three emergency codes are information
    facts.push(['squawk', `${sq} (${SQUAWK_WORDS[sq]})`]);
    sentences.push(`${subj()} is squawking ${sq} (${SQUAWK_WORDS[sq]}).`);
  }
  if (row || state) sources.push('flights feed');
  if (a) sources.push('aircraft database');
  if (route && routeText) sources.push('route database');
  const env = contactEnv('flights', snap, row);
  return entity('flight', title, { facts, notes, sources, ageMs: env ? env.ageMs : null, stale: !!(row && env && env.stale), env, lead: sentences.join(' ') || `I only have limited details on ${title}.` });
}

// ---- ships ----

const NAME_RE = /^[A-Za-z0-9 .'&/-]{1,20}$/;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const two = n => String(n).padStart(2, '0');
const etaText = ms => { const t = new Date(ms); return `${MONTHS[t.getUTCMonth()]} ${t.getUTCDate()}, ${two(t.getUTCHours())}:${two(t.getUTCMinutes())} UTC`; };
const feetOf = m => Math.round(m * FT_PER_M);

function shipType(inf, row) {
  const text = inf && typeof inf.typeText === 'string' ? inf.typeText.trim() : '';
  const code = inf && inf.typeCode != null ? inf.typeCode : row && finite(row[6]) && row[6] !== 0 ? row[6] : null;
  if (text && Object.hasOwn(TYPE_NOUN, text)) return TYPE_NOUN[text];
  if (code === null || !finite(+code) || +code === 0) return null;                       // 0 and none: no static report heard yet
  if (inf && inf.typeCode != null && text) return 'vessel';                              // the bridge named a type this table does not know
  const c = Math.round(+code), tens = Math.floor(c / 10);
  if (!(c >= 20 && c <= 99)) return 'vessel';
  const cls = tens === 7 ? 'cargo' : tens === 8 ? 'tanker' : tens === 6 ? 'passenger' : { 30: 'fishing', 31: 'tug', 32: 'tug', 35: 'military', 36: 'pleasure', 37: 'pleasure', 52: 'tug', 55: 'military' }[c] || 'other';
  return CLASS_NOUN[cls];
}

// a destination text -> "port code FIKTK" | "Houston" | null (none heard or a placeholder)
function destinationText(raw) {
  const n = normaliseDestination(typeof raw === 'string' ? raw : null);
  if (!n) return null;
  if (n.locode) return `port code ${n.locode}`;
  const name = n.name.replace(/[^A-Z0-9 .'/&-]/g, '').replace(/\s+/g, ' ').trim().slice(0, MAX_DEST).trim();
  return name ? titleCase(name) : null;
}

async function describeShip(sel, d) {
  if (!/^\d{9}$/.test(sel.key)) return missing('ship', 'bad');           // not an MMSI: nothing to ask the bridges (a plane key that is not an address is 'bad' too)
  const mmsi = sel.key;
  const [snap, info] = await Promise.all([snapshot(d, 'ships'), read(d, 'ships', '/ships/info', { mmsi })]);
  if (snap.why === 'off') return missing('ship', 'off');
  const row = snap.rows ? snap.rows.find(r => Array.isArray(r) && String(r[0]) === mmsi) || null : null;
  const infoRead = info.ok && isObj(info.body);
  const inf = infoRead && isObj(info.body.ship) ? info.body.ship : null;
  if (!row && !inf) return missing('ship', snap.why || 'gone');

  const notes = [], facts = [], sources = [], sentences = [];
  const rawName = typeof (inf && inf.name) === 'string' && inf.name.trim() ? inf.name.trim() : row && typeof row[1] === 'string' ? row[1].trim() : '';
  const name = NAME_RE.test(rawName) ? rawName : null;
  const noun = shipType(inf, row);
  const nounText = noun || 'vessel', unknownType = noun === null;
  const tail = unknownType ? " whose type I haven't heard yet" : '';
  const unknownTypeFirst = () => unknownType;
  const flagCode = typeof (inf && inf.flag) === 'string' && inf.flag ? inf.flag : row && typeof row[9] === 'string' ? row[9] : '';
  const flag = /^[A-Za-z]{2}$/.test(flagCode) ? flagCode.toUpperCase() : null;
  const country = flag ? countryName(flag) : null;
  const flagPhrase = flag ? `${unknownTypeFirst() ? ',' : ''}${country ? ` flagged in ${country}` : ` (flag ${flag})`}` : '';
  facts.push(['name', name || `MMSI ${mmsi}`]);
  facts.push(['type', noun || "type not heard yet"]);
  if (flag) facts.push(['flag', country || flag]);
  sentences.push(name ? `${name} is ${article(nounText)} ${nounText}${tail}${flagPhrase}.` : `An unnamed ${nounText} (MMSI ${mmsi})${tail}${flagPhrase}.`);

  if (row) {
    const bits = [];
    const sog = finite(row[5]) && row[5] >= 0 ? row[5] : null;
    if (sog !== null) {
      const kt = ktOf(sog);
      if (kt !== null) {
        facts.push(['speed', `${kt} kt`]);
        let s = `moving at ${kt} kt`;
        if (finite(row[4]) && row[4] >= 0 && row[4] < 360) { const w = compass(row[4]); facts.push(['course', w]); s += ` heading ${w}`; }
        bits.push(s);
      } else { facts.push(['speed', 'stopped or not reporting a speed']); bits.push('stopped or not reporting a speed'); }
    }
    const nav = inf && typeof inf.navStatus === 'string' && NAV_STATUS.includes(inf.navStatus) ? inf.navStatus.toLowerCase() : null;
    if (nav) { facts.push(['status', nav]); bits.push(nav); }
    const p = finite(row[2]) && finite(row[3]) ? placeOf(row[2], row[3], { home: d.home }) : null;
    const where = p && overPhrase(p, 'in');
    if (where) { facts.push(['in', p.nearHome ? 'near home' : p.text]); bits.push(where); }
    if (bits.length) sentences.push(`It is ${bits.join(', ')}.`);
  } else if (snap.why === 'old') notes.push("The ships feed is too old to say where it is now.");
  else if (snap.why) notes.push("I can't read the ship positions right now, so I can't say where it is or how fast it is moving.");
  else notes.push("That ship is no longer in the ships feed, so I can't say where it is now.");

  // the destination: from the details when they answered, else from the snapshot's table (a bridge that predates it has none)
  let rawDest = null, destKnown = false;
  if (inf) { rawDest = inf.dest; destKnown = true; }
  else if (row && Array.isArray(snap.body.dests) && finite(row[8])) { rawDest = row[8] > 0 ? snap.body.dests[row[8] - 1] : null; destKnown = true; }
  const dest = destKnown ? destinationText(rawDest) : null;
  const eta = inf && finite(inf.eta) && inf.eta > 0 ? etaText(inf.eta) : null;
  if (dest) {
    facts.push(['destination', dest]);
    if (eta) facts.push(['eta', eta]);
    sentences.push(`Its AIS destination is ${dest}${eta ? `, with an ETA of ${eta} as the crew entered it` : ''}.`);
  } else if (destKnown) sentences.push('It reports no destination.');
  if (!dest && eta) { facts.push(['eta', eta]); sentences.push(`Its ETA is ${eta}, as the crew entered it.`); }

  if (inf) {
    const len = finite(inf.length) && inf.length > 0 ? feetOf(inf.length) : null, beam = finite(inf.beam) && inf.beam > 0 ? feetOf(inf.beam) : null;
    const dr = finite(inf.draught) && inf.draught > 0 ? feetOf(inf.draught) : null;
    const dims = len && beam ? `${fmt(len)} ft long and ${fmt(beam)} ft wide` : len ? `${fmt(len)} ft long` : beam ? `${fmt(beam)} ft wide` : null;
    const parts = [dims && `It is ${dims}`, dr && (dims ? `with a draught of ${fmt(dr)} ft` : `It has a draught of ${fmt(dr)} ft`)].filter(Boolean);
    if (parts.length) { facts.push(['size', [dims, dr && `draught ${fmt(dr)} ft`].filter(Boolean).join(', ')]); sentences.push(parts.join(', ') + '.'); }
  } else if (!infoRead) notes.push('Ship details are not available right now.');
  if (row) sources.push('ships feed');
  if (inf && !sources.includes('ships feed')) sources.push('ships feed');
  const env = contactEnv('ships', snap, row);
  return entity('ship', name || `MMSI ${mmsi}`, { facts, notes, sources, ageMs: env ? env.ageMs : null, stale: !!(row && env && env.stale), env, lead: sentences.join(' ') });
}

// ---- satellites, points, bodies, memories ----

function describeSatellite(sel, d) {
  if (!/^\d{1,9}$/.test(sel.key)) return missing('satellite', 'bad');
  const title = `NORAD ${sel.key}`;
  const sat = isObj(sel.sat) ? sel.sat : null;
  const facts = [], notes = ["I can't read the satellite catalogue from here, so I don't have its name."];
  const group = sat && Object.hasOwn(SAT_WORDS, sat.group) ? SAT_WORDS[sat.group] : 'a satellite';
  let lead;
  if (sat && num(sat.altKm, 0, 100000) && num(sat.speedKmS, 0, 20) && num(sat.periodMin, 1, 100000) && num(sat.inclDeg, 0, 180)) {
    const miles = sat.altKm * MI_PER_KM;
    const orbit = sat.periodMin > 1300 && sat.inclDeg < 15 ? 'geostationary orbit' : miles < 1240 ? 'low Earth orbit' : 'medium Earth orbit';     // the page's own rule
    const alt = fmt(Math.round(miles / 10) * 10), speed = fmt(Math.round(sat.speedKmS * MPH_PER_KMS / 100) * 100);
    const period = sat.periodMin < 180 ? `${Math.round(sat.periodMin)} minutes` : `about ${Math.round(sat.periodMin / 60)} hours`;
    facts.push(['group', group], ['orbit', orbit], ['altitude', `${alt} miles`], ['speed', `${speed} mph`], ['period', period], ['tilt', `${Math.round(sat.inclDeg)}°`]);
    lead = `${title} is ${group} in ${orbit}, about ${alt} miles up and moving about ${speed} mph (one orbit takes ${period}, tilted ${Math.round(sat.inclDeg)}° to the equator).`;
  } else lead = `${title} is ${group}. I don't have its orbit details yet.`;
  if (validAt(sel.at)) {
    const p = placeOf(sel.at.lat, sel.at.lon, { home: d.home });
    const over = overPhrase(p);
    if (over) { facts.push(['over', p.nearHome ? 'near home' : p.text]); lead += ` As of its last update it is ${over}.`; }
  }
  return entity('satellite', title, { facts, notes, sources: ['view state'], lead });
}

async function describePoint(sel, d) {
  if (!validAt(sel.at)) return missing('point', 'bad');
  const { lat, lon } = sel.at;
  const p = placeOf(lat, lon, { home: d.home });
  const where = overPhrase(p);
  const facts = [['place', p.nearHome ? 'near home' : p.text]], sources = ['view state'];
  let lead = `That's a spot ${where}.`;
  if (p.nearHome) return entity('point', 'a spot near home', { facts, sources, lead });       // one distance to a fixed quake would be a circle round home
  const res = await read(d, 'world', '/world');
  const w = res.ok && isObj(res.body) ? res.body : null;
  if (w && Array.isArray(w.quakes)) {                              // a feed that is down or has nothing loaded says nothing either way
    sources.push('quake feed');
    let best = null, bestD = Infinity;
    for (const q of w.quakes) {
      if (!isObj(q) || !finite(q.lat) || !finite(q.lon) || !finite(q.mag)) continue;
      const dist = haversineMi(lat, lon, q.lat, q.lon);
      if (dist <= QUAKE_NEAR_MI && dist < bestD) { best = q; bestD = dist; }
    }
    const staleNote = clause([envelope('quakes', w)]);                 // the quake feed's age, said once at the end of the quake sentence
    let sentence;
    if (best) {
      const t = finite(w.t) ? w.t : d.now();
      const age = finite(best.time) ? `, ${describeAge(Math.max(0, t - best.time))}` : '';
      const depthMi = finite(best.depthKm) && best.depthKm >= 0 ? Math.round(best.depthKm * MI_PER_KM) : null;
      const depth = depthMi === null ? '' : depthMi === 0 ? ' and very shallow' : ` and ${fmt(depthMi)} ${depthMi === 1 ? 'mile' : 'miles'} deep`;   // never "0 miles deep"
      const place = clean(best.place);
      sentence = `The nearest earthquake in the last 48 hours was magnitude ${best.mag.toFixed(1)}${age}, ${milesNear(bestD)} away${depth}${place ? ` ("${place}")` : ''}${staleNote}.`;
      facts.push(['quake', `magnitude ${best.mag.toFixed(1)}, ${milesNear(bestD)} away`]);
    } else sentence = `There was no earthquake of magnitude 4.5 or more within ${QUAKE_NEAR_MI} miles in the last 48 hours${staleNote}.`;
    lead += ' ' + sentence;
  }
  return entity('point', 'a spot', { facts, sources, lead });
}

function describeBody(sel, d) {
  const key = sel.key;
  if (key === 'earth' && validAt(sel.at)) return describePoint(sel, d);
  if (key === 'earth') return entity('body', 'Earth', { facts: [['name', 'Earth']], sources: ['view state'], lead: "That's the Earth, seen from space." });
  const b = bodyOf(key);
  if (!b) return entity('body', 'a body', { sources: ['view state'], lead: "That's something in the solar-system view that I don't have facts on." });
  const kind = b.kind === 'moon' && b.name === 'the Moon' ? '' : `, ${article(b.kind)} ${b.kind}`;
  return entity('body', b.name, { facts: [['name', b.name], ['kind', b.kind]], sources: ['view state'],
    lead: `That's ${b.name}${kind}. I can't work out where it is today from here; the globe shows it at its real position for today.` });
}

const describeMemory = () => entity('memory', 'a memory', { sources: ['view state'], lead: "That's one of your memories on the globe." });

const KINDS = Object.freeze({ flight: describeFlight, ship: describeShip, satellite: describeSatellite, point: describePoint, body: describeBody, memory: describeMemory });

// sel: the selection captured at turn start. Resolves by kind and key; never by whatever is selected now.
async function describeEntity(sel, deps) {
  const d = normDeps(deps);
  if (!isObj(sel) || typeof sel.kind !== 'string' || typeof sel.key !== 'string') return missing('unknown', 'bad');
  if (!Object.hasOwn(KINDS, sel.kind)) return missing(sel.kind, 'bad');
  return KINDS[sel.kind](sel, d);
}

// ---- the view ----

function sizeText(span) {
  if (span >= 100) return 'showing the whole Earth';
  const mi = span * MI_PER_DEG;
  if (mi < 50) return 'under 50 miles across';
  const step = mi >= 1000 ? 100 : 50;
  return `about ${fmt(Math.round(mi / step) * step)} miles across`;
}

// why a layer could not be counted -> the note
function layerNote(layer, why) {
  const [, , noun, feed] = COUNT_WORDS[layer];
  switch (why) {
    case 'warming': return `${noun} are on but the ${feed} is still warming up.`;
    case 'off': return `${noun} are on but online lookups are off, so I can't count what is in view.`;
    case 'unconfigured': return `${noun} are on but the ${feed} is not set up.`;
    case 'bad': return `${noun} are on but the ${feed} answered badly.`;
    case 'old': return `${noun} are on but the ${feed} is too old to count what is in view.`;
    default: return `${noun} are on but I can't read the ${feed} right now.`;
  }
}

// counts what is on, in a circle round the centre as wide as the view
async function countView(state, on, d, view) {
  const wanted = COUNTABLE.filter(l => on.has(l));
  if (!wanted.length) return;
  const c = state.center;
  const area = { type: 'radius', lat: c.lat, lon: c.lon, mi: state.spanDeg / 2 * MI_PER_DEG, name: 'view', approx: false };
  const needWorld = wanted.includes('quakes') || wanted.includes('fires');
  const [fl, sh, wr] = await Promise.all([
    wanted.includes('flights') ? snapshot(d, 'flights') : null,
    wanted.includes('ships') ? snapshot(d, 'ships') : null,
    needWorld ? read(d, 'world', '/world') : null,
  ]);
  const world = wr && (wr.ok && isObj(wr.body) ? { body: wr.body } : { why: wr.ok ? 'bad' : whyOf(wr) });
  const counts = {}, envs = [];
  view.staleLayers = [];
  for (const layer of wanted) {
    const got = layer === 'flights' ? fl : layer === 'ships' ? sh : world;
    let body = got && got.body, why = got && got.why;
    if (body && (layer === 'quakes' || layer === 'fires')) {
      const list = layer === 'quakes' ? body.quakes : body.fires;
      if (list === null) why = 'warming'; else if (!Array.isArray(list) && !isObj(list)) why = 'bad';
    }
    if (why || !body) { view.notes.push(layerNote(layer, why || 'bad')); continue; }
    try {
      const a = adapt(layer, body);
      const res = runQuery(a.records, { layer, op: 'count', area }, a.ctx);
      if (res.error) { view.notes.push(layerNote(layer, 'bad')); continue; }
      counts[layer] = res.total;
      if (res.capped) view.capped.push(layer);
      const env = got.env || a.ctx.env;
      envs.push(env);
      if (env && env.stale === true) view.staleLayers.push(layer);     // the view summary leaves a stale count out (plan 22)
    } catch { view.notes.push(layerNote(layer, 'bad')); }
  }
  view.counts = Object.keys(counts).length ? counts : null;
  view.clause = clause(envs);                                   // one clause for every counted layer that is old, said on the "In view" sentence
}

async function describeView(state, deps) {
  const d = normDeps(deps);
  const view = { mode: null, where: 'none', place: null, placeKind: null, staleLayers: [], spanDeg: null, sizeText: null, layersOn: [], counts: null, capped: [], clause: '', notes: [] };
  try {
    if (!isObj(state) || typeof state.mode !== 'string') return view;
    view.mode = state.mode;
    const on = new Set((Array.isArray(state.layers) ? state.layers : []).filter(l => typeof l === 'string'));
    view.layersOn = LAYER_IDS.filter(id => on.has(id));
    if (state.mode === 'system' || state.mode === 'memory') return view;           // no Earth view
    const span = finite(state.spanDeg) ? state.spanDeg : null;
    const c = isObj(state.center) && finite(state.center.lat) && finite(state.center.lon) ? state.center : null;
    view.spanDeg = span;
    view.sizeText = span === null ? null : sizeText(span);
    if (state.mode === 'home') view.where = 'home';                                 // the centre is home: nothing to name
    else if (c) {
      const p = placeOf(c.lat, c.lon, { home: d.home });
      if (p.nearHome) view.where = 'near-home';
      else if (p.text) { view.where = 'place'; view.place = p.text; view.placeKind = p.kind; }
    }
    if (c && span !== null) {
      if (span <= COUNT_MAX_SPAN) await countView({ center: c, spanDeg: span }, on, d, view);
      else if (COUNTABLE.some(l => on.has(l))) view.notes.push('The view is too wide to count what is in view; ask me how many planes are over a country.');
    }
  } catch { view.notes.push("I couldn't work out everything the globe is showing."); }
  return view;
}

// ---- words ----

function entityText(e) {
  if (!isObj(e)) return '';
  if (e.missing) return missingLine(e);
  let lead = e.lead || '';
  if (e.stale) {
    const env = isObj(e.env) ? e.env : { feed: e.kind === 'ship' ? 'ships' : 'flights', ageMs: e.ageMs };
    const said = clause([{ ...env, stale: true }]);
    lead = /\.$/.test(lead) ? lead.slice(0, -1) + said + '.' : lead + said;
  }
  return [lead, ...(Array.isArray(e.notes) ? e.notes : [])].filter(Boolean).join(' ');
}

const joinList = a => (a.length <= 1 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`);

function countItem(layer, n, capped) {
  const [one, many] = COUNT_WORDS[layer];
  const quake = layer === 'quakes' ? ' (last 48 hours)' : '';
  const fire = layer === 'fires' ? ' (US fire feed)' : '';
  if (n === 0 && !capped) return layer === 'fires' ? 'no wildfires in the US fire feed' : `no ${many}${quake}`;
  return `${capped ? 'at least ' : ''}${fmt(n)} ${n === 1 ? one : many}${quake}${fire}`;
}

function viewText(v) {
  if (!isObj(v) || typeof v.mode !== 'string') return "I don't know what the globe is showing.";
  if (v.mode === 'system') return 'The globe is showing the solar system or the Moon, not the Earth, so there is no ground view to describe.';
  if (v.mode === 'memory') return 'The globe is showing the memory explorer, not the Earth.';
  const size = v.sizeText ? `, ${v.sizeText}` : '';
  const out = [];
  if (v.mode === 'home') out.push(`The globe is on the home view${size}.`);
  else if (v.where === 'near-home') out.push(`The globe is looking near home${size}.`);
  else out.push(`The globe is looking at ${v.place || 'the Earth'}${size}.`);
  const spoken = LAYER_IDS.filter(id => Array.isArray(v.layersOn) && v.layersOn.includes(id) && Object.hasOwn(LAYER_WORDS, id)).map(id => LAYER_WORDS[id]);
  out.push(spoken.length ? `Layers on: ${spoken.join(', ')}.` : 'No data layers are on.');
  if (isObj(v.counts)) {
    const items = COUNTABLE.filter(l => finite(v.counts[l])).map(l => countItem(l, v.counts[l], Array.isArray(v.capped) && v.capped.includes(l)));
    if (items.length) out.push(`In view: ${joinList(items)}${typeof v.clause === 'string' ? v.clause : ''}.`);
  }
  out.push(...(Array.isArray(v.notes) ? v.notes : []));
  return out.join(' ');
}

module.exports = { describeEntity, describeView, entityText, viewText, missingLine, LAYER_WORDS, SILENT_LAYERS };
