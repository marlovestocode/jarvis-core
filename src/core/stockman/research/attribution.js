'use strict';
// Post-trade breakdown (CL-0118): for each live paper trade, how much of the result was the market and how much the stock itself, and what the
// fills really cost. Read-only: the ledger (`paper_position`, `paper_fill`) and stored daily bars. No network, no model, no new table, no write.
// Backtest rows are never read (source backtest is a simulation, not a trade).
//
//   gross        fill exit / fill entry - 1, as the ledger stores it (raw prices; the broker's real fills for broker-paper)
//   market part  beta x SPY's return over the same entry and exit; beta from the 252 sessions BEFORE the entry day (no lookahead),
//                at least 60 shared days, otherwise beta 1 is assumed and the row says so
//   sector part  the equal-weight return of the other stocks in its GICS sector (research/sectors.js) minus SPY over the same closes: what the sector did
//                beyond the market (CL-0119). Null without a sector list.
//   own part     gross - market part - sector part (what is left: the stock itself and luck)
//   overnight    signal-day close to entry-day official open: a market move between the decision and the order, not a cost
//   entry slip   fill vs the entry day's official open, in basis points; positive = paid more. Orders go out in the first 30 minutes as market
//                orders, so this includes the price drift of those minutes, not only the spread.
//   exit slip    the exit day's official close vs the exit fill, in basis points; positive = got less
//   Fill quality is measured for broker-paper rows only: paper-internal fills are made by StockMan's own rule at stored prices, so they show none.
const { fin, mean, r4, r1, loadSeries, dailyReturns, betaOf } = require('./series');
const { addDays } = require('../features/ny-time');

const LIVE_SOURCES = ['paper-internal', 'broker-paper'];
const ASSUMED_BPS = 10;

function groupOf(row) {
  if (row.source === 'paper-internal') return 'opener (internal paper)';
  if (String(row.scoring_build).startsWith('sbx-')) return 'sandbox (Alpaca paper)';
  return 'router (Alpaca paper)';
}

