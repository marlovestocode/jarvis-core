'use strict';
// Feature "selfcheck" (foundation plan phase A, CL-0146): ONE read-only job that tests invariants ACROSS modules and reports every failure in
// three places: the hourly phone report, the dashboard state and the `stockman_status` text. Each module passes its own tests; the audit of
// 2026-11-30 found the bugs BETWEEN them (a position nobody exits, a close with no benchmark, a stored series of another company ...).
//
// It never writes to a business table, never calls the network, never places or changes an order. It only SELECTs and calls the data layer's
// read methods (`bars.identityAudit` in report mode, `universe.identityOf`, `universe.symbols`) and the router's `status()`.
//   check = { id, severity: 'error' | 'warn' | 'info', title, run(db, ctx) → { count, sample: string[] (at most 5, symbols, ids, days, numbers) } }
//   ctx   = { today (New York date), lastSession (calendar-rules.lastCompletedSession(now, 30)), nowMs, data, router }
// run() runs every check inside its own try/catch: one broken check becomes a warning and never hides the others.
// health() is called every 5 seconds by the worker: it returns ONLY a summary cached from the last run and runs no query.
const { nyDate } = require('./features/ny-time');
const { lastCompletedSession, prevTradingDay } = require('./features/calendar-rules');
const { addDays } = require('./features/ny-time');

const SAMPLE = 5;
const DAY_MS = 86400000;
const LIVE = "('paper-internal','broker-paper')";

const out = (rows, fmt) => ({ count: rows.length, sample: rows.slice(0, SAMPLE).map(fmt) });
const lastSessions = (last, n) => { const a = [last]; while (a.length < n) a.push(prevTradingDay(a.at(-1))); return a; };
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

