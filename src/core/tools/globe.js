// "How many planes are over Texas?" and "what's this?": the tools that ask the globe's live feeds (globe_count, globe_list, globe_followup,
// globe_whats_this, globe_launches, globe_track, globe_filter_flights; the drawing tools globe_outline, globe_distance, globe_pin, globe_circle and globe_clear are in tools/globe-draw.js and follow these).
// They read the wallpaper's local bridges through the plan-01 client (one request per question; a follow-up makes none), run the query
// engine (src/core/globe/query.js) and speak the result in feet, knots and miles. Spec: jarvis-desktop
// docs/superpowers/specs/2026-12-01-globe-questions-design.md §5 to §10; globe_whats_this: 2026-12-01-entity-context-design.md §4 to §6.
//
// Rules this file keeps:
//   - the result is a string: the whole answer (lead and lines) is quoted as source data, because it holds outside text (callsigns, ship names,
//     destinations, quake and fire text). Each text field is cut down to what it needs before use (sanitising, §10). Failure lines are plain, and
//     all start "Could not", so the guard reads them as soft failures.
//   - a filter the feed cannot answer is an error naming the reason; it is never dropped. The tool validates the nested filter itself
//     (the registry checks only that it is an object).
//   - home never goes into a result, an event or a URL. Near me says "within 60 miles of home"; at most ONE distance figure is spoken, for the
//     first item only, and only when the list is about distance (rounded to 5 miles, "within 30 miles of home" when closer). Distances from a
//     named place are public and each is spoken.
//   - reading never touches the wallpaper. Only show: true emits one `select` (flights and ships), and the answer is checked against the view state the
//     wallpaper posts back: 'selected' only when the page says so within 3 s, else 'can't confirm' (never a claim it worked).
//   - globe_whats_this reads only ctx.globe, the snapshot the orchestrator took when the question was asked (never the live view state, except when a
//     tool is called outside a turn: no ctx.turn). The snapshot holds the exact view centre, so it is never put in a result.
//   - globe_track is TRUSTED (not untrusted): it echoes only ids it validated itself (a callsign or an MMSI the model gave, matched against a pattern) and fixed
//     sentences, never a bridge field. It reads /flights (to find the icao24 of a callsign) and /ships/info (to check an MMSI exists), says nothing from them, emits
//     one `track` op and says "tracking" only when the view state's selection shows the same kind and key with tracked true (track-trails design, voice).
//   - globe_filter_flights is TRUSTED too and reads no bridge: it emits one `reset` then one `filter` op per argument (ids and numbers only, validated here; the airline is resolved to its
//     callsign prefix in core), and says only that it ASKED the globe: the events are not atomic and the page does not report a filter back, so it never claims the globe shows it. Plan 11.
//   - a military question (`military` true) is read from the bridge's military feed (body.mil): its freshness is body.mil.age, and while the bridge serves only that feed
//     (source 'adsb.lol-mil-only': no OpenSky login or OpenSky down) every other plane question says it cannot see civil planes. Plan 11, spec §4 "The question field and the source".
//   - how old an answer's data is, is globe/feed-words.js (plan 25, spec §13): every read gets a freshness envelope from the bridge's own ages, at most one clause is added per answer (nothing when the data
//     is fresh), a paused bridge is woken and waited for up to 3 s before an old answer is given, and planes or ships past 30 minutes are refused ("Could not answer: ..."). A stale answer is still a real,
//     quoted answer; a refusal is plain and starts "Could not" so the guard reads it as a soft failure. radio_play and radio_stop make no freshness claim: they say what the page confirmed.
//   - globe_launches reads the world bridge's /world/layer?name=launches (launches spec, Voice) and nothing else: no home, no coordinates, no distance in the
//     answer. Names are cut down to safe words; times are the PC's local time; "NET" is always said as "no earlier than".
//   - radio_play (radio spec, Voice) is the one tool that both reads a bridge list (station names: outside text, so it is untrusted and its answer is quoted) and sends an op. It reads
//     /world/radio (never an address: core's route table has no `id`), picks the best station, emits `radio { rid }` (or `radio_near { genre }`: core never searches near home) and says
//     what the wallpaper's view state shows: a snapshot of the state's `at` and `radio` is taken BEFORE the emit and only a NEWER state that shows the radio change counts, so the radio
//     that was already playing can never confirm a new one. radio_stop is trusted (a fixed sentence) and reads no bridge. No coordinates, distance, address or home in any line.
const { adapt, runQuery, createFollowUp, haversineMi, areaTest } = require('../globe/query');
const { resolveArea, refPoint } = require('../globe/area');
const { normaliseDestination } = require('../globe/destination');
const { describeAge } = require('../knowledge/age');
const { airlineCode, airlineName } = require('../globe/airlines');
const entityDefault = require('../globe/entity');
const { cleanText, safeWords, whyOf, missingLine, envelope, clause, tooOldLine, milOnlyLine, awaitFreshPoll, WAKE_PICK } = require('../globe/feed-words');
const launchWords = require('../globe/launches');
const radioWords = require('../globe/radio');
const { wrapSource } = require('./knowledge');
const { createDrawTools } = require('./globe-draw');
const { createRouteTools } = require('./globe-route');
const { createLayerTools } = require('./globe-layer');
const { createInfra, cablesIn, SOURCES: INFRA_SOURCES, DAM_CUTS } = require('../globe/infra');
const infraDefault = createInfra();                                                  // reads its files on the first question, never at load

const LAYERS = ['flights', 'ships', 'transit', 'quakes', 'fires', 'disasters', 'datacenters', 'dams', 'cables'];
const LAYER_WORD = { flights: 'planes', ships: 'ships', transit: 'transit vehicles', quakes: 'quakes', fires: 'fires', disasters: 'disasters', datacenters: 'data centers', dams: 'dams', cables: 'undersea cables' };
const NOUN = { flights: ['plane', 'planes'], ships: ['ship', 'ships'], transit: ['vehicle', 'vehicles'], quakes: ['quake', 'quakes'], fires: ['fire', 'fires'], disasters: ['disaster alert', 'disaster alerts'], datacenters: ['named data center', 'named data centers'], dams: ['dam', 'dams'], cables: ['cable', 'cables'] };
const SOURCE = { flights: 'live flights feed', ships: 'live ships feed', transit: 'live transit feed', quakes: 'live quake feed', fires: 'live fire feed', disasters: 'live disaster feed', datacenters: 'OpenStreetMap data center list', dams: 'Global Dam Watch list', cables: 'your undersea cable file' };
// plan 27: the three static lists (files on this PC, no bridge, no age): the data centers and dams copied from the wallpaper's file, and the cables only when the user's own cable file is installed (globe/infra.js)
const STATIC = ['datacenters', 'dams', 'cables'];
const CABLES_MISSING = "Could not answer: the undersea cable data is not installed on this PC (it comes from a file you supply, see the README), so I can't say. Tell the user plainly.";
const INFRA_BAD = { datacenters: 'Could not answer: the data center list on this PC could not be read.', dams: 'Could not answer: the dam list on this PC could not be read.', cables: 'Could not answer: the undersea cable file on this PC could not be read.' };
const CANT_POINT_INFRA = "I can't point the globe at a data center, dam or cable yet.";
const FEED = { flights: { bridge: 'flights', path: '/flights', label: 'flights feed' }, ships: { bridge: 'ships', path: '/ships', label: 'ships feed' }, transit: { bridge: 'transit', path: '/transit', label: 'transit feed' } };
const WORLD = { bridge: 'world', path: '/world', label: 'world feed' };
const NOT_LOADED = { quakes: 'quake', fires: 'fire', disasters: 'disaster' };

const OFF_LINE = 'Could not check: online lookups are off.';
const NOT_CONNECTED = 'The wallpaper is not connected to me right now, so the globe did NOT move. Tell the user plainly.';
// the two lines of a select (entity-context spec §6): the view state shows the same kind and key within 3 s, or it does not
const SELECT_SEEN = 'The globe now has it selected.';
const SELECT_UNSURE = "I asked the globe to select it, but I can't confirm that it did (the plane or ship may have left the feed, or its layer is off).";
const SELECT_WAIT_MS = 3000;
const SELECT_POLL_MS = 100;
// globe_track (track-trails spec, "The tool"): fixed lines; the only variable parts are a validated callsign or MMSI
const TRACK_ONLY = 'Could not track that: only a plane, ship or satellite can be followed.';
const TRACK_NOTHING = 'Could not track anything: nothing is selected on the globe. Click a plane first, or give me a callsign.';
const TRACK_BOTH = 'Could not track that: give me a callsign or an MMSI, not both.';
const TRACK_BAD_CALLSIGN = 'Could not track that: a callsign is 3 to 8 letters and digits, like AAL750.';
const TRACK_BAD_MMSI = 'Could not track that: an MMSI is 9 digits.';
const TRACK_BAD_KEY = 'Could not track that: its id is not usable.';
const TRACK_UNSURE = "I asked the globe to track it, but I can't confirm that it did (the plane or ship may have left the feed, or its layer is off, or the wallpaper is out of date).";
const TRACK_NOT_CONNECTED = 'The wallpaper is not connected to me right now, so the globe did NOT track it. Tell the user plainly.';
const STOP_SEEN = 'The globe has stopped tracking it.';
const STOP_UNSURE = "I asked the globe to stop tracking it, but I can't confirm that it did (the wallpaper may be an old version).";
const STOP_NOT_CONNECTED = 'The wallpaper is not connected to me right now, so the globe did NOT stop tracking. Tell the user plainly.';
const NOTHING_TRACKED = 'Nothing is being tracked right now.';
const FOLLOWABLE = ['flight', 'ship', 'satellite'];
const THAT = { flight: 'that plane', ship: 'that ship', satellite: 'that satellite' };
const CALLSIGN_ARG = /^[A-Z0-9]{3,8}$/i;
const ICAO_RE = /^[0-9a-f]{6}$/i;
const MMSI_ARG = /^\d{9}$/;
const NO_STATE = 'Could not tell what is on the globe: the wallpaper has not told me its view in the last 30 seconds (it may be closed or paused).';
const NOTHING_SELECTED = 'Nothing is selected on the globe, so here is what the view shows.';
const LOOKUP_FAILED = 'Could not look that up.';
const CANT_POINT = "I can't point the globe at a quake, fire or alert yet.";
const CANT_POINT_VEHICLE = "I can't point the globe at a bus, tram or train yet.";
const CANT_POINT_ONE = "I can't point the globe at that one (its id is not usable).";
const NO_LIST = "Could not follow up: I don't have a recent list; ask me again.";
const COUNT_ONLY = 'Could not follow up: I only gave a count, not a list. Ask me for the list first.';
const QUAKE_FLOOR = 'The quake feed only holds M4.5 and up from the last 48 hours.';
const NIFC = '(NIFC covers US fires only)';
const KEY_RE = /^[a-z0-9_-]{1,40}$/i;
// the flights bridge serves only the military feed (no OpenSky login, or OpenSky is down): a plane question that is not about military planes cannot be answered (plan 11 spec §4)
const MIL_ONLY = 'adsb.lol-mil-only';
const MIL_COVERAGE = 'This covers the military planes the open ADS-B network can hear, which is not every military aircraft.';
// globe_filter_flights: fixed lines; the only variable parts are validated codes, enum words and numbers
const PLANE_CLASSES = ['helicopter', 'jet', 'turboprop', 'piston'];
const CLASS_PLURAL = { helicopter: 'helicopters', jet: 'jets', turboprop: 'turboprops', piston: 'piston planes' };
const ALT_LO = 1, ALT_HI = 60000;
const FLT_ARGS = ['military', 'airline', 'type_class', 'min_alt_ft', 'max_alt_ft', 'clear'];
const filt = msg => `Could not filter: ${msg}`;
const FILTER_WHAT = filt('say what to filter by.');
const FILTER_CODE = filt('give me the three-letter code, like DAL.');
const FILTER_NOT_CONNECTED = 'The wallpaper is not connected to me right now, so the globe did NOT change. Tell the user plainly.';
const FILTER_UNSURE = "I can't see from here whether it applied.";

