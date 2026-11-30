'use strict';
// Trade outbox (vault D30, CL-0050): tells jarvis when paper positions close, so its cortex writer can record them.
//
// The ledger is the one record. This feature only watches it: every tick it looks for closed paper positions (paper-internal or
// broker-paper; backtest rows never) newer than the last one it announced, publishes one `trade-closed` event with the newest id,
// and asks calibration to recalculate at once instead of waiting for its own timer (a loss shows in calibration now, not in 5 minutes).
// "Newer" is by the pair (closed_at, id), NOT by the position id: positions close out of id order (a router position opened early can close after a
// sandbox position opened late), so an id cursor never announced or returned them (audit B4, CL-0147).
// jarvis's writer does not trust the event's content: it asks `closedTrades({ afterClosedAt, afterId })` and replays from the ledger, so a missed event,
// a closed app or a crashed writer loses nothing and writes nothing twice. No table, no migration, no network, no model.

const LIVE_SOURCES = ['paper-internal', 'broker-paper'];

function createTradeOutbox({ publish = () => {}, calibration = null, opts = {} } = {}) {
  const o = { tickMs: 60_000, autoRun: true, ...opts };
  let db = null, log = null, timer = null, lastSeen = null;

  // closed live paper trades after the cursor (afterClosedAt, afterId), ordered by closed_at then id. Numbers come from the ledger only (rule 7: no model writes a number).
  function closedTrades({ afterClosedAt = 0, afterId = 0, limit = 200 } = {}) {
    if (!db) return [];
    const lim = Math.max(1, Math.min(1000, Number(limit) || 200));
    const at = Math.max(0, Number(afterClosedAt) || 0), id = Math.max(0, Number(afterId) || 0);
    return db.stmt(`SELECT id, source, run_id, scoring_build, symbol, signal_day, entry_day, exit_day, fill_entry_price, fill_exit_price,
                           gross_return, cost_bps, net_return, benchmark_return, note, closed_at
                    FROM paper_position WHERE status = 'closed' AND source IN ('paper-internal','broker-paper') AND (closed_at > ? OR (closed_at = ? AND id > ?))
                    ORDER BY closed_at, id LIMIT ?`).all(at, at, id, lim)
      .map(r => {
        const candidate = /candidate=([^\s;]+)/.exec(r.note || '')?.[1] ?? null;
        const excess = r.net_return !== null && r.benchmark_return !== null ? r.net_return - r.benchmark_return : null;
        return {
          positionId: r.id, source: r.source, runId: r.run_id, candidateId: candidate, build: r.scoring_build, symbol: r.symbol,
          signalDay: r.signal_day, entryDay: r.entry_day, exitDay: r.exit_day, entryPrice: r.fill_entry_price, exitPrice: r.fill_exit_price,
          grossReturn: r.gross_return, costBps: r.cost_bps, netReturn: r.net_return, benchmarkReturn: r.benchmark_return,
          excessReturn: excess, win: excess === null ? null : excess > 0, closedAt: r.closed_at,
        };
      });
  }

  // the newest close as the pair (closed_at, id), or null when nothing has closed
  function newest() {
    const r = db ? db.stmt("SELECT closed_at AS at, id FROM paper_position WHERE status = 'closed' AND source IN ('paper-internal','broker-paper') AND closed_at IS NOT NULL ORDER BY closed_at DESC, id DESC LIMIT 1").get() : null;
    return r ? { at: Number(r.at), id: Number(r.id) } : { at: 0, id: 0 };
  }
  const after = (a, b) => a.at > b.at || (a.at === b.at && a.id > b.id);

  // where the cursor stands after a given position: for the writer's one-time move from the old id cursor (cortex meta stockman.lastTradeId) to the pair.
  // Not found (never closed, a backtest row, no such id): the writer must not guess.
  function closeCursorOf({ positionId } = {}) {
    if (!db) return { found: false };
    const id = Number(positionId);
    if (!Number.isInteger(id) || id <= 0) return { found: false };
    const r = db.stmt("SELECT closed_at AS at FROM paper_position WHERE id = ? AND status = 'closed' AND source IN ('paper-internal','broker-paper') AND closed_at IS NOT NULL").get(id);
    return r ? { found: true, closedAt: Number(r.at), id } : { found: false };
  }

  async function tick() {
    if (!db) return { status: 'off' };
    const n = newest();
    if (lastSeen === null) { lastSeen = n; publish('trade-closed', { newestId: n.id, newestClosedAt: n.at, startup: true }); return { status: 'startup', newestId: n.id }; }
    if (!after(n, lastSeen)) return { status: 'idle', newestId: n.id };
    lastSeen = n;
    publish('trade-closed', { newestId: n.id, newestClosedAt: n.at });
    if (calibration?.step) { try { await calibration.step(); } catch (err) { log?.warn('calibration after a close failed', { message: err.message }); } }
    return { status: 'announced', newestId: n.id };
  }

  const api = { closedTrades, closeCursorOf, tick, LIVE_SOURCES };
  const feature = {
    id: 'outbox',
    async start(ctx) {
      db = ctx.db; log = ctx.log; lastSeen = null;
      if (o.autoRun) {
        tick().catch(err => log?.warn('trade outbox failed', { message: err.message }));
        timer = setInterval(() => tick().catch(err => log?.warn('trade outbox failed', { message: err.message })), o.tickMs); timer.unref?.();
      }
    },
    async stop() { clearInterval(timer); timer = null; },
  };
  return { feature, api };
}

module.exports = { createTradeOutbox, LIVE_SOURCES };
