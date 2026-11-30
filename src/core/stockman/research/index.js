'use strict';
// Feature "research" (vault D33, CL-0103): the nightly research agent. After the close, once the day's bars are stored, it screens the index members
// with screen.js (SEC revenue growth and margin, price momentum, volatility, trend), keeps the top ten as "research candidates", counts recent headlines for
// them, and writes everything to <data>/stockman.research.json: no table, no schema change. It places NO order and feeds NO strategy: the picks are logged and
// then forward-tested here, close to close over 5 sessions against SPY, gross of costs, so a few weeks of results show whether the picks beat the market
// at all. Labeled "research, not evidence of an edge". LLMs write no number: scores come from code, outside text is only counted.
//   file:   { build, latest: { day, createdAt, period, picks[], counts, sources }, history: [{ day, picks: [symbols] }] (250 at most), evals: { <day>: { exitDay, n, ret, spy, excess } },
//            fundamentals: { day, period, bySymbol: { SYM: { growth, margin } } } (CL-0119: every member with SEC figures, not only the picks) }
//   summary: reports evaluated, mean excess per report, share of reports above SPY (gross, 5 sessions, overlapping: a mean, not an independent test).
const fs = require('node:fs');
const path = require('node:path');
const { createSources } = require('./sources');
const { BUILD, priceFactors, rank } = require('./screen');
const { nyDate, addDays } = require('../features/ny-time');
const { nextTradingDay, sessionCloseMs } = require('../features/calendar-rules');
const { StockmanError } = require('../errors');

const HORIZON = 5, KEEP = 250, AFTER_CLOSE_MIN = 75;
const mean = a => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
const pct = x => (typeof x === 'number' && Number.isFinite(x) ? `${x >= 0 ? '+' : ''}${(x * 100).toFixed(2)}%` : 'n/a');

