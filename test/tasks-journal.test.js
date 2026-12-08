'use strict';
// The action journal (ledger + actions log in one append-only file) and the task step keys taskId:stepId:attempt.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createActionLog } = require('../src/core/pc/actions-log');
const { createLedger } = require('../src/core/tools/ledger');
const { createToolRunner } = require('../src/core/tools/registry');
const { createTaskStore } = require('../src/core/tasks/store');
const { createTaskRunner } = require('../src/core/tasks/runner');
const { NEEDS_OK } = require('../src/core/brain/guard');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-journal-'));
const rm = d => fs.rmSync(d, { recursive: true, force: true });
const lines = file => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));

function rig({ toolOver = {}, runnerOver = {}, clock = { t: 1_000_000 } } = {}) {
  const dir = tmp();
  const file = path.join(dir, 'actions.log');
  const now = () => clock.t;
  const actionLog = createActionLog({ file, now });
  const ledger = createLedger({ now, journal: actionLog });
  const counter = { n: 0, slow: true };
  const send = { name: 'send', description: 's', params: {}, effect: 'write', timeoutMs: 15, async run() { counter.n++; return counter.slow ? new Promise(r => setTimeout(() => r('late'), 80)) : 'sent'; }, ...toolOver };
  const read = { name: 'peek', description: 'r', params: {}, effect: 'read', async run() { counter.reads = (counter.reads || 0) + 1; return 'seen'; } };
  const registry = createToolRunner([send, read]);
  const store = createTaskStore({ dir: path.join(dir, 'tasks'), now });
  const runner = createTaskRunner({ store, tools: registry, ledger, now, ...runnerOver });
  return { dir, file, clock, actionLog, ledger, counter, registry, store, runner, now };
}

test('journal: a write call is appended as a call entry; a read is not journaled', async () => {
  const r = rig({ toolOver: { timeoutMs: 1000 } });
  try {
    r.counter.slow = false;
    const ctx = { turn: { tainted: false }, ledger: r.ledger, sessionId: 's1', turnId: 't1' };
    await r.registry.run('send', { to: 'a' }, ctx);
    await r.registry.run('peek', {}, ctx);
    const e = lines(r.file);
    assert.equal(e.length, 1);
    assert.equal(e[0].kind, 'call');
    assert.equal(e[0].name, 'send');
    assert.equal(e[0].effect, 'write');
    assert.equal(e[0].sid, 's1');
    assert.equal(e[0].unknown, false);
    assert.equal(e[0].ok, true);
    assert.equal(r.actionLog.list().length, 0, 'list() is the undo log: calls stay out of it');
    assert.equal(r.actionLog.calls().length, 1);
  } finally { rm(r.dir); }
});

test('journal: a timed-out write is persisted as unknown and survives a restart', async () => {
  const r = rig();
  try {
    const ctx = { turn: { tainted: false }, ledger: r.ledger, sessionId: 's1', turnId: 't1' };
    const first = await r.registry.run('send', { to: 'a' }, ctx);
    assert.equal(first.unknown, true);
    assert.equal(lines(r.file).filter(e => e.unknown).length, 1);
    // restart: a new log reads the file, a new ledger loads it
    r.clock.t += 3 * 3600 * 1000;   // hours later, far past the 60 s a done write is remembered
    const log2 = createActionLog({ file: r.file, now: r.now });
    const led2 = createLedger({ now: r.now, journal: log2 });
    const again = await createToolRunner([{ name: 'send', description: 's', params: {}, effect: 'write', async run() { r.counter.n++; return 'sent'; } }]).run('send', { to: 'a' }, { ...ctx, ledger: led2 });
    assert.equal(again.ledger, 'unknown');
    assert.equal(again.ok, false);
    assert.equal(r.counter.n, 1, 'the repeat did not run');
    // the user's own repeat request still goes through
    const forced = await createToolRunner([{ name: 'send', description: 's', params: {}, effect: 'write', async run() { r.counter.n++; return 'sent'; } }]).run('send', { to: 'a' }, { ...ctx, ledger: led2, force: true, turnId: 't2' });
    assert.equal(forced.ok, true);
    assert.equal(r.counter.n, 2);
  } finally { rm(r.dir); }
});

