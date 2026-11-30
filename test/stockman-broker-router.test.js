// The broker router (CL-0068): sends the paper opener's basket to the Alpaca PAPER account as market orders in the first minutes after the open,
// sells the exact quantity bought before the close of the exit day, writes the fills back into the ledger as broker-paper and closes the position.
// Fake Alpaca adapter, synthetic bars, no network.
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const { createStockman } = require('../src/core/stockman/app');
const { createMockProvider } = require('../src/core/stockman/stocks/mock');
const { createBars } = require('../src/core/stockman/features/bars');
const { createLearningLayer } = require('../src/core/stockman/learning');
const { createTradingLayer } = require('../src/core/stockman/trading');
const { createBrokerRouter } = require('../src/core/stockman/trading/broker-router');
const { PolicyError } = require('../src/core/stockman/errors');
const { clock, putBars, walk, tradingDays } = require('./helpers/stockman-learning');

const DAYS = tradingDays('2026-07-01', '2026-12-10');
const D = '2026-11-16', EXIT = '2026-11-23';
const MEMBERS = Array.from({ length: 24 }, (_, i) => `M${String(i).padStart(2, '0')}`);
const PRICE = new Map([...MEMBERS, 'SPY'].map(s => [s, walk(s, s === 'SPY' ? 400 : 60 + (s.charCodeAt(2) % 7) * 10, 0.012)]));

async function make({ enabled = true, late = false, logs = null, wrapAlpaca = null, paused = null } = {}) {
  const shadowNow = clock(late ? '2026-11-18T22:00:00Z' : '2026-11-16T22:00:00Z');
  const app = createStockman({ env: {}, dataDir: os.tmpdir(), dbFile: ':memory:', log: logs ? l => logs.push(l) : () => {}, provider: createMockProvider({ bars: {}, ranges: ['1mo'], intervals: ['1d'], now: shadowNow }), now: shadowNow, sleep: async () => {} });
  const bars = createBars({ now: shadowNow, sleep: async () => {} });
  const data = { bars: bars.api, universe: { membersAsOf: () => ({ sp500: { snapshotAsOf: '2026-10-01', kind: 'history', symbols: [...MEMBERS] }, ndx100: null }) },
    runs: { getRun: day => ({ run_id: `run-${day}`, trade_day: day, state: 'ingested' }) }, earnings: { flags: () => ({ earnings_in_window: false, earnings_possible: false, earnings_data: 'confirmed' }) } };
  const learning = createLearningLayer({ data, now: shadowNow, autoRun: false, options: { shadow: { momentum: false } } });
  const trading = createTradingLayer({ data: { ...data, ...learning.api }, now: shadowNow, options: { paper: { enabled: false, autoRun: false } } });
  const orders = [], filled = new Map(), sent = [];
  let policyDown = false;
  const broker = { list: [], fail: false, calls: 0 };
  const alpaca = {
    options: { maxNotionalUsd: 1000 },
    async placeOrder(a) {
      if (policyDown) throw new PolicyError('alpaca: broker lookups are off');
      const cid = `sm-${a.positionId}-${a.leg}${a.attempt > 1 ? `-r${a.attempt}` : ''}`;
      const dup = orders.find(o => o.clientOrderId === cid);
      sent.push({ ...a, cid, dup: Boolean(dup) });
      if (dup) return { ...dup, duplicate: true };
      const o = { id: `ord-${cid}`, clientOrderId: cid, symbol: a.symbol, side: a.leg === 'entry' ? 'buy' : 'sell', status: 'new', filledQty: null, filledAvgPrice: null, filledAt: null };
      orders.push(o);
      return { ...o, duplicate: false };
    },
    async positions() { broker.calls++; if (broker.fail) throw new Error('positions down'); return broker.list; },
    async listOrders() { return orders.map(o => (filled.has(o.clientOrderId) ? { ...o, status: 'filled', ...filled.get(o.clientOrderId) } : o)); },
  };
  let t = Date.parse('2026-11-17T12:00:00Z');   // 07:00 New York on the entry day
  const router = createBrokerRouter({ ledger: trading.api.ledger, shadow: learning.api.shadow, scoring: learning.api.scoring, alpaca: wrapAlpaca ? wrapAlpaca(alpaca) : alpaca, now: () => t, opts: { enabled, autoRun: false, capitalUsd: 20000, ...(paused ? { paused } : {}) } });
  app.use(bars.feature);
  for (const f of [...learning.features, ...trading.features, router.feature]) app.use(f);
  await app.start();
  for (const s of [...MEMBERS, 'SPY']) putBars(app, s, DAYS.filter(d => d <= EXIT), { price: PRICE.get(s) });
  return { app, router: router.api, ledger: trading.api.ledger, shadow: learning.api.shadow, orders, sent, filled, at: iso => { t = Date.parse(iso); }, broker, down: v => { policyDown = v; }, list: () => trading.api.ledger.list({ source: 'broker-paper', limit: 1000 }) };
}
const fill = (X, p, leg, price, qty, iso) => X.filled.set(`sm-${p.id}-${leg}`, { filledAvgPrice: price, filledQty: qty, filledAt: iso });

