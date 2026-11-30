'use strict';
// Feature "sectors" (CL-0119): the sector of every index member, so jarvis can compare a stock with its own sector, show sector breadth, split a trade's
// result into market, sector and own parts, and show a portfolio's sector exposure. Source: the two Wikipedia list pages the universe already reads
// (en.wikipedia.org, already allowlisted, fetcher source 'wiki'): the S&P 500 page's "GICS Sector" and "GICS Sub-Industry" columns, and the Nasdaq-100
// page's "ICB Industry" and "ICB Subsector" columns for the names that are not in the S&P 500 (ICB industries are mapped to the nearest GICS sector name
// and marked scheme ICB). Stored in <data>/stockman.sectors.json: no table, no schema change. Refreshed weekly; a failed or implausible fetch keeps the
// last good file. Text from the page is reduced to a known sector name or dropped: nothing else from the page is kept.
const fs = require('node:fs');
const { findTable } = require('../features/html-table');

const SP_PAGE = 'https://en.wikipedia.org/wiki/List_of_S%26P_500_companies';
const NDX_PAGE = 'https://en.wikipedia.org/wiki/List_of_NASDAQ-100_companies';
const GICS = Object.freeze(['Communication Services', 'Consumer Discretionary', 'Consumer Staples', 'Energy', 'Financials', 'Health Care', 'Industrials',
  'Information Technology', 'Materials', 'Real Estate', 'Utilities']);
