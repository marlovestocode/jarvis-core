'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { compile, parseSlash, clip, MAX_PATTERN, MAX_INPUT } = require('../src/core/tasks/safe-match');
const { validatePlan, resolveRefs, check } = require('../src/core/tasks/plan');
const { createTaskStore } = require('../src/core/tasks/store');
const { createTaskRunner } = require('../src/core/tasks/runner');

const ctx = (o = {}) => ({ resolves: () => true, riskOf: () => undefined, tainted: false, ...o });
const EVIL = '(a+)+$';
const EVIL_INPUT = 'a'.repeat(40) + '!';
const fast = (fn, ms = 50) => {
  const t0 = process.hrtime.bigint();
  const r = fn();
  const took = Number(process.hrtime.bigint() - t0) / 1e6;
  assert.ok(took < ms, `took ${took}ms`);
  return r;
};

test('known ReDoS patterns are rejected fast, without running them', () => {
  for (const p of ['(a+)+$', '(a*)*b', '(a|aa)+$', '(a|a)*$', '(.*a){20}', '(\\w+\\s?)*$', '((a+)?)+', '(?:a+)+', '.*.*.*x', 'a*a*b', '(x+x+)+y']) {
    const r = fast(() => compile(p));
    assert.equal(r.ok, false, p);
    assert.ok(r.why, p);
  }
});

test('back-references, lookbehind, bad flags, long and empty patterns are rejected', () => {
  assert.match(compile('(a)\\1').why, /back-reference/);
  assert.match(compile('(?<n>a)\\k<n>').why, /back-reference/);
  assert.match(compile('(?<=a)b').why, /lookbehind/);
  assert.match(compile('(?<!a)b').why, /lookbehind/);
  assert.match(compile('a', 'g').why, /flag/);
  assert.match(compile('a', 'y').why, /flag/);
  assert.match(compile('x'.repeat(MAX_PATTERN + 1)).why, /limit/);
  assert.equal(compile('x'.repeat(MAX_PATTERN)).ok, true);
  assert.equal(compile('').ok, false);
  assert.match(compile('(').why, /valid/);
  assert.match(parseSlash('/' + 'x'.repeat(500) + '/').why, /limit/);
});

test('safe everyday patterns still compile and work', () => {
  for (const [p, flags, text, want] of [
    ['^ok', '', 'ok then', true],
    ['id=(\\d+)', '', 'item id=42', true],
    ['(^|\\n)Timer: [^\\n]*left', '', 'x\nTimer: 5 min left', true],
    ['(foo|bar)+', '', 'xbarfoo', true],
    ['(ab|ac)*d', '', 'abacd', true],
    ['total: \\$?(\\d+(\\.\\d+)?)', 'i', 'TOTAL: $12.50', true],
    ['\\d{3}-\\d{4}', '', 'call 555-1234', true],
    ['(?<year>\\d{4})-\\d{2}', '', '2026-11', true],
    ['\\u{1F600}+', 'u', '\u{1F600}', true],
    ['zzz', '', 'nothing', false],
  ]) {
    const c = compile(p, flags);
    assert.equal(c.ok, true, `${p}: ${c.why}`);
    assert.equal(c.re.test(text), want, p);
  }
  assert.equal(parseSlash('/id=(\\d+)/i').ok, true);
  assert.equal(parseSlash('/a/g').ok, false);
  assert.equal(parseSlash('nope').ok, false);
});

test('input is clipped to the cap', () => {
  assert.equal(clip('x'.repeat(MAX_INPUT + 500)).length, MAX_INPUT);
  assert.equal(clip('abc'), 'abc');
});

test('worst case for an allowed pattern on a capped input stays quick', () => {
  const c = compile('a.*?b.*?c');
  assert.equal(c.ok, true);
  fast(() => c.re.test(clip('a'.repeat(MAX_INPUT * 2))), 2000);
});

test('validatePlan: unsafe expect.matches and regex pick get a message pointing at the literal matchers', () => {
  const r = fast(() => validatePlan([{ tool: 'a', expect: { matches: EVIL } }], ctx()));
  assert.equal(r.ok, false);
  assert.match(r.text, /s1.*expect\.matches.*refused/);
  assert.match(r.text, /startsWith/);
  const p = validatePlan([{ tool: 'a' }, { tool: 'b', args: { v: { $ref: 's1', pick: '/(a+)+$/' } } }], ctx());
  assert.equal(p.ok, false);
  assert.match(p.text, /s2/);
  assert.match(p.text, /"after"/);
  assert.equal(validatePlan([{ tool: 'a', expect: { matches: '^ok' } }], ctx()).ok, true);
  assert.equal(validatePlan([{ tool: 'a' }, { tool: 'b', args: { v: { $ref: 's1', pick: '/id=(\\d+)/' } } }], ctx()).ok, true);
});

