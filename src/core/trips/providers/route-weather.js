'use strict';
// Weather and NWS alerts along a planned route. No keys: Open-Meteo and api.weather.gov both go through the fetcher as source 'weather'.
// weatherAlong makes ONE Open-Meteo request for every sample point (comma-separated coordinate lists) and reads, for each point, the
// hour nearest the time the driver gets there. Nothing is invented: an hour the forecast does not cover gives nulls, never a guess.
const { getAlerts, weatherWords } = require('../../knowledge/weather');

const FORECAST = 'https://api.open-meteo.com/v1/forecast';
const HOURLY = 'temperature_2m,precipitation_probability,weather_code,wind_gusts_10m,visibility';
const TTL_MS = 10 * 60 * 1000;
const MAX_HOUR_GAP_MS = 90 * 60 * 1000;   // the forecast is hourly: farther than this from every hour means the forecast does not reach
const MAX_FORECAST_DAYS = 16;             // Open-Meteo's limit
const METERS_PER_MILE = 1609.344;
const GUST_SEVERE_MPH = 45;
const VISIBILITY_SEVERE_MI = 1;
const ALERT_POINTS = 8;

const coord = v => Number(Number(v).toFixed(4));
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const round = v => (v === null ? null : Math.round(v));
const toMs = at => (typeof at === 'number' ? at : Date.parse(at));

// Thunderstorm (95 and up), freezing rain or drizzle (66, 67), snow (71 to 77), gusts of 45 mph or more, or under a mile of visibility.
function isSevere(code, gustMph, visMi) {
  if (code !== null && (code >= 95 || code === 66 || code === 67 || (code >= 71 && code <= 77))) return true;
  if (gustMph !== null && gustMph >= GUST_SEVERE_MPH) return true;
  return visMi !== null && visMi < VISIBILITY_SEVERE_MI;
}

// Index of the hour closest to atMs, or -1 when none is within MAX_HOUR_GAP_MS. Times are Unix seconds (timeformat=unixtime).
function nearestHour(times, atMs) {
  let best = -1, gap = Infinity;
  for (let i = 0; i < times.length; i++) {
    const d = Math.abs(times[i] * 1000 - atMs);
    if (d < gap) { gap = d; best = i; }
  }
  return gap <= MAX_HOUR_GAP_MS ? best : -1;
}

// age = { stale, ageMs } from the fetcher: a copy it kept after a failed request must not pass as current.
function read(loc, sample, units, age) {
  const h = loc?.hourly || {};
  const i = nearestHour(h.time || [], toMs(sample.at));
  const at = k => (i < 0 ? null : num(h[k]?.[i]));
  const temp = at('temperature_2m'), gust = at('wind_gusts_10m'), vis = at('visibility'), code = at('weather_code');
  const visibilityMi = vis === null ? null : Math.round(vis / METERS_PER_MILE * 10) / 10;
  const out = {
    lat: sample.lat, lon: sample.lon, at: sample.at, tz: loc?.timezone || null,
    tempF: round(temp), precipProb: round(at('precipitation_probability')), code, gustMph: round(gust), visibilityMi,
    words: code === null ? null : weatherWords(code),
    severe: isSevere(code, gust, vis === null ? null : vis / METERS_PER_MILE),
    stale: age.stale, ageMs: age.ageMs,
  };
  if (String(units).toUpperCase() === 'C') out.tempC = temp === null ? null : Math.round((temp - 32) * 5 / 9);   // converted from the °F reading
  return out;
}

/**
 * samples: [{ lat, lon, at }] with at in epoch ms. Always asked for in °F and mph (the field names say so); units 'C' also adds tempC.
 * Each result keeps its sample's lat, lon and at, plus tz (IANA zone of that point, from Open-Meteo), stale (the fetcher answered from
 * an old copy) and ageMs. A sample whose `at` is not a time is left out of the request and comes back with nulls.
 * The request is never written to the fetcher's disk cache: its first point can be the home address.
 */
async function weatherAlong(fetcher, samples, units = 'F') {
  const valid = samples.filter(s => Number.isFinite(toMs(s.at)));
  const none = { stale: false, ageMs: null };
  if (!valid.length) return samples.map(s => read(null, s, units, none));
  const latest = Math.max(...valid.map(s => toMs(s.at)));
  const days = Math.max(2, Math.min(MAX_FORECAST_DAYS, Math.ceil((latest - Date.now()) / 86400000) + 1));
  const url = `${FORECAST}?latitude=${valid.map(s => coord(s.lat)).join(',')}&longitude=${valid.map(s => coord(s.lon)).join(',')}`
    + `&hourly=${HOURLY}&temperature_unit=fahrenheit&wind_speed_unit=mph&timeformat=unixtime&timezone=auto&forecast_days=${days}`;
  const r = await fetcher.getJson('weather', url, { ttlMs: TTL_MS, disk: false });
  // One location comes back as an object, several as an array in request order.
  const locs = Array.isArray(r.data) ? r.data : [r.data];
  if (locs.length !== valid.length) throw new Error('the weather answer did not match the points asked for');
  const age = { stale: !!r.stale, ageMs: r.ageMs ?? null };
  const byPoint = new Map(valid.map((s, i) => [s, locs[i]]));
  return samples.map(s => (byPoint.has(s) ? read(byPoint.get(s), s, units, age) : read(null, s, units, none)));
}

/**
 * samples: [{ lat, lon, km }] along the route, in order. Looks up at most 8 of them, evenly spaced, ends included, and returns each
 * alert once (by headline) with the km where it was first met. One failed point is skipped; all of them failing throws the first error.
 * Each alert carries stale (its point answered from an old copy); the array also has stale (any point did) and ageMs (the oldest),
 * because a stale answer can hide an alert as well as show a lifted one. Nothing is written to the fetcher's disk cache: a point
 * can be the home address.
 */
async function alertsAlong(fetcher, samples) {
  if (!samples.length) return [];
  const n = Math.min(ALERT_POINTS, samples.length);
  const picked = Array.from({ length: n }, (_, k) => samples[n === 1 ? 0 : Math.round(k * (samples.length - 1) / (n - 1))]);
  const memoryOnly = { getJson: (source, url, opts) => fetcher.getJson(source, url, { ...opts, disk: false }) };
  const results = await Promise.allSettled(picked.map(s => getAlerts(memoryOnly, { lat: s.lat, lon: s.lon, country: 'US', name: 'route' })));
  if (results.every(r => r.status === 'rejected')) throw results[0].reason;
  const seen = new Set(), out = [];
  results.forEach((r, k) => {
    if (r.status !== 'fulfilled') return;
    for (const a of r.value.alerts) {
      const id = a.headline || a.event;
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({ event: a.event, severity: a.severity, headline: a.headline, km: num(picked[k].km), stale: !!r.value.stale });
    }
  });
  const answered = results.filter(r => r.status === 'fulfilled').map(r => r.value);
  out.stale = answered.some(a => a.stale);
  out.ageMs = Math.max(...answered.map(a => a.ageMs ?? 0));
  return out;
}

module.exports = { weatherAlong, alertsAlong };
