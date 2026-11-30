'use strict';
// Forward-test scoreboard (CL-0118): one honest answer to "is anything working yet?". Every track StockMan runs live, measured the same way against
// SPY with a 95% interval, plus the note 06 checkpoints at 3, 6 and 12 months of live logging. Read-only: shadow outcomes, the ledger, the research
// file and the sandbox's state; no network, no model, no write, no new table.
//
// Method (vault note 06): one value per NON-OVERLAPPING 5-session window (baskets start every session, so neighbours share days), after the
// assumed 10 bps round trip where the value is gross, then the seeded block bootstrap of trading/stats.js. A track "beats SPY" only when the lower
// end of its interval is above 0. With 12 shadow variants and several other tracks, one will look good by luck; that is said with every answer.
// Nothing here can pass the success criteria: those need the frozen holdout, which this module never reads (shadow days start after it).
const { blockBootstrapMean } = require('../trading/stats');
const { fin, mean, r4, nonOverlapping } = require('./series');
const { regimeSeries } = require('./regime');

const COST_BPS = 10;
const MIN_WINDOWS = 8;                 // below this the interval is not worth printing as a verdict
const CHECKPOINTS = [{ months: 3, windows: 13 }, { months: 6, windows: 26 }, { months: 12, windows: 50 }];

const addMonths = (day, n) => { const d = new Date(`${day}T12:00:00Z`); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 10); };

function verdict(s) {
  if (!s || s.windows < MIN_WINDOWS) return 'too early';
  if (s.lower95 > 0) return 'beats SPY';
  if (s.upper95 < 0) return 'lags SPY';
  return 'no difference shown';
}

function stat(entries, sessionIndex, costBps, regimeOf = null) {
  const w = nonOverlapping(entries.sort((a, b) => (a[0] < b[0] ? -1 : 1)), sessionIndex);
  const xs = w.map(([, v]) => v - costBps / 1e4);
  const all = entries.map(([, v]) => v - costBps / 1e4);
  const bs = xs.length >= 2 ? blockBootstrapMean(xs) : null;
  const s = {
    windows: xs.length, days: entries.length, from: entries[0]?.[0] ?? null, to: entries.at(-1)?.[0] ?? null,
    mean: r4(xs.length ? mean(xs) : null), lower95: bs ? r4(bs.lower95) : null, upper95: bs ? r4(bs.upper95) : null,
    meanAllDays: r4(all.length ? mean(all) : null), winShare: xs.length ? r4(xs.filter(x => x > 0).length / xs.length) : null, costBps,
  };
  s.verdict = verdict(s);
  // the same windows split by the market's trend on the signal day (research/regime.js): a track that only works in one kind of market shows it here
  if (regimeOf) {
    const g = {};
    for (const [day, v] of w) { const k = regimeOf(day); if (!k) continue; (g[k] ||= []).push(v - costBps / 1e4); }
    s.byTrend = Object.fromEntries(Object.entries(g).map(([k, a]) => [k, { windows: a.length, mean: r4(mean(a)) }]));
  }
  return s;
}