test('router: off unless the router option is on; nothing is sent', async () => {
  const X = await make({ enabled: false });
  X.shadow.logDay(D);
  X.at('2026-11-17T14:35:00Z');
  assert.deepEqual(await X.router.step(), { status: 'off' });
  assert.equal(X.sent.length, 0);
  assert.match(X.app.health().dataQuality['broker-router'].summary, /OFF/);
  await X.app.stop();
});

test('router: orders go out only in the first half hour after the open, once each, sized capital / 5 / basket; a restart sends nothing twice', async () => {
  const X = await make();
  assert.equal(X.shadow.logDay(D).late, false);
  X.at('2026-11-17T12:00:00Z');                                     // 07:00 New York: before the open
  let r = await X.router.step();
  assert.equal(r.enter, undefined); assert.equal(X.sent.length, 0);
  X.at('2026-11-17T14:35:00Z');                                     // 09:35
  r = await X.router.step();
  assert.deepEqual([r.enter.candidates, r.enter.opened, r.enter.sent, r.enter.failed], [20, 20, 20, 0]);
  assert.equal(X.sent.length, 20);
  assert.ok(X.sent.every(s => s.leg === 'entry' && s.timeInForce === 'day' && s.notionalUsd === 200), 'USD 20,000 / 5 sleeves / 20 names = 200 each');
  assert.equal(new Set(X.sent.map(s => s.cid)).size, 20);
  const ps = X.list();
  assert.equal(ps.length, 20);
  assert.ok(ps.every(p => p.source === 'broker-paper' && /order=ord-sm-/.test(p.note) && /candidate=/.test(p.note) && p.status === 'open'));
  await X.router.step();                                            // the same minute again, as after a restart
  assert.equal(X.sent.length, 20, 'no second order for any position'); assert.equal(X.list().length, 20);
  X.at('2026-11-17T15:10:00Z');                                     // 10:10: past the window
  await X.router.step();
  assert.equal(X.sent.length, 20);
  await X.app.stop();
});

test('router: a day logged after its entry session is never traded, and a policy refusal stops the step', async () => {
  const L = await make({ late: true });
  assert.equal(L.shadow.logDay(D).late, true);
  L.at('2026-11-17T14:35:00Z');
  const r = await L.router.step();
  assert.equal(r.enter.candidates, 0); assert.equal(L.sent.length, 0); assert.equal(L.list().length, 0);
  await L.app.stop();
  const X = await make();
  X.shadow.logDay(D); X.down(true);
  X.at('2026-11-17T14:35:00Z');
  const s = await X.router.step();
  assert.equal(s.status, 'refused'); assert.match(s.note, /broker lookups are off/);
  assert.equal(X.sent.length, 0);
  await X.app.stop();
});