const apply = msg => `Could not apply that: ${msg}`;
// a key the model made up is echoed back only after it is cut down to letters, digits and underscores (30 at most): it is outside text
const keyName = k => String(k).replace(/[^A-Za-z0-9_]/g, '').slice(0, 30) || 'that key';
const notFilterable = k => `${keyName(k)} is not something I can filter on.`;
const fmt = n => Math.round(n).toLocaleString('en-US');
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const finite = v => typeof v === 'number' && Number.isFinite(v);
const plural = (n, layerNoun) => (n === 1 ? layerNoun[0] : layerNoun[1]);

// ---- sanitising: outside text is cut down to what it needs ----
const CALLSIGN_RE = /^[A-Z0-9]{1,8}$/;
const ROUTE_RE = /^[A-Za-z0-9 .\/-]{1,12}$/;                                   // a transit route's short name (the agency's text): spoken only when it fits this
const SHIP_NAME_RE = /^[A-Za-z0-9 .'&\/-]{1,20}$/;
const DEST_RE = /^[A-Z0-9 .'&\/-]{1,20}$/;

// ---- the filter: one table, key -> type, range or enum, layers, and the engine field it becomes ----
const TRANSIT_MODE_LIST = ['bus', 'tram', 'metro', 'train', 'ferry', 'other'];
const SHIP_CLASSES = ['cargo', 'tanker', 'passenger', 'fishing', 'pleasure', 'tug', 'military', 'other'];
const EVENT_TYPES = ['EQ', 'TC', 'FL', 'VO', 'DR', 'WF'];
const F = (layers, field, op, t, extra = {}) => ({ layers, field, op, t, ...extra });
const FILTER = {
  altitude_above_ft: F(['flights'], 'altitudeFt', 'gt', 'num', { min: 0 }),
  altitude_below_ft: F(['flights'], 'altitudeFt', 'lt', 'num', { min: 0 }),
  speed_above_kt: F(['flights', 'ships', 'transit'], 'speedKt', 'gt', 'num', { min: 0 }),
  speed_below_kt: F(['flights', 'ships', 'transit'], 'speedKt', 'lt', 'num', { min: 0 }),
  vertical_rate_above_fpm: F(['flights'], 'verticalFpm', 'gt', 'num', { min: 0 }),
  vertical_rate_below_fpm: F(['flights'], 'verticalFpm', 'lt', 'num', { min: 0 }),
  airline: F(['flights'], 'airlinePrefix', 'eq', 'airline'),
  callsign_starts_with: F(['flights'], 'callsign', 'prefix', 'str'),
  military: F(['flights'], 'military', 'eq', 'bool'),
  squawk: F(['flights'], 'squawk', 'eq', 'squawk'),
  type_code: F(['flights'], 'typeCode', 'eq', 'str'),
  ship_class: F(['ships'], 'shipClass', 'eq', 'enum', { values: SHIP_CLASSES }),
  destination: F(['ships'], 'destination', 'eq', 'str'),
  flag: F(['ships'], 'flag', 'eq', 'flag'),
  route: F(['transit'], 'route', 'eq', 'route'),
  mode: F(['transit'], 'mode', 'eq', 'enum', { values: TRANSIT_MODE_LIST }),
  delay_above_min: F(['transit'], 'delayMin', 'gt', 'num', { min: 0 }),
  magnitude_above: F(['quakes'], 'mag', 'gt', 'num', { min: 0, max: 10 }),
  newer_than_hours: F(['quakes', 'disasters'], 'ageMin', 'lt', 'num', { over: 0 }),
  acres_above: F(['fires'], 'acres', 'gt', 'num', { min: 0 }),
  contained_below_pct: F(['fires'], 'contained', 'lt', 'num', { min: 0, max: 100 }),
  alert_level: F(['disasters'], 'alertLevel', 'eq', 'enum', { values: ['red', 'orange', 'green'] }),
  event_type: F(['disasters'], 'eventType', 'eq', 'enum', { values: EVENT_TYPES, upper: true }),
  power_above_mw: F(['datacenters'], 'itMw', 'gt', 'num', { min: 0 }),
  height_above_m: F(['dams'], 'heightM', 'gt', 'num', { min: 0 }),
  capacity_above_mcm: F(['dams'], 'capacityMcm', 'gt', 'num', { min: 0 }),
};
const FILTER_KEYS = Object.keys(FILTER);

// An airline name or a three-letter code becomes the callsign prefix: src/core/globe/airlines.js (the 56-entry table of the wallpaper's flight filter; a name that is not in it
// and is not three letters asks for the code).
const forWords = layers => { const w = layers.map(l => LAYER_WORD[l]); return w.length < 3 ? w.join(' and ') : `${w.slice(0, -1).join(', ')} and ${w[w.length - 1]}`; };
const MEANING = { 7700: 'general emergency', 7600: 'radio failure', 7500: 'unlawful interference' };   // what the code is, as in the squawk-watch spec: never "in distress" or "hijacked"

// one value -> { value } | { error }   (coerces numbers and booleans sent as text)
function checkValue(key, spec, v) {
  switch (spec.t) {
    case 'num': {
      const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
      if (!finite(n)) return { error: `${key} must be a number.` };
      if (spec.over !== undefined && !(n > spec.over)) return { error: `${key} must be more than ${spec.over}.` };
      if (spec.max !== undefined && (n < spec.min || n > spec.max)) return { error: `${key} must be from ${spec.min} to ${spec.max}.` };
      if (spec.min !== undefined && n < spec.min) return { error: `${key} must be ${spec.min} or more.` };
      return { value: n };
    }
    case 'bool': {
      const b = typeof v === 'string' ? ({ true: true, false: false })[v.trim().toLowerCase()] : v;
      return typeof b === 'boolean' ? { value: b } : { error: `${key} must be true or false.` };
    }
    case 'enum': {
      const s = typeof v === 'string' ? (spec.upper ? v.trim().toUpperCase() : v.trim().toLowerCase()) : null;
      return s !== null && spec.values.includes(s) ? { value: s } : { error: `${key} must be one of ${spec.values.join(', ')}.` };
    }
    case 'squawk': {
      const s = finite(v) && Number.isInteger(v) ? String(v).padStart(4, '0') : typeof v === 'string' ? v.trim() : null;
      return s !== null && /^[0-7]{4}$/.test(s) ? { value: s } : { error: `${key} must be four digits from 0 to 7.` };
    }
    case 'flag': {
      const s = typeof v === 'string' ? v.trim() : null;
      return s !== null && /^[A-Za-z]{2}$/.test(s) ? { value: s.toUpperCase() } : { error: `${key} must be two letters.` };
    }
    default: {                                                                      // 'str' and 'airline'
      const s = typeof v === 'string' ? v.trim() : null;
      if (s === null || s.length < 1 || s.length > 40) return { error: `${key} must be text of 1 to 40 characters.` };
      if (spec.t === 'route') return ROUTE_RE.test(s) ? { value: s } : { error: `${key} must be a route name of 1 to 12 letters, digits or . / -.` };
      if (spec.t === 'airline') { const c = airlineCode(s); return c ? { value: c } : { error: 'give me the three-letter code of the airline, like DAL.' }; }
      return { value: s };
    }
  }
}

// args + the tool's own top-level keys -> { entries: [{ key, spec, value }] } | { error }
// A stray top-level filter key ("altitude_above_ft" beside "layer") is lifted into the filter; anything else unknown is refused: nothing is ignored.
// `hints` word the refusal of a key that belongs to a sibling tool ("globe_count has no limit; use globe_list.").
function collectFilter(layer, args, topKeys, lift, hints = {}) {
  let filter = {};
  if (lift && args.filter !== undefined && args.filter !== null) {
    if (!isObj(args.filter)) return { error: 'filter must be an object.' };
    filter = { ...args.filter };
  }
  const lifted = {};
  for (const [k, v] of Object.entries(args)) {
    if (topKeys.has(k)) continue;
    if (Object.hasOwn(hints, k)) return { error: hints[k] };
    if (!lift || !Object.hasOwn(FILTER, k)) return { error: notFilterable(k) };
    lifted[k] = v;
  }
  for (const [k, v] of Object.entries(lifted)) {
    if (!Object.hasOwn(filter, k)) { filter[k] = v; continue; }
    // the same key in both places: each value is checked, so neither is dropped unchecked; two valid ones must agree
    const a = checkValue(k, FILTER[k], filter[k]);
    if (a.error) return { error: a.error };
    const b = checkValue(k, FILTER[k], v);
    if (b.error) return { error: b.error };
    if (a.value !== b.value) return { error: `${k} was given twice with different values.` };
  }
  const entries = [];
  for (const [key, v] of Object.entries(filter)) {
    if (!Object.hasOwn(FILTER, key)) return { error: notFilterable(key) };
    const spec = FILTER[key];
    if (!spec.layers.includes(layer)) return { error: `${key} is for ${forWords(spec.layers)}.` };
    const c = checkValue(key, spec, v);
    if (c.error) return { error: c.error };
    entries.push({ key, spec, value: c.value });
  }
  return { entries };
}

const toWhere = entries => entries.map(({ key, spec, value }) => ({ field: spec.field, op: spec.op, value: key === 'newer_than_hours' ? value * 60 : value }));

// ---- sort words (§6): one vocabulary for globe_list's sort and globe_followup's refine ----
const SORTS = {
  closest: { layers: LAYERS },
  highest: { layers: ['flights'], by: { flights: ['altitudeFt', 'desc'] } },
  lowest: { layers: ['flights'], by: { flights: ['altitudeFt', 'asc'] } },
  fastest: { layers: ['flights', 'ships', 'transit'], by: { flights: ['speedKt', 'desc'], ships: ['speedKt', 'desc'], transit: ['speedKt', 'desc'] } },
  slowest: { layers: ['flights', 'ships', 'transit'], by: { flights: ['speedKt', 'asc'], ships: ['speedKt', 'asc'], transit: ['speedKt', 'asc'] } },
  biggest: { layers: ['quakes', 'fires', 'datacenters', 'dams', 'cables'], by: { quakes: ['mag', 'desc'], fires: ['acres', 'desc'], datacenters: ['itMw', 'desc'], dams: ['capacityMcm', 'desc'], cables: ['landings', 'desc'] } },   // a cable's size is how many places it lands
  newest: { layers: ['quakes', 'disasters'], by: { quakes: ['ageMin', 'asc'], disasters: ['ageMin', 'asc'] } },
};
const SORT_WORDS = Object.keys(SORTS);
const DEFAULT_SORT = { flights: 'highest', ships: 'fastest', transit: 'fastest', quakes: 'biggest', fires: 'biggest', disasters: 'newest', datacenters: 'biggest', dams: 'biggest', cables: 'biggest' };
const CLOSEST_WHERE = 'closest to where? say near me or name a city.';

// word + layer + reference point -> { sort } | { error }
function sortFor(word, layer, ref) {
  const s = SORTS[word];
  if (!s) return { error: `${word} is not a way I can sort.` };
  if (!s.layers.includes(layer)) return { error: `${word} is for ${forWords(s.layers)}.` };
  if (word === 'closest') return ref ? { sort: { field: 'distance', from: ref } } : { error: CLOSEST_WHERE };
  const [field, dir] = s.by[layer];
  return { sort: { field, dir } };
}

// ---- wording ----
const miles = d => (d < 3 ? 'under 5 miles' : `${Math.round(d / 5) * 5} miles`);

// what the filter says, after the noun and the area ("above 39,000 ft")
function filterPhrases(entries, layer) {
  const out = [];
  for (const { key, value } of entries) {
    switch (key) {
      case 'altitude_above_ft': out.push(`above ${fmt(value)} ft`); break;
      case 'altitude_below_ft': out.push(`below ${fmt(value)} ft`); break;
      case 'speed_above_kt': out.push(`faster than ${fmt(value)} kt`); break;
      case 'speed_below_kt': out.push(`slower than ${fmt(value)} kt`); break;
      case 'squawk': out.push(`squawking ${value}${MEANING[value] ? ` (${MEANING[value]})` : ''}`); break;
      case 'airline': out.push(`with the airline code ${value}`); break;
      case 'callsign_starts_with': out.push(`with callsigns starting ${safeWords(value, 20).toUpperCase()}`); break;
      case 'destination': out.push(`reporting ${safeWords(value, 20) || 'that place'} as their destination, by name or code`); break;
      case 'flag': out.push(`with the ${value} flag`); break;
      case 'route': out.push(`on route ${safeWords(value, 12) || 'that route'}`); break;
      case 'delay_above_min': out.push(`more than ${value} min late`); break;
      case 'magnitude_above': out.push(`above magnitude ${value}`); break;
      case 'newer_than_hours': out.push(value === 1 ? 'in the last hour' : `in the last ${value} hours`); break;
      case 'acres_above': out.push(`over ${fmt(value)} acres`); break;
      case 'contained_below_pct': out.push(`less than ${value}% contained`); break;
      case 'power_above_mw': out.push(`with more than ${fmt(value)} MW of IT power`); break;
      case 'height_above_m': out.push(`taller than ${fmt(value)} m`); break;
      case 'capacity_above_mcm': out.push(`holding more than ${fmt(value)} million cubic metres`); break;
      default: break;                                                              // classes, levels and types change the noun
    }
  }
  if (layer === 'quakes' && !entries.some(e => e.key === 'newer_than_hours')) out.push('in the last 48 hours');   // the window the quake feed holds, said in every quake answer
  return out;
}
const CLASS_NOUN = { cargo: ['cargo ship', 'cargo ships'], tanker: ['tanker', 'tankers'], passenger: ['passenger ship', 'passenger ships'], fishing: ['fishing vessel', 'fishing vessels'], pleasure: ['pleasure craft', 'pleasure craft'], tug: ['tug', 'tugs'], military: ['military-type ship', 'military-type ships'], other: ['other ship', 'other ships'] };
const MODE_NOUN = { bus: ['bus', 'buses'], tram: ['tram', 'trams'], metro: ['metro train', 'metro trains'], train: ['train', 'trains'], ferry: ['ferry', 'ferries'], other: ['other vehicle', 'other vehicles'] };
const EVENT_NAME = { EQ: 'earthquake', TC: 'tropical cyclone', FL: 'flood', VO: 'volcano', DR: 'drought', WF: 'wildfire' };
function nounFor(layer, entries, n) {
  const get = k => entries.find(e => e.key === k)?.value;
  if (layer === 'ships' && get('ship_class')) return plural(n, CLASS_NOUN[get('ship_class')]);
  if (layer === 'transit' && get('mode')) return plural(n, MODE_NOUN[get('mode')]);
  if (layer === 'flights' && typeof get('military') === 'boolean') return get('military') ? plural(n, ['military plane', 'military planes']) : 'non-military planes';
  if (layer === 'disasters' && (get('alert_level') || get('event_type'))) {
    const type = get('event_type') ? `${EVENT_NAME[get('event_type')]} alert` : 'disaster alert';
    return `${get('alert_level') ? `${get('alert_level')} ` : ''}${n === 1 ? type : `${type}s`}`;
  }
  return plural(n, NOUN[layer]);
}

// one clause per filtered field some in-area records do not report: "4 ships report no destination yet"
const MISSING = {
  altitudeFt: (n, inArea) => `${n} ${n === 1 ? 'plane has' : 'planes have'} no altitude reported`,
  speedKt: (n, inArea, layer) => (layer === 'ships' ? `${n} ${n === 1 ? 'ship has' : 'ships have'} no speed reported` : layer === 'transit' ? `${n} ${n === 1 ? 'vehicle has' : 'vehicles have'} no speed reported` : `${n} ${n === 1 ? 'plane has' : 'planes have'} no ground speed reported`),
  route: n => `${n} ${n === 1 ? 'vehicle has' : 'vehicles have'} no route given`,
  delayMin: n => `${n} ${n === 1 ? 'vehicle reports' : 'vehicles report'} no delay`,
  shipClass: n => `${n} ${n === 1 ? 'ship has' : 'ships have'} no type yet`,
  destination: n => `${n} ${n === 1 ? 'ship reports' : 'ships report'} no destination yet`,
  flag: n => `${n} ${n === 1 ? 'ship has' : 'ships have'} no flag on record`,
  military: n => `${n} ${n === 1 ? 'plane has' : 'planes have'} no military flag`,
  mag: n => `${n} ${n === 1 ? 'quake has' : 'quakes have'} no magnitude`,
  ageMin: n => `${n} ${n === 1 ? 'record has' : 'records have'} no time`,
  acres: n => `${n} ${n === 1 ? 'fire has' : 'fires have'} no size reported`,
  contained: n => `${n} ${n === 1 ? 'fire does' : 'fires do'} not report containment`,
  alertLevel: n => `${n} ${n === 1 ? 'alert has' : 'alerts have'} no level`,
  eventType: n => `${n} ${n === 1 ? 'alert has' : 'alerts have'} no type`,
  itMw: n => `${n} ${n === 1 ? 'data center gives' : 'data centers give'} no power figure`,
  heightM: n => `${n} ${n === 1 ? 'dam has' : 'dams have'} no height on record`,
  capacityMcm: n => `${n} ${n === 1 ? 'dam has' : 'dams have'} no capacity on record`,
};
function missingClauses(layer, entries, missing, area) {
  const out = [], seen = new Set();
  for (const { spec } of entries) {
    const n = missing && missing[spec.field];
    if (!(n > 0) || seen.has(spec.field) || !MISSING[spec.field]) continue;
    seen.add(spec.field);
    const c = MISSING[spec.field](n, 0, layer);
    out.push(area && area.type !== 'world' ? c.replace(/^(\d+ \w+)/, '$1 in that area') : c);
  }
  return out;
}

const callsignOf = it => (typeof it.callsign === 'string' && CALLSIGN_RE.test(it.callsign) ? it.callsign : null);
const planeName = it => callsignOf(it) || (typeof it.id === 'string' && /^[0-9a-f]{6}$/i.test(it.id) ? `plane ${it.id.toLowerCase()}` : 'an unidentified plane');

// the spoken parts of one item (no distance: the caller adds it)
function itemParts(layer, it) {
  const parts = [];
  if (layer === 'flights') {
    parts.push(planeName(it));
    if (finite(it.altitudeFt)) parts.push(`${fmt(Math.round(it.altitudeFt / 100) * 100)} ft`);
    if (finite(it.speedKt)) parts.push(`${fmt(it.speedKt)} kt`);
    if (it.squawk) parts.push(`squawking ${it.squawk} (${MEANING[it.squawk] || 'emergency code'})`);
  } else if (layer === 'ships') {
    parts.push(typeof it.name === 'string' && SHIP_NAME_RE.test(it.name) ? it.name : 'unnamed');
    if (it.shipClass) parts.push(it.shipClass);
    if (finite(it.speedKt)) parts.push(`${fmt(it.speedKt)} kt`);
    if (it.destination) parts.push(`reports ${DEST_RE.test(it.destination) ? it.destination : "a destination I can't read"}`);
    if (typeof it.flag === 'string' && /^[A-Z]{2}$/.test(it.flag)) parts.push(`flag ${it.flag}`);
  } else if (layer === 'transit') {
    // the route's short name is the agency's text: spoken only when it fits ROUTE_RE; the mode comes from a fixed table; the long name is never spoken
    const r = typeof it.route === 'string' && ROUTE_RE.test(it.route.trim()) ? it.route.trim() : null;
    parts.push(r ? `route ${r}` : 'a vehicle with no route');
    if (it.mode && it.mode !== 'other') parts.push(it.mode);
    if (finite(it.speedKt)) parts.push(`${fmt(it.speedKt * 1.15078)} mph`);
    if (finite(it.delayMin)) { const m = Math.max(1, Math.round(Math.abs(it.delayMin))); parts.push(it.delayMin === 0 ? 'on time' : it.delayMin > 0 ? `${m} min late` : `${m} min early`); }
  } else if (layer === 'quakes') {
    if (finite(it.mag)) parts.push(`magnitude ${it.mag.toFixed(1)}`);
    const place = cleanText(it.place); if (place) parts.push(place);
    if (finite(it.ageMin)) parts.push(describeAge(it.ageMin * 60000));
  } else if (layer === 'fires') {
    parts.push(cleanText(it.name, 60) || 'unnamed fire');
    const county = cleanText(it.county, 40), state = cleanText(it.state, 20);
    if (county) parts.push(`${county} County`);
    if (state) parts.push(state);
    parts.push(finite(it.acres) ? `${fmt(it.acres)} acres` : 'size not reported');
    parts.push(finite(it.contained) ? `${fmt(it.contained)}% contained` : 'containment not reported');
  } else if (layer === 'datacenters') {
    // names and operators are OpenStreetMap volunteers' text: cut down to safe words before they are spoken
    const name = cleanText(it.name, 60), op = cleanText(it.operator, 40);
    parts.push(name || 'an unnamed data center');
    if (op && !(name && name.toLowerCase().includes(op.toLowerCase()))) parts.push(`run by ${op}`);
    if (finite(it.itMw)) parts.push(`${fmt(it.itMw)} MW`);
    if (finite(it.year)) parts.push(`since ${Math.round(it.year)}`);
  } else if (layer === 'dams') {
    const name = cleanText(it.name, 60), res = cleanText(it.reservoir, 60), country = cleanText(it.country, 40);
    parts.push(name || 'an unnamed dam');
    if (res && res.toLowerCase() !== (name || '').toLowerCase()) parts.push(`holding back ${res}`);
    if (country) parts.push(country);
    if (finite(it.heightM)) parts.push(`${fmt(it.heightM)} m (${fmt(it.heightM * 3.28084)} ft) high`);
    if (finite(it.capacityMcm)) parts.push(`holds ${fmt(it.capacityMcm)} million cubic metres`);
    if (finite(it.year)) parts.push(`built ${Math.round(it.year)}`);
  } else if (layer === 'cables') {
    parts.push(cleanText(it.name, 60) || 'an unnamed cable');
    if (finite(it.landings)) parts.push(`${fmt(it.landings)} ${it.landings === 1 ? 'landing' : 'landings'}`);
  } else {
    const title = cleanText(it.title, 80) || 'an alert';
    parts.push(title);
    const country = cleanText(it.country, 40);
    if (country && !title.toLowerCase().includes(country.toLowerCase())) parts.push(country);
    if (it.alertLevel) parts.push(`${cleanText(it.alertLevel, 10)} alert`);
    if (finite(it.ageMin)) parts.push(describeAge(it.ageMin * 60000));
  }
  return parts;
}

// numbered lines, with the distance rules of §6 and §10
function itemLines(layer, items, area, sortWord) {
  const ref = area && area.type === 'radius' ? refPoint(area) : null;
  const home = !!ref && area.ref === 'home';
  return items.map((it, i) => {
    const parts = itemParts(layer, it);
    if (ref && home) {
      if (sortWord === 'closest') {
        if (i === 0) { const d = finite(it.distMi) ? it.distMi : haversineMi(ref.lat, ref.lon, it.lat, it.lon); parts.push(d < 30 ? 'within 30 miles of home' : `${miles(d)} from home`); }
        else parts.push('next closest');
      } else if (i > 0 && sortWord) parts.push(`next ${sortWord}`);
    } else if (ref) {
      const d = finite(it.distMi) ? it.distMi : haversineMi(ref.lat, ref.lon, it.lat, it.lon);
      parts.push(`${miles(d)} from ${cleanText(area.name, 80)}`);
    }
    return `${i + 1}. ${parts.join(', ')}`;
  });
}

// ---- feed health ----

// How old a feed's answer is (thresholds, ages and the one clause) is globe/feed-words.js (plan 25, spec §13): envelope() on each body, clause() on the answer. This file keeps none of it.

// the plan-01 client's refusal, or a body that is not usable -> the line the model says (the words are globe/feed-words.js, shared with the entity code)
const FEED_KIND = { flights: 'flight', ships: 'ship', transit: 'transit', world: 'point' };
const feedLine = (feed, why) => missingLine({ kind: FEED_KIND[feed.bridge], why });
const failureLine = (feed, res) => feedLine(feed, whyOf(res));

// ---- radio (radio spec, Voice): the op, the snapshot and the check against the view state, shared by radio_play, radio_stop and the bare "stop" of the media skill ----
const RADIO_WAIT_MS = 20000;                                                       // the page's own 12 s test plus up to two fallbacks, and a slow first byte
const RADIO_POLL_MS = 250;
const RADIO_STOP_WAIT_MS = 3000;
const COLD_WAIT_MS = 60000;                                                        // the first ask starts the weekly run, which takes about 40 s: wait longer than that
const COLD_POLL_MS = 3000;
const RADIO_WARMING = 'Could not read the radio list yet: it has not loaded (warming up). Say it is warming up and to try again in a minute; do not say there are none.';
const RADIO_NOT_CONNECTED = 'The wallpaper is not connected to me right now, so no radio was started. Tell the user plainly.';
const RADIO_UNSURE = "I asked the wallpaper to play it, but I can't confirm that it started (the stream may be slow or offline).";
const RADIO_ANOTHER = 'The first station did not start, so the wallpaper is playing another one nearby. Its name is in the music panel.';
const RADIO_BLOCKED = "The station is ready, but the wallpaper's browser wants a click first: tell the user to click PLAY on the music panel.";
const RADIO_CANCELLED = 'Could not start the radio: the request was cancelled.';
const RADIO_NOTHING = 'Nothing is playing on the wallpaper radio.';
const RADIO_STOPPED = 'Radio stopped.';
const RADIO_STOP_UNSURE = "I asked the wallpaper to stop the radio, but I can't confirm that it did.";
const RADIO_STOP_NOT_CONNECTED = 'The wallpaper is not connected to me right now, so the radio was NOT stopped. Tell the user plainly.';
const RADIO_ARGS = ['place', 'near_me', 'genre', 'station'];
const RADIO_ANSWERS = ['playing', 'blocked', 'error'];
const defaultSleep = ms => new Promise(r => setTimeout(r, ms));

// The wallpaper's radio, as core sees it: the view state's `radio` field, and the two ops. ask() and stop() take a snapshot (the state's `at` and `radio`) before they emit; the
// answer is the first state NEWER than it that shows the radio change. A state older than the snapshot, or equal to it, never answers, even one that says `playing` with the asked
// rid (it is the radio that was already playing); and a newer state that still shows the snapshot's radio (a camera-cadence post the page sent before it handled the op) does not answer either.
function createRadioControl({ bus, wallpaperClients = () => null, viewState = null, sleep = defaultSleep } = {}) {
  const read = () => { try { return viewState ? viewState.current() : null; } catch { return null; } };
  const radioOf = v => (isObj(v) && isObj(v.radio) ? v.radio : null);
  const same = (a, b) => (a === null && b === null) || (a !== null && b !== null && a.rid === b.rid && a.state === b.state);
  const snapshot = () => { const v = read(); return { known: isObj(v), at: isObj(v) && finite(v.at) ? v.at : -Infinity, radio: radioOf(v) }; };
  const newer = (v, snap) => isObj(v) && finite(v.at) && (v.at > snap.at || (v.at === snap.at && !same(radioOf(v), snap.radio)));

  // polls every 250 ms (cancel honoured) for up to maxMs; decide(radio, moved) returns undefined to keep waiting. -> its answer, or null on timeout or cancel
  async function waitFor(snap, signal, maxMs, decide) {
    let moved = false;
    for (let waited = 0; ; waited += RADIO_POLL_MS) {
      const v = read();
      if (newer(v, snap)) {
        const r = radioOf(v);
        if (!same(r, snap.radio)) moved = true;
        const out = decide(r, moved);
        if (out !== undefined) return out;
      }
      if (waited >= maxMs || signal?.aborted) return null;
      await sleep(RADIO_POLL_MS);
    }
  }

  return {
    // is the radio audibly on? (playing, or starting)
    playing() { const r = radioOf(read()); return !!r && (r.state === 'playing' || r.state === 'loading'); },
    // emit the op, then -> { kind: 'none' | 'unsure' | 'playing' | 'blocked' | 'error', radio? }. `none`: no wallpaper is connected, nothing was confirmed.
    async ask(event, signal) {
      const snap = snapshot();
      bus?.emit('globe', event);
      if (wallpaperClients() === 0) return { kind: 'none' };
      if (!viewState) return { kind: 'unsure' };                                   // nothing to check against (a test or a harness with no wallpaper link): never a claim, and no wait
      // loading and paused are not answers yet; a playing, blocked or error that shows a change from the snapshot is
      const r = await waitFor(snap, signal, RADIO_WAIT_MS, (radio, moved) => (radio && moved && RADIO_ANSWERS.includes(radio.state) ? radio : undefined));
      return r ? { kind: r.state, radio: r } : { kind: 'unsure' };
    },
    // -> { ok, text }: ok only when a newer state says there is no radio
    async stop(signal) {
      const snap = snapshot();
      if (snap.known && !snap.radio) return { ok: false, text: RADIO_NOTHING };       // the page says nothing plays: no op is sent. (No state at all: ask anyway.)
      bus?.emit('globe', { op: 'radio_stop' });
      if (wallpaperClients() === 0) return { ok: false, text: RADIO_STOP_NOT_CONNECTED };
      if (!viewState) return { ok: false, text: RADIO_STOP_UNSURE };
      const done = await waitFor(snap, signal, RADIO_STOP_WAIT_MS, radio => (radio === null ? true : undefined));
      return done ? { ok: true, text: RADIO_STOPPED } : { ok: false, text: RADIO_STOP_UNSURE };
    },
  };
}

function createGlobeTools({ localBridges, fetcher, getConfig, bus, wallpaperClients = () => null, followUp, now = Date.now, viewState = null, sleep = ms => new Promise(r => setTimeout(r, ms)), entity = entityDefault, timeZone, infra = infraDefault } = {}) {
  const memory = followUp || createFollowUp({ now });
  let memo = null;                                                                  // how the kept list was worded, for a follow-up's lead only
  // plan 21: outline, distance, pin, circle, clear (tools/globe-draw.js); trusted, so the group leaves them out of its untrusted map
  const drawTools = createDrawTools({ fetcher, getConfig, bus, wallpaperClients, viewState, now, sleep });
  const routeTools = createRouteTools({ fetcher, getConfig, bus, wallpaperClients, viewState, localBridges, now, sleep });
  const layerTools = createLayerTools({ bus, wallpaperClients, viewState, sleep });      // plan 27: globe_layer (trusted)

  const cfg = () => { try { return (getConfig && getConfig()) || {}; } catch { return {}; } };
  const online = () => cfg().online?.enabled !== false;
  const homePoint = () => { const l = cfg().location; return finite(l?.lat) && finite(l?.lon) ? { lat: l.lat, lon: l.lon } : null; };

  // one read of a feed, checked and adapted -> { line } | { a, body }
  async function fetchFeed(layer, military) {
    const feed = FEED[layer] || WORLD;
    let res;
    try { res = await localBridges.get(feed.bridge, feed.path); } catch { res = { ok: false, reason: 'failed' }; }
    if (!res || !res.ok) return { line: failureLine(feed, res) };
    const body = res.body;
    if (!isObj(body)) return { line: feedLine(feed, 'bad') };
    if (layer === 'transit') {
      if (!Array.isArray(body.vehicles)) return { line: feedLine(feed, 'bad') };                    // an empty list is a real answer (none right now); not set up / off / not answering are refused below, from adapt
    } else if (layer === 'flights' || layer === 'ships') {
      const rows = layer === 'flights' ? body.planes : body.ships;
      // the source decides, not `configured`: a bridge with no OpenSky login that serves the military feed is up, for military questions
      const milOnly = layer === 'flights' && body.source === MIL_ONLY;
      if (milOnly && !military) return { line: milOnlyLine(body) };
      if (body.configured === false && !milOnly) return { line: feedLine(feed, 'unconfigured') };
      if (!Array.isArray(rows)) return { line: feedLine(feed, 'bad') };
      if (rows.length === 0) return { line: feedLine(feed, 'warming') };
    } else {
      const list = layer === 'quakes' ? body.quakes : layer === 'fires' ? body.fires : body.gdacs;
      if (list === null) return { line: `Could not read the ${NOT_LOADED[layer]} feed yet: it has not loaded (warming up). Say it is warming up and to try again in a minute; do not say there are none.` };
      if (!isObj(list) && !Array.isArray(list)) return { line: feedLine(feed, 'bad') };
    }
    let a;
    try { a = adapt(layer, body); } catch { return { line: feedLine(feed, 'bad') }; }
    if (a.blocked) return { line: `Could not answer: ${a.blocked}.` };
    return { a, body };
  }

  // One feed read for a question -> { line } | { a, env }, where env is the freshness envelope of the feed the answer is judged by: the military list for a military question, else the
  // layer's own. `lookup` (globe_track's callsign search) is judged by whatever planes the bridge serves. A paused or asleep bridge is not down: any read woke it, so a stale OpenSky,
  // ships or world read waits up to 3 s for the bridge's own data time to move and then reads again once (R7); a feed that is still past 30 minutes is refused (R8).
  async function readFeed(layer, { military = false, lookup = false, signal } = {}) {
    let got = await fetchFeed(layer, military);
    if (got.line) return got;
    const envOf = g => (layer === 'flights' && (lookup ? g.body.source === MIL_ONLY : military) ? g.a.ctx.milEnv : g.a.ctx.env);
    let env = envOf(got);
    const wakeable = env && env.stale && Object.hasOwn(WAKE_PICK, env.feed) && !(env.failing && env.feed !== 'ships') && finite(env.answeredAt) && typeof localBridges.health === 'function';
    let waited = false;
    if (wakeable) {
      waited = true;
      const moved = await awaitFreshPoll({ name: (FEED[layer] || WORLD).bridge, since: env.answeredAt, pick: WAKE_PICK[env.feed], health: n => localBridges.health(n), sleep, now, signal });
      if (moved) { const again = await fetchFeed(layer, military); if (!again.line) { got = again; env = envOf(got); } }
    }
    // the wake wait is over (R4): only now may a disconnected, still-old ships feed be called "not updating"
    if (waited && layer === 'ships' && env && env.feed === 'ships') { env = envelope('ships', got.body, { settled: true }); got.a.ctx.env = env; }
    if (env && env.tooOld) return { line: tooOldLine(env) };
    return { a: got.a, env };
  }

  // plan 27: one read of a static list -> { line } | { a, env: null } (cables: { cables, info }: the records depend on the area, so they are built after it is resolved). No bridge, no network.
  function staticFeed(layer) {
    if (layer === 'cables') {
      const c = infra.cables();
      if (!c.ok) return { line: c.reason === 'missing' ? CABLES_MISSING : INFRA_BAD.cables };
      return { cables: c.cables, info: { asof: c.asof }, env: null };
    }
    const r = layer === 'dams' ? infra.dams() : infra.datacenters();
    if (!r.ok) return { line: INFRA_BAD[layer] };
    const a = adapt(layer, { records: r.records });
    a.ctx.info = { asof: r.asof, ...(layer === 'dams' ? { cut: r.cut } : {}) };
    return { a, env: null };
  }

  // an engine error -> the line the model says
  function errorLine(res, args) {
    if (res.error === 'FIELD_UNAVAILABLE') {
      let offer = '';
      if (res.field === 'destination') {
        const place = safeWords(typeof args.place === 'string' ? args.place : isObj(args.filter) ? args.filter.destination : args.destination, 40);
        if (place) offer = ` I can list ships near ${place} instead.`;
      }
      return `Could not answer: ${res.reason}.${offer}`;
    }
    return apply(`${res.detail || 'that does not work'}.`);
  }

  // area phrase as spoken after the noun: a sea reads "in the" for ships, quakes and fires
  function areaWords(layer, phrase) {
    if (!phrase) return layer === 'transit' ? 'on the transit feed' : 'worldwide';
    return layer === 'flights' ? phrase : phrase.replace(/^over the /, 'in the ');
  }

  function extraSentences(layer, entries) {
    const out = [];
    const get = k => entries.find(e => e.key === k)?.value;
    if (layer === 'quakes' && ((finite(get('magnitude_above')) && get('magnitude_above') < 4.5) || get('newer_than_hours') > 48)) out.push(QUAKE_FLOOR);
    if (layer === 'flights' && get('military') === true) out.push(MIL_COVERAGE);
    if (layer === 'ships' && finite(get('speed_below_kt')) && get('speed_below_kt') > 0) out.push('(a speed of 0 can mean not moving or no speed reported)');
    if (layer === 'ships' && entries.some(e => e.key === 'destination')) out.push('Destinations are typed in by the crew and can be old or wrong.');
    return out;
  }

  // lead + (a list head and lines) -> the quoted answer
  function compose({ layer, res, entries, phrase, env, op, sortWord, limit }) {
    const area = res.area;
    const where = areaWords(layer, phrase);
    const filters = filterPhrases(entries, layer);
    const tail = `${where}${filters.length ? ` ${filters.join(' ')}` : ''}`;
    const atLeast = res.capped ? 'at least ' : '';
    const fire = layer === 'fires' && !(area && area.type === 'polygon' && area.code === 'US') ? ` ${NIFC}` : '';
    const clauses = missingClauses(layer, entries, res.missing, area);
    const stale = clause([env]);
    let lead;
    const S = STATIC.includes(layer) ? INFRA_SOURCES[layer] : null;
    if (S) {
      // a static list says WHOSE list it is ("OpenStreetMap lists 378 named data centers ..."), never a bare count, and how old it is
      if (res.total === 0) {
        const unfiltered = entries.length && res.inArea > 0 ? ` (it lists ${fmt(res.inArea)} ${plural(res.inArea, NOUN[layer])} ${where})` : '';
        lead = `${S.lister} lists no ${nounFor(layer, entries, 2)} ${tail}${unfiltered}${clauses.length ? `; ${clauses.join('; ')}` : ''}.`;
      } else lead = `${S.lister} lists ${fmt(res.total)} ${nounFor(layer, entries, res.total)} ${tail}${clauses.length ? `; ${clauses.join('; ')}` : ''}.`;
      const info = res.ctx && res.ctx.info ? res.ctx.info : {};
      const notes = [];
      if (layer === 'dams') { const cut = DAM_CUTS[Number.isInteger(info.cut) && DAM_CUTS[info.cut] ? info.cut : 0]; notes.push(`It lists the larger dams only (${cut[0]} or taller, or holding ${cut[1]} or more).`); }
      if (S.note) notes.push(S.note);
      if (info.asof) notes.push(`Data as of ${info.asof}; it is a saved list, not live.`);
      const sentences = [lead, ...notes];
      if (op === 'list' && res.total > 0 && res.items.length) {
        const k = res.items.length;
        const head = k === 1 ? `The ${sortWord}:` : k === res.total ? `Listed ${sortWord} first:` : `The ${k} ${sortWord}:`;
        return `${sentences.join(' ')} ${head}\n${itemLines(layer, res.items, area, sortWord).join('\n')}`;
      }
      return sentences.join(' ');
    }
    if (res.total === 0) {
      const unfiltered = entries.length ? ` (I can see ${atLeast}${fmt(res.inArea)} ${plural(res.inArea, NOUN[layer])} ${where})` : '';
      const nothing = layer === 'fires' && fire ? `I can't see any fires there${filters.length ? ` ${filters.join(' ')}` : ''}${fire}; the NIFC feed covers US incidents only, so that says nothing about fires outside the US.` : `I can't see any ${nounFor(layer, entries, 2)} ${tail}${res.inArea > 0 ? unfiltered : ''}${fire}`;
      lead = `${nothing}${clauses.length ? `; ${clauses.join('; ')}` : ''}${stale}`;
      if (!lead.endsWith('.')) lead += '.';
    } else {
      lead = `I can see ${atLeast}${fmt(res.total)} ${nounFor(layer, entries, res.total)} ${tail}${fire}${clauses.length ? `; ${clauses.join('; ')}` : ''}${stale}.`;
    }
    const extra = extraSentences(layer, entries);
    const sentences = [lead, ...extra];
    if (op === 'list' && res.total > 0 && res.items.length) {
      const k = res.items.length;
      const head = k === 1 ? `The ${sortWord}:` : k === res.total ? `Listed ${sortWord} first:` : `The ${k} ${sortWord}:`;
      return `${sentences.join(' ')} ${head}\n${itemLines(layer, res.items, area, sortWord).join('\n')}`;
    }
    return sentences.join(' ');
  }

  // did the wallpaper's own view state show this selection within 3 s? Same kind and the same key, compared without regard to case (an icao24 is lower case
  // in the bridge and may be upper case in a model's call). The page posts a selection change at once; the wait covers a slow frame and a flight store being repacked.
  async function confirmView(seen, signal) {
    if (!viewState) return false;
    for (let waited = 0; ; waited += SELECT_POLL_MS) {
      let ok = false;
      try { ok = seen(viewState.current()?.selection); } catch { ok = false; }
      if (ok) return true;
      if (waited >= SELECT_WAIT_MS || signal?.aborted) return false;
      await sleep(SELECT_POLL_MS);
    }
  }
  const sameSel = (sel, kind, want) => !!sel && sel.kind === kind && typeof sel.key === 'string' && sel.key.toLowerCase() === want;
  const confirmSelect = (kind, key, signal) => { const want = key.toLowerCase(); return confirmView(sel => sameSel(sel, kind, want), signal); };

  // show: true -> one select for the first item, then the line the view state allows
  async function showLine(layer, item, signal) {
    if (!item) return '';
    if (layer === 'transit') return CANT_POINT_VEHICLE;
    if (STATIC.includes(layer)) return CANT_POINT_INFRA;
    if (layer !== 'flights' && layer !== 'ships') return CANT_POINT;
    const key = String(item.id);
    if (!KEY_RE.test(key)) return CANT_POINT_ONE;
    const kind = layer === 'flights' ? 'flight' : 'ship';
    bus?.emit('globe', { op: 'select', kind, key });
    if (wallpaperClients() === 0) return NOT_CONNECTED;
    return (await confirmSelect(kind, key, signal)) ? SELECT_SEEN : SELECT_UNSURE;
  }

  const withShow = async (layer, wrapped, item, show, signal) => (show === true ? `${wrapped}\n${(await showLine(layer, item, signal)) || 'There is nothing to show.'}` : wrapped);

  const LIMIT_LINE = apply('limit must be a number from 1 to 10.');
  const readLimit = args => {
    if (args.limit === undefined || args.limit === null) return {};
    const n = typeof args.limit === 'string' && args.limit.trim() !== '' ? Number(args.limit) : args.limit;
    return finite(n) ? { limit: Math.min(10, Math.max(1, Math.floor(n))) } : { error: LIMIT_LINE };
  };

  // globe_count and globe_list share everything but the engine op and the sort
  async function ask(op, rawArgs, signal) {
    const args = isObj(rawArgs) ? rawArgs : {};
    const layer = typeof args.layer === 'string' && LAYERS.includes(args.layer) ? args.layer : null;
    if (!layer) return "Could not answer: I can't ask the globe about that yet.";
    const isStatic = STATIC.includes(layer);                                         // plan 27: files on this PC, no network: they answer with online lookups off (a city still needs the geocoder)
    if (!online() && !isStatic) return OFF_LINE;
    const topKeys = new Set(op === 'count' ? ['layer', 'place', 'near_me', 'radius_mi', 'filter'] : ['layer', 'place', 'near_me', 'radius_mi', 'filter', 'sort', 'limit', 'show']);
    const hints = op === 'count' ? { limit: 'globe_count has no limit; use globe_list.', sort: 'globe_count has no sort; use globe_list.' } : {};
    const f = collectFilter(layer, args, topKeys, true, hints);
    if (f.error) return apply(f.error);
    let wantSort = null;
    if (op === 'list' && args.sort !== undefined && args.sort !== null) {
      if (typeof args.sort !== 'string' || !SORT_WORDS.includes(args.sort)) return apply(`sort must be one of ${SORT_WORDS.join(', ')}.`);
      const fit = SORTS[args.sort].layers.includes(layer);
      if (!fit) return apply(`${args.sort} is for ${forWords(SORTS[args.sort].layers)}.`);
      wantSort = args.sort;
    }
    const lim = op === 'list' ? readLimit(args) : {};
    if (lim.error) return lim.error;

    const feed = isStatic ? staticFeed(layer) : await readFeed(layer, { military: layer === 'flights' && f.entries.some(e => e.key === 'military' && e.value === true), signal });
    if (feed.line) return feed.line;
    const resolved = await resolveArea({ place: args.place, near_me: args.near_me, radius_mi: args.radius_mi, layer }, { fetcher: online() ? fetcher : null, home: homePoint() });
    if (resolved.error) return resolved.message;
    const area = resolved.area;
    if (layer === 'cables') {                                                        // a cable counts where it lands: the records are the cables with a landing in the area
      feed.a = adapt('cables', { records: cablesIn(feed.cables, areaTest(area) || (() => false), refPoint(area)) });
      feed.a.ctx.info = feed.info;
    }

    let sort, sortWord;
    if (op === 'list') {
      const ref = refPoint(area);
      sortWord = wantSort || (ref ? 'closest' : DEFAULT_SORT[layer]);
      const s = sortFor(sortWord, layer, ref);
      if (s.error) return apply(s.error);
      sort = s.sort;
    }
    const res = runQuery(feed.a.records, { layer, area, where: toWhere(f.entries), op, sort, limit: lim.limit }, feed.a.ctx);
    if (res.error) return errorLine(res, args);

    const kept = memory.keep(res);
    memo = kept ? { layer, tail: `${nounFor(layer, f.entries, 2)} ${areaWords(layer, resolved.phrase)}${filterPhrases(f.entries, layer).length ? ` ${filterPhrases(f.entries, layer).join(' ')}` : ''}` } : null;
    const answer = wrapSource(SOURCE[layer], compose({ layer, res, entries: f.entries, phrase: resolved.phrase, env: feed.env, op, sortWord, limit: lim.limit }));
    return op === 'list' ? await withShow(layer, answer, res.items[0], args.show, signal) : answer;
  }

  async function followup(rawArgs, signal) {
    const args = isObj(rawArgs) ? rawArgs : {};
    for (const k of Object.keys(args)) if (!['refine', 'limit', 'show'].includes(k)) return apply(k === 'sort' ? 'globe_followup has no sort; use refine.' : notFilterable(k));
    if (!online()) return OFF_LINE;
    const word = args.refine === undefined || args.refine === null ? null : args.refine;
    if (word === null && args.show !== true) return apply('say what to find (closest, highest, fastest ...) or show: true.');
    if (word !== null && !(typeof word === 'string' && (SORT_WORDS.includes(word) || word === 'only_military'))) return apply(`refine must be one of ${[...SORT_WORDS, 'only_military'].join(', ')}.`);
    const lim = readLimit(args);
    if (lim.error) return lim.error;

    if (word === null) {                                                            // show alone: the first item last spoken
      const f = memory.first();
      if (f.error) return f.reason === 'nothing spoken' ? COUNT_ONLY : NO_LIST;
      return (await showLine(f.layer, f.item, signal)) || NO_LIST;
    }
    const pk = memory.peek();
    if (pk.error) return NO_LIST;
    const layer = pk.layer;
    let query, sortWord = word;
    if (word === 'only_military') {
      if (layer !== 'flights') return apply(`only_military is for planes.`);
      query = { where: [{ field: 'military', op: 'eq', value: true }], limit: lim.limit ?? 5 };
      sortWord = null;
    } else {
      const s = sortFor(word, layer, refPoint(pk.area));
      if (s.error) return apply(s.error);
      query = { sort: s.sort, limit: lim.limit ?? 1 };
    }
    const res = memory.refine(query);
    if (res.error) return res.error === 'NO_FOLLOWUP' ? NO_LIST : errorLine(res, args);

    const tail = memo && memo.layer === layer ? memo.tail : `${NOUN[layer][1]} in that list`;
    // one clause only (R10): when the list is old as of now (its age when read plus the time since, all one clock) that is the whole account of its age; else how long ago it was read
    const stale = clause([res.env]);
    const age = !stale && res.listAgeMs > 60000 ? ` (from the list I read ${Math.round(res.listAgeMs / 60000)} ${Math.round(res.listAgeMs / 60000) === 1 ? 'minute' : 'minutes'} ago)` : '';
    let out;
    if (res.total === 0) out = `None of those match.`;
    else {
      const k = res.items.length;
      const head = sortWord === null ? `${k === 1 ? 'the one' : `${k} of them`}` : k === 1 ? `the ${sortWord}` : k === res.total ? `listed ${sortWord} first` : `the ${k} ${sortWord}`;
      const lines = itemLines(layer, res.items, res.area, sortWord).join('\n');
      out = `Of the ${fmt(res.total)} ${tail}${stale}${age}, ${head}:\n${lines}`;
    }
    const answer = wrapSource(SOURCE[layer], out);
    return await withShow(layer, answer, res.items[0], args.show, signal);
  }

  // ---- radio_play and radio_stop (radio spec, Voice) ----
  const radio = createRadioControl({ bus, wallpaperClients, viewState, sleep });

  // one ask of the world bridge's radio slice -> { rows } | { line }. A list that has not loaded (stations: null) is asked again every 3 s while `wait.left` lasts (the first ask starts the run); then it is "warming up", never "none".
  async function readRadio(query, wait, signal) {
    for (;;) {
      let res;
      try { res = await localBridges.get('world', '/world/radio', query); } catch { res = { ok: false, reason: 'failed' }; }
      if (!res || !res.ok) return { line: missingLine({ kind: 'radio', why: whyOf(res) }) };
      const body = res.body;
      if (!isObj(body) || body.ok !== true) return { line: missingLine({ kind: 'radio', why: 'bad' }) };
      if (body.stations === null) {
        if (wait.left <= 0 || signal?.aborted) return { line: RADIO_WARMING };
        await sleep(COLD_POLL_MS); wait.left -= COLD_POLL_MS;
        continue;
      }
      if (!Array.isArray(body.stations)) return { line: missingLine({ kind: 'radio', why: 'bad' }) };
      return { rows: radioWords.parseRows(body.stations) };
    }
  }

  // what the wallpaper's view state showed -> the line. `row` is the station asked for (null for near me), `where` the place said or null.
  function radioAnswer(out, row, where) {
    switch (out.kind) {
      case 'none': return RADIO_NOT_CONNECTED;
      case 'playing':
        if (!row) return 'Playing a station near you. It is on the globe and in the music panel.';
        return out.radio.rid === row.rid ? wrapSource('live radio list', `${radioWords.playingLine(row, where)} It is on the globe and in the music panel.`) : RADIO_ANOTHER;
      case 'blocked': return RADIO_BLOCKED;
      case 'error': return `Could not start any station${row ? (where ? ` near ${where}` : '') : ' near you'}: the streams did not answer. Say so plainly.`;
      default: return RADIO_UNSURE;
    }
  }

  async function radioPlay(rawArgs, signal) {
    const args = isObj(rawArgs) ? rawArgs : {};
    for (const k of Object.keys(args)) if (!RADIO_ARGS.includes(k)) return apply(`${keyName(k)} is not something I can play radio by.`);
    const has = v => v !== undefined && v !== null;
    let nearMe = false;
    if (has(args.near_me)) {
      const b = typeof args.near_me === 'string' ? ({ true: true, false: false })[args.near_me.trim().toLowerCase()] : args.near_me;
      if (typeof b !== 'boolean') return apply('near_me must be true or false.');
      nearMe = b;
    }
    let genre = null;
    if (has(args.genre)) {
      genre = radioWords.genreOf(args.genre);
      if (!genre) return apply(`genre must be one of ${radioWords.GENRES.join(', ')}.`);
    }
    let place = null;
    if (has(args.place)) {
      if (typeof args.place !== 'string') return apply('place must be text.');
      place = args.place.trim() || null;
    }
    let q = null;
    if (has(args.station)) {
      q = radioWords.nameQuery(args.station);
      if (!q) return apply('give the station name in letters and digits, 2 to 40 of them.');
    }
    if (nearMe && place) return apply('give a place or near me, not both.');
    if (nearMe && q) return apply('a station name works with a place, not near me.');
    if (!online()) return OFF_LINE;

    // near me: core cannot search (it would have to put home in a request), so the page picks near its own home
    const startNear = async () => radioAnswer(await radio.ask({ op: 'radio_near', genre: genre || 'any' }, signal), null, null);
    if (nearMe) return startNear();

    let steps = [{}], where = null;
    if (place) {
      const resolved = await resolveArea({ place }, { fetcher, home: homePoint() });
      if (resolved.error) return resolved.message;
      if (resolved.area.ref === 'home') return startNear();                             // "here", "my area": the same as near me, and home is not read
      steps = radioWords.asksFor(resolved.area);
      if (!steps) return apply('I can only search a country, a US state, a sea or a city.');
      where = safeWords(String(resolved.area.name || '').split(',')[0], 40) || safeWords(place.split(',')[0], 40) || null;     // "Paris, Ile-de-France" is said as "Paris"
    }

    const wait = { left: COLD_WAIT_MS };
    let row = null;
    for (const step of steps) {
      if (signal?.aborted) return RADIO_CANCELLED;
      const found = await readRadio({ ...step, ...(genre ? { genre } : {}), ...(q ? { q } : {}) }, wait, signal);
      if (found.line) return found.line;
      row = radioWords.pickRow(found.rows);
      if (row) break;
    }
    if (!row) return radioWords.notFoundLine({ genre, station: q, place: where });
    if (signal?.aborted) return RADIO_CANCELLED;
    return radioAnswer(await radio.ask({ op: 'radio', rid: row.rid }, signal), row, where);
  }

  async function radioStop(rawArgs, signal) {
    const args = isObj(rawArgs) ? rawArgs : {};
    for (const k of Object.keys(args)) return apply(`${keyName(k)} is not something I can stop by.`);
    return (await radio.stop(signal)).text;
  }

  // ---- globe_whats_this (entity-context spec §4): the thing selected on the globe, or what the view shows, from the snapshot the turn took ----
  async function whatsThis(rawArgs, ctx) {
    const args = isObj(rawArgs) ? rawArgs : {};
    for (const k of Object.keys(args)) if (k !== 'about') return apply(`${keyName(k)} is not something I can ask about.`);
    const about = args.about === undefined || args.about === null ? 'selection' : args.about;
    if (about !== 'selection' && about !== 'view') return apply('about must be selection or view.');
    // ctx.globe is what the orchestrator took when the question was asked, so a click while this runs changes nothing. undefined = never captured (a call
    // outside a turn, no ctx.turn): the live view state is read once, here. null = captured, and there was no state: no fallback, even if one has arrived since.
    let globe = ctx && ctx.globe;
    // an unsure speaker is not captured either, and the registry lets it run this read tool: inside a turn, undefined is "no state", never the live view
    if (globe === undefined && !(ctx && ctx.turn !== undefined)) { try { globe = (viewState && viewState.current()) || null; } catch { globe = null; } }
    if (!isObj(globe)) return NO_STATE;
    try {
      const deps = { localBridges, home: homePoint(), now, sleep, signal: ctx && ctx.signal };
      const sel = isObj(globe.selection) ? globe.selection : null;
      let out;
      if (about === 'selection' && sel) {
        const e = await entity.describeEntity(sel, deps);
        if (isObj(e) && e.missing) return entity.missingLine(e);
        out = entity.entityText(e);
      } else {
        out = `${about === 'selection' ? `${NOTHING_SELECTED} ` : ''}${entity.viewText(await entity.describeView(globe, deps))}`;
      }
      return out.trim() ? wrapSource('live globe feeds', out) : LOOKUP_FAILED;
    } catch { return LOOKUP_FAILED; }
  }

  // ---- globe_track (track-trails spec, "The tool"): follow the selected plane, ship or satellite, or a plane by callsign or a ship by MMSI ----
  async function track(rawArgs, ctx) {
    const args = isObj(rawArgs) ? rawArgs : {};
    for (const k of Object.keys(args)) if (!['callsign', 'mmsi', 'on'].includes(k)) return apply(`${keyName(k)} is not something I can track by.`);
    const onRaw = args.on === undefined || args.on === null ? true : typeof args.on === 'string' ? ({ true: true, false: false })[args.on.trim().toLowerCase()] : args.on;
    if (typeof onRaw !== 'boolean') return apply('on must be true or false.');
    const on = onRaw;
    const has = v => v !== undefined && v !== null;
    if (has(args.callsign) && has(args.mmsi)) return TRACK_BOTH;

    // which contact: the callsign or MMSI given (checked before any read), else what the turn found selected
    let kind, key, label;
    if (has(args.callsign)) {
      if (typeof args.callsign !== 'string' || !CALLSIGN_ARG.test(args.callsign)) return TRACK_BAD_CALLSIGN;
      if (!online()) return OFF_LINE;                                                  // only the lookup through the bridge needs online lookups; the selection path and a stop make no request
      const cs = args.callsign.toUpperCase();
      const feed = await readFeed('flights', { military: true, lookup: true, signal: ctx?.signal });     // a callsign is looked up in whatever planes the bridge serves, military-only included (nothing is counted or said about them; a snapshot past 30 minutes is refused)
      if (feed.line) return feed.line;
      const hits = feed.a.records.filter(r => Array.isArray(r) && typeof r[1] === 'string' && r[1].trim().toUpperCase() === cs);       // a row is [icao24, callsign, ...]
      if (hits.length > 1) return `Could not track that: more than one plane is using the callsign ${cs}; click the one you mean.`;
      const id = hits.length === 1 && typeof hits[0][0] === 'string' ? hits[0][0].trim() : '';
      if (!ICAO_RE.test(id)) return `Could not find a plane with the callsign ${cs} in the feed${clause([feed.env])}. It may be out of coverage, or already landed.`;       // a "not there" from an old snapshot says how old it is
      kind = 'flight'; key = id.toLowerCase(); label = cs;
    } else if (has(args.mmsi)) {
      if (typeof args.mmsi !== 'string' || !MMSI_ARG.test(args.mmsi)) return TRACK_BAD_MMSI;
      if (!online()) return OFF_LINE;
      let res;
      try { res = await localBridges.get('ships', '/ships/info', { mmsi: args.mmsi }); } catch { res = { ok: false, reason: 'failed' }; }
      if (!res || !res.ok) return failureLine(FEED.ships, res);
      if (!isObj(res.body)) return feedLine(FEED.ships, 'bad');
      if (!isObj(res.body.ship)) return `Could not find a ship with the MMSI ${args.mmsi} in the feed.`;
      kind = 'ship'; key = args.mmsi; label = `ship ${args.mmsi}`;
    }

    // the selection captured when the turn began (a click while this runs changes nothing); undefined = no turn, read the live state once; null = no state
    let globe = ctx && ctx.globe;
    if (globe === undefined && !(ctx && ctx.turn !== undefined)) { try { globe = (viewState && viewState.current()) || null; } catch { globe = null; } }
    if (!isObj(globe)) return NO_STATE;
    const sel = isObj(globe.selection) ? globe.selection : null;

    if (kind === undefined) {                                                          // no callsign or MMSI: the selection
      if (!on && !(sel && sel.tracked === true)) return NOTHING_TRACKED;
      if (!sel) return TRACK_NOTHING;
      if (!FOLLOWABLE.includes(sel.kind)) return TRACK_ONLY;
      if (typeof sel.key !== 'string' || !KEY_RE.test(sel.key)) return TRACK_BAD_KEY;
      kind = sel.kind; key = sel.key; label = THAT[kind];
    } else if (!on && !(sameSel(sel, kind, key.toLowerCase()) && sel.tracked === true)) return NOTHING_TRACKED;

    bus?.emit('globe', { op: 'track', kind, key, on });
    if (wallpaperClients() === 0) return on ? TRACK_NOT_CONNECTED : STOP_NOT_CONNECTED;
    const want = key.toLowerCase();
    if (on) return (await confirmView(v => sameSel(v, kind, want) && v.tracked === true, ctx?.signal)) ? `The globe is now tracking ${label}.` : TRACK_UNSURE;
    return (await confirmView(v => !sameSel(v, kind, want) || v.tracked !== true, ctx?.signal)) ? STOP_SEEN : STOP_UNSURE;
  }

  // ---- globe_launches (launches spec, Voice): the launch list on the world bridge, in words. Reads only; home, coordinates and the globe are never touched ----
  const LAUNCH_WHEN = ['next', 'today', 'week'];
  async function launches(rawArgs) {
    const args = isObj(rawArgs) ? rawArgs : {};
    for (const k of Object.keys(args)) if (k !== 'when') return apply(`${keyName(k)} is not something I can ask about.`);
    const when = args.when === undefined || args.when === null ? 'next' : args.when;
    if (typeof when !== 'string' || !LAUNCH_WHEN.includes(when)) return apply('when must be next, today or week.');
    if (!online()) return OFF_LINE;
    let res;
    try { res = await localBridges.get('world', '/world/layer', { name: 'launches' }); } catch { res = { ok: false, reason: 'failed' }; }
    if (!res || !res.ok) return missingLine({ kind: 'launch', why: whyOf(res) });
    const body = res.body;
    if (!isObj(body) || body.ok !== true) return missingLine({ kind: 'launch', why: 'bad' });
    // the source's own account of its last run: a refused or unreachable service is not "not loaded yet" (its error text is outside text and is not passed on)
    const refused = isObj(body.source) && body.source.ok === false;
    if (body.launches === null && refused && typeof body.source.error === 'string' && body.source.error) return 'Could not read the launch list: it could not be loaded (Launch Library 2 refused or is unreachable). Say the launch service did not answer and to try again later; do not say there are none.';
    if (body.launches === null) return 'Could not read the launch list yet: it has not loaded (warming up). Say it is warming up and to try again in a minute; do not say there are none.';
    if (!Array.isArray(body.launches)) return missingLine({ kind: 'launch', why: 'bad' });
    const t = now();                                                                   // core's clock: only for the launch times (NET against now); the list's age is the bridge's own stamps
    const out = launchWords.compose({ launches: body.launches, when, now: t, tz: timeZone, stale: body.stale === true, env: envelope('launches', body), capped: body.capped === true });
    return out.wrap ? wrapSource('live launch feed', out.text) : out.text;
  }

  // ---- globe_filter_flights (military-filters spec §4): narrow the planes the globe draws. A command REPLACES the filter: a `reset` event first, then one event per field ----
  function filterFlights(rawArgs) {
    const args = isObj(rawArgs) ? rawArgs : {};
    for (const k of Object.keys(args)) if (!FLT_ARGS.includes(k)) return filt(`${keyName(k)} is not something I can filter by.`);
    const has = v => v !== undefined && v !== null;
    const flag = k => {
      if (!has(args[k])) return { value: false };
      const b = typeof args[k] === 'string' ? ({ true: true, false: false })[args[k].trim().toLowerCase()] : args[k];
      return typeof b === 'boolean' ? { value: b } : { error: filt(`${k} must be true or false.`) };
    };
    const mil = flag('military'); if (mil.error) return mil.error;                   // only true counts: false is "nothing to do"
    const clr = flag('clear'); if (clr.error) return clr.error;
    let code = null;
    if (has(args.airline)) {
      code = typeof args.airline === 'string' && args.airline.length <= 40 ? airlineCode(args.airline) : null;
      if (!code) return FILTER_CODE;
    }
    let cls = null;
    if (has(args.type_class)) {
      cls = typeof args.type_class === 'string' ? args.type_class.trim().toLowerCase() : null;
      if (!PLANE_CLASSES.includes(cls)) return filt(`type_class must be one of ${PLANE_CLASSES.join(', ')}.`);
    }
    const alt = k => {
      if (!has(args[k])) return {};
      const v = typeof args[k] === 'string' && args[k].trim() !== '' ? Number(args[k]) : args[k];
      return finite(v) && v >= ALT_LO && v <= ALT_HI ? { value: Math.round(v) } : { error: filt(`${k} must be a number from ${ALT_LO} to ${ALT_HI}.`) };
    };
    const lo = alt('min_alt_ft'); if (lo.error) return lo.error;
    const hi = alt('max_alt_ft'); if (hi.error) return hi.error;
    if (lo.value !== undefined && hi.value !== undefined && lo.value > hi.value) return filt('min_alt_ft cannot be more than max_alt_ft.');

    const fields = [{ field: 'reset', value: 'all' }];                              // always first: a command replaces the filter
    if (mil.value) fields.push({ field: 'military', value: 'only' });
    if (code) fields.push({ field: 'airline', value: code });
    if (cls) fields.push({ field: 'type_class', value: cls });
    if (lo.value !== undefined) fields.push({ field: 'min_alt_ft', value: lo.value });
    if (hi.value !== undefined) fields.push({ field: 'max_alt_ft', value: hi.value });
    if (fields.length === 1 && !clr.value) return FILTER_WHAT;
    for (const f of fields) bus?.emit('globe', { op: 'filter', kind: 'flight', ...f });
    if (wallpaperClients() === 0) return FILTER_NOT_CONNECTED;
    if (fields.length === 1) return `I asked the globe to clear the plane filter. ${FILTER_UNSURE}`;

    const noun = cls ? CLASS_PLURAL[cls] : 'planes';
    const who = [mil.value ? 'military' : null, code ? `${airlineName(code) ? `${airlineName(code)} (${code})` : code}` : null].filter(Boolean);
    const band = lo.value !== undefined && hi.value !== undefined ? `between ${fmt(lo.value)} and ${fmt(hi.value)} ft` : lo.value !== undefined ? `above ${fmt(lo.value)} ft` : hi.value !== undefined ? `below ${fmt(hi.value)} ft` : '';
    const what = [...who, noun].join(' ') + (band ? ` ${band}` : '');
    return `I asked the globe to show only ${what}. This replaces any filter that was set. ${FILTER_UNSURE}${mil.value ? ' That needs the MILITARY layer, which the globe turns on itself.' : ''}`;
  }

  return [
    {
      name: 'globe_count', effect: 'read', volatile: true, untrusted: true, timeoutMs: 15000,
      examples: ['how many planes are over Texas', 'how many planes are in the air right now', 'how many ships are in the Gulf of Mexico', 'any planes squawking 7700', 'how many tankers are near me', 'how many earthquakes in the last day'],
      hint: 'globe_count: how many planes, ships, buses, trams, trains, quakes, fires or disasters are in a place right now, and how many dams, data centers or (with a cable file installed) undersea cables are in an area; use it, never lookup_knowledge, for these counts',
      description: 'Count what the live globe feeds show right now: planes, ships, buses and trams (transit), quakes (M4.5 and up, 48 hours), US wildfires or disaster alerts, in a country, US state, sea or city (place), near the user (near_me), or worldwide when neither is given. Optional filter. Read-only; it does not move the globe.',
      params: schema(['layer'], 'count'),
      run: (args, ctx) => ask('count', args, ctx?.signal),
    },
    {
      name: 'globe_list', effect: 'read', volatile: true, untrusted: true, timeoutMs: 15000,
      examples: ['which planes are above 40,000 feet near me', 'which ships are heading to Houston', 'what was the biggest earthquake today', 'any wildfires over 10,000 acres', "where's the 7 bus", 'show me the fastest ships near me'],
      hint: "globe_list: which planes, ships, buses, trams, quakes or fires (biggest, highest, fastest, nearest) in a place right now; a bus: layer transit",
      description: 'List the top planes, ships, buses and trams (layer transit, filter route), quakes, fires or disaster alerts in a place right now, sorted (default: nearest for a city or near me, else highest planes, fastest ships, biggest quakes and fires, newest alerts). Optional filter; limit 1 to 10 (default 5). Set show true only when the user asks to see the first one on the globe.',
      params: schema(['layer'], 'list'),
      run: (args, ctx) => ask('list', args, ctx?.signal),
    },
    {
      name: 'globe_followup', effect: 'read', volatile: true, untrusted: true, timeoutMs: 15000,
      examples: ['which of those is the closest', 'which one is the highest', 'which of those is the fastest', 'show me that one', 'show me the fastest one'],
      hint: "globe_followup: 'which of those is the closest / highest / fastest', or 'show me that one', right after a globe_count or globe_list",
      description: 'Refine the last count or list without asking the feeds again (kept for 5 minutes): the closest, highest, lowest, fastest, slowest, biggest or newest of them. show true selects the first one on the globe.',
      params: schema([], 'followup'),
      run: (args, ctx) => followup(args, ctx?.signal),
    },
    {
      name: 'globe_whats_this', effect: 'read', volatile: true, untrusted: true, timeoutMs: 15000,
      examples: ["what's this", 'what plane is that', 'where is it going', 'what ship is this', 'how high is it', 'what am I looking at on the globe'],
      hint: "globe_whats_this: 'what's this / where is it going / how high is it' about what is selected on the globe, or 'what am I looking at' on the globe; use it, never lookup_knowledge, for the selected plane, ship, satellite or point",
      description: "What is selected on the globe (a plane, ship, satellite, point or planet), or what the view shows. For 'what's this', 'where is it going', 'how high is it', 'what am I looking at'.",
      params: { type: 'object', properties: { about: { type: 'string', enum: ['selection', 'view'], description: 'selection (default): what is highlighted; view: what the globe is showing' } }, additionalProperties: false },
      run: (args, ctx) => whatsThis(args, ctx),
    },
    {
      name: 'globe_launches', effect: 'read', volatile: true, untrusted: true, timeoutMs: 15000,
      examples: ["when's the next launch", 'any rocket launches today', "what's launching this week", 'when is the next SpaceX launch', 'is there a rocket launch tonight'],
      hint: 'globe_launches: when the next rocket launch is, or which launches are today or this week; use it, never lookup_knowledge, for launches',
      description: 'The rocket launches on the live launch list: the next ones (default), the ones today, or the ones in the next 7 days, with the rocket, mission, site, time (local) and status. Launch times are NET (no earlier than) and move. Read-only; it does not move the globe.',
      params: { type: 'object', properties: { when: { type: 'string', enum: LAUNCH_WHEN, description: 'next (default): the next launches; today; week: the next 7 days' } }, additionalProperties: false },
      run: args => launches(args),
    },
    {
      // trusted on purpose: the result is a fixed sentence built from validated ids, never a bridge field (the group leaves this one out of its untrusted map)
      name: 'globe_track', effect: 'read', volatile: true, untrusted: false, timeoutMs: 15000,
      examples: ['track that plane', 'follow flight AAL750', 'track the ship 366999712', 'follow that satellite', 'stop tracking'],
      hint: "globe_track: 'track that plane', 'follow flight AAL750', 'track that ship', 'stop tracking'; use it, never lookup_knowledge",
      description: 'Follow a plane, ship or satellite on the globe: keeps it selected, keeps the camera on it, draws its trail. With no callsign or mmsi it uses what is selected. on false stops following.',
      params: { type: 'object', properties: { callsign: s('plane callsign, e.g. AAL750'), mmsi: s('ship MMSI, 9 digits'), on: { type: 'boolean', description: 'false to stop' } }, additionalProperties: false },
      run: (args, ctx) => track(args, ctx),
    },
    {
      // trusted on purpose, like globe_track: the result is a fixed sentence built from validated arguments, never a bridge field (the group leaves it out of its untrusted map)
      name: 'globe_filter_flights', effect: 'read', volatile: true, untrusted: false, timeoutMs: 15000,
      examples: ['show only military planes', 'only Delta flights', 'only helicopters', 'show planes above 30,000 feet', 'clear the filter'],
      hint: "globe_filter_flights: 'show only military', 'only Delta', 'only helicopters', 'planes above 30,000 feet', 'clear the filter'; use it, never lookup_knowledge",
      description: 'Show only some planes on the globe: military, an airline, a type of aircraft or an altitude band. clear true removes the filter.',
      params: { type: 'object', properties: { military: { type: 'boolean', description: 'only military planes' }, airline: s('name or 3-letter code, e.g. Delta, DAL'), type_class: { type: 'string', enum: PLANE_CLASSES, description: 'kind of aircraft' }, min_alt_ft: n('feet'), max_alt_ft: n('feet'), clear: { type: 'boolean', description: 'true removes the filter' } }, additionalProperties: false },
      run: args => filterFlights(args),
    },
    {
      // untrusted: a station name is outside text. It also sends an op (the documented exception of link spec §4), so it says only what the view state shows. timeoutMs is the budget: place 5 s, the cold-start wait up to 60 s,
      // at most 4 radius asks of 2 s, the confirmation up to 20 s (93 s at worst); a warm call takes a few seconds.
      name: 'radio_play', effect: 'read', volatile: true, untrusted: true, timeoutMs: 100000,
      examples: ['play a radio station from Tokyo', 'play jazz radio near Paris', 'play radio near me', 'play Radio Paradise'],
      hint: 'radio_play: starts a live radio station on the desktop globe, from a place, a genre or a name; use it, never lookup_knowledge or the music tools, for radio',
      description: 'Play a live radio station on the globe: from a place, of a genre, by name, or near me (not a place and near me together).',
      params: { type: 'object', properties: { place: s('country, US state, sea or city'), near_me: { type: 'boolean', description: 'near me' }, genre: { type: 'string', enum: radioWords.GENRES, description: 'kind of station' }, station: s('station name') }, additionalProperties: false },
      run: (args, ctx) => radioPlay(args, ctx?.signal),
    },
    {
      // trusted on purpose: the result is one fixed sentence and no bridge is read (the group leaves it out of its untrusted map)
      name: 'radio_stop', effect: 'read', volatile: true, untrusted: false, timeoutMs: 15000,
      examples: ['stop the radio', 'turn off the radio', 'radio off'],
      hint: "radio_stop: 'stop the radio', 'turn off the radio' (the globe radio only: a bare stop is the music player)",
      description: 'Stop the globe radio.',
      params: { type: 'object', properties: {}, additionalProperties: false },
      run: (args, ctx) => radioStop(args, ctx?.signal),
    },
    ...drawTools,
    ...routeTools,
    ...layerTools,
  ];
}

// ---- schemas: tight on purpose (flat named keys with the unit in the name, small enums, one phrase each) ----
const n = d => ({ type: 'number', description: d });
const s = d => ({ type: 'string', description: d });
const FILTER_SCHEMA = {
  type: 'object', description: 'optional; only keys that fit the layer', additionalProperties: false,
  properties: {
    altitude_above_ft: n('planes, feet'), altitude_below_ft: n('planes, feet'),
    speed_above_kt: n('knots'), speed_below_kt: n('knots'),
    vertical_rate_above_fpm: n('planes, feet per minute'), vertical_rate_below_fpm: n('planes, feet per minute'),
    airline: s('planes: name or 3-letter code, e.g. Delta, DAL'), callsign_starts_with: s('planes'),
    military: { type: 'boolean', description: 'planes' }, squawk: s('planes: 7700'), type_code: s('planes: B738'),
    ship_class: { type: 'string', enum: SHIP_CLASSES, description: 'ships' }, destination: s('ships: port name'), flag: s('ships: 2 letters'),
    route: s('transit, e.g. 7'), mode: { type: 'string', enum: TRANSIT_MODE_LIST, description: 'transit' }, delay_above_min: n('transit, min'),
    magnitude_above: n('quakes'), newer_than_hours: n('quakes, disasters; "today" is 24'),
    acres_above: n('fires'), contained_below_pct: n('fires'),
    power_above_mw: n('data centers, MW'), height_above_m: n('dams, metres'), capacity_above_mcm: n('dams, million cubic metres'),
    alert_level: { type: 'string', enum: ['red', 'orange', 'green'], description: 'disasters' }, event_type: { type: 'string', enum: EVENT_TYPES, description: 'disasters' },
  },
};
function schema(required, kind) {
  const sortEnum = SORT_WORDS;
  const area = {
    place: s('country, US state, sea or city, e.g. Texas, Gulf of Mexico, Houston; omit for the whole world'),
    near_me: { type: 'boolean', description: 'near me, overhead, here' },
    radius_mi: n('miles, with a city or near_me'),
  };
  const properties = kind === 'followup'
    ? { refine: { type: 'string', enum: [...sortEnum, 'only_military'], description: 'which of the last list' }, limit: { type: 'integer', description: '1 to 10' }, show: { type: 'boolean', description: 'true ONLY if the user asked to see it on the globe' } }
    : { layer: { type: 'string', enum: LAYERS, description: 'what to ask about' }, ...area, filter: FILTER_SCHEMA,
      ...(kind === 'list' ? { sort: { type: 'string', enum: sortEnum, description: 'default depends on the layer' }, limit: { type: 'integer', description: '1 to 10, default 5' }, show: { type: 'boolean', description: 'true ONLY if the user asked to see it on the globe' } } : {}) };
  return { type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false };
}

module.exports = { createGlobeTools, createRadioControl, SELECT_SEEN, SELECT_UNSURE, NOT_CONNECTED, FILTER_KEYS, LAYERS };
