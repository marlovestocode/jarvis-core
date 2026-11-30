'use strict';
// Stock insight (CL-0116): read-only facts about one stock, and the breadth of the whole index, from the engine's OWN database. No network, no model,
// no new table: every number is computed from stored daily bars, the earnings calendar, the cost sampler, the shadow candidates, the sandbox ledger and the
// research file. It places no order and feeds no strategy. Words for jarvis are built in jarvis/tools.js; this module returns numbers only.
//   stock({ symbol }) → { found, symbol, day, close, ret{d1,d5,m1,m3,m6,y1}, spy{...}, avg50, avg200, hi52, lo52, vol20, dollarVol20, indexes, earnings, spreadBps, shadow, research, held }
//   market()          → { day, members, up, down, flat, above50, above200, newHighs, newLows, avgRet, gainers, losers, spy, earningsSoon }  (cached per bar day)
const { addDays } = require('../features/ny-time');
const { nextTradingDay } = require('../features/calendar-rules');
const { regimeSeries, breadthState, label: regimeLabel, spyImpliedVol } = require('./regime');

const SYMBOL = /^[A-Z][A-Z0-9.\-]{0,9}$/;
const fin = x => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const ret = (a, n) => (a.length > n && a[a.length - 1 - n] > 0 ? a[a.length - 1] / a[a.length - 1 - n] - 1 : null);
const avg = (a, n) => (a.length >= n ? a.slice(-n).reduce((s, x) => s + x, 0) / n : null);
const median = a => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const r4 = x => (fin(x) === null ? null : Math.round(x * 1e4) / 1e4);

function stdev(a) {
  if (a.length < 2) return null;
  const m = a.reduce((s, x) => s + x, 0) / a.length;
  return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1));
}

// one symbol's series, oldest first: adjusted close for returns and averages, raw high/low/close for the price range a person would recognise
function shape(rows) {
  const s = { day: [], adj: [], close: [], high: [], low: [], volume: [] };
  for (const r of rows) {
    if (![r.a, r.c].every(x => fin(x) !== null && x > 0)) continue;
    s.day.push(r.day); s.adj.push(r.a); s.close.push(r.c); s.high.push(fin(r.h) ?? r.c); s.low.push(fin(r.l) ?? r.c); s.volume.push(fin(r.v) ?? 0);
  }
  return s;
}

function factors(s) {
  const n = s.adj.length;
  if (!n) return null;
  const y = Math.min(n, 252), daily = [];
  for (let i = Math.max(1, n - 20); i < n; i++) daily.push(s.adj[i] / s.adj[i - 1] - 1);
  const sd = stdev(daily);
  let dv = 0; const k = Math.min(n, 20); for (let i = n - k; i < n; i++) dv += s.close[i] * s.volume[i];
  return {
    day: s.day[n - 1], close: s.close[n - 1], sessions: n,
    ret: { d1: r4(ret(s.adj, 1)), d5: r4(ret(s.adj, 5)), m1: r4(ret(s.adj, 21)), m3: r4(ret(s.adj, 63)), m6: r4(ret(s.adj, 126)), y1: r4(ret(s.adj, 252)) },
    avg50: avg(s.adj, 50), avg200: avg(s.adj, 200), adj: s.adj[n - 1],
    hi52: Math.max(...s.high.slice(-y)), lo52: Math.min(...s.low.slice(-y)),
    vol20: sd === null ? null : r4(sd * Math.sqrt(252)), dollarVol20: k ? dv / k : null,
  };
}

// the stock's move around each past report: 'pre' = close before to close of the report day; 'after' = report-day close to next close;
// 'unknown' (most history has no timing tag) = close before to the close after, a two-day window that covers both cases
function earningsMoves(series, reports) {
  const out = [];
  for (const r of reports) {
    const i = series.day.findIndex(d => d >= r.day);
    if (i < 1) continue;
    const a = r.timing === 'after' ? i : i - 1, b = r.timing === 'pre' ? i : i + 1;
    if (b >= series.adj.length) continue;
    out.push({ day: r.day, timing: r.timing || 'unknown', move: r4(series.adj[b] / series.adj[a] - 1) });
  }
  return out;
}