test('journal: a done write is not served after its 60 s, even from the file; an unknown one is kept for a day', () => {
  const r = rig();
  try {
    r.ledger.record('s1', 'send', { to: 'a' }, { effect: 'write', text: 'ok', turnId: 't1' });
    r.ledger.record('s1', 'send', { to: 'b' }, { effect: 'write', ok: false, unknown: true, text: 'timeout', turnId: 't1' });
    r.clock.t += 61000;
    const led = createLedger({ now: r.now, journal: createActionLog({ file: r.file, now: r.now }) });
    assert.equal(led.check('s1', 'send', { to: 'a' }), null);
    assert.equal(led.check('s1', 'send', { to: 'b' }).hit, 'unknown');
    r.clock.t += 25 * 3600 * 1000;
    assert.equal(led.check('s1', 'send', { to: 'b' }), null);
  } finally { rm(r.dir); }
});

test('journal: the last entry for a call wins when the file is replayed', () => {
  const r = rig();
  try {
    r.ledger.record('s1', 'send', { to: 'a' }, { effect: 'write', ok: false, unknown: true, text: 'timeout', turnId: 't1' });
    r.clock.t += 1000;
    r.ledger.record('s1', 'send', { to: 'a' }, { effect: 'write', ok: true, text: 'sent', turnId: 't2' });
    const led = createLedger({ now: r.now, journal: createActionLog({ file: r.file, now: r.now }) });
    assert.equal(led.check('s1', 'send', { to: 'a' }).hit, 'done');
  } finally { rm(r.dir); }
});

test('journal: no journal given means an in-memory ledger as before; a journal that throws breaks nothing', () => {
  const led = createLedger({ journal: { calls: () => [], call() { throw new Error('disk'); } } });
  assert.doesNotThrow(() => led.record('s', 'send', {}, { effect: 'write' }));
  assert.equal(led.check('s', 'send', {}).hit, 'done');
  assert.doesNotThrow(() => createLedger({}).record('s', 'send', {}, { effect: 'write' }));
});

test('journal: a long call key is stored as a hash, the same call keeps the same key', () => {
  const led = createLedger({});
  const big = { text: 'x'.repeat(5000) };
  const k = led.key('send', big);
  assert.ok(k.length < 100);
  assert.equal(k, led.key('send', { text: 'x'.repeat(5000) }));
  assert.notEqual(k, led.key('send', { text: 'x'.repeat(4999) }));
});

test('actions log: undo entries and the old file format still work next to calls; compaction keeps unknown calls and the undoable move', () => {
  const dir = tmp();
  try {
    const file = path.join(dir, 'actions.log');
    const clock = { t: 5 };
    const log = createActionLog({ file, now: () => clock.t++ });
    const mv = log.write({ what: 'move_files', args: {}, result: 'moved', ok: true, undo: [{ from: 'a', to: 'b' }] });
    log.call({ sid: 's', name: 'send', k: 'send|{}', effect: 'write', ok: false, unknown: true, text: 'timeout' });
    for (let i = 0; i < 1100; i++) log.call({ sid: 's', name: 'send', k: `send|${i}`, effect: 'write', ok: true, text: 'ok' });
    assert.equal(log.lastUndoable().id, mv.id);
    const again = createActionLog({ file });
    assert.equal(again.lastUndoable().id, mv.id);
    assert.ok(again.calls().some(c => c.unknown && c.k === 'send|{}'), 'the unknown call outlived compaction');
    assert.ok(again.stats().entries <= 1000);
    assert.equal(again.list().length, 1);
  } finally { rm(dir); }
});

