'use strict';
// StockMan at a glance, for the owner's phone (card and home screen widget; owner-approved 2026-12-08). One small object built from the
// same numbers the hourly report reads (the engine's dashboard state and its process state). Numbers and fixed words only: nothing a model,
// a web page or the broker wrote is sent, except the kill switch's own reason, clipped. Paper money only.
//   buildGlance({ state, proc, error, now }) → {
//     at, engine: 'running' | 'stopped' | ..., market: { open, text },
//     status: 'ok' | 'attention' | 'off', issues: [≤ 4 lines],
//     sandbox: null | { mode: 'live' | 'dry' | 'killed', killedReason, equity, equityDay, day: { pct, spy }, since: { pct, spy, from },
//                       positions, holding: [≤ 8 symbols], plan: { day, orders, sent, failed, refused, state } | null },
//     curve: [{ day, a, s }] the last 30 closes, account and SPY as % change from the first of them (for a small line)
//   }
//   widgetGlance(g) → the part the widget shows without the fingerprint: status, mode, equity, today, positions, market open
const { buildReport, marketLine } = require('./hourly-report');
const { nyDate, nyWallToMs } = require('../features/ny-time');
const { dayInfo } = require('../features/calendar-rules');

const num = x => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const round2 = x => (num(x) === null ? null : Math.round(x * 100) / 100);
const SYMBOL = /^[A-Z][A-Z0-9.-]{0,9}$/;
const CURVE_DAYS = 30;

function planOf(lp, now, marketOpen) {
  if (!lp || typeof lp.entryDay !== 'string') return null;
  const orders = Array.isArray(lp.orders) ? lp.orders.length : (Array.isArray(lp.targets) ? lp.targets.length : 0);
  const today = nyDate(now);
  let state;
  if (lp.executedAt) state = 'sent';
  else if (lp.lateExitsAt) state = 'missed';
  else if (lp.dryRun) state = 'dry';
  else if (lp.entryDay > today || (lp.entryDay === today && !marketOpen && now < nyWallToMs(today, dayInfo(today).open))) state = 'waiting';
  else state = 'not sent';
  return {
    day: lp.entryDay, orders, state,
    sent: lp.executedAt ? Number(lp.executed?.sent) || 0 : null,
    failed: lp.executedAt ? Number(lp.executed?.failed) || 0 : null,
    refused: Array.isArray(lp.refused) ? lp.refused.length : 0,
  };
}

function curveOf(eq) {
  const pts = Array.isArray(eq?.points) ? eq.points.filter(p => p && typeof p.day === 'string' && num(p.equity) !== null) : [];
  const last = pts.slice(-CURVE_DAYS);
  if (last.length < 2) return [];
  // rebase to the first shown day, so the line starts at 0 for both
  const a0 = 1 + (num(last[0].account) ?? 0), s0 = 1 + (num(last[0].spy) ?? 0);
  return last.map(p => ({ day: p.day, a: round2(((1 + (num(p.account) ?? 0)) / a0 - 1) * 100), s: round2(((1 + (num(p.spy) ?? 0)) / s0 - 1) * 100) }));
}

function buildGlance({ state = null, proc = null, error = null, now = Date.now() } = {}) {
  const mk = marketLine(now);
  const engine = proc?.state ? String(proc.state).slice(0, 20) : 'unknown';
  const { issues } = buildReport({ state, proc, error, now });
  const sb = state?.sandbox && !state.sandbox.error ? state.sandbox : null;
  let sandbox = null;
  if (sb) {
    const held = Array.isArray(sb.openPositions) ? sb.openPositions : [];
    sandbox = {
      mode: sb.killed ? 'killed' : sb.dryRun ? 'dry' : 'live',
      killedReason: sb.killed ? String(sb.killed.reason || '').replace(/\s+/g, ' ').trim().slice(0, 90) || null : null,
      equity: num(sb.lastEquity?.equity) === null ? null : Math.round(sb.lastEquity.equity),
      equityDay: typeof sb.lastEquity?.day === 'string' ? sb.lastEquity.day : null,
      day: sb.dayChange ? { pct: round2(sb.dayChange.equityPct), spy: round2(sb.dayChange.spyPct) } : null,
      since: sb.pnl ? { pct: round2(sb.pnl.equityPct), spy: round2(sb.pnl.spyPct), from: typeof sb.pnl.since === 'string' ? sb.pnl.since : null } : null,
      positions: held.length,
      holding: held.map(p => String(p?.symbol || '')).filter(s => SYMBOL.test(s)).slice(0, 8),
      plan: planOf(sb.lastPlan, now, mk.open),
    };
  }
  const status = !sb && engine !== 'running' ? 'off' : issues.length ? 'attention' : 'ok';
  return {
    at: now, engine, market: mk, status,
    issues: issues.slice(0, 4).map(i => String(i).slice(0, 140)),
    sandbox,
    curve: state?.equity && !state.equity.error ? curveOf(state.equity) : [],
  };
}

function widgetGlance(g) {
  if (!g) return null;
  const s = g.sandbox;
  return { status: g.status, mode: s?.mode || null, equity: s?.equity ?? null, day: s?.day || null, positions: s?.positions ?? 0, open: !!g.market?.open, issues: g.issues.length, at: g.at };
}

module.exports = { buildGlance, widgetGlance };