test('router: fills reach the ledger as broker-paper; before the close of the exit day the exact bought quantity is sold; with both fills the position closes with no extra cost', async () => {
  const X = await make();
  X.shadow.logDay(D);
  X.at('2026-11-17T14:35:00Z'); await X.router.step();
  for (const p of X.list()) fill(X, p, 'entry', 100, 2.5, '2026-11-17T14:31:00Z');
  await X.router.step();
  let ps = X.list();
  assert.ok(ps.every(p => p.fill_entry_price === 100 && p.status === 'open'));
  assert.equal(X.sent.filter(s => s.leg === 'exit').length, 0, 'no exit order on the entry day');
  X.at('2026-11-23T20:40:00Z');                                     // 15:40 on the exit day: not yet in the sell window (opens at 15:45)
  await X.router.step();
  assert.equal(X.sent.filter(s => s.leg === 'exit').length, 0);
  X.at('2026-11-23T20:50:00Z');                                     // 15:50
  const r = await X.router.step();
  assert.deepEqual([r.exit.due, r.exit.sent], [20, 20]);
  const exits = X.sent.filter(s => s.leg === 'exit');
  assert.ok(exits.every(s => s.qty === 2.5 && s.timeInForce === 'day'), 'sells exactly the quantity bought');
  await X.router.step();
  assert.equal(X.sent.filter(s => s.leg === 'exit').length, 20, 'once');
  for (const p of X.list()) fill(X, p, 'exit', 102, 2.5, '2026-11-23T20:55:00Z');
  const done = await X.router.step();
  assert.equal(done.closed, 20);
  ps = X.list();
  assert.ok(ps.every(p => p.status === 'closed' && p.cost_bps === 0 && Math.abs(p.gross_return - 0.02) < 1e-9 && Math.abs(p.net_return - 0.02) < 1e-9 && typeof p.benchmark_return === 'number'));
  assert.match(X.router.health().summary, /0 open, 20 closed/);
  await X.app.stop();
});

test('router: a filled order with no ledger position (the old test trade) is reported once, not on every reconcile', async () => {
  const logs = [];
  const X = await make({ logs });
  X.orders.push({ id: 'ord-orphan', clientOrderId: 'sm-993660-entry', symbol: 'AAPL', side: 'buy', status: 'new', filledQty: null, filledAvgPrice: null, filledAt: null });
  X.filled.set('sm-993660-entry', { filledAvgPrice: 200, filledQty: 0.005, filledAt: '2026-11-17T14:31:00Z' });
  X.at('2026-11-17T14:35:00Z');
  for (let i = 0; i < 4; i++) await X.router.step();
  assert.equal(logs.filter(l => /fill not stored/.test(l) && /no position 993660/.test(l)).length, 1);
  await X.app.stop();
});

test('router: an exit that was missed goes out in the first half hour of a later session, marked late-exit', async () => {
  const X = await make();
  X.shadow.logDay(D);
  X.at('2026-11-17T14:35:00Z'); await X.router.step();
  for (const p of X.list()) fill(X, p, 'entry', 100, 1, '2026-11-17T14:31:00Z');
  await X.router.step();
  X.at('2026-11-24T14:40:00Z');                                     // 09:40 the session after the exit day; jarvis was off at 15:50
  const r = await X.router.step();
  assert.equal(r.exit.sent, 20);
  assert.ok(X.list().every(p => /exit=ord-sm-\d+-exit late-exit/.test(p.note)));
  await X.app.stop();
});

