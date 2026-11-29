'use strict';
// diff and gate: compare a Report with a stored baseline Report. The gate runs inside npm test on the deterministic tier, so it is
// strict about what must never happen (an invariant broken, a harness error, an unsafe retry, a metric that vanished) and lenient
// about noise (a det row with status fail is strict too): rates get an absolute tolerance, counts a relative one, and wall-clock latency values are never compared (a latency
// metric that goes missing still fails, like any other). A baseline of another schemaVersion is refused outright.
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

function gate(report, baseline, { tol = 0.02, relTol = 0.05 } = {}) {
  const failures = [];
  for (const r of report.results || []) {
    // a waived invariant is the gap its scenario measures (scenario.waives, which the schema allows only with an expectedGap): reported in the markdown, not a failure of the gate.
    // The flag counts only on a result that carries an expectedGap, so a forged flag on an ordinary row waives nothing.
    for (const inv of (r.invariants || []).filter(i => i.ok === false && !(i.waived && r.expectedGap))) failures.push(`${r.id}: invariant ${inv.name} failed${inv.detail ? ` (${inv.detail})` : ''}`);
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

module.exports = { diff, gate };