function createResearch({ fetcher, data, file, sources = null, now = Date.now, opts = {} } = {}) {
  for (const [n, x] of Object.entries({ data, file })) if (!x) throw new TypeError(`research needs the ${n}`);
  const o = { autoRun: true, startDelayMs: 180_000, tickMs: 10 * 60_000, topN: 10, benchmark: 'SPY', headlines: true, tickerFile: null, ...opts };
  const src = sources || createSources({ fetcher, now, tickerFile: o.tickerFile });
  let db = null, log = null, link = null, timer = null, busy = false, stopping = false, last = null;

  const need = () => { if (!db) throw new StockmanError('research: not started'); return db; };
  const read = () => { try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return j && typeof j === 'object' ? j : null; } catch { return null; } };
  const write = j => { const tmp = `${file}.tmp`; fs.writeFileSync(tmp, JSON.stringify(j)); fs.renameSync(tmp, file); };
  const sessionsAfter = (day, n) => { let d = day; for (let i = 0; i < n; i++) d = nextTradingDay(d); return d; };

  function members(day) {
    const m = data.universe.membersAsOf(day), out = new Set();
    for (const k of ['sp500', 'ndx100']) if (m[k]) for (const s of m[k].symbols) out.add(s);
    if (!out.size) throw new StockmanError(`research: no membership list on or before ${day}`);
    return [...out];
  }

  // symbol → { adj[], close[], volume[] } oldest first, over about 380 calendar days up to `day`
  function loadSeries(day, symbols) {
    const rows = need().stmt('SELECT symbol, adj_close AS a, close AS c, volume AS v FROM bar WHERE day >= ? AND day <= ? AND symbol IN (SELECT value FROM json_each(?)) ORDER BY symbol, day')
      .all(addDays(day, -380), day, JSON.stringify(symbols));
    const by = new Map();
    for (const r of rows) {
      if (![r.a, r.c, r.v].every(x => typeof x === 'number' && Number.isFinite(x) && x >= 0)) continue;
      let s = by.get(r.symbol); if (!s) by.set(r.symbol, s = { adj: [], close: [], volume: [] });
      s.adj.push(r.a); s.close.push(r.c); s.volume.push(r.v);
    }
    return by;
  }

  const adjOn = (symbol, day) => { const r = need().stmt('SELECT adj_close AS a FROM bar WHERE symbol = ? AND day = ?').get(symbol, day); return r && r.a > 0 ? r.a : null; };

  // forward test: for every stored report whose 5th session after it has a stored bar, the mean return of its picks minus SPY's (close to close, gross)
  function evaluate(file_) {
    const lastBar = data.bars.lastBarDay();
    for (const h of file_.history) {
      if (file_.evals[h.day]) continue;
      const exitDay = sessionsAfter(h.day, HORIZON);
      if (!lastBar || lastBar < exitDay) continue;
      const spy0 = adjOn(o.benchmark, h.day), spy1 = adjOn(o.benchmark, exitDay);
      const rets = h.picks.map(s => { const a = adjOn(s, h.day), b = adjOn(s, exitDay); return a && b ? b / a - 1 : null; }).filter(x => x !== null);
      if (!spy0 || !spy1 || !rets.length) continue;
      const ret = mean(rets), spy = spy1 / spy0 - 1;
      file_.evals[h.day] = { exitDay, n: rets.length, ret, spy, excess: ret - spy };
    }
    const keep = new Set(file_.history.map(h => h.day));
    for (const d of Object.keys(file_.evals)) if (!keep.has(d)) delete file_.evals[d];
  }
  function summary(f) {
    const ev = Object.values(f?.evals || {});
    return { reports: (f?.history || []).length, evaluated: ev.length, meanExcess: ev.length ? mean(ev.map(e => e.excess)) : null, share: ev.length ? ev.filter(e => e.excess > 0).length / ev.length : null };
  }

  // build and store the report for `day` (a day whose bars are stored)
  async function run({ day = data.bars.lastBarDay() } = {}) {
    if (!day) throw new StockmanError('research: no bars stored yet');
    const f = read() || { build: BUILD, latest: null, history: [], evals: {} };
    const syms = members(day), series = loadSeries(day, syms);
    const [ticker, fund] = await Promise.all([src.tickerMap(), src.fundamentals()]);
    const entryDay = nextTradingDay(day), exitDay = sessionsAfter(entryDay, HORIZON);
    const rows = [];
    for (const symbol of syms) {
      const s = series.get(symbol), pf = s ? priceFactors(s) : null;
      const cik = ticker.get(symbol), fu = cik !== undefined ? fund.byCik.get(cik) : null;
      let earnings = false;
      if (pf && data.earnings) { try { const e = data.earnings.flags({ symbol, entryDay, exitDay }); earnings = Boolean(e.earnings_in_window); } catch { /* no calendar for it */ } }
      rows.push({ symbol, ...(pf || {}), growth: fu ? fu.growth : null, margin: fu ? fu.margin : null, earnings });
    }
    const { picks, counts } = rank(rows, { topN: o.topN });
    let newsOk = 0;
    if (o.headlines) for (const p of picks) { try { p.news3d = await src.headlineCount(p.symbol); newsOk++; } catch { p.news3d = null; } }
    const latest = { day, createdAt: now(), build: BUILD, period: fund.period, picks, counts: { ...counts, members: syms.length, withSecId: rows.filter(r => ticker.has(r.symbol)).length }, sources: { sec: fund.period, headlines: newsOk } };
    f.build = BUILD; f.latest = latest;
    // every member's SEC revenue growth and net margin for the same quarter, so jarvis can describe any stock, not only the picks (CL-0119)
    const bySymbol = {};
    const rnd = x => (typeof x === 'number' && Number.isFinite(x) ? Math.round(x * 1e4) / 1e4 : null);
    for (const r of rows) { const g = rnd(r.growth), m = rnd(r.margin); if (g !== null || m !== null) bySymbol[r.symbol] = { growth: g, margin: m }; }
    f.fundamentals = { day, period: fund.period, bySymbol };
    f.history = [...f.history.filter(h => h.day !== day), { day, picks: picks.map(p => p.symbol) }].sort((a, b) => (a.day < b.day ? -1 : 1)).slice(-KEEP);
    evaluate(f);
    write(f);
    last = { ok: true, day, picks: picks.length, at: now() };
    try { link?.publish?.('research', { day, build: BUILD, picks: picks.map(p => p.symbol) }); } catch { /* the link is best effort */ }
    log?.info?.(`research ${day}: ${picks.length} candidates from ${counts.eligible} eligible of ${syms.length} (SEC ${fund.period})`, { top: picks.slice(0, 5).map(p => p.symbol) });
    return latest;
  }

  // once per day of stored bars, 75 minutes after that session's close; also catches up after the PC was off
  async function step() {
    if (!db || busy || stopping) return { status: 'idle' };
    const day = data.bars.lastBarDay();
    if (!day) return { status: 'no bars' };
    const f = read();
    if (f?.latest?.day === day) { const before = JSON.stringify(f.evals); evaluate(f); if (JSON.stringify(f.evals) !== before) write(f); return { status: 'current', day }; }
    if (now() < sessionCloseMs(day) + AFTER_CLOSE_MIN * 60000) return { status: 'waiting', day };
    busy = true;
    try { return { status: 'ran', latest: await run({ day }) }; }
    catch (err) { last = { ok: false, error: String(err.message).slice(0, 160), at: now() }; log?.warn?.('research run failed', { message: last.error }); return { status: 'failed', error: last.error }; }
    finally { busy = false; }
  }

  const latest = () => read();
  function health() {
    if (!db) return { summary: '' };
    const f = read(), s = summary(f), L = f?.latest;
    const fw = s.evaluated ? `forward test ${s.evaluated} report${s.evaluated === 1 ? '' : 's'}, mean ${pct(s.meanExcess)} vs SPY over ${HORIZON} sessions` : 'forward test: no result yet';
    return { summary: L ? `research (${BUILD}): ${L.picks.length} candidates for ${L.day} (${L.picks.slice(0, 3).map(p => p.symbol).join(', ')}); ${fw}; research only, not evidence of an edge` : `research (${BUILD}): no report yet${last && !last.ok ? ` (last run failed: ${last.error})` : ''}`, ...s, last };
  }

  const api = { run, step, latest, health, summary: () => summary(read()), options: o };
  const feature = {
    id: 'research',
    async start(ctx) {
      db = ctx.db; log = ctx.log; link = ctx.link; stopping = false;
      if (o.autoRun) {
        const loop = () => { if (stopping) return; step().catch(err => log?.warn?.('research step failed', { message: err.message })).finally(() => { if (stopping) return; timer = setTimeout(loop, o.tickMs); timer.unref?.(); }); };
        timer = setTimeout(loop, o.startDelayMs); timer.unref?.();
      }
    },
    async stop() { stopping = true; clearTimeout(timer); timer = null; },
    health,
  };
  return { feature, api };
}

module.exports = { createResearch, HORIZON, KEEP };
