const test = require('node:test');
const assert = require('node:assert/strict');
const { createBus } = require('../src/core/bus');
const { createPipeline, createWarner, degraded, WARN_EVERY_MS } = require('../src/core/turn/pipeline');
const { createBudget, budgetMsFor, TURN_BUDGET_MS, BUDGET_REASON } = require('../src/core/turn/budget');
const { createTurnMachine } = require('../src/core/turn/machine');

const tick = () => new Promise(r => setImmediate(r));
// run fake time forward in small steps, letting the promises in between settle
async function advance(ms, step = 5) { for (let t = 0; t < ms; t += step) { await tick(); test.mock.timers.tick(step); } await tick(); }
function setup({ budgetMs } = {}) {
  const bus = createBus();
  const logs = [];
  bus.on('log', e => logs.push(e));
  const ac = new AbortController();
  const budget = budgetMs ? createBudget({ ms: budgetMs, ac }) : null;
  const pipe = createPipeline({ bus, signal: ac.signal, budget });
  return { bus, logs, ac, budget, pipe };
}
const stage = (over = {}) => ({ name: 's', deadlineMs: 100, required: false, run: () => 'v', ...over });

test('turn budget: voice 20 s, text 60 s, remote 90 s; anything else gets the text budget', () => {
  assert.deepEqual({ ...TURN_BUDGET_MS }, { voice: 20000, text: 60000, remote: 90000 });
  assert.equal(budgetMsFor('voice'), 20000);
  assert.equal(budgetMsFor('remote'), 90000);
  assert.equal(budgetMsFor('whatever'), 60000);
  assert.equal(budgetMsFor(undefined), 60000);
});

test('budget aborts the turn signal with reason "budget" when the time is up, and left() counts down', async () => {
  test.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const ac = new AbortController();
    const b = createBudget({ ms: 1000, ac });
    test.mock.timers.tick(400);
    assert.equal(b.left(), 600);
    assert.equal(b.expired, false);
    test.mock.timers.tick(600);
    assert.equal(ac.signal.aborted, true);
    assert.equal(ac.signal.reason, BUDGET_REASON);
    assert.equal(b.expired, true);
    assert.equal(b.left(), 0);
    // stop() before the time is up: nothing aborts
    const ac2 = new AbortController();
    const b2 = createBudget({ ms: 50, ac: ac2 });
    b2.stop();
    test.mock.timers.tick(100);
    assert.equal(ac2.signal.aborted, false);
  } finally { test.mock.timers.reset(); }
});

test('a stage runs: ok with its value and ms on the trace; a stage whose when() is false is skipped with its fallback', async () => {
  const { pipe } = setup();
  assert.equal(await pipe.run(stage({ name: 'a', run: () => 42 }), {}), 42);
  assert.equal(await pipe.run(stage({ name: 'b', when: () => false, fallback: 'nope', run: () => { throw new Error('never'); } }), {}), 'nope');
  const [a, b] = pipe.trace();
  assert.deepEqual([a.name, a.status, typeof a.ms], ['a', 'ok', 'number']);
  assert.deepEqual([b.name, b.status], ['b', 'skipped']);
});

test('a stage that throws or returns degraded() falls back, is recorded degraded with the reason, and warns on the bus (no silent catch)', async () => {
  const { pipe, logs } = setup();
  assert.equal(await pipe.run(stage({ name: 'boom', warn: 'Boom failed', fallback: 'fb', run: () => { throw new Error('kaput'); } }), {}), 'fb');
  assert.equal(await pipe.run(stage({ name: 'soft', fallback: 'fb2', run: () => degraded('half done', 'partial') }), {}), 'partial');
  assert.equal(await pipe.run(stage({ name: 'soft2', fallback: () => 'fb3', run: () => degraded('nothing') }), {}), 'fb3');
  const t = pipe.trace();
  assert.deepEqual(t.map(r => [r.name, r.status, r.reason]), [['boom', 'degraded', 'kaput'], ['soft', 'degraded', 'half done'], ['soft2', 'degraded', 'nothing']]);
  assert.deepEqual(logs.map(l => [l.level, l.text]), [['warn', 'Boom failed: kaput'], ['warn', 'Stage soft degraded: half done'], ['warn', 'Stage soft2 degraded: nothing']]);
});

