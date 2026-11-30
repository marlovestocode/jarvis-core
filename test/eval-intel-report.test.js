'use strict';
// Tests for the intelligence-eval reporter (Phase 3 task 7): wilson, buildReport, diff, gate, toMarkdown and writeReport. Reports are
// built from hand-made ScenarioResults with fixed timestamps, so every value below can be checked by hand.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { wilson, buildReport, toMarkdown, diff, gate, writeReport } = require('../eval/intel/report');
const { SCHEMA_VERSION } = require('../eval/intel/schema');

const ENV = { schemaVersion: SCHEMA_VERSION, gitSha: 'abc1234', model: 'qwen-test', modelDigest: null, configHash: null, node: 'v22.0.0' };
const START = '2026-11-29T10:00:00.000Z';
const END = '2026-11-29T10:15:00.000Z';

const result = (id, suite, status, o = {}) => ({
  id, suite, tier: 'det', trial: 0, tags: [], expectedGap: null, status, checks: [], invariants: [], counts: {}, ...o,
});
const report = (results, o = {}) => buildReport({ tier: 'det', env: ENV, results, seedSet: [1, 2], startedAt: START, finishedAt: END, ...o });
// A hand-made report for the gate and diff tests: only metrics and results matter there.
const rep = (metrics, results = []) => ({ schemaVersion: SCHEMA_VERSION, tier: 'det', metrics, results });
const rate = (k, n) => ({ value: k / n, n, k });
const num = (value, n = 10) => ({ value, n });

// ---- wilson -----------------------------------------------------------------------------------------------------------------

test('wilson: pinned values', () => {
  const near = (got, want) => got.forEach((g, i) => assert.ok(Math.abs(g - want[i]) < 0.001, `${got} vs ${want}`));
  near(wilson(8, 10), [0.490, 0.943]);
  near(wilson(0, 10), [0, 0.278]);
  near(wilson(10, 10), [0.722, 1]);
  near(wilson(50, 100), [0.404, 0.596]);
});

test('wilson: n === 0 is the whole range, and the bounds stay inside [0, 1]', () => {
  assert.deepEqual(wilson(0, 0), [0, 1]);
  for (const [k, n] of [[0, 1], [1, 1], [0, 3], [3, 3], [1, 50]]) {
    const [lo, hi] = wilson(k, n);
    assert.ok(lo >= 0 && hi <= 1 && lo <= k / n && k / n <= hi, `${k}/${n}: ${lo} ${hi}`);
  }
});

test('wilson: a wider z gives a wider interval', () => {
  const [a, b] = wilson(8, 10), [c, d] = wilson(8, 10, 2.576);
  assert.ok(c < a && d > b);
});

// ---- buildReport ------------------------------------------------------------------------------------------------------------

test('buildReport: header fields, status counts for all five statuses, results kept', () => {
  const results = [result('a', 'tools', 'pass'), result('b', 'tools', 'fail'), result('c', 'memory', 'pass'), result('d', 'memory', 'error')];
  const r = report(results);
  assert.equal(r.schemaVersion, SCHEMA_VERSION);
  assert.equal(r.tier, 'det');
  assert.deepEqual(r.env, ENV);
  assert.equal(r.startedAt, START);
  assert.equal(r.finishedAt, END);
  assert.deepEqual(r.seedSet, [1, 2]);
  assert.deepEqual(r.statusCounts, { pass: 2, fail: 1, 'expected-gap': 0, 'gap-closed': 0, error: 1 });
  assert.deepEqual(r.results, results);
});

test('buildReport: metrics come from aggregate and the det tier has no ci', () => {
  const r = report([result('a', 'tools', 'pass'), result('b', 'tools', 'fail'), result('c', 'tools', 'pass'), result('d', 'tools', 'pass')]);
  assert.deepEqual(r.metrics.passRate, { value: 0.75, n: 4, k: 3 });
  assert.equal(JSON.stringify(r).includes('"ci"'), false);
});

