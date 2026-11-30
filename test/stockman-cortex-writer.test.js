// Closed StockMan paper trades → cortex (vault D30, CL-0050): the worker's outbox lists closed live paper trades from the ledger, and
// jarvis's writer records them as `trade` events and `traded` edges with tool trust, outside any turn. Idempotent replay, a loss weakens
// only its own edge, backtest rows never reach the cortex, and a tainted turn elsewhere does not stop the writer (the writer is not in a turn).
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const cortexLib = require('../src/core/cortex');
const { createStockman } = require('../src/core/stockman/app');
const { createMockProvider } = require('../src/core/stockman/stocks/mock');
const { createLedger } = require('../src/core/stockman/trading/ledger');
const { createTradeOutbox } = require('../src/core/stockman/trading/outbox');
const { createCortexWriter, META_KEY } = require('../src/core/stockman/jarvis/cortex-writer');

async function make() {
  const prov = createMockProvider({ bars: {}, ranges: ['1mo'], intervals: ['1d'] });
  const app = createStockman({ env: {}, dataDir: os.tmpdir(), dbFile: ':memory:', log: () => {}, provider: prov, sleep: async () => {} });
  const ledger = createLedger();
  const published = [];
  let steps = 0;
  const outbox = createTradeOutbox({ publish: (t, p) => published.push({ t, p }), calibration: { step: async () => { steps++; } }, opts: { autoRun: false } });
  app.use(ledger.feature); app.use(outbox.feature);
  await app.start();
  const cortex = cortexLib.open({ file: ':memory:' });
  const writer = createCortexWriter({ cortex, request: async (op, args) => { assert.equal(op, 'closedTrades'); return outbox.api.closedTrades(args); } });
  return { app, ledger: ledger.api, outbox, cortex, writer, published, steps: () => steps };
}

const base = { scoringBuild: 'rev-v1.0/L5/vol', entryDay: '2026-11-17', exitDay: '2026-11-23', signalDay: '2026-11-16' };
function closed(ledger, symbol, gross, bench, source = 'paper-internal') {
  return ledger.insertClosed({ ...base, source, symbol, fillEntryPrice: 100, fillExitPrice: 100 * (1 + gross), grossReturn: gross, costBps: 10, netReturn: gross - 0.001, benchmarkReturn: bench, note: `candidate=run-2026-11-16/${symbol}/rev-v1.0` });
}
const edgeWeight = (cortex, a, b) => cortex.neighbors(a.id).find(e => e.id === b.id || e.node?.id === b.id || e.dst === b.id)?.weight;

test('closed paper trades are written once, as tool-trust nodes, trade events and traded edges', async () => {
  const s = await make();
  closed(s.ledger, 'AAPL', 0.03, 0.01);
  closed(s.ledger, 'MSFT', -0.02, 0.01, 'broker-paper');
  closed(s.ledger, 'NVDA', 0.05, 0.0, 'backtest');   // never reaches the cortex
  assert.equal(await s.writer.sync(), 2);
  assert.equal(await s.writer.sync(), 0, 'a re-run writes nothing twice');
  const events = s.cortex.event.query({ kind: 'trade' });
  assert.equal(events.length, 2);
  assert.deepEqual(events.map(e => e.payload.symbol).sort(), ['AAPL', 'MSFT']);
  const aapl = events.find(e => e.payload.symbol === 'AAPL').payload;
  assert.equal(aapl.win, true); assert.equal(aapl.candidateId, 'run-2026-11-16/AAPL/rev-v1.0');
  assert.equal(aapl.excessReturn, 0.019, 'numbers come from the ledger (rounded to 6 decimals)');
  assert.equal(String(s.cortex.meta.get(META_KEY)), String(2));
  await s.app.stop(); s.cortex.close();
});

