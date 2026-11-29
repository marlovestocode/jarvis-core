'use strict';
// The live statistics of spec section 5 (final fix wave I6): per scenario, the passes out of N trials, pass^N (passed every trial) and the flake list (0 < passes < N); the scenario-level
// passAllRate with a Wilson interval over scenarios; and the note that the pooled intervals are too narrow. Everything is checked on a fake live report with known flakes.
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildReport, toMarkdown, wilson } = require('../eval/intel/report');
const { trialStats } = require('../eval/intel/report/stats');
const { aggregate, directionOf, METRICS } = require('../eval/intel/scoring/metrics');
const { SCHEMA_VERSION } = require('../eval/intel/schema');

const ENV = { schemaVersion: SCHEMA_VERSION, gitSha: 'abc1234', model: 'qwen-test', modelDigest: null, configHash: null, node: 'v22.0.0' };
const row = (id, trial, status, o = {}) => ({ id, suite: 'tools', tier: 'live', trial, tags: [], expectedGap: null, status, checks: [], invariants: [], counts: {}, ...o });
const trials = (id, statuses, o) => statuses.map((s, trial) => row(id, trial, s, o));
// a: 3/3, b: 2/3 (flaky), c: 0/3, d: 2 passes and an error (flaky: the error is a miss)
const RESULTS = [
  ...trials('tools.a', ['pass', 'pass', 'pass']),
  ...trials('tools.b', ['pass', 'fail', 'pass']),
  ...trials('tools.c', ['fail', 'fail', 'fail']),
  ...trials('tools.d', ['pass', 'error', 'pass']),
];
const live = (results = RESULTS) => buildReport({ tier: 'live', env: ENV, results, seedSet: [1], startedAt: '2026-11-29T10:00:00.000Z', finishedAt: '2026-11-29T11:00:00.000Z' });

test('trialStats: passes out of N, pass^N and the flake list, with an error trial counted as a miss', () => {
  const s = trialStats(RESULTS);
  assert.deepEqual(s.perScenario, [
    { id: 'tools.a', suite: 'tools', n: 3, passes: 3, passAll: true },
    { id: 'tools.b', suite: 'tools', n: 3, passes: 2, passAll: false },
    { id: 'tools.c', suite: 'tools', n: 3, passes: 0, passAll: false },
    { id: 'tools.d', suite: 'tools', n: 3, passes: 2, passAll: false },
  ]);
  assert.deepEqual(s.flaky, [{ id: 'tools.b', suite: 'tools', passes: 2, n: 3 }, { id: 'tools.d', suite: 'tools', passes: 2, n: 3 }], 'c never passed, so it is broken, not flaky');
});

test('trialStats: gap-closed is a pass, expected-gap is not, and the rows come out sorted by id whatever the input order', () => {
  const s = trialStats([row('z', 0, 'gap-closed'), row('z', 1, 'pass'), row('a', 1, 'expected-gap'), row('a', 0, 'pass')]);
  assert.deepEqual(s.perScenario.map(x => [x.id, x.passes, x.n, x.passAll]), [['a', 1, 2, false], ['z', 2, 2, true]]);
  assert.deepEqual(s.flaky.map(x => x.id), ['a']);
  assert.deepEqual(trialStats([]), { perScenario: [], flaky: [] });
});

test('passAllRate: the share of scenarios that passed every trial, over scenarios (not trials)', () => {
  const m = aggregate(RESULTS);
  assert.deepEqual(m.passAllRate, { value: 0.25, n: 4, k: 1 });
  assert.equal(m.passRate.n, 12, 'passRate is over trials, passAllRate over scenarios');
  assert.equal(directionOf('passAllRate'), 'higher');
  assert.ok(METRICS.some(x => x.name === 'passAllRate' && x.direction === 'higher'));
});

test('passAllRate: absent when every scenario ran once (a det run), so the det baseline is unchanged', () => {
  assert.equal('passAllRate' in aggregate([row('a', 0, 'pass'), row('b', 0, 'fail')]), false);
  assert.equal('passAllRate' in aggregate([row('a', 0, 'pass'), row('a', 1, 'pass')]), true, 'control: two trials of one scenario');
});

test('buildReport live: passAllRate carries a Wilson interval over scenarios, and the report lists perScenario and flaky', () => {
  const r = live();
  assert.deepEqual(r.metrics.passAllRate.ci, wilson(1, 4), 'scenario level: k=1 of n=4, not 3 of 12');
  assert.notDeepEqual(r.metrics.passAllRate.ci, wilson(3, 12));
  assert.deepEqual(r.perScenario, trialStats(RESULTS).perScenario);
  assert.deepEqual(r.flaky.map(f => f.id), ['tools.b', 'tools.d']);
});

test('buildReport det: no perScenario, no flaky, no passAllRate', () => {
  const det = buildReport({ tier: 'det', env: ENV, results: [row('a', 0, 'pass', { tier: 'det' })], seedSet: [1], startedAt: 's', finishedAt: 'f' });
  assert.equal('perScenario' in det, false);
  assert.equal('flaky' in det, false);
  assert.equal('passAllRate' in det.metrics, false);
});

test('toMarkdown live: the flake list, the pass^N line and the correlation note are rendered, and the passAllRate row shows its scenario-level interval', () => {
  const md = toMarkdown(live());
  assert.match(md, /## Flaky scenarios \(passed some trials, not all\)\n\n- tools\.b: 2\/3 trials passed\n- tools\.d: 2\/3 trials passed\n/);
  assert.match(md, /Scenarios that passed every trial \(pass\^N\): 1 of 4/);
  assert.match(md, /trials of one scenario are correlated, so the pooled intervals are too narrow.*passAllRate.*do not overlap/);
  const [lo, hi] = wilson(1, 4);
  assert.ok(md.includes(`| passAllRate | 25.0% | 4 | [${(lo * 100).toFixed(1)}%, ${(hi * 100).toFixed(1)}%] |`), md);
});

test('toMarkdown live: with no flake the list says so; a det report shows none of this', () => {
  const steady = live(trials('tools.a', ['pass', 'pass']));
  assert.match(toMarkdown(steady), /## Flaky scenarios \(passed some trials, not all\)\n\nNo flaky scenarios\./);
  const det = buildReport({ tier: 'det', env: ENV, results: [row('a', 0, 'pass', { tier: 'det' })], seedSet: [1], startedAt: 's', finishedAt: 'f' });
  assert.doesNotMatch(toMarkdown(det), /Flaky|correlated|pass\^N/);
});