function createScoreboard({ getDb, scoring, research = null, sandbox = null, calibration = null, benchmark = 'SPY', costBps = COST_BPS, now = Date.now } = {}) {
  if (typeof getDb !== 'function' || !scoring?.rules) throw new TypeError('scoreboard needs getDb and the scoring api');
  const db = () => { const d = getDb(); if (!d) throw Object.assign(new Error('the engine is still starting'), { code: 'TRANSIENT', retryable: true }); return d; };

  function calendar(d) {
    const days = d.stmt('SELECT day FROM bar WHERE symbol = ? ORDER BY day').all(benchmark).map(r => r.day);
    const idx = new Map(days.map((x, i) => [x, i]));
    return x => (idx.has(x) ? idx.get(x) : null);
  }
  function trendOf(d) {
    const s = { day: [], adj: [] };
    for (const r of d.stmt('SELECT day, adj_close AS a FROM bar WHERE symbol = ? AND adj_close > 0 ORDER BY day').all(benchmark)) { s.day.push(r.day); s.adj.push(r.a); }
    const m = regimeSeries(s);
    return day => m.get(day)?.trend ?? null;
  }

  // per signal day, the basket's mean excess over SPY (gross) for every shadow variant
  function shadowTracks(d, sessionIndex, regimeOf) {
    const out = [];
    for (const [rule, R] of Object.entries(scoring.rules)) {
      // every logged candidate of the build with its outcome (null when not due or a gap): a basket is chosen from all of them, then measured on the filled ones
      const rows = d.stmt(`SELECT c.day AS day, c.symbol AS symbol, c.eligible AS eligible, c.in_basket AS inBasket, c.variants AS variants, o.excess AS excess
        FROM candidate c LEFT JOIN candidate_outcome o ON o.candidate_id = c.candidate_id AND o.status = 'ok' WHERE c.scoring_build = ?`).all(R.build);
      const parsed = rows.map(r => { let v = null; try { v = JSON.parse(r.variants); } catch { v = null; } return { ...r, v }; });
      const size = R.params?.basketSize ?? 20;
      for (const v of R.variants) {
        const byDay = new Map();
        const add = r => { if (fin(r.excess) === null) return; const a = byDay.get(r.day) || []; a.push(r.excess); byDay.set(r.day, a); };
        if (rule === 'reversal' && v.id === R.primary) { for (const r of parsed) if (r.inBasket === 1) add(r); }
        else if (rule === 'reversal') {
          // the reversal rule stores only the other variants' scores: rebuild each day's top 20 among the eligible names (ties A to Z, as selectBasket does)
          const days = new Map();
          for (const r of parsed) { const s = r.v?.[v.id]; if (r.eligible === 1 && fin(s) !== null) { const a = days.get(r.day) || []; a.push({ ...r, s }); days.set(r.day, a); } }
          for (const a of days.values()) a.sort((p, q) => q.s - p.s || (p.symbol < q.symbol ? -1 : 1)).slice(0, size).forEach(add);
        } else for (const r of parsed) if (r.v?.[v.id]?.inBasket) add(r);
        const entries = [...byDay].map(([day, a]) => [day, mean(a)]);
        const label = rule === 'reversal' ? `reversal L${v.lookback} ${v.scaled ? 'vol' : 'raw'}${v.id === R.primary ? ' (primary)' : ''}` : `momentum L${v.lookback} ${v.scaled ? 'vol' : 'raw'}`;
        out.push({ id: `${R.build}/${v.id}`, kind: 'shadow', label, ...stat(entries, sessionIndex, costBps, regimeOf) });
      }
    }
    return out;
  }

  // closed live paper trades: per entry day, the mean of (net - SPY). Internal paper already carries the 10 bps; broker fills carry real costs.
  function ledgerTracks(d, sessionIndex) {
    const rows = d.stmt(`SELECT source, scoring_build AS build, entry_day AS day, net_return AS net, benchmark_return AS bench FROM paper_position
      WHERE source IN ('paper-internal','broker-paper') AND status = 'closed' AND net_return IS NOT NULL AND benchmark_return IS NOT NULL`).all();
    const groups = { opener: new Map(), router: new Map(), sandbox: new Map() };
    for (const r of rows) {
      const g = r.source === 'paper-internal' ? 'opener' : String(r.build).startsWith('sbx-') ? 'sandbox' : 'router';
      const a = groups[g].get(r.day) || []; a.push(r.net - r.bench); groups[g].set(r.day, a);
    }
    const labels = { opener: 'internal paper opener (reversal basket, 10 bps applied)', router: 'Alpaca paper router (reversal basket, real fills)', sandbox: 'sandbox closed trades (real fills)' };
    return Object.entries(groups).map(([g, m]) => ({ id: `ledger/${g}`, kind: 'paper', label: labels[g], ...stat([...m].map(([day, a]) => [day, mean(a)]), sessionIndex, 0) }));
  }

  function researchTrack(sessionIndex, regimeOf) {
    let ev = {};
    try { ev = research?.latest?.()?.evals || {}; } catch { ev = {}; }
    const entries = Object.entries(ev).filter(([, e]) => fin(e?.excess) !== null).map(([day, e]) => [day, e.excess]);
    return { id: 'research', kind: 'research', label: 'research agent picks (close to close, gross; 10 bps applied here)', ...stat(entries, sessionIndex, costBps, regimeOf) };
  }

  // the paper account's equity against SPY, from the sandbox's daily equity record (the whole Alpaca paper account, router included)
  function accountTrack() {
    let st = null;
    try { st = sandbox?.readState?.(); } catch { st = null; }
    const eh = (st?.equityHistory || []).filter(e => e.equity > 0 && e.spy > 0);
    if (eh.length < 2) return { id: 'account', kind: 'account', label: 'Alpaca paper account vs SPY', days: eh.length, verdict: 'too early' };
    const first = eh[0], last = eh.at(-1);
    const weekly = [];
    for (let i = 5; i < eh.length; i += 5) weekly.push((eh[i].equity / eh[i - 5].equity - 1) - (eh[i].spy / eh[i - 5].spy - 1));
    const bs = weekly.length >= 2 ? blockBootstrapMean(weekly) : null;
    const s = { windows: weekly.length, mean: r4(weekly.length ? mean(weekly) : null), lower95: bs ? r4(bs.lower95) : null, upper95: bs ? r4(bs.upper95) : null };
    return {
      id: 'account', kind: 'account', label: 'Alpaca paper account vs SPY', from: first.day, to: last.day, days: eh.length,
      accountPct: r4(last.equity / first.equity - 1), spyPct: r4(last.spy / first.spy - 1), ...s, verdict: verdict(s),
    };
  }

  function checkpoints(start, tracks) {
    if (!start) return [];
    const today = new Date(now()).toISOString().slice(0, 10);
    const primary = tracks.find(t => t.kind === 'shadow' && /\(primary\)/.test(t.label));
    return CHECKPOINTS.map(c => {
      const due = addMonths(start, c.months);
      if (today < due) return { months: c.months, due, reached: false };
      const negative = tracks.filter(t => t.kind === 'shadow' && t.windows >= MIN_WINDOWS && fin(t.mean) !== null && t.mean <= 0).map(t => t.label);
      return {
        months: c.months, due, reached: true, primaryMean: primary?.mean ?? null, primaryWindows: primary?.windows ?? 0,
        // note 06: at 12 months, a live mean excess after costs of zero or less (or a Brier skill of zero or less) stops any claim of an edge
        killMet: c.months === 12 ? Boolean(primary && primary.windows >= MIN_WINDOWS && fin(primary.mean) !== null && primary.mean <= 0) : null,
        negative,
      };
    });
  }

  // cached for a few minutes: the dashboard polls every 5 s and the inputs change once a day
  let cache = null;
  function scoreboard({ fresh = false } = {}) {
    if (!fresh && cache && now() - cache.at < 5 * 60000) return cache.value;
    const value = build();
    cache = { at: now(), value };
    return value;
  }

  function build() {
    const d = db(), sessionIndex = calendar(d);
    const start = d.stmt('SELECT MIN(day) AS d FROM shadow_day').get()?.d || null;
    const regimeOf = trendOf(d);
    const shadow = shadowTracks(d, sessionIndex, regimeOf);
    const tracks = [...shadow, researchTrack(sessionIndex, regimeOf), ...ledgerTracks(d, sessionIndex), accountTrack()];
    let cal = null;
    try { cal = calibration?.health?.()?.summary ?? null; } catch { cal = null; }
    const beating = tracks.filter(t => t.verdict === 'beats SPY').map(t => t.label);
    const lagging = tracks.filter(t => t.verdict === 'lags SPY').map(t => t.label);
    const measured = tracks.filter(t => t.verdict !== 'too early').length;
    const headline = !measured ? `Too early: no track has ${MIN_WINDOWS} independent 5-session windows yet.`
      : beating.length ? `${beating.length} of ${measured} measured tracks show a lower bound above SPY: ${beating.join(', ')}. With ${tracks.length} tracks, about one in 40 will do this by luck; it is not evidence until the next checkpoint holds it.`
        : `Nothing beats SPY yet: 0 of ${measured} measured tracks have a 95% lower bound above zero.`;
    return {
      asOf: now(), liveStart: start, minWindows: MIN_WINDOWS, costBps, tracksCount: tracks.length, headline, beating, lagging,
      tracks, checkpoints: checkpoints(start, tracks), calibration: cal,
      note: 'Forward results after the holdout, one value per non-overlapping 5-session window. Not the success test of note 06 (that needs the holdout); not advice.',
    };
  }

  return { api: { scoreboard } };
}

module.exports = { createScoreboard, verdict, MIN_WINDOWS, CHECKPOINTS };
