'use strict';
// Detached task runs: task_run returns at once, the task has its own signal, the end is announced through the proactive engine.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createTaskStore } = require('../src/core/tasks/store');
const { createTaskRunner } = require('../src/core/tasks/runner');
const { createTaskTools } = require('../src/core/tools/tasks');
const { NEEDS_OK } = require('../src/core/brain/guard');

const tick = () => new Promise(r => setImmediate(r));
const gate = () => { let open; const p = new Promise(r => { open = r; }); return { p, open }; };

function setup(script, { runner: extra = {}, noProactive = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-detach-'));
  const store = createTaskStore({ dir });
  const calls = [];
  const pushed = [];
  const logs = [];
  const pending = { action: null };
  const tools = {
    resolves: () => true,
    async run(name, args, ctx) {
      calls.push({ name, args, ctx });
      const res = await script(name, args, ctx, calls.length);
      if (String(res?.text ?? '').startsWith(NEEDS_OK)) pending.action = { tool: name, summary: 'Delete x', args: { path: 'x' } };
      return res;
    },
  };
  const proactive = { push: item => pushed.push(item) };
  const runner = createTaskRunner({ store, tools, log: m => logs.push(m), confirmPending: () => pending.action, riskOf: n => (n === 'del' ? 'confirm' : undefined), ...(noProactive ? {} : { proactive }), ...extra });
  return { dir, store, runner, calls, pushed, logs, pending };
}
const ok = name => ({ ok: true, text: `out-${name}` });

test('task_run returns before the steps finish, and the end is announced', async () => {
  const g = gate();
  const { runner, store, calls, pushed } = setup(async () => { await g.p; return { ok: true, text: 'late' }; });
  const r = await runner.start({ title: 'Report', steps: [{ tool: 'a' }, { tool: 'b' }], turn: { tainted: false }, sessionId: 's1' });
  assert.equal(r.ok, true);
  assert.match(r.text, /^Started task \w+: Report\. I'll tell you when it's done\.$/);
  assert.ok(calls.length <= 1, 'at most the first step is under way: start did not wait for the plan');
  assert.notEqual(store.get(r.task.id).status, 'done');
  await tick();
  assert.equal(calls.length, 1);
  assert.equal(pushed.length, 0);
  g.open();
  await runner.idle();
  assert.equal(store.get(r.task.id).status, 'done');
  assert.equal(calls.length, 2);
  assert.equal(pushed.length, 1);
  assert.equal(pushed[0].kind, 'task');
  assert.match(pushed[0].text, /Your task "Report" is done\./);
  assert.equal(pushed[0].ask, undefined);
});

test('the tool returns the started text at once; a running task cannot be started twice', async () => {
  const g = gate();
  const { runner } = setup(async () => { await g.p; return ok('a'); });
  const [run] = createTaskTools({ runner });
  const text = await run.run({ title: 'T', steps: [{ tool: 'a' }] }, { turn: {}, signal: new AbortController().signal, sessionId: 's' });
  assert.match(text, /^Started task /);
  const id = /task (\w+):/.exec(text)[1];
  const again = await runner.resume(id, { turn: {} });
  assert.match(again.text, /already running/);
  g.open();
  await runner.idle();
});

test('progress still goes out on the task bus events', async () => {
  const events = [];
  const { runner } = setup(async () => ok('a'), { runner: { bus: { emit: (type, p) => events.push([type, p.status]) } } });
  await runner.start({ title: 'T', steps: [{ tool: 'a' }], turn: {} });
  await runner.idle();
  assert.deepEqual(events.filter(e => e[0] === 'task').map(e => e[1]), ['running', 'done', 'done']);
});

test('cancel aborts the running step through the task signal, and the task ends cancelled and quiet', async () => {
  let seen;
  const started = gate();
  const { runner, store, pushed } = setup(async (name, args, ctx) => {
    seen = ctx.signal;
    started.open();
    await new Promise(res => ctx.signal.addEventListener('abort', res, { once: true }));
    return { ok: false, text: 'Error: aborted' };
  });
  const r = await runner.start({ title: 'T', steps: [{ tool: 'a' }, { tool: 'b' }], turn: {} });
  await started.p;
  assert.equal(seen.aborted, false);
  const c = runner.cancel(r.task.id);
  assert.equal(c.ok, true);
  assert.match(c.text, /being cancelled/);
  assert.equal(seen.aborted, true);
  await runner.idle();
  const t = store.get(r.task.id);
  assert.equal(t.status, 'cancelled');
  assert.equal(t.steps[0].status, 'pending');
  assert.equal(t.steps[1].status, 'pending');
  assert.deepEqual(pushed, [], 'the user asked for it: no announcement');
});

test('pause aborts the running step; a write step is flagged maybeRan and resume asks first', async () => {
  const started = gate();
  let n = 0;
  const { runner, store, calls, pushed } = setup(async (name, args, ctx) => {
    if (++n === 1) {
      started.open();
      await new Promise(res => ctx.signal.addEventListener('abort', res, { once: true }));
      return { ok: false, text: 'Error: aborted' };
    }
    return ok(name);
  });
  const r = await runner.start({ title: 'T', steps: [{ tool: 'send' }], turn: {} });
  await started.p;
  assert.equal(runner.pause(r.task.id).ok, true);
  await runner.idle();
  let t = store.get(r.task.id);
  assert.equal(t.status, 'paused');
  assert.equal(t.steps[0].maybeRan, true);
  // told once: the user's own pause is not announced, but a step that may have run is
  assert.equal(pushed.length, 1);
  assert.match(pushed[0].text, /s1: that step may already have run|paused at s1/);
  const q = await runner.resume(r.task.id, { turn: {} });
  assert.ok(q.text.startsWith(NEEDS_OK));
  assert.match(q.text, /may already have run/);
  assert.equal(calls.length, 1);
  const go = await runner.resume(r.task.id, { turn: {} });
  assert.match(go.text, /^Resumed task/);
  await runner.idle();
  t = store.get(r.task.id);
  assert.equal(t.status, 'done');
  assert.equal(calls.length, 2);
});

test('a read-only step is flagged nothing when cancelled mid-call', async () => {
  const started = gate();
  const { runner, store } = setup(async (name, args, ctx) => {
    started.open();
    await new Promise(res => ctx.signal.addEventListener('abort', res, { once: true }));
    return { ok: false, text: 'Error: aborted' };
  });
  const r = await runner.start({ title: 'T', steps: [{ tool: 'get_time' }], turn: {} });
  await started.p;
  runner.cancel(r.task.id);
  await runner.idle();
  assert.equal(store.get(r.task.id).steps[0].maybeRan, undefined);
});

test('the starting turn does not own the task: its signal and end are not linked after task_run returns', async () => {
  const turn = new AbortController();
  const g = gate();
  let seen;
  const { runner, store } = setup(async (name, args, ctx) => { seen = ctx.signal; await g.p; return ok(name); });
  const r = await runner.start({ title: 'T', steps: [{ tool: 'a' }], turn: {}, signal: turn.signal });
  await tick();
  turn.abort();
  assert.equal(seen.aborted, false);
  g.open();
  await runner.idle();
  assert.equal(store.get(r.task.id).status, 'done');
});

test('a stop that lands during the task_run call itself starts nothing', async () => {
  const turn = new AbortController();
  turn.abort();
  const { runner, store, calls } = setup(async () => ok('a'));
  const r = await runner.start({ title: 'T', steps: [{ tool: 'a' }], turn: {}, signal: turn.signal });
  assert.equal(r.ok, false);
  assert.match(r.text, /Not started/);
  await tick();
  assert.equal(calls.length, 0);
  assert.deepEqual(store.list(), []);
});

test('taint and speaker of the starting turn follow the whole detached run; the caller\'s turn is left alone', async () => {
  const seen = [];
  const { runner, store } = setup(async (name, args, ctx) => {
    seen.push({ tainted: ctx.turn.tainted, speaker: ctx.turn.speaker, same: ctx.turn });
    return name === 'a' ? { ok: true, text: 'page', untrusted: true } : ok(name);
  });
  const turn = { tainted: false, speaker: 'unsure', source: 'voice' };
  const r = await runner.start({ title: 'T', steps: [{ tool: 'a' }, { tool: 'b' }], turn });
  await runner.idle();
  assert.equal(seen.length, 2);
  assert.ok(seen.every(s => s.speaker === 'unsure'));
  assert.equal(seen[1].tainted, true, 'the untrusted result taints the later steps');
  assert.notEqual(seen[0].same, turn, 'a copy of the turn, not the caller\'s object');
  assert.equal(turn.tainted, false);
  assert.equal(store.get(r.task.id).tainted, true, 'and the task keeps the taint for later resumes');
});

test('a step that needs a yes leaves the question pending and the user is asked through the engine', async () => {
  const { runner, store, pushed, pending } = setup(async name => (name === 'del' ? { ok: true, text: `${NEEDS_OK}Delete x. Say yes to confirm.` } : ok(name)));
  const r = await runner.start({ title: 'Clean', steps: [{ tool: 'a' }, { tool: 'del', args: { path: 'x' } }], turn: { tainted: false } });
  await runner.idle();
  assert.equal(store.get(r.task.id).status, 'awaiting_confirm');
  assert.ok(pending.action, 'the confirmation is still pending');
  assert.equal(pushed.length, 1);
  assert.equal(pushed[0].kind, 'task');
  assert.equal(pushed[0].ask, true);
  assert.match(pushed[0].text, /needs your yes\. Delete x\. Say yes to confirm\./);
  assert.ok(!pushed[0].text.includes(NEEDS_OK));
  // and the yes still reaches the step through confirm
  const note = runner.onConfirmResolved({ tool: 'del', summary: 'Delete x', ok: true, text: 'Deleted.' });
  assert.equal(store.get(r.task.id).status, 'done');
  assert.equal(note, undefined);
});

test('a failed step is announced with the step and the way out', async () => {
  const { runner, pushed } = setup(async name => (name === 'b' ? { ok: false, text: 'disk full' } : ok(name)));
  await runner.start({ title: 'Copy', steps: [{ tool: 'a' }, { tool: 'b' }], turn: {} });
  await runner.idle();
  assert.equal(pushed.length, 1);
  assert.match(pushed[0].text, /^Your task "Copy" stopped at s2 \(b\): .*disk full/);
  assert.match(pushed[0].text, /replan it or cancel it/);
});

test('an engine that throws, or none at all, never breaks the run', async () => {
  const a = setup(async () => ok('a'), { runner: { proactive: { push() { throw new Error('engine down'); } } } });
  const r = await a.runner.start({ title: 'T', steps: [{ tool: 'a' }], turn: {} });
  await a.runner.idle();
  assert.equal(a.store.get(r.task.id).status, 'done');
  assert.ok(a.logs.some(l => /announce failed: engine down/.test(l)));
  // a getter that is not ready yet (main.js builds the engine later) is the same as none: the run stays inline
  const b = setup(async () => ok('a'), { runner: { proactive: () => null } });
  const r2 = await b.runner.start({ title: 'T', steps: [{ tool: 'a' }], turn: {} });
  assert.match(r2.text, /^Done: 1\/1/);
});

test('without a proactive engine the run is inline as before: nobody could announce the end', async () => {
  const { runner, store } = setup(async () => ok('a'), { noProactive: true });
  const r = await runner.start({ title: 'T', steps: [{ tool: 'a' }], turn: {} });
  assert.match(r.text, /^Done: 1\/1 steps/);
  assert.equal(store.get(r.task.id).status, 'done');
});

test('detach: false keeps the run inline even with an engine; the proactive getter is read when the run ends', async () => {
  const pushed = [];
  let engine = null;
  const a = setup(async () => ok('a'), { runner: { detach: false, proactive: () => engine } });
  const r = await a.runner.start({ title: 'T', steps: [{ tool: 'a' }], turn: {} });
  assert.match(r.text, /^Done: 1\/1/);
  const b = setup(async () => ok('a'), { runner: { proactive: () => engine } });
  engine = { push: i => pushed.push(i) };
  await b.runner.start({ title: 'T', steps: [{ tool: 'a' }], turn: {} });
  await b.runner.idle();
  assert.equal(pushed.length, 1);
});

test('resume and replan are detached too', async () => {
  let fail = true;
  const { runner, store, pushed } = setup(async name => (name === 'b' && fail ? { ok: false, text: 'nope' } : ok(name)));
  const r = await runner.start({ title: 'T', steps: [{ tool: 'a' }, { tool: 'b' }], turn: {} });
  await runner.idle();
  assert.equal(store.get(r.task.id).status, 'failed');
  fail = false;
  const rp = await runner.replan(r.task.id, [{ tool: 'b' }], { turn: {} });
  assert.match(rp.text, /^Replanned task/);
  await runner.idle();
  assert.equal(store.get(r.task.id).status, 'done');
  assert.equal(pushed.length, 2);
  assert.match(pushed[1].text, /is done/);
});

test('a save failure in a detached run is announced, not lost', async () => {
  const { runner, store, pushed, logs } = setup(async () => ok('a'), { runner: { strict: false } });
  const r = await runner.start({ title: 'T', steps: [{ tool: 'a' }], turn: {} });
  const orig = store.save.bind(store);
  store.save = () => { throw new Error('disk gone'); };
  await runner.idle();
  store.save = orig;
  assert.ok(logs.length >= 1);
  assert.equal(pushed.length, 1);
  assert.match(pushed[0].text, /could not save progress/);
  assert.ok(['planned', 'running'].includes(store.get(r.task.id).status));
});
