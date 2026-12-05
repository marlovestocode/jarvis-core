// The infrastructure lists behind "how many dams are in Texas" and "data centers near Dallas" (plan 27, plan 15's infrastructure spec "Core"). Static: read from files on this PC, never from a network.
//   createInfra({ file, cablesFile, readFile }) -> { datacenters(), dams(), cables() }
//     datacenters() / dams() -> { ok: true, records, asof, ... } | { ok: false, reason: 'bad' }
//     cables()               -> { ok: true, cables, asof }       | { ok: false, reason: 'missing' | 'bad' }
//   cablesIn(cables, inside, from) -> the cables with a landing point inside the area, as records the query engine reads (lat and lon: the landing nearest `from`, else the first one in the area)
//   WHO says what each list is: SOURCES (the answer names it: "OpenStreetMap lists ...", never a bare count)
//
// Files: infra.json (committed; built by scripts/build-globe-infra.js from the wallpaper's infra-data.js) and infra-cables.json (the user's own cable file converted the same way, git-ignored, absent on most
// machines). Both are read once, on the first question, and kept. A file that is there but does not fit its shape is "bad", never a half answer. Names in them are outside text (OpenStreetMap volunteers,
// Global Dam Watch authors): the tools cut them down before speaking and quote the answer as source data.
const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, 'infra.json');
const CABLES_FILE = path.join(__dirname, 'infra-cables.json');

// what each list is, for the answer's own words
const SOURCES = Object.freeze({
  datacenters: Object.freeze({ lister: 'OpenStreetMap', what: 'named data centers', note: 'It is a volunteer map, so some data centers are missing.' }),
  dams: Object.freeze({ lister: 'Global Dam Watch', what: 'dams', note: null }),
  cables: Object.freeze({ lister: 'Your cable file', what: 'undersea cables', note: 'A cable is counted where it lands.' }),
});
// what "the dams on file" means for each cut rung the wallpaper's builder may have used (infrastructure spec "The data": height or capacity, named)
const DAM_CUTS = Object.freeze([['30 m', '100 million cubic metres'], ['45 m', '250 million cubic metres'], ['60 m', '500 million cubic metres']]);

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const finite = v => typeof v === 'number' && Number.isFinite(v);
const fits = (cols, n) => cols.every(c => Array.isArray(c) && c.length === n);
const posOk = (lat, lon) => lat.every(v => finite(v) && v >= -90 && v <= 90) && lon.every(v => finite(v) && v >= -180 && v <= 180);
const textOrNull = v => (typeof v === 'string' && v ? v : null);
const numOrNull = v => (finite(v) ? v : null);

function datacenterRecords(d) {
  if (!isObj(d) || !Number.isInteger(d.n) || d.n < 0 || !fits([d.name, d.operator, d.lat, d.lon, d.itMw, d.year], d.n) || !posOk(d.lat, d.lon)) return null;
  const records = new Array(d.n);
  for (let i = 0; i < d.n; i++) records[i] = { id: `dc${i}`, name: textOrNull(d.name[i]), operator: textOrNull(d.operator[i]), lat: d.lat[i], lon: d.lon[i], itMw: numOrNull(d.itMw[i]), year: numOrNull(d.year[i]) };
  return { records, asof: typeof d.asof === 'string' ? d.asof : '' };
}
function damRecords(d) {
  if (!isObj(d) || !Number.isInteger(d.n) || d.n < 0 || !fits([d.name, d.reservoir, d.country, d.use, d.lat, d.lon, d.heightM, d.capacityMcm, d.year], d.n) || !posOk(d.lat, d.lon)) return null;
  const records = new Array(d.n);
  for (let i = 0; i < d.n; i++) records[i] = { id: `dam${i}`, name: textOrNull(d.name[i]), reservoir: textOrNull(d.reservoir[i]), country: textOrNull(d.country[i]), use: textOrNull(d.use[i]), lat: d.lat[i], lon: d.lon[i], heightM: numOrNull(d.heightM[i]), capacityMcm: numOrNull(d.capacityMcm[i]), year: numOrNull(d.year[i]) };
  return { records, asof: typeof d.asof === 'string' ? d.asof : '', cut: Number.isInteger(d.cut) && d.cut >= 0 && d.cut < DAM_CUTS.length ? d.cut : 0 };
}
function cableList(c) {
  if (!isObj(c) || c.v !== 1 || !Array.isArray(c.cables)) return null;
  const cables = [];
  for (const x of c.cables) {
    if (!isObj(x) || typeof x.name !== 'string' || !Array.isArray(x.landings)) return null;
    const landings = [];
    for (const l of x.landings) { if (!Array.isArray(l) || !finite(l[0]) || !finite(l[1]) || Math.abs(l[0]) > 90 || Math.abs(l[1]) > 180) return null; landings.push([l[0], l[1]]); }
    cables.push({ name: x.name, landings });
  }
  return { cables, asof: typeof c.asof === 'string' ? c.asof : '' };
}

function createInfra({ file = FILE, cablesFile = CABLES_FILE, readFile = fs.readFileSync } = {}) {
  let main;                 // undefined = not read yet; null = bad; else { dc, dams }
  let cab;                  // undefined = not read yet; { ok: false, reason } or { ok: true, ... }
  function loadMain() {
    if (main !== undefined) return main;
    try {
      const j = JSON.parse(readFile(file, 'utf8'));
      const dc = isObj(j) ? datacenterRecords(j.dc) : null, dams = isObj(j) ? damRecords(j.dams) : null;
      main = dc && dams ? { dc, dams } : null;
    } catch { main = null; }
    return main;
  }
  function loadCables() {
    if (cab !== undefined) return cab;
    let raw;
    try { raw = readFile(cablesFile, 'utf8'); } catch (e) { return (cab = { ok: false, reason: e && e.code === 'ENOENT' ? 'missing' : 'bad' }); }
    try { const c = cableList(JSON.parse(raw)); cab = c ? { ok: true, ...c } : { ok: false, reason: 'bad' }; } catch { cab = { ok: false, reason: 'bad' }; }
    return cab;
  }
  return {
    datacenters() { const m = loadMain(); return m ? { ok: true, ...m.dc } : { ok: false, reason: 'bad' }; },
    dams() { const m = loadMain(); return m ? { ok: true, ...m.dams } : { ok: false, reason: 'bad' }; },
    cables: loadCables,
  };
}

// the cables that land inside an area. `inside(lat, lon)` is the engine's own area test; `from` is the point a "closest" sort measures from, when there is one. Each record: { id, name, lat, lon, landings, here }
// where lat/lon is the landing that stands for the cable in this area (nearest `from`, else the first inside), `landings` all its landings and `here` how many are inside.
function cablesIn(cables, inside, from) {
  const out = [];
  const d2 = (a, b) => (a[0] - b.lat) ** 2 + (((a[1] - b.lon + 540) % 360) - 180) ** 2;       // only an ordering: which landing is nearest
  for (let i = 0; i < cables.length; i++) {
    const c = cables[i], here = c.landings.filter(l => inside(l[0], l[1]));
    if (!here.length) continue;
    const pick = from && finite(from.lat) && finite(from.lon) ? here.reduce((a, b) => (d2(b, from) < d2(a, from) ? b : a)) : here[0];
    out.push({ id: `cable${i}`, name: c.name, lat: pick[0], lon: pick[1], landings: c.landings.length, here: here.length });
  }
  return out;
}

module.exports = { createInfra, cablesIn, SOURCES, DAM_CUTS, FILE, CABLES_FILE };
