'use strict';
// Market regime (CL-0119): a plain label for the state of the market on each stored day, from SPY's own stored closes, the share of index members above
// their 200-day average, and SPY's option implied volatility from the options sampler (no new fetch; Yahoo's ^VIX is not used because the provider's
// symbol rule refuses it and the allowlist work is not worth a label). Fixed rules, written before any result, never tuned:
//   trend    SPY's adjusted close above its 200-day average → 'uptrend', else 'downtrend' (null with under 200 sessions)
//   vol      SPY's 20-day realised volatility, annualised, ranked against every 20-day window stored before that day:
//            below the 33rd percentile 'calm', above the 80th 'stressed', else 'normal' (null with under 250 windows of history)
//   breadth  share of members above their 200-day average: above 60% 'broad', below 40% 'narrow', else 'mixed'
// It labels; it does not predict, and nothing trades on it.
const { fin, mean } = require('./series');

function stdev(a) { if (a.length < 2) return null; const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)); }

// SPY series { day[], adj[] } oldest first → Map day → { trend, vol, volPct, volState }
function regimeSeries(s) {
  const out = new Map(), vols = [];
  let sum200 = 0;
  for (let i = 0; i < s.adj.length; i++) {
    sum200 += s.adj[i]; if (i >= 200) sum200 -= s.adj[i - 200];
    const trend = i >= 199 ? (s.adj[i] > sum200 / 200 ? 'uptrend' : 'downtrend') : null;
    let vol = null, volPct = null, volState = null;
    if (i >= 20) {
      const r = []; for (let k = i - 19; k <= i; k++) r.push(s.adj[k] / s.adj[k - 1] - 1);
      vol = stdev(r) * Math.sqrt(252);
      if (vols.length >= 250) {
        // mid-rank: equal values (within a relative 1e-9) count half, so a flat history does not read as extreme
        let below = 0, same = 0; for (const v of vols) { if (Math.abs(v - vol) <= 1e-9 * Math.max(1e-12, vol)) same++; else if (v < vol) below++; }
        volPct = (below + same / 2) / vols.length;
        volState = volPct < 0.33 ? 'calm' : volPct > 0.8 ? 'stressed' : 'normal';
      }
      vols.push(vol);
    }
    out.set(s.day[i], { trend, vol, volPct, volState });
  }
  return out;
}

const breadthState = above200 => (fin(above200) === null ? null : above200 > 0.6 ? 'broad' : above200 < 0.4 ? 'narrow' : 'mixed');

function label({ trend, volState, breadth }) {
  const parts = [trend, volState, breadth ? `${breadth} breadth` : null].filter(Boolean);
  return parts.length ? parts.join(', ') : null;
}

// SPY near-the-money implied volatility on the newest option-sample day: median IV of contracts within 2% of the price, 20 to 45 days out
function spyImpliedVol(db, underlying = 'SPY') {
  try {
    const day = db.stmt('SELECT MAX(day) AS d FROM option_sample WHERE underlying = ?').get(underlying)?.d;
    if (!day) return null;
    const ivs = db.stmt(`SELECT iv FROM option_sample WHERE underlying = ? AND day = ? AND dte BETWEEN 20 AND 45 AND iv > 0
      AND ABS(strike / under_price - 1) < 0.02`).all(underlying, day).map(r => r.iv).filter(x => fin(x) !== null).sort((a, b) => a - b);
    if (!ivs.length) return null;
    const m = ivs.length >> 1;
    return { day, iv: ivs.length % 2 ? ivs[m] : (ivs[m - 1] + ivs[m]) / 2, n: ivs.length };
  } catch { return null; }
}

module.exports = { regimeSeries, breadthState, label, spyImpliedVol };