// B5 (audit 2026-11-30): with more than 100 orders in the 9-day window the old single request (limit 100, oldest first) never reached today's orders
test('router B5: with 150 older filled orders in the window, the fill of the NEWEST order still reaches the ledger', async () => {
  const { createAlpaca } = require('../src/core/stockman/trading/alpaca');
  const { createPolicy } = require('../src/core/net/policy');
  const { createAlpacaHttp } = require('../src/core/stockman/trading/alpaca');
  let server = null;
  // the real adapter over a fake Alpaca that holds 150 old orders and then the router's own, and answers by after and limit like the documented API
  const wrap = base => {
    const fetch = async url => {
      const u = new URL(url), after = u.searchParams.get('after'), limit = Number(u.searchParams.get('limit'));
      const rows = (await server(base)).filter(o => !after || Date.parse(o.submitted_at) > Date.parse(after)).sort((x, y) => Date.parse(x.submitted_at) - Date.parse(y.submitted_at));
      return { status: 200, text: async () => JSON.stringify(rows.slice(0, limit)) };
    };
    const http = createAlpacaHttp({ policy: createPolicy(() => ({ online: { enabled: true, finance: true, broker: true } })), fetch, env: { ALPACA_PAPER_KEY_ID: 'PKTESTKEY123456', ALPACA_PAPER_SECRET_KEY: 'sEcReTsEcReT987654' } });
    return { ...base, listOrders: opts => createAlpaca({ http }).listOrders(opts) };
  };
  const X = await make({ wrapAlpaca: wrap });
  server = async base => {
    const old = Array.from({ length: 150 }, (_, i) => ({ id: `old-${i}`, client_order_id: `old-${i}`, symbol: 'ZZZ', side: 'buy', status: 'filled', filled_qty: '1', filled_avg_price: '10', filled_at: '2026-11-10T15:00:00Z', submitted_at: new Date(Date.parse('2026-11-10T14:00:00Z') + i * 1000).toISOString() }));
    const mine = (await base.listOrders()).map((o, i) => ({ id: o.id, client_order_id: o.clientOrderId, symbol: o.symbol, side: o.side, status: o.status, filled_qty: o.filledQty === null ? null : String(o.filledQty), filled_avg_price: o.filledAvgPrice === null ? null : String(o.filledAvgPrice), filled_at: o.filledAt, submitted_at: new Date(Date.parse('2026-11-17T14:35:00Z') + i * 1000).toISOString() }));
    return [...old, ...mine];
  };
  X.shadow.logDay(D);
  X.at('2026-11-17T14:35:00Z'); await X.router.step();
  const ps = X.list();
  const newest = ps[ps.length - 1];
  assert.ok(newest, 'entries were opened');
  const lastOrder = X.orders[X.orders.length - 1];
  assert.equal(lastOrder.clientOrderId, `sm-${newest.id}-entry`, 'the newest order belongs to the newest position');
  fill(X, newest, 'entry', 100, 2.5, '2026-11-17T14:31:00Z');
  await X.router.step();
  assert.equal(X.list().find(p => p.id === newest.id).fill_entry_price, 100, 'the fill of the newest order was seen and stored');
  await X.app.stop();
});

// ---- B-4 (foundation plan, CL-0148): close only when the benchmark exists ----
async function bothFills(X) {
  X.shadow.logDay(D);
  X.at('2026-11-17T14:35:00Z'); await X.router.step();
  for (const p of X.list()) fill(X, p, 'entry', 100, 2.5, '2026-11-17T14:31:00Z');
  await X.router.step();
  X.at('2026-11-23T20:50:00Z'); await X.router.step();                // the exit orders go out at 15:50
  for (const p of X.list()) fill(X, p, 'exit', 102, 2.5, '2026-11-23T20:52:00Z');
}
const dropSpy = (X, day) => X.app.db.stmt("DELETE FROM bar WHERE symbol = 'SPY' AND day = ?").run(day);

test('B-4: both fills but no SPY bar for the exit day yet: the position stays open; once the bar arrives it closes with a number', async () => {
  const X = await make();
  await bothFills(X);
  dropSpy(X, EXIT);                                                  // the exit fill comes before the close, SPY's bar for that day only after it
  X.at('2026-11-23T20:55:00Z');
  let r = await X.router.step();
  assert.equal(r.closed, 0);
  assert.ok(X.list().every(p => p.status === 'open' && p.fill_exit_price === 102), 'still open, with its exit fill');
  r = await X.router.step();
  assert.equal(r.closed, 0, 'and it tries again on every tick');
  putBars(X.app, 'SPY', [EXIT], { price: PRICE.get('SPY') });         // the day's bar is stored after the close
  r = await X.router.step();
  assert.equal(r.closed, 20);
  assert.ok(X.list().every(p => p.status === 'closed' && typeof p.benchmark_return === 'number' && !/no-benchmark/.test(p.note)));
  await X.app.stop();
});