test('a loss weakens its own strategy → instrument edge at once; a win grows it', async () => {
  const s = await make();
  closed(s.ledger, 'AAPL', 0.03, 0.01);
  await s.writer.sync();
  const db = s.cortex;
  const stockId = db.event.query({ kind: 'trade' })[0].node_id ?? db.event.query({ kind: 'trade' })[0].nodeId;
  const weight = () => (db.neighbors(stockId, { types: ['traded'] }) || [])[0]?.weight ?? null;
  const afterWin = weight();
  assert.ok(afterWin > 0, 'the traded edge exists after a win');
  closed(s.ledger, 'AAPL', -0.04, 0.01);
  await s.writer.sync();
  const afterLoss = weight();
  assert.ok(afterLoss < afterWin, `a loss lowers the edge (${afterWin} → ${afterLoss})`);
  await s.app.stop(); s.cortex.close();
});

test('the outbox announces new closes and recalculates calibration; it ignores backtest rows', async () => {
  const s = await make();
  assert.equal((await s.outbox.api.tick()).status, 'startup');
  closed(s.ledger, 'NVDA', 0.05, 0.0, 'backtest');
  assert.equal((await s.outbox.api.tick()).status, 'idle');
  closed(s.ledger, 'AAPL', 0.03, 0.01);
  const r = await s.outbox.api.tick();
  assert.equal(r.status, 'announced');
  assert.equal(s.steps(), 1);
  assert.equal(s.published.at(-1).t, 'trade-closed');
  await s.app.stop(); s.cortex.close();
});

test('the writer survives an engine that is not ready and catches up later', async () => {
  const s = await make();
  closed(s.ledger, 'AAPL', 0.03, 0.01);
  let ready = false;
  const logs = [];
  const writer = createCortexWriter({ cortex: s.cortex, retryMs: 5, log: l => logs.push(l), request: async (op, args) => { if (!ready) throw new Error('engine is not ready'); return s.outbox.api.closedTrades(args); } });
  assert.equal(await writer.sync(), 0);
  assert.ok(logs.some(l => /sync failed/.test(l)));
  ready = true;
  await new Promise(r => setTimeout(r, 30));   // the writer retries by itself after a failed sync
  assert.equal(s.cortex.event.query({ kind: 'trade' }).length, 1, 'the retry wrote the trade without another event');
  assert.equal(await writer.sync(), 0);
  writer.stop();
  await s.app.stop(); s.cortex.close();
});

