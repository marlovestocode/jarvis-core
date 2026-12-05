// Builds src/core/globe/infra.json: core's own copy of the datacenter and dam records, so "how many dams are in Texas" is answered on this PC with no network call (plan 27, plan 15's
// infrastructure spec "Core": the same way plan 02 got its area outlines from the wallpaper's file).
//   node scripts/build-globe-infra.js <path to jarvis-desktop wallpaper/infra-data.js> [--cables <path to the user's wallpaper/infra-cables.js>]
// The wallpaper file is a browser assignment, `window.INFRA_DATA = {...}` (unquoted keys, so not JSON). It is evaluated in an empty vm context with a `window` stub, string eval switched off and a
// 5 s limit, and nothing else of the page is loaded; the packed columns are decoded here with the same rules as the wallpaper's own decoder (wallpaper/js/infra.js decodeMarks), which trusts
// nothing: a length mismatch, a non-integer, a position out of range, an unsorted latitude or an index outside its table fails the build.
//
// Output infra.json (committed): { v, built, credit, dc: { asof, n, name[], operator[], lat[], lon[], itMw[], year[] },
//   dams: { asof, cut, n, name[], reservoir[], country[], use[], lat[], lon[], heightM[], capacityMcm[], year[] } }, parallel columns; a value the source does not have is null.
// Cables are NOT committed (their licence is unsettled, plan 15 spec): with --cables the user's own file is read the same way and src/core/globe/infra-cables.json is written (git-ignored):
//   { v, asof, n, cables: [{ name, landings: [[lat, lon, name], ...] }] }. The lines themselves are not copied: a cable counts where it lands.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const DEST = path.join(__dirname, '..', 'src', 'core', 'globe', 'infra.json');
const CABLES_DEST = path.join(__dirname, '..', 'src', 'core', 'globe', 'infra-cables.json');
const CREDIT = 'Datacenters: (c) OpenStreetMap contributors, ODbL 1.0. Dams: Global Dam Watch v1.0, CC BY 4.0. Copied from jarvis-desktop wallpaper/infra-data.js.';
const Q = { dc: 1000, dams: 100 };            // steps per degree of each kind's packed positions
const MAX_FILE = 5 * 1024 * 1024;

const isInt = v => typeof v === 'number' && Number.isInteger(v);
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);

// `window.<name> = ...` of a script text -> the value. Only that assignment is run.
function evalWindow(text, name) {
  const ctx = vm.createContext({ window: {} }, { codeGeneration: { strings: false, wasm: false } });
  vm.runInContext(String(text), ctx, { timeout: 5000 });
  const v = ctx.window[name];
  if (!isObj(v)) throw new Error(`no window.${name} object found`);
  return JSON.parse(JSON.stringify(v));        // plain data, out of the vm
}

// packed latitude (first value, then steps) and longitude (absolute) -> { lat[], lon[] }
function positions(p, n, q, what) {
  const lat = new Array(n), lon = new Array(n);
  let la = 0;
  for (let i = 0; i < n; i++) {
    if (!isInt(p.la[i]) || !isInt(p.lo[i])) throw new Error(`${what}: a position that is not an integer at ${i}`);
    if (i && p.la[i] < 0) throw new Error(`${what}: latitudes are not sorted at ${i}`);
    la = i ? la + p.la[i] : p.la[i];
    if (Math.abs(la) > 90 * q || Math.abs(p.lo[i]) > 180 * q) throw new Error(`${what}: a position out of range at ${i}`);
    lat[i] = la / q; lon[i] = p.lo[i] / q;
  }
  return { lat, lon };
}
const column = (p, name, n, what) => { if (!Array.isArray(p[name]) || p[name].length !== n) throw new Error(`${what}: column ${name} does not hold ${n} values`); return p[name]; };
const table = (p, name, what) => { if (!Array.isArray(p[name]) || p[name].some(s => typeof s !== 'string')) throw new Error(`${what}: table ${name} is missing`); return p[name]; };
const text = v => { if (typeof v !== 'string') throw new Error('a name that is not text'); return v; };
const known = (v, what) => { if (!isInt(v) || v < 0) throw new Error(`${what}: a number that is not a whole number from 0`); return v === 0 ? null : v; };    // 0 means unknown
const viaTable = (t, i, what) => { if (!isInt(i) || i < 0 || i >= t.length) throw new Error(`${what}: an index outside its table`); return t[i] || null; };

function decodeDatacenters(p) {
  if (!isObj(p) || !isInt(p.n) || p.n < 0) throw new Error('datacenters: no count');
  const n = p.n, name = column(p, 'name', n, 'dc'), op = column(p, 'op', n, 'dc'), mw = column(p, 'mw', n, 'dc'), yr = column(p, 'yr', n, 'dc'), ops = table(p, 'ops', 'dc');
  column(p, 'la', n, 'dc'); column(p, 'lo', n, 'dc');
  const { lat, lon } = positions(p, n, Q.dc, 'dc');
  return {
    asof: typeof p.asof === 'string' ? p.asof : '', n, name: name.map(text), operator: op.map(i => viaTable(ops, i, 'dc')), lat, lon,
    itMw: mw.map(v => { const k = known(v, 'dc'); return k === null ? null : k / 10; }), year: yr.map(v => known(v, 'dc')),
  };
}

