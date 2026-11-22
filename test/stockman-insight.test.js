'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { createInsight } = require('../src/core/stockman/research/insight');
const { describeStock, describeMarket, createStockmanTools } = require('../src/core/stockman/jarvis/tools');
const { buildReport } = require('../src/core/stockman/jarvis/hourly-report');

// a small real SQLite database with the columns insight.js reads; weekdays only, ending Friday 2026-11-20
function rig() {
  const raw = new DatabaseSync(':memory:');
  raw.exec(`CREATE TABLE bar(symbol TEXT, day TEXT, open REAL, high REAL, low REAL, close REAL, adj_close REAL, volume REAL);
    CREATE TABLE earnings_event(symbol TEXT, report_day TEXT, timing TEXT, kind TEXT, eps REAL, eps_forecast REAL, surprise_pct REAL, fiscal_quarter TEXT);
    CREATE TABLE spread_sample(symbol TEXT, sampled_at INTEGER, status TEXT, spread_bps REAL);
    CREATE TABLE candidate(symbol TEXT, day TEXT, scoring_build TEXT, eligible INTEGER, rank INTEGER, in_basket INTEGER, variants TEXT);
    CREATE TABLE paper_position(id INTEGER PRIMARY KEY, symbol TEXT, status TEXT, scoring_build TEXT, quantity REAL, entry_day TEXT, fill_entry_price REAL, expected_entry_price REAL);`);
  const days = [];
  for (let d = Date.parse('2025-10-01T12:00:00Z'); d <= Date.parse('2026-11-20T12:00:00Z'); d += 86400000) { const w = new Date(d).getUTCDay(); if (w && w !== 6) days.push(new Date(d).toISOString().slice(0, 10)); }
  // UPP rises 0.1% a day and jumps 5% on the last day (a new high); DWN falls 0.1% a day and 5% on the last day (a new low); SPY rises slowly
  const path = { UPP: i => 100 * 1.001 ** i * (i === days.length - 1 ? 1.05 : 1), DWN: i => 100 * 0.999 ** i * (i === days.length - 1 ? 0.95 : 1), SPY: i => 500 * 1.0003 ** i };
  const ins = raw.prepare('INSERT INTO bar VALUES (?,?,?,?,?,?,?,?)');
  for (const [s, f] of Object.entries(path)) days.forEach((day, i) => { const p = f(i); ins.run(s, day, p, p * 1.001, p * 0.999, p, p, 1e6); });
  raw.exec(`INSERT INTO earnings_event VALUES ('UPP','2026-10-30','amc','actual',1.2,1.0,20,'Sep/2026'), ('UPP','2026-07-30','amc','actual',1.0,1.1,-9.1,'Jun/2026'), ('DWN','2026-11-24','bmo','scheduled',NULL,0.5,NULL,NULL);
    INSERT INTO spread_sample VALUES ('UPP',1,'ok',4),('UPP',2,'ok',6),('UPP',3,'failed',NULL);
    INSERT INTO candidate VALUES ('UPP','2026-11-20','rev-v1.0',1,3,1,NULL), ('DWN','2026-11-20','rev-v1.0',1,1,1,NULL), ('UPP','2026-11-20','mom-v1.0',1,NULL,0,'{"mom252":{"rank":1,"inBasket":true}}');
    INSERT INTO paper_position(symbol,status,scoring_build,quantity,entry_day,fill_entry_price) VALUES ('UPP','open','sbx-1',NULL,'2026-11-18',100);`);
  const db = { stmt: s => raw.prepare(s) };
  const data = { bars: { lastBarDay: () => raw.prepare('SELECT MAX(day) d FROM bar').get().d }, universe: { membersAsOf: () => ({ sp500: { symbols: ['UPP', 'DWN'] }, ndx100: { symbols: ['UPP'] } }) } };
  const research = { latest: () => ({ latest: { day: '2026-11-20', picks: [{ symbol: 'UPP', rank: 1, growth: 0.3, margin: 0.1 }] } }) };
  let t = 0;
  return { raw, i: createInsight({ data, getDb: () => db, research, now: () => t }), tick: ms => { t += ms; } };
}