test('the writer reads no outside text and the cortex accepts the new kinds', () => {
  const src = require('node:fs').readFileSync(require.resolve('../src/core/stockman/jarvis/cortex-writer.js'), 'utf8');
  assert.doesNotMatch(src, /orchestrator|providers\/|fetch\(|complete\(|ollama/i);
  const { TYPES, STRUCTURAL } = require('../src/core/cortex/edges');
  assert.ok(TYPES.traded); assert.ok(!STRUCTURAL.has('traded'));
});

// ---- B-5 (foundation plan, CL-0147): the cursor is (closed_at, id), not the position id ----
const { CURSOR_KEY } = require('../src/core/stockman/jarvis/cortex-writer');
const openPos = (s, symbol, source = 'broker-paper') => s.ledger.open({ ...base, source, symbol, entryDay: '2026-11-19', exitDay: '2026-11-25' });
const closeRaw = (s, id, at, bench = 0.01) => s.app.db.stmt("UPDATE paper_position SET status = 'closed', fill_entry_price = 100, fill_exit_price = 102, gross_return = 0.02, cost_bps = 0, net_return = 0.02, benchmark_return = ?, closed_at = ? WHERE id = ?").run(bench, at, id);
const traded = s => s.cortex.event.query({ kind: 'trade' }).map(e => e.payload.positionId).sort((a, b) => a - b);
function writerFor(s, extra = {}) {
  return createCortexWriter({ cortex: s.cortex, log: extra.log || (() => {}), batchSize: extra.batchSize, request: async (op, args) => (op === 'closedTrades' ? s.outbox.api.closedTrades(args) : s.outbox.api.closeCursorOf(args)) });
}

test('B-5: a lower id that closes after a higher id is written once (the old id cursor never wrote it)', async () => {
  const s = await make(), w = writerFor(s);
  const a = openPos(s, 'AAA'), b = openPos(s, 'BBB');           // ids 1 and 2
  closeRaw(s, b, 1000);                                           // the HIGHER id closes first
  assert.equal(await w.sync(), 1);
  closeRaw(s, a, 2000);                                           // the lower id closes later
  assert.equal(await w.sync(), 1, 'announced and written');
  assert.equal(await w.sync(), 0, 'and only once');
  assert.deepEqual(traded(s), [a, b]);
  assert.equal(s.cortex.meta.get(CURSOR_KEY), `2000:${a}`);
  await s.app.stop(); s.cortex.close();
});

test('B-5: positions with the same closed_at are all written, also when the batch boundary falls between them', async () => {
  const s = await make();
  const ids = ['A', 'B', 'C', 'D', 'E'].map(x => openPos(s, `T${x}`));
  ids.forEach(id => closeRaw(s, id, 5000));
  const w = writerFor(s, { batchSize: 2 });
  assert.equal(await w.sync(), 5);
  assert.equal(await w.sync(), 0);
  assert.deepEqual(traded(s), ids);
  await s.app.stop(); s.cortex.close();
});

test('B-5: the cursor migrates from the old position-id key without writing anything twice and without missing a later close', async () => {
  const s = await make();
  const ids = [1, 2, 3, 4, 5].map(i => openPos(s, `S${i}`));
  closeRaw(s, ids[0], 10); closeRaw(s, ids[2], 20); closeRaw(s, ids[3], 30); closeRaw(s, ids[4], 40);   // id 2 is still open
  s.cortex.meta.set(META_KEY, String(ids[4]));                    // the old build had written everything closed up to id 5
  const w = writerFor(s);
  assert.equal(await w.sync(), 0, 'nothing is replayed: the four closed trades were written by the old build');
  assert.equal(s.cortex.meta.get(CURSOR_KEY), `40:${ids[4]}`, 'the new cursor is the close of the old cursor position');
  assert.equal(s.cortex.meta.get(META_KEY), String(ids[4]), 'the old key is kept');
  closeRaw(s, ids[1], 50);                                        // id 2 closes later: the old cursor would never have written it
  assert.equal(await w.sync(), 1);
  assert.deepEqual(traded(s), [ids[1]]);
  await s.app.stop(); s.cortex.close();
});

test('B-5: an old cursor whose position cannot be found stops the writer loudly instead of replaying (a replay would write every trade twice)', async () => {
  const s = await make(), logs = [];
  closeRaw(s, openPos(s, 'AAA'), 10);
  s.cortex.meta.set(META_KEY, '999');
  const w = writerFor(s, { log: l => logs.push(l) });
  assert.equal(await w.sync(), 0);
  assert.equal(traded(s).length, 0, 'no blind replay');
  assert.ok(logs.some(l => /cursor/.test(l)), 'said so');
  assert.equal(s.cortex.meta.get(CURSOR_KEY) ?? null, null);
  w.stop();
  await s.app.stop(); s.cortex.close();
});

test('B-5: both keys absent starts from the beginning; a trade with no benchmark writes its event and nodes but changes no edge', async () => {
  const s = await make(), w = writerFor(s);
  const win = openPos(s, 'WIN'), unk = openPos(s, 'UNK');
  closeRaw(s, win, 100, 0.01); closeRaw(s, unk, 200, null);
  assert.equal(await w.sync(), 2);
  const ev = s.cortex.event.query({ kind: 'trade' }), u = ev.find(e => e.payload.symbol === 'UNK'), wn = ev.find(e => e.payload.symbol === 'WIN');
  assert.equal(u.payload.win, null); assert.equal(u.payload.excessReturn, null);
  assert.equal((s.cortex.neighbors(u.node_id ?? u.nodeId, { types: ['traded'] }) || []).length, 0, 'an unknown result grows no edge');
  assert.equal((s.cortex.neighbors(wn.node_id ?? wn.nodeId, { types: ['traded'] }) || []).length, 1, 'a win still does');
  await s.app.stop(); s.cortex.close();
});
