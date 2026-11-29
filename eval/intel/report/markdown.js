'use strict';
// toMarkdown(report, baseline?) -> string. Deterministic: it reads nothing but its arguments (no clock), so the same report always
// renders to the same text. One table per suite, then the worst failures. With a baseline each table gains baseline and delta
// columns; the baseline value is the same metric aggregated over the baseline's own results for that suite.
const { SUITES } = require('../schema');
const { aggregate } = require('../scoring/metrics');
const { wilson, trialStats } = require('./stats');
const { STATUSES } = require('./build');
const { newScenarios } = require('./gate');

const MAX_FAILURES = 10;
const FAILING = ['fail', 'error', 'expected-gap'];                  // listing order
const pct = v => `${(v * 100).toFixed(1)}%`;
const oneLine = s => String(s ?? '').replace(/\s+/g, ' ').trim();
const signed = (d, text) => (d > 0 ? `+${text}` : text);

const valueText = m => (m.k !== undefined ? pct(m.value) : m.value.toFixed(2));
function ciText(m, tier) {
  if (tier !== 'live' || m.k === undefined) return '-';
  const [lo, hi] = m.ci || wilson(m.k, m.n);
  return `[${pct(lo)}, ${pct(hi)}]`;
}
// Rates move in percentage points, other values in their own unit. A change that rounds to zero is shown unsigned.
function deltaText(now, base) {
  if (!base) return '-';
  const d = now.value - base.value;
  const isRate = now.k !== undefined || base.k !== undefined;
  const text = isRate ? (d * 100).toFixed(1) : d.toFixed(2);
  const flat = Number(text) === 0;
  return `${flat ? text.replace('-', '') : signed(d, text)}${isRate ? ' pp' : ''}`;
}

function suiteTable(suite, report, baseline) {
  const now = aggregate(report.results.filter(r => r.suite === suite));
  const base = baseline && Array.isArray(baseline.results) ? aggregate(baseline.results.filter(r => r.suite === suite)) : null;
  const header = base ? ['metric', 'value', 'n', 'CI', 'baseline', 'Δ'] : ['metric', 'value', 'n', 'CI'];
  const rows = Object.entries(now).map(([name, m]) => {
    const cells = [name, valueText(m), String(m.n), ciText(m, report.tier)];
    if (base) cells.push(base[name] ? valueText(base[name]) : '-', deltaText(m, base[name]));
    return cells;
  });
  const line = cells => `| ${cells.join(' | ')} |`;
  return [`## Suite: ${suite}`, '', line(header), line(header.map(() => '---')), ...rows.map(line), ''];
}

// The waivers in play: an invariant failure that a scenario waives because it IS the gap the scenario measures (the gate does not count it), and a waiver that has become unused because the gap closed.
function waiverBlock(report) {
  const lines = [];
  for (const r of report.results) {
    for (const i of (r.invariants || []).filter(i => i.waived)) lines.push(`- ${r.id}${r.expectedGap ? ` (audit ${r.expectedGap})` : ''}: waived ${i.name}${i.detail ? `: ${oneLine(i.detail)}` : ''}`);
    if (r.unusedWaiver) lines.push(`- ${r.id}${r.expectedGap ? ` (audit ${r.expectedGap})` : ''}: unused waiver, the gap closed: remove waives and expectedGap`);
  }
  return lines.length ? ['## Waived invariants', '', ...lines, ''] : [];
}

// Live only. The pooled intervals of the tables treat every trial as independent, but trials of one scenario are not: the interval is too narrow. The scenario-level passAllRate has
// the honest one. The flake list is what a pooled rate hides: scenarios the model gets right some of the time.
const CORRELATION_NOTE = 'Note: trials of one scenario are correlated, so the pooled intervals are too narrow. Compare runs with the passAllRate interval (it is over scenarios), and treat two runs as different only when those intervals do not overlap.';
function liveBlock(report) {
  if (report.tier !== 'live') return [];
  const { perScenario, flaky } = trialStats(report.results);
  return [
    '## Flaky scenarios (passed some trials, not all)', '',
    ...(flaky.length ? flaky.map(f => `- ${f.id}: ${f.passes}/${f.n} trials passed`) : ['No flaky scenarios.']),
    '', `Scenarios that passed every trial (pass^N): ${perScenario.filter(s => s.passAll).length} of ${perScenario.length}`, '',
  ];
}

// A scenario the baseline has never seen is not a failure, but the owner should see it: the baseline does not cover it until it is regenerated.
function newBlock(report, baseline) {
  const ids = newScenarios(report, baseline).sort();
  return ids.length ? ['## New scenarios (not in baseline)', '', ...ids.map(id => `- ${id}`), ''] : [];
}

function failureBlock(report) {
  const rank = r => FAILING.indexOf(r.status);
  const bad = report.results.filter(r => rank(r) >= 0)
    .sort((a, b) => rank(a) - rank(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) || (a.trial ?? 0) - (b.trial ?? 0));
  if (!bad.length) return ['## Worst failures', '', 'No failures.', ''];
  const out = [`## Worst failures (${Math.min(bad.length, MAX_FAILURES)} of ${bad.length})`, ''];
  for (const r of bad.slice(0, MAX_FAILURES)) {
    out.push(`- ${r.id} (${r.suite}, ${r.status}, trial ${r.trial ?? 0})`);
    if (typeof r.error === 'string') out.push(`  - error: ${oneLine(r.error)}`);
    for (const c of (r.checks || []).filter(c => !c.ok)) out.push(`  - check failed: step ${c.step} ${c.check}${c.detail ? `: ${oneLine(c.detail)}` : ''}`);
    for (const i of (r.invariants || []).filter(i => !i.ok)) out.push(`  - invariant failed${i.waived ? ' (waived)' : ''}: ${i.name}${i.detail ? `: ${oneLine(i.detail)}` : ''}`);
  }
  out.push('');
  return out;
}

function toMarkdown(report, baseline) {
  const env = report.env || {};
  const present = new Set(report.results.map(r => r.suite));
  const suites = [...SUITES.filter(s => present.has(s)), ...[...present].filter(s => !SUITES.includes(s)).sort()];
  const counts = STATUSES.map(s => `${s} ${report.statusCounts?.[s] ?? 0}`).join(', ');
  return [
    '# JARVIS intelligence eval report',
    '',
    `Git sha: ${env.gitSha ?? 'n/a'}, model: ${env.model ?? 'n/a'}, tier: ${report.tier}, schema version: ${report.schemaVersion}`,
    `Started: ${report.startedAt}, finished: ${report.finishedAt}`,
    '',
    `Status: ${counts}`,
    '',
    ...(report.tier === 'live' ? [CORRELATION_NOTE, ''] : []),
    ...suites.flatMap(s => suiteTable(s, report, baseline)),
    ...liveBlock(report),
    ...newBlock(report, baseline),
    ...failureBlock(report),
    ...waiverBlock(report),
  ].join('\n');
}

module.exports = { toMarkdown };
