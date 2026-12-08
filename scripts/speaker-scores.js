// Summarise speaker-scores.jsonl (match scores only): node scripts/speaker-scores.js [file]
// Default: %APPDATA%\jarvis-core\speaker-scores.jsonl (JARVIS_DATA_DIR overrides, as in the app). Prints counts only.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const dataDir = process.env.JARVIS_DATA_DIR || path.join(process.env.APPDATA || path.join(os.homedir(), '.config'), 'jarvis-core');
const file = process.argv[2] || path.join(dataDir, 'speaker-scores.jsonl');
let rows;
try { rows = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(s => { try { return JSON.parse(s); } catch { return null; } }).filter(Boolean); }
catch (e) { console.error('cannot read ' + file + ': ' + e.message); process.exit(1); }

const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : null; };
const f = x => (x === null ? '-' : x.toFixed(3));
const by = (key, list = rows) => list.reduce((m, r) => { const k = String(r[key]); m[k] = (m[k] || 0) + 1; return m; }, {});
const day = t => new Date(t).toISOString().slice(0, 10);
const ts = rows.map(r => r.t).filter(Number.isFinite);

console.log('total: ' + rows.length);
if (ts.length) console.log('first: ' + day(Math.min(...ts)) + '  last: ' + day(Math.max(...ts)));
console.log('verdicts:'); for (const [k, v] of Object.entries(by('verdict'))) console.log('  ' + k + ': ' + v);
console.log('lenient:'); for (const [k, v] of Object.entries(by('lenient'))) console.log('  ' + k + ': ' + v);
console.log('strict:'); for (const [k, v] of Object.entries(by('strict'))) console.log('  ' + k + ': ' + v);
const reasons = by('reason', rows.filter(r => r.reason)); if (Object.keys(reasons).length) { console.log('error reasons:'); for (const [k, v] of Object.entries(reasons)) console.log('  ' + k + ': ' + v); }
const scored = rows.filter(r => typeof r.score === 'number');
console.log('score percentiles per verdict (p10 p25 p50 p75 p90):');
for (const v of Object.keys(by('verdict', scored))) {
  const s = scored.filter(r => r.verdict === v).map(r => r.score);
  console.log('  ' + v + ' (n=' + s.length + '): ' + [0.1, 0.25, 0.5, 0.75, 0.9].map(p => f(pct(s, p))).join(' '));
}
const near = scored.filter(r => r.verdict === 'unsure' && typeof r.threshold === 'number' && Math.abs(r.score - r.threshold) <= 0.05 + 1e-9).length;
console.log('unsure within 0.05 of threshold: ' + near);
const gaps = scored.filter(r => typeof r.second === 'number').map(r => r.score - r.second);
console.log('second-best gap (n=' + gaps.length + ', p10 p25 p50 p75 p90): ' + [0.1, 0.25, 0.5, 0.75, 0.9].map(p => f(pct(gaps, p))).join(' '));
