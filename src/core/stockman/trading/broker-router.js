// Feature "broker-router" (vault D23, CL-0068): sends the paper opener's baskets to the user's Alpaca PAPER account as real paper orders, so the
// fills carry real slippage and timing, and writes the fills back into the ledger as source 'broker-paper'. Paper money only (trading/alpaca.js has
// no live host). OFF unless BOTH paperTrading.enabled and broker.enabled are on (and online.broker, and the paper keys in the environment).
//   per tick (every minute while the US market is open, every 5 minutes otherwise):
//   1. RECONCILE  poll the paper account's recent orders; filled ones go to the ledger through the subscribe-only fill port (a repeat is stored once).
//   2. ENTER      in the first ENTRY_WINDOW_MIN minutes after the open: for each in-basket shadow candidate whose entry day is today, was logged
//                 before its entry session (not `late`) and is after the backtest holdout, open a broker-paper ledger position and send ONE
//                 market `day` order for notional USD (capital / 5 sleeves / basket size, capped by broker.maxNotionalUsd). A day jarvis was not
//                 running at the open is never traded afterwards (same honest-start rule as the internal opener).
//   3. EXIT       on the exit day from EXIT_FROM_MIN_BEFORE_CLOSE to the close minus 2 minutes (the rule: exit at the 5th close); for a position whose
//                 exit day is BEFORE today (jarvis was not up then), at any time from 1 minute after the open to 2 minutes before the close
//                 (B-1; it used to wait for the first 30 minutes of a session, so a restart at 11:00 left it for the next morning), with the
//                 note `late-exit=<sessions late>`: ONE market `day` sell for the quantity actually bought. The backtest exits at the closing price;
//                 this sells a few minutes before the close, and the fill's difference is recorded, not hidden.
//   4. CLOSE      a position with both fills is closed in the ledger with no extra cost (the fills already contain the slippage) and the SPY
//                 return over the same dates, but only once SPY's bars for both days exist (benchmark.js, B-4); after 3 sessions without them it
//                 closes with a NULL benchmark and the note `no-benchmark`.
//   PAUSE (B-7): `opts.paused()` is read before EVERY order, entries and exits. While it is true the router still reconciles and closes positions (recording
//   what happened is not an order) but sends nothing and its step says `paused`. The worker wires it to the sandbox's kill switch, so "pause" over Discord,
//   the daily-loss kill switch and `strategy` pausing stop every order path.
//   Idempotent: the client order id is sm-<positionId>-<leg>, a repeated send returns the existing order, and every step re-reads the ledger.
//   Limits: market orders on a paper account fill at simulated prices; notional (fractional) orders are `day` market orders only; at most
//   MAX_OPEN open positions. Nothing here is advice and no result is a prediction.
const { nyDate, nyWallToMs, addDays } = require('../features/ny-time');
const { dayInfo, isTradingDay, tradingDays } = require('../features/calendar-rules');
const { StockmanError, PolicyError } = require('../errors');
const { createAlpacaFillPort, parseClientOrderId } = require('./alpaca');
const { benchmarkFor } = require('./benchmark');

const SOURCE = 'broker-paper';
const ENTRY_WINDOW_MIN = 30, EXIT_FROM_MIN_BEFORE_CLOSE = 15, EXIT_UNTIL_MIN_BEFORE_CLOSE = 2, MAX_OPEN = 200;
const COMPARE_AFTER_CLOSE_MIN = 20;
const MAX_EXIT_ATTEMPTS = 5, QTY_TOL = 1e-6, DEAD = ['rejected', 'canceled', 'cancelled', 'expired'];

