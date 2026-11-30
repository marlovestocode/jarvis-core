'use strict';
// StockMan → cortex writer (vault D30, CL-0050). Runs in jarvis's main process, outside any conversational turn.
//
// On every `trade-closed` event from the engine (and once at start) it asks the engine for closed paper trades after the last one it
// stored and, for each, in one cortex transaction. The cursor is the pair (closed_at, position id), cortex meta `stockman.lastTradeCursor` =
// "<closedAt>:<positionId>" (CL-0147): positions close out of id order, so the old position-id cursor never wrote a lower id that closed later (audit B4).
//   - upserts entity nodes `stock:SYMBOL` and `strategy:BUILD` (text from a template, never from a model),
//   - adds one event of kind `trade` on the instrument node, carrying the ledger's numbers,
//   - links strategy → instrument with edge type `traded` (a win grows it), and on a loss weakens that one edge at once; a trade with no benchmark
//     (win unknown) changes no edge,
//   - advances the stored cursor.
// The source is kind `tool`, ref `stockman-engine`, and the writes pass tainted: false legitimately: the writer reads no outside text,
// only the engine's ledger (D11, G12). Idempotent: the id moves inside the same transaction as the writes, so a crash replays at most
// what was not committed, and a re-run writes nothing twice.

const META_KEY = 'stockman.lastTradeId';          // the old cursor (a position id): kept up to date as the highest id written, so an older build never replays
const CURSOR_KEY = 'stockman.lastTradeCursor';    // the cursor now: "<closedAt>:<positionId>"
const SOURCE_REF = 'stockman-engine';
const pct = x => (x === null || x === undefined || !Number.isFinite(x) ? 'n/a' : (x * 100).toFixed(2) + '%');
// six decimals: enough for a return, and no long digit run (the cortex refuses 13+ digits in a row as a possible card number)
const r6 = x => (x === null || x === undefined || !Number.isFinite(x) ? null : Math.round(x * 1e6) / 1e6);
const SYMBOL_RE = /^[A-Z][A-Z0-9.\-]{0,9}$/;
const BUILD_RE = /^[A-Za-z0-9._\-/]{1,60}$/;

