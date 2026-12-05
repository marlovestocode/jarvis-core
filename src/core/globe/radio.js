// Radio stations for the voice tool (radio_play): which question to ask the world bridge, which station to take, and the words for it. Pure: nothing is read or sent.
// Spec: jarvis-desktop docs/superpowers/specs/2026-12-01-radio-design.md ("Voice").
//
// A station here is one row of the world bridge's /world/radio answer (the light shape, never an address):
//   [ rid, lat, lon, cc, name, g, c, b ]  and, when the ask had a position, a ninth element km
//   rid 1 .. 2^40 | cc two capitals or '' | name up to 48 characters of outside text | g genre bit mask | c codec 0 MP3, 1 AAC+, 2 AAC, 3 OGG, 4 FLAC, 5 unknown | b kbit/s, 0 when not given
// pickRow() is a COPY of the wallpaper's Radio.pick rule for answers that come back in rank order (the first radius that holds a station, the best rank in it); the case
// table test/fixtures/radio-pick-cases.json is carried by both repos' tests (test/globe-radio.test.js here, test/radio.test.js there), so the two cannot drift apart unseen.
//
// Rules this file keeps:
//   - a position that goes into a query is a PUBLIC place the user named, rounded to 3 decimals (the bridge's own precision). Home is never read here.
//   - a row's position is not kept at all: the words never carry coordinates, a distance or an address (the bridge sends no address to core).
//   - the station name is outside text: it leaves here only through safeWords (letters, digits and a few marks, 40 characters).
const { haversineMi } = require('./query');
const { safeWords } = require('./feed-words');
const { countryName } = require('./place');
const { RADIO_GENRES } = require('./view-state');

const GENRES = RADIO_GENRES;
const GENRE_WORD = Object.freeze({ hiphop: 'hip hop' });
const CODECS = Object.freeze(['MP3', 'AAC+', 'AAC', 'OGG', 'FLAC']);
const RADII_KM = Object.freeze([60, 150, 400, 1000]);                 // the city steps: the first one that holds a station wins
const MAX_AREA_KM = 800;                                               // a state or a sea: its box's half-diagonal, at most this
const MAX_RID = 2 ** 40;
const KM_PER_MI = 1.609344;

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const finite = v => typeof v === 'number' && Number.isFinite(v);
const round3 = v => Math.round(v * 1000) / 1000;
const kmBetween = (a, b, c, d) => haversineMi(a, b, c, d) * KM_PER_MI;

// the model's genre word -> one of the 20, or null ("hip hop" and "Hip-Hop" are hiphop)
function genreOf(v) {
  if (typeof v !== 'string') return null;
  const g = v.trim().toLowerCase().replace(/[\s-]+/g, '');
  return GENRES.includes(g) ? g : null;
}
const genreWords = g => (GENRE_WORD[g] || g);

// a station name the user said -> the bridge's `q` pattern (/^[a-z0-9 .'&-]{2,40}$/i), or null when nothing usable is left
function nameQuery(v) {
  if (typeof v !== 'string') return null;
  const q = v.normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9 .'&-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40).trim();
  return q.length >= 2 ? q : null;
}

