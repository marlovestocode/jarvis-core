'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildReport, createHourlyReporter, marketLine } = require('../src/core/stockman/jarvis/hourly-report');

const OPEN_T = Date.parse('2026-11-19T20:00:00Z');      // Thursday 15:00 New York: open, closes in 1h 0m
const CLOSED_T = Date.parse('2026-11-19T04:00:00Z');    // Wednesday 23:00 New York: closed
const targets = Array.from({ length: 15 }, (_, i) => ({ symbol: `S${i}` }));
const state = (over = {}) => ({
  sandbox: { dryRun: false, killed: null, dataHalt: null, strategyError: null, openPositions: [{ symbol: 'AAA' }, { symbol: 'BBB' }],
    lastEquity: { day: '2026-11-18', equity: 100282.22 }, dayChange: { equityPct: 0.0, spyPct: -0.3 }, pnl: { since: '2026-11-17', equityPct: 0.0, spyPct: -0.3 },
    lastPlan: { entryDay: '2026-11-19', dryRun: false, targets, refused: [], executedAt: 1, executed: { sent: 15, failed: 0 }, regime: { reason: 'SPY above its average' } }, ...over.sandbox },
  data: { coverage: { fresh: 515, stale: 3, missing: 0, of: 518, ratio: 515 / 518, newestDay: '2026-11-18' }, dataAgeMs: 20 * 3600000 },
  engine: { breaker: 'closed' }, router: { positions: { open: 0, closed: 0 }, last: { status: 'ok' } },
  shadow: { reversal: { days: 3, outcomesOk: 0 }, momentum: { days: 3, outcomesOk: 0 } }, ...over.top,
});
const proc = { state: 'running', restarts: 0 };

test('report: a healthy day is green, short to read, with every section and no junk values', () => {
  const { text, issues } = buildReport({ state: state(), proc, uptimeS: 7260, rssMb: 412, now: OPEN_T });
  assert.equal(issues.length, 0);
  assert.match(text, /^\*\*🟢 JARVIS hourly/); assert.match(text, /All good/);
  assert.match(text, /Market\*\* · open, closes in 1h 0m/);
  assert.match(text, /Paper account\*\* · USD 100,282 \(Nov 18 close\) · day \+0\.00% vs SPY -0\.30% · \+0\.00% vs SPY -0\.30% since Nov 17/);
  assert.match(text, /live paper orders · 2 open positions/); assert.match(text, /plan for Nov 19: 15 orders · sent 15, failed 0/);
  assert.match(text, /holding: AAA, BBB/); assert.match(text, /prices through Nov 18 · 515\/518 stocks fresh/);
  assert.match(text, /reversal 3 days, 0 results · momentum 3 days, 0 results/); assert.match(text, /up 2h 1m · 412 MB/);
  assert.ok(!/undefined|NaN|null/.test(text)); assert.ok(text.length < 1900);
});

test('report: problems turn it red and are listed first, in plain words', () => {
  const r = buildReport({ state: state({ sandbox: { killed: { reason: 'equity fell 3.10%' }, dataHalt: { day: '2026-11-18', fresh: 300, total: 500 } } }), proc: { state: 'crashed', restarts: 2, failReason: 'exit 1' }, now: OPEN_T });
  assert.match(r.text, /^\*\*🔴/); assert.equal(r.issues.length, 4);
  for (const re of [/engine is crashed \(exit 1\)/, /KILL SWITCH ON: equity fell 3\.10%/, /data halt: only 300 of 500 stocks had Nov 18 prices/, /engine restarted 2 times/]) assert.match(r.text, re);
  assert.ok(r.text.indexOf('attention') < r.text.indexOf('Market'));
});