function createBrokerRouter({ ledger, shadow, scoring, alpaca, now = Date.now, opts = {} } = {}) {
  for (const [n, x] of Object.entries({ ledger, shadow, scoring, alpaca })) if (!x) throw new TypeError(`broker router needs the ${n}`);
  const o = { enabled: false, capitalUsd: 20000, benchmark: 'SPY', tickOpenMs: 60000, tickClosedMs: 5 * 60000, startDelayMs: 15000, autoRun: true, paused: () => false, ...opts };
  const ledgerBuild = `${scoring.build}/L5/vol`;
  let db = null, log = null, stopping = false, busy = false, timer = null, startTimer = null, port = null, off = null, last = null, lastCompare = null, compareDay = null;

  const need = () => { if (!db) throw new StockmanError('broker router: not started'); return db; };
  const orderOf = p => { const m = /\border=(\S+)/.exec(p.note || ''); return m ? m[1] : null; };
  const exitOrderOf = p => { const m = /\bexit=(\S+)/.exec(p.note || ''); return m ? m[1] : null; };
  const noteSet = (p, add) => { const n = `${(p.note || '').trim()} ${add}`.trim(); ledger.annotate(p.id, n); p.note = n; };
  const isPaused = () => { try { return Boolean(o.paused()); } catch { return true; } };   // an unreadable switch is treated as pressed
  const failsOf = p => { const m = /\bexit-failed=(\d+)/.exec(p.note || ''); return m ? Number(m[1]) : 0; };
  // shares bought and sold so far (sum of the fills of that leg); nulls = fills stored without a quantity (then the quantities cannot be compared)
  const qtyOf = (id, leg) => { const r = need().stmt('SELECT SUM(quantity) AS q, SUM(quantity IS NULL) AS nulls FROM paper_fill WHERE position_id = ? AND leg = ? AND source = ?').get(id, leg, SOURCE); return { q: Number(r.q) || 0, nulls: Number(r.nulls) || 0 }; };
  const barOn = (symbol, day) => need().stmt('SELECT open, close, adj_close AS adj FROM bar WHERE symbol = ? AND day = ?').get(symbol, day) || null;
  const notionalFor = basketSize => Math.min(alpaca.options.maxNotionalUsd, Math.round((o.capitalUsd / 5 / Math.max(1, basketSize)) * 100) / 100);

  // where "now" sits in today's session: { day, open, close, minSinceOpen, minToClose } or null on a closed day
  function clockNow(t) {
    const day = nyDate(t);
    if (!isTradingDay(day)) return null;
    const i = dayInfo(day);
    const openMs = nyWallToMs(day, i.open), closeMs = nyWallToMs(day, i.close);
    return { day, openMs, closeMs, minSinceOpen: (t - openMs) / 60000, minToClose: (closeMs - t) / 60000 };
  }

  async function reconcile(t) {
    const after = new Date(t - 9 * 86400000).toISOString();
    const orders = await alpaca.listOrders({ status: 'all', after });
    const delivered = port.deliverFilled(orders);     // filled orders, and terminal orders that ended with a partial fill
    return { seen: orders.length, delivered, ...settleTerminal(orders) };
  }

  // DAILY COMPARE WITH THE BROKER (B-8, report only): once per trading day, at least 20 minutes after the close, the broker's positions are compared by symbol with the
  // ledger's open broker-paper quantity (entry fills minus exit fills, router and sandbox together). diffs = symbols StockMan holds whose quantity differs;
  // brokerOnly = symbols the account holds that no StockMan position explains (older orders of the account: information, not an error). It never places an order and never
  // edits the ledger. A failed call keeps the previous result and records the error. Self-check ledger_vs_broker and broker_only read it from status().
  async function compareBroker(c, t) {
    try {
      const held = await alpaca.positions();
      const mine = new Map();
      for (const r of need().stmt(`SELECT p.symbol AS symbol, COALESCE(SUM(CASE f.leg WHEN 'entry' THEN f.quantity ELSE -f.quantity END), 0) AS q
        FROM paper_position p LEFT JOIN paper_fill f ON f.position_id = p.id AND f.source = ? WHERE p.source = ? AND p.status = 'open' GROUP BY p.symbol`).all(SOURCE, SOURCE)) mine.set(r.symbol, Number(r.q) || 0);
      const broker = new Map(held.map(h => [h.symbol, Number(h.qty) || 0]));
      const diffs = [], brokerOnly = [];
      for (const [symbol, q] of mine) if (q > QTY_TOL) { const bq = broker.get(symbol) || 0; if (Math.abs(q - bq) > QTY_TOL) diffs.push({ symbol, ledgerQty: q, brokerQty: bq }); }
      for (const [symbol, bq] of broker) if (bq > QTY_TOL && !(mine.get(symbol) > QTY_TOL)) brokerOnly.push({ symbol, qty: bq });
      lastCompare = { day: c.day, at: t, diffs, brokerOnly }; compareDay = c.day;
      return { diffs: diffs.length, brokerOnly: brokerOnly.length };
    } catch (err) {
      const message = String(err.message).slice(0, 160);
      lastCompare = { ...(lastCompare || { day: null, at: null, diffs: [], brokerOnly: [] }), error: message, errorAt: t };
      return { error: message };
    }
  }

  // Orders that ended without (all of) their fill (B-3). Re-read every tick and idempotent: a handled order no longer matches the note or the open status.
  //   ENTRY rejected, canceled or expired with no fill: the position is cancelled (no open row with no fill for ever; the note keeps candidate=).
  //   EXIT that ended: the dead order id leaves the note and `exit-failed=<n>` counts it, so exit() sends again under a NEW client order id
  //   (sm-<id>-exit-r<n+1>: Alpaca returns the old dead order for a repeated id). Not when everything bought was sold already.
  function settleTerminal(orders) {
    const res = { cancelled: 0, retried: 0 };
    for (const ord of orders) {
      const m = parseClientOrderId(ord.clientOrderId);
      if (!m || !DEAD.includes(ord.status)) continue;
      const p = ledger.getPosition(m.positionId);
      if (!p || p.source !== SOURCE || p.status !== 'open') continue;
      if (m.leg === 'entry') {
        if (orderOf(p) === ord.id && p.fill_entry_price === null && !(ord.filledQty > 0)) { ledger.cancel(p.id, `entry order ${ord.status}`); res.cancelled++; }
      } else if (exitOrderOf(p) === ord.id) {
        const bought = qtyOf(p.id, 'entry'), sold = qtyOf(p.id, 'exit');
        if (bought.q > 0 && sold.q >= bought.q - QTY_TOL) continue;       // all sold: the close step settles it
        const note = (p.note || '').replace(/\blate-exit(=\d+)?/g, '').replace(/\bexit=\S+/g, '').replace(/\bexit-failed=\d+/g, '').replace(/\s+/g, ' ').trim();
        ledger.annotate(p.id, `${note} exit-failed=${failsOf(p) + 1}`.trim()); res.retried++;
      }
    }
    return res;
  }

  async function enter(c, t) {
    const d = need();
    const rows = d.stmt(`SELECT c.candidate_id AS id, c.run_id AS runId, c.day, c.symbol, c.score, c.entry_day AS entryDay, c.exit_day AS exitDay,
        (SELECT COUNT(*) FROM candidate k WHERE k.run_id = c.run_id AND k.scoring_build = c.scoring_build AND k.in_basket = 1) AS basketSize
      FROM candidate c JOIN shadow_day s ON s.day = c.day AND s.scoring_build = c.scoring_build
      WHERE c.scoring_build = ? AND c.in_basket = 1 AND c.entry_day = ? AND c.day > ? AND s.late = 0 ORDER BY c.rank`).all(scoring.build, c.day, shadow.HOLDOUT_END);
    const res = { candidates: rows.length, opened: 0, sent: 0, failed: 0 };
    const openNow = Number(d.stmt("SELECT COUNT(*) AS n FROM paper_position WHERE source = ? AND scoring_build = ? AND status = 'open'").get(SOURCE, ledgerBuild).n);
    for (const r of rows) {
      if (stopping) break;
      if (isPaused()) { res.paused = true; break; }      // before the ledger row too: no position for an order that was not sent
      let p = d.stmt('SELECT * FROM paper_position WHERE source = ? AND run_id = ? AND symbol = ? AND scoring_build = ?').get(SOURCE, r.runId, r.symbol, ledgerBuild);
      if (!p) {
        if (openNow + res.opened >= MAX_OPEN) break;
        const sig = barOn(r.symbol, r.day);
        const id = ledger.open({ source: SOURCE, runId: r.runId, basketId: `${r.runId}/${ledgerBuild}`, sleeve: null, scoringBuild: ledgerBuild, symbol: r.symbol, weight: 1 / r.basketSize, score: r.score, signalDay: r.day, entryDay: r.entryDay, exitDay: r.exitDay,
          expectedEntryPrice: sig && sig.adj > 0 ? sig.adj : null, note: `candidate=${r.id}` });
        p = ledger.getPosition(id); res.opened++;
      }
      if (orderOf(p)) continue;                       // already sent (a restart re-reads the ledger, so it is never sent twice)
      try {
        const ord = await alpaca.placeOrder({ positionId: p.id, leg: 'entry', symbol: p.symbol, notionalUsd: notionalFor(r.basketSize), timeInForce: 'day' });
        noteSet(p, `order=${ord.id}`); res.sent++;
      } catch (err) {
        if (err instanceof PolicyError) throw err;   // switched off or no keys: stop the whole step
        res.failed++; log?.warn?.('broker router: entry order failed', { symbol: p.symbol, message: String(err.message).slice(0, 200) });
      }
    }
    return res;
  }

  // w = { today, overdue }: which windows are open now. A position whose exit day is today needs `today`; one whose exit day has passed needs `overdue`.
  async function exit(c, w) {
    const d = need();
    const open = d.stmt("SELECT * FROM paper_position WHERE source = ? AND status = 'open' AND scoring_build = ? AND exit_day <= ? AND fill_entry_price IS NOT NULL ORDER BY id").all(SOURCE, ledgerBuild, c.day);
    const res = { due: open.length, sent: 0, failed: 0 };
    for (const p of open) {
      if (stopping) break;
      if (exitOrderOf(p)) continue;
      const late = p.exit_day < c.day;
      if (late ? !w.overdue : !w.today) continue;
      if (isPaused()) { res.paused = true; break; }
      const fails = failsOf(p);
      if (fails >= MAX_EXIT_ATTEMPTS) continue;          // gave up: the self-check (exit_overdue) shows it
      const qty = qtyOf(p.id, 'entry').q - qtyOf(p.id, 'exit').q;   // what was bought and not sold yet (a partial exit leaves a remainder)
      if (!(qty > QTY_TOL)) continue;
      try {
        const ord = await alpaca.placeOrder({ positionId: p.id, leg: 'exit', symbol: p.symbol, qty, timeInForce: 'day', attempt: fails + 1 });
        noteSet(p, `exit=${ord.id}${late ? ` late-exit=${tradingDays(addDays(p.exit_day, 1), c.day).length}` : ''}`); res.sent++;
      } catch (err) {
        if (err instanceof PolicyError) throw err;
        res.failed++; log?.warn?.('broker router: exit order failed', { symbol: p.symbol, message: String(err.message).slice(0, 200) });
      }
    }
    return res;
  }

  function closeFilled() {
    const d = need();
    let n = 0;
    for (const p of d.stmt("SELECT * FROM paper_position WHERE source = ? AND status = 'open' AND scoring_build = ? AND fill_entry_price IS NOT NULL AND fill_exit_price IS NOT NULL").all(SOURCE, ledgerBuild)) {
      const b = benchmarkFor(d, { benchmark: o.benchmark, entryDay: p.entry_day, exitDay: p.exit_day });
      if (b.status === 'wait') continue;                                 // SPY's bar for the exit day is stored after the close: try again next tick
      const bought = qtyOf(p.id, 'entry'), sold = qtyOf(p.id, 'exit');   // a position closes only when what was sold equals what was bought (B-3)
      if (!bought.nulls && !sold.nulls && sold.q < bought.q - QTY_TOL) continue;
      try { if (b.status === 'give-up') noteSet(p, 'no-benchmark'); ledger.close(p.id, { costBps: 0, benchmarkReturn: b.value }); n++; } catch (err) { log?.warn?.('broker router: could not close', { id: p.id, message: String(err.message).slice(0, 200) }); }
    }
    return n;
  }

  async function step() {
    if (!db) throw new StockmanError('broker router: not started');
    if (!o.enabled) return { status: 'off' };
    if (busy) return { status: 'busy' };
    busy = true;
    const t = now(), res = { status: 'ok', at: t };
    try {
      const c = clockNow(t);
      try { res.reconcile = await reconcile(t); } catch (err) { if (err instanceof PolicyError) { res.status = 'refused'; res.note = err.message; last = res; return res; } res.reconcile = { error: String(err.message).slice(0, 160) }; }
      if (c && -c.minToClose >= COMPARE_AFTER_CLOSE_MIN && compareDay !== c.day) res.compare = await compareBroker(c, t);
      const paused = isPaused();
      if (paused) { res.paused = true; res.status = 'paused'; }
      if (c && !paused) {
        if (c.minSinceOpen >= 0 && c.minSinceOpen <= ENTRY_WINDOW_MIN) res.enter = await enter(c, t);
        const sellWindow = c.minToClose <= EXIT_FROM_MIN_BEFORE_CLOSE && c.minToClose >= EXIT_UNTIL_MIN_BEFORE_CLOSE;
        const overdueWindow = c.minSinceOpen >= 1 && c.minToClose >= EXIT_UNTIL_MIN_BEFORE_CLOSE;   // a missed exit goes out at any time of a later session
        if (sellWindow || overdueWindow) res.exit = await exit(c, { today: sellWindow, overdue: overdueWindow });
      }
      res.closed = closeFilled();
    } catch (err) {
      res.status = err instanceof PolicyError ? 'refused' : 'error'; res.note = String(err.message).slice(0, 200);
      if (res.status === 'error') log?.warn?.('broker router step failed', { message: res.note });
    } finally { busy = false; }
    last = res;
    return res;
  }

  function status() {
    const d = need();
    const by = d.stmt('SELECT status, COUNT(*) AS n FROM paper_position WHERE source = ? GROUP BY status').all(SOURCE).map(r => [r.status, Number(r.n)]);
    return { enabled: o.enabled, paused: isPaused(), brokerCompare: lastCompare, positions: Object.fromEntries(by), last: last && { status: last.status, at: last.at, note: last.note ?? null }, capitalUsd: o.capitalUsd };
  }
  function health() {
    if (!db) return { summary: '' };
    try {
      if (!o.enabled) return { summary: 'broker router: OFF (needs paper trading and broker orders both switched on)' };
      const s = status(), p = s.positions;
      return { summary: `broker router (Alpaca paper): ${p.open || 0} open, ${p.closed || 0} closed positions${s.last ? `; last step ${s.last.status}${s.last.note ? ` (${s.last.note})` : ''}` : ''}; paper money only`, ...s };
    } catch (err) { return { summary: '', error: String(err.message).slice(0, 200) }; }
  }

  const api = { step, status, health, options: o, clockNow };
  const feature = {
    id: 'broker-router',
    async start(ctx) {
      db = ctx.db; log = ctx.log; stopping = false;
      port = createAlpacaFillPort();
      // the 9-day reconcile re-delivers every filled order each tick; a fill that cannot be stored (e.g. the CL-0069 test trade's sm-993660, which has no ledger
      // position) would repeat the same warning every few minutes, so each fill is reported once per start
      const reported = new Set();
      off = ledger.attachFillSource(port, { onError: (e, f) => {
        const key = f && f.externalId; if (key && reported.has(key)) return; if (key) reported.add(key);
        log?.warn?.('broker router: fill not stored', { message: String(e.message).slice(0, 160), fill: key });
      } });
      if (o.enabled && o.autoRun) {
        const loop = () => {
          if (stopping) return;
          step().catch(err => log?.warn?.('broker router step failed', { message: err.message })).finally(() => {
            if (stopping) return;
            const c = clockNow(now()), open = c && c.minSinceOpen >= -1 && c.minToClose >= 0;
            timer = setTimeout(loop, open ? o.tickOpenMs : o.tickClosedMs); timer.unref?.();
          });
        };
        startTimer = setTimeout(loop, o.startDelayMs); startTimer.unref?.();
      }
    },
    async stop() { stopping = true; clearTimeout(startTimer); clearTimeout(timer); startTimer = timer = null; try { off?.(); } catch { /* gone */ } },
    health,
  };
  return { feature, api };
}

module.exports = { createBrokerRouter, SOURCE, ENTRY_WINDOW_MIN, EXIT_FROM_MIN_BEFORE_CLOSE, MAX_OPEN };