// one bridge row -> { rid, cc, name, c, b } | null. The position is checked and then dropped.
function parseRow(r) {
  if (!Array.isArray(r) || r.length < 8) return null;
  const [rid, lat, lon, cc, name, , c, b] = r;
  if (!Number.isSafeInteger(rid) || rid < 1 || rid > MAX_RID) return null;
  if (!finite(lat) || !finite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  if (typeof name !== 'string') return null;
  return { rid, cc: typeof cc === 'string' && /^[A-Z]{2}$/.test(cc) ? cc : '', name: safeWords(name, 40).trim(), c: Number.isInteger(c) && c >= 0 && c <= 5 ? c : 5, b: finite(b) && b > 0 ? Math.round(b) : 0 };
}
const parseRows = list => (Array.isArray(list) ? list.map(parseRow).filter(Boolean) : []);

// the best station of an answer that is in rank order: the first row (not in skip)
const pickRow = (rows, skip) => (Array.isArray(rows) ? rows.find(r => r && !(skip && skip.has(r.rid))) || null : null);

// the box of a state or sea outline -> { lat, lon, km } for a radius ask: the box's centre and its half-diagonal, at most MAX_AREA_KM
function boxAsk(bbox) {
  const { south, north, west, east } = bbox;
  const lat = (south + north) / 2;
  const span = west <= east ? east - west : east + 360 - west;           // west > east: the box crosses +-180
  let lon = west + span / 2;
  if (lon > 180) lon -= 360;
  const corners = [[south, west], [south, east], [north, west], [north, east]];
  const km = Math.max(...corners.map(([la, lo]) => kmBetween(lat, lon, la, lo)));
  return { lat: round3(lat), lon: round3(lon), km: Math.min(MAX_AREA_KM, Math.max(1, Math.ceil(km))) };
}

// a resolved area (src/core/globe/area.js) -> the asks to make, one after another, until a station comes back. null: not something a search can use.
//   a country -> its two letters | a state or a sea -> its box as a centre and radius | a city -> 60, 150, 400, 1000 km around it
function asksFor(area) {
  if (!isObj(area)) return null;
  if (area.type === 'polygon') {
    if (area.kind === 'country' && typeof area.code === 'string' && /^[A-Za-z]{2}$/.test(area.code)) return [{ cc: area.code.toUpperCase() }];
    return isObj(area.bbox) && [area.bbox.south, area.bbox.north, area.bbox.west, area.bbox.east].every(finite) ? [boxAsk(area.bbox)] : null;
  }
  if (area.type === 'radius' && area.ref === 'place' && finite(area.lat) && finite(area.lon) && Math.abs(area.lat) <= 90 && Math.abs(area.lon) <= 180) {
    return RADII_KM.map(km => ({ lat: round3(area.lat), lon: round3(area.lon), km }));
  }
  return null;
}

// ---- words ----
const article = w => (/^[aeiou]/i.test(w) ? 'an' : 'a');

// "a jazz radio station", "a radio station called Radio Paradise", "an oldies radio station"
function subject({ genre, station }) {
  const g = genre ? `${genreWords(genre)} ` : '';
  const kind = `${g}radio station`;
  const lead = `${article(kind)} ${kind}`;
  const named = station ? safeWords(station, 40) : '';
  return named ? `${lead} called ${named}` : lead;
}

// the line for "no station": the user's own word cut to safe words, or the name the place resolved to
const notFoundLine = ({ genre, station, place }) => `Could not find ${subject({ genre, station })}${place ? ` near ${place}` : ''}. Say so plainly; do not invent one.`;

// "MP3 128 kbps" | "MP3" | "128 kbps" | ''
function techWords(row) {
  const parts = [];
  if (Number.isInteger(row.c) && row.c >= 0 && row.c < CODECS.length) parts.push(CODECS[row.c]);
  if (row.b > 0) parts.push(`${row.b} kbps`);
  return parts.join(' ');
}

// the row -> 'Playing "Europe 2" from France, MP3 128 kbps, near Paris.'  `place` is the resolved or said place, or null. The name is cut to safe words.
function playingLine(row, place) {
  const country = row.cc ? countryName(row.cc) : null;
  const tech = techWords(row);
  const near = place && !(country && place.toLowerCase().replace(/^the /, '') === country.toLowerCase().replace(/^the /, '')) ? `near ${place}` : '';
  const head = row.name ? `Playing "${row.name}"` : 'Playing a station';
  return [head + (country ? ` from ${country}` : ''), tech, near].filter(Boolean).join(', ') + '.';
}

module.exports = { GENRES, CODECS, RADII_KM, MAX_AREA_KM, MAX_RID, genreOf, genreWords, nameQuery, parseRow, parseRows, pickRow, boxAsk, asksFor, round3, subject, notFoundLine, techWords, playingLine };