test('stock: returns, trend, range, earnings, spread, shadow ranks (momentum from its variant), research and the paper holding', () => {
  const { i } = rig();
  const s = i.api.stock({ symbol: ' upp ' });
  assert.equal(s.found, true); assert.equal(s.symbol, 'UPP'); assert.equal(s.day, '2026-11-20');
  assert.ok(Math.abs(s.ret.d1 - (1.001 * 1.05 - 1)) < 1e-4, 'day return includes the jump');
  assert.ok(s.ret.y1 > 0.3 && s.spy.y1 > 0 && s.spy.y1 < s.ret.y1);
  assert.ok(s.vsAvg200 > 0 && s.vsAvg50 > 0 && s.offHigh <= 0);
  assert.deepEqual(s.indexes, ['S&P 500', 'Nasdaq 100']);
  assert.equal(s.earnings.last.day, '2026-10-30'); assert.equal(s.earnings.next, null); assert.deepEqual(s.earnings.beatRate, { beats: 1, of: 2 });
  assert.equal(s.spreadBps, 5);
  assert.deepEqual(s.shadow.map(x => [x.build, x.rank, x.inBasket]), [['mom-v1.0', 1, true], ['rev-v1.0', 3, true]]);
  assert.equal(s.research.pick.rank, 1);
  assert.equal(s.held.entryDay, '2026-11-18'); assert.ok(s.held.pnl > 0);
  const d = i.api.stock({ symbol: 'DWN' });
  assert.equal(d.earnings.next.day, '2026-11-24'); assert.equal(d.held, null); assert.equal(d.research.pick, null);
  const text = describeStock(s);
  assert.match(text, /^UPP \(S&P 500, Nasdaq 100\): closed at USD \d+\.\d\d on 2026-11-20\./);
  assert.match(text, /beat the estimate in 1 of the last 2 reports/); assert.match(text, /momentum rank 1 of/); assert.match(text, /Research agent: number 1 of 1/);
  assert.match(text, /paper sandbox holds it since 2026-11-18/); assert.match(text, /not advice\.$/);
  assert.match(describeStock(d), /next report 2026-11-24 \(bmo\)/);
});

test('stock: a malformed symbol is refused before any query; an unknown symbol says so', () => {
  const { i } = rig();
  assert.deepEqual(i.api.stock({ symbol: "x'; DROP TABLE bar" }), { found: false, symbol: "X'; DROP TABLE BAR", reason: 'not a ticker symbol' });
  const u = i.api.stock({ symbol: 'NOPE' });
  assert.equal(u.found, false); assert.match(describeStock(u), /^StockMan has no data for NOPE: no stored prices/);
});

test('market: breadth, new highs and lows, movers, SPY and earnings soon; cached for the same bar day', () => {
  const { i, raw, tick } = rig();
  const m = i.api.market();
  assert.equal(m.day, '2026-11-20'); assert.equal(m.members, 2); assert.equal(m.counted, 2);
  assert.equal(m.up, 1); assert.equal(m.down, 1); assert.equal(m.above200, 0.5); assert.equal(m.newHighs, 1); assert.equal(m.newLows, 1);
  assert.deepEqual(m.gainers.map(x => x.symbol), ['UPP', 'DWN']); assert.equal(m.losers[0].symbol, 'DWN');
  assert.ok(m.spy.ret.d1 > 0); assert.deepEqual(m.earningsSoon.symbols, ['DWN']); assert.equal(m.earningsSoon.until, '2026-11-30');
  raw.exec("DELETE FROM bar WHERE symbol = 'UPP'");
  tick(60000); assert.equal(i.api.market().counted, 2, 'same day within 30 minutes: cached');
  tick(31 * 60000); assert.equal(i.api.market().counted, 1, 'recomputed after 30 minutes');
  assert.match(describeMarket(m), /^Market on 2026-11-20 \(2 of 2 S&P 500 and Nasdaq 100 stocks\): 1 up, 1 down, 0 flat/);
  assert.match(describeMarket(m), /50% above their 200-day; 1 new 52-week high, 1 new low/);
  assert.equal(describeMarket(null), 'StockMan has no stored prices yet, so there is no market picture.');
});

test('tools: stockman_stock and stockman_market ask the engine with the right op and survive a failure', async () => {
  const calls = [];
  const stockman = { health: () => ({}), request: async (op, args) => { calls.push([op, args]); if (op === 'market') throw new Error('the engine is still starting'); return { found: false, symbol: args.symbol, reason: 'x' }; } };
  const tools = Object.fromEntries(createStockmanTools({ stockman }).map(t => [t.name, t]));
  assert.match(await tools.stockman_stock.run({ symbol: 'aapl' }), /no data for aapl/);
  assert.equal(await tools.stockman_market.run({}), 'The market summary could not be read: the engine is still starting.');
  assert.deepEqual(calls, [['stock', { symbol: 'aapl' }], ['market', undefined]]);
  assert.match(await createStockmanTools({ stockman: { health: () => ({}) } })[2].run({ symbol: 'A' }), /not running as its own process/);
});

test('hourly report: a breadth line and the coming earnings when the engine sends a market picture; none without it', () => {
  const { i } = rig();
  const state = { market: i.api.market() };
  const text = buildReport({ state, proc: { state: 'running', restarts: 0 }, now: Date.parse('2026-11-22T06:00:00Z') }).text;
  assert.match(text, /\*\*📊 Breadth\*\* \(Nov 20\) · 1 up \/ 1 down · 50% above 200-day · 1 new high, 1 new low · SPY [+-]\d+\.\d% from its high/);
  assert.match(text, /earnings next 5 sessions: DWN/);
  assert.doesNotMatch(buildReport({ state: { market: { error: 'x' } }, proc: { state: 'running' }, now: Date.parse('2026-11-22T06:00:00Z') }).text, /Breadth/);
});
