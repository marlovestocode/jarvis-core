// Rain timing for the next 6 hours from Open-Meteo 15-minute precipitation (native 15-minute models in North America,
// hourly data interpolated elsewhere). Host api.open-meteo.com (already allowed, source 'weather'); only coordinates go out.
// Times are the place's local clock (timezone=auto). Each value is the rain in the 15 minutes BEFORE its time stamp.
const { describeAge } = require('./age');

const URL_BASE = 'https://api.open-meteo.com/v1/forecast';
const STEPS = 24;                  // 24 x 15 min = 6 hours
const TTL = 10 * 60000;
const WET = 0.005;                 // inches per 15 min; less is a trace
const STEP_MS = 15 * 60000;
const coord = v => Number(Number(v).toFixed(4));
const fin = Number.isFinite;

// local "YYYY-MM-DDTHH:MM" plus minutes, still local (the offset is the same on both sides)
const addMin = (t, m) => new Date(Date.parse(t + 'Z') + m * 60000).toISOString().slice(0, 16);

// { time: [...], precip: [inches per 15 min] } -> { wetNow, start, end, total, peak }. start: first wet slot's beginning (null when
// wet now or dry); end: when the last wet slot in the window ends (null when dry). Pure.
function rainTiming({ time = [], precip = [] } = {}) {
  const wet = precip.map(v => fin(v) && v >= WET);
  const first = wet.indexOf(true), last = wet.lastIndexOf(true);
  const total = precip.reduce((s, v) => s + (fin(v) && v >= WET ? v : 0), 0);
  return {
    wetNow: wet[0] === true,
    start: first > 0 ? addMin(time[first], -15) : null,
    end: last >= 0 ? time[last] : null,
    total: +total.toFixed(2),
    peak: first >= 0 ? Math.max(...precip.filter((v, i) => wet[i])) : 0,
  };
}

async function getNowcast(fetcher, place) {
  const url = `${URL_BASE}?latitude=${coord(place.lat)}&longitude=${coord(place.lon)}&current=precipitation&minutely_15=precipitation` +
    `&forecast_minutely_15=${STEPS}&precipitation_unit=inch&timezone=auto`;
  const r = await fetcher.getJson('weather', url, { ttlMs: TTL });
  const m = r.data?.minutely_15 || {};
  const now = String(r.data?.current?.time || '');
  const time = Array.isArray(m.time) ? m.time : [], precip = Array.isArray(m.precipitation) ? m.precipitation : [];
  // a cached answer can be up to TTL old: drop the slots already past
  let i0 = now ? time.findIndex(t => t >= now) : 0;
  if (i0 < 0) i0 = 0;
  const series = { time: time.slice(i0, i0 + STEPS), precip: precip.slice(i0, i0 + STEPS) };
  return { place: place.name, source: 'Open-Meteo 15-minute forecast', ageMs: r.ageMs, stale: !!r.stale, series, timing: rainTiming(series) };
}

const clock = t => { const h = Number(t.slice(11, 13)), m = t.slice(14, 16); return `${h % 12 || 12}:${m} ${h < 12 ? 'AM' : 'PM'}`; };
const dayOf = t => t.slice(0, 10);

function formatRainTiming(r) {
  const t = r.timing, head = `Rain timing for ${r.place} (source: ${r.source}, ${describeAge(r.ageMs, r.stale)}; local times):`;
  if (!t.end) return `${head}\nNo rain expected in the next 6 hours.`;
  const from = r.series.time[0] || '';
  const when = x => (dayOf(x) !== dayOf(from) ? `${clock(x)} tomorrow` : clock(x));
  const amount = `about ${t.total} in total, heaviest ${t.peak} in per 15 minutes`;
  const ends = r.series.time.length && t.end === r.series.time[r.series.time.length - 1] ? `still raining at ${when(t.end)} (end of the 6-hour window)` : `ending about ${when(t.end)}`;
  return `${head}\n${t.wetNow ? 'Raining now' : `Rain starting about ${when(t.start)}`}, ${ends}; ${amount}. Forecast timing can be off by an hour or more.`;
}

module.exports = { getNowcast, rainTiming, formatRainTiming };