function createCortexWriter({ cortex, request, bus = null, log = () => {}, retryMs = 30_000, batchSize = 200 } = {}) {
  if (!cortex || typeof request !== 'function') throw new Error('cortex writer needs cortex and request');
  let busy = false, again = false, sourceId = null, off = null, retryTimer = null, stopped = false;
  // failed syncs since the last one that worked: only the first is logged (CL-0115). The engine's own start and stop made
  // 67 "sync failed: engine is starting/stopped" lines in 3 days with no trade at stake; the retry is unchanged.
  let failing = 0;

  function source() {
    if (sourceId) return sourceId;
    sourceId = cortex.source.find({ kind: 'tool', ref: SOURCE_REF }) || cortex.source.add({ kind: 'tool', ref: SOURCE_REF, title: 'StockMan engine (paper trades)' });
    return sourceId;
  }

  function valid(t) {
    return t && Number.isInteger(t.positionId) && t.positionId > 0 && SYMBOL_RE.test(String(t.symbol || '')) && BUILD_RE.test(String(t.build || ''))
      && [t.netReturn, t.grossReturn].every(v => v === null || Number.isFinite(v));
  }

  const parse = v => { const m = /^(\d+):(\d+)$/.exec(String(v ?? '')); return m ? { at: Number(m[1]), id: Number(m[2]) } : null; };
  const after = (a, b) => a.at > b.at || (a.at === b.at && a.id > b.id);
  // the cursor moves inside the trade's own cortex transaction; the old id key follows as the highest id written (never backwards)
  function setCursor(c) {
    cortex.meta.set(CURSOR_KEY, `${c.at}:${c.id}`);
    if (c.id > (Number(cortex.meta.get(META_KEY)) || 0)) cortex.meta.set(META_KEY, String(c.id));
  }
  // where to start: the stored pair; else, from the old id cursor, the close of THAT position (the trades already written are exactly the closed
  // ones up to it); else (neither key) the beginning. An old cursor whose position cannot be found throws: a replay would write every trade twice.
  async function resolveCursor() {
    const have = parse(cortex.meta.get(CURSOR_KEY));
    if (have) return have;
    const old = Number(cortex.meta.get(META_KEY)) || 0;
    if (!old) return { at: 0, id: 0 };
    const r = await request('closeCursor', { positionId: old });
    if (!r || r.found !== true) throw new Error(`the old cursor (position ${old}) is not a closed live position, so the new cursor cannot be derived; not replaying (it would write every trade twice)`);
    const c = { at: Number(r.closedAt), id: Number(r.id) };
    cortex.meta.set(CURSOR_KEY, `${c.at}:${c.id}`);
    log(`stockman cortex: cursor moved from position ${old} to its close (${c.at}:${c.id})`);
    return c;
  }

  function writeOne(t) {
    const src = source();
    const stock = cortex.node.upsert({ kind: 'entity', key: `stock:${t.symbol}`, text: `${t.symbol} (stock, traded by StockMan on paper)`, source: src, tainted: false, importance: 0.3 });
    const strat = cortex.node.upsert({ kind: 'entity', key: `strategy:${t.build}`, text: `StockMan paper strategy ${t.build}`, source: src, tainted: false, importance: 0.3 });
    cortex.event.add({ kind: 'trade', nodeId: stock.id, payload: {
      positionId: t.positionId, source: t.source, build: t.build, symbol: t.symbol, runId: t.runId ?? null, candidateId: t.candidateId ?? null,
      entryDay: t.entryDay, exitDay: t.exitDay, grossReturn: r6(t.grossReturn), netReturn: r6(t.netReturn), benchmarkReturn: r6(t.benchmarkReturn),
      excessReturn: r6(t.excessReturn), win: t.win,
    } });
    // a win grows the edge; a loss only weakens it (creating it first if this pair never traded, so the loss is recorded); an unknown result
    // (no benchmark, win null) is not a win and changes no edge
    if (t.win === false) {
      if (!cortex.weakenEdge(strat.id, stock.id, 'traded')) { cortex.link(strat.id, stock.id, 'traded'); cortex.weakenEdge(strat.id, stock.id, 'traded'); }
    } else if (t.win === true) cortex.link(strat.id, stock.id, 'traded');
    setCursor({ at: t.closedAt, id: t.positionId });
    return `${t.symbol} ${t.build}: net ${pct(t.netReturn)}, vs SPY ${pct(t.excessReturn)}`;
  }

  // replay everything after the stored id; returns how many trades were written
  async function sync() {
    if (busy) { again = true; return 0; }
    busy = true;
    let written = 0;
    try {
      do {
        again = false;
        for (;;) {
          let cur = await resolveCursor();
          const batch = await request('closedTrades', { afterClosedAt: cur.at, afterId: cur.id, limit: batchSize });
          if (!Array.isArray(batch) || batch.length === 0) break;
          for (const t of batch) {
            const key = { at: Number(t?.closedAt), id: Number(t?.positionId) };
            if (!valid(t) || !Number.isFinite(key.at) || !after(key, cur)) {
              log(`stockman cortex: skipped a malformed trade row (${String(t?.positionId)})`);
              if (Number.isFinite(key.at) && Number.isInteger(key.id) && after(key, cur)) { setCursor(key); cur = key; }
              continue;
            }
            cortex.transaction(() => writeOne(t));
            cur = key;
            written++;
          }
          if (batch.length < batchSize) break;
        }
      } while (again);
      if (failing) log(`stockman cortex: sync works again after ${failing} failed tr${failing === 1 ? 'y' : 'ies'}`);
      failing = 0;
    } catch (err) {
      if (failing++ === 0) log(`stockman cortex: sync failed: ${err.message} (retrying; further failures are not logged until a sync works)`);
      // the engine's start events reach jarvis before the supervisor marks it running (seen live, CL-0083): try once more a little later
      if (!retryTimer && !stopped) { retryTimer = setTimeout(() => { retryTimer = null; sync(); }, retryMs); retryTimer.unref?.(); }
    } finally { busy = false; }
    if (written) log(`stockman cortex: wrote ${written} closed paper trade(s)`);
    return written;
  }

  function start() {
    if (bus && typeof bus.on === 'function') {
      off = bus.on('stockman', e => { if (e && (e.topic === 'trade-closed' || e.topic === 'ready')) sync(); });
    }
    return sync();
  }
  function stop() { stopped = true; clearTimeout(retryTimer); retryTimer = null; try { if (typeof off === 'function') off(); } catch { /* bus gone */ } off = null; }

  return { start, stop, sync, META_KEY, CURSOR_KEY, SOURCE_REF };
}

module.exports = { createCortexWriter, META_KEY, CURSOR_KEY, SOURCE_REF };