const CHECKS = Object.freeze([
  { id: 'exit_overdue', severity: 'error', title: 'Open broker positions past their exit day with no exit fill (D1)',
    run: (db, ctx) => out(db.stmt(`SELECT symbol, exit_day AS exitDay FROM paper_position WHERE source = 'broker-paper' AND status = 'open'
      AND fill_entry_price IS NOT NULL AND fill_exit_price IS NULL AND exit_day < ? ORDER BY exit_day, id`).all(ctx.lastSession), r => `${r.symbol} exit ${r.exitDay}`) },

  { id: 'entry_unfilled', severity: 'error', title: 'Open broker positions with no entry fill after their entry session (B8)',
    run: (db, ctx) => out(db.stmt(`SELECT symbol, entry_day AS entryDay FROM paper_position WHERE source = 'broker-paper' AND status = 'open'
      AND fill_entry_price IS NULL AND entry_day < ? ORDER BY entry_day, id`).all(ctx.lastSession), r => `${r.symbol} entry ${r.entryDay}`) },

  { id: 'closed_no_benchmark', severity: 'error', title: 'Closed live positions with no benchmark return (B3)',
    run: db => out(db.stmt(`SELECT symbol FROM paper_position WHERE status = 'closed' AND source IN ${LIVE} AND benchmark_return IS NULL ORDER BY id`).all(), r => r.symbol) },

  { id: 'data_cycle_failing', severity: 'error', title: 'The daily data cycle is failing (B1)',
    run: (db, ctx) => {
      const ev = db.stmt("SELECT at FROM engine_event WHERE message = 'data cycle failed' AND at >= ? ORDER BY at DESC LIMIT 50").all(ctx.nowMs - DAY_MS)
        .map(r => `cycle failed ${new Date(r.at).toISOString().slice(0, 16)}Z`);
      const runs = db.stmt(`SELECT r.trade_day AS day FROM run r JOIN run_stage s ON s.run_id = r.run_id AND s.stage = 'ingest'
        WHERE r.trade_day <= ? AND r.state != 'ingested' AND s.attempts >= 3 ORDER BY r.trade_day`).all(ctx.lastSession).map(r => `run ${r.day}`);
      const all = [...ev, ...runs];
      return { count: all.length, sample: all.slice(0, SAMPLE) };
    } },

  { id: 'history_stuck', severity: 'error', title: 'Deep-history rows stuck in failed or readjust for more than a day (B6)',
    run: (db, ctx) => out(db.stmt("SELECT symbol FROM bar_history WHERE status IN ('failed','readjust') AND (fetched_at IS NULL OR fetched_at < ?) ORDER BY symbol").all(ctx.nowMs - DAY_MS), r => r.symbol) },

  { id: 'identity_mismatch', severity: 'error', title: 'Stored series that are another company or miss their membership (B2)',
    run: (db, ctx) => {
      const bars = ctx.data?.bars, uni = ctx.data?.universe;
      if (!bars?.identityAudit || !uni?.identityOf) return { count: 0, sample: [] };
      return out(bars.identityAudit({ identity: s => uni.identityOf(s) }), r => r.symbol);   // report mode: never `apply`
    } },

  { id: 'price_jump_unexplained', severity: 'warn', title: 'A current member moved more than 40% in one session in the last 5 stored sessions (B6, B7)',
    run: (db, ctx) => {
      const syms = ctx.data?.universe?.symbols;
      if (!syms) return { count: 0, sample: [] };
      const q = db.stmt('SELECT day, adj_close AS adj FROM bar WHERE symbol = ? ORDER BY day DESC LIMIT 6'), hits = [];
      for (const { symbol } of syms()) {
        const b = q.all(symbol);
        for (let i = 0; i + 1 < b.length; i++) {
          if (!(b[i].adj > 0) || !(b[i + 1].adj > 0)) continue;
          const chg = b[i].adj / b[i + 1].adj - 1;
          if (Math.abs(chg) > 0.4) hits.push({ symbol, day: b[i].day, chg });
        }
      }
      return out(hits, h => `${h.symbol} ${h.day} ${h.chg >= 0 ? '+' : '-'}${Math.round(Math.abs(h.chg) * 100)}%`);
    } },

  { id: 'membership_no_bars', severity: 'warn', title: 'Index members with no bar inside their membership (the true count for G24)',
    run: db => {
      // membership comes from QUARTERLY snapshots, so the span ends one quarter (100 days, the same slack as features/identity.js) after the last snapshot;
      // a symbol seen in one snapshot dated on a holiday has a span of one date and would otherwise be flagged for no reason
      const q = db.stmt('SELECT 1 AS x FROM bar WHERE symbol = ? AND day >= ? AND day <= ? LIMIT 1'), none = [];
      for (const r of db.stmt(`SELECT m.symbol AS symbol, MIN(s.as_of) AS f, MAX(s.as_of) AS l FROM universe_member m JOIN universe_snapshot s ON s.id = m.snapshot_id
        WHERE s.status = 'ok' GROUP BY m.symbol ORDER BY m.symbol`).all()) if (!q.get(r.symbol, r.f, addDays(r.l, 100))) none.push(r.symbol);
      return out(none, s => s);
    } },

  { id: 'shadow_late', severity: 'warn', title: 'A shadow day was logged late within the last 5 sessions (B1)',
    run: (db, ctx) => {
      const from = lastSessions(ctx.lastSession, 5).at(-1);
      return out(db.stmt('SELECT DISTINCT day FROM shadow_day WHERE late = 1 AND day >= ? ORDER BY day').all(from), r => r.day);
    } },

  { id: 'entry_window_missed', severity: 'warn', title: 'Sessions the router could not enter because jarvis was not up in the first 30 minutes (D1)',
    run: (db, ctx) => {
      if (ctx.router?.options?.enabled !== true) return { count: 0, sample: [] };
      const days = lastSessions(ctx.lastSession, 5);
      return out(db.stmt(`SELECT DISTINCT c.entry_day AS day FROM candidate c JOIN shadow_day s ON s.day = c.day AND s.scoring_build = c.scoring_build
        WHERE c.scoring_build = 'rev-v1.0' AND c.in_basket = 1 AND s.late = 0 AND c.entry_day IN (${days.map(() => '?').join(',')})
        AND NOT EXISTS (SELECT 1 FROM paper_position p WHERE p.source = 'broker-paper' AND p.entry_day = c.entry_day AND p.scoring_build NOT LIKE 'sbx-%')
        ORDER BY c.entry_day`).all(...days), r => r.day);
    } },

  { id: 'ledger_vs_broker', severity: 'error', title: 'The ledger and the Alpaca paper account hold different quantities (B8)',
    run: (db, ctx) => {
      const cmp = ctx.router?.status?.()?.brokerCompare;
      if (!cmp) return { count: 0, sample: ['not measured yet'] };
      return out(Array.isArray(cmp.diffs) ? cmp.diffs : [], d => `${d.symbol} ledger ${d.ledgerQty} broker ${d.brokerQty}`);
    } },

  { id: 'broker_only', severity: 'info', title: 'Symbols the Alpaca account holds that no StockMan position explains (older orders of the account; not an error)',
    run: (db, ctx) => {
      const list = ctx.router?.status?.()?.brokerCompare?.brokerOnly;
      return out(Array.isArray(list) ? list : [], b => `${b.symbol} ${b.qty}`);
    } },
]);

