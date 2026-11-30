'use strict';
// Shared read helpers for the trade breakdown, the scoreboard and the risk view (CL-0118). Read-only SELECTs on the engine's own `bar` table,
// no network, no model. Adjusted closes for returns (dividends and splits included), raw open and close for comparing with real fills.
const fin = x => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const mean = a => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
const r4 = x => (fin(x) === null ? null : Math.round(x * 1e4) / 1e4);
const r1 = x => (fin(x) === null ? null : Math.round(x * 10) / 10);

// symbol → { day[], adj[], open[], close[] } oldest first, between from and to (inclusive). Rows with a non-positive price are skipped.
function loadSeries(db, symbols, from, to) {
  const out = new Map();
  if (!symbols.length) return out;
  const rows = db.stmt(`SELECT symbol, day, open AS o, close AS c, adj_close AS a FROM bar WHERE day >= ? AND day <= ?
    AND symbol IN (SELECT value FROM json_each(?)) ORDER BY symbol, day`).all(from, to, JSON.stringify([...new Set(symbols)]));
  for (const r of rows) {
    if (!(fin(r.a) > 0) || !(fin(r.c) > 0)) continue;
    let s = out.get(r.symbol);
    if (!s) out.set(r.symbol, s = { day: [], adj: [], open: [], close: [], at: new Map() });
    s.at.set(r.day, s.day.length);
    s.day.push(r.day); s.adj.push(r.a); s.close.push(r.c); s.open.push(fin(r.o) > 0 ? r.o : null);
  }
  return out;
}

// daily adjusted returns keyed by the day they end on
function dailyReturns(s) {
  const m = new Map();
  for (let i = 1; i < s.adj.length; i++) m.set(s.day[i], s.adj[i] / s.adj[i - 1] - 1);
  return m;
}

// beta and correlation of a stock's daily returns against the benchmark's, over the days both have. null with fewer than `min` shared days.
function betaOf(stock, bench, { min = 60 } = {}) {
  const xs = [], ys = [];
  for (const [d, y] of stock) { const x = bench.get(d); if (x !== undefined) { xs.push(x); ys.push(y); } }
  if (xs.length < min) return null;
  const mx = mean(xs), my = mean(ys);
  let cov = 0, vx = 0, vy = 0;
  for (let i = 0; i < xs.length; i++) { cov += (xs[i] - mx) * (ys[i] - my); vx += (xs[i] - mx) ** 2; vy += (ys[i] - my) ** 2; }
  if (!(vx > 0) || !(vy > 0)) return null;
  return { beta: cov / vx, corr: cov / Math.sqrt(vx * vy), n: xs.length };
}

// keep one value per non-overlapping 5-session window: entries are [day, value] sorted by day; the first is kept, then every 5th session after it.
// `sessionIndex` maps a day to its position in the trading calendar so missing days do not shift the grid.
function nonOverlapping(entries, sessionIndex, step = 5) {
  const out = [];
  let next = -Infinity;
  for (const [day, v] of entries) {
    const i = sessionIndex(day);
    if (i === null) continue;
    if (i >= next) { out.push([day, v]); next = i + step; }
  }
  return out;
}

module.exports = { fin, mean, r4, r1, loadSeries, dailyReturns, betaOf, nonOverlapping };