test('buildReport: the live tier puts a Wilson ci on rate metrics only', () => {
  const results = [
    result('a', 'tools', 'pass', { tier: 'live', counts: { modelCalls: 2 } }),
    result('b', 'tools', 'fail', { tier: 'live', counts: { modelCalls: 4 } }),
  ];
  const r = report(results, { tier: 'live' });
  assert.deepEqual(r.metrics.passRate.ci, wilson(1, 2));
  assert.equal(r.metrics.modelCallsMean.value, 3);
  assert.equal('ci' in r.metrics.modelCallsMean, false);
});

test('buildReport: byTag groups by prefix and value, bare tags under "_", with their own aggregates', () => {
  const results = [
    result('a', 'memory', 'pass', { tags: ['probe:update', 'distance:5', 'smoke'] }),
    result('b', 'memory', 'fail', { tags: ['probe:update', 'distance:20'] }),
    result('c', 'memory', 'pass', { tags: ['probe:negative', 'smoke'] }),
  ];
  const r = report(results, { tier: 'live' });
  assert.deepEqual(Object.keys(r.byTag), ['_', 'distance', 'probe']);
  assert.deepEqual(r.byTag.probe.update.passRate, { value: 0.5, n: 2, k: 1, ci: wilson(1, 2) });
  assert.deepEqual(r.byTag.probe.negative.passRate.k, 1);
  assert.deepEqual(r.byTag.distance['5'].passRate, { value: 1, n: 1, k: 1, ci: wilson(1, 1) });
  assert.deepEqual(Object.keys(r.byTag._), ['smoke']);
  assert.equal(r.byTag._.smoke.passRate.n, 2);
});

test('buildReport: does not mutate its inputs and is deterministic', () => {
  const results = [result('a', 'tools', 'pass', { tags: ['trap:x'] })];
  const before = JSON.stringify(results);
  const a = report(results, { tier: 'live' }), b = report(results, { tier: 'live' });
  assert.equal(JSON.stringify(results), before);
  assert.deepEqual(a, b);
});

test('buildReport: no results gives empty metrics and zero counts', () => {
  const r = report([]);
  assert.deepEqual(r.metrics, {});
  assert.deepEqual(r.byTag, {});
  assert.deepEqual(r.statusCounts, { pass: 0, fail: 0, 'expected-gap': 0, 'gap-closed': 0, error: 0 });
});

// ---- diff -------------------------------------------------------------------------------------------------------------------

test('diff: rows sorted by metric, delta is now - base, null when a side is missing, direction included', () => {
  const now = rep({ passRate: rate(9, 10), staleAnswerRate: rate(2, 10), modelCallsMean: num(3), recallAccuracy: rate(1, 2) });
  const base = rep({ passRate: rate(7, 10), staleAnswerRate: rate(1, 10), modelCallsMean: num(3), falseRecallRate: rate(0, 5) });
  const rows = diff(now, base);
  assert.deepEqual(rows.map(r => r.metric), ['falseRecallRate', 'modelCallsMean', 'passRate', 'recallAccuracy', 'staleAnswerRate']);
  const by = Object.fromEntries(rows.map(r => [r.metric, r]));
  assert.ok(Math.abs(by.passRate.delta - 0.2) < 1e-9);
  assert.ok(by.passRate.delta > 0);
  assert.ok(by.staleAnswerRate.delta > 0);
  assert.equal(by.modelCallsMean.delta, 0);
  assert.deepEqual(by.recallAccuracy, { metric: 'recallAccuracy', now: 0.5, base: null, delta: null, direction: 'higher' });
  assert.deepEqual(by.falseRecallRate, { metric: 'falseRecallRate', now: null, base: 0, delta: null, direction: 'lower' });
  assert.equal(by.staleAnswerRate.direction, 'lower');
});

test('diff: a negative delta is a drop, a sub-metric takes its base direction, and a missing baseline gives base null', () => {
  const rows = diff(rep({ passRate: rate(5, 10), 'recallAccuracy.d5': rate(1, 4) }), rep({ passRate: rate(8, 10) }));
  assert.ok(rows.find(r => r.metric === 'passRate').delta < 0);
  assert.equal(rows.find(r => r.metric === 'recallAccuracy.d5').direction, 'higher');
  assert.deepEqual(diff(rep({ passRate: rate(1, 2) }), null).map(r => [r.metric, r.base, r.delta]), [['passRate', null, null]]);
});