function decodeDams(p) {
  if (!isObj(p) || !isInt(p.n) || p.n < 0) throw new Error('dams: no count');
  const n = p.n, name = column(p, 'name', n, 'dams'), res = column(p, 'res', n, 'dams'), cty = column(p, 'cty', n, 'dams'), use = column(p, 'use', n, 'dams');
  const h = column(p, 'h', n, 'dams'), cp = column(p, 'cp', n, 'dams'), yr = column(p, 'yr', n, 'dams'), ctys = table(p, 'ctys', 'dams'), uses = table(p, 'uses', 'dams');
  column(p, 'la', n, 'dams'); column(p, 'lo', n, 'dams');
  const { lat, lon } = positions(p, n, Q.dams, 'dams');
  return {
    asof: typeof p.asof === 'string' ? p.asof : '', cut: isInt(p.cut) ? p.cut : 0, n, name: name.map(text), reservoir: res.map(v => (typeof v === 'string' && v ? v : null)),
    country: cty.map(i => viaTable(ctys, i, 'dams')), use: use.map(i => viaTable(uses, i, 'dams')), lat, lon,
    heightM: h.map(v => known(v, 'dams')), capacityMcm: cp.map(v => known(v, 'dams')), year: yr.map(v => known(v, 'dams')),
  };
}

// the wallpaper's cables file: landing points (lat in steps, lon absolute, at 1/1000 degree) and cables [name, [landing indexes], parts] -> one record per cable with its landings
function decodeCables(p) {
  if (!isObj(p) || p.v !== 1 || !isInt(p.n) || !Array.isArray(p.cables) || p.cables.length !== p.n || !isObj(p.land)) throw new Error('cables: not a cables file');
  const L = p.land, m = Array.isArray(L.name) ? L.name.length : -1;
  if (m < 0 || !Array.isArray(L.la) || L.la.length !== m || !Array.isArray(L.lo) || L.lo.length !== m) throw new Error('cables: the landing table does not fit');
  const land = positions(L, m, 1000, 'cables');
  const out = [];
  for (const c of p.cables) {
    if (!Array.isArray(c) || c.length !== 3 || typeof c[0] !== 'string' || !Array.isArray(c[1])) throw new Error('cables: a cable that does not fit');
    const landings = c[1].map(i => { if (!isInt(i) || i < 0 || i >= m) throw new Error('cables: a landing index outside the table'); return [land.lat[i], land.lon[i], text(L.name[i])]; });
    out.push({ name: c[0], landings });
  }
  return { asof: typeof p.asof === 'string' ? p.asof : '', n: out.length, cables: out };
}

// infra-data.js text (and, optionally, infra-cables.js text) -> { infra, cables }
function build(infraText, cablesText) {
  const d = evalWindow(infraText, 'INFRA_DATA');
  if (d.v !== 1) throw new Error('unexpected INFRA_DATA version');
  const infra = { v: 1, built: typeof d.built === 'string' ? d.built : '', credit: CREDIT, dc: decodeDatacenters(d.dc), dams: decodeDams(d.dams) };
  const cables = cablesText === undefined || cablesText === null ? null : { v: 1, ...decodeCables(evalWindow(cablesText, 'INFRA_CABLES')) };
  return { infra, cables };
}

function readCapped(file) {
  const st = fs.statSync(file);
  if (st.size > MAX_FILE) throw new Error(`${file} is over ${MAX_FILE} bytes`);
  return fs.readFileSync(file, 'utf8');
}

function main(argv) {
  const args = argv.slice(2);
  const cablesAt = args.indexOf('--cables');
  const cablesFile = cablesAt >= 0 ? args[cablesAt + 1] : null;
  const input = args.find((a, i) => !a.startsWith('--') && (cablesAt < 0 || i !== cablesAt + 1));
  if (!input || (cablesAt >= 0 && !cablesFile)) { console.error('usage: node scripts/build-globe-infra.js <path to wallpaper/infra-data.js> [--cables <path to wallpaper/infra-cables.js>]'); process.exit(2); }
  const out = build(readCapped(input), cablesFile ? readCapped(cablesFile) : null);
  fs.writeFileSync(DEST, JSON.stringify(out.infra));
  console.log(`wrote ${DEST}: ${out.infra.dc.n} datacenters (${out.infra.dc.asof}), ${out.infra.dams.n} dams (${out.infra.dams.asof}, cut ${out.infra.dams.cut}), ${fs.statSync(DEST).size} bytes`);
  if (out.cables) {
    fs.writeFileSync(CABLES_DEST, JSON.stringify(out.cables));
    console.log(`wrote ${CABLES_DEST}: ${out.cables.n} cables (${out.cables.asof}); this file is git-ignored and never committed`);
  }
}

if (require.main === module) main(process.argv);

module.exports = { build, evalWindow, decodeDatacenters, decodeDams, decodeCables, CREDIT };
