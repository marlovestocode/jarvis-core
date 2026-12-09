'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildGlance, widgetGlance } = require('../src/core/stockman/jarvis/glance');

const OPEN_T = Date.parse('2026-11-19T20:00:00Z');      // Thursday 15:00 New York: open
const PRE_T = Date.parse('2026-11-19T13:00:00Z');       // Thursday 08:00 New York: before the open
const proc = { state: 'running', restarts: 0 };
const sandbox = over => ({ dryRun: false, killed: null, dataHalt: null, openPositions: [{ symbol: 'AAA' }, { symbol: 'BBB' }, { symbol: 'bad sym!' }],
  lastEquity: { day: '2026-11-18', equity: 100282.22 }, dayChange: { equityPct: 0.4567, spyPct: -0.3 }, pnl: { since: '2026-11-17', equityPct: 1.2, spyPct: 0.5 },
  lastPlan: { entryDay: '2026-11-19', dryRun: false, orders: [{}, {}, {}], refused: [], executedAt: 1, executed: { sent: 3, failed: 0 } }, ...over });
const equity = { points: [
  { day: '2026-11-16', equity: 100000, account: 0, spy: 0 },
  { day: '2026-11-17', equity: 101000, account: 0.01, spy: 0.02 },
  { day: '2026-11-18', equity: 100282, account: 0.00282, spy: 0.01 },
] };

test('glance: a healthy day is ok, with the account, today, the plan and a curve from 0', () => {
  const g = buildGlance({ state: { sandbox: sandbox(), equity }, proc, now: OPEN_T });
  assert.equal(g.status, 'ok'); assert.equal(g.engine, 'running'); assert.equal(g.market.open, true);
  assert.equal(g.sandbox.mode, 'live'); assert.equal(g.sandbox.equity, 100282);
  assert.deepEqual(g.sandbox.day, { pct: 0.46, spy: -0.3 }); assert.deepEqual(g.sandbox.since, { pct: 1.2, spy: 0.5, from: '2026-11-17' });
  assert.equal(g.sandbox.positions, 3); assert.deepEqual(g.sandbox.holding, ['AAA', 'BBB']);
  assert.deepEqual(g.sandbox.plan, { day: '2026-11-19', orders: 3, state: 'sent', sent: 3, failed: 0, refused: 0 });
  assert.equal(g.curve.length, 3); assert.deepEqual(g.curve[0], { day: '2026-11-16', a: 0, s: 0 }); assert.equal(g.curve[1].s, 2);
  assert.ok(!/undefined|NaN/.test(JSON.stringify(g)));
});

test('glance: the kill switch shows as killed, with its reason, and needs attention', () => {
  const g = buildGlance({ state: { sandbox: sandbox({ killed: { reason: 'paused  from\nDiscord' } }) }, proc, now: OPEN_T });
  assert.equal(g.sandbox.mode, 'killed'); assert.equal(g.sandbox.killedReason, 'paused from Discord');
  assert.equal(g.status, 'attention'); assert.match(g.issues[0], /KILL SWITCH ON/);
});

test('glance: a plan for later today is waiting before the open', () => {
  const g = buildGlance({ state: { sandbox: sandbox({ lastPlan: { entryDay: '2026-11-19', orders: [{}], refused: [] } }) }, proc, now: PRE_T });
  assert.equal(g.sandbox.plan.state, 'waiting'); assert.equal(g.sandbox.plan.sent, null);
});

test('glance: no engine and no sandbox is off; an unreadable state is not a crash', () => {
  const off = buildGlance({ state: null, proc: { state: 'stopped' }, now: OPEN_T });
  assert.equal(off.status, 'off'); assert.equal(off.sandbox, null); assert.deepEqual(off.curve, []);
  const err = buildGlance({ state: { sandbox: { error: 'x' }, equity: { error: 'y' } }, proc, now: OPEN_T });
  assert.equal(err.sandbox, null); assert.deepEqual(err.curve, []);
  assert.equal(buildGlance().status, 'off');
});

test('widget glance: only the short numbers', () => {
  const w = widgetGlance(buildGlance({ state: { sandbox: sandbox() }, proc, now: OPEN_T }));
  assert.deepEqual(Object.keys(w).sort(), ['at', 'day', 'equity', 'issues', 'mode', 'open', 'positions', 'status']);
  assert.equal(w.equity, 100282); assert.equal(widgetGlance(null), null);
});