function createAttribution({ getDb, sectors = null, benchmark = 'SPY', assumedBps = ASSUMED_BPS } = {}) {
  if (typeof getDb !== 'function') throw new TypeError('attribution needs getDb');
  const db = () => { const d = getDb(); if (!d) throw Object.assign(new Error('the engine is still starting'), { code: 'TRANSIENT', retryable: true }); return d; };

  function load(status, limit) {
    const d = db();
    const rows = d.stmt(`SELECT id, source, scoring_build, symbol, signal_day, entry_day, exit_day, fill_entry_price, fill_exit_price, gross_return, net_return,
        cost_bps, benchmark_return, closed_at, status FROM paper_position WHERE source IN ('paper-internal','broker-paper') AND status = ?
        AND fill_entry_price > 0 ORDER BY ${status === 'closed' ? 'closed_at DESC, id DESC' : 'entry_day DESC, id DESC'} LIMIT ?`).all(status, Math.max(1, Math.min(5000, limit)));
    return rows;
  }

  // the breakdown of a set of ledger rows. `asOf` is the last bar day, used to mark open positions.
  function breakdown(rows, { open = false } = {}) {
    if (!rows.length) return [];
    const d = db();
    const minEntry = rows.reduce((m, r) => (r.entry_day < m ? r.entry_day : m), rows[0].entry_day);
    const maxDay = open ? (d.stmt('SELECT MAX(day) AS d FROM bar WHERE symbol = ?').get(benchmark)?.d || minEntry)
      : rows.reduce((m, r) => (r.exit_day > m ? r.exit_day : m), rows[0].exit_day);
    const series = loadSeries(d, [...rows.map(r => r.symbol), benchmark], addDays(minEntry, -400), maxDay);
    const b = series.get(benchmark), bRet = b ? dailyReturns(b) : new Map();
    // peers for the sector part: every classified stock in the same sector, over the trades' span only
    const secOf = s => { try { return sectors?.sectorOf?.(s)?.sector || null; } catch { return null; } };
    let peers = new Map(), peerSeries = new Map();
    if (sectors) {
      const want = new Set(rows.map(r => secOf(r.symbol)).filter(Boolean));
      for (const [s, v] of Object.entries(sectors.map?.() || {})) if (want.has(v.sector)) { const a = peers.get(v.sector) || []; a.push(s); peers.set(v.sector, a); }
      const all = [...peers.values()].flat();
      if (all.length) peerSeries = loadSeries(d, all, addDays(minEntry, -10), maxDay);
    }
    const spanRet = (s, from, to) => { if (!s) return null; const i = s.at.get(from), j = s.at.get(to); return i !== undefined && j !== undefined && s.adj[i] > 0 ? s.adj[j] / s.adj[i] - 1 : null; };
    return rows.map(r => {
      const s = series.get(r.symbol);
      const exitDay = open ? (s ? s.day.at(-1) : null) : r.exit_day;
      const exitPrice = open ? (s ? s.close.at(-1) : null) : r.fill_exit_price;
      const gross = open ? (exitPrice > 0 ? exitPrice / r.fill_entry_price - 1 : null) : fin(r.gross_return);
      // SPY over the same span: entry-day open (on the adjusted basis) to the exit-day adjusted close, as the shadow outcomes measure it
      let bench = open ? null : fin(r.benchmark_return);
      if (bench === null && b) {
        const i = b.at.get(r.entry_day), j = exitDay ? b.at.get(exitDay) : undefined;
        if (i !== undefined && j !== undefined && b.open[i] > 0) bench = b.adj[j] / (b.open[i] * b.adj[i] / b.close[i]) - 1;
      }
      // beta from the 252 sessions before entry
      let beta = null, betaAssumed = false;
      if (s) {
        const before = new Map([...dailyReturns(s)].filter(([day]) => day < r.entry_day).slice(-252));
        const bb = new Map([...bRet].filter(([day]) => day < r.entry_day).slice(-252));
        beta = betaOf(before, bb)?.beta ?? null;
      }
      if (beta === null) { beta = 1; betaAssumed = true; }
      const market = bench === null ? null : beta * bench;
      // sector part, close before entry to exit close for both the sector's other members and SPY
      let sectorPart = null, sectorName = secOf(r.symbol);
      if (sectorName && b && exitDay) {
        const ie = b.at.get(r.entry_day), from = ie > 0 ? b.day[ie - 1] : null;
        if (from) {
          const v = (peers.get(sectorName) || []).filter(p => p !== r.symbol).map(p => spanRet(peerSeries.get(p), from, exitDay)).filter(x => fin(x) !== null);
          const sb = spanRet(b, from, exitDay);
          if (v.length >= 3 && sb !== null) sectorPart = v.reduce((t, x) => t + x, 0) / v.length - sb;
        }
      }
      const own = gross === null || market === null ? null : gross - market - (sectorPart ?? 0);
      // fill quality against the official prices (broker-paper only)
      let overnightBps = null, entrySlipBps = null, exitSlipBps = null;
      if (s) {
        const ie = s.at.get(r.entry_day);
        const is = r.signal_day ? s.at.get(r.signal_day) : undefined;
        if (ie !== undefined && is !== undefined && s.open[ie] > 0) overnightBps = (s.open[ie] / s.close[is] - 1) * 1e4;
        if (r.source === 'broker-paper') {
          if (ie !== undefined && s.open[ie] > 0) entrySlipBps = (r.fill_entry_price / s.open[ie] - 1) * 1e4;
          const ix = open ? undefined : s.at.get(r.exit_day);
          if (ix !== undefined && r.fill_exit_price > 0) exitSlipBps = (s.close[ix] / r.fill_exit_price - 1) * 1e4;
        }
      }
      const held = b && b.at.get(r.entry_day) !== undefined && exitDay && b.at.get(exitDay) !== undefined ? b.at.get(exitDay) - b.at.get(r.entry_day) + 1 : null;
      return {
        id: r.id, group: groupOf(r), source: r.source, build: r.scoring_build, symbol: r.symbol, signalDay: r.signal_day, entryDay: r.entry_day, exitDay,
        open, sessions: held, gross: r4(gross), net: open ? null : r4(fin(r.net_return)), costBps: open ? null : fin(r.cost_bps), bench: r4(bench),
        excess: gross === null || bench === null ? null : r4(gross - bench),
        beta: r4(beta), betaAssumed, market: r4(market), sector: sectorName, sectorPart: r4(sectorPart), own: r4(own),
        overnightBps: r1(overnightBps), entrySlipBps: r1(entrySlipBps), exitSlipBps: r1(exitSlipBps),
      };
    });
  }

  function summarize(list) {
    const pick = k => list.map(x => x[k]).filter(x => fin(x) !== null);
    const groups = {};
    for (const x of list) (groups[x.group] ||= []).push(x);
    const one = l => {
      const p = k => l.map(x => x[k]).filter(x => fin(x) !== null);
      const slips = l.filter(x => fin(x.entrySlipBps) !== null && fin(x.exitSlipBps) !== null).map(x => x.entrySlipBps + x.exitSlipBps);
      const entryOnly = p('entrySlipBps');
      return {
        n: l.length, meanGross: r4(mean(p('gross'))), meanExcess: r4(mean(p('excess'))), meanMarket: r4(mean(p('market'))), meanSector: r4(mean(p('sectorPart'))), meanOwn: r4(mean(p('own'))),
        winShare: p('excess').length ? r4(p('excess').filter(x => x > 0).length / p('excess').length) : null,
        meanBeta: r4(mean(p('beta'))),
        realizedRoundTripBps: slips.length ? r1(mean(slips)) : null, roundTrips: slips.length,
        meanEntrySlipBps: entryOnly.length ? r1(mean(entryOnly)) : null, entryFills: entryOnly.length,
        meanOvernightBps: p('overnightBps').length ? r1(mean(p('overnightBps'))) : null,
      };
    };
    return { all: list.length ? one(list) : null, byGroup: Object.fromEntries(Object.entries(groups).map(([k, l]) => [k, one(l)])), assumedBps, n: pick('gross').length };
  }

  // closed trades (the default) or open positions marked at the last close. `limit` caps the rows read; the summary covers them all.
  function trades({ status = 'closed', limit = 500, show = 8 } = {}) {
    const st = status === 'open' ? 'open' : 'closed';
    const list = breakdown(load(st, limit), { open: st === 'open' });
    const counts = Object.fromEntries(db().stmt(`SELECT status, COUNT(*) AS n FROM paper_position WHERE source IN ('paper-internal','broker-paper') GROUP BY status`).all().map(r => [r.status, Number(r.n)]));
    return { status: st, counts, summary: summarize(list), recent: list.slice(0, Math.max(0, Math.min(50, show))), benchmark };
  }

  return { api: { trades, breakdown, LIVE_SOURCES } };
}

module.exports = { createAttribution, ASSUMED_BPS };
