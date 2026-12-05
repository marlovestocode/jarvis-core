'use strict';
// Vehicle lookup for the trip planner: trims and MPG from fueleconomy.gov (EPA), a VIN decode from NHTSA vPIC, and a fuel-tank size
// that is trusted only when two different web pages agree on it. EPA and NHTSA go through the fetcher (source 'maps'), cached 24 h;
// the web search is the existing web service, so its own limits and refusals apply. Nothing personal is ever searched: the query is
// the year, make and model only. A VIN names one car, so its request stays out of the fetcher's disk cache.
const EPA = 'https://www.fueleconomy.gov/ws/rest/vehicle';
const VPIC = 'https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValues';
const SOURCE = 'maps';
const TTL_MS = 24 * 3600 * 1000;
const HEADERS = { Accept: 'application/json' };

const VIN_RE = /^[A-HJ-NPR-Z0-9]{17}$/;   // 17 characters, never I, O or Q
// "14.8 gallons", "14.8 gal", "14.8-gallon"; the lookbehind keeps "114.8 gal" and "2019 gallons" from yielding 14.8 and 19.
const GALLONS_RE = /(?<![\d.,])(\d{1,2}(?:\.\d)?)(?:\s*|-)(?:gallons?|gal)\b/gi;
const TANK_WORD = /\b(?:fuel|tank|gas)\b/i;   // a number counts only in a sentence that talks about the tank
const SENTENCE_END = /[.!?](?=\s+[A-Z])/;
const TANK_MIN = 5, TANK_MAX = 60, TANK_AGREE = 0.5, TANK_MIN_SOURCES = 2;
const FIRST_YEAR = 1984;   // the oldest year fueleconomy.gov has

const fail = (code, message) => Object.assign(new Error(message), { code });
const mpg = v => { const n = Number(v); return v != null && v !== '' && Number.isFinite(n) && n > 0 ? n : null; };   // never a made-up 0 or NaN
const text = v => (v == null ? '' : String(v)).trim();
const asList = v => (Array.isArray(v) ? v : v && typeof v === 'object' ? [v] : []);

// the same page with a fragment, a query or a trailing slash is still one page
function pageKey(url) {
  try { const u = new URL(url); return `${u.hostname.replace(/^www\./, '').toLowerCase()}${u.pathname.replace(/\/+$/, '')}`; } catch { return text(url); }
}

function fuelGrade(fuelType1) {
  const f = text(fuelType1).toLowerCase();
  if (f === 'regular gasoline') return 'regular';
  if (f === 'midgrade gasoline') return 'midgrade';
  if (f === 'premium gasoline') return 'premium';
  if (f === 'diesel') return 'diesel';
  return 'other';
}

function createVehicleLookup({ fetcher, web, now = () => new Date() }) {
  const epa = (url) => fetcher.getJson(SOURCE, url, { ttlMs: TTL_MS, headers: HEADERS }).then(r => r.data);

  async function models({ year, make, model } = {}) {
    const y = Number(year), mk = text(make), md = text(model);
    if (!Number.isInteger(y) || y < FIRST_YEAR || y > now().getFullYear() + 2) throw fail('INVALID', 'that model year is not one the EPA lists');
    if (!mk || !md) throw fail('INVALID', 'a make and a model are needed');
    const q = new URLSearchParams({ year: String(y), make: mk, model: md });
    const menu = await epa(`${EPA}/menu/options?${q}`);
    const items = asList(menu?.menuItem).filter(i => text(i?.value));
    const settled = await Promise.allSettled(items.map(async item => {
      const id = text(item.value);
      const v = await epa(`${EPA}/${encodeURIComponent(id)}`);
      if (!v || typeof v !== 'object') return null;
      return { epaId: id, label: text(item.text), cityMpg: mpg(v.city08), hwyMpg: mpg(v.highway08), combMpg: mpg(v.comb08), fuelGrade: fuelGrade(v.fuelType1) };
    }));
    // one trim that fails or has no mpg figures is dropped; only when every request failed is the first error raised
    if (settled.length && settled.every(s => s.status === 'rejected')) throw settled[0].reason;
    return settled.map(s => s.value).filter(t => t && (t.cityMpg !== null || t.hwyMpg !== null || t.combMpg !== null));
  }

  async function decodeVin(vin) {
    const v = typeof vin === 'string' ? vin.trim().toUpperCase() : '';
    if (!VIN_RE.test(v)) throw fail('INVALID', 'a VIN is 17 letters and digits, without I, O or Q');
    const { data } = await fetcher.getJson(SOURCE, `${VPIC}/${v}?format=json`, { ttlMs: TTL_MS, headers: HEADERS, disk: false });
    const r = data?.Results?.[0] || {};
    const year = Number(r.ModelYear), make = text(r.Make), model = text(r.Model);
    if (!make || !model || !Number.isInteger(year) || year < FIRST_YEAR) throw fail('NOT_FOUND', 'that VIN did not decode to a make and model');
    const displ = Number(r.DisplacementL), cyl = text(r.EngineCylinders);
    const engine = [Number.isFinite(displ) && displ > 0 ? `${Math.round(displ * 10) / 10} L` : '', cyl ? `${cyl} cyl` : ''].filter(Boolean).join(', ');
    return { year, make, model, trim: text(r.Trim), engine };
  }

  // label is "<year> <make> <model>". A tank size is returned only when at least two different pages give a number
  // between 5 and 60 gallons within half a gallon of each other; anything less is null (the caller asks the user).
  async function tankSize(label) {
    const name = text(label);
    if (!name) return null;
    let results;
    try { results = await web.search(`${name} fuel tank capacity gallons`); } catch { return null; }   // search off, refused or limited: no answer
    const pages = new Map();   // url -> gallon values found on that page, so one page counts once
    for (const r of Array.isArray(results) ? results : []) {
      if (!r?.url) continue;
      const found = [];
      for (const part of [text(r.title), text(r.snippet)]) {
        for (const sentence of part.split(SENTENCE_END)) {
          if (!TANK_WORD.test(sentence)) continue;
          for (const m of sentence.matchAll(GALLONS_RE)) { const g = Number(m[1]); if (g >= TANK_MIN && g <= TANK_MAX) found.push(g); }
        }
      }
      const key = pageKey(r.url);
      if (found.length) pages.set(key, { url: r.url, values: [...(pages.get(key)?.values || []), ...found] });
    }
    let best = null;
    for (const { url, values } of pages.values()) {
      for (const g of values) {
        const agree = [...pages.values()].filter(p => p.values.some(x => Math.abs(x - g) <= TANK_AGREE)).length;
        if (agree >= TANK_MIN_SOURCES && (!best || agree > best.agree)) best = { gallons: g, sourceUrl: url, agree };
      }
    }
    return best ? { gallons: best.gallons, sourceUrl: best.sourceUrl } : null;
  }

  return { models, decodeVin, tankSize };
}

module.exports = { createVehicleLookup };