function createSelfcheck({ getDb, data = null, router = null, now = Date.now, opts = {} } = {}) {
  if (typeof getDb !== 'function') throw new TypeError('selfcheck needs getDb');
  const o = { autoRun: true, everyMin: 10, firstMs: 90000, setTimer: setTimeout, clearTimer: clearTimeout, checks: CHECKS, ...opts };
  let last = null, timer = null, stopping = false;

  function run() {
    const db = getDb();
    if (!db) throw new Error('self-check: the database is not open');
    const t = now();
    const ctx = { today: nyDate(t), lastSession: lastCompletedSession(t, 30), nowMs: t, data, router };
    const checks = o.checks.map(c => {
      try {
        const r = c.run(db, ctx);
        return { id: c.id, severity: c.severity, title: c.title, count: Number(r.count) || 0, sample: (r.sample || []).slice(0, SAMPLE).map(x => String(x).slice(0, 80)) };
      } catch (err) {
        return { id: c.id, severity: 'warn', title: c.title, count: 1, sample: [`check failed: ${String(err?.message || err).slice(0, 120)}`] };
      }
    });
    const bad = sev => checks.filter(c => c.severity === sev && c.count > 0).length;
    let closedLive = null;
    try { closedLive = Number(db.stmt(`SELECT COUNT(*) AS n FROM paper_position WHERE status = 'closed' AND source IN ${LIVE}`).get().n); } catch { /* the number is optional */ }
    last = { at: t, day: ctx.today, checks, failing: bad('error'), warnings: bad('warn'), closedLive };
    return last;
  }

  // cached only: no query (the worker calls this every 5 seconds)
  function health() {
    if (!last) return { summary: 'self-check: not run yet', failing: 0, warnings: 0, at: null };
    const ids = last.checks.filter(c => c.count > 0 && (c.severity === 'error' || c.severity === 'warn')).map(c => c.id);
    return { summary: `self-check ${last.day}: ${plural(last.failing, 'error')}, ${plural(last.warnings, 'warning')}${ids.length ? ` (${ids.join(', ')})` : ''}`, failing: last.failing, warnings: last.warnings, at: last.at };
  }

  const arm = ms => {
    if (stopping) return;
    timer = o.setTimer(() => { try { run(); } catch { /* the next tick tries again; health keeps the last result */ } arm(o.everyMin * 60000); }, ms);
    timer?.unref?.();
  };
  const feature = {
    id: 'selfcheck',
    async start() { stopping = false; if (o.autoRun) arm(o.firstMs); },
    async stop() { stopping = true; if (timer != null) o.clearTimer(timer); timer = null; },
    health,
  };
  return { feature, api: { run, last: () => last } };
}

module.exports = { createSelfcheck, CHECKS };
