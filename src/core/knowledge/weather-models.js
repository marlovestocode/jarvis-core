// Several forecast models for home in ONE Open-Meteo call (an already-allowed host; only coordinates go out), blended into a consensus.
// The series is hourly from now: gust (mph), precip (in), cape (J/kg), pressure (hPa), code (WMO). A model with no data (HRRR outside the US) is left out.
const MODELS = Object.freeze(['gfs_seamless', 'ecmwf_ifs025', 'icon_seamless', 'gem_seamless', 'ncep_hrrr_conus']);
const VARS = Object.freeze({ gust: 'wind_gusts_10m', precip: 'precipitation', cape: 'cape', pressure: 'pressure_msl', code: 'weather_code', temp: 'temperature_2m' });
const TTL = 15 * 60000;
const HOURS = 48;
const { describeAge } = require('./age');
const coord = v => Number(Number(v).toFixed(4));

function parseModelSeries(json) {
  const h = json?.hourly || {};
  const time = Array.isArray(h.time) ? h.time : [];
  const models = {};
  for (const m of MODELS) {
    const o = {};
    for (const [k, v] of Object.entries(VARS)) o[k] = Array.isArray(h[`${v}_${m}`]) ? h[`${v}_${m}`] : [];
    if (o.gust.some(Number.isFinite) || o.precip.some(Number.isFinite)) models[m] = o;
  }
  return { time, models };
}

async function getModelSeries(fetcher, place) {
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${coord(place.lat)}&longitude=${coord(place.lon)}` +
    `&hourly=${Object.values(VARS).join(',')}&models=${MODELS.join(',')}` +
    `&temperature_unit=fahrenheit&wind_speed_unit=mph&precipitation_unit=inch&forecast_hours=${HOURS}&timezone=auto`;
  const r = await fetcher.getJson('weather', url, { ttlMs: TTL });
  return { ...parseModelSeries(r.data), ageMs: r.ageMs, stale: !!r.stale };
}

const fin = Number.isFinite;
function stat(vals) {
  const v = vals.filter(x => fin(x.v));
  if (!v.length) return { mean: null, max: null, spread: null, values: [] };
  const wsum = v.reduce((s, x) => s + x.w, 0);
  const mean = v.reduce((s, x) => s + x.v * x.w, 0) / wsum;
  const spread = Math.sqrt(v.reduce((s, x) => s + x.w * (x.v - mean) ** 2, 0) / wsum);
  return { mean: +mean.toFixed(2), max: Math.max(...v.map(x => x.v)), spread: +spread.toFixed(2), values: v.map(x => x.v) };
}

// weights: { model: number } (missing = 1). Per hour and field: weighted mean, max and spread (small spread = the models agree).
function consensus(series, weights = {}) {
  const names = Object.keys(series.models || {});
  return (series.time || []).map((time, i) => {
    const out = { time, models: names.length };
    for (const f of Object.keys(VARS)) out[f] = stat(names.map(n => ({ v: series.models[n][f]?.[i], w: Math.max(0.01, Number(weights[n]) || 1) })));
    return out;
  });
}

// Which models disagree, in words (Jarvis's own analysis, not official): per model over the next 24 h the high (°F), the rain total (in)
// and the strongest gust (mph); the spread across models gives an agreement word, and a model far from the rest is named as the outlier.
const LABEL = Object.freeze({ gfs_seamless: 'GFS', ecmwf_ifs025: 'ECMWF', icon_seamless: 'ICON', gem_seamless: 'GEM', ncep_hrrr_conus: 'HRRR' });
// range limits for "high" and "medium" agreement; past the second it is "low"
const FIELDS = Object.freeze({
  high: { src: 'temp', agg: v => Math.max(...v), unit: '°F', dp: 0, ok: [3, 7] },
  rain: { src: 'precip', agg: v => v.reduce((a, b) => a + b, 0), unit: ' in', dp: 2, ok: [0.1, 0.3] },
  gust: { src: 'gust', agg: v => Math.max(...v), unit: ' mph', dp: 0, ok: [8, 15] },
});
const median = v => { const s = [...v].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

function modelSpread(series, { hours = 24 } = {}) {
  const names = Object.keys(series?.models || {});
  const fields = {};
  for (const [f, d] of Object.entries(FIELDS)) {
    const byModel = {};
    for (const n of names) {
      const v = (series.models[n][d.src] || []).slice(0, hours).filter(fin);
      if (v.length) byModel[LABEL[n] || n] = +d.agg(v).toFixed(d.dp);
    }
    const vals = Object.values(byModel);
    const range = vals.length ? +(Math.max(...vals) - Math.min(...vals)).toFixed(d.dp) : null;
    const agreement = vals.length < 2 ? 'unknown' : range <= d.ok[0] ? 'high' : range <= d.ok[1] ? 'medium' : 'low';
    let outlier = null;
    if (vals.length >= 3) {
      const mid = median(vals);
      const dist = Object.entries(byModel).map(([m, v]) => ({ m, v, d: Math.abs(v - mid) })).sort((a, b) => b.d - a.d);
      if (dist[0].d > d.ok[0] && dist[0].d > 2 * dist[1].d) outlier = { model: dist[0].m, value: dist[0].v, others: +mid.toFixed(d.dp) };
    }
    fields[f] = { byModel, range, agreement, outlier, unit: d.unit };
  }
  return { models: names.length, hours, fields };
}

const NAMES = { high: 'High temperature', rain: 'Rain total', gust: 'Strongest gust' };
function formatModelSpread(s) {
  const lines = [`Jarvis analysis of ${s.models} forecast models for ${s.place || 'home'}, next ${s.hours} hours (source: Open-Meteo, ${describeAge(s.ageMs, s.stale)}):`];
  for (const [f, x] of Object.entries(s.fields)) {
    const each = Object.entries(x.byModel).map(([m, v]) => `${m} ${v}${x.unit}`).join(', ');
    if (!each) continue;
    lines.push(`${NAMES[f]}: ${each}${x.range !== null ? ` (range ${x.range}${x.unit})` : ''}, agreement ${x.agreement}` +
      `${x.outlier ? `; ${x.outlier.model} is the outlier (${x.outlier.value}${x.unit} vs about ${x.outlier.others}${x.unit} from the rest)` : ''}.`);
  }
  lines.push('Agreement is how close the models are to each other, not a probability: they can all be wrong together.');
  return lines.join('\n');
}

module.exports = { MODELS, LABEL, getModelSeries, parseModelSeries, consensus, modelSpread, formatModelSpread };
