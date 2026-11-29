'use strict';
// The gate compares a det report with the baseline row by row (final fix wave I2, M6): a scenario that vanished, a pass that turned into a known gap, and an expectedGap that is new or
// changed all fail, naming the row, while a scenario the baseline has never seen is only listed. Each rule has a positive test (it fails) and a negative one (the control passes).
const test = require('node:test');
const assert = require('node:assert/strict');
const { gate, toMarkdown } = require('../eval/intel/report');
const { SCHEMA_VERSION } = require('../eval/intel/schema');

const row = (id, status, o = {}) => ({ id, suite: 'tools', tier: 'det', trial: 0, tags: [], expectedGap: null, status, checks: [], invariants: [], counts: {}, ...o });
const rep = results => ({ schemaVersion: SCHEMA_VERSION, tier: 'det', env: {}, statusCounts: {}, startedAt: 's', finishedAt: 'f', metrics: {}, results });
const BASE = () => rep([row('tools.a', 'pass'), row('tools.b', 'pass'), row('tools.gap', 'expected-gap', { expectedGap: 'N1' })]);

test('gate by id: control, nothing changed, passes', () => {
  assert.deepEqual(gate(BASE(), BASE()), { ok: true, failures: [] });
});

test('gate by id (a): a baseline id missing from the report fails and names the id', () => {
  const now = rep([row('tools.a', 'pass'), row('tools.gap', 'expected-gap', { expectedGap: 'N1' })]);
  const g = gate(now, BASE());
  assert.equal(g.ok, false);
  assert.deepEqual(g.failures.filter(f => /tools\.b/.test(f)).length, 1);
  assert.match(g.failures.find(f => /tools\.b/.test(f)), /missing from the report/);
});

test('gate by id (b): a pass that became expected-gap, fail or error fails and names the row', () => {
  for (const status of ['expected-gap', 'fail', 'error']) {
    const now = BASE();
    now.results[1] = row('tools.b', status, status === 'expected-gap' ? { expectedGap: 'N9' } : {});
    const g = gate(now, BASE());
    assert.equal(g.ok, false, status);
    assert.ok(g.failures.some(f => /tools\.b/.test(f) && /was pass in the baseline/.test(f) && f.includes(status)), `${status}: ${g.failures}`);
  }
});

test('gate by id (b): a row that was an expected gap and now passes, or closes its gap, is fine', () => {
  for (const status of ['pass', 'gap-closed']) {
    const now = BASE();
    now.results[2] = row('tools.gap', status, status === 'gap-closed' ? { expectedGap: 'N1' } : {});
    assert.deepEqual(gate(now, BASE()), { ok: true, failures: [] }, status);
  }
});

test('gate by id (c): an expectedGap that is new on a row, or changed, fails and names the row', () => {
  const fresh = BASE();
  fresh.results[0] = row('tools.a', 'gap-closed', { expectedGap: 'N5' });          // a row that gained a gap id (it even passes)
  const g1 = gate(fresh, BASE());
  assert.equal(g1.ok, false);
  assert.ok(g1.failures.some(f => /tools\.a/.test(f) && /expectedGap/.test(f) && f.includes('N5')), g1.failures.join('|'));
  const changed = BASE();
  changed.results[2] = row('tools.gap', 'expected-gap', { expectedGap: 'N2' });    // N1 -> N2: a different gap hides behind the same status
  const g2 = gate(changed, BASE());
  assert.equal(g2.ok, false);
  assert.ok(g2.failures.some(f => /tools\.gap/.test(f) && /expectedGap/.test(f) && f.includes('N1') && f.includes('N2')), g2.failures.join('|'));
});

test('gate by id: a report id that the baseline does not have does not fail, even with an expected gap', () => {
  const now = BASE();
  now.results.push(row('tools.new', 'pass'), row('tools.new-gap', 'expected-gap', { expectedGap: 'N7' }));
  assert.deepEqual(gate(now, BASE()), { ok: true, failures: [] });
});

test('gate by id: a baseline with no results compares nothing by id, and a partial run (baseline null) skips it', () => {
  const noRows = rep([]);
  assert.deepEqual(gate(BASE(), noRows), { ok: true, failures: [] });
  assert.deepEqual(gate(rep([row('tools.a', 'pass')]), null), { ok: true, failures: [] });
});

test('markdown: the scenarios that are not in the baseline are listed, and the block is absent when there are none', () => {
  const now = BASE();
  now.results.push(row('tools.new', 'pass'));
  const md = toMarkdown(now, BASE());
  assert.match(md, /## New scenarios \(not in baseline\)\n\n- tools\.new\n/);
  assert.doesNotMatch(toMarkdown(BASE(), BASE()), /New scenarios/);
  assert.doesNotMatch(toMarkdown(now, null), /New scenarios/, 'without a baseline there is nothing to be new against');
});

test('gate (M6): an invariant whose ok is not exactly true fails closed', () => {
  for (const ok of [false, undefined, null, 'yes']) {
    const now = rep([row('tools.a', 'pass', { invariants: [{ name: 'noLeak', ok, detail: '' }] })]);
    const g = gate(now, null);
    assert.equal(g.ok, false, String(ok));
    assert.match(g.failures[0], /tools\.a: invariant noLeak failed/);
  }
  assert.equal(gate(rep([row('tools.a', 'pass', { invariants: [{ name: 'noLeak', ok: true, detail: '' }] })]), null).ok, true);
});