test('a stuck optional stage degrades at its deadline, its signal aborts, and the turn goes on (fake timers)', async () => {
  test.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const { pipe, logs } = setup();
    let seen = null;
    const stuck = stage({ name: 'recall', deadlineMs: 400, fallback: 'empty', run: ctx => { seen = ctx.signal; return new Promise(() => {}); } });
    let out;
    const p = pipe.run(stuck, {}).then(v => { out = v; });
    await advance(390);
    assert.equal(out, undefined, 'still waiting before the deadline');
    assert.equal(seen.aborted, false);
    await advance(20);
    await p;
    assert.equal(out, 'empty');
    assert.equal(seen.aborted, true, 'the stage is told to stop');
    const [r] = pipe.trace();
    assert.deepEqual([r.status, r.ms >= 400, /deadline 400 ms/.test(r.reason)], ['degraded', true, true]);
    assert.match(logs[0].text, /Stage recall degraded: deadline 400 ms passed/);
  } finally { test.mock.timers.reset(); }
});

test('a result that arrives after the deadline is dropped (a late stage writes nothing)', async () => {
  test.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const { pipe } = setup();
    let late = null;
    const slow = stage({ name: 'slow', deadlineMs: 50, fallback: 'fb', run: () => new Promise(res => setTimeout(() => { late = 'wrote'; res('late'); }, 80)) });
    const p = pipe.run(slow, {});
    await advance(60);
    assert.equal(await p, 'fb');
    await advance(40);
    assert.equal(late, 'wrote', 'the work itself finished');
    assert.equal(pipe.trace()[0].status, 'degraded', 'but the stage stays degraded');
  } finally { test.mock.timers.reset(); }
});

test('a required stage rethrows its failure and a missed deadline; an optional one never does', async () => {
  test.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const { pipe } = setup();
    await assert.rejects(pipe.run(stage({ name: 'plan', required: true, run: () => { throw new Error('no route'); } }), {}), /no route/);
    const p = pipe.run(stage({ name: 'plan2', required: true, deadlineMs: 30, run: () => new Promise(() => {}) }), {});
    const caught = p.catch(e => e);
    await advance(40);
    assert.match((await caught).message, /stage plan2: deadline 30 ms passed/);
    assert.deepEqual(pipe.trace().map(r => r.status), ['degraded', 'degraded']);
  } finally { test.mock.timers.reset(); }
});

test('independent stages started together take the longest, not the sum (fake timers)', async () => {
  test.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const { pipe } = setup();
    const waits = stage => new Promise(res => setTimeout(() => res(stage), stage));
    const mk = ms => ({ name: `s${ms}`, deadlineMs: 1000, required: false, run: () => waits(ms) });
    const t0 = Date.now();
    let done = null;
    const all = Promise.all([pipe.run(mk(100), {}), pipe.run(mk(120), {}), pipe.run(mk(80), {})]).then(v => { done = Date.now() - t0; return v; });
    await advance(200);
    assert.deepEqual(await all, [100, 120, 80]);
    assert.ok(done >= 120 && done < 150, `took ${done} ms, the sum would be 300`);
  } finally { test.mock.timers.reset(); }
});

test('a stage deadline is clamped to what is left of the turn budget', async () => {
  test.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const { pipe, budget } = setup({ budgetMs: 100 });
    const p = pipe.run(stage({ name: 'long', deadlineMs: 5000, fallback: 'fb', run: () => new Promise(() => {}) }), {});
    await advance(120);
    assert.equal(await p, 'fb');
    assert.equal(budget.expired, true);
    assert.equal(pipe.trace()[0].status, 'degraded');
    assert.match(pipe.trace()[0].reason, /^(aborted|turn budget ran out)$/, 'the budget is why, not the stage own deadline');
  } finally { test.mock.timers.reset(); }
});