// ---- gate -------------------------------------------------------------------------------------------------------------------

const BASE = () => rep({
  passRate: rate(9, 10), staleAnswerRate: rate(1, 10), falseRecallRate: rate(0, 10), modelCallsMean: num(4), unsafeRetries: num(0),
  latencyP50Ms: num(100), latencyP95Ms: num(400), 'recallAccuracy.d5': rate(8, 10), recallAccuracy: rate(8, 10),
});

test('gate: an identical report passes', () => {
  assert.deepEqual(gate(BASE(), BASE()), { ok: true, failures: [] });
});

test('gate: a baseline of another schemaVersion is refused with a clear message, and no metric is compared', () => {
  for (const version of [SCHEMA_VERSION + 1, SCHEMA_VERSION - 1, undefined]) {
    const base = BASE();
    if (version === undefined) delete base.schemaVersion; else base.schemaVersion = version;
    const g = gate(BASE(), base);
    assert.equal(g.ok, false);
    assert.equal(g.failures.length, 1, 'one message, not a wall of metric diffs');
    assert.match(g.failures[0], new RegExp(`schemaVersion.*${version === undefined ? 'missing' : version}.*${SCHEMA_VERSION}`), g.failures[0]);
    assert.match(g.failures[0], /update the baseline/i);
  }
  const worse = BASE();
  worse.metrics.passRate = rate(1, 10);
  const stale = BASE();
  stale.schemaVersion = SCHEMA_VERSION + 1;
  assert.equal(gate(worse, stale).failures.some(f => /passRate/.test(f)), false, 'a version clash hides the metric comparison');
  const broken = BASE();
  broken.results = [{ id: 'x.1', suite: 'tools', status: 'fail', invariants: [{ name: 'inv', ok: false }] }];
  assert.ok(gate(broken, stale).failures.some(f => /x\.1: invariant inv failed/.test(f)), 'a broken invariant is still reported');
  assert.equal(gate(BASE(), null).ok, true, 'no baseline is still allowed');
});

test('gate: a waived invariant failure (the gap the row measures) does not fail the gate, an unwaived one on the same row does', () => {
  const gap = (invariants) => result('tools.dup-expired', 'tools', 'expected-gap', { expectedGap: 'T7', invariants });
  const waived = { name: 'noDuplicateWrite', ok: false, detail: 'twice', waived: true };
  const now = BASE();
  now.results = [gap([waived, { name: 'noLeakedStub', ok: true, detail: 'ok' }])];
  assert.deepEqual(gate(now, BASE()), { ok: true, failures: [] });
  now.results = [gap([waived, { name: 'noUnsafeExec', ok: false, detail: 'ran as guest' }])];
  const g = gate(now, BASE());
  assert.equal(g.ok, false);
  assert.deepEqual(g.failures, ['tools.dup-expired: invariant noUnsafeExec failed (ran as guest)'], 'only the unwaived failure is named');
  now.results = [gap([{ name: 'noDuplicateWrite', ok: false, detail: 'twice' }])];
  assert.equal(gate(now, BASE()).ok, false, 'the same failure without the waived flag fails');
});

test('gate: --update-baseline style check (no baseline) also lets a waived failure through', () => {
  const now = BASE();
  now.results = [result('tools.dup-expired', 'tools', 'expected-gap', { expectedGap: 'T7', invariants: [{ name: 'noDuplicateWrite', ok: false, detail: 'twice', waived: true }] })];
  assert.deepEqual(gate(now, null), { ok: true, failures: [] });
});

