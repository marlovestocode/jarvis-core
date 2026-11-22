'use strict';
// CL-0118: post-trade breakdown, forward-test scoreboard and portfolio risk, on a small real in-memory SQLite database.
const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { createAttribution } = require('../src/core/stockman/research/attribution');
const { createScoreboard } = require('../src/core/stockman/research/scoreboard');
const { createRisk } = require('../src/core/stockman/research/risk');
const { nonOverlapping } = require('../src/core/stockman/research/series');
const { describeTrades, describeScoreboard, describeRisk } = require('../src/core/stockman/jarvis/tools');
const { buildReport } = require('../src/core/stockman/jarvis/hourly-report');

const near = (a, b, eps, msg) => assert.ok(Math.abs(a - b) < eps, `${msg}: ${a} vs ${b}`);

function weekdays(from, to) {
  const out = [];
  for (let t = Date.parse(`${from}T12:00:00Z`); t <= Date.parse(`${to}T12:00:00Z`); t += 86400000) { const w = new Date(t).getUTCDay(); if (w && w !== 6) out.push(new Date(t).toISOString().slice(0, 10)); }
  return out;
}

// SPY alternates +1% and -0.5% a day; A moves exactly 2x SPY (beta 2); B moves -1x SPY plus 0.1% a day; open = the previous close
function rig() {
  const raw = new DatabaseSync(':memory:');
  raw.exec(`CREATE TABLE bar(symbol TEXT, day TEXT, open REAL, high REAL, low REAL, close REAL, adj_close REAL, volume REAL);
    CREATE TABLE paper_position(id INTEGER PRIMARY KEY, source TEXT, run_id TEXT, basket_id TEXT, sleeve INTEGER, scoring_build TEXT, symbol TEXT, side TEXT DEFAULT 'long',
      weight REAL, quantity REAL, score REAL, signal_day TEXT, entry_day TEXT, exit_day TEXT, expected_entry_price REAL, expected_exit_price REAL,
      fill_entry_price REAL, fill_exit_price REAL, gross_return REAL, cost_bps REAL, net_return REAL, benchmark_return REAL, status TEXT, opened_at INTEGER, closed_at INTEGER, note TEXT);
    CREATE TABLE paper_fill(id INTEGER PRIMARY KEY, position_id INTEGER, leg TEXT, source TEXT, price REAL, quantity REAL, day TEXT, external_id TEXT, at INTEGER);
    CREATE TABLE shadow_day(day TEXT, scoring_build TEXT);
    CREATE TABLE candidate(candidate_id TEXT PRIMARY KEY, day TEXT, symbol TEXT, scoring_build TEXT, eligible INTEGER, rank INTEGER, in_basket INTEGER, variants TEXT);
    CREATE TABLE candidate_outcome(candidate_id TEXT PRIMARY KEY, status TEXT, excess REAL);`);
  const days = weekdays('2025-06-02', '2026-11-20');
  const px = { SPY: [500], A: [100], B: [50] };
  for (let i = 1; i < days.length; i++) {
    const m = i % 2 ? 0.01 : -0.005;
    px.SPY.push(px.SPY[i - 1] * (1 + m)); px.A.push(px.A[i - 1] * (1 + 2 * m)); px.B.push(px.B[i - 1] * (1 - m + 0.001));
  }
  const ins = raw.prepare('INSERT INTO bar VALUES (?,?,?,?,?,?,?,?)');
  for (const [s, p] of Object.entries(px)) days.forEach((d, i) => ins.run(s, d, i ? p[i - 1] : p[0], p[i] * 1.01, p[i] * 0.99, p[i], p[i], 1e6));
  const at = d => days.indexOf(d);
  const db = { stmt: s => raw.prepare(s) };
  const data = { universe: { membersAsOf: () => ({ sp500: { symbols: ['A', 'B'] }, ndx100: { symbols: ['A'] } }) } };
  return { raw, db, days, px, at, data };
}

test('series: one value per non-overlapping 5-session window', () => {
  const idx = d => Number(d);
  assert.deepEqual(nonOverlapping([['0', 'a'], ['1', 'b'], ['4', 'c'], ['5', 'd'], ['7', 'e'], ['11', 'f']], idx).map(x => x[1]), ['a', 'd', 'f']);
});

