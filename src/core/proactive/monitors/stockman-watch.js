// stockmanWatch monitor: the unattended-running watchdog for the StockMan sandbox (paper money only). It never acts; it only says things.
// getInfo() → { engine: { state }, sandbox: <stockman.sandbox-state.json parsed> | null, clock: { day, minSinceOpen, minSinceClose } | null }
//   clock is null on a non-trading day; sandbox is null when the sandbox is switched off or has no state yet (then nothing is checked).
// Each message is told once per day (state.told). Text is built from numbers and fixed words only, never from file or broker text.
//   before the open  : the engine is down while orders are planned for today, or the kill switch is on
//   after the window : nothing was sent, some failed or were refused, or all went out (one line either way); no plan for today at all
//   after the close  : one line, the paper account's day against SPY (the daily summary)
// Items marked `remote: true` (failures, and the daily summary) are also sent to the phone through Discord when alerts are on (main.js); the rest stay on the PC.
const EVERY = 60000, WINDOW_MIN = 40, PRE_MIN = 60, POST_CLOSE_MIN = 20;
const money = x => `USD ${Math.round(x).toLocaleString('en-US')}`;
const pct = x => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(2)}%`;

function createStockmanWatchMonitor({ getInfo }) {
  if (typeof getInfo !== 'function') throw new TypeError('stockmanWatch needs getInfo');
  return {
    id: 'stockmanWatch',
    enabled: cfg => !!cfg?.stockmanWatch?.enabled,
    async check(_snap, _cfg, state, now) {
      if (now < (state.nextAt || 0)) return null;
      state.nextAt = now + EVERY;
      const { engine, sandbox, clock } = (await getInfo()) || {};
      if (!sandbox || !clock) return null;
      const told = state.told || (state.told = new Set());
      const once = (key, text, remote = false) => { const k = `${clock.day}:${key}`; if (told.has(k)) return null; told.add(k); for (const o of told) if (!o.startsWith(clock.day)) told.delete(o); return { kind: 'info', key: `stockman:${k}`, text, ...(remote ? { remote: true } : {}) }; };
      const lp = sandbox.lastPlan, due = !!(lp && lp.scheduled && !lp.dryRun && lp.entryDay === clock.day);
      const planned = due ? (Array.isArray(lp.orders) ? lp.orders.length : (Array.isArray(lp.targets) ? lp.targets.length : 0)) : 0;
      const running = engine?.state === 'running';

      if (clock.minSinceOpen < 0 && clock.minSinceOpen >= -PRE_MIN && due && !lp.executedAt) {
        if (sandbox.killed) return once('pre-killed', `StockMan: the kill switch is on, so today's ${planned} planned paper orders will not go out.`, true);
        if (!running) return once('pre-down', `StockMan: the engine is not running ${Math.ceil(-clock.minSinceOpen)} minutes before the open, so today's ${planned} planned paper orders will not go out unless it recovers.`, true);
      }
      if (!running && engine?.state && clock.minSinceOpen >= 0 && clock.minSinceClose < 0) return once('engine-down', `StockMan: the engine is not running during the session (${String(engine.state).slice(0, 20)}).`, true);
      if (clock.minSinceOpen >= WINDOW_MIN && clock.minSinceClose < 0) {
        if (!lp || lp.entryDay !== clock.day) {
          if (!sandbox.killed) return once('noplan', 'StockMan: there was no plan for today, so no paper orders went out. Plans are built after the close, and jarvis must be running then.', true);
        } else if (due) {
          if (planned === 0 && lp.holdings === 0) return once('idle', "StockMan: the sandbox holds nothing and planned no orders for today, so nothing was bought. The plan made after tonight's close decides tomorrow.", true);
          if (sandbox.killed) return once('killed', `StockMan: the kill switch is on, so none of today's ${planned} planned paper orders went out.`, true);
          if (!lp.executedAt && lp.lateExitsAt) { const n = Number(lp.lateExits?.sent) || 0, e = (lp.orders || []).filter(x => x.leg === 'entry').length; return once('late', `StockMan: the entry window was missed: ${n} planned exit order${n === 1 ? '' : 's'} went out late, none of the ${e} entries.`, true); }
          if (!lp.executedAt) return once('none', `StockMan: none of today's ${planned} planned paper orders went out.${running ? '' : ' The engine is not running.'}`, true);
          const x = lp.executed || {}, sent = Number(x.sent) || 0, failed = Number(x.failed) || 0, refused = Array.isArray(lp.refused) ? lp.refused.length : 0;
          return once('sent', `StockMan: ${sent} of ${planned} planned paper orders went out today${failed ? `, ${failed} failed` : ''}${refused ? `, ${refused} were refused by the limits` : ''}.`, failed > 0);
        }
      }
      const hd = sandbox.dataHalt;
      if (hd && hd.day === clock.day && clock.minSinceClose >= 0 && Number.isFinite(hd.fresh) && Number.isFinite(hd.total)) {
        return once('stale', `StockMan: only ${hd.fresh} of ${hd.total} stocks have today's prices, so no plan was made for tomorrow and no paper orders will go out unless the data catches up tonight.`, true);
      }
      if (clock.minSinceClose >= POST_CLOSE_MIN) {
        const h = Array.isArray(sandbox.equityHistory) ? sandbox.equityHistory : [], last = h[h.length - 1], prev = h[h.length - 2];
        if (last && prev && last.day === clock.day && prev.equity > 0 && prev.spy > 0 && last.spy > 0) {
          const me = last.equity / prev.equity - 1, spy = last.spy / prev.spy - 1;
          return once('close', `StockMan paper account closed at ${money(last.equity)}: ${pct(me)} today, SPY ${pct(spy)}.`, true);
        }
      }
      return null;
    },
  };
}

module.exports = { createStockmanWatchMonitor };