// what the options market prices for the next report: the at-the-money straddle of the first expiry on or after the reaction day, as a share of the
// price. Only the 20 underlyings the options sampler covers; indicative feed, not the consolidated tape.
function impliedMove(db, symbol, reactionDay) {
  try {
    const day = db.stmt('SELECT MAX(day) AS d FROM option_sample WHERE underlying = ?').get(symbol)?.d;
    if (!day) return null;
    const exp = db.stmt('SELECT MIN(expiry) AS e FROM option_sample WHERE underlying = ? AND day = ? AND expiry >= ?').get(symbol, day, reactionDay)?.e;
    if (!exp) return null;
    const rows = db.stmt(`SELECT kind, strike, mid, under_price AS u FROM option_sample WHERE underlying = ? AND day = ? AND expiry = ?
      AND sampled_at = (SELECT MAX(sampled_at) FROM option_sample WHERE underlying = ? AND day = ? AND expiry = ?)`).all(symbol, day, exp, symbol, day, exp);
    const by = new Map();
    for (const r of rows) { const k = by.get(r.strike) || {}; k[r.kind] = r; by.set(r.strike, k); }
    let best = null;
    for (const [k, v] of by) if (v.call && v.put && v.call.mid > 0 && v.put.mid > 0 && (!best || Math.abs(k - v.call.u) < Math.abs(best.k - best.v.call.u))) best = { k, v };
    if (!best) return null;
    return { day, expiry: exp, strike: best.k, move: r4((best.v.call.mid + best.v.put.mid) / best.v.call.u) };
  } catch { return null; }
}

