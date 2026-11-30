'use strict';
// Research data sources (CL-0103), all through jarvis's own fetcher (policy: https, exact allowlisted host, source 'finance', size cap, cache).
//   SEC EDGAR, public and keyless, read-only:
//     https://www.sec.gov/files/company_tickers.json                      ticker → CIK (about 800 KB, 10,400 companies)
//     https://data.sec.gov/api/xbrl/frames/us-gaap/<concept>/USD/<CYyyyyQn>.json   one value per reporting company for one quarter (all companies in ONE call)
//   The SEC asks automated clients to identify themselves in User-Agent; this one is a generic client name with NO personal contact detail (the user's choice, CL-0100).
//   Yahoo Finance headlines (RSS per ticker): only the NUMBER of headlines in the last 3 days is kept. The titles are outside text and are never stored, shown or sent.
// Frames are the market-wide view, so a nightly run costs about eight requests, not one per stock (the per-company "companyfacts" files are megabytes each).
const fs = require('node:fs');
const SEC_UA = 'JARVIS-StockMan-research (personal, non-commercial)';
const TICKERS_URL = 'https://www.sec.gov/files/company_tickers.json';
const frameUrl = (concept, period) => `https://data.sec.gov/api/xbrl/frames/us-gaap/${concept}/USD/${period}.json`;
const REVENUE_CONCEPTS = ['RevenueFromContractWithCustomerExcludingAssessedTax', 'Revenues', 'SalesRevenueNet'];
const DAY = 86400000;

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const fin = x => (typeof x === 'number' && Number.isFinite(x) ? x : null);

// ticker → CIK. SEC writes share classes with a dash (BRK-B); the index lists use a dot (BRK.B): both spellings are kept.
function parseTickerMap(json) {
  const out = new Map();
  if (!isObj(json)) return out;
  for (const v of Object.values(json)) {
    if (!isObj(v) || !Number.isInteger(v.cik_str) || typeof v.ticker !== 'string') continue;
    const t = v.ticker.toUpperCase();
    if (!/^[A-Z][A-Z0-9.\-]{0,9}$/.test(t)) continue;
    out.set(t, v.cik_str); out.set(t.replace(/-/g, '.'), v.cik_str);
  }
  return out;
}

// frame → Map cik → { val, end }. A company's value counts only for a period that is close to a quarter (80 to 100 days).
function parseFrame(json) {
  const out = new Map();
  const rows = isObj(json) && Array.isArray(json.data) ? json.data : [];
  for (const r of rows) {
    if (!isObj(r) || !Number.isInteger(r.cik) || fin(r.val) === null) continue;
    const a = Date.parse(r.start), b = Date.parse(r.end);
    if (Number.isFinite(a) && Number.isFinite(b)) { const days = (b - a) / DAY; if (days < 80 || days > 100) continue; }
    out.set(r.cik, { val: r.val, end: typeof r.end === 'string' ? r.end : null });
  }
  return out;
}

// calendar quarters, newest first, whose end is at least 45 days before `nowMs` (most companies have filed by then)
function recentQuarters(nowMs, n = 3) {
  const d = new Date(nowMs);
  let y = d.getUTCFullYear(), q = Math.floor(d.getUTCMonth() / 3) + 1;
  const endOf = (yy, qq) => Date.UTC(yy, qq * 3, 0);              // the last day of quarter qq
  const back = () => { q--; if (q === 0) { q = 4; y--; } };
  while (endOf(y, q) > nowMs - 45 * DAY) back();
  const out = [];
  for (let i = 0; i < n; i++) { out.push({ y, q, period: `CY${y}Q${q}`, prior: `CY${y - 1}Q${q}` }); back(); }
  return out;
}

