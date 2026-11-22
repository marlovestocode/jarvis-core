'use strict';
// Portfolio risk view (CL-0118): what the paper sandbox (or the router, or both) holds right now, seen as one portfolio. Read-only: open ledger
// positions, their entry fills, and stored daily bars. No network, no model, no write, no new table. It never changes a position or an order.
//
//   value       shares (from the entry fills) x the last stored close; when no share count is known, the position's planned weight is used
//   beta        each name against SPY over the last 252 sessions; the portfolio's beta is the value-weighted sum
//   volatility  annualised, from the covariance of the last 252 daily returns at today's weights (names with under 60 returns are left out and named)
//   correlation the average pairwise correlation over the last 60 sessions, and the three most correlated pairs
//   concentration largest name, largest three, "effective names" = 1 / sum of squared weights, index membership
//   tilt        value-weighted 12-1 month momentum and 60-day volatility of the book against the median S&P 500 / Nasdaq 100 stock
//   stress      today's weights replayed over every stored day since the book's shortest history began: the worst day, the worst 5 sessions,
//               and the 5th-percentile day (a 95% one-day loss), each beside SPY on the same dates. History, not a forecast.
//   sectors     weight per GICS sector (research/sectors.js, CL-0119), and the largest sector
const { fin, mean, r4, loadSeries, dailyReturns, betaOf } = require('./series');
const { addDays } = require('../features/ny-time');

const SCOPES = { sandbox: "scoring_build LIKE 'sbx-%'", router: "scoring_build NOT LIKE 'sbx-%'", all: '1 = 1' };
const median = a => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

function stdev(a) { if (a.length < 2) return null; const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)); }
function corr(a, b) {
  const n = Math.min(a.length, b.length); if (n < 20) return null;
  const x = a.slice(-n), y = b.slice(-n), mx = mean(x), my = mean(y);
  let c = 0, vx = 0, vy = 0; for (let i = 0; i < n; i++) { c += (x[i] - mx) * (y[i] - my); vx += (x[i] - mx) ** 2; vy += (y[i] - my) ** 2; }
  return vx > 0 && vy > 0 ? c / Math.sqrt(vx * vy) : null;
}

