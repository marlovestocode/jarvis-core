// Feature "sandbox" (vault D28, CL-0071): runs the user-edited strategy (strategy.js) against the Alpaca PAPER account. SANDBOX, USER-EDITED, NOT EVIDENCE
// OF AN EDGE: rows are ledger source 'broker-paper' with build `sbx-<hash of the strategy file>`; nothing here feeds calibration or the shadow log, it
// never touches the holdout, and it does not count toward the 12 tried variants.
//   Orders need ALL THREE switches: online.broker (jarvis config), broker.enabled and sandbox.enabled (stockman.config.json). The strategy file cannot
//   turn any of them on. Live money is refused (D1): trading/alpaca.js has no live host.
//   Daily cycle (a timer, every minute in market hours, every 5 minutes otherwise):
//     1 reload the strategy file when it changed (a bad edit is refused, the last good version keeps running)
//     2 PLAN, after the close once the day's bars are stored (16:45 New York time or later): score, build targets, compare with what the sandbox holds
//       (its own ledger positions), apply the exit rules and the risk limits, store the plan. A refused order is logged with its reason, never shrunk.
//     3 EXECUTE, in the first 30 minutes after the next open (for `opg`: before 9:28): send each order once (client id sm-sbx-<signalDay>-<symbol>-<leg>,
//       so repeating a run never doubles an order). With execution.dryRun true the plan is stored and printed, and NOTHING is sent.
//     4 RECONCILE fills into the ledger next to the expected price; a position with both fills is closed with no extra cost and the SPY return.
//   Holdings change only by entering new targets and exiting names that dropped out, hit a time, stop, take-profit or trailing exit: a held name is never
//   resized by a rebalance. State (kill switch, equity history, last plan) is a JSON file in the data folder: no table.
//   Kill switch: if the account's equity fell by dailyLossKillPct or more since the last recorded close, orders are switched off until the user runs
//   `strategy enable` again; the reason is logged loudly and shown on the dashboard.
const fs = require('node:fs');
const path = require('node:path');
const { nyDate, nyWallToMs, addDays } = require('../../features/ny-time');
const { dayInfo, isTradingDay, nextTradingDay, prevTradingDay } = require('../../features/calendar-rules');
const { StockmanError, PolicyError } = require('../../errors');
const { buildTargets, isRebalanceDay } = require('./engine');
const E = require('../engine');
const { benchmarkFor } = require('../benchmark');

const SOURCE = 'broker-paper';
const PLAN_AFTER_CLOSE_MIN = 45, EXEC_WINDOW_MIN = 30;
const LABEL = 'sandbox, user-edited, not evidence of an edge';
const SIGNAL_SESSIONS = 430;

function sessionsAfter(day, n) { let d = day; for (let i = 0; i < n; i++) d = nextTradingDay(d); return d; }