test('B-4: after 3 sessions without the benchmark bar the position closes with a NULL benchmark and the note says so; 2 sessions are not enough', async () => {
  const X = await make();
  await bothFills(X);
  dropSpy(X, EXIT);
  const only = days => putBars(X.app, 'M00', days, { price: PRICE.get('M00') });   // other stocks' bars keep arriving; SPY's exit bar never does
  only(['2026-11-24', '2026-11-25']);                                // 2 sessions after the exit day (11-26 is Thanksgiving)
  X.at('2026-11-25T22:00:00Z');
  let r = await X.router.step();
  assert.equal(r.closed, 0); assert.ok(X.list().every(p => p.status === 'open'));
  only(['2026-11-27']);                                              // the third session
  X.at('2026-11-27T22:00:00Z');
  r = await X.router.step();
  assert.equal(r.closed, 20);
  assert.ok(X.list().every(p => p.status === 'closed' && p.benchmark_return === null && /no-benchmark/.test(p.note) && /candidate=/.test(p.note)), 'closed with NULL, flagged, and the candidate link is intact');
  await X.app.stop();
});

test('B-4: a position that waits only for the benchmark is not overdue for the self-check (it has its exit fill)', async () => {
  const { CHECKS } = require('../src/core/stockman/selfcheck');
  const X = await make();
  await bothFills(X);
  dropSpy(X, EXIT);
  X.at('2026-11-24T22:00:00Z'); await X.router.step();
  const overdue = CHECKS.find(c => c.id === 'exit_overdue').run(X.app.db, { lastSession: '2026-11-27' });
  assert.equal(overdue.count, 0);
  await X.app.stop();
});

// ---- B-3 (foundation plan, CL-0149): terminal order states ----
const term = (X, cid, status, qty = 0, price = null, iso = null) => X.filled.set(cid, { status, filledQty: qty, filledAvgPrice: price, filledAt: iso });
async function entered(X, only = null) {                              // entries sent, then the entry fills of `only` (a list of positions) or of all
  X.shadow.logDay(D);
  X.at('2026-11-17T14:35:00Z'); await X.router.step();
  for (const p of (only ? only(X.list()) : X.list())) fill(X, p, 'entry', 100, 2.5, '2026-11-17T14:31:00Z');
  await X.router.step();
}
const exitCids = (X, p) => X.sent.filter(s => s.leg === 'exit' && s.positionId === p.id).map(s => s.cid);

test('B-3: a rejected entry leaves NO open ledger row and keeps its candidate link; it is never sold and the step is idempotent', async () => {
  const X = await make();
  X.shadow.logDay(D);
  X.at('2026-11-17T14:35:00Z'); await X.router.step();
  const [p0, p1] = X.list();
  term(X, `sm-${p0.id}-entry`, 'rejected');
  fill(X, p1, 'entry', 100, 2.5, '2026-11-17T14:31:00Z');
  await X.router.step(); await X.router.step();
  const a = X.list().find(p => p.id === p0.id);
  assert.equal(a.status, 'cancelled'); assert.match(a.note, /candidate=/); assert.match(a.note, /cancelled: entry order rejected/);
  assert.equal(X.list().filter(p => p.status === 'open').length, 19, 'only the rejected one left the open set');
  X.at('2026-11-23T20:50:00Z'); await X.router.step();
  assert.deepEqual(exitCids(X, p0), [], 'a cancelled entry has nothing to sell');
  await X.app.stop();
});