function createInsight({ data, getDb, research = null, sectors = null, benchmark = 'SPY', now = Date.now } = {}) {
  if (!data || typeof getDb !== 'function') throw new TypeError('insight needs the data layer and getDb');
  const db = () => { const d = getDb(); if (!d) throw Object.assign(new Error('the engine is still starting'), { code: 'TRANSIENT', retryable: true }); return d; };
  const BARS = 'SELECT symbol, day, adj_close AS a, close AS c, high AS h, low AS l, volume AS v FROM bar WHERE day >= ? AND day <= ? AND symbol IN (SELECT value FROM json_each(?)) ORDER BY symbol, day';
  const series = (day, symbols) => {
    const by = new Map();
    for (const r of db().stmt(BARS).all(addDays(day, -380), day, JSON.stringify(symbols))) { let a = by.get(r.symbol); if (!a) by.set(r.symbol, a = []); a.push(r); }
    return new Map([...by].map(([k, rows]) => [k, shape(rows)]));
  };
  const members = day => {
    const m = data.universe.membersAsOf(day) || {}, out = new Map();
    for (const k of ['sp500', 'ndx100']) if (m[k]?.symbols) for (const s of m[k].symbols) out.set(s, [...(out.get(s) || []), k === 'sp500' ? 'S&P 500' : 'Nasdaq 100']);
    return out;
  };
  const tryGet = (sql, ...a) => { try { return db().stmt(sql).get(...a) || null; } catch { return null; } };
  const tryAll = (sql, ...a) => { try { return db().stmt(sql).all(...a) || []; } catch { return []; } };
  const longSeries = symbol => { const s = { day: [], adj: [] }; for (const r of db().stmt('SELECT day, adj_close AS a FROM bar WHERE symbol = ? AND adj_close > 0 ORDER BY day').all(symbol)) { s.day.push(r.day); s.adj.push(r.a); } return s; };
  const sectorOf = s => { try { return sectors?.sectorOf?.(s) || null; } catch { return null; } };
  const retN = (x, n) => (x && x.adj.length > n ? x.adj[x.adj.length - 1] / x.adj[x.adj.length - 1 - n] - 1 : null);

  function stock({ symbol } = {}) {
    const sym = String(symbol || '').trim().toUpperCase().replace(/^\$/, '');
    if (!SYMBOL.test(sym)) return { found: false, symbol: sym, reason: 'not a ticker symbol' };
    const day = data.bars.lastBarDay();
    if (!day) return { found: false, symbol: sym, reason: 'no prices are stored yet' };
    const all = series(day, sym === benchmark ? [sym] : [sym, benchmark]);
    const f = all.get(sym) ? factors(all.get(sym)) : null;
    if (!f) return { found: false, symbol: sym, reason: 'no stored prices for this symbol (StockMan covers the S&P 500 and Nasdaq 100)' };
    const b = all.get(benchmark) ? factors(all.get(benchmark)) : null;
    const today = f.day;
    const last = tryGet("SELECT report_day AS day, eps, eps_forecast AS forecast, surprise_pct AS surprise, fiscal_quarter AS quarter FROM earnings_event WHERE symbol = ? AND kind = 'actual' AND report_day <= ? ORDER BY report_day DESC LIMIT 1", sym, today);
    const next = tryGet('SELECT report_day AS day, timing, eps_forecast AS forecast FROM earnings_event WHERE symbol = ? AND report_day > ? ORDER BY report_day LIMIT 1', sym, today);
    const beats = tryAll("SELECT surprise_pct AS s FROM earnings_event WHERE symbol = ? AND kind = 'actual' AND surprise_pct IS NOT NULL ORDER BY report_day DESC LIMIT 8", sym).map(r => r.s).filter(x => fin(x) !== null);
    const spreads = tryAll("SELECT spread_bps AS b FROM spread_sample WHERE symbol = ? AND status = 'ok' AND spread_bps IS NOT NULL ORDER BY sampled_at DESC LIMIT 20", sym).map(r => r.b).filter(x => fin(x) !== null);
    // the momentum rule keeps no single rank: its row holds one per variant (learning/shadow.js), so the 12-month variant stands for it here
    const variantRank = v => { try { const j = JSON.parse(v || 'null'); const x = j?.mom252 || Object.values(j || {})[0]; return x ? { rank: fin(x.rank), inBasket: Boolean(x.inBasket), variant: j?.mom252 ? 'mom252' : Object.keys(j)[0] } : null; } catch { return null; } };
    const shadow = tryAll(`SELECT c.scoring_build AS build, c.day, c.eligible, c.rank, c.in_basket AS inBasket, c.variants, (SELECT COUNT(*) FROM candidate x WHERE x.day = c.day AND x.scoring_build = c.scoring_build AND x.eligible = 1) AS of
      FROM candidate c WHERE c.symbol = ? AND c.day = (SELECT MAX(day) FROM candidate WHERE symbol = ?) ORDER BY c.scoring_build`, sym, sym)
      .map(r => { const v = fin(r.rank) === null ? variantRank(r.variants) : null; return { build: r.build, day: r.day, eligible: Boolean(r.eligible), rank: v ? v.rank : fin(r.rank), of: fin(r.of), inBasket: v ? v.inBasket : Boolean(r.inBasket), variant: v?.variant ?? null }; });
    const pos = tryGet("SELECT quantity, entry_day AS entryDay, COALESCE(fill_entry_price, expected_entry_price) AS entry FROM paper_position WHERE symbol = ? AND status = 'open' AND scoring_build LIKE 'sbx-%' ORDER BY id DESC LIMIT 1", sym);
    let rs = null;
    try { const L = research?.latest?.()?.latest; const p = L?.picks?.find(x => x.symbol === sym); if (L) rs = { day: L.day, pick: p ? { rank: p.rank, of: L.picks.length, growth: p.growth, margin: p.margin } : null }; } catch { /* no research file */ }
    const memMap = (() => { try { return members(today); } catch { return new Map(); } })();
    const mem = memMap.get(sym) || [];
    // sector: the stock against an equal-weight average of the other index members in its sector
    const sec = sectorOf(sym);
    let sector = null;
    if (sec) {
      const peers = [...memMap.keys()].filter(p => p !== sym && sectorOf(p)?.sector === sec.sector);
      const ps = peers.length ? series(today, peers) : new Map();
      const avgRet = n => { const v = peers.map(p => retN(ps.get(p), n)).filter(x => fin(x) !== null); return v.length ? r4(v.reduce((t, x) => t + x, 0) / v.length) : null; };
      const m3 = peers.map(p => retN(ps.get(p), 63)).filter(x => fin(x) !== null);
      const mine = f.ret.m3;
      sector = { name: sec.sector, industry: sec.industry, scheme: sec.scheme, peers: peers.length, ret: { d5: avgRet(5), m1: avgRet(21), m3: avgRet(63) },
        rankM3: fin(mine) === null ? null : m3.filter(x => x > mine).length + 1, ofM3: m3.length + 1 };
    }
    // fundamentals from the research agent's nightly SEC pass (the same quarter for every company)
    let fundamentals = null;
    try { const F = research?.latest?.()?.fundamentals; const x = F?.bySymbol?.[sym]; if (x) fundamentals = { period: F.period, day: F.day, growth: x.growth, margin: x.margin }; } catch { fundamentals = null; }
    // past earnings moves, and the move the options market prices for the next report
    let moves = null, implied = null;
    try {
      const reps = tryAll("SELECT report_day AS day, timing FROM earnings_event WHERE symbol = ? AND kind = 'actual' AND report_day <= ? ORDER BY report_day DESC LIMIT 8", sym, today);
      const mv = earningsMoves(longSeries(sym), reps);
      if (mv.length) moves = { n: mv.length, avgAbs: r4(mv.reduce((t, x) => t + Math.abs(x.move), 0) / mv.length), maxAbs: r4(Math.max(...mv.map(x => Math.abs(x.move)))), last: mv.slice(0, 4) };
      if (next) implied = impliedMove(db(), sym, next.timing === 'pre' ? next.day : nextTradingDay(next.day));
    } catch { /* optional parts */ }
    return {
      found: true, symbol: sym, day: today, close: f.close, sessions: f.sessions, ret: f.ret, spy: b && sym !== benchmark ? b.ret : null,
      avg50: f.avg50, avg200: f.avg200, vsAvg50: f.avg50 ? r4(f.adj / f.avg50 - 1) : null, vsAvg200: f.avg200 ? r4(f.adj / f.avg200 - 1) : null,
      hi52: f.hi52, lo52: f.lo52, offHigh: r4(f.close / f.hi52 - 1), vol20: f.vol20, dollarVol20: f.dollarVol20, indexes: mem,
      earnings: { last, next, beatRate: beats.length ? { beats: beats.filter(x => x > 0).length, of: beats.length } : null, moves, implied },
      sector, fundamentals,
      spreadBps: spreads.length ? r4(median(spreads)) : null, shadow, research: rs,
      held: pos ? { quantity: pos.quantity, entryDay: pos.entryDay, entry: pos.entry, pnl: pos.entry > 0 ? r4(f.close / pos.entry - 1) : null } : null,
    };
  }

  let cache = null;   // { day, at, value }: breadth changes only with a new bar day
  function market() {
    const day = data.bars.lastBarDay();
    if (!day) return null;
    if (cache && cache.day === day && now() - cache.at < 30 * 60000) return cache.value;
    const mem = members(day), syms = [...mem.keys()];
    const all = series(day, [...syms, benchmark]);
    let up = 0, down = 0, flat = 0, a50 = 0, a200 = 0, n50 = 0, n200 = 0, hi = 0, lo = 0, sum = 0, n = 0;
    const moves = [];
    for (const s of syms) {
      const x = all.get(s); if (!x || x.day.at(-1) !== day) continue;
      const f = factors(x); if (!f || f.ret.d1 === null) continue;
      n++; sum += f.ret.d1; moves.push({ symbol: s, d1: f.ret.d1 });
      if (f.ret.d1 > 0.0005) up++; else if (f.ret.d1 < -0.0005) down++; else flat++;
      if (f.avg50) { n50++; if (f.adj > f.avg50) a50++; }
      if (f.avg200) { n200++; if (f.adj > f.avg200) a200++; }
      if (f.sessions >= 200) { const prevHi = Math.max(...x.high.slice(-253, -1)), prevLo = Math.min(...x.low.slice(-253, -1)); if (x.high.at(-1) >= prevHi) hi++; if (x.low.at(-1) <= prevLo) lo++; }
    }
    moves.sort((p, q) => q.d1 - p.d1 || (p.symbol < q.symbol ? -1 : 1));
    // sector breadth: equal-weight day and month moves and the share above the 200-day average, per sector
    const bySector = new Map();
    for (const s of syms) {
      const sec = sectorOf(s); if (!sec) continue;
      const x = all.get(s); if (!x || x.day[x.day.length - 1] !== day) continue;
      const f = factors(x); if (!f) continue;
      const g = bySector.get(sec.sector) || { n: 0, d1: [], m1: [], a200: 0, n200: 0 };
      g.n++; if (f.ret.d1 !== null) g.d1.push(f.ret.d1); if (f.ret.m1 !== null) g.m1.push(f.ret.m1);
      if (f.avg200) { g.n200++; if (f.adj > f.avg200) g.a200++; }
      bySector.set(sec.sector, g);
    }
    const mAvg = a => (a.length ? r4(a.reduce((t, x) => t + x, 0) / a.length) : null);
    const sectorRows = [...bySector].map(([name, g]) => ({ name, n: g.n, d1: mAvg(g.d1), m1: mAvg(g.m1), above200: g.n200 ? r4(g.a200 / g.n200) : null }))
      .sort((p, q) => (q.m1 ?? -9) - (p.m1 ?? -9));
    // the regime label for the day (research/regime.js)
    let regime = null;
    try {
      const rs = regimeSeries(longSeries(benchmark)).get(day) || {};
      const br = breadthState(n200 ? a200 / n200 : null);
      const iv = spyImpliedVol(db());
      regime = { day, trend: rs.trend ?? null, vol: r4(rs.vol ?? null), volPct: r4(rs.volPct ?? null), volState: rs.volState ?? null, breadth: br,
        impliedVol: iv ? r4(iv.iv) : null, impliedDay: iv ? iv.day : null, label: regimeLabel({ trend: rs.trend, volState: rs.volState, breadth: br }) };
    } catch { regime = null; }
    const b = all.get(benchmark) ? factors(all.get(benchmark)) : null;
    let end = day; for (let i = 0; i < 5; i++) end = nextTradingDay(end);
    const soon = tryAll("SELECT symbol, report_day AS day FROM earnings_event WHERE report_day > ? AND report_day <= ? AND symbol IN (SELECT value FROM json_each(?)) GROUP BY symbol ORDER BY report_day, symbol", day, end, JSON.stringify(syms));
    const value = {
      day, members: syms.length, counted: n, up, down, flat,
      above50: n50 ? r4(a50 / n50) : null, above200: n200 ? r4(a200 / n200) : null, newHighs: hi, newLows: lo, avgRet: n ? r4(sum / n) : null,
      gainers: moves.slice(0, 5), losers: moves.slice(-5).reverse(),
      spy: b ? { close: b.close, ret: b.ret, offHigh: r4(b.close / b.hi52 - 1), vsAvg200: b.avg200 ? r4(b.adj / b.avg200 - 1) : null } : null,
      earningsSoon: { until: end, count: soon.length, symbols: soon.slice(0, 12).map(r => r.symbol) },
      sectors: sectorRows.length ? sectorRows : null, regime,
    };
    cache = { day, at: now(), value };
    return value;
  }

  return { api: { stock, market } };
}

module.exports = { createInsight, factors, shape, earningsMoves, impliedMove };
