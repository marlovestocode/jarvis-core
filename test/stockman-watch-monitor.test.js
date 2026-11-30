'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createStockmanWatchMonitor } = require('../src/core/proactive/monitors/stockman-watch');
const { DEFAULT_MONITORS } = require('../src/core/proactive/monitor-config');

const DAY = '2026-11-19', MIN = 60000;
const targets = Array.from({ length: 15 }, (_, i) => ({ symbol: `S${i}` }));
const plan = over => ({ scheduled: true, dryRun: false, entryDay: DAY, targets, refused: [], ...over });
function rig(info) {
  const cur = { v: info };
  const mon = createStockmanWatchMonitor({ getInfo: async () => cur.v });
  const st = {}; let t = 1e9;
  const run = async patch => { if (patch) cur.v = { ...cur.v, ...patch }; t += 2 * MIN; return mon.check({}, {}, st, t); };
  return { mon, run };
}
const running = { state: 'running' }, down = { state: 'crashed' };

test('stockmanWatch: on by default and gated by its own switch', () => {
  assert.deepEqual(DEFAULT_MONITORS.stockmanWatch, { enabled: true });
  const mon = createStockmanWatchMonitor({ getInfo: async () => null });
  assert.equal(mon.enabled({ stockmanWatch: { enabled: true } }), true);
  assert.equal(mon.enabled({ stockmanWatch: { enabled: false } }), false);
  assert.throws(() => createStockmanWatchMonitor({}), /getInfo/);
});

test('stockmanWatch: silent when the sandbox is off, on a non-trading day, or while everything is fine before the open', async () => {
  assert.equal(await rig(null).run(), null);
  assert.equal(await rig({ engine: running, sandbox: null, clock: { day: DAY, minSinceOpen: 60, minSinceClose: -300 } }).run(), null);
  assert.equal(await rig({ engine: running, sandbox: { lastPlan: plan() }, clock: null }).run(), null);
  assert.equal(await rig({ engine: running, sandbox: { lastPlan: plan() }, clock: { day: DAY, minSinceOpen: -30, minSinceClose: -420 } }).run(), null);
});

test('stockmanWatch: before the open it warns once if the engine is down or the kill switch is on', async () => {
  const clock = { day: DAY, minSinceOpen: -30, minSinceClose: -420 };
  const r = rig({ engine: down, sandbox: { lastPlan: plan() }, clock });
  const a = await r.run();
  assert.match(a.text, /engine is not running 30 minutes before the open.*15 planned/);
  assert.equal(await r.run(), null, 'told once a day');
  const k = rig({ engine: running, sandbox: { killed: { reason: 'x' }, lastPlan: plan() }, clock });
  assert.match((await k.run()).text, /kill switch is on.*15 planned/);
  assert.equal(await rig({ engine: down, sandbox: { lastPlan: plan() }, clock: { day: DAY, minSinceOpen: -200, minSinceClose: -590 } }).run(), null, 'not before the pre-open hour');
  assert.equal(await rig({ engine: down, sandbox: { lastPlan: plan({ dryRun: true }) }, clock }).run(), null, 'a dry run sends nothing, so nothing to warn about');
});

test('stockmanWatch: after the order window it reports sent, partly failed, not sent, or no plan, once', async () => {
  const clock = { day: DAY, minSinceOpen: 45, minSinceClose: -345 };
  const ok = rig({ engine: running, sandbox: { lastPlan: plan({ executedAt: 1, executed: { sent: 15, failed: 0 } }) }, clock });
  assert.equal((await ok.run()).text, 'StockMan: 15 of 15 planned paper orders went out today.');
  assert.equal(await ok.run(), null);
  const part = rig({ engine: running, sandbox: { lastPlan: plan({ executedAt: 1, executed: { sent: 12, failed: 2 }, refused: [{}] }) }, clock });
  assert.equal((await part.run()).text, 'StockMan: 12 of 15 planned paper orders went out today, 2 failed, 1 were refused by the limits.');
  const none = rig({ engine: running, sandbox: { lastPlan: plan() }, clock });
  assert.equal((await none.run()).text, "StockMan: none of today's 15 planned paper orders went out.");
  assert.match((await rig({ engine: down, sandbox: { lastPlan: plan() }, clock }).run()).text, /engine is not running during the session/, 'a dead engine is reported first');
  const noplan = rig({ engine: running, sandbox: { lastPlan: plan({ entryDay: '2026-11-18' }) }, clock });
  assert.match((await noplan.run()).text, /no plan for today/);
  const killed = rig({ engine: running, sandbox: { killed: { reason: 'x' }, lastPlan: plan() }, clock });
  assert.match((await killed.run()).text, /kill switch is on, so none/);
  assert.equal(await rig({ engine: running, sandbox: { lastPlan: plan() }, clock: { day: DAY, minSinceOpen: 20, minSinceClose: -370 } }).run(), null, 'still inside the order window');
});

