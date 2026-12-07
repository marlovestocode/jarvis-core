'use strict';
// Regional average prices, the fallback for an item the owner has no price for yet: the U.S. Bureau of Labor Statistics' monthly
// average retail prices for the South region (CPI average price data, series APU0300xxxxxx). Public, keyless (API v1, 25 series a call, so a refresh is two calls).
// Owner-approved 2026-12-05 (plan "Jarvis auto pricing plan", option A): host api.bls.gov, source 'prices', switch online.prices, OFF by default.
// What goes out: only the fixed list of series ids below, never a list item or anything about the owner. A refresh asks for them all,
// at most once a week, and the answer is kept in <data>/cache/bls-prices.json (a cache: deleting it only means one more call).
const fs = require('node:fs');
const path = require('node:path');

const URL = 'https://api.bls.gov/publicAPI/v1/timeseries/data/';
const SOURCE = 'prices';
const REFRESH_MS = 7 * 86400000;
const PER_CALL = 25;   // BLS v1 takes 25 series a call (and 25 calls a day); a refresh is two calls
// item words → South series (only series BLS publishes for the South; checked against bls.gov's U.S. and South table, 2026-12-05).
// Order matters: the first match wins, so the narrower words come first.
const SERIES = [
  { re: /\bground (?:beef|chuck)\b|\bhamburger\b/, id: 'APU0300703112', name: 'ground beef', unit: 'lb' },
  { re: /\bsirloin\b/, id: 'APU0300703613', name: 'sirloin steak', unit: 'lb' },
  { re: /\bsteak\b/, id: 'APU0300FC3101', name: 'beef steak', unit: 'lb' },
  { re: /\broast\b/, id: 'APU0300FC2101', name: 'beef roast', unit: 'lb' },
  { re: /\bbacon\b/, id: 'APU0300704111', name: 'bacon', unit: 'lb' },
  { re: /\bpork chop\b/, id: 'APU0300FD3101', name: 'pork chops', unit: 'lb' },
  { re: /\bham\b/, id: 'APU0300FD2101', name: 'ham', unit: 'lb' },
  { re: /\bchicken (?:breast|tender)/, id: 'APU0300FF1101', name: 'boneless chicken breast', unit: 'lb' },
  { re: /\bchicken (?:leg|drumstick|thigh)/, id: 'APU0300706212', name: 'chicken legs', unit: 'lb' },
  { re: /\bchicken\b/, id: 'APU0300706111', name: 'whole chicken', unit: 'lb' },
  { re: /\begg\b/, id: 'APU0300708111', name: 'eggs', unit: 'dozen' },
  { re: /\bice cream\b/, id: 'APU0300710411', name: 'ice cream', unit: 'half gallon' },
  { re: /\bmilk\b/, id: 'APU0300709112', name: 'whole milk', unit: 'gallon' },
  { re: /\bcheddar\b|\bshredded cheese\b/, id: 'APU0300710212', name: 'cheddar cheese', unit: 'lb' },
  { re: /\bcheese\b/, id: 'APU0300710211', name: 'American cheese', unit: 'lb' },
  { re: /\bbread\b/, id: 'APU0300702111', name: 'white bread', unit: 'lb' },
  { re: /\bflour\b/, id: 'APU0300701111', name: 'flour', unit: 'lb' },
  { re: /\brice\b/, id: 'APU0300701312', name: 'white rice', unit: 'lb' },
  { re: /\b(?:spaghetti|macaroni|pasta|noodle)\b/, id: 'APU0300701322', name: 'pasta', unit: 'lb' },
  { re: /\bbanana\b/, id: 'APU0300711211', name: 'bananas', unit: 'lb' },
  { re: /\borange juice\b/, id: null },
  { re: /\borange\b/, id: 'APU0300711311', name: 'oranges', unit: 'lb' },
  { re: /\bgrapefruit\b/, id: 'APU0300711411', name: 'grapefruit', unit: 'lb' },
  { re: /\blemon\b/, id: 'APU0300711412', name: 'lemons', unit: 'lb' },
  { re: /\bstrawberr(?:y|ie)\b/, id: 'APU0300711415', name: 'strawberries', unit: '12 oz' },
  { re: /\bpotato chip\b|\bchip\b/, id: 'APU0300718311', name: 'potato chips', unit: '16 oz' },
  { re: /\bpotato\b/, id: 'APU0300712112', name: 'potatoes', unit: 'lb' },
  { re: /\bromaine\b|\blettuce\b/, id: 'APU0300FL2101', name: 'romaine lettuce', unit: 'lb' },
  { re: /\btomato\b/, id: 'APU0300712311', name: 'tomatoes', unit: 'lb' },
  { re: /\bbean\b/, id: 'APU0300714233', name: 'dried beans', unit: 'lb' },
  { re: /\bsugar\b/, id: 'APU0300715211', name: 'sugar', unit: 'lb' },
];
const IDS = [...new Set(SERIES.map(s => s.id).filter(Boolean))];

function seriesFor(key) {
  const k = String(key || '');
  for (const s of SERIES) if (s.re.test(k)) return s.id ? s : null;
  return null;
}

// The newest month with a number, from one series of a BLS v1 answer.
function latest(series) {
  for (const row of series?.data || []) {
    const v = Number(row?.value);
    if (/^M(0[1-9]|1[0-2])$/.test(String(row?.period)) && Number.isFinite(v) && v > 0) return { price: Math.round(v * 100) / 100, month: `${row.year}-${String(row.period).slice(1)}` };
  }
  return null;
}

function createRegional({ fetcher, file, itemKey, log = () => {}, now = () => Date.now() }) {
  let cache = null, pending = null;
  function load() {
    if (cache) return cache;
    try { cache = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { cache = null; }
    if (!cache || typeof cache.series !== 'object') cache = { at: 0, series: {} };
    return cache;
  }

  // One POST for every series. Fails quietly (the fallback is only a nicety): the reason goes to the log.
  async function refresh() {
    if (!fetcher) return false;
    if (pending) return pending;
    pending = (async () => {
      try {
        const series = {};
        for (let i = 0; i < IDS.length; i += PER_CALL) {
          const r = (await fetcher.postJson(SOURCE, URL, { seriesid: IDS.slice(i, i + PER_CALL) }))?.data;   // the fetcher answers { data, cached, ageMs }
          if (r?.status !== 'REQUEST_SUCCEEDED') throw new Error(String(r?.message?.[0] || r?.status || 'no answer').slice(0, 120));
          for (const s of r.Results?.series || []) { const l = latest(s); if (l && IDS.includes(s.seriesID)) series[s.seriesID] = l; }
        }
        if (!Object.keys(series).length) throw new Error('no prices in the answer');
        cache = { at: now(), series };
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify(cache));
        return true;
      } catch (err) { log('regional prices:', err.message); return false; }
      finally { pending = null; }
    })();
    return pending;
  }

  // The regional average for some item text, from the cache only (never waits on the network). A stale or empty cache starts one
  // refresh in the background, when `allowed()` says the switch is on.
  function price(text, { allowed = () => true } = {}) {
    const c = load();
    if (now() - c.at > REFRESH_MS && allowed()) refresh();
    const s = seriesFor(itemKey(text));
    const p = s && c.series[s.id];
    return p ? { price: p.price, unit: s.unit, what: s.name, month: p.month, label: 'South avg' } : null;
  }

  return { price, refresh };
}

module.exports = { createRegional, SERIES, IDS, seriesFor, latest, URL };