test('expect.startsWith: validation and check', () => {
  const ok = text => ({ ok: true, text });
  assert.equal(validatePlan([{ tool: 'a', expect: { startsWith: 'Done' } }], ctx()).ok, true);
  for (const v of ['', 5, 'x'.repeat(201)]) assert.equal(validatePlan([{ tool: 'a', expect: { startsWith: v } }], ctx()).ok, false);
  assert.equal(validatePlan([{ tool: 'a', expect: { startsWith: 'a', contains: 'b' } }], ctx()).ok, false);
  assert.equal(check({ startsWith: 'done' }, ok('  Done: 3 steps')).ok, true);
  const no = check({ startsWith: 'Done' }, ok('Not done'));
  assert.equal(no.ok, false);
  assert.match(no.why, /start with "Done"/);
});

test('pick "after": text after a literal marker to end of line', () => {
  const m = new Map([['s1', 'Items: 3\nTotal: $12.50 USD\r\nPaid: yes'], ['s2', 'none here']]);
  assert.deepEqual(resolveRefs({ v: { $ref: 's1', after: 'Total:' } }, m), { ok: true, args: { v: '$12.50 USD' } });
  assert.equal(resolveRefs({ v: { $ref: 's1', after: 'total:' } }, m).args.v, '$12.50 USD');
  assert.equal(resolveRefs({ v: { $ref: 's1', after: 'Paid:' } }, m).args.v, 'yes');
  const miss = resolveRefs({ v: { $ref: 's2', after: 'Total:' } }, m);
  assert.equal(miss.ok, false);
  assert.match(miss.text, /s2.*Total:/);
  assert.equal(resolveRefs({ v: { $ref: 's1', after: 'Items: 3' } }, m).ok, false);   // nothing follows on that line
  assert.equal(resolveRefs({ v: { $ref: 's1', after: '' } }, m).ok, false);
});

test('pick "after": plan validation', () => {
  const plan = ref => validatePlan([{ tool: 'a' }, { tool: 'b', args: { v: ref } }], ctx());
  assert.equal(plan({ $ref: 's1', after: 'Total:' }).ok, true);
  assert.match(plan({ $ref: 's1', after: '' }).text, /s2.*after/);
  assert.match(plan({ $ref: 's1', after: 7 }).text, /after/);
  assert.match(plan({ $ref: 's1', after: 'x', pick: 'a.b' }).text, /both/);
});

test('resolveRefs: an old unsafe regex pick fails with a reason, fast', () => {
  const m = new Map([['s1', EVIL_INPUT]]);
  const r = fast(() => resolveRefs({ v: { $ref: 's1', pick: '/(a+)+$/' } }, m));
  assert.equal(r.ok, false);
  assert.match(r.text, /s1.*refused.*after/);
});

test('check: an old unsafe expect.matches fails with a reason, fast', () => {
  const r = fast(() => check({ matches: EVIL }, { ok: true, text: EVIL_INPUT }));
  assert.equal(r.ok, false);
  assert.match(r.why, /refused/);
  assert.match(r.why, /startsWith/);
});

// Persisted task files written before the gate: built straight in the store, so validation never saw them.
function oldTask(steps) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-safe-'));
  const store = createTaskStore({ dir });
  const calls = [];
  const tools = { resolves: () => true, async run(name, args) { calls.push({ name, args }); return { ok: true, text: name === 'a' ? EVIL_INPUT + ' id=42' : 'fine' }; } };
  const runner = createTaskRunner({ store, tools, bus: { emit() {} } });
  const task = store.create({ title: 'old', steps: steps.map((s, i) => ({ id: `s${i + 1}`, status: 'pending', attempts: 0, result: null, args: {}, ...s })), origin: {} });
  task.status = 'paused';
  store.save(task);
  return { store, runner, calls, id: task.id };
}

test('old task with a safe regex pick and expect still runs', async () => {
  const { runner, calls, store, id } = oldTask([
    { tool: 'a', expect: { matches: 'id=\\d+' } },
    { tool: 'b', args: { n: { $ref: 's1', pick: '/id=(\\d+)/' } } },
  ]);
  const r = await runner.resume(id, { turn: {} });
  assert.equal(r.ok, true, r.text);
  assert.equal(calls[1].args.n, '42');
  assert.equal(store.get(id).status, 'done');
});

test('old task with an unsafe expect.matches fails its step cleanly', async () => {
  const { runner, calls, store, id } = oldTask([{ tool: 'a', expect: { matches: EVIL } }, { tool: 'b' }]);
  const t0 = Date.now();
  const r = await runner.resume(id, { turn: {} });
  assert.ok(Date.now() - t0 < 1000);
  assert.equal(r.ok, false);
  assert.match(r.text, /s1/);
  assert.match(r.text, /refused/);
  assert.equal(store.get(id).status, 'failed');
  assert.equal(calls.length, 1);
});

test('old task with an unsafe regex pick fails its step cleanly', async () => {
  const { runner, calls, store, id } = oldTask([{ tool: 'a' }, { tool: 'b', args: { n: { $ref: 's1', pick: '/(a+)+$/' } } }]);
  const t0 = Date.now();
  const r = await runner.resume(id, { turn: {} });
  assert.ok(Date.now() - t0 < 1000);
  assert.equal(r.ok, false);
  assert.match(r.text, /s2/);
  assert.match(r.text, /refused/);
  assert.equal(store.get(id).status, 'failed');
  assert.equal(calls.length, 1);
});