test('stockmanWatch: one line after the close with the day against SPY; a new day tells again', async () => {
  const hist = [{ day: '2026-11-18', equity: 100000, spy: 700 }, { day: DAY, equity: 100500, spy: 707 }];
  const r = rig({ engine: running, sandbox: { lastPlan: plan({ entryDay: '2026-11-20' }), equityHistory: hist }, clock: { day: DAY, minSinceOpen: 400, minSinceClose: 30 } });
  assert.equal((await r.run()).text, 'StockMan paper account closed at USD 100,500: +0.50% today, SPY +1.00%.');
  assert.equal(await r.run(), null);
  const next = await r.run({ clock: { day: '2026-11-20', minSinceOpen: 400, minSinceClose: 30 }, sandbox: { equityHistory: [{ day: DAY, equity: 100500, spy: 707 }, { day: '2026-11-20', equity: 100000, spy: 707 }] } });
  assert.match(next.text, /closed at USD 100,000: -0\.50% today, SPY \+0\.00%/);
  assert.equal(await rig({ engine: running, sandbox: { equityHistory: hist }, clock: { day: DAY, minSinceOpen: 400, minSinceClose: 5 } }).run(), null, 'not until 20 minutes after the close');
});

test('stockmanWatch: tells once after the close when the stale-data halt stopped tonight\'s plan', async () => {
  const hd = { day: DAY, fresh: 300, total: 500 };
  const r = rig({ engine: running, sandbox: { lastPlan: plan({ entryDay: DAY }), dataHalt: hd }, clock: { day: DAY, minSinceOpen: 400, minSinceClose: 50 } });
  assert.equal((await r.run()).text, "StockMan: only 300 of 500 stocks have today's prices, so no plan was made for tomorrow and no paper orders will go out unless the data catches up tonight.");
  assert.equal(await r.run(), null);
  assert.equal(await rig({ engine: running, sandbox: { dataHalt: { day: '2026-11-18', fresh: 1, total: 2 } }, clock: { day: DAY, minSinceOpen: 400, minSinceClose: 50 } }).run(), null, 'an old halt is not repeated');
});

test('stockmanWatch: failures and the daily summary are marked for the phone; a normal "all sent" line stays on the PC', async () => {
  const open = { day: DAY, minSinceOpen: 45, minSinceClose: -345 };
  const sent = (x, refused = []) => ({ engine: running, sandbox: { lastPlan: plan({ executedAt: 1, executed: x, refused }) }, clock: open });
  assert.equal((await rig(sent({ sent: 15, failed: 0 })).run()).remote, undefined);
  assert.equal((await rig(sent({ sent: 13, failed: 2 })).run()).remote, true);
  assert.equal((await rig({ engine: running, sandbox: { lastPlan: plan() }, clock: open }).run()).remote, true, 'none went out');
  assert.equal((await rig({ engine: down, sandbox: { lastPlan: plan() }, clock: { day: DAY, minSinceOpen: 5, minSinceClose: -385 } }).run()).remote, true, 'engine down during the session');
  assert.match((await rig({ engine: down, sandbox: { lastPlan: plan() }, clock: { day: DAY, minSinceOpen: 5, minSinceClose: -385 } }).run()).text, /engine is not running during the session \(crashed\)/);
  const hist = [{ day: '2026-11-18', equity: 100000, spy: 700 }, { day: DAY, equity: 100500, spy: 707 }];
  assert.equal((await rig({ engine: running, sandbox: { lastPlan: plan({ entryDay: '2026-11-20' }), equityHistory: hist }, clock: { day: DAY, minSinceOpen: 400, minSinceClose: 30 } }).run()).remote, true, 'the daily summary');
});

test('stockmanWatch: a plan with no orders and nothing held is reported to the phone, not counted as "0 of 15 sent"', async () => {
  const idle = plan({ orders: [], holdings: 0, rebalance: false, executedAt: 1, executed: { sent: 0, failed: 0 } });
  const a = await rig({ engine: running, sandbox: { lastPlan: idle }, clock: { day: DAY, minSinceOpen: 45, minSinceClose: -345 } }).run();
  assert.match(a.text, /holds nothing and planned no orders for today/); assert.equal(a.remote, true);
  const held = plan({ orders: [], holdings: 4, executedAt: 1, executed: { sent: 0, failed: 0 } });
  assert.match((await rig({ engine: running, sandbox: { lastPlan: held }, clock: { day: DAY, minSinceOpen: 45, minSinceClose: -345 } }).run()).text, /0 of 0 planned paper orders went out/);
});

test('stockmanWatch: checks at most once a minute', async () => {
  const mon = createStockmanWatchMonitor({ getInfo: async () => ({ engine: down, sandbox: { lastPlan: plan({ entryDay: 'x' }) }, clock: { day: DAY, minSinceOpen: -10, minSinceClose: -400 } }) });
  const st = {};
  assert.equal(await mon.check({}, {}, st, 5e8), null);
  st.nextAt = 5e8 + 60000;
  assert.equal(await mon.check({}, {}, st, 5e8 + 1000), null);
});

test('B-1: stockmanWatch: a missed entry window with exits sent late is told as that, not as "none went out"', async () => {
  const clock = { day: DAY, minSinceOpen: 60, minSinceClose: -300 };
  const orders = [{ leg: 'exit' }, { leg: 'exit' }, { leg: 'entry' }, { leg: 'entry' }, { leg: 'entry' }];
  const r = rig({ engine: running, sandbox: { lastPlan: plan({ orders, lateExitsAt: 1, lateExits: { sent: 2, failed: 0 } }) }, clock });
  assert.equal((await r.run()).text, 'StockMan: the entry window was missed: 2 planned exit orders went out late, none of the 3 entries.');
  assert.equal(await r.run(), null, 'once');
});
