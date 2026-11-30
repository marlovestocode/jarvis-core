// The daily self-check (foundation plan phase A): read-only invariants ACROSS modules, on the real schema (the real migrations through the app),
// an in-memory database and an injected clock. Each check gets one violating row and one clean row. No network.
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const { createStockman } = require('../src/core/stockman/app');
const { createMockProvider } = require('../src/core/stockman/stocks/mock');
const { createDataLayer } = require('../src/core/stockman/features');
const { createTradingLayer } = require('../src/core/stockman/trading');
const { createSelfcheck, CHECKS } = require('../src/core/stockman/selfcheck');
const { describeHealth } = require('../src/core/stockman/jarvis/tools');

// Monday 2026-11-30 15:00 New York: the last finished session is Friday 2026-11-27 (Thanksgiving 11-26 was closed).
// The last five sessions are 11-27, 11-25, 11-24, 11-23, 11-20.
const NOW = Date.parse('2026-11-30T20:00:00Z');
const DAYMS = 86400000;

async function make({ router = null, opts = {}, checks } = {}) {
  const now = () => NOW;
  const app = createStockman({ env: {}, dataDir: os.tmpdir(), dbFile: ':memory:', log: () => {}, provider: createMockProvider({}), now });
  const layer = createDataLayer({ fetcher: { async getText() { throw new Error('no network'); } }, autoRun: false, now });
  const trading = createTradingLayer({ data: layer.api, now });
  for (const f of [...layer.features, ...trading.features]) app.use(f);
  await app.start();
  const sc = createSelfcheck({ getDb: () => app.db, data: layer.api, router, now, opts: { autoRun: false, ...opts, ...(checks ? { checks } : {}) } });
  const d = app.db;
  const q = {
    pos(o) {
      d.stmt(`INSERT INTO paper_position(source, scoring_build, symbol, entry_day, exit_day, status, opened_at, closed_at, fill_entry_price, fill_exit_price, benchmark_return, note)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(o.source || 'broker-paper', o.build || 'rev-v1.0/L5/vol', o.symbol || 'AAA', o.entryDay || '2026-11-19', o.exitDay || '2026-11-25', o.status || 'open',
        NOW - DAYMS, o.status === 'closed' ? NOW - 3600000 : null, o.fillIn ?? null, o.fillOut ?? null, o.bench ?? null, o.note ?? null);
    },
    event(message, at) { d.stmt('INSERT INTO engine_event(at, level, source, message) VALUES (?,?,?,?)').run(at, 'error', 'runs', message); },
    hist(symbol, status, fetchedAt, extra = {}) {
      d.stmt('INSERT INTO bar_history(symbol, status, from_day, first_day, last_day, n, provider_name, attempts, fetched_at) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(symbol, status, extra.from ?? '2019-01-01', extra.first ?? null, extra.last ?? null, extra.n ?? 0, extra.name ?? null, 1, fetchedAt);
    },
    snap(index, kind, asOf, members) {
      const id = Number(d.stmt("INSERT INTO universe_snapshot(index_name, kind, as_of, source, fetched_at, status, n) VALUES (?,?,?,?,?,'ok',?)").run(index, kind, asOf, 'test', NOW, members.length).lastInsertRowid);
      for (const [s, name] of members) d.stmt('INSERT INTO universe_member(snapshot_id, symbol, yahoo_symbol, name) VALUES (?,?,?,?)').run(id, s, s, name);
    },
    bars(symbol, closes) {   // closes: [[day, adj]]
      for (const [day, c] of closes) d.stmt('INSERT INTO bar(symbol, day, open, high, low, close, adj_close, volume, source, fetched_at) VALUES (?,?,?,?,?,?,?,?,?,?)').run(symbol, day, c, c, c, c, c, 1000, 'test', 1);
    },
    shadowDay(day, late, build = 'rev-v1.0') {
      d.stmt('INSERT INTO shadow_day(day, scoring_build, run_id, n_members, n_scored, n_eligible, n_earnings_flagged, n_no_bar, n_not_found, universe, late, logged_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(day, build, `run-${day}`, 1, 1, 1, 0, 0, 0, '{}', late, NOW);
    },
    cand(day, symbol, entryDay, { build = 'rev-v1.0', inBasket = 1 } = {}) {
      d.stmt('INSERT INTO candidate(candidate_id, run_id, day, symbol, scoring_build, indexes, eligible, reasons, in_basket, entry_day, exit_day, logged_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(`run-${day}/${symbol}/${build}`, `run-${day}`, day, symbol, build, 'sp500', 1, '[]', inBasket, entryDay, '2026-12-10', NOW);
    },
    run(day, state, attempts) {
      d.stmt('INSERT INTO run(run_id, trade_day, state, created_at, updated_at) VALUES (?,?,?,?,?)').run(`run-${day}`, day, state, NOW, NOW);
      d.stmt("INSERT INTO run_stage(run_id, stage, status, attempts) VALUES (?, 'ingest', 'failed', ?)").run(`run-${day}`, attempts);
    },
  };
  return { app, sc, q, layer };
}
const get = (res, id) => res.checks.find(c => c.id === id);

test('last() is null before the first run, and run() lists every check with the documented shape', async () => {
  const { sc } = await make();
  assert.equal(sc.api.last(), null);
  const r = sc.api.run();
  assert.equal(sc.api.last(), r);
  assert.equal(r.day, '2026-11-30');
  assert.equal(r.failing, 0); assert.equal(r.warnings, 0);
  assert.deepEqual(r.checks.map(c => c.id), CHECKS.map(c => c.id));
  for (const c of r.checks) { assert.ok(['error', 'warn', 'info'].includes(c.severity)); assert.equal(typeof c.title, 'string'); assert.equal(typeof c.count, 'number'); assert.ok(Array.isArray(c.sample) && c.sample.length <= 5); }
});

test('exit_overdue: an open broker position past its exit day with no exit fill is an error; one waiting only for the benchmark is not (B-4 pin)', async () => {
  const { sc, q } = await make();
  q.pos({ symbol: 'LATE', fillIn: 10, exitDay: '2026-11-25' });                    // violating
  q.pos({ symbol: 'TODAY', fillIn: 10, exitDay: '2026-11-27' });                   // exit day is the last session: not overdue yet
  q.pos({ symbol: 'WAIT', fillIn: 10, fillOut: 11, exitDay: '2026-11-25' });       // exit fill exists, only the benchmark is missing
  q.pos({ symbol: 'NOFILL', exitDay: '2026-11-25' });                              // never entered: the other check's business
  const c = get(sc.api.run(), 'exit_overdue');
  assert.equal(c.severity, 'error'); assert.equal(c.count, 1); assert.deepEqual(c.sample, ['LATE exit 2026-11-25']);
});

test('entry_unfilled: an open broker position with no entry fill after its entry session is an error', async () => {
  const { sc, q } = await make();
  q.pos({ symbol: 'DEAD', entryDay: '2026-11-25', exitDay: '2026-12-03' });
  q.pos({ symbol: 'FRESH', entryDay: '2026-11-27', exitDay: '2026-12-04' });
  q.pos({ symbol: 'FILLED', entryDay: '2026-11-25', exitDay: '2026-12-03', fillIn: 5 });
  const c = get(sc.api.run(), 'entry_unfilled');
  assert.equal(c.severity, 'error'); assert.equal(c.count, 1); assert.deepEqual(c.sample, ['DEAD entry 2026-11-25']);
});

test('closed_no_benchmark: a closed live row with a NULL benchmark is an error; a backtest row or a row with a number is not', async () => {
  const { sc, q } = await make();
  q.pos({ symbol: 'NULLB', status: 'closed', fillIn: 10, fillOut: 11 });
  q.pos({ symbol: 'GOOD', status: 'closed', fillIn: 10, fillOut: 11, bench: 0.01 });
  q.pos({ symbol: 'SIM', source: 'backtest', status: 'closed', fillIn: 10, fillOut: 11 });
  const r = sc.api.run(), c = get(r, 'closed_no_benchmark');
  assert.equal(c.severity, 'error'); assert.equal(c.count, 1); assert.deepEqual(c.sample, ['NULLB']);
  assert.equal(r.closedLive, 2, 'closedLive counts closed rows of the two live sources');
});

test('data_cycle_failing: a "data cycle failed" event in the last 24 hours counts, an older one does not', async () => {
  const { sc, q } = await make();
  q.event('data cycle failed', NOW - 2 * 3600000);
  q.event('data cycle failed', NOW - 30 * 3600000);
  q.event('something else', NOW - 3600000);
  const c = get(sc.api.run(), 'data_cycle_failing');
  assert.equal(c.severity, 'error'); assert.equal(c.count, 1); assert.equal(c.sample.length, 1);
});

test('data_cycle_failing: a run not ingested after 3 ingest attempts counts; fewer attempts or an ingested run do not', async () => {
  const { sc, q } = await make();
  q.run('2026-11-24', 'universe_ok', 3);
  q.run('2026-11-25', 'universe_ok', 2);
  q.run('2026-11-23', 'ingested', 5);
  const c = get(sc.api.run(), 'data_cycle_failing');
  assert.equal(c.count, 1); assert.deepEqual(c.sample, ['run 2026-11-24']);
});

test('history_stuck: failed or readjust for more than a day (or never fetched) is an error; a fresh failure or ok is not', async () => {
  const { sc, q } = await make();
  q.hist('OLDF', 'failed', NOW - 3 * DAYMS);
  q.hist('NULLR', 'readjust', null);
  q.hist('FRESHF', 'failed', NOW - 3600000);
  q.hist('FINE', 'ok', NOW - 9 * DAYMS);
  const c = get(sc.api.run(), 'history_stuck');
  assert.equal(c.severity, 'error'); assert.equal(c.count, 2); assert.deepEqual([...c.sample].sort(), ['NULLR', 'OLDF']);
});

test('identity_mismatch: a former member whose stored series is another company is an error (report only: nothing is deleted)', async () => {
  const { sc, q, app } = await make();
  q.snap('sp500', 'history', '2022-01-01', [['PARA', 'Paramount Global'], ['GOOD', 'Good Corp']]);
  q.snap('sp500', 'history', '2022-04-01', [['PARA', 'Paramount Global'], ['GOOD', 'Good Corp']]);
  q.snap('sp500', 'current', '2026-11-27', [['CUR', 'Current Inc']]);
  q.hist('PARA', 'ok', NOW, { first: '2021-02-12', last: '2026-11-27', n: 100, name: 'Parabolic Technologies, Inc.' });
  q.hist('GOOD', 'ok', NOW, { first: '2019-01-02', last: '2022-06-01', n: 100, name: 'Good Corp.' });
  q.bars('PARA', [['2026-11-27', 1]]);
  const c = get(sc.api.run(), 'identity_mismatch');
  assert.equal(c.severity, 'error'); assert.equal(c.count, 1); assert.deepEqual(c.sample, ['PARA']);
  assert.equal(Number(app.db.stmt("SELECT COUNT(*) AS n FROM bar WHERE symbol = 'PARA'").get().n), 1, 'the check never deletes');
  assert.equal(app.db.stmt("SELECT status FROM bar_history WHERE symbol = 'PARA'").get().status, 'ok', 'and never edits bar_history');
});

test('price_jump_unexplained: a current member that moved more than 40% in one of the last 5 stored sessions is a warning; a former member is ignored', async () => {
  const { sc, q } = await make();
  q.snap('sp500', 'current', '2026-11-27', [['JMP', 'Jump Inc'], ['CLN', 'Calm Inc']]);
  const days = ['2026-11-19', '2026-11-20', '2026-11-23', '2026-11-24', '2026-11-25', '2026-11-27'];
  q.bars('JMP', days.map((d, i) => [d, i < 4 ? 100 : 160]));
  q.bars('CLN', days.map(d => [d, 50]));
  q.bars('OLD', days.map((d, i) => [d, i < 4 ? 100 : 160]));
  const c = get(sc.api.run(), 'price_jump_unexplained');
  assert.equal(c.severity, 'warn'); assert.equal(c.count, 1); assert.deepEqual(c.sample, ['JMP 2026-11-25 +60%']);
});

test('membership_no_bars: a symbol in an ok snapshot with no bar between its first and last membership date is a warning', async () => {
  const { sc, q } = await make();
  q.snap('sp500', 'history', '2021-01-01', [['NOB', 'No Bars'], ['HAS', 'Has Bars']]);
  q.snap('sp500', 'history', '2022-01-01', [['NOB', 'No Bars'], ['HAS', 'Has Bars']]);
  q.bars('NOB', [['2025-06-26', 10]]);
  q.bars('HAS', [['2021-06-01', 10]]);
  q.snap('sp500', 'history', '2023-01-01', [['SNG', 'Single Snapshot']]);   // one quarterly snapshot dated on a holiday: its span is a single date
  q.bars('SNG', [['2023-01-03', 10]]);                                      // the first bar after it: the membership is covered (a snapshot is quarterly, so the span gets a quarter of slack)
  const c = get(sc.api.run(), 'membership_no_bars');
  assert.equal(c.severity, 'warn'); assert.equal(c.count, 1); assert.deepEqual(c.sample, ['NOB']);
});

test('shadow_late: a late shadow day inside the last five sessions is a warning; an older one or an on-time one is not', async () => {
  const { sc, q } = await make();
  q.shadowDay('2026-11-24', 1); q.shadowDay('2026-11-10', 1); q.shadowDay('2026-11-25', 0);
  q.shadowDay('2026-11-24', 1, 'mom-v1.0');   // the second rule logged the same day late too: one late DAY, not two
  const c = get(sc.api.run(), 'shadow_late');
  assert.equal(c.severity, 'warn'); assert.equal(c.count, 1); assert.deepEqual(c.sample, ['2026-11-24']);
});

test('entry_window_missed: an on-time basket with no router position for its entry session is a warning, only when the router is enabled', async () => {
  const router = { options: { enabled: true } };
  const { sc, q } = await make({ router });
  q.shadowDay('2026-11-24', 0); q.shadowDay('2026-11-25', 0); q.shadowDay('2026-11-23', 1);
  q.cand('2026-11-24', 'MISS', '2026-11-25');                                  // basket for 11-25, no router position: missed
  q.cand('2026-11-25', 'GOT', '2026-11-27');                                   // basket for 11-27 ...
  q.pos({ symbol: 'GOT', entryDay: '2026-11-27', exitDay: '2026-12-04' });     // ... and the router entered it
  q.cand('2026-11-23', 'LATE', '2026-11-24');                                  // logged late: the router skips it by design, not a missed window
  const c = get(sc.api.run(), 'entry_window_missed');
  assert.equal(c.severity, 'warn'); assert.equal(c.count, 1); assert.deepEqual(c.sample, ['2026-11-25']);
  const off = await make({ router: { options: { enabled: false } } });
  off.q.shadowDay('2026-11-24', 0); off.q.cand('2026-11-24', 'MISS', '2026-11-25');
  assert.equal(get(off.sc.api.run(), 'entry_window_missed').count, 0);
  const unknown = await make({ router: null });
  unknown.q.shadowDay('2026-11-24', 0); unknown.q.cand('2026-11-24', 'MISS', '2026-11-25');
  assert.equal(get(unknown.sc.api.run(), 'entry_window_missed').count, 0, 'router unknown: skipped');
});

test('ledger_vs_broker: not measured until the router reports a comparison; then each difference is an error', async () => {
  const none = await make({ router: { options: { enabled: true }, status: () => ({}) } });
  const n = get(none.sc.api.run(), 'ledger_vs_broker');
  assert.equal(n.count, 0); assert.deepEqual(n.sample, ['not measured yet']);
  const cmp = { day: '2026-11-27', diffs: [{ symbol: 'AAA', ledgerQty: 1, brokerQty: 0 }], brokerOnly: [] };
  const has = await make({ router: { options: { enabled: true }, status: () => ({ brokerCompare: cmp }) } });
  const c = get(has.sc.api.run(), 'ledger_vs_broker');
  assert.equal(c.severity, 'error'); assert.equal(c.count, 1); assert.deepEqual(c.sample, ['AAA ledger 1 broker 0']);
});

test('a check that throws becomes a warning with its message and never hides the others', async () => {
  const boom = { id: 'boom', severity: 'error', title: 'Broken check', run() { throw new Error('kaboom'); } };
  const { sc, q } = await make({ checks: [boom, ...CHECKS] });
  q.pos({ symbol: 'LATE', fillIn: 10, exitDay: '2026-11-25' });
  const r = sc.api.run();
  assert.deepEqual(get(r, 'boom'), { id: 'boom', severity: 'warn', title: 'Broken check', count: 1, sample: ['check failed: kaboom'] });
  assert.equal(get(r, 'exit_overdue').count, 1);
  assert.equal(r.failing, 1); assert.equal(r.warnings, 1);
});

test('health() runs no query: after one run it still answers with the database closed, and it names the failing checks', async () => {
  const { sc, q, app } = await make();
  assert.match(sc.feature.health().summary, /not run yet/);
  q.pos({ symbol: 'LATE', fillIn: 10, exitDay: '2026-11-25' });
  sc.api.run();
  await app.stop();                                   // the handle is closed: any query would throw
  const h = sc.feature.health();
  assert.match(h.summary, /self-check 2026-11-30: 1 error, 0 warnings \(exit_overdue\)/);
  assert.equal(h.failing, 1);
  assert.match(describeHealth({ started: true, db: { ok: true, version: 13 }, stocks: { provider: 'x', breaker: { state: 'closed' }, calls: 0, failures: 0 }, features: [], dataQuality: { selfcheck: h } }), /self-check 2026-11-30: 1 error/);
});

test('timer: first run 90 seconds after start, then every everyMin minutes; stop clears it; autoRun false arms nothing', async () => {
  const armed = [], cleared = [];
  const setTimer = (fn, ms) => { const h = { fn, ms }; armed.push(h); return h; };
  const clearTimer = h => cleared.push(h);
  const { sc, app } = await make({ opts: { autoRun: true, everyMin: 7, setTimer, clearTimer } });
  await sc.feature.start({ db: app.db });
  assert.equal(armed.length, 1); assert.equal(armed[0].ms, 90000);
  armed[0].fn();
  assert.ok(sc.api.last(), 'the timer ran the checks');
  assert.equal(armed.length, 2); assert.equal(armed[1].ms, 7 * 60000);
  await sc.feature.stop();
  assert.ok(cleared.includes(armed[1]));
  const off = [];
  const { sc: sc2, app: app2 } = await make({ opts: { autoRun: false, setTimer: (fn, ms) => off.push(ms) } });
  await sc2.feature.start({ db: app2.db });
  assert.equal(off.length, 0);
});

test('B-8: broker_only lists the symbols only the broker holds as info; it never counts as a failing check or a warning', async () => {
  const cmp = { day: '2026-11-27', diffs: [], brokerOnly: [{ symbol: 'OLDONE', qty: 10 }, { symbol: 'TWO', qty: 1.5 }] };
  const { sc } = await make({ router: { options: { enabled: true }, status: () => ({ brokerCompare: cmp }) } });
  const r = sc.api.run(), c = get(r, 'broker_only');
  assert.equal(c.severity, 'info'); assert.equal(c.count, 2); assert.deepEqual(c.sample, ['OLDONE 10', 'TWO 1.5']);
  assert.equal(r.failing, 0); assert.equal(r.warnings, 0);
  assert.equal(get(r, 'ledger_vs_broker').count, 0);
});
