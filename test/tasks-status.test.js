'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { TASK_TRANSITIONS, canTransition, setStatus } = require('../src/core/tasks/status');
const { createTaskStore } = require('../src/core/tasks/store');
const { createTaskRunner } = require('../src/core/tasks/runner');

const ALL = ['planned', 'running', 'paused', 'awaiting_confirm', 'awaiting_phone', 'interrupted', 'done', 'cancelled', 'failed'];

test('transition table: every status has a row, targets are real statuses, done and cancelled are closed', () => {
  assert.deepEqual(Object.keys(TASK_TRANSITIONS).sort(), [...ALL].sort());
  for (const [from, tos] of Object.entries(TASK_TRANSITIONS)) for (const to of tos) assert.ok(ALL.includes(to), `${from} -> ${to}`);
  assert.deepEqual(TASK_TRANSITIONS.done, []);
  assert.deepEqual(TASK_TRANSITIONS.cancelled, []);
  assert.ok(Object.isFrozen(TASK_TRANSITIONS));
});

test('legal moves pass; a move out of a closed task is rejected', () => {
  assert.ok(canTransition('planned', 'running'));
  assert.ok(canTransition('running', 'awaiting_confirm'));
  assert.ok(canTransition('failed', 'running'));   // replan
  assert.ok(canTransition('paused', 'paused'));    // same status is a no-op, not a move
  assert.ok(!canTransition('done', 'running'));
  assert.ok(!canTransition('cancelled', 'paused'));
  assert.ok(!canTransition('planned', 'done'));
  assert.ok(!canTransition('failed', 'paused'));
});

test('setStatus: an illegal move throws when strict, naming task, moves and reason; the status stays', () => {
  const t = { id: 'k1', status: 'done' };
  assert.throws(() => setStatus(t, 'running', 'resume', { strict: true }), /k1.*done -> running.*resume/);
  assert.equal(t.status, 'done');
});

test('setStatus: an illegal move is logged and applied when not strict', () => {
  const logs = [];
  const t = { id: 'k1', status: 'done' };
  setStatus(t, 'running', 'resume', { strict: false, log: m => logs.push(m) });
  assert.equal(t.status, 'running');
  assert.equal(logs.length, 1);
  assert.match(logs[0], /illegal status move done -> running/);
});

test('setStatus: a test run is strict by default', () => {
  assert.throws(() => setStatus({ id: 'k', status: 'cancelled' }, 'running'), /illegal/);
});

test('setStatus: a legal move sets the status and logs nothing', () => {
  const logs = [];
  const t = { id: 'k1', status: 'planned' };
  assert.equal(setStatus(t, 'running', 'run', { log: m => logs.push(m) }), t);
  assert.equal(t.status, 'running');
  assert.deepEqual(logs, []);
});

test('the store sweep goes through the table: running becomes interrupted', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-status-'));
  try {
    const store = createTaskStore({ dir });
    const t = store.create({ title: 'T', origin: {}, steps: [] });
    t.status = 'running';
    store.save(t);
    assert.equal(store.sweep(), 1);
    assert.equal(store.get(t.id).status, 'interrupted');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the runner refuses to run a closed task: a done task cannot start running again', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-status-'));
  try {
    const store = createTaskStore({ dir });
    const t = store.create({ title: 'T', origin: {}, steps: [{ id: 's1', tool: 'a', args: {}, status: 'pending', attempts: 0, result: null }] });
    t.status = 'done';
    store.save(t);
    const runner = createTaskRunner({ store, tools: { resolves: () => true, run: async () => ({ ok: true, text: 'x' }) } });
    await assert.rejects(runner.execute(t), /illegal status move done -> running/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the runner logs an illegal move and keeps going when not strict', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-status-'));
  try {
    const store = createTaskStore({ dir });
    const logs = [];
    const t = store.create({ title: 'T', origin: {}, steps: [{ id: 's1', tool: 'a', args: {}, status: 'pending', attempts: 0, result: null }] });
    t.status = 'cancelled';
    store.save(t);
    const runner = createTaskRunner({ store, strict: false, log: m => logs.push(m), tools: { resolves: () => true, run: async () => ({ ok: true, text: 'x' }) } });
    const r = await runner.execute(t);
    assert.equal(r.ok, true);
    assert.ok(logs.some(l => /illegal status move cancelled -> running/.test(l)));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