test('B-3: an expired exit is re-sent under a NEW client id (sm-<id>-exit-r2), its fill reaches the ledger and the position closes', async () => {
  const X = await make();
  await entered(X, ps => [ps[0]]);
  const p0 = X.list()[0];
  X.at('2026-11-23T20:50:00Z'); await X.router.step();
  assert.deepEqual(exitCids(X, p0), [`sm-${p0.id}-exit`]);
  term(X, `sm-${p0.id}-exit`, 'expired');
  X.at('2026-11-23T20:52:00Z'); const r = await X.router.step();
  assert.deepEqual(exitCids(X, p0), [`sm-${p0.id}-exit`, `sm-${p0.id}-exit-r2`]);
  assert.equal(r.exit.sent, 1);
  const n = X.list()[0].note;
  assert.ok(/exit=ord-sm-\d+-exit-r2/.test(n) && !/exit=ord-sm-\d+-exit\b(?!-)/.test(n.replace(/exit-failed=\d+/g, '')), 'the dead order id is replaced by the new one');
  assert.match(n, /exit-failed=1/); assert.match(n, /candidate=/);
  fill(X, p0, 'exit-r2', 102, 2.5, '2026-11-23T20:54:00Z');
  const done = await X.router.step();
  assert.equal(done.closed, 1);
  const c = X.list()[0];
  assert.equal(c.status, 'closed'); assert.ok(Math.abs(c.gross_return - 0.02) < 1e-9);
  await X.app.stop();
});

test('B-3: a partial entry of 0.4 shares exits 0.4 shares', async () => {
  const X = await make();
  X.shadow.logDay(D);
  X.at('2026-11-17T14:35:00Z'); await X.router.step();
  const p0 = X.list()[0];
  term(X, `sm-${p0.id}-entry`, 'canceled', 0.4, 100, '2026-11-17T14:31:00Z');
  await X.router.step();
  assert.equal(X.list()[0].status, 'open'); assert.equal(X.list()[0].fill_entry_price, 100);
  X.at('2026-11-23T20:50:00Z'); await X.router.step();
  const ex = X.sent.filter(s => s.leg === 'exit');
  assert.equal(ex.length, 1); assert.equal(ex[0].qty, 0.4);
  await X.app.stop();
});

test('B-3: a partly sold position does not close; the remainder goes out as a new attempt, and it closes when the quantities match', async () => {
  const X = await make();
  await entered(X, ps => [ps[0]]);
  const p0 = X.list()[0];
  X.at('2026-11-23T20:50:00Z'); await X.router.step();
  term(X, `sm-${p0.id}-exit`, 'canceled', 1, 102, '2026-11-23T20:51:00Z');   // 1.0 of 2.5 sold, then the order ended
  X.at('2026-11-23T20:52:00Z'); const r = await X.router.step();
  assert.equal(r.closed, 0); assert.equal(X.list()[0].status, 'open');
  const second = X.sent.filter(s => s.leg === 'exit').at(-1);
  assert.equal(second.cid, `sm-${p0.id}-exit-r2`); assert.equal(second.qty, 1.5);
  fill(X, p0, 'exit-r2', 103, 1.5, '2026-11-23T20:54:00Z');
  const done = await X.router.step();
  assert.equal(done.closed, 1);
  const c = X.list()[0];
  assert.equal(c.status, 'closed'); assert.ok(Math.abs(c.fill_exit_price - (102 * 1 + 103 * 1.5) / 2.5) < 1e-9, 'the exit price is the quantity-weighted average');
  await X.app.stop();
});

test('B-3: after 5 failed exit attempts the router stops sending (the self-check shows it)', async () => {
  const X = await make();
  await entered(X, ps => [ps[0]]);
  const p0 = X.list()[0];
  X.at('2026-11-23T20:46:00Z'); await X.router.step();
  for (let k = 1; k <= 6; k++) {
    const cid = k === 1 ? `sm-${p0.id}-exit` : `sm-${p0.id}-exit-r${k}`;
    if (X.sent.some(s => s.cid === cid)) term(X, cid, 'rejected');
    X.at(`2026-11-23T20:${46 + k}:00Z`); await X.router.step();
  }
  assert.equal(exitCids(X, p0).length, 5);
  assert.match(X.list()[0].note, /exit-failed=5/);
  await X.app.stop();
});