test('attribution: market part from beta x SPY, own part, and real fill costs against the official open and close', () => {
  const { raw, db, px, at } = rig();
  const sig = '2026-11-09', entry = '2026-11-10', exit = '2026-11-16';
  const fe = px.A[at(entry) - 1] * 1.001, fx = px.A[at(exit)] * 0.999;   // paid 10 bps over the open, got 10 bps under the close
  const bench = px.SPY[at(exit)] / px.SPY[at(entry) - 1] - 1;
  raw.prepare(`INSERT INTO paper_position(source, scoring_build, symbol, signal_day, entry_day, exit_day, fill_entry_price, fill_exit_price, gross_return, cost_bps, net_return, benchmark_return, status, closed_at)
    VALUES ('broker-paper','sbx-abc','A',?,?,?,?,?,?,0,?,?,'closed',2)`).run(sig, entry, exit, fe, fx, fx / fe - 1, fx / fe - 1, bench);
  // an internal paper trade: no fill quality (StockMan's own fill), beta still measured
  raw.prepare(`INSERT INTO paper_position(source, scoring_build, symbol, signal_day, entry_day, exit_day, fill_entry_price, fill_exit_price, gross_return, cost_bps, net_return, benchmark_return, status, closed_at)
    VALUES ('paper-internal','rev-v1.0/L5/vol','A',?,?,?,100,101,0.01,10,0.009,0.004,'closed',1)`).run(sig, entry, exit);
  // a backtest row is never read
  raw.exec(`INSERT INTO paper_position(source, scoring_build, symbol, entry_day, exit_day, fill_entry_price, fill_exit_price, gross_return, status) VALUES ('backtest','x','A','2026-01-05','2026-01-12',1,2,1,'closed')`);
  const a = createAttribution({ getDb: () => db });
  const t = a.api.trades();
  assert.equal(t.summary.all.n, 2);
  const br = t.recent.find(r => r.source === 'broker-paper');
  near(br.beta, 2, 1e-3, 'beta of a stock that moves 2x SPY');
  near(br.market, 2 * bench, 1e-3, 'market part'); near(br.own, br.gross - br.market, 2e-4, 'own part');
  near(br.entrySlipBps, 10, 0.2, 'entry slip'); near(br.exitSlipBps, 10, 0.2, 'exit slip');
  near(br.overnightBps, 0, 0.01, 'open = previous close, so no overnight gap');
  const ip = t.recent.find(r => r.source === 'paper-internal');
  assert.equal(ip.entrySlipBps, null); assert.equal(ip.group, 'opener (internal paper)');
  near(t.summary.byGroup['sandbox (Alpaca paper)'].realizedRoundTripBps, 20, 0.3, 'round trip');
  const text = describeTrades(t);
  assert.match(text, /^Breakdown of 2 closed paper trades/); assert.match(text, /real trading cost \+20\.\d bps round trip over 1 trade against 10 bps assumed/);
  assert.match(describeTrades({ status: 'closed', counts: { open: 3 }, summary: { all: null } }), /No closed paper trades to break down yet \(3 open, 0 closed/);
});

test('attribution: open positions are marked at the last close', () => {
  const { raw, db, px } = rig();
  raw.prepare(`INSERT INTO paper_position(source, scoring_build, symbol, entry_day, exit_day, fill_entry_price, status) VALUES ('broker-paper','sbx-abc','B','2026-11-17','2026-12-15',?, 'open')`).run(px.B.at(-4));
  const t = createAttribution({ getDb: () => db }).api.trades({ status: 'open' });
  assert.equal(t.recent[0].exitDay, '2026-11-20'); near(t.recent[0].gross, px.B.at(-1) / px.B.at(-4) - 1, 1e-4, 'marked return');
  assert.ok(t.recent[0].beta < 0, 'B moves against SPY');
});

const scoring = { rules: {
  reversal: { build: 'rev-v1.0', primary: 'rev5s', params: { basketSize: 1 }, variants: [{ id: 'rev5s', lookback: 5, scaled: true }, { id: 'rev3s', lookback: 3, scaled: true }] },
  momentum: { build: 'mom-v1.0', variants: [{ id: 'mom252', lookback: 252, scaled: false }] },
} };

test('scoreboard: one value per independent window, a verdict per track, checkpoints from the live start', () => {
  const { raw, db, days } = rig();
  const live = days.slice(days.indexOf('2026-08-03'), days.indexOf('2026-08-03') + 50);   // 50 sessions = 10 independent windows
  raw.prepare('INSERT INTO shadow_day VALUES (?, ?)').run(live[0], 'rev-v1.0');
  const c = raw.prepare('INSERT INTO candidate VALUES (?,?,?,?,?,?,?,?)'), o = raw.prepare('INSERT INTO candidate_outcome VALUES (?,?,?)');
  live.forEach((d, i) => {
    // the primary basket beats SPY by 0.5% every time; the rev3s rebuild picks Y (higher rev3s score), which lags by 0.5%
    c.run(`${d}/X`, d, 'X', 'rev-v1.0', 1, 1, 1, JSON.stringify({ rev5s: 2, rev3s: 1 })); o.run(`${d}/X`, 'ok', 0.005);
    c.run(`${d}/Y`, d, 'Y', 'rev-v1.0', 1, 2, 0, JSON.stringify({ rev5s: 1, rev3s: 3 })); o.run(`${d}/Y`, 'ok', -0.005);
    c.run(`${d}/Z`, d, 'Z', 'rev-v1.0', 0, null, 0, JSON.stringify({ rev5s: 9, rev3s: 9 })); o.run(`${d}/Z`, 'ok', 0.5);   // not eligible: never in a basket
  });
  const sandbox = { readState: () => ({ equityHistory: live.slice(0, 12).map((d, i) => ({ day: d, equity: 100000 * (1 + 0.001 * i), spy: 500 })) }) };
  const research = { latest: () => ({ evals: { '2026-11-02': { excess: 0.01 } } }) };
  const now = Date.parse('2027-01-15T12:00:00Z');
  const sb = createScoreboard({ getDb: () => db, scoring, research, sandbox, calibration: { health: () => ({ summary: 'calibration: insufficient data' }) }, now: () => now });
  const b = sb.api.scoreboard();
  const prim = b.tracks.find(t => t.id === 'rev-v1.0/rev5s');
  assert.equal(prim.windows, 10); near(prim.mean, 0.004, 1e-9, 'after 10 bps'); assert.equal(prim.verdict, 'beats SPY');
  assert.deepEqual(prim.byTrend, { uptrend: { windows: 10, mean: 0.004 } }, 'every window falls in the rising market of the rig');
  const r3 = b.tracks.find(t => t.id === 'rev-v1.0/rev3s');
  assert.equal(r3.windows, 10); assert.equal(r3.verdict, 'lags SPY', 'rebuilt one-name basket: Y (best rev3s score among eligible), never the ineligible Z');
  assert.equal(b.tracks.find(t => t.id === 'mom-v1.0/mom252').verdict, 'too early');
  assert.equal(b.tracks.find(t => t.id === 'research').windows, 1);
  const acct = b.tracks.find(t => t.id === 'account'); near(acct.accountPct, 0.011, 1e-9, 'account change'); assert.equal(acct.spyPct, 0);
  assert.equal(b.liveStart, '2026-08-03');
  assert.deepEqual(b.checkpoints.map(x => [x.months, x.due, x.reached]), [[3, '2026-11-03', true], [6, '2027-02-03', false], [12, '2027-08-03', false]]);
  assert.deepEqual(b.beating, ['reversal L5 vol (primary)']); assert.match(b.headline, /^1 of \d+ measured tracks show a lower bound above SPY/);
  const text = describeScoreboard(b);
  assert.match(text, /reversal L5 vol \(primary\): \+0\.40% per 5 sessions after costs over 10 windows/); assert.match(text, /next checkpoint is 6 months, on 2027-02-03/);
  assert.match(text, /not the holdout test, not advice\.$/);
  // cached: a new row does not show until the cache expires or fresh is asked for
  raw.exec("DELETE FROM candidate_outcome");
  assert.equal(sb.api.scoreboard().tracks.find(t => t.id === 'rev-v1.0/rev5s').windows, 10);
  assert.equal(sb.api.scoreboard({ fresh: true }).tracks.find(t => t.id === 'rev-v1.0/rev5s').verdict, 'too early');
});

test('scoreboard: with no live data everything is too early and nothing is claimed', () => {
  const { db } = rig();
  const b = createScoreboard({ getDb: () => db, scoring }).api.scoreboard();
  assert.equal(b.beating.length, 0); assert.match(b.headline, /^Too early/); assert.deepEqual(b.checkpoints, []);
});

test('risk: weights from filled shares, beta, correlation, concentration, tilt and a stress replay', () => {
  const { raw, db, px, data } = rig();
  const add = (sym, shares, entry) => {
    const id = raw.prepare(`INSERT INTO paper_position(source, scoring_build, symbol, weight, entry_day, exit_day, fill_entry_price, status) VALUES ('broker-paper','sbx-abc',?,0.5,'2026-11-02','2026-12-15',?,'open')`).run(sym, entry).lastInsertRowid;
    raw.prepare(`INSERT INTO paper_fill(position_id, leg, source, price, quantity, day) VALUES (?, 'entry', 'broker-paper', ?, ?, '2026-11-02')`).run(id, entry, shares);
  };
  add('A', 10, px.A.at(-10)); add('B', 20, px.B.at(-10));
  // a router position is not in the sandbox scope
  raw.exec(`INSERT INTO paper_position(source, scoring_build, symbol, entry_day, exit_day, fill_entry_price, quantity, status) VALUES ('broker-paper','rev-v1.0/L5/vol','SPY','2026-11-02','2026-11-09',500,1,'open')`);
  const r = createRisk({ getDb: () => db, data }).api.portfolio();
  assert.equal(r.positions, 2); assert.equal(r.valued, true);
  const vA = 10 * px.A.at(-1), vB = 20 * px.B.at(-1);
  near(r.totalValue, vA + vB, 0.01, 'value'); near(r.holdings.find(h => h.symbol === 'A').weight, vA / (vA + vB), 1e-4, 'weight');
  const wA = vA / (vA + vB);
  near(r.beta, wA * 2 + (1 - wA) * -1, 0.01, 'portfolio beta');
  assert.ok(r.avgCorrelation < -0.9, 'A and B move against each other');
  near(r.concentration.effectiveNames, 1 / (wA ** 2 + (1 - wA) ** 2), 1e-3, 'effective names');
  assert.equal(r.concentration.indexes.ndx100, r.holdings.find(h => h.symbol === 'A').weight);
  assert.ok(r.stress.worstDay.ret < 0 && r.stress.var95 < 0 && r.stress.days > 300);
  assert.ok(r.tilt.momentum !== null && r.tilt.indexMedianMomentum !== null);
  assert.equal(createRisk({ getDb: () => db, data }).api.portfolio({ scope: 'router' }).positions, 1);
  const text = describeRisk(r);
  assert.match(text, /^The paper sandbox on 2026-11-20: 2 names, worth USD/); assert.match(text, /beta -?\d/); assert.match(text, /1 day in 20 lost more than/);
  assert.match(describeRisk({ scope: 'sandbox', positions: 0, note: 'nothing is held' }), /nothing to measure: nothing is held/);
});

test('hourly report: risk and scoreboard lines', () => {
  const state = {
    sandbox: { enabled: true, lastEquity: { day: '2026-11-20', equity: 100000 }, openPositions: [] },
    risk: { positions: 3, beta: 1.1, volatility: 0.22, spyVolatility: 0.15, concentration: { top1: 0.12 }, stress: { var95: -0.021 } },
    scoreboard: { minWindows: 8, tracks: [{ verdict: 'too early' }], beating: [], checkpoints: [{ months: 3, due: '2027-02-14', reached: false }] },
  };
  const { text } = buildReport({ state, now: Date.parse('2026-11-22T18:00:00Z') });
  assert.match(text, /🛡️ Risk\*\* · beta 1\.10 · vol 22% \(SPY 15%\) · top name 12% · 1-in-20 day -2\.1%/);
  assert.match(text, /🏁 Scoreboard\*\* · too early \(needs 8 independent weeks\) · 3-month check Feb 14/);
});
