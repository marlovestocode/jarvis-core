'use strict';
// Held-stock watch (CL-0119): what deserves a look among the names the Alpaca paper account holds (sandbox and router), from stored data only.
// It never acts: no order, no exit, no strategy change. The hourly report and jarvis's tools show it; the strategy's own exit rules are untouched.
// Fixed thresholds, chosen before any result:
//   earnings   a report is stored for one of the next 2 sessions (an earnings day can move a stock several times its normal day)
//   big day    the last session moved the stock 5% or more either way
//   drawdown   10% or more below its entry fill
const { fin, r4 } = require('./series');
const { nextTradingDay } = require('../features/calendar-rules');

const LIMITS = Object.freeze({ earningsSessions: 2, bigDay: 0.05, drawdown: -0.10 });

function createWatch({ getDb, benchmark = 'SPY' } = {}) {
  if (typeof getDb !== 'function') throw new TypeError('watch needs getDb');
  const db = () => { const d = getDb(); if (!d) throw Object.assign(new Error('the engine is still starting'), { code: 'TRANSIENT', retryable: true }); return d; };

  function watch() {
    const d = db();
    const day = d.stmt('SELECT MAX(day) AS d FROM bar WHERE symbol = ?').get(benchmark)?.d || null;
    if (!day) return { day: null, held: 0, items: [] };
    const held = d.stmt(`SELECT symbol, MIN(entry_day) AS entryDay, SUM(fill_entry_price * COALESCE((SELECT SUM(quantity) FROM paper_fill f WHERE f.position_id = p.id AND f.leg = 'entry'), 1))
        / SUM(COALESCE((SELECT SUM(quantity) FROM paper_fill f WHERE f.position_id = p.id AND f.leg = 'entry'), 1)) AS entry, COUNT(*) AS lots,
        MAX(CASE WHEN scoring_build LIKE 'sbx-%' THEN 1 ELSE 0 END) AS sandbox
      FROM paper_position p WHERE source = 'broker-paper' AND status = 'open' AND fill_entry_price > 0 GROUP BY symbol ORDER BY symbol`).all();
    let until = day; for (let i = 0; i < LIMITS.earningsSessions; i++) until = nextTradingDay(until);
    const items = [];
    for (const h of held) {
      const bars = d.stmt('SELECT day, close, adj_close AS a FROM bar WHERE symbol = ? AND day <= ? ORDER BY day DESC LIMIT 2').all(h.symbol, day);
      const last = bars[0], prev = bars[1];
      const who = h.sandbox ? 'sandbox' : 'router';
      const rep = d.stmt('SELECT report_day AS day, timing FROM earnings_event WHERE symbol = ? AND report_day > ? AND report_day <= ? ORDER BY report_day LIMIT 1').get(h.symbol, day, until);
      if (rep) items.push({ symbol: h.symbol, kind: 'earnings', who, day: rep.day, timing: rep.timing || 'unknown' });
      if (last && prev && last.day === day && prev.a > 0) {
        const move = last.a / prev.a - 1;
        if (Math.abs(move) >= LIMITS.bigDay) items.push({ symbol: h.symbol, kind: 'big day', who, move: r4(move) });
      }
      if (last && fin(h.entry) > 0) {
        const since = last.close / h.entry - 1;
        if (since <= LIMITS.drawdown) items.push({ symbol: h.symbol, kind: 'drawdown', who, since: r4(since), entryDay: h.entryDay });
      }
    }
    const order = { earnings: 0, drawdown: 1, 'big day': 2 };
    items.sort((a, b) => order[a.kind] - order[b.kind] || (a.symbol < b.symbol ? -1 : 1));
    return { day, held: held.length, until, items, limits: LIMITS };
  }

  return { api: { watch, LIMITS } };
}

module.exports = { createWatch, LIMITS };