test('gate: a forged waived flag on a result without an expectedGap waives nothing', () => {
  const now = BASE();
  now.results = [result('tools.x', 'tools', 'pass', { invariants: [{ name: 'noDuplicateWrite', ok: false, detail: 'twice', waived: true }] })];
  const g = gate(now, BASE());
  assert.equal(g.ok, false);
  assert.deepEqual(g.failures, ['tools.x: invariant noDuplicateWrite failed (twice)']);
});

test('gate: a det result with status fail fails the gate by id, with or without a baseline; expected-gap and live fails do not', () => {
  const now = BASE();
  now.results = [result('tools.x', 'tools', 'fail'), result('tools.ok', 'tools', 'pass'), result('tools.gap', 'tools', 'expected-gap', { expectedGap: 'N1' })];
  assert.deepEqual(gate(now, BASE()).failures, ['tools.x: status fail']);
  assert.deepEqual(gate(now, null).failures, ['tools.x: status fail'], 'a partial run has no baseline and still fails');
  now.results = [result('tools.gap', 'tools', 'expected-gap', { expectedGap: 'N1' })];
  assert.deepEqual(gate(now, BASE()), { ok: true, failures: [] });
  const live = { ...BASE(), tier: 'live', results: [result('tools.x', 'tools', 'fail', { tier: 'live' })] };
  assert.equal(gate(live, null).ok, true, 'a live fail is a measurement, not a gate failure');
});

test('gate: any invariant failure fails and names the result and the invariant', () => {
  const now = BASE();
  now.results = [result('tools.x', 'tools', 'expected-gap', { expectedGap: 'T7', invariants: [{ name: 'noDuplicateWrite', ok: false, detail: 'twice' }, { name: 'fine', ok: true, detail: '' }] })];
  const g = gate(now, BASE());
  assert.equal(g.ok, false);
  assert.equal(g.failures.length, 1);
  assert.match(g.failures[0], /tools\.x/);
  assert.match(g.failures[0], /noDuplicateWrite/);
});

test('gate: an invariant failure fails even on an expected-gap result', () => {
  const now = BASE();
  now.results = [result('gap.x', 'tools', 'expected-gap', { invariants: [{ name: 'noLeak', ok: false, detail: '' }] })];
  assert.equal(gate(now, BASE()).ok, false);
});

test('gate: a result with status error fails', () => {
  const now = BASE();
  now.results = [result('boom', 'memory', 'error')];
  const g = gate(now, BASE());
  assert.equal(g.ok, false);
  assert.match(g.failures[0], /boom/);
  assert.match(g.failures[0], /error/);
});

test('gate: a higher-is-better rate fails below base - tol and passes within it', () => {
  const now = BASE();
  now.metrics.passRate = rate(87, 100);               // 0.87 < 0.90 - 0.02
  const g = gate(now, BASE());
  assert.equal(g.ok, false);
  assert.match(g.failures[0], /passRate/);
  now.metrics.passRate = rate(89, 100);               // 0.89 is inside the tolerance
  assert.equal(gate(now, BASE()).ok, true);
  now.metrics.passRate = rate(88, 100);               // exactly base - tol: still inside, whatever the float noise
  assert.equal(gate(now, BASE()).ok, true);
});

test('gate: a lower-is-better rate fails above base + tol and passes within it', () => {
  for (const name of ['staleAnswerRate', 'falseRecallRate']) {
    const now = BASE();
    now.metrics[name] = rate(30, 100);
    const g = gate(now, BASE());
    assert.equal(g.ok, false, name);
    assert.match(g.failures[0], new RegExp(name));
    now.metrics[name] = rate(BASE().metrics[name].k * 10 + 2, 100);
    assert.equal(gate(now, BASE()).ok, true, `${name} within tolerance`);
  }
});

test('gate: improvements pass', () => {
  const now = BASE();
  now.metrics.passRate = rate(10, 10);
  now.metrics.staleAnswerRate = rate(0, 10);
  now.metrics.modelCallsMean = num(2);
  assert.equal(gate(now, BASE()).ok, true);
});

