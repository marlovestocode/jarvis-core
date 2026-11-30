// The trade outbox (CL-0147, B-5): closed live trades are listed and announced by (closed_at, id), never by the position id alone,
// because positions close out of id order (a router position opened early can close after a sandbox position opened late).
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const { createStockman } = require('../src/core/stockman/app');
const { createMockProvider } = require('../src/core/stockman/stocks/mock');
const { createLedger } = require('../src/core/stockman/trading/ledger');
const { createTradeOutbox } = require('../src/core/stockman/trading/outbox');

async function make() {
  const app = createStockman({ env: {}, dataDir: os.tmpdir(), dbFile: ':memory:', log: () => {}, provider: createMockProvider({}), sleep: async () => {} });
  const ledger = createLedger(), published = [];
  const outbox = createTradeOutbox({ publish: (t, p) => published.push({ t, p }), opts: { autoRun: false } });
  app.use(ledger.feature); app.use(outbox.feature);
  await app.start();
  const open = (symbol, source = 'broker-paper') => ledger.api.open({ source, symbol, scoringBuild: 'rev-v1.0/L5/vol', entryDay: '2026-11-19', exitDay: '2026-11-25' });
  const close = (id, at) => app.db.stmt("UPDATE paper_position SET status = 'closed', fill_entry_price = 100, fill_exit_price = 101, gross_return = 0.01, net_return = 0.01, benchmark_return = 0, closed_at = ? WHERE id = ?").run(at, id);
  return { app, outbox, published, open, close };
}

test('closedTrades: ordered by (closed_at, id); the cursor pair returns exactly what is after it, ties included', async () => {
  const s = await make();
  const [a, b, c, d] = ['A', 'B', 'C', 'D'].map(x => s.open(x));
  s.close(d, 100); s.close(a, 200); s.close(c, 200); s.close(b, 300);
  const all = s.outbox.api.closedTrades({});
  assert.deepEqual(all.map(t => t.positionId), [d, a, c, b]);
  assert.deepEqual(all.map(t => t.closedAt), [100, 200, 200, 300]);
  assert.deepEqual(s.outbox.api.closedTrades({ afterClosedAt: 200, afterId: a }).map(t => t.positionId), [c, b], 'a tie after the cursor id is returned');
  assert.deepEqual(s.outbox.api.closedTrades({ afterClosedAt: 200, afterId: c }).map(t => t.positionId), [b]);
  assert.deepEqual(s.outbox.api.closedTrades({ limit: 2 }).map(t => t.positionId), [d, a]);
  await s.app.stop();
});

test('closedTrades: backtest rows and open rows never appear', async () => {
  const s = await make();
  const bt = s.open('BT', 'backtest'), op = s.open('OPEN'), ok = s.open('OK');
  s.close(bt, 10); s.close(ok, 20);
  assert.deepEqual(s.outbox.api.closedTrades({}).map(t => t.positionId), [ok]);
  assert.ok(op > 0);
  await s.app.stop();
});

test('closeCursorOf: the (closed_at, id) of a closed live position; not found for an open, a backtest or a missing one', async () => {
  const s = await make();
  const a = s.open('A'), o = s.open('O'), bt = s.open('BT', 'backtest');
  s.close(a, 777); s.close(bt, 5);
  assert.deepEqual(s.outbox.api.closeCursorOf({ positionId: a }), { found: true, closedAt: 777, id: a });
  for (const id of [o, bt, 9999, 'x']) assert.equal(s.outbox.api.closeCursorOf({ positionId: id }).found, false);
  await s.app.stop();
});

test('tick: announces a close whose id is LOWER than an earlier close (the old MAX(id) test stayed silent)', async () => {
  const s = await make();
  const a = s.open('A'), b = s.open('B');
  s.close(b, 100);
  assert.equal((await s.outbox.api.tick()).status, 'startup');
  assert.equal((await s.outbox.api.tick()).status, 'idle');
  s.close(a, 200);                                               // id a < b, closed later
  const r = await s.outbox.api.tick();
  assert.equal(r.status, 'announced');
  assert.equal(s.published.at(-1).t, 'trade-closed'); assert.equal(s.published.at(-1).p.newestId, a);
  assert.equal((await s.outbox.api.tick()).status, 'idle');
  await s.app.stop();
});