const ICB_TO_GICS = Object.freeze({
  technology: 'Information Technology', telecommunications: 'Communication Services', 'health care': 'Health Care', financials: 'Financials',
  'real estate': 'Real Estate', 'consumer discretionary': 'Consumer Discretionary', 'consumer staples': 'Consumer Staples', industrials: 'Industrials',
  'basic materials': 'Materials', energy: 'Energy', utilities: 'Utilities',
});
const SYMBOL = /^[A-Z][A-Z0-9.\-]{0,9}$/;
const clean = s => String(s || '').replace(/[^\w &,.'()/-]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80);
const sym = s => String(s || '').trim().toUpperCase().replace('/', '.');

// S&P 500 page → [{ symbol, sector, industry, scheme: 'GICS' }]; null when the table is not found
function parseSpSectors(html) {
  const t = findTable(html, ['Symbol', 'GICS Sector']);
  if (!t) return null;
  const si = t.header.indexOf('symbol'), gi = t.header.indexOf('gics sector'), ii = t.header.indexOf('gics sub-industry');
  const out = [];
  for (const r of t.body) {
    const s = sym(r[si]), sector = GICS.find(g => g.toLowerCase() === String(r[gi] || '').trim().toLowerCase());
    if (SYMBOL.test(s) && sector) out.push({ symbol: s, sector, industry: ii >= 0 ? clean(r[ii]) || null : null, scheme: 'GICS' });
  }
  return out;
}

// Nasdaq-100 page → same shape; GICS columns when the page has them, else ICB mapped to the nearest GICS sector
function parseNdxSectors(html) {
  for (const sh of ['Ticker', 'Symbol']) {
    for (const [col, sub, scheme] of [['GICS Sector', 'GICS Sub-Industry', 'GICS'], ['ICB Industry', 'ICB Subsector', 'ICB']]) {
      const t = findTable(html, [sh, col]);
      if (!t) continue;
      const si = t.header.indexOf(sh.toLowerCase()), gi = t.header.indexOf(col.toLowerCase()), ii = t.header.indexOf(sub.toLowerCase());
      const out = [];
      for (const r of t.body) {
        const s = sym(r[si]), raw = String(r[gi] || '').trim().toLowerCase();
        const sector = scheme === 'GICS' ? GICS.find(g => g.toLowerCase() === raw) : ICB_TO_GICS[raw];
        if (SYMBOL.test(s) && sector) out.push({ symbol: s, sector, industry: ii >= 0 ? clean(r[ii]) || null : null, scheme });
      }
      return out;
    }
  }
  return null;
}

function createSectors({ fetcher, file, now = Date.now, sleep = ms => new Promise(r => setTimeout(r, ms)), opts = {} } = {}) {
  if (!file) throw new TypeError('sectors needs a file');
  const o = { autoRun: true, refreshDays: 7, startDelayMs: 240_000, tickMs: 6 * 3600_000, wikiSpacingMs: 6000, minSp: 400, ...opts };
  let log = null, timer = null, busy = false, cache = null, last = null;

  const read = () => {
    if (cache) return cache;
    try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); if (j && typeof j.bySymbol === 'object') cache = j; } catch { cache = null; }
    return cache;
  };
  const write = j => { const tmp = `${file}.tmp`; fs.writeFileSync(tmp, JSON.stringify(j)); fs.renameSync(tmp, file); cache = j; };

  async function refresh() {
    if (!fetcher) throw new Error('sectors: no fetcher');
    const sp = parseSpSectors((await fetcher.getText('wiki', SP_PAGE, { ttlMs: 0 })).data);
    if (!sp || sp.length < o.minSp) throw new Error(`sectors: the S&P 500 page gave ${sp ? sp.length : 'no'} sector rows (expected ${o.minSp} or more); the last good file is kept`);
    await sleep(o.wikiSpacingMs);
    let ndx = null;
    try { ndx = parseNdxSectors((await fetcher.getText('wiki', NDX_PAGE, { ttlMs: 0 })).data); } catch (err) { log?.warn?.('sectors: Nasdaq-100 page not read', { message: String(err.message).slice(0, 160) }); }
    const bySymbol = {};
    for (const r of sp) bySymbol[r.symbol] = { sector: r.sector, industry: r.industry, scheme: r.scheme };
    for (const r of ndx || []) if (!bySymbol[r.symbol]) bySymbol[r.symbol] = { sector: r.sector, industry: r.industry, scheme: r.scheme };
    const j = { fetchedAt: now(), counts: { sp500: sp.length, ndx100: ndx ? ndx.length : 0, total: Object.keys(bySymbol).length }, bySymbol };
    write(j);
    last = { ok: true, at: now(), total: j.counts.total };
    log?.info?.(`sectors: ${j.counts.total} symbols classified (S&P 500 ${sp.length}, Nasdaq-100 ${j.counts.ndx100})`);
    return j.counts;
  }

  async function step() {
    if (busy) return { status: 'busy' };
    const f = read();
    if (f && now() - f.fetchedAt < o.refreshDays * 86400_000) return { status: 'fresh' };
    busy = true;
    try { return { status: 'refreshed', ...(await refresh()) }; } catch (err) { last = { ok: false, at: now(), error: String(err.message).slice(0, 200) }; log?.warn?.(String(err.message).slice(0, 200)); return { status: 'failed' }; } finally { busy = false; }
  }

  const sectorOf = symbol => read()?.bySymbol?.[sym(symbol)] || null;
  const map = () => read()?.bySymbol || {};
  function status() { const f = read(); return { file: Boolean(f), fetchedAt: f?.fetchedAt ?? null, counts: f?.counts ?? null, last }; }
  function health() {
    const s = status();
    return { summary: s.file ? `sectors: ${s.counts.total} symbols classified, list from ${new Date(s.fetchedAt).toISOString().slice(0, 10)}${last && !last.ok ? `; last refresh failed: ${last.error}` : ''}` : `sectors: no list yet${last && !last.ok ? ` (${last.error})` : ''}` };
  }

  const feature = {
    id: 'sectors',
    async start(ctx) {
      log = ctx.log;
      if (o.autoRun) {
        const go = () => { step().catch(() => {}); };
        setTimeout(go, o.startDelayMs).unref?.();
        timer = setInterval(go, o.tickMs); timer.unref?.();
      }
    },
    async stop() { if (timer) clearInterval(timer); timer = null; },
    health,
  };
  return { feature, api: { sectorOf, map, status, refresh, step, GICS } };
}

module.exports = { createSectors, parseSpSectors, parseNdxSectors, GICS, ICB_TO_GICS };