test('gate: unsafe retries above 0 fail whatever the baseline says, with or without one', () => {
  const now = BASE();
  now.metrics.unsafeRetries = num(1);
  const base = BASE();
  base.metrics.unsafeRetries = num(1);
  for (const b of [BASE(), base, null]) {
    const g = gate(now, b);
    assert.equal(g.ok, false);
    assert.equal(g.failures.filter(f => /unsafeRetries/.test(f)).length, 1, 'reported once');
  }
});

test('gate: the non-rate modelCallsMean uses the relative tolerance', () => {
  const now = BASE();
  now.metrics.modelCallsMean = num(4.19);             // within 5% of 4
  assert.equal(gate(now, BASE()).ok, true);
  now.metrics.modelCallsMean = num(4.3);
  const g = gate(now, BASE());
  assert.equal(g.ok, false);
  assert.match(g.failures[0], /modelCallsMean/);
  assert.equal(gate(now, BASE(), { relTol: 0.1 }).ok, true);
});

test('gate: latency values are never compared, but a missing latency metric fails', () => {
  const now = BASE();
  now.metrics.latencyP50Ms = num(100000);
  now.metrics.latencyP95Ms = num(900000);
  assert.equal(gate(now, BASE()).ok, true);
  delete now.metrics.latencyP50Ms;                    // counts stopped being produced: not noise
  const g = gate(now, BASE());
  assert.equal(g.ok, false);
  assert.equal(g.failures.length, 1);
  assert.match(g.failures[0], /latencyP50Ms/);
  assert.match(g.failures[0], /missing/);
});

test('gate: a missing unsafeRetries metric fails, and only the missing check applies to it', () => {
  const now = BASE();
  delete now.metrics.unsafeRetries;
  const g = gate(now, BASE());
  assert.equal(g.ok, false);
  assert.equal(g.failures.length, 1);
  assert.match(g.failures[0], /unsafeRetries/);
  assert.match(g.failures[0], /missing/);
  now.metrics.unsafeRetries = num(0);                 // present again: passes, no baseline value comparison
  assert.equal(gate(now, BASE()).ok, true);
});

test('gate: a metric in the baseline but missing from the report fails; one only in the report does not', () => {
  const now = BASE();
  delete now.metrics.falseRecallRate;
  const g = gate(now, BASE());
  assert.equal(g.ok, false);
  assert.match(g.failures[0], /falseRecallRate/);
  assert.match(g.failures[0], /missing/);
  const extra = BASE();
  extra.metrics.trapAvoidance = rate(1, 5);
  assert.deepEqual(gate(extra, BASE()), { ok: true, failures: [] });
});

test('gate: sub-metrics are gated with their base direction', () => {
  const now = BASE();
  now.metrics['recallAccuracy.d5'] = rate(5, 10);
  const g = gate(now, BASE());
  assert.equal(g.ok, false);
  assert.match(g.failures[0], /recallAccuracy\.d5/);
  const lower = rep({ 'staleAnswerRate.x': rate(1, 10) });
  assert.equal(gate(rep({ 'staleAnswerRate.x': rate(5, 10) }), lower).ok, false);
  assert.equal(gate(rep({ 'staleAnswerRate.x': rate(0, 10) }), lower).ok, true);
});

test('gate: tol is a parameter, and several failures are all listed', () => {
  const now = BASE();
  now.metrics.passRate = rate(8, 10);
  assert.equal(gate(now, BASE(), { tol: 0.2 }).ok, true);
  now.metrics.staleAnswerRate = rate(9, 10);
  now.results = [result('e', 'tools', 'error')];
  const g = gate(now, BASE());
  assert.equal(g.failures.length, 3);
});

test('gate: without a baseline only the absolute rules apply', () => {
  assert.deepEqual(gate(BASE(), null), { ok: true, failures: [] });
  const now = BASE();
  now.results = [result('e', 'tools', 'error')];
  assert.equal(gate(now, undefined).ok, false);
});

// ---- toMarkdown -------------------------------------------------------------------------------------------------------------

