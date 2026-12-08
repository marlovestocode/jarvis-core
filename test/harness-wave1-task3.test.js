// Wave 1 task 3: action ledger fixes (audit tools T1, T2, T5).
// (a) A, B, A on a non-idempotent write runs the third call; (b) a read longer than the text cap is not replayed cut;
// (c) the ledger keys by the canonical tool name, so an alias call is the same call.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createToolRunner } = require('../src/core/tools/registry');
const { createLedger } = require('../src/core/tools/ledger');

const mk = over => ({ description: 'x'.repeat(30), params: { type: 'object', properties: { action: { type: 'string' }, q: { type: 'string' } } }, ...over });

test('a non-idempotent write repeated after another write runs again (pause, play, pause)', async () => {
  const log = [];
  const r = createToolRunner([mk({ name: 'media_control', effect: 'write', run: async a => { log.push(a.action); return 'ok ' + a.action; } })]);
  const ctx = { ledger: createLedger(), sessionId: 's' };
  const res = [];
  for (const [i, a] of ['pause', 'play', 'pause'].entries()) res.push(await r.run('media_control', { action: a }, { ...ctx, turnId: 't' + i }));
  assert.deepEqual(log, ['pause', 'play', 'pause']);
  assert.equal(res[2].ledger, undefined);
});

test('the same non-idempotent write twice with nothing between stays blocked', async () => {
  let n = 0;
  const r = createToolRunner([mk({ name: 'media_control', effect: 'write', run: async () => `ran ${++n}` })]);
  const ctx = { ledger: createLedger(), sessionId: 's' };
  await r.run('media_control', { action: 'pause' }, { ...ctx, turnId: 't1' });
  const b = await r.run('media_control', { action: 'pause' }, { ...ctx, turnId: 't2' });
  assert.equal(n, 1);
  assert.equal(b.ledger, 'done');
});

test('a timed-out (unknown) write is still refused after another write', async () => {
  const ledger = createLedger();
  ledger.record('s', 'send', { a: 1 }, { effect: 'write', ok: false, unknown: true, text: 'timed out' });
  ledger.record('s', 'other', {}, { effect: 'write', text: 'ok' });
  assert.equal(ledger.check('s', 'send', { a: 1 }, { effect: 'write' })?.hit, 'unknown');
});

test('a read longer than the text cap is not served from the ledger', async () => {
  let n = 0;
  const big = 'word '.repeat(1000) + 'THE-END';
  const r = createToolRunner([mk({ name: 'read_document', effect: 'read', run: async () => { n++; return big; } }),
    mk({ name: 'small_read', effect: 'read', run: async () => `small ${++n}` })]);
  const ctx = { ledger: createLedger(), sessionId: 's' };
  await r.run('read_document', { q: 'a' }, { ...ctx, turnId: 't1' });
  const b = await r.run('read_document', { q: 'a' }, { ...ctx, turnId: 't2' });
  assert.equal(b.ledger, undefined);
  assert.ok(b.text.includes('THE-END'));
  await r.run('small_read', {}, { ...ctx, turnId: 't3' });
  const c = await r.run('small_read', {}, { ...ctx, turnId: 't4' });
  assert.equal(c.ledger, 'cached');
});

test('an alias call and the canonical call share one ledger entry', async () => {
  let n = 0;
  const r = createToolRunner([mk({ name: 'set_timer', aliases: ['timer'], effect: 'write', run: async () => `set #${++n}` })]);
  const ctx = { ledger: createLedger(), sessionId: 's' };
  await r.run('set_timer', { q: '5m' }, { ...ctx, turnId: 't1' });
  const b = await r.run('timer', { q: '5m' }, { ...ctx, turnId: 't2' });
  assert.equal(n, 1);
  assert.equal(b.ledger, 'done');
});