test('B-3: a fill delivered again after its position closed raises no error and no warning', async () => {
  const logs = [];
  const X = await make({ logs });
  await entered(X);
  X.at('2026-11-23T20:50:00Z'); await X.router.step();
  for (const p of X.list()) fill(X, p, 'exit', 102, 2.5, '2026-11-23T20:52:00Z');
  const done = await X.router.step();
  assert.equal(done.closed, 20);
  await X.router.step(); await X.router.step();                       // every tick re-delivers the old fills of the closed positions
  assert.ok(!logs.some(l => /fill not stored/.test(JSON.stringify(l))), 'no "fill not stored" warning');
  await X.app.stop();
});

// ---- B-1 (foundation plan, CL-0150): late exits at any time in the session ----
test('B-1: a position past its exit day is sold at any time from the first minute after the open; on its exit day only in the last 15 to 2 minutes; the note says how late', async () => {
  const X = await make();
  await entered(X, ps => [ps[0], ps[1]]);
  const exits = () => X.sent.filter(s => s.leg === 'exit');
  X.at('2026-11-23T16:00:00Z');                                       // 11:00 New York ON the exit day: not in the 15-to-2 window
  await X.router.step();
  assert.equal(exits().length, 0, 'the rule is exit at the 5th close, so nothing goes out at 11:00');
  X.at('2026-11-24T14:30:30Z');                                       // 09:30:30 the day after: not yet (from minute 1)
  await X.router.step();
  assert.equal(exits().length, 0);
  X.at('2026-11-24T16:00:00Z');                                       // 11:00 New York the day AFTER the exit day: jarvis "starts" now
  const r = await X.router.step();
  assert.equal(r.exit.sent, 2); assert.equal(exits().length, 2);
  assert.ok(X.list().filter(p => /exit=/.test(p.note)).every(p => /late-exit=1/.test(p.note) && /candidate=/.test(p.note)), 'flagged late by 1 session; the plain word late-exit still matches');
  await X.router.step();
  assert.equal(exits().length, 2, 'once');
  await X.app.stop();
});

test('B-1: a position two sessions late says so, and a late exit still stops 2 minutes before the close', async () => {
  const X = await make();
  await entered(X, ps => [ps[0]]);
  X.at('2026-11-25T20:59:00Z');                                       // 15:59 New York, two sessions after the exit day (11-26 is closed): too close to the bell
  await X.router.step();
  assert.equal(X.sent.filter(s => s.leg === 'exit').length, 0);
  X.at('2026-11-25T19:00:00Z');                                       // 14:00
  await X.router.step();
  assert.equal(X.sent.filter(s => s.leg === 'exit').length, 1);
  assert.match(X.list()[0].note, /late-exit=2/);
  await X.app.stop();
});

// ---- B-7 (foundation plan, CL-0151): one pause switch ----
test('B-7: a paused router reconciles and closes but sends nothing; when the pause ends it sends again', async () => {
  let paused = true;
  const X = await make({ paused: () => paused });
  X.shadow.logDay(D);
  X.at('2026-11-17T14:35:00Z');
  let r = await X.router.step();
  assert.equal(r.status, 'paused'); assert.equal(r.paused, true); assert.ok(r.reconcile, 'it still looks at the broker');
  assert.equal(r.enter, undefined); assert.equal(X.sent.length, 0); assert.equal(X.list().length, 0, 'no ledger row for an order that was not sent');
  assert.equal(X.router.status().paused, true);
  paused = false;
  r = await X.router.step();
  assert.equal(r.enter.sent, 20); assert.equal(X.sent.length, 20); assert.notEqual(r.status, 'paused');
  for (const p of X.list()) fill(X, p, 'entry', 100, 2.5, '2026-11-17T14:31:00Z');
  await X.router.step();
  X.at('2026-11-23T20:50:00Z'); await X.router.step();
  assert.equal(X.sent.filter(s => s.leg === 'exit').length, 20);
  paused = true;                                                      // paused after the exit orders went out: what happened is still recorded and closed
  for (const p of X.list()) fill(X, p, 'exit', 102, 2.5, '2026-11-23T20:52:00Z');
  r = await X.router.step();
  assert.equal(r.closed, 20); assert.equal(r.status, 'paused');
  await X.app.stop();
});

