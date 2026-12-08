// The official National Weather Service forecast (12-hour periods) and the local office's Area Forecast Discussion (the forecasters'
// own notes on what they expect and how sure they are). Host api.weather.gov (already allowed, source 'weather'); only the coordinates
// go out. The office and forecast URL come from /points, so nothing about home is hard-coded. US only. The discussion is outside
// text: callers wrap it as quoted source data.
const { describeAge } = require('./age');

const API = 'https://api.weather.gov';
const GEO = { Accept: 'application/geo+json' };
const POINT_TTL = 24 * 3600000, FORECAST_TTL = 30 * 60000, AFD_TTL = 60 * 60000;
const MAX_AFD = 1800;
const coord = v => Number(Number(v).toFixed(4));
const ours = u => typeof u === 'string' && u.startsWith(API + '/') && u.length < 300;

function usOnly(place) { if (place.country && place.country !== 'US') throw new Error('the official NWS forecast is only for the US'); }

async function getPoint(fetcher, place) {
  const r = await fetcher.getJson('weather', `${API}/points/${coord(place.lat)},${coord(place.lon)}`, { ttlMs: POINT_TTL, headers: GEO });
  const p = r.data?.properties || {};
  return { office: /^[A-Z]{3}$/.test(p.gridId || '') ? p.gridId : null, forecast: ours(p.forecast) ? p.forecast : null };
}

const clean = (s, n) => String(s ?? '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);

async function getOfficialForecast(fetcher, place, { periods = 6 } = {}) {
  usOnly(place);
  const pt = await getPoint(fetcher, place);
  if (!pt.forecast) throw new Error('no NWS forecast for this place');
  const r = await fetcher.getJson('weather', pt.forecast, { ttlMs: FORECAST_TTL, headers: GEO });
  const list = Array.isArray(r.data?.properties?.periods) ? r.data.properties.periods : [];
  return {
    place: place.name, office: pt.office, source: 'National Weather Service (official forecast)', ageMs: r.ageMs, stale: !!r.stale,
    issued: String(r.data?.properties?.updateTime || ''),
    periods: list.slice(0, Math.max(1, Math.min(14, periods))).map(p => ({
      name: clean(p.name, 40), temp: Number.isFinite(p.temperature) ? p.temperature : null, unit: p.temperatureUnit === 'C' ? 'C' : 'F',
      rainChance: Number.isFinite(p.probabilityOfPrecipitation?.value) ? p.probabilityOfPrecipitation.value : null,
      short: clean(p.shortForecast, 80), detail: clean(p.detailedForecast, 300),
    })),
  };
}

function formatOfficial(f) {
  const lines = [`Official NWS forecast for ${f.place}${f.office ? ` (office ${f.office})` : ''} (source: ${f.source}, ${describeAge(f.ageMs, f.stale)}${f.issued ? `, updated ${f.issued}` : ''}):`];
  for (const p of f.periods) lines.push(`${p.name}: ${p.temp ?? '?'}°${p.unit}, ${p.short}${p.rainChance ? `, ${p.rainChance}% chance of rain` : ''}.`);
  return lines.join('\n');
}

// Keep the parts a person asks about (key messages, synopsis, short and long term); drop aviation, fire, marine and the watch list.
const KEEP = /^\.(KEY MESSAGES|SYNOPSIS|DISCUSSION|UPDATE|SHORT TERM|NEAR TERM|LONG TERM)\b/;
function pickSections(text) {
  const parts = String(text || '').replace(/\r/g, '').split(/\n(?=\.[A-Z][A-Z /]+\.\.\.)/);
  const kept = parts.filter(p => KEEP.test(p.trim())).map(p => p.replace(/\n&&[\s\S]*$/, '').replace(/\n\$\$[\s\S]*$/, '').trim());
  const body = kept.length ? kept.join('\n\n') : String(text || '').trim();
  return body.replace(/\n{3,}/g, '\n\n').slice(0, MAX_AFD);
}

async function getDiscussion(fetcher, place) {
  usOnly(place);
  const pt = await getPoint(fetcher, place);
  if (!pt.office) throw new Error('no NWS office for this place');
  const list = await fetcher.getJson('weather', `${API}/products/types/AFD/locations/${pt.office}`, { ttlMs: AFD_TTL });
  const id = list.data?.['@graph']?.[0]?.id;
  if (!/^[A-Za-z0-9-]{1,80}$/.test(id || '')) throw new Error('no forecast discussion found');
  const r = await fetcher.getJson('weather', `${API}/products/${id}`, { ttlMs: AFD_TTL });
  return {
    place: place.name, office: pt.office, source: `NWS ${pt.office} Area Forecast Discussion`, ageMs: r.ageMs, stale: !!r.stale,
    issued: String(r.data?.issuanceTime || ''), text: pickSections(r.data?.productText),
  };
}

function formatDiscussion(d) {
  return `Area Forecast Discussion from NWS ${d.office} for ${d.place} (${describeAge(d.ageMs, d.stale)}${d.issued ? `, issued ${d.issued}` : ''}). ` +
    `These are the forecasters' own notes; summarise them in plain words:\n${d.text}`;
}

module.exports = { getOfficialForecast, formatOfficial, getDiscussion, formatDiscussion, pickSections };