function createSandbox({ ledger, alpaca, data, store, stateFile, now = Date.now, opts = {}, log = null, events = null } = {}) {
  for (const [n, x] of Object.entries({ ledger, alpaca, data, store })) if (!x) throw new TypeError(`sandbox needs the ${n}`);
  const o = { enabled: false, autoRun: true, benchmark: 'SPY', tickOpenMs: 60000, tickClosedMs: 5 * 60000, startDelayMs: 20000, tuner: null, minFreshPct: 0.9, ...opts };
  let db = null, stopping = false, busy = false, timer = null, startTimer = null, lastError = null;
  const on = () => Boolean(typeof o.enabled === 'function' ? o.enabled() : o.enabled);   // a function lets the worker re-read stockman.config.json, so `strategy enable` needs no restart
  const emit = (level, message, extra) => { try { log?.[level === 'warn' ? 'warn' : 'info']?.(message, extra); events?.append?.({ level, source: 'sandbox', message, data: extra }); } catch { /* logging must never break a step */ } };

  // ---- state file ---------------------------------------------------------------------------------------------------------------------
  const emptyState = () => ({ killed: null, equityHistory: [], lastPlanDay: null, lastRebalanceDay: null, ordersByDay: {}, lastPlan: null, lastRun: null, lastTune: null, lastChangeDay: null, dataHalt: null });
  function readState() {
    try { return { ...emptyState(), ...JSON.parse(fs.readFileSync(stateFile, 'utf8')) }; } catch { return emptyState(); }
  }
  function writeState(s) {
    const tmp = `${stateFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(s));
    fs.renameSync(tmp, stateFile);
  }
  const need = () => { if (!db) throw new StockmanError('sandbox: not started'); return db; };

  // ---- data ---------------------------------------------------------------------------------------------------------------------------
  // aligned series for `symbols` over the last SIGNAL_SESSIONS sessions up to `day` (SPY's sessions are the grid), as the backtest engine builds them
  function loadSeries(day, symbols) {
    const d = need();
    const all = d.stmt('SELECT day FROM bar WHERE symbol = ? AND day <= ? ORDER BY day DESC LIMIT ?').all(o.benchmark, day, SIGNAL_SESSIONS).map(r => r.day).reverse();
    if (all.length < 60 || all.at(-1) !== day) throw new StockmanError(`sandbox: the benchmark ${o.benchmark} has no bar for ${day} yet`);
    const index = new Map(all.map((x, i) => [x, i]));
    const list = JSON.stringify([...new Set([...symbols, o.benchmark])]);
    const rows = new Map();
    for (const r of d.stmt('SELECT symbol, day, open, high, low, close, adj_close, volume FROM bar WHERE day >= ? AND day <= ? AND symbol IN (SELECT value FROM json_each(?)) ORDER BY symbol, day').all(all[0], day, list)) {
      let a = rows.get(r.symbol); if (!a) rows.set(r.symbol, a = []); a.push(r);
    }
    const series = new Map([...rows].map(([s, r]) => [s, E.alignSeries(all, index, r)]));
    const dv = new Map(d.stmt('SELECT symbol, AVG(close * volume) AS v FROM bar WHERE day > ? AND day <= ? AND symbol IN (SELECT value FROM json_each(?)) GROUP BY symbol').all(all[Math.max(0, all.length - 21)], day, list).map(r => [r.symbol, r.v]));
    return { sessions: all, d: all.length - 1, series, bench: series.get(o.benchmark), dollarVolume: s => dv.get(s) ?? 0 };
  }
  function membersFor(strategy, day) {
    const m = data.universe.membersAsOf(day), out = new Set();
    const idx = strategy.universe.index === 'both' ? ['sp500', 'ndx100'] : [strategy.universe.index];
    for (const i of idx) if (m[i]) for (const s of m[i].symbols) out.add(s);
    if (!out.size) throw new StockmanError(`sandbox: no point-in-time membership list on or before ${day}`);
    return [...out];
  }
  const holdings = () => ledger.list({ source: SOURCE, status: 'open', limit: 100000 }).filter(p => typeof p.scoring_build === 'string' && p.scoring_build.startsWith('sbx-'));
  const noteKey = (p, k) => { const m = new RegExp(`\\b${k}=(\\S+)`).exec(p.note || ''); return m ? m[1] : null; };
  const fillQty = p => Number(need().stmt("SELECT SUM(quantity) AS q FROM paper_fill WHERE position_id = ? AND leg = 'entry' AND source = ?").get(p.id, SOURCE).q) || 0;
  const soldQty = p => Number(need().stmt("SELECT SUM(quantity) AS q FROM paper_fill WHERE position_id = ? AND leg = 'exit' AND source = ?").get(p.id, SOURCE).q) || 0;
  const openQty = p => Math.max(0, fillQty(p) - soldQty(p));   // bought and not sold yet: what an exit order sells (a partly filled exit leaves a remainder)
  const QTY_TOL = 1e-6, DEAD = ['rejected', 'canceled', 'cancelled', 'expired'];

  // ---- the plan -----------------------------------------------------------------------------------------------------------------------
  // how many stocks have a bar on `day`, out of those with any bar in the 14 days before it (a delisted name's old bars fall outside the window)
  // only the stocks the plan ranks count (the members of the chosen index on `day`): the database also holds bars of former members (survivorship backfill) that are no longer
  // fetched daily, and counting those made 519 of 610 look like a halt on 2026-11-19 although every current member was fresh
  function freshness(day, members) {
    const r = need().stmt('SELECT COUNT(DISTINCT symbol) AS total, COUNT(DISTINCT CASE WHEN day = ? THEN symbol END) AS fresh FROM bar WHERE day >= ? AND day <= ? AND symbol IN (SELECT value FROM json_each(?))').get(day, addDays(day, -14), day, JSON.stringify(members));
    return { total: Number(r.total), fresh: Number(r.fresh) };
  }

  // plan(day): everything the strategy would do after the close of `day`. Pure read: no order is sent, no state changes (runPlan stores it).
  function plan(day) {
    const cur = store.check();
    if (!cur.strategy) throw new StockmanError(`sandbox: no valid strategy yet (${cur.error?.errors?.[0] || 'unknown'})`);
    const strategy = cur.strategy, hash = cur.hash, buildId = cur.buildId;
    const members = membersFor(strategy, day);
    const L = loadSeries(day, members);
    const entryDay = nextTradingDay(day), flagExit = sessionsAfter(entryDay, Math.max(1, strategy.universe.excludeEarningsDays));
    const excluded = data.earnings && strategy.universe.excludeEarningsDays > 0
      ? sym => { try { const f = data.earnings.flags({ symbol: sym, entryDay, exitDay: flagExit }); return Boolean(f.earnings_in_window || f.earnings_possible); } catch { return false; } }
      : null;
    const built = buildTargets(strategy, { d: L.d, members, series: L.series, bench: L.bench, dollarVolume: L.dollarVolume, excluded });
    const held = holdings();
    // the first build: while the sandbox has never bought anything (no sandbox position in the ledger, open or closed) and holds nothing, every plan builds the portfolio, so a
    // monthly calendar does not leave it idle for weeks. (CL-0102: it used to look only at lastRebalanceDay, so a first plan whose orders never went out, because jarvis was
    // off at the open, left the sandbox idle until the next calendar rebalance.)
    const everBought = Number(need().stmt("SELECT COUNT(*) AS n FROM paper_position WHERE source = ? AND scoring_build LIKE 'sbx-%'").get(SOURCE).n) > 0;
    const firstBuild = !everBought && held.length === 0;
    const rebalance = isRebalanceDay(strategy.portfolio.rebalance, L.sessions, L.d, entryDay) || firstBuild;
    const targetSet = new Map(built.targets.map(t => [t.symbol, t]));
    const orders = [], refused = [], R = strategy.risk, X = strategy.exits;
    const state = readState(), ordersToday = (state.ordersByDay[entryDay] || 0);

    // exits first (they free capacity)
    for (const p of held) {
      const s = L.series.get(p.symbol), price = s && s.close[L.d] > 0 ? s.close[L.d] : null, entry = p.fill_entry_price;
      let reason = null;
      if (p.exit_day <= entryDay) reason = `time exit (${X.timeExitSessions} sessions)`;
      else if (price && entry && X.stopLossPct !== null && price <= entry * (1 - X.stopLossPct / 100)) reason = `stop loss ${X.stopLossPct}%`;
      else if (price && entry && X.takeProfitPct !== null && price >= entry * (1 + X.takeProfitPct / 100)) reason = `take profit ${X.takeProfitPct}%`;
      else if (price && entry && X.trailingPct !== null) {
        const hi = Number(need().stmt('SELECT MAX(close) AS h FROM bar WHERE symbol = ? AND day >= ? AND day <= ?').get(p.symbol, p.entry_day, day).h) || 0;
        if (hi > 0 && price <= hi * (1 - X.trailingPct / 100)) reason = `trailing stop ${X.trailingPct}% from the high`;
      }
      if (!reason && X.rescoreExitRank !== null && X.rescoreExitRank !== undefined) {   // R6, D31: re-score the held name every plan
        const r = built.ranks?.get(p.symbol);
        if (r === undefined) reason = 're-score: no longer eligible';
        else if (r > X.rescoreExitRank) reason = `re-score: rank ${r} is below ${X.rescoreExitRank}`;
      }
      if (!reason && rebalance && !targetSet.has(p.symbol)) reason = 'no longer in the target portfolio';
      if (reason && !noteKey(p, 'xit')) {
        const qty = openQty(p);
        if (qty > QTY_TOL) orders.push({ leg: 'exit', symbol: p.symbol, positionId: p.id, qty, price, reason, cid: `sm-sbx-${day}-${p.symbol}-exit` });
        else refused.push({ symbol: p.symbol, leg: 'exit', reason: 'no filled entry quantity yet' });
      }
    }
    // entries (only on a rebalance day), within capacity
    const exiting = new Set(orders.filter(x => x.leg === 'exit').map(x => x.symbol));
    const stays = held.filter(p => !exiting.has(p.symbol));
    const heldSymbols = new Set(held.map(p => p.symbol));
    if (rebalance) {
      let slots = R.maxPositions - stays.length, grossNow = stays.reduce((a, p) => a + (p.weight * R.capitalUsd || 0), 0);
      for (const t of built.targets) {
        if (heldSymbols.has(t.symbol)) continue;
        const why = slots <= 0 ? `would exceed maxPositions (${R.maxPositions})` : t.notionalUsd > R.maxOrderNotionalUsd ? `notional ${t.notionalUsd} is above maxOrderNotionalUsd ${R.maxOrderNotionalUsd}`
          : t.notionalUsd > (alpaca.options?.maxNotionalUsd ?? Infinity) ? `notional ${t.notionalUsd} is above the adapter cap ${alpaca.options.maxNotionalUsd}`
          : grossNow + t.notionalUsd > R.capitalUsd * R.maxGrossPct / 100 + 0.5 ? `would exceed maxGrossPct (${R.maxGrossPct}%)` : null;
        if (why) { refused.push({ symbol: t.symbol, leg: 'entry', reason: why }); continue; }
        orders.push({ leg: 'entry', symbol: t.symbol, notionalUsd: t.notionalUsd, price: t.price, weight: t.weight, score: t.score, reason: 'new target', cid: `sm-sbx-${day}-${t.symbol}-entry` });
        slots--; grossNow += t.notionalUsd;
      }
    }
    // order count per day
    let sendable = Math.max(0, R.maxOrdersPerDay - ordersToday);
    const kept = [];
    for (const x of orders) { if (kept.length < sendable) kept.push(x); else refused.push({ symbol: x.symbol, leg: x.leg, reason: `would exceed maxOrdersPerDay (${R.maxOrdersPerDay})` }); }
    return { label: LABEL, day, entryDay, builtAt: now(), strategyHash: hash, buildId, rebalance, firstBuild, rule: strategy.portfolio.rebalance, dryRun: strategy.execution.dryRun, execution: strategy.execution.order,
      regime: built.regime, counts: built.counts, targets: built.targets, orders: kept, refused, holdings: held.length };
  }

  // ---- execution ----------------------------------------------------------------------------------------------------------------------
  function strategySnapshot() { const c = store.state(); return { hash: c.hash, json: JSON.stringify(c.strategy) }; }
  async function send(p, strategy) {
    const ex = strategy.execution, out = { sent: 0, failed: 0, skipped: 0, ids: [] };
    for (const x of p.orders) {
      if (stopping) break;
      if (readState().killed) { out.paused = true; break; }   // B-7: the switch is read before EVERY order, so a pause during the loop stops the next one
      try {
        let positionId = x.positionId, tif = ex.order === 'opg' ? 'opg' : 'day', qty = x.qty ?? null, notionalUsd = x.notionalUsd ?? null, limitPrice = null;
        const mid = ex.order === 'limit' || ex.order === 'opg' ? await alpaca.stockMid(x.symbol).catch(() => x.price) : null;
        if (ex.order === 'opg' || ex.order === 'limit') {                      // neither takes a notional: whole shares
          if (x.leg === 'entry') { qty = Math.floor(x.notionalUsd / (mid || x.price)); notionalUsd = null; if (!(qty >= 1)) { out.skipped++; p.refused.push({ symbol: x.symbol, leg: x.leg, reason: 'one whole share costs more than the notional (opg and limit orders use whole shares)' }); continue; } }
          else if (!Number.isInteger(qty)) { tif = 'day'; }                       // a fractional exit can only go as a day market order
        }
        if (ex.order === 'limit' && Number.isInteger(qty)) { limitPrice = mid * (1 + (x.leg === 'entry' ? 1 : -1) * ex.limitBps / 1e4); tif = 'day'; }
        if (x.leg === 'entry') {
          const existing = need().stmt('SELECT id FROM paper_position WHERE source = ? AND scoring_build = ? AND note LIKE ?').get(SOURCE, p.buildId, `%sbx=${x.cid}%`);
          if (existing) positionId = Number(existing.id);
          else {
            const snap = strategySnapshot();
            positionId = ledger.open({ source: SOURCE, runId: `sbx-${p.day}`, basketId: `${p.buildId}/${p.day}`, scoringBuild: p.buildId, symbol: x.symbol, weight: x.weight, score: x.score, signalDay: p.day, entryDay: p.entryDay,
              exitDay: sessionsAfter(p.entryDay, strategy.exits.timeExitSessions), expectedEntryPrice: x.price, note: `sbx=${x.cid} strategy=${snap.hash} json=${snap.json}` });
          }
        }
        const ord = await alpaca.placeOrder({ clientId: x.cid, leg: x.leg, symbol: x.symbol, notionalUsd, qty, timeInForce: tif, limitPrice });
        if (x.leg === 'exit') { const pos = ledger.getPosition(positionId); if (pos && !noteKey(pos, 'xit')) ledger.annotate(positionId, `${(pos.note || '').trim()} xit=${x.cid}`); }
        out.sent++; out.ids.push(ord.id);
      } catch (err) {
        if (err instanceof PolicyError) throw err;
        out.failed++; emit('warn', `sandbox: order failed for ${x.symbol} ${x.leg}`, { message: String(err.message).slice(0, 200) });
      }
    }
    return out;
  }

  // ---- intraday exits (R6, D31) -------------------------------------------------------------------------------------------------------
  // Mid-trade: every exits.intradayEveryMin minutes in the session, each held sandbox name's live mid (Alpaca IEX) is checked against the
  // strategy's stop, take-profit and trailing levels. A hit sends ONE exit order now (same client id scheme, so a repeat is refused by Alpaca and
  // by the `xit` note), within the kill switch, dryRun and maxOrdersPerDay. Every hit is written to the engine log, sent or not.
  let lastIntraday = 0;
  function exitReason(X, p, price, high) {
    const entry = p.fill_entry_price;
    if (!(price > 0) || !(entry > 0)) return null;
    if (X.stopLossPct !== null && price <= entry * (1 - X.stopLossPct / 100)) return `intraday stop loss ${X.stopLossPct}%`;
    if (X.takeProfitPct !== null && price >= entry * (1 + X.takeProfitPct / 100)) return `intraday take profit ${X.takeProfitPct}%`;
    if (X.trailingPct !== null && high > 0 && price <= high * (1 - X.trailingPct / 100)) return `intraday trailing stop ${X.trailingPct}% from the high`;
    return null;
  }
  async function intradayCheck(t, cur, c) {
    const X = cur.strategy.exits;
    if (t - lastIntraday < X.intradayEveryMin * 60000) return { status: 'waiting' };
    lastIntraday = t;
    if (X.stopLossPct === null && X.takeProfitPct === null && X.trailingPct === null) return { status: 'no-levels' };
    const st = readState(), orders = [];
    let checked = 0;
    for (const p of holdings()) {
      if (noteKey(p, 'xit') || !(p.fill_entry_price > 0) || p.entry_day > c.day) continue;
      let price = null;
      try { const q = await alpaca.latestQuote(p.symbol); price = q.bid && q.ask ? (q.bid + q.ask) / 2 : null; } catch (err) { if (err instanceof PolicyError) throw err; continue; }
      checked++;
      const high = Math.max(p.fill_entry_price, Number(need().stmt('SELECT MAX(close) AS h FROM bar WHERE symbol = ? AND day >= ?').get(p.symbol, p.entry_day)?.h) || 0, price || 0);
      const reason = exitReason(X, p, price, high);
      if (reason) { const qty = openQty(p); if (qty > QTY_TOL) orders.push({ leg: 'exit', symbol: p.symbol, positionId: p.id, qty, price, reason, cid: `sm-sbx-${c.day}-${p.symbol}-exit` }); }
    }
    const res = { status: 'checked', checked, hits: orders.length };
    if (orders.length) {
      const room = Math.max(0, cur.strategy.risk.maxOrdersPerDay - (st.ordersByDay[c.day] || 0));
      const keep = orders.slice(0, room), refused = orders.slice(room).map(x => ({ symbol: x.symbol, leg: 'exit', reason: 'would exceed maxOrdersPerDay' }));
      if (st.killed) res.exec = { status: 'killed' };
      else if (cur.strategy.execution.dryRun) res.exec = { status: 'dry-run', wouldSend: keep.length };
      else {
        const x = await send({ orders: keep, refused, day: c.day, entryDay: c.day, buildId: cur.buildId }, cur.strategy);
        patchState(s => { s.ordersByDay[c.day] = (s.ordersByDay[c.day] || 0) + x.sent; });
        res.exec = { status: 'sent', ...x };
      }
      emit('info', `sandbox: intraday exit check: ${orders.length} hit(s)`, { day: c.day, hits: orders.map(x => ({ symbol: x.symbol, reason: x.reason, price: x.price })), exec: res.exec });
    }
    return res;
  }

  // ---- fills --------------------------------------------------------------------------------------------------------------------------
  const CID = /^sm-sbx-(\d{4}-\d{2}-\d{2})-([A-Z0-9.\-]+)-(entry|exit)$/;
  async function reconcile(t) {
    const orders = await alpaca.listOrders({ status: 'all', after: new Date(t - 12 * 86400000).toISOString() });
    let delivered = 0, cancelled = 0, retried = 0;
    for (const ord of orders) {
      const m = CID.exec(ord.clientOrderId || '');
      const dead = DEAD.includes(ord.status);
      if (!m || (ord.status !== 'filled' && !dead)) continue;
      const key = m[3] === 'entry' ? 'sbx' : 'xit';
      const pos = need().stmt('SELECT id FROM paper_position WHERE source = ? AND scoring_build LIKE ? AND note LIKE ?').get(SOURCE, 'sbx-%', `%${key}=${ord.clientOrderId}%`);
      if (!pos) continue;
      // B-3: a filled order, or an order that ended with a PARTIAL fill, is recorded at its real quantity; a dead order with no fill frees what it held
      const at = ord.filledAt || ord.submittedAt, got = ord.filledQty > 0;
      if (ord.filledAvgPrice && at && (ord.status === 'filled' || got)) {
        try { ledger.recordFill({ positionId: Number(pos.id), leg: m[3], price: ord.filledAvgPrice, day: nyDate(Date.parse(at)), quantity: got ? ord.filledQty : null, source: SOURCE, externalId: ord.id }); delivered++; } catch (err) { emit('warn', 'sandbox: fill not stored', { message: String(err.message).slice(0, 160), id: ord.id }); }
      }
      if (!dead) continue;
      const p = ledger.getPosition(Number(pos.id));
      if (!p || p.status !== 'open') continue;
      if (m[3] === 'entry') { if (!got && p.fill_entry_price === null) { ledger.cancel(p.id, `entry order ${ord.status}`); cancelled++; } }
      else if (soldQty(p) < fillQty(p) - QTY_TOL) { ledger.annotate(p.id, (p.note || '').split(` xit=${ord.clientOrderId}`).join('')); retried++; }   // the exit died: the next plan can exit it again
    }
    let closed = 0;
    for (const p of need().stmt("SELECT * FROM paper_position WHERE source = ? AND status = 'open' AND scoring_build LIKE 'sbx-%' AND fill_entry_price IS NOT NULL AND fill_exit_price IS NOT NULL").all(SOURCE)) {
      const b = benchmarkFor(need(), { benchmark: o.benchmark, entryDay: p.entry_day, exitDay: p.exit_day });
      if (b.status === 'wait') continue;                                 // B-4: SPY's bar for the exit day is stored after the close; try again next tick
      const bought = fillQty(p), sold = soldQty(p);   // B-3: close only when what was sold equals what was bought (fills stored without a quantity count as 0: then compare nothing)
      if (bought > 0 && sold > 0 && sold < bought - QTY_TOL) continue;
      try { if (b.status === 'give-up') ledger.annotate(p.id, `${(p.note || '').trim()} no-benchmark`); ledger.close(p.id, { costBps: 0, benchmarkReturn: b.value }); closed++; } catch (err) { emit('warn', 'sandbox: could not close', { id: p.id, message: String(err.message).slice(0, 160) }); }
    }
    return { seen: orders.length, delivered, cancelled, retried, closed };
  }

  // ---- the daily cycle ----------------------------------------------------------------------------------------------------------------
  function clockNow(t) {
    const day = nyDate(t);
    if (!isTradingDay(day)) return null;
    const i = dayInfo(day), openMs = nyWallToMs(day, i.open), closeMs = nyWallToMs(day, i.close);
    return { day, openMs, closeMs, minSinceOpen: (t - openMs) / 60000, minSinceClose: (t - closeMs) / 60000 };
  }
  async function recordEquity(state, day) {
    const acc = await alpaca.account(), spy = need().stmt('SELECT adj_close AS a FROM bar WHERE symbol = ? AND day = ?').get(o.benchmark, day);
    const prev = state.equityHistory.at(-1);
    if (!prev || prev.day !== day) state.equityHistory.push({ day, equity: acc.equity, spy: spy ? spy.a : null });
    state.equityHistory = state.equityHistory.slice(-400);
    return { equity: acc.equity, prev: prev && prev.day !== day ? prev : state.equityHistory.at(-2) };
  }

  // store a plan; on the scheduled path also read the equity, apply the kill switch and run the tuner on its day
  async function runPlan({ day, scheduled = false } = {}) {
    const cur = store.check();
    const p = plan(day);
    const state = readState();
    let killNew = null;
    if (scheduled) {
      const eq = await recordEquity(state, day);     // an await: the state file may change meanwhile (a pause), so the write below re-reads and merges (B-7, audit B10)
      const R = cur.strategy.risk;
      if (eq.prev && eq.prev.equity > 0) {
        const lossPct = (eq.prev.equity - eq.equity) / eq.prev.equity * 100;
        if (lossPct >= R.dailyLossKillPct && !state.killed) {
          killNew = { at: now(), day, reason: `equity fell ${lossPct.toFixed(2)}% since ${eq.prev.day} (kill at ${R.dailyLossKillPct}%)` };
          emit('warn', `SANDBOX KILL SWITCH: ${killNew.reason}. Orders are switched off until \`strategy enable\`.`);
        }
      }
    }
    const written = patchState(s => {
      if (scheduled) { s.equityHistory = state.equityHistory; if (killNew && !s.killed) s.killed = killNew; s.lastPlanDay = day; if (p.rebalance) s.lastRebalanceDay = day; }
      s.lastPlan = { ...p, scheduled };
    });
    state.lastPlan = written.lastPlan;
    emit('info', `sandbox plan ${day}: ${p.orders.length} order(s), ${p.refused.length} refused, rebalance ${p.rebalance}, ${p.dryRun ? 'DRY RUN' : 'live paper'}`, { hash: p.strategyHash });
    return state.lastPlan;
  }

  async function step() {
    if (!db) throw new StockmanError('sandbox: not started');
    if (!on()) { store.check(); return { status: 'off' }; }
    if (busy) return { status: 'busy' };
    busy = true;
    const t = now(), res = { status: 'ok', at: t };
    try {
      const cur = store.check();
      if (!cur.strategy) { res.status = 'no-strategy'; res.note = cur.error?.errors?.[0]; lastError = res.note; return res; }
      const state = readState(), c = clockNow(t);
      if (state.killed) res.killed = state.killed;
      // reconcile fills whenever there is something open
      try { res.reconcile = await reconcile(t); } catch (err) { if (err instanceof PolicyError) { res.status = 'refused'; res.note = err.message; lastError = res.note; return res; } res.reconcile = { error: String(err.message).slice(0, 160) }; }
      if (c) {
        // PLAN after the close, once, when the day's benchmark bar is stored
        // STALE-DATA HALT (CL-0095): the benchmark's bar is not enough; if too few stocks have today's bar the plan would rank on old prices, so no plan is made
        // (and therefore nothing is sent tomorrow); it retries every tick and says so once a day
        // CATCH-UP (CL-0110): the plan day is today after the close, or, from midnight New York until the entry window ends, the previous session if its plan was never made (a halt, or
        // jarvis was off, at the close). Its entry day is then today, so the plan is still executed in today's window. Without this a plan missed before midnight was lost for good.
        const planDay = c.minSinceClose >= PLAN_AFTER_CLOSE_MIN ? c.day : (c.minSinceOpen <= EXEC_WINDOW_MIN ? prevTradingDay(c.day) : null);
        const planDue = planDay && (!state.lastPlanDay || state.lastPlanDay < planDay) && data.bars.lastBarDay() === planDay;
        let stale = null;
        if (planDue) {
          let f; try { f = freshness(planDay, membersFor(cur.strategy, planDay)); } catch { f = { fresh: 0, total: 0 }; }   // no membership list: runPlan reports it, as before
          if (f.total > 0 && f.fresh / f.total < o.minFreshPct) stale = { day: planDay, fresh: f.fresh, total: f.total, at: t };
        }
        if (stale) {
          res.dataHalt = stale;
          if (!state.dataHalt || state.dataHalt.day !== planDay) { patchState(s => { s.dataHalt = stale; }); emit('warn', `sandbox: DATA HALT: only ${stale.fresh} of ${stale.total} stocks have a bar for ${planDay}; no plan is made, so no orders go out until the data catches up`, stale); }
        } else if (planDue) {
          if (state.dataHalt) patchState(s => { s.dataHalt = null; });
          try { res.plan = await runPlan({ day: planDay, scheduled: true }); res.planned = { orders: res.plan.orders.length, refused: res.plan.refused.length }; } catch (err) { res.planError = String(err.message).slice(0, 200); emit('warn', `sandbox: could not plan ${planDay}`, { message: res.planError }); }
          if (o.tuner && res.plan?.rebalance && cur.strategy.tuning.enabled && !readState().killed) { try { res.tune = await o.tuner.maybeRun({ day: planDay }); } catch (err) { emit('warn', 'sandbox: the tuner failed; it changes nothing', { message: String(err.message).slice(0, 200) }); } }
        }
        // EXECUTE the stored plan: only the session right after its day, and only if not killed and not a dry run
        const st = readState(), lp = st.lastPlan;
        const opg = cur.strategy.execution.order === 'opg';
        const inWindow = opg ? t < c.openMs - 2 * 60000 : c.minSinceOpen >= 1 && c.minSinceOpen <= EXEC_WINDOW_MIN;
        const fresh = lp && lp.scheduled && lp.entryDay === c.day && !lp.executedAt;
        if (fresh && inWindow) {
          if (st.killed) { res.exec = { status: 'killed', note: st.killed.reason }; }
          else if (lp.dryRun || cur.strategy.execution.dryRun) { lp.executedAt = t; lp.executed = { dryRun: true, sent: 0 }; st.lastPlan = lp; writeState(st); res.exec = { status: 'dry-run', sent: 0 }; }
          else {
            const x = await send(lp, cur.strategy);
            // a pause that arrived during the loop stopped it: the plan is not marked executed (the rest may go out after a resume, inside the window); the write re-reads the file so the pause is kept
            if (x.paused) lp.executed = x; else { lp.executedAt = t; lp.executed = x; }
            patchState(s => { s.ordersByDay[c.day] = (s.ordersByDay[c.day] || 0) + x.sent; s.lastPlan = lp; s.lastRun = t; });
            res.exec = { status: x.paused ? 'paused' : 'sent', ...x };
            emit('info', `sandbox: sent ${x.sent} order(s), ${x.failed} failed`, { day: c.day });
          }
        }
        // B-1: the plan's window was missed (jarvis was not up in the first half hour, or before the open for opg): its EXIT orders still go out later in the same session,
        // until 2 minutes before the close, once. Its entries stay unsent (a day jarvis was not up at the open is never traded after it). The kill switch, dryRun and
        // maxOrdersPerDay apply as for the normal send. An opg plan is sent as a day order now: opg is refused after 9:28.
        else if (lp && lp.scheduled && lp.entryDay === c.day && !lp.executedAt && !lp.lateExitsAt && !lp.dryRun && !cur.strategy.execution.dryRun && !inWindow && c.minSinceOpen >= 1 && c.minSinceClose <= -2) {
          const exits = (lp.orders || []).filter(x => x.leg === 'exit');
          if (exits.length) {
            if (st.killed) res.exec = { status: 'killed', note: st.killed.reason };
            else {
              const ex = cur.strategy.execution, late = { ...cur.strategy, execution: { ...ex, order: ex.order === 'opg' ? 'market' : ex.order } };
              const x = await send({ ...lp, orders: exits }, late);
              if (x.paused) lp.lateExits = x; else { lp.lateExitsAt = t; lp.lateExits = x; }
              patchState(s => { s.ordersByDay[c.day] = (s.ordersByDay[c.day] || 0) + x.sent; s.lastPlan = lp; s.lastRun = t; });
              res.exec = { status: x.paused ? 'paused' : 'late-exits', ...x };
              emit('info', `sandbox: the window was missed; sent ${x.sent} planned exit order(s) late, ${x.failed} failed, no entries`, { day: c.day });
            }
          }
        }
        // R6, D31: during the session, check stop, take-profit and trailing on live quotes (off unless exits.intraday)
        if (cur.strategy.exits.intraday && c.minSinceOpen > EXEC_WINDOW_MIN && c.minSinceClose < -5) {
          try { res.intraday = await intradayCheck(t, cur, c); } catch (err) { if (err instanceof PolicyError) throw err; res.intraday = { error: String(err.message).slice(0, 160) }; }
        }
      }
    } catch (err) {
      res.status = err instanceof PolicyError ? 'refused' : 'error'; res.note = String(err.message).slice(0, 200); lastError = res.note;
      if (res.status === 'error') emit('warn', 'sandbox step failed', { message: res.note });
    } finally { busy = false; }
    return res;
  }

  // ---- reading ------------------------------------------------------------------------------------------------------------------------
  function status() {
    const cur = store.state(), st = readState(), held = db ? holdings() : [];
    const eh = st.equityHistory, first = eh[0], last = eh.at(-1);
    const pnl = first && last && first.equity > 0 ? { since: first.day, equityPct: (last.equity / first.equity - 1) * 100, spyPct: first.spy && last.spy ? (last.spy / first.spy - 1) * 100 : null } : null;
    return {
      label: LABEL, enabled: on(), hash: cur.hash, buildId: cur.buildId, strategyName: cur.strategy?.name ?? null, dryRun: cur.strategy?.execution.dryRun ?? null, rebalance: cur.strategy?.portfolio.rebalance ?? null,
      strategyError: cur.error ? cur.error.errors.slice(0, 5) : null, loadedAt: cur.loadedAt, killed: st.killed, dataHalt: st.dataHalt || null, lastPlanDay: st.lastPlanDay, lastRebalanceDay: st.lastRebalanceDay,
      lastPlan: st.lastPlan && { day: st.lastPlan.day, entryDay: st.lastPlan.entryDay, rebalance: st.lastPlan.rebalance, dryRun: st.lastPlan.dryRun, regime: st.lastPlan.regime, orders: st.lastPlan.orders, refused: st.lastPlan.refused, targets: st.lastPlan.targets, counts: st.lastPlan.counts, executed: st.lastPlan.executed ?? null, executedAt: st.lastPlan.executedAt ?? null, lateExitsAt: st.lastPlan.lateExitsAt ?? null, lateExits: st.lastPlan.lateExits ?? null },
      lastEquity: last ? { day: last.day, equity: last.equity } : null,
      dayChange: eh.length >= 2 && eh.at(-2).equity > 0 ? { equityPct: (last.equity / eh.at(-2).equity - 1) * 100, spyPct: eh.at(-2).spy && last.spy ? (last.spy / eh.at(-2).spy - 1) * 100 : null } : null,
      openPositions: held.map(p => ({ symbol: p.symbol, entryDay: p.entry_day, exitDay: p.exit_day, fill: p.fill_entry_price })), pnl, lastTune: st.lastTune, lastError,
    };
  }
  function health() {
    if (!db) return { summary: '' };
    try {
      const s = status();
      if (!on()) return { summary: `sandbox strategy: OFF (${LABEL}); strategy ${s.hash ?? 'not loaded'}`, ...s };
      const bits = [`sandbox strategy ${s.hash ?? 'none'} (${LABEL})`, s.killed ? `KILLED: ${s.killed.reason}` : s.dryRun ? 'DRY RUN, no orders sent' : 'live paper orders', `${s.openPositions.length} open`];
      if (s.pnl) bits.push(`P&L ${s.pnl.equityPct.toFixed(2)}% vs SPY ${s.pnl.spyPct === null ? 'n/a' : `${s.pnl.spyPct.toFixed(2)}%`} since ${s.pnl.since}`);
      if (s.strategyError) bits.push(`file refused: ${s.strategyError[0]}`);
      return { summary: bits.join('; '), ...s };
    } catch (err) { return { summary: '', error: String(err.message).slice(0, 200) }; }
  }
    function clearKill() { const s = readState(); s.killed = null; writeState(s); }
  // the owner switched paper orders off by hand (remote chat, CL-0104): the same kill switch the daily-loss rule sets, until clearKill
  function pause(reason = 'paused by the owner') { const s = readState(); if (!s.killed) { s.killed = { at: now(), day: nyDate(now()), reason: String(reason).slice(0, 120) }; writeState(s); emit('warn', `SANDBOX PAUSED: ${s.killed.reason}. Orders are switched off until resumed.`); } return s.killed; }
  function patchState(fn) { const s = readState(); fn(s); writeState(s); return s; }

  const api = { step, plan, runPlan, intradayCheck, status, health, reconcile, readState, patchState, clearKill, pause, loadSeries, membersFor, clockNow, options: o, LABEL };
  const feature = {
    id: 'sandbox',
    async start(ctx) {
      db = ctx.db; stopping = false;
      try { store.load(); } catch (err) { emit('warn', 'sandbox: strategy file could not be loaded', { message: err.message }); }
      if (o.autoRun) {
        const loop = () => {
          if (stopping) return;
          step().catch(err => emit('warn', 'sandbox step failed', { message: err.message })).finally(() => {
            if (stopping) return;
            const c = clockNow(now()), open = c && c.minSinceOpen >= -5 && c.minSinceClose <= 120;
            timer = setTimeout(loop, open ? o.tickOpenMs : o.tickClosedMs); timer.unref?.();
          });
        };
        startTimer = setTimeout(loop, o.startDelayMs); startTimer.unref?.();
      }
    },
    async stop() { stopping = true; clearTimeout(startTimer); clearTimeout(timer); startTimer = timer = null; },
    health,
  };
  return { feature, api };
}

module.exports = { createSandbox, LABEL, SOURCE, PLAN_AFTER_CLOSE_MIN, EXEC_WINDOW_MIN };
