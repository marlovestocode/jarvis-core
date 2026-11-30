'use strict';
// The research screen "research-v1" (CL-0103). Pure code, no network, no model: every number comes from prices and SEC filings. It is NOT one of the
// pre-registered rules, it is not evidence of an edge, and its picks place no order: they are logged and forward-tested against SPY (research/index.js),
// and only a measured, repeated result could ever earn them a place in a strategy (that needs the user's decision, vault note 04 D33).
// A stock is eligible when it has a full year of prices, trades above USD 5 and above USD 20 million a day on average (20 sessions), sits above its 200-session
// average (trend gate), and has SEC revenue for the latest quarter and the same quarter a year before. The score is a fixed-weight sum of z-scores among the
// eligible stocks: revenue growth year on year 0.35, 12-1 month price momentum 0.30, net margin 0.20, low volatility 0.15. The weights are choices, written
// here once and never tuned on results. A missing margin counts as neutral (0).
const BUILD = 'research-v1';
const WEIGHTS = Object.freeze({ growth: 0.35, momentum: 0.30, margin: 0.20, lowVol: 0.15 });
const LIMITS = Object.freeze({ minPrice: 5, minDollarVol: 20e6, growthClip: [-0.5, 2], marginClip: [-0.5, 0.6], topN: 10, minBars: 253 });

const clip = (x, [lo, hi]) => Math.min(hi, Math.max(lo, x));
const fin = x => (typeof x === 'number' && Number.isFinite(x) ? x : null);

// arrays oldest → newest. Needs minBars sessions. 12-1 momentum: return from 252 sessions ago to 21 sessions ago (the last month is skipped).
function priceFactors({ adj, close, volume }) {
  const n = adj.length;
  if (n < LIMITS.minBars || close.length !== n || volume.length !== n) return null;
  const last = n - 1, a = adj[last - 21], b = adj[last - 252];
  if (!(a > 0) || !(b > 0)) return null;
  let sum200 = 0; for (let i = last - 199; i <= last; i++) sum200 += adj[i];
  const rets = []; for (let i = last - 59; i <= last; i++) rets.push(adj[i] / adj[i - 1] - 1);
  const mean = rets.reduce((s, x) => s + x, 0) / rets.length;
  const vol60 = Math.sqrt(rets.reduce((s, x) => s + (x - mean) ** 2, 0) / (rets.length - 1));
  let dv = 0; for (let i = last - 19; i <= last; i++) dv += close[i] * volume[i];
  if (![a / b - 1, vol60, dv].every(Number.isFinite)) return null;
  return { price: close[last], mom: a / b - 1, aboveTrend: adj[last] > sum200 / 200, vol60, dollarVol20: dv / 20 };
}

function zscores(values) {
  const n = values.length;
  if (!n) return [];
  const m = values.reduce((s, x) => s + x, 0) / n, sd = Math.sqrt(values.reduce((s, x) => s + (x - m) ** 2, 0) / n);
  return values.map(x => (sd > 0 ? (x - m) / sd : 0));
}

// rows: [{ symbol, price, mom, aboveTrend, vol60, dollarVol20, growth, margin, earnings? }] (fields may be null) → { picks, counts }
function rank(rows, { topN = LIMITS.topN } = {}) {
  const counts = { considered: rows.length, noPrices: 0, penny: 0, illiquid: 0, belowTrend: 0, noFilings: 0, eligible: 0 };
  const ok = [];
  for (const r of rows) {
    if (fin(r.mom) === null || fin(r.vol60) === null || fin(r.price) === null) { counts.noPrices++; continue; }
    if (r.price < LIMITS.minPrice) { counts.penny++; continue; }
    if (!(r.dollarVol20 >= LIMITS.minDollarVol)) { counts.illiquid++; continue; }
    if (!r.aboveTrend) { counts.belowTrend++; continue; }
    if (fin(r.growth) === null) { counts.noFilings++; continue; }
    ok.push(r);
  }
  counts.eligible = ok.length;
  if (!ok.length) return { picks: [], counts };
  const zg = zscores(ok.map(r => clip(r.growth, LIMITS.growthClip))), zm = zscores(ok.map(r => r.mom)), zv = zscores(ok.map(r => -r.vol60));
  const mi = ok.map((r, i) => (fin(r.margin) === null ? i : -1)).filter(i => i >= 0);
  const zq = zscores(ok.map(r => (fin(r.margin) === null ? 0 : clip(r.margin, LIMITS.marginClip))));
  for (const i of mi) zq[i] = 0;
  const scored = ok.map((r, i) => ({ ...r, score: WEIGHTS.growth * zg[i] + WEIGHTS.momentum * zm[i] + WEIGHTS.margin * zq[i] + WEIGHTS.lowVol * zv[i] }));
  scored.sort((a, b) => (b.score - a.score) || (a.symbol < b.symbol ? -1 : 1));
  return { picks: scored.slice(0, topN).map((r, i) => ({ rank: i + 1, symbol: r.symbol, score: Math.round(r.score * 1e4) / 1e4, growth: r.growth, margin: fin(r.margin), mom: r.mom, vol60: r.vol60, price: r.price, earnings: Boolean(r.earnings) })), counts };
}

module.exports = { BUILD, WEIGHTS, LIMITS, priceFactors, zscores, rank };
