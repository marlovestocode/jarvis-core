'use strict';
// Weekly "where did JARVIS get it wrong" report from the metrics store (counts only; the store never holds text).
//   node scripts/signals-report.js [--days N] [--out DIR] [--stubs N] [--metrics DIR]
// --days     how far back (default 7).
// --stubs    how many eval stubs to write for the worst group/kind pairs (default 5; 0 writes none).
// --out      where the stubs go (default eval/intel/out/signal-stubs, git-ignored).
// --metrics  the metrics folder (default %APPDATA%\jarvis-core\metrics; JARVIS_DATA_DIR overrides the data folder, as in the app).
// It reads the day files and writes nothing there. Each stub is a scenario skeleton for eval/intel/suites: its "synthetic" field and the
// step text are left empty for a person to fill with a MADE-UP phrase of the same kind. Never paste real chat into a stub.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createStore } = require('../src/core/metrics/store');
const { KINDS } = require('../src/core/metrics/signals');

const NOTE = 'write a made-up phrase; never paste real chat';
const DEFAULT_OUT = path.join(__dirname, '..', 'eval', 'intel', 'out', 'signal-stubs');
const defaultMetrics = () => path.join(process.env.JARVIS_DATA_DIR || path.join(process.env.APPDATA || os.homedir(), 'jarvis-core'), 'metrics');

function parseArgs(argv) {
  const o = { days: 7, stubs: 5, out: DEFAULT_OUT, metrics: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], v = argv[i + 1];
    if (a === '--days' || a === '--stubs') {
      const n = Number(v);
      if (!Number.isInteger(n) || n < (a === '--days' ? 1 : 0)) throw new Error(`${a} needs a whole number`);
      o[a.slice(2)] = n; i++;
    } else if (a === '--out' || a === '--metrics') {
      if (!v) throw new Error(`${a} needs a folder`);
      o[a.slice(2)] = path.resolve(v); i++;
    } else throw new Error(`unknown argument ${a}`);
  }
  return o;
}

const groupId = e => e.group || (e.tier ? 'tier:' + e.tier : 'unknown');
const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'unknown';

// events → { total, byKind, groups: [{ id, total, byKind }], pairs: [{ group, tier, kind, count }] }, all sorted worst first
function tally(events) {
  const byKind = Object.fromEntries(KINDS.map(k => [k, 0]));
  const groups = new Map(), pairs = new Map();
  let total = 0;
  for (const e of events) {
    if (e.k !== 'signal' || !KINDS.includes(e.kind)) continue;
    total++; byKind[e.kind]++;
    const id = groupId(e);
    const g = groups.get(id) || { id, total: 0, byKind: Object.fromEntries(KINDS.map(k => [k, 0])) };
    g.total++; g.byKind[e.kind]++;
    groups.set(id, g);
    const key = `${id}|${e.tier || ''}|${e.kind}`;
    const p = pairs.get(key) || { group: e.group || null, tier: e.tier || null, kind: e.kind, count: 0 };
    p.count++;
    pairs.set(key, p);
  }
  const byCount = (a, b) => b.count - a.count || String(a.group).localeCompare(String(b.group)) || a.kind.localeCompare(b.kind);
  return { total, byKind, groups: [...groups.values()].sort((a, b) => b.total - a.total || a.id.localeCompare(b.id)), pairs: [...pairs.values()].sort(byCount) };
}

function table(t) {
  const head = ['group', 'total', ...KINDS];
  const rows = t.groups.map(g => [g.id, String(g.total), ...KINDS.map(k => String(g.byKind[k]))]);
  const w = head.map((h, i) => Math.max(h.length, ...rows.map(r => r[i].length)));
  const line = r => r.map((c, i) => (i ? c.padStart(w[i]) : c.padEnd(w[i]))).join('  ');
  return [line(head), ...rows.map(line)].join('\n');
}

// a scenario skeleton in the shape of eval/intel/suites (scenario + user step), with the signal's counts and nothing of the chat
const stub = (p, days) => ({
  id: `signal-${slug(p.group || (p.tier ? 'tier-' + p.tier : 'unknown'))}-${p.kind}`,
  suite: 'signals',
  tiers: ['det', 'live'],
  tags: [`signal:${p.kind}`],
  group: p.group, tier: p.tier, kind: p.kind, count: p.count, days,
  synthetic: '',
  note: NOTE,
  steps: [{ kind: 'user', text: '' }],
});

function main({ argv = process.argv.slice(2), now = Date.now(), log = console.log } = {}) {
  const o = parseArgs(argv);
  const dir = o.metrics || defaultMetrics();
  const events = createStore({ dir, now: () => now }).read(now - o.days * 864e5, now);   // read only: nothing is added, so nothing is flushed
  const t = tally(events);
  log(`Failure signals, last ${o.days} day${o.days === 1 ? '' : 's'} (${dir}): ${t.total} in all`);
  log(KINDS.map(k => `${t.byKind[k]} ${k}`).join(', '));
  if (t.total) log('\n' + table(t));
  const written = [];
  const pick = t.pairs.slice(0, o.stubs);
  if (pick.length) {
    fs.mkdirSync(o.out, { recursive: true });
    for (const p of pick) {
      const s = stub(p, o.days);
      const file = path.join(o.out, s.id + '.json');
      fs.writeFileSync(file, JSON.stringify(s, null, 2) + '\n');
      written.push(file);
    }
    log(`\n${written.length} eval stub${written.length === 1 ? '' : 's'} in ${o.out}: fill "synthetic" and the step text with a made-up phrase; never paste real chat.`);
  }
  return { ...t, written };
}

if (require.main === module) {
  try { main(); } catch (err) { console.error(err.message); process.exitCode = 1; }
}

module.exports = { main, tally, parseArgs, stub, NOTE };