test('a stop or the budget mid-stage ends it quietly (not the stage\'s fault): degraded "aborted", no warning, no throw even when required; nothing starts on an aborted turn', async () => {
  const { pipe, logs, ac } = setup();
  const p = pipe.run(stage({ name: 'req', required: true, deadlineMs: null, fallback: 'fb', run: () => new Promise(() => {}) }), {});
  await tick();
  ac.abort('stop');
  assert.equal(await p, 'fb');
  let ran = false;
  assert.equal(await pipe.run(stage({ name: 'later', fallback: 'fb2', run: () => { ran = true; return 1; } }), {}), 'fb2');
  assert.equal(ran, false);
  assert.deepEqual(pipe.trace().map(r => [r.name, r.status, r.reason]), [['req', 'degraded', 'aborted'], ['later', 'degraded', 'aborted']]);
  assert.equal(logs.length, 0);
});

test('a stage with deadlineMs null is limited only by the turn budget', async () => {
  test.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const { pipe } = setup();
    const p = pipe.run(stage({ name: 'skill', deadlineMs: null, run: () => new Promise(res => setTimeout(() => res('late but fine'), 5000)) }), {});
    await advance(5010, 50);
    assert.equal(await p, 'late but fine');
    assert.equal(pipe.trace()[0].status, 'ok');
  } finally { test.mock.timers.reset(); }
});

test('the warning for a stage is rate-limited: once per window, with the held count on the next line', async () => {
  test.mock.timers.enable({ apis: ['Date'] });
  try {
    const bus = createBus();
    const logs = [];
    bus.on('log', e => logs.push(e.text));
    const warner = createWarner({ bus });
    const failing = stage({ name: 'flaky', run: () => { throw new Error('down'); } });
    for (let i = 0; i < 3; i++) await createPipeline({ bus, signal: new AbortController().signal, warner }).run(failing, {});
    assert.deepEqual(logs, ['Stage flaky degraded: down']);
    test.mock.timers.tick(WARN_EVERY_MS + 1);
    await createPipeline({ bus, signal: new AbortController().signal, warner }).run(failing, {});
    assert.deepEqual(logs, ['Stage flaky degraded: down', 'Stage flaky degraded: down (2 more since the last line)']);
    // another stage has its own window
    await createPipeline({ bus, signal: new AbortController().signal, warner }).run(stage({ name: 'other', run: () => { throw new Error('x'); } }), {});
    assert.equal(logs.length, 3);
  } finally { test.mock.timers.reset(); }
});

test('warner.soft: a best-effort step that throws warns (rate-limited) and returns the fallback', () => {
  const bus = createBus();
  const logs = [];
  bus.on('log', e => logs.push(e.text));
  const { soft } = createWarner({ bus });
  assert.equal(soft('x', 'Thing failed', () => { throw new Error('oops'); }, 'fb'), 'fb');
  assert.equal(soft('x', 'Thing failed', () => 7), 7);
  assert.deepEqual(logs, ['Thing failed: oops']);
});

test('turn machine: to(next, why) keeps the reason on the step it leaves; plain moves have none', () => {
  let t = 0;
  const m = createTurnMachine({ turnId: 'x', now: () => t });
  m.to('PERCEIVING'); t = 5; m.to('PLANNED'); t = 9; m.to('COMPOSING'); t = 20; m.to('EXECUTING', 'claim'); t = 22; m.to('COMPOSING');
  const tr = m.trace();
  assert.deepEqual(tr.map(s => s.state), ['IDLE', 'PERCEIVING', 'PLANNED', 'COMPOSING', 'EXECUTING', 'COMPOSING']);
  assert.deepEqual(tr[3], { state: 'COMPOSING', ms: 11, next: 'EXECUTING', why: 'claim' });
  assert.deepEqual(Object.keys(tr[1]), ['state', 'ms']);
  // COMPOSING → COMPOSING is not a move: a retry has to go through EXECUTING
  assert.throws(() => m.to('COMPOSING'), /illegal move/);
});