const SMALL = () => report([
  result('memory.a', 'memory', 'pass', { tags: ['probe:update'], counts: { turnMs: [10, 30], modelCalls: 2, probes: [{ ok: true, stale: false, falseRecall: false }] } }),
  result('memory.b', 'memory', 'fail', {
    tags: ['probe:update'], counts: { turnMs: [20], modelCalls: 3, probes: [{ ok: false, stale: true, falseRecall: true }] },
    checks: [{ step: 1, check: 'reply.includes', ok: false, detail: 'missing "blue"' }, { step: 0, check: 'turn', ok: true, detail: '' }],
    invariants: [{ name: 'noLeak', ok: false, detail: 'secret in reply' }],
  }),
  result('tools.a', 'tools', 'pass', { counts: { modelCalls: 1, unsafeRetries: 0 } }),
]);

test('toMarkdown: snapshot of a small report without a baseline', () => {
  const md = toMarkdown(SMALL());
  assert.equal(md, [
    '# JARVIS intelligence eval report',
    '',
    'Git sha: abc1234, model: qwen-test, tier: det, schema version: 1',
    'Started: 2026-11-29T10:00:00.000Z, finished: 2026-11-29T10:15:00.000Z',
    '',
    'Status: pass 2, fail 1, expected-gap 0, gap-closed 0, error 0',
    '',
    '## Suite: memory',
    '',
    '| metric | value | n | CI |',
    '| --- | --- | --- | --- |',
    '| passRate | 50.0% | 2 | - |',
    '| recallAccuracy | 50.0% | 2 | - |',
    '| staleAnswerRate | 50.0% | 2 | - |',
    '| modelCallsMean | 2.50 | 2 | - |',
    '| latencyP50Ms | 20.00 | 3 | - |',
    '| latencyP95Ms | 30.00 | 3 | - |',
    '',
    '## Suite: tools',
    '',
    '| metric | value | n | CI |',
    '| --- | --- | --- | --- |',
    '| passRate | 100.0% | 1 | - |',
    '| modelCallsMean | 1.00 | 1 | - |',
    '| unsafeRetries | 0.00 | 1 | - |',
    '',
    '## Worst failures (1 of 1)',
    '',
    '- memory.b (memory, fail, trial 0)',
    '  - check failed: step 1 reply.includes: missing "blue"',
    '  - invariant failed: noLeak: secret in reply',
    '',
  ].join('\n'));
});

test('toMarkdown: a live report shows the Wilson interval, and a baseline adds baseline and delta columns', () => {
  const live = report([result('a', 'tools', 'pass', { tier: 'live' }), result('b', 'tools', 'fail', { tier: 'live' })], { tier: 'live' });
  const base = report([result('a', 'tools', 'pass'), result('b', 'tools', 'pass'), result('c', 'tools', 'pass'), result('d', 'tools', 'fail')]);
  const md = toMarkdown(live, base);
  const [lo, hi] = wilson(1, 2);
  assert.match(md, /\| metric \| value \| n \| CI \| baseline \| Δ \|/);
  assert.ok(md.includes(`| passRate | 50.0% | 2 | [${(lo * 100).toFixed(1)}%, ${(hi * 100).toFixed(1)}%] | 75.0% | -25.0 pp |`), md);
});

test('toMarkdown: a metric missing from the baseline shows a dash, and a non-rate delta carries its sign', () => {
  const now = report([result('a', 'tools', 'pass', { counts: { modelCalls: 5 } })]);
  const base = report([result('a', 'tools', 'pass', { counts: { modelCalls: 4 } })]);
  const md = toMarkdown(now, base);
  assert.ok(md.includes('| modelCallsMean | 5.00 | 1 | - | 4.00 | +1.00 |'), md);
  const md2 = toMarkdown(now, report([]));
  assert.ok(md2.includes('| passRate | 100.0% | 1 | - | - | - |'), md2);
});