function createRisk({ getDb, data = null, sectors = null, benchmark = 'SPY', now = Date.now } = {}) {
  if (typeof getDb !== 'function') throw new TypeError('risk needs getDb');
  const db = () => { const d = getDb(); if (!d) throw Object.assign(new Error('the engine is still starting'), { code: 'TRANSIENT', retryable: true }); return d; };
  let tiltCache = null;   // the universe medians change only with a new bar day

  function holdings(d, scope) {
    const rows = d.stmt(`SELECT p.id, p.symbol, p.weight, p.quantity, p.entry_day AS entryDay, p.fill_entry_price AS entry,
        (SELECT SUM(f.quantity) FROM paper_fill f WHERE f.position_id = p.id AND f.leg = 'entry') AS filledQty
      FROM paper_position p WHERE p.source = 'broker-paper' AND p.status = 'open' AND ${SCOPES[scope]} ORDER BY p.symbol`).all();
    // one line per symbol: the router's overlapping sleeves can hold the same name several times
    const by = new Map();
    for (const r of rows) {
      const shares = fin(r.filledQty) > 0 ? r.filledQty : fin(r.quantity) > 0 ? r.quantity : null;
      const h = by.get(r.symbol);
      if (!h) { by.set(r.symbol, { symbol: r.symbol, weight: fin(r.weight), shares, entryDay: r.entryDay, cost: shares && r.entry > 0 ? shares * r.entry : null, lots: 1 }); continue; }
      h.lots++; h.weight = (h.weight || 0) + (fin(r.weight) || 0);
      if (r.entryDay < h.entryDay) h.entryDay = r.entryDay;
      h.shares = h.shares !== null && shares !== null ? h.shares + shares : null;
      h.cost = h.cost !== null && shares && r.entry > 0 ? h.cost + shares * r.entry : null;
    }
    return [...by.values()].map(h => ({ ...h, entry: h.shares && h.cost ? h.cost / h.shares : null }));
  }

  function universeTilt(d, day) {
    if (tiltCache && tiltCache.day === day && now() - tiltCache.at < 30 * 60000) return tiltCache.value;
    let syms = [];
    try { const m = data?.universe?.membersAsOf(day) || {}; syms = [...new Set([...(m.sp500?.symbols || []), ...(m.ndx100?.symbols || [])])]; } catch { syms = []; }
    const series = loadSeries(d, syms, addDays(day, -400), day);
    const moms = [], vols = [];
    for (const s of series.values()) { const f = factors(s); if (f.mom !== null) moms.push(f.mom); if (f.vol !== null) vols.push(f.vol); }
    const value = { mom: median(moms), vol: median(vols), n: series.size };
    tiltCache = { day, at: now(), value };
    return value;
  }

  // 12-1 month momentum (the return from 252 to 21 sessions ago) and 60-day annualised volatility
  function factors(s) {
    const n = s.adj.length, out = { mom: null, vol: null };
    if (n > 253) out.mom = s.adj[n - 22] / s.adj[n - 253] - 1;
    if (n > 61) { const r = []; for (let i = n - 60; i < n; i++) r.push(s.adj[i] / s.adj[i - 1] - 1); out.vol = stdev(r) * Math.sqrt(252); }
    return out;
  }

  const cache = new Map();   // scope → { at, value }: the dashboard polls every 5 s; holdings change a few times a day
  function portfolio({ scope = 'sandbox', fresh = false } = {}) {
    if (!Object.hasOwn(SCOPES, scope)) scope = 'sandbox';
    const c = cache.get(scope);
    if (!fresh && c && now() - c.at < 2 * 60000) return c.value;
    const value = measure(scope);
    cache.set(scope, { at: now(), value });
    return value;
  }

  function measure(scope) {
    const d = db();
    const held = holdings(d, scope);
    const day = d.stmt('SELECT MAX(day) AS d FROM bar WHERE symbol = ?').get(benchmark)?.d || null;
    if (!held.length || !day) return { scope, day, positions: 0, note: held.length ? 'no stored prices yet' : 'nothing is held' };
    // full stored history for the stress replay; the windows below slice what they need
    const series = loadSeries(d, [...held.map(h => h.symbol), benchmark], '2019-01-01', day);
    const b = series.get(benchmark), bRet = b ? dailyReturns(b) : new Map();
    // values and weights
    const pos = held.map(h => {
      const s = series.get(h.symbol), last = s ? s.close.at(-1) : null;
      const value = h.shares && last ? h.shares * last : null;
      return { symbol: h.symbol, entryDay: h.entryDay, lots: h.lots, shares: h.shares, last, value, plannedWeight: fin(h.weight), pnl: last && h.entry > 0 ? r4(last / h.entry - 1) : null, s };
    });
    const valued = pos.every(p => p.value !== null);
    const total = valued ? pos.reduce((t, p) => t + p.value, 0) : null;
    const wsum = pos.reduce((t, p) => t + (p.plannedWeight || 0), 0);
    for (const p of pos) p.weight = valued && total > 0 ? p.value / total : wsum > 0 ? (p.plannedWeight || 0) / wsum : 1 / pos.length;
    // per-name beta and returns
    const left = [];
    for (const p of pos) {
      const r = p.s ? dailyReturns(p.s) : new Map();
      p.ret = r;
      const last252 = new Map([...r].slice(-252)), b252 = new Map([...bRet].slice(-252));
      const bt = betaOf(last252, b252);
      p.beta = bt ? bt.beta : null;
      if (!p.s || r.size < 60) left.push(p.symbol);
    }
    const use = pos.filter(p => !left.includes(p.symbol));
    const wUse = use.reduce((t, p) => t + p.weight, 0);
    const beta = use.length ? use.reduce((t, p) => t + p.weight * (p.beta ?? 1), 0) / wUse : null;
    // aligned daily returns over the benchmark's days where every used name has a return
    const allDays = b ? b.day.slice(1) : [];
    const common = allDays.filter(dy => use.every(p => p.ret.has(dy)));
    const port = common.map(dy => use.reduce((t, p) => t + (p.weight / wUse) * p.ret.get(dy), 0));
    const spy = common.map(dy => bRet.get(dy));
    const last252 = port.slice(-252);
    const vol = last252.length >= 60 ? stdev(last252) * Math.sqrt(252) : null;
    const spyVol = spy.slice(-252).length >= 60 ? stdev(spy.slice(-252)) * Math.sqrt(252) : null;
    // diversification: weighted average of the names' own volatility over the portfolio's
    const ownVols = use.map(p => { const r = common.slice(-252).map(dy => p.ret.get(dy)); return stdev(r) * Math.sqrt(252); });
    const divRatio = vol ? use.reduce((t, p, i) => t + (p.weight / wUse) * ownVols[i], 0) / vol : null;
    // correlations over 60 sessions
    const last60 = common.slice(-60), pairs = [];
    for (let i = 0; i < use.length; i++) for (let j = i + 1; j < use.length; j++) {
      const c = corr(last60.map(dy => use[i].ret.get(dy)), last60.map(dy => use[j].ret.get(dy)));
      if (c !== null) pairs.push({ a: use[i].symbol, b: use[j].symbol, corr: r4(c) });
    }
    pairs.sort((p, q) => q.corr - p.corr);
    // concentration
    const ws = pos.map(p => p.weight).sort((x, y) => y - x);
    const eff = 1 / pos.reduce((t, p) => t + p.weight ** 2, 0);
    let indexes = null;
    try { const m = data?.universe?.membersAsOf(day) || {}; const inSp = new Set(m.sp500?.symbols || []), inNdx = new Set(m.ndx100?.symbols || []);
      indexes = { sp500: r4(pos.filter(p => inSp.has(p.symbol)).reduce((t, p) => t + p.weight, 0)), ndx100: r4(pos.filter(p => inNdx.has(p.symbol)).reduce((t, p) => t + p.weight, 0)) }; } catch { indexes = null; }
    // tilt against the median index stock
    const tilt = (() => {
      const f = use.map(p => ({ w: p.weight / wUse, ...factors(p.s) }));
      const wm = k => { const l = f.filter(x => x[k] !== null); const w = l.reduce((t, x) => t + x.w, 0); return w > 0 ? l.reduce((t, x) => t + x.w * x[k], 0) / w : null; };
      let u = null; try { u = universeTilt(d, day); } catch { u = null; }
      return { momentum: r4(wm('mom')), volatility: r4(wm('vol')), indexMedianMomentum: r4(u?.mom ?? null), indexMedianVolatility: r4(u?.vol ?? null) };
    })();
    // stress: today's weights over the shared history
    const stress = (() => {
      if (port.length < 60) return null;
      let worst = 0, wi = -1; port.forEach((x, i) => { if (x < worst) { worst = x; wi = i; } });
      let worst5 = 0, w5 = -1;
      for (let i = 4; i < port.length; i++) { const r = port.slice(i - 4, i + 1).reduce((t, x) => t * (1 + x), 1) - 1; if (r < worst5) { worst5 = r; w5 = i; } }
      const sorted = [...port].sort((x, y) => x - y), var95 = sorted[Math.floor(sorted.length * 0.05)];
      const spy5 = i => spy.slice(i - 4, i + 1).reduce((t, x) => t * (1 + x), 1) - 1;
      return {
        from: common[0], to: common.at(-1), days: port.length,
        worstDay: wi >= 0 ? { day: common[wi], ret: r4(worst), spy: r4(spy[wi]) } : null,
        worst5: w5 >= 0 ? { to: common[w5], ret: r4(worst5), spy: r4(spy5(w5)) } : null,
        var95: r4(var95), valueAtVar95: total ? Math.round(-var95 * total) : null,
      };
    })();
    return {
      scope, day, positions: pos.length, lots: pos.reduce((t, p) => t + p.lots, 0), valued, totalValue: total === null ? null : Math.round(total * 100) / 100,
      holdings: pos.map(p => ({ symbol: p.symbol, lots: p.lots, weight: r4(p.weight), value: p.value === null ? null : Math.round(p.value * 100) / 100, beta: r4(p.beta), pnl: p.pnl, entryDay: p.entryDay }))
        .sort((x, y) => y.weight - x.weight),
      beta: r4(beta), volatility: r4(vol), spyVolatility: r4(spyVol), diversificationRatio: r4(divRatio),
      avgCorrelation: pairs.length ? r4(mean(pairs.map(p => p.corr))) : null, topPairs: pairs.slice(0, 3),
      concentration: { top1: r4(ws[0]), top3: r4(ws.slice(0, 3).reduce((t, x) => t + x, 0)), effectiveNames: r4(eff), indexes },
      tilt, stress, leftOut: left,
      sectors: (() => {
        if (!sectors) return null;
        const g = new Map();
        for (const p of pos) { let s = null; try { s = sectors.sectorOf(p.symbol)?.sector || null; } catch { s = null; } const k = s || 'unknown'; const x = g.get(k) || { name: k, weight: 0, names: [] }; x.weight += p.weight; x.names.push(p.symbol); g.set(k, x); }
        const rows = [...g.values()].map(x => ({ ...x, weight: r4(x.weight) })).sort((a, b) => b.weight - a.weight);
        return rows.length && !(rows.length === 1 && rows[0].name === 'unknown') ? rows : null;
      })(),
      note: 'Paper money. Measured on stored daily closes; history is not a forecast.',
    };
  }

  return { api: { portfolio, SCOPES: Object.keys(SCOPES) } };
}

module.exports = { createRisk };