function createSources({ fetcher, now = Date.now, ttlMs = 12 * 3600000, minFrame = 500, minCompanies = 1000, paceMs = 250, tickerFile = null, minTickers = 1000, sleep = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  if (!fetcher || typeof fetcher.getJson !== 'function' || typeof fetcher.getText !== 'function') throw new TypeError('research sources need the fetcher');
  const headers = { 'User-Agent': SEC_UA };

  // the fetcher answers { data, cached, ... }; SEC allows 10 requests a second, so uncached calls are spaced out
  let lastAt = 0;
  async function secJson(url, ttl) {
    const wait = lastAt + paceMs - Date.now();
    if (wait > 0) await sleep(wait);
    lastAt = Date.now();
    return (await fetcher.getJson('finance', url, { ttlMs: ttl, headers })).data;
  }

  // www.sec.gov refuses Electron's TLS stack (HTTP 403, seen live 2026-11-19 from the engine process; plain Node and data.sec.gov are fine), so the map is also kept in a file:
  // a fetch that works rewrites it, one that fails reads it (refresh it with scripts/refresh-sec-tickers.js, which runs under plain Node). No file and no fetch: the run fails loudly.
  async function tickerMap() {
    let live = null, err = null;
    try { live = await secJson(TICKERS_URL, 7 * 24 * 3600000); } catch (e) { err = e; }
    if (live && parseTickerMap(live).size >= minTickers) {
      if (tickerFile) { try { const tmp = `${tickerFile}.tmp`; fs.writeFileSync(tmp, JSON.stringify(live)); fs.renameSync(tmp, tickerFile); } catch { /* best effort */ } }
      return parseTickerMap(live);
    }
    if (tickerFile) { try { const m = parseTickerMap(JSON.parse(fs.readFileSync(tickerFile, 'utf8'))); if (m.size >= minTickers) return m; } catch { /* none */ } }
    throw err || new Error('research: the SEC ticker list is unavailable and no saved copy exists');
  }

  async function frame(concept, period) {
    try { return parseFrame(await secJson(frameUrl(concept, period), ttlMs)); }
    catch (err) { if (/404|not found/i.test(String(err?.message))) return null; throw err; }   // a quarter nobody has reported yet
  }

  // cik → { period, rev, prevRev, growth, ni, margin }. The two newest quarters are read, newest first, and a company uses the newest one it has BOTH values for
  // (a company whose fiscal year ends in the quarter, like Apple in September, has no 3-month figure for it and falls back to the quarter before).
  // Revenue concepts are tried in order, a company uses its first. `period` is the newest quarter that is widely filed.
  async function fundamentals() {
    const out = new Map();
    let period = null;
    for (const Q of recentQuarters(now(), 2)) {
      const cur = new Map(), prev = new Map();
      for (const c of REVENUE_CONCEPTS) {
        const a = await frame(c, Q.period); if (!a || a.size < minFrame) continue;
        const b = await frame(c, Q.prior); if (!b || b.size < minFrame) continue;
        for (const [cik, v] of a) if (!cur.has(cik) && b.has(cik)) { cur.set(cik, v); prev.set(cik, b.get(cik)); }
      }
      if (!cur.size) continue;
      if (period === null && cur.size >= minCompanies) period = Q.period;
      const ni = (await frame('NetIncomeLoss', Q.period)) || new Map();
      for (const [cik, v] of cur) {
        if (out.has(cik)) continue;
        const p = prev.get(cik), n = ni.get(cik);
        out.set(cik, { period: Q.period, rev: v.val, prevRev: p.val, growth: p.val > 0 ? v.val / p.val - 1 : null, ni: n ? n.val : null, margin: n && v.val > 0 ? n.val / v.val : null });
      }
    }
    if (period === null) throw new Error('research: no recent quarter with enough SEC revenue data');
    return { period, byCik: out };
  }

  // count of headlines published in the last 3 days (RSS pubDate); the text is not kept
  async function headlineCount(symbol) {
    const url = `https://feeds.finance.yahoo.com/rss/2.0/headline?s=${encodeURIComponent(symbol)}&region=US&lang=en-US`;
    const xml = (await fetcher.getText('finance', url, { ttlMs: 30 * 60000 })).data;
    let n = 0; const cut = now() - 3 * DAY;
    for (const m of String(xml).matchAll(/<pubDate>([^<]{10,40})<\/pubDate>/g)) { const t = Date.parse(m[1]); if (Number.isFinite(t) && t >= cut) n++; }
    return n;
  }

  return { tickerMap, frame, fundamentals, headlineCount };
}

module.exports = { createSources, parseTickerMap, parseFrame, recentQuarters, SEC_UA, REVENUE_CONCEPTS };
