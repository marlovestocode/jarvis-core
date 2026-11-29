'use strict';
// ADR A-007 G7: every tool call gets its own AbortController (ctx.signal), linked to the turn's signal and aborted on timeout.
// A timed-out tool with effects reports "unknown outcome" (unknown: true), never a clean failure; a read or idempotent tool still fails.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createToolRunner } = require('../src/core/tools/registry');

const params = { type: 'object', properties: {} };
const sleep = ms => new Promise(r => setTimeout(r, ms));

test('the tool gets its own signal, and the timeout aborts it with a timeout reason', async () => {
  let seen;
  const tool = { name: 'slow', effect: 'read', timeoutMs: 20, params, run: async (_a, ctx) => { seen = ctx.signal; await sleep(80); return 'late'; } };
  const res = await createToolRunner([tool]).run('slow', {}, { turn: {} });
  assert.ok(seen instanceof AbortSignal);
  assert.equal(seen.aborted, true);
  assert.equal(seen.reason.name, 'TimeoutError');
  assert.equal(seen.reason.timedOut, true);
  assert.equal(res.ok, false);
  assert.equal(res.timedOut, true);
});

test('a tool that listens to the signal stops when the timeout fires', async () => {
  let stopped = false;
  const tool = { name: 'listen', effect: 'read', timeoutMs: 20, params, run: (_a, ctx) => new Promise((_, rej) => { ctx.signal.addEventListener('abort', () => { stopped = true; rej(ctx.signal.reason); }); }) };
  const res = await createToolRunner([tool]).run('listen', {}, { turn: {} });
  assert.equal(stopped, true);
  assert.equal(res.ok, false);
  assert.match(res.text, /timed out/);
});

test('the signal is not aborted while the call is within its time, and is a different signal on every call', async () => {
  const seen = [];
  const tool = { name: 'quick', effect: 'read', timeoutMs: 500, params, run: async (_a, ctx) => { seen.push(ctx.signal); return 'ok'; } };
  const r = createToolRunner([tool]);
  assert.equal((await r.run('quick', {}, { turn: {} })).ok, true);
  await r.run('quick', {}, { turn: {} });
  assert.equal(seen[0].aborted, false);
  assert.notEqual(seen[0], seen[1]);
});

test('aborting the turn signal aborts the tool call signal, with the turn reason', async () => {
  const turn = new AbortController();
  let seen;
  const tool = { name: 'long', effect: 'read', timeoutMs: 500, params, run: async (_a, ctx) => { seen = ctx.signal; await sleep(60); return 'done'; } };
  const p = createToolRunner([tool]).run('long', {}, { turn: {}, signal: turn.signal });
  await sleep(10);
  assert.equal(seen.aborted, false);
  turn.abort('stop');
  assert.equal(seen.aborted, true);
  assert.equal(seen.reason, 'stop');
  await p;
});

test('a turn that is already aborted hands the tool an aborted signal', async () => {
  const turn = new AbortController();
  turn.abort('stop');
  let seen;
  const tool = { name: 'early', effect: 'read', params, run: async (_a, ctx) => { seen = ctx.signal; return 'ok'; } };
  await createToolRunner([tool]).run('early', {}, { turn: {}, signal: turn.signal });
  assert.equal(seen.aborted, true);
});

test('a tool with effects that times out reports an unknown outcome, not a clean failure', async () => {
  let ran = false;
  const tool = { name: 'send_it', effect: 'external', timeoutMs: 20, params, run: async () => { await sleep(60); ran = true; return 'sent'; } };
  const res = await createToolRunner([tool]).run('send_it', {}, { turn: {} });
  assert.equal(res.ok, false);
  assert.equal(res.unknown, true);
  assert.equal(res.timedOut, true);
  assert.match(res.text, /timed out/);
  assert.match(res.text, /may already have run/);
  await sleep(100);
  assert.equal(ran, true);   // it did run after the caller was told: that is why the answer must say "unknown"
});

test('a tool with no declared effect fails closed as one with effects', async () => {
  const tool = { name: 'mystery', timeoutMs: 20, params, run: async () => { await sleep(60); return 'x'; } };
  const res = await createToolRunner([tool]).run('mystery', {}, { turn: {} });
  assert.equal(res.unknown, true);
});

test('a read tool that times out is a plain failure: timed out, not unknown', async () => {
  const tool = { name: 'peek', effect: 'read', timeoutMs: 20, params, run: async () => { await sleep(60); return 'x'; } };
  const res = await createToolRunner([tool]).run('peek', {}, { turn: {} });
  assert.equal(res.ok, false);
  assert.equal(res.timedOut, true);
  assert.equal(res.unknown, undefined);
  assert.match(res.text, /timed out/);
  assert.doesNotMatch(res.text, /may already have run/);
});

test('an idempotent write that times out is a plain failure too (a repeat is safe)', async () => {
  const tool = { name: 'set_level', effect: 'write', idempotent: true, timeoutMs: 20, params, run: async () => { await sleep(60); return 'x'; } };
  const res = await createToolRunner([tool]).run('set_level', {}, { turn: {} });
  assert.equal(res.timedOut, true);
  assert.equal(res.unknown, undefined);
});

test('a finished call has no unknown flag and its text is unchanged', async () => {
  const tool = { name: 'fast', effect: 'external', timeoutMs: 500, params, run: async () => 'done' };
  const res = await createToolRunner([tool]).run('fast', {}, { turn: {} });
  assert.deepEqual(res, { ok: true, text: 'done', status: 'ok' });
});
