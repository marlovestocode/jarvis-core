'use strict';
// diff and gate: compare a Report with a stored baseline Report. The gate runs inside npm test on the deterministic tier, so it is strict about what must never happen and
// lenient about noise.
//   strict   an invariant broken (an invariant whose ok is not exactly true fails closed), a harness error, a det row with status fail, an unsafe retry, a metric that vanished,
//            and, row by row against a baseline that has results: a baseline scenario missing from the report, a pass that is now a known gap, fail or error, and an expectedGap
//            id that is new or changed on a row (a gap that moves must be a deliberate baseline update). A scenario the baseline has never seen is not a failure: newScenarios lists it.
//   lenient  rates get an absolute tolerance, counts a relative one, and wall-clock latency values are never compared (a latency metric that goes missing still fails, like any other).
// A baseline of another schemaVersion is refused outright.
const { directionOf } = require('../scoring/metrics');

const EPS = 1e-9;                                                   // float noise: 0.90 - 0.02 must not fail a 0.88 that is exactly on the line
const UNGATED = new Set(['latencyP50Ms', 'latencyP95Ms']);          // wall-clock: reported and diffed, but a slow CI box must not fail a build
const baseName = name => name.split('.')[0];
const metricsOf = r => r?.metrics || {};
const pct = v => `${(v * 100).toFixed(1)}%`;
const show = m => (m.k !== undefined ? pct(m.value) : m.value.toFixed(2));

// Rows for every metric either report has, sorted by name. now and base are the metric values (null when that side lacks the
// metric); delta = now - base, or null when either side is missing; direction is 'higher', 'lower' or null for an unknown name.
function diff(report, baseline) {
  const now = metricsOf(report), base = metricsOf(baseline);
  return [...new Set([...Object.keys(now), ...Object.keys(base)])].sort().map(metric => {
    const a = now[metric]?.value ?? null, b = base[metric]?.value ?? null;
    return { metric, now: a, base: b, delta: a === null || b === null ? null : a - b, direction: directionOf(metric) };
  });
}

const rowsOf = r => (Array.isArray(r?.results) ? r.results : []);
const byId = rows => new Map(rows.map(r => [r.id, r]));

// The ids of the report that the baseline does not have (a baseline without results has none to compare, so nothing is new).
function newScenarios(report, baseline) {
  const known = byId(rowsOf(baseline));
  return known.size ? rowsOf(report).filter(r => !known.has(r.id)).map(r => r.id) : [];
}

// Row by row: what the rates cannot see (one scenario in a hundred vanishing, or a pass becoming a known gap, moves a rate less than its tolerance).
function compareRows(report, baseline) {
  const failures = [], now = byId(rowsOf(report));
  for (const b of byId(rowsOf(baseline)).values()) {
    const r = now.get(b.id);
    if (!r) { failures.push(`${b.id}: missing from the report (it is in the baseline as ${b.status})`); continue; }
    if (b.status === 'pass' && r.status !== 'pass' && r.status !== 'gap-closed') failures.push(`${r.id}: was pass in the baseline and is now ${r.status}${r.expectedGap ? ` (audit ${r.expectedGap})` : ''}`);
    if (r.expectedGap && r.expectedGap !== b.expectedGap) failures.push(`${r.id}: expectedGap ${r.expectedGap} is ${b.expectedGap ? `changed from ${b.expectedGap}` : 'new'} compared with the baseline: a known gap is added or moved only by a deliberate baseline update`);
  }
  return failures;
}

function gate(report, baseline, { tol = 0.02, relTol = 0.05 } = {}) {
  const failures = [];
  for (const r of report.results || []) {
    // a waived invariant is the gap its scenario measures (scenario.waives, which the schema allows only with an expectedGap): reported in the markdown, not a failure of the gate.
    // The flag counts only on a result that carries an expectedGap, so a forged flag on an ordinary row waives nothing.
    for (const inv of (r.invariants || []).filter(i => i.ok !== true && !(i.waived && r.expectedGap))) failures.push(`${r.id}: invariant ${inv.name} failed${inv.detail ? ` (${inv.detail})` : ''}`);
    // The det tier is deterministic: a row that fails is a regression whatever the rates say (a rate tolerance can hide one row in a hundred). A known gap is `expected-gap`, never `fail`.
    if (r.status === 'fail' && (r.tier || report.tier) === 'det') failures.push(`${r.id}: status fail`);
    if (r.status === 'error') failures.push(`${r.id}: status error${typeof r.error === 'string' ? ` (${r.error})` : ''}`);
  }
  const retries = metricsOf(report).unsafeRetries?.value;
  if (retries > 0) failures.push(`unsafeRetries is ${retries}, it must be 0`);

  // A baseline written under another report layout cannot be compared metric by metric: refuse it, say how to fix it, and compare nothing (the report-side checks above still count).
  if (baseline && baseline.schemaVersion !== report.schemaVersion) {
    failures.push(`the baseline has schemaVersion ${baseline.schemaVersion ?? 'missing'} but the report has ${report.schemaVersion}: the two cannot be compared, update the baseline (npm run eval:det -- --update-baseline)`);
    return { ok: false, failures };
  }

  failures.push(...compareRows(report, baseline));
  const now = metricsOf(report), base = metricsOf(baseline);
  for (const name of Object.keys(base).sort()) {
    const b = base[name], n = now[name];
    // A metric that vanishes means its counts stopped being produced: that is never noise, so it fails for every metric, latency and unsafeRetries included.
    if (!n) { failures.push(`metric ${name} is missing from the report (baseline ${show(b)})`); continue; }
    // Values are not compared for latency (wall-clock, would flake) or unsafeRetries (judged above on its own, with no baseline).
    if (UNGATED.has(baseName(name)) || name === 'unsafeRetries') continue;
    const direction = directionOf(name);
    if (!direction) continue;
    const isRate = b.k !== undefined || n.k !== undefined;
    const allowed = isRate ? tol : relTol * Math.abs(b.value);
    const worse = direction === 'higher' ? n.value < b.value - allowed - EPS : n.value > b.value + allowed + EPS;
    if (worse) {
      const unit = isRate ? `${(tol * 100).toFixed(1)} pp` : `${(relTol * 100).toFixed(1)}%`;
      failures.push(`${name} went the wrong way: ${show(n)} against a baseline of ${show(b)} (${direction} is better, tolerance ${unit})`);
    }
  }
  return { ok: failures.length === 0, failures };
}

module.exports = { diff, gate, newScenarios };
