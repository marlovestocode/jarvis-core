// A position as a named place, never as coordinates: the smallest state outline, else the country, else the sea or ocean, from the vendored
// outline table (regions.json); a whole-degree phrase only when no outline holds the point. Within 30 miles of home it is "near home" and
// names nothing. Pure: no network, no timers; the table is decoded on the first call (about 26 ms) and kept.
// Spec: jarvis-desktop docs/superpowers/specs/2026-12-01-entity-context-design.md §8.
//
//   placeOf(lat, lon, { home }) -> { text, nearHome, kind }
//     kind: 'state' | 'country' | 'sea'  text is the name ("Texas, United States", "Finland", "the North Atlantic Ocean")
//           'coords'                      text is "around 28° N, 79° W" (whole degrees)
//           'home'                        text is null, nearHome is true
//           null                          the position was not numbers: text is null
//   countryName(isoCode) -> "Cyprus" | "the United States" | null
//
// The wallpaper's city table is not in core's outline file, so no city is ever named: a place is a state, a country or a sea.
const { decodeRings, regionBbox } = require('./area');
const { haversineMi, matchesBbox, pointInArea } = require('./query');

const NEAR_HOME_MI = 30;

const THE_COUNTRIES = new Set(['United Kingdom', 'United Arab Emirates', 'Netherlands', 'Czech Republic', 'Philippines', 'Democratic Republic of the Congo', 'Republic of the Congo', 'Dominican Republic',
  'Central African Republic', 'Marshall Islands', 'Solomon Islands', 'Cayman Islands', 'Falkland Islands', 'Faroe Islands', 'Cook Islands', 'Maldives', 'Seychelles', 'Comoros']);
const withThe = n => (n === 'United States of America' ? 'the United States' : THE_COUNTRIES.has(n) ? 'the ' + n : /^The /.test(n) ? 'the ' + n.slice(4) : n);   // the table already says "The Bahamas"
const plain = n => (n === 'United States of America' ? 'United States' : n);       // after a state: "Texas, United States"
const titleCase = s => (s === s.toUpperCase() ? s.toLowerCase().replace(/(^|\s)\S/g, c => c.toUpperCase()) : s);   // the data has SOUTHERN OCEAN, INDIAN OCEAN
const finite = v => typeof v === 'number' && Number.isFinite(v);

let TABLE = null;
function table() {
  if (TABLE) return TABLE;
  const R = require('./regions.json');
  const entry = (name, country, kind, packed) => {
    const rings = decodeRings(packed, R.q);
    return { name, country, kind, bbox: regionBbox(rings), area: { type: 'polygon', rings } };
  };
  const states = R.states.map(s => entry(s[0], s[1], 'state', s[4]));
  const countries = R.countries.map(c => entry(c[0], c[0], 'country', c[2]));
  const seas = R.marine.map(m => entry(titleCase(m[0]), '', 'sea', m[2]));
  const codes = new Map(R.countries.map(c => [String(c[1]).toUpperCase(), c[0]]));
  return (TABLE = { buckets: [states, countries, seas], codes });
}

function find(lat, lon) {
  for (const bucket of table().buckets) {
    for (const e of bucket) if (matchesBbox(e.bbox, lat, lon) && pointInArea(e.area, lat, lon)) return e;
  }
  return null;
}

const wholeDegrees = (lat, lon) => `around ${Math.abs(Math.round(lat))}° ${lat < 0 ? 'S' : 'N'}, ${Math.abs(Math.round(lon))}° ${lon < 0 ? 'W' : 'E'}`;
const sea = n => (/^the /i.test(n) ? n : 'the ' + n);

// home: { lat, lon } | null. Reading the home point is fine; it is never written into the text.
function placeOf(lat, lon, { home = null } = {}) {
  if (!finite(lat) || !finite(lon)) return { text: null, nearHome: false, kind: null };
  if (home && finite(home.lat) && finite(home.lon) && haversineMi(lat, lon, home.lat, home.lon) <= NEAR_HOME_MI) return { text: null, nearHome: true, kind: 'home' };
  const e = find(lat, lon);
  if (!e) return { text: wholeDegrees(lat, lon), nearHome: false, kind: 'coords' };
  if (e.kind === 'state') return { text: `${e.name}, ${plain(e.country)}`, nearHome: false, kind: 'state' };
  if (e.kind === 'country') return { text: withThe(e.name), nearHome: false, kind: 'country' };
  return { text: sea(e.name), nearHome: false, kind: 'sea' };
}

function countryName(code) {
  if (typeof code !== 'string' || !/^[A-Za-z]{2}$/.test(code)) return null;
  const n = table().codes.get(code.toUpperCase());
  return n ? withThe(n) : null;
}

module.exports = { placeOf, countryName, table, NEAR_HOME_MI };
