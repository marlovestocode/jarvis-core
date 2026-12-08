'use strict';
// Where a turn's time goes, from the metrics store (numbers only; the store never holds text).
//   node scripts/turn-timing.js [--days N] [--metrics DIR]
// Per door (pc, phone, discord, household): turn ms and time to the first reply token, p50 / p95 / p99. Then each pipeline stage's ms
// (status = the Ollama check, recall = memory, ...) over all turns. Turns stored before 2026-12-08 have no door or stage times.
// It reads the day files and writes nothing.
const path = require('node:path');
const os = require('node:os');
const { createStore } = require('../src/core/metrics/store');

const defaultMetrics = () => path.join(process.env.JARVIS_DATA_DIR || path.join(process.env.APPDATA || os.homedir(), 'jarvis-core'), 'metrics');

function parseArgs(argv) {
  const o = { days: 7, metrics: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], v = argv[i + 1];
    if (a === '--days') { const n = Number(v); if (!Number.isInteger(n) || n < 1) throw new Error('--days needs a whole number'); o.days = n; i++; }
    else if (a === '--metrics') { if (!v) throw new Error('--metrics needs a folder'); o.metrics = path.resolve(v); i++; }
    else throw new Error(`unknown argument ${a}`);
  }
  return o;
}

// nearest-rank percentile of a list of numbers
function pct(list, p) {
  if (!list.length) return null;
  const a = [...list].sort((x, y) => x - y);
  return a[Math.min(a.length - 1, Math.max(0, Math.ceil(p / 100 * a.length) - 1))];
}
const spread = list => ({ n: list.length, p50: pct(list, 50), p95: pct(list, 95), p99: pct(list, 99) });

// turn events → { doors: { pc|phone|...: { ms, first } }, stages: { name: { ...spread, degraded } } }
function tally(events) {
  const doors = {}, stages = {};
  for (const e of events) {
    if (e.k !== 'turn' || !Number.isFinite(e.ms)) continue;
    const d = doors[e.via || 'pc'] ||= { ms: [], first: [] };
    d.ms.push(e.ms);
    if (Number.isFinite(e.firstTextMs)) d.first.push(e.firstTextMs);
    for (const [name, ms] of Object.entries(e.st || {})) if (Number.isFinite(ms)) (stages[name] ||= { ms: [], degraded: 0 }).ms.push(ms);
    for (const name of e.deg || []) if (stages[name]) stages[name].degraded++;
  }
  return {
    doors: Object.fromEntries(Object.entries(doors).map(([k, v]) => [k, { ms: spread(v.ms), first: spread(v.first) }])),
    stages: Object.fromEntries(Object.entries(stages).map(([k, v]) => [k, { ...spread(v.ms), degraded: v.degraded }]).sort((a, b) => (b[1].p95 || 0) - (a[1].p95 || 0))),
  };
}

const row = (label, s) => `${label.padEnd(22)} n=${String(s.n).padStart(4)}  p50 ${String(s.p50 ?? '-').padStart(6)}  p95 ${String(s.p95 ?? '-').padStart(6)}  p99 ${String(s.p99 ?? '-').padStart(6)}`;

function main({ argv = process.argv.slice(2), now = Date.now(), log = console.log } = {}) {
  const o = parseArgs(argv);
  const dir = o.metrics || defaultMetrics();
  const t = tally(createStore({ dir, now: () => now }).read(now - o.days * 864e5, now));   // read only: nothing is added, so nothing is flushed
  log(`Turn timing, last ${o.days} day${o.days === 1 ? '' : 's'} (${dir}), ms`);
  for (const [door, v] of Object.entries(t.doors)) { log(row(`${door} turn`, v.ms)); if (v.first.n) log(row(`${door} first token`, v.first)); }
  const names = Object.keys(t.stages);
  if (names.length) { log('\nStages (all doors)'); for (const n of names) log(row(n, t.stages[n]) + (t.stages[n].degraded ? `  degraded ${t.stages[n].degraded}` : '')); }
  return t;
}

if (require.main === module) {
  try { main(); } catch (err) { console.error(err.message); process.exitCode = 1; }
}

module.exports = { main, tally, parseArgs, pct };