test('step keys: the same key never runs twice', async () => {
  const r = rig({ toolOver: { timeoutMs: 1000 } });
  try {
    r.counter.slow = false;
    const ctx = { turn: { tainted: false }, ledger: r.ledger, sessionId: 'task:k1', turnId: 'k1', stepKey: 'k1:s1:1' };
    const a = await r.registry.run('send', { to: 'a' }, ctx);
    const b = await r.registry.run('send', { to: 'a' }, ctx);
    const c = await r.registry.run('send', { to: 'zzz' }, ctx);   // even other args: it is the key that counts
    assert.equal(r.counter.n, 1);
    assert.equal(a.text, 'sent');
    assert.match(b.text, /^Already done/);
    assert.equal(b.ledger, 'done');
    assert.equal(c.ledger, 'done');
    // the next attempt has its own key and does run
    await r.registry.run('send', { to: 'a' }, { ...ctx, stepKey: 'k1:s1:2' });
    assert.equal(r.counter.n, 2);
  } finally { rm(r.dir); }
});

test('step keys: two steps with the same call are two calls, not a duplicate; reads are never keyed', async () => {
  const r = rig({ toolOver: { timeoutMs: 1000 } });
  try {
    r.counter.slow = false;
    const ctx = { turn: { tainted: false }, ledger: r.ledger, sessionId: 'task:k1', turnId: 'k1' };
    await r.registry.run('send', { to: 'a' }, { ...ctx, stepKey: 'k1:s1:1' });
    await r.registry.run('send', { to: 'a' }, { ...ctx, stepKey: 'k1:s2:1' });
    assert.equal(r.counter.n, 2);
    await r.registry.run('peek', {}, { ...ctx, stepKey: 'k1:s3:1' });
    await r.registry.run('peek', {}, { ...ctx, stepKey: 'k1:s3:1' });
    assert.equal(r.counter.reads, 2);
    assert.equal(lines(r.file).filter(e => e.name === 'peek').length, 0);
  } finally { rm(r.dir); }
});

// the tool is on the remote list on purpose: an unsure turn is default-deny, so a tool outside it would never reach the journal
test('step keys: a guest or unsure turn is journaled too, by key only', async () => {
  const r = rig({ toolOver: { timeoutMs: 1000, name: 'set_reminder' } });
  try {
    r.counter.slow = false;
    const ctx = { turn: { tainted: false, speaker: 'unsure' }, ledger: r.ledger, sessionId: 'task:k1', turnId: 'k1', stepKey: 'k1:s1:1' };
    await r.registry.run('set_reminder', { to: 'a' }, ctx);
    const again = await r.registry.run('set_reminder', { to: 'a' }, ctx);
    assert.equal(again.ledger, 'done');
    assert.equal(r.counter.n, 1);
    // a chat call from that speaker still skips the ledger
    const chat = { turn: { tainted: false, speaker: 'unsure' }, ledger: r.ledger, sessionId: 'task:k1' };
    await r.registry.run('set_reminder', { to: 'a' }, chat);
    assert.equal(r.counter.n, 2);
  } finally { rm(r.dir); }
});

test('task: each tool call carries taskId:stepId:attempt, a ledger and a session', async () => {
  const calls = [];
  const dir = tmp();
  try {
    const store = createTaskStore({ dir });
    const runner = createTaskRunner({ store, tools: { resolves: () => true, async run(n, a, ctx) { calls.push(ctx); return { ok: true, text: 'x' }; } } });
    const r = await runner.start({ title: 'T', steps: [{ tool: 'a' }, { tool: 'b' }], turn: { tainted: false }, sessionId: 'chat-1' });
    assert.deepEqual(calls.map(c => c.stepKey), [`${r.task.id}:s1:1`, `${r.task.id}:s2:1`]);
    assert.ok(calls.every(c => c.sessionId === 'chat-1' && c.ledger && c.turnId === r.task.id && c.signal));
    assert.equal(store.get(r.task.id).steps[0].calls, 1);
  } finally { rm(dir); }
});

