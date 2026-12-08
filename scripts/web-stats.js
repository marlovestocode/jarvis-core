// Summarise web-activity.jsonl for the search plan's Phase 0 baseline: node scripts/web-stats.js [file] [--json]
// Default: %APPDATA%\jarvis-core\web-activity.jsonl (and its rotated .1), JARVIS_DATA_DIR overrides as in the app.
// Prints COUNTS AND TIMINGS ONLY: never a query, an address or a site name. Refusal and error reasons are reduced to fixed kinds.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

function load(file) {
  const rows = [];
  for (const f of [file + '.1', file]) {
    let text;
    try { text = fs.readFileSync(f, 'utf8'); } catch { continue; }
    for (const s of text.split('\n')) { if (!s) continue; try { rows.push(JSON.parse(s)); } catch { /* a cut line */ } }
  }
  return rows;
}

const KINDS = [
  ['human check', /human check/i], ['resting', /resting/i], ['rate limit', /limited to \d+/i], ['switched off', /switched off/i],
  ['personal data in query', /email|long numbers|passwords|full name/i], ['search first', /search first/i], ['timed out', /timed out/i],
  ['http error', /^HTTP \d+/i], ['not a page', /not a readable page|downloads|too large|encoding/i], ['address refused', /address|resolves|redirect|https|port|login|internal/i],
  ['robots.txt', /robots\.txt/i], ['login site skipped', /needs a login/i], ['unreachable', /could not reach/i], ['bad query', /a search needs|limited to \d+ characters|query of its own|not a search/i],
];
const kindOf = msg => (KINDS.find(([, re]) => re.test(String(msg || ''))) || ['other'])[0];
const pct = (a, p) => { const s = a.filter(Number.isFinite).sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : null; };

function summarise(rows) {
  const out = { lines: rows.length, days: 0, tools: {} };
  const dates = rows.map(r => Date.parse(r.at)).filter(Number.isFinite);
  if (dates.length) out.days = Math.max(1, Math.round((Math.max(...dates) - Math.min(...dates)) / 864e5) || 1);
  for (const tool of [...new Set(rows.map(r => r.tool))].sort()) {
    const list = rows.filter(r => r.tool === tool);
    const ok = list.filter(r => r.ok);
    const why = {};
    for (const r of list.filter(x => !x.ok)) { const k = kindOf(r.blocked || r.error); why[k] = (why[k] || 0) + 1; }
    out.tools[tool] = {
      total: list.length, ok: ok.length, refusedOrFailed: list.length - ok.length, perDay: +(list.length / (out.days || 1)).toFixed(1),
      msP50: pct(ok.map(r => r.ms), 0.5), msP95: pct(ok.map(r => r.ms), 0.95),
      ...(tool === 'web_search' ? { zeroResults: ok.filter(r => r.results === 0).length, avgResults: ok.length ? +(ok.reduce((s, r) => s + (r.results || 0), 0) / ok.length).toFixed(1) : null } : {}),
      ...(tool === 'web_open' ? { charsP50: pct(ok.map(r => r.chars), 0.5), under400Chars: ok.filter(r => (r.chars || 0) < 400).length } : {}),
      why,
    };
  }
  return out;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const dataDir = process.env.JARVIS_DATA_DIR || path.join(process.env.APPDATA || path.join(os.homedir(), '.config'), 'jarvis-core');
  const file = args.find(a => !a.startsWith('--')) || path.join(dataDir, 'web-activity.jsonl');
  const s = summarise(load(file));
  if (args.includes('--json')) { console.log(JSON.stringify(s, null, 2)); process.exit(0); }
  console.log(`web activity: ${s.lines} lines over about ${s.days} day(s)`);
  for (const [tool, t] of Object.entries(s.tools)) {
    console.log(`\n${tool}: ${t.total} (${t.perDay}/day), ok ${t.ok}, refused or failed ${t.refusedOrFailed}, ms p50 ${t.msP50 ?? '-'} p95 ${t.msP95 ?? '-'}`);
    if (t.zeroResults !== undefined) console.log(`  zero-result searches ${t.zeroResults}, average results ${t.avgResults ?? '-'}`);
    if (t.charsP50 !== undefined) console.log(`  page text chars p50 ${t.charsP50 ?? '-'}, pages under 400 chars ${t.under400Chars}`);
    for (const [k, n] of Object.entries(t.why).sort((a, b) => b[1] - a[1])) console.log(`  ${k}: ${n}`);
  }
}

module.exports = { summarise, kindOf, load };