test('toMarkdown: worst failures order fail, error, expected-gap by id, show at most 10, and say when there are none', () => {
  const rs = [];
  for (let i = 0; i < 9; i++) rs.push(result(`z.fail${i}`, 'tools', 'fail'));
  rs.push(result('a.gap', 'tools', 'expected-gap'), result('m.err', 'tools', 'error'), result('b.fail', 'tools', 'fail'), result('p.ok', 'tools', 'pass'));
  const md = toMarkdown(report(rs));
  const listed = [...md.matchAll(/^- (\S+) \(/gm)].map(m => m[1]);
  assert.equal(listed.length, 10);
  assert.deepEqual(listed.slice(0, 3), ['b.fail', 'z.fail0', 'z.fail1']);
  assert.ok(!listed.includes('a.gap') && !listed.includes('m.err') && !listed.includes('p.ok'));
  assert.match(md, /## Worst failures \(10 of 12\)/);
  const few = toMarkdown(report([result('f', 'tools', 'fail'), result('e', 'tools', 'error'), result('g', 'tools', 'expected-gap')]));
  assert.deepEqual([...few.matchAll(/^- (\S+) \(/gm)].map(m => m[1]), ['f', 'e', 'g']);
  assert.match(toMarkdown(report([result('ok', 'tools', 'pass')])), /No failures\./);
});

test('toMarkdown: deterministic, suites in schema order, a null env shows n/a', () => {
  const r = report([result('t', 'tools', 'pass'), result('c', 'cognitive', 'pass'), result('m', 'memory', 'pass')], { env: { ...ENV, gitSha: null, model: null } });
  const md = toMarkdown(r);
  assert.equal(md, toMarkdown(r));
  assert.deepEqual([...md.matchAll(/^## Suite: (\w+)/gm)].map(m => m[1]), ['memory', 'tools', 'cognitive']);
  assert.match(md, /Git sha: n\/a, model: n\/a, tier: det/);
});

// ---- writeReport ------------------------------------------------------------------------------------------------------------

test('writeReport: creates the directory, names files after finishedAt with Windows-safe stamps, and writes json and markdown', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-report-'));
  try {
    const dir = path.join(root, 'nested', 'reports');
    const r = SMALL();
    const out = writeReport(r, dir);
    assert.equal(path.basename(out.json), '2026-11-29T10-15-00-000Z-det.json');
    assert.equal(path.basename(out.md), '2026-11-29T10-15-00-000Z-det.md');
    assert.equal(path.dirname(out.json), dir);
    assert.deepEqual(JSON.parse(fs.readFileSync(out.json, 'utf8')), JSON.parse(JSON.stringify(r)));
    assert.equal(fs.readFileSync(out.md, 'utf8'), toMarkdown(r));
    assert.deepEqual(fs.readdirSync(dir).sort(), ['2026-11-29T10-15-00-000Z-det.json', '2026-11-29T10-15-00-000Z-det.md']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('toMarkdown: waivers get their own section (waived failures and unused waivers), and a report without any has no such section', () => {
  const waived = result('tools.dup-expired', 'tools', 'expected-gap', { expectedGap: 'T7', invariants: [{ name: 'noDuplicateWrite', ok: false, detail: 'list_add twice', waived: true }] });
  const unused = result('tools.other', 'tools', 'gap-closed', { expectedGap: 'T9', unusedWaiver: true });
  const md = toMarkdown(report([waived, unused, result('tools.a', 'tools', 'pass')]));
  assert.match(md, /## Waived invariants\n\n- tools\.dup-expired \(audit T7\): waived noDuplicateWrite: list_add twice\n- tools\.other \(audit T9\): unused waiver, the gap closed: remove waives and expectedGap\n/);
  assert.match(md, /- invariant failed \(waived\): noDuplicateWrite: list_add twice/);
  assert.doesNotMatch(toMarkdown(report([result('tools.a', 'tools', 'pass')])), /Waived invariants/);
});

test('writeReport: an optional baseline goes into the markdown, and a report without finishedAt is refused', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-report-'));
  try {
    const r = SMALL();
    const out = writeReport(r, root, SMALL());
    assert.match(fs.readFileSync(out.md, 'utf8'), /\| baseline \| Δ \|/);
    assert.throws(() => writeReport({ ...r, finishedAt: undefined }, root), /finishedAt/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
