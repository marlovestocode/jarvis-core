'use strict';
// ToolResult envelope (blueprint T7): every result the runner returns carries a `status`; ok, text and the flags are unchanged.
const test = require('node:test');
const assert = require('node:assert/strict');
const { classify, toResult, STATUSES } = require('../src/core/tools/result');
const { createToolRunner } = require('../src/core/tools/registry');
const { NEEDS_OK } = require('../src/core/brain/guard');

const params = { type: 'object', properties: {} };

test('the five statuses', () => {
  assert.deepEqual([...STATUSES], ['ok', 'soft_fail', 'error', 'needs_confirm', 'unknown']);
});

test('classify: each status, and the order of the rules', () => {
  assert.equal(classify({ ok: true, text: 'It is 3 pm.' }), 'ok');
  assert.equal(classify({ ok: true, text: 'Could not find that song.' }), 'soft_fail');
  assert.equal(classify({ ok: true, text: 'Nothing was changed.' }), 'soft_fail');
  assert.equal(classify({ ok: false, text: 'Error: boom' }), 'error');
  assert.equal(classify({ ok: false, text: 'no prefix but it failed' }), 'error');
  assert.equal(classify({ ok: true, text: 'Error: a tool said so' }), 'error');
  assert.equal(classify({ ok: true, text: NEEDS_OK + 'close the app?' }), 'needs_confirm');
  assert.equal(classify({ ok: false, unknown: true, text: 'Error: x timed out and may already have run' }), 'unknown');
  // unknown beats error, needs_confirm beats error and soft_fail
  assert.equal(classify({ ok: false, unknown: true, text: 'Error: x' }), 'unknown');
  assert.equal(classify({ ok: false, text: NEEDS_OK + 'Error: nothing found' }), 'needs_confirm');
});

test('toResult: a legacy string', () => {
  assert.deepEqual(toResult('fine'), { ok: true, text: 'fine', status: 'ok' });
  assert.deepEqual(toResult('Error: nope'), { ok: false, text: 'Error: nope', status: 'error' });
  assert.deepEqual(toResult("Couldn't reach it"), { ok: true, text: "Couldn't reach it", status: 'soft_fail' });
  assert.deepEqual(toResult(NEEDS_OK + 'sure?'), { ok: true, text: NEEDS_OK + 'sure?', status: 'needs_confirm' });
  assert.deepEqual(toResult(undefined), { ok: true, text: '', status: 'ok' });
});

test('toResult: an object keeps ok, text and every flag, is not mutated, and keeps a valid status', () => {
  const legacy = { ok: false, text: 'Error: timed out', timedOut: true, unknown: true, untrusted: true, ledger: 'unknown' };
  const frozen = Object.freeze({ ...legacy });
  const r = toResult(frozen);
  assert.deepEqual(r, { ...legacy, status: 'unknown' });
  assert.equal(frozen.status, undefined);
  const again = toResult(r);
  assert.equal(again, r);   // already has a status: same object
  assert.equal(toResult({ ok: true, text: 'x', status: 'soft_fail' }).status, 'soft_fail');
  assert.equal(toResult({ ok: true, text: 'x', status: 'bogus' }).status, 'ok');
});

function runner() {
  return createToolRunner([
    { name: 'fine', effect: 'read', params, run: async () => 'all good' },
    { name: 'miss', effect: 'read', params, run: async () => 'Could not find that.' },
    { name: 'boom', effect: 'read', params, run: async () => { throw new Error('boom'); } },
    { name: 'ask', effect: 'write', params, run: async () => NEEDS_OK + 'delete it?' },
    { name: 'hang', effect: 'external', timeoutMs: 15, params, run: () => new Promise(r => setTimeout(() => r('late'), 80)) },
    { name: 'peek', effect: 'read', timeoutMs: 15, params, run: () => new Promise(r => setTimeout(() => r('late'), 80)) },
    { name: 'web', effect: 'read', untrusted: true, params, run: async () => 'page text' },
    { name: 'need', effect: 'read', params: { type: 'object', properties: { n: { type: 'number' } }, required: ['n'] }, run: async () => 'ok' },
  ]);
}

test('registry results carry a status', async () => {
  const r = runner();
  assert.equal((await r.run('fine', {}, { turn: {} })).status, 'ok');
  assert.equal((await r.run('miss', {}, { turn: {} })).status, 'soft_fail');
  assert.equal((await r.run('boom', {}, { turn: {} })).status, 'error');
  assert.equal((await r.run('ask', {}, { turn: {} })).status, 'needs_confirm');
  assert.equal((await r.run('hang', {}, { turn: {} })).status, 'unknown');
  assert.equal((await r.run('peek', {}, { turn: {} })).status, 'error');
  assert.equal((await r.run('nosuchtool', {}, { turn: {} })).status, 'error');
  assert.equal((await r.run('need', {}, { turn: {} })).status, 'error');   // bad arguments
});

test('registry results keep ok, text and the flags exactly as before', async () => {
  const r = runner();
  const strip = ({ status, ...rest }) => rest;
  assert.deepEqual(strip(await r.run('fine', {}, { turn: {} })), { ok: true, text: 'all good' });
  assert.deepEqual(strip(await r.run('web', {}, { turn: {} })), { ok: true, text: 'page text', untrusted: true });
  const bad = await r.run('need', {}, { turn: {} });
  assert.equal(bad.ok, false);
  assert.equal(bad.badArgs, true);
  const hung = await r.run('hang', {}, { turn: {} });
  assert.equal(hung.ok, false);
  assert.equal(hung.timedOut, true);
  assert.equal(hung.unknown, true);
  const slowRead = await r.run('peek', {}, { turn: {} });
  assert.equal(slowRead.timedOut, true);
  assert.equal(slowRead.unknown, undefined);
  const boom = await r.run('boom', {}, { turn: {} });
  assert.deepEqual(strip(boom), { ok: false, text: 'Error: boom' });
});

test('a refusal (guest and remote allowlists) is an error status with its flags intact', async () => {
  const r = runner();
  const g = await r.run('fine', {}, { turn: { speaker: 'guest' } });
  assert.equal(g.ok, false);
  assert.equal(g.denied, true);
  assert.equal(g.status, 'error');
});

test('the turn view (scoped runner) adds status too, including a group-name call', async () => {
  const groups = [{ id: 'g', label: 'G', triggers: [], tools: [{ name: 'fine', effect: 'read', params, run: async () => 'all good' }] }];
  const r = createToolRunner(groups[0].tools, { groups });
  const t = r.turn(['g']);
  assert.equal((await t.run('fine', {}, { turn: {} })).status, 'ok');
  assert.equal((await t.run('nosuchtool', {}, { turn: {} })).status, 'error');
});
