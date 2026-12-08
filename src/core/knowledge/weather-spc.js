// NOAA Storm Prediction Center convective outlooks for one point, Days 1-3: the categorical risk (1 to 5) and, for Day 1, the tornado,
// hail and wind probabilities. Host mapservices.weather.noaa.gov (already allowed, source 'weather', the same host as the radar);
// a point query on the SPC_wx_outlks map service, so only the coordinates go out. US only. This is official NWS guidance.
const { describeAge } = require('./age');

const BASE = 'https://mapservices.weather.noaa.gov/vector/rest/services/outlooks/SPC_wx_outlks/MapServer';
const TTL = 30 * 60000;
// layer ids from the service's layer list (MapServer/layers)
const LAYERS = Object.freeze({ day1: 1, tornado: 3, hail: 5, wind: 7, day2: 9, day3: 17 });
const CAT = Object.freeze({
  TSTM: { level: 0, name: 'General thunderstorms (no severe risk)' },
  MRGL: { level: 1, name: 'Marginal risk' }, SLGT: { level: 2, name: 'Slight risk' }, ENH: { level: 3, name: 'Enhanced risk' },
  MDT: { level: 4, name: 'Moderate risk' }, HIGH: { level: 5, name: 'High risk' },
});
const coord = v => Number(Number(v).toFixed(4));

function outlookUrl(layer, place) {
  const q = new URLSearchParams({
    geometry: `${coord(place.lon)},${coord(place.lat)}`, geometryType: 'esriGeometryPoint', inSR: '4326',
    spatialRel: 'esriSpatialRelIntersects', outFields: 'dn,label,valid,expire', returnGeometry: 'false', f: 'json',
  });
  return `${BASE}/${layer}/query?${q}`;
}

const attrs = data => (Array.isArray(data?.features) ? data.features : []).map(f => f?.attributes || {});

// the point sits inside nested areas (TSTM inside MRGL inside SLGT...): the highest one counts
function category(list) {
  let best = null;
  for (const a of list) {
    const code = String(a.label || '').trim().toUpperCase();
    if (CAT[code] && (!best || CAT[code].level > best.level)) best = { code, ...CAT[code], valid: a.valid || '', expire: a.expire || '' };
  }
  return best;
}

// probability layers: label "0.05" (or dn 5) is 5%; "SIGN" is the hatched area for significant (EF2+ tornado, 2 in hail, 65 kt wind)
function probability(list) {
  let pct = null, sig = false;
  for (const a of list) {
    const label = String(a.label || '').trim().toUpperCase();
    if (label === 'SIGN') { sig = true; continue; }
    let v = Number(label);
    if (!Number.isFinite(v)) v = Number(a.dn);
    if (!Number.isFinite(v) || v <= 0) continue;
    if (v < 1) v *= 100;
    v = Math.round(v);
    if (v <= 100 && (pct === null || v > pct)) pct = v;
  }
  return { pct, sig };
}

async function getOutlook(fetcher, place) {
  if (place.country && place.country !== 'US') throw new Error('severe weather outlooks are only for the US');
  let ageMs = 0, stale = false;
  const layer = async id => {
    const r = await fetcher.getJson('weather', outlookUrl(id, place), { ttlMs: TTL });
    ageMs = Math.max(ageMs, r.ageMs || 0); stale = stale || !!r.stale;
    return attrs(r.data);
  };
  const [d1, tor, hail, wind, d2, d3] = await Promise.all([LAYERS.day1, LAYERS.tornado, LAYERS.hail, LAYERS.wind, LAYERS.day2, LAYERS.day3].map(layer));
  const t = probability(tor), h = probability(hail), w = probability(wind);
  return {
    place: place.name, source: 'NOAA Storm Prediction Center (official)', ageMs, stale,
    days: [
      { day: 1, category: category(d1), tornado: t.pct, tornadoSig: t.sig, hail: h.pct, hailSig: h.sig, wind: w.pct, windSig: w.sig },
      { day: 2, category: category(d2) },
      { day: 3, category: category(d3) },
    ],
  };
}

const DAY = ['', 'Day 1 (today)', 'Day 2 (tomorrow)', 'Day 3'];
const SIG = { tornado: 'strong tornadoes possible', hail: 'significant hail possible', wind: 'significant wind possible' };

function dayLine(d) {
  const c = d.category;
  if (!c) return `${DAY[d.day]}: no severe risk area.`;
  let s = `${DAY[d.day]}: ${c.name}${c.level > 0 ? ` (${c.level} of 5)` : ''}`;
  const probs = ['tornado', 'hail', 'wind'].filter(k => Number.isFinite(d[k])).map(k => `${k} ${d[k]}%${d[k + 'Sig'] ? ` (${SIG[k]})` : ''}`);
  if (probs.length) s += `; chance of each within 25 miles: ${probs.join(', ')}`;
  return s + '.';
}

function formatOutlook(o) {
  return [`Severe weather outlook for ${o.place} (source: ${o.source}, ${describeAge(o.ageMs, o.stale)}):`, ...o.days.map(dayLine)].join('\n');
}

module.exports = { getOutlook, formatOutlook, outlookUrl, CAT, LAYERS };