test('B-7: the pause is read before EVERY order: a pause that arrives after the 3rd entry order stops the 4th, and no ledger row is opened for it', async () => {
  let paused = false;
  const X = await make({ paused: () => paused, wrapAlpaca: a => ({ ...a, async placeOrder(x) { const o = await a.placeOrder(x); if (X_sent() === 3) paused = true; return o; } }) });
  const X_sent = () => X.sent.length;
  X.shadow.logDay(D);
  X.at('2026-11-17T14:35:00Z');
  const r = await X.router.step();
  assert.equal(r.enter.sent, 3); assert.equal(r.enter.paused, true); assert.equal(X.sent.length, 3); assert.equal(X.list().length, 3);
  await X.app.stop();
});

// ---- B-8 (foundation plan, CL-0152): the daily compare with the broker (report only) ----
const AFTER_CLOSE_1 = '2026-11-17T21:30:00Z';                         // 16:30 New York on the entry day: 30 minutes after the close
const heldAtBroker = (X, skip = []) => X.list().filter(p => !skip.includes(p.symbol)).map(p => ({ symbol: p.symbol, qty: 2.5, marketValue: 250, avgEntry: 100 }));

test('B-8: after the close the router compares the broker\'s positions with the ledger once a day: equal gives no difference', async () => {
  const X = await make();
  await entered(X);
  X.broker.list = heldAtBroker(X);
  X.at('2026-11-17T21:10:00Z'); await X.router.step();                // 16:10: not yet (20 minutes after the close)
  assert.equal(X.broker.calls, 0); assert.equal(X.router.status().brokerCompare, null);
  X.at(AFTER_CLOSE_1);
  const r = await X.router.step();
  assert.equal(X.broker.calls, 1); assert.equal(r.compare.diffs, 0);
  const c = X.router.status().brokerCompare;
  assert.equal(c.day, '2026-11-17'); assert.deepEqual(c.diffs, []); assert.deepEqual(c.brokerOnly, []); assert.ok(c.at > 0);
  await X.router.step();
  assert.equal(X.broker.calls, 1, 'once per trading day');
  assert.equal(X.sent.length, 20, 'it placed no order');
  await X.app.stop();
});

test('B-8: a ledger position the broker does not hold, or holds in another quantity, is a difference; a symbol only the broker holds is listed, not a difference', async () => {
  const X = await make();
  await entered(X);
  const [a, b] = X.list();
  X.broker.list = [...heldAtBroker(X, [a.symbol, b.symbol]), { symbol: b.symbol, qty: 1.5, marketValue: 150, avgEntry: 100 }, { symbol: 'OLDONE', qty: 10, marketValue: 1000, avgEntry: 90 }];
  X.at(AFTER_CLOSE_1); await X.router.step();
  const c = X.router.status().brokerCompare;
  assert.deepEqual(c.diffs.map(d => [d.symbol, d.ledgerQty, d.brokerQty]).sort(), [[a.symbol, 2.5, 0], [b.symbol, 2.5, 1.5]].sort());
  assert.deepEqual(c.brokerOnly, [{ symbol: 'OLDONE', qty: 10 }]);
  assert.equal(X.list().every(p => p.status === 'open'), true, 'the ledger was not edited');
  await X.app.stop();
});

test('B-8: a failing positions() call keeps the previous result and records the error; the next tick tries again', async () => {
  const X = await make();
  await entered(X);
  X.broker.list = heldAtBroker(X);
  X.at(AFTER_CLOSE_1); await X.router.step();
  X.broker.fail = true;
  X.at('2026-11-18T21:30:00Z'); await X.router.step();
  const c = X.router.status().brokerCompare;
  assert.equal(c.day, '2026-11-17', 'the previous result is kept'); assert.match(c.error, /positions down/);
  X.broker.fail = false;
  X.at('2026-11-18T21:35:00Z'); await X.router.step();
  const d = X.router.status().brokerCompare;
  assert.equal(d.day, '2026-11-18'); assert.equal(d.error, undefined);
  await X.app.stop();
});