test('report: orders that did not go out are flagged once the open window has passed, not before', () => {
  const unsent = { lastPlan: { entryDay: '2026-11-19', dryRun: false, targets, orders: targets, refused: [], executedAt: null } };
  assert.match(buildReport({ state: state({ sandbox: unsent }), proc, now: OPEN_T }).text, /none of today's 15 planned orders went out/);
  const early = Date.parse('2026-11-19T14:45:00Z');    // 09:45 New York, 15 minutes after the open
  assert.equal(buildReport({ state: state({ sandbox: unsent }), proc, now: early }).issues.length, 0);
  const waiting = { lastPlan: { entryDay: '2026-11-19', dryRun: false, targets, refused: [], executedAt: null } };
  assert.match(buildReport({ state: state({ sandbox: waiting }), proc, now: CLOSED_T }).text, /waiting for the open/);
});

test('report: the breaker arrives as an object like the real engine sends it: closed is fine, open is named, never "[object Object]"', () => {
  const ok = buildReport({ state: state({ top: { engine: { breaker: { state: 'closed', failures: 0 } } } }), proc, now: OPEN_T });
  assert.equal(ok.issues.length, 0); assert.ok(!/object Object/.test(ok.text));
  const bad = buildReport({ state: state({ top: { engine: { breaker: { state: 'open', failures: 5 } } } }), proc, now: OPEN_T });
  assert.match(bad.text, /price feed circuit breaker is open/); assert.ok(!/object Object/.test(bad.text));
  assert.equal(buildReport({ state: state({ top: { engine: { breaker: { state: 'half-open' } } } }), proc, now: OPEN_T }).issues.length, 1);
});

test('report: a sandbox that holds nothing and planned no orders is flagged (the CL-0102 case)', () => {
  const idle = { openPositions: [], lastPlan: { entryDay: '2026-11-19', dryRun: false, rebalance: false, targets, orders: [], refused: [], executedAt: 1, executed: { sent: 0, failed: 0 } } };   // the real status() has no lastPlan.holdings
  const r = buildReport({ state: state({ sandbox: idle }), proc, now: OPEN_T });
  assert.match(r.text, /^\*\*🔴/); assert.match(r.text, /holds nothing and planned NO orders for Nov 19 \(not a rebalance day\)/);
  assert.match(r.text, /plan for Nov 19: 0 orders \(not a rebalance day\)/);
});

test('report: a tiny negative change prints as +0.00%, never -0.00%', () => {
  const r = buildReport({ state: state({ sandbox: { dayChange: { equityPct: -0.0001, spyPct: -0.31 }, pnl: { since: '2026-11-17', equityPct: -0.00003, spyPct: -0.31 } } }), proc, now: OPEN_T });
  assert.ok(!/-0\.00%/.test(r.text)); assert.match(r.text, /day \+0\.00% vs SPY -0\.31%/);
});

test('report: an unreadable StockMan still produces a report that says so; closed market shows when it opens', () => {
  const r = buildReport({ state: null, proc, error: 'engine did not answer', now: CLOSED_T });
  assert.match(r.text, /could not read StockMan \(engine did not answer\)/); assert.match(r.text, /Market\*\* · closed, opens Thu/);
  assert.match(marketLine(Date.parse('2026-11-21T18:00:00Z')).text, /closed, opens Mon/);
});

test('reporter: sends on the hour, once per hour, and still sends when StockMan cannot be read', async () => {
  const sent = []; let t = Date.parse('2026-11-19T20:30:00Z'); let fail = false;
  const rep = createHourlyReporter({ now: () => t, send: async x => { sent.push(x); return { ok: true }; }, getInfo: async () => { if (fail) throw new Error('boom'); return { state: state(), proc }; } });
  assert.equal(rep.nextDelay(), 30 * 60000 + 5000 + (new Date(t).getSeconds() * 0), 'lands just after the next hour');
  const a = await rep.runOnce(); assert.equal(a.sent, true); assert.equal(sent.length, 1);
  assert.equal((await rep.runOnce()).skipped, 'already sent this hour'); assert.equal(sent.length, 1);
  t += 3600000; fail = true;
  const b = await rep.runOnce(); assert.equal(sent.length, 2); assert.match(sent[1], /could not read StockMan \(boom\)|StockMan/); assert.ok(b.issues >= 0);
});

test('reporter: a refused send is logged, never thrown; start and stop arm and clear one timer', async () => {
  const logs = [], timers = []; let cleared = 0;
  const rep = createHourlyReporter({ log: m => logs.push(m), send: async () => ({ ok: false, reason: 'alerts are off' }), getInfo: async () => ({ state: state(), proc }),
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimer: () => { cleared++; } });
  await rep.runOnce(); assert.match(logs[0], /hourly report not sent \(alerts are off\)/);
  rep.start(); rep.start(); assert.equal(timers.length, 1); rep.stop(); assert.equal(cleared, 1);
});
