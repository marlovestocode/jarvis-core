'use strict';
// EIA (U.S. Energy Information Administration) weekly retail fuel prices for the trip planner, optional: needs EIA_API_KEY, else
// createEia returns null. API v2, route petroleum/pri/gnd. The key is in the URL, so every request passes disk: false (it never reaches
// the fetcher's disk cache). Answers are cached for 24 h in memory (the series changes once a week). No quota: EIA is unlimited.
const { makeErrors } = require('./errors');

const BASE = 'https://api.eia.gov/v2/petroleum/pri/gnd/data/';
const SOURCE = 'maps';
const TTL_MS = 24 * 3600 * 1000;
// EIA product codes under petroleum/pri/gnd: EPMR regular, EPMM midgrade, EPMP premium (all formulations), EPD2D No. 2 diesel.
const PRODUCTS = { regular: 'EPMR', midgrade: 'EPMM', premium: 'EPMP', diesel: 'EPD2D' };
// A state's own series is tried first (duoarea 'S' + postal code; EIA publishes only some states), then its PADD region, then the U.S.
const US = 'NUS';
const PADD = {
  R10: 'CT ME MA NH RI VT',
  R1X: 'DE DC MD NJ NY PA',
  R1Y: 'FL GA NC SC VA WV',
  R20: 'IL IN IA KS KY MI MN MO NE ND OH OK SD TN WI',
  R30: 'AL AR LA MS NM TX',
  R40: 'CO ID MT UT WY',
  R50: 'AK AZ CA HI NV OR WA',
};
const PADD_OF = Object.fromEntries(Object.entries(PADD).flatMap(([code, states]) => states.split(' ').map(s => [s, code])));

const titleCase = s => String(s).toLowerCase().replace(/\b[a-z]/g, c => c.toUpperCase());
// 'TEXAS' reads as Texas; 'U.S.' and 'PADD 3' are already how EIA writes them.
const areaName = n => (n === n.toUpperCase() && /^[A-Z ]+$/.test(n) && !/^PADD\b/.test(n) ? titleCase(n) : n);

function createEia({ fetcher, key }) {
  if (!key) return null;
  if (!fetcher) throw new TypeError('createEia needs a fetcher');
  const { fail, mapError } = makeErrors({
    label: 'EIA', secrets: [key],
    messages: { QUOTA: 'EIA rate limit reached', KEY: 'EIA key missing or refused', NO_DATA: 'no EIA price found for that area' },
  });

  const urlFor = (duoarea, product) => `${BASE}?api_key=${encodeURIComponent(key)}&frequency=weekly&data[0]=value`
    + `&facets[duoarea][]=${duoarea}&facets[product][]=${product}&sort[0][column]=period&sort[0][direction]=desc&length=1`;

  // The newest weekly row for one area, or null when EIA has no series there (an empty answer, or a 400 for an unknown area code).
  async function latest(duoarea, product) {
    let r;
    try { r = await fetcher.getJson(SOURCE, urlFor(duoarea, product), { ttlMs: TTL_MS, disk: false }); }
    catch (err) { if (err?.status === 400) return null; throw mapError(err); }
    const row = r.data?.response?.data?.[0];
    const usdPerGal = Number(row?.value);
    if (!row || row.value === null || row.value === '' || !Number.isFinite(usdPerGal) || usdPerGal <= 0) return null;
    return { usdPerGal, area: areaName(row['area-name'] || duoarea), week: row.period };
  }

  async function price({ state = 'TX', grade } = {}) {
    const product = PRODUCTS[grade];
    if (!product) throw new Error(`grade must be one of ${Object.keys(PRODUCTS).join(', ')}`);
    const st = String(state).toUpperCase();
    if (!/^[A-Z]{2}$/.test(st)) throw new Error('state must be a two-letter code');
    const areas = [...new Set([`S${st}`, PADD_OF[st], US].filter(Boolean))];
    for (const area of areas) {
      const found = await latest(area, product);
      if (found) return found;
    }
    throw fail('NO_DATA');
  }

  return { price };
}

module.exports = { createEia };