test('task: a retry is a new attempt with a new key; a re-run after a go-ahead too', async () => {
  const keys = [];
  const dir = tmp();
  try {
    const store = createTaskStore({ dir });
    let n = 0;
    const runner = createTaskRunner({ store, canRetry: () => true, tools: { resolves: () => true, async run(name, a, ctx) { keys.push(ctx.stepKey); return ++n === 1 ? { ok: false, text: 'flaky glitch' } : { ok: true, text: 'x' }; } } });
    const r = await runner.start({ title: 'T', steps: [{ tool: 'a' }], turn: {} });
    assert.deepEqual(keys, [`${r.task.id}:s1:1`, `${r.task.id}:s1:2`]);
    assert.equal(store.get(r.task.id).steps[0].calls, 2);
  } finally { rm(dir); }
});

test('task: a write step that times out is unknown, not failed: it asks before it runs again', async () => {
  const r = rig();
  try {
    const res = await r.runner.start({ title: 'Mail', steps: [{ tool: 'send', args: { to: 'a' } }, { tool: 'peek' }], turn: { tainted: false }, sessionId: 'chat-1' });
    assert.equal(res.ok, false);
    assert.match(res.text, /may already have run/);
    assert.doesNotMatch(res.text, /replan/);
    let t = r.store.get(res.task.id);
    assert.equal(t.status, 'paused', 'not failed');
    assert.equal(t.steps[0].status, 'pending');
    assert.equal(t.steps[0].maybeRan, true);
    assert.equal(r.counter.n, 1);
    // the journal holds the unknown outcome under the step key
    const [e] = lines(r.file);
    assert.equal(e.unknown, true);
    assert.equal(e.stepKey, `${res.task.id}:s1:1`);
    // replan is not the way out of an unknown step
    assert.match((await r.runner.replan(res.task.id, [{ tool: 'peek' }], { turn: {} })).text, /no failed step/);
    // resume asks, and does not run
    const q = await r.runner.resume(res.task.id, { turn: {} });
    assert.ok(q.text.startsWith(NEEDS_OK));
    assert.match(q.text, /may already have run/);
    assert.equal(r.counter.n, 1);
    assert.equal(r.store.get(res.task.id).status, 'awaiting_confirm');
    // the second resume is the go-ahead: a new attempt, a new key
    r.counter.slow = false;
    const go = await r.runner.resume(res.task.id, { turn: {} });
    assert.equal(go.ok, true, go.text);
    assert.equal(r.counter.n, 2);
    t = r.store.get(res.task.id);
    assert.equal(t.status, 'done');
    assert.equal(t.steps[0].calls, 2);
    assert.ok(lines(r.file).some(x => x.stepKey === `${res.task.id}:s1:2` && x.unknown === false));
  } finally { rm(r.dir); }
});

test('task: an idempotent write that times out is a plain failure (replan), not an unknown outcome', async () => {
  const r = rig({ toolOver: { idempotent: true }, runnerOver: { canRetry: () => true } });
  try {
    const res = await r.runner.start({ title: 'T', steps: [{ tool: 'send' }], turn: {} });
    assert.equal(res.ok, false);
    assert.equal(r.store.get(res.task.id).status, 'failed');
    assert.equal(r.store.get(res.task.id).steps[0].maybeRan, undefined);
    assert.match(res.text, /replan/);
  } finally { rm(r.dir); }
});

test('task: without a journal the runner keeps an in-memory ledger; a timed-out write is still unknown', async () => {
  const dir = tmp();
  try {
    const store = createTaskStore({ dir });
    const keys = [];
    const runner = createTaskRunner({ store, tools: { resolves: () => true, async run(n, a, ctx) { keys.push(ctx.stepKey); return { ok: false, text: 'Error: x timed out', timedOut: true }; } } });
    const r = await runner.start({ title: 'T', steps: [{ tool: 'send' }], turn: {} });
    const t = store.get(r.task.id);
    assert.equal(t.status, 'paused');
    assert.equal(t.steps[0].maybeRan, true);
    assert.deepEqual(keys, [`${r.task.id}:s1:1`]);
  } finally { rm(dir); }
});
