// Builds src/core/globe/regions.json: the country, state and sea outlines the globe questions use (Natural Earth, public domain).
//   node scripts/build-globe-regions.js <path to jarvis-desktop wallpaper/globe-regions.js>
// The wallpaper file is a browser assignment, `window.GLOBE_REGIONS={...};`. It is never executed here: the text after the `=` is sliced out and
// JSON.parse'd, so anything else in the file (or a tampered copy) cannot run. Anything after the object that is not JSON makes the build fail.
//
// Output: { v, q, source, countries: [[name, iso2, rings]], states: [[name, country, type, iso3166-2, rings]], marine: [[name, class, rings]] }
// `rings` is packed as in the wallpaper: [n, lat0, lon0, dLat1, dLon1, ..., n, ...] in 1/q degree (q 100). The `places` table and the
// country statistics are dropped (about 0.7 MB left).
const fs = require('fs');
const path = require('path');

const MARKER = 'window.GLOBE_REGIONS=';
const SOURCE = 'Natural Earth 1:50m (public domain), from jarvis-desktop wallpaper/globe-regions.js';

function parseRegions(text) {
  const at = String(text).indexOf(MARKER);
  if (at < 0) throw new Error('no window.GLOBE_REGIONS= assignment found');
  const json = String(text).slice(at + MARKER.length).trim().replace(/;\s*$/, '');
  return JSON.parse(json);                                              // throws on anything that is not plain JSON
}

const isRings = a => Array.isArray(a) && a.every(Number.isInteger);

function trim(g) {
  if (!g || g.v !== 1 || !Number.isInteger(g.q) || !Array.isArray(g.countries) || !Array.isArray(g.states) || !Array.isArray(g.marine)) throw new Error('unexpected GLOBE_REGIONS shape');
  const countries = g.countries.map(c => [c[0], c[1] || '', c[7]]);
  const states = g.states.map(s => [s[0], s[1], s[2], s[3], s[4]]);
  const marine = g.marine.map(m => [m[0], m[1], m[2]]);
  for (const r of [...countries.map(c => c[2]), ...states.map(s => s[4]), ...marine.map(m => m[2])]) if (!isRings(r)) throw new Error('unexpected ring data');
  return { v: 1, q: g.q, source: SOURCE, countries, states, marine };
}

function build(text) { return trim(parseRegions(text)); }

function main(argv) {
  const input = argv[2];
  if (!input) { console.error('usage: node scripts/build-globe-regions.js <path to globe-regions.js>'); process.exit(2); }
  const out = build(fs.readFileSync(input, 'utf8'));
  const dest = path.join(__dirname, '..', 'src', 'core', 'globe', 'regions.json');
  fs.writeFileSync(dest, JSON.stringify(out));
  console.log(`regions.json: ${out.countries.length} countries, ${out.states.length} states, ${out.marine.length} marine, ${(fs.statSync(dest).size / 1024).toFixed(0)} KB`);
}

if (require.main === module) main(process.argv);
module.exports = { parseRegions, build, MARKER };
