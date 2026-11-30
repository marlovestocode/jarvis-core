'use strict';
// Morning brief: a few spoken sentences built from the read-only tools' own result text (no model prose).
// It says what matters on waking and leaves the rest out: the tool text is parsed, never read out as it is
// (no source labels, no UV, sunrise, humidity or open apps). Every part is optional: a tool that fails,
// times out or has nothing worth saying is left out.
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const NEWS_MAX_AGE_MS = 24 * 3600e3;

const ordinal = n => n + (n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th');

function greeting(d, name) {
  const h = d.getHours();
  const hello = h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
  return `${hello}${name ? `, ${name}` : ''}. It's ${DAYS[d.getDay()]} the ${ordinal(d.getDate())}.`;
}

const one = s => String(s ?? '').replace(/\s+/g, ' ').trim();
const num = s => (s == null ? null : Number(s));
const COMPASS_WORD = { N: 'north', S: 'south', E: 'east', W: 'west' };
const windWord = dir => COMPASS_WORD[String(dir).slice(0, 1)] || '';

// The get_weather text (knowledge/weather.js formatWeather) → the few numbers worth saying.
function parseWeather(text) {
  const t = String(text || '');
  const stale = /last known/i.test(t.split('Now:')[0]);
  const now = /Now: (-?\d+)\D*?, ([^,]+), feels like (-?\d+)[^,]*, humidity \d+%, wind (\w*) (\d+)[^.,]*?(?: gusting (\d+))?\./.exec(t);
  const day = label => {
    const m = new RegExp(`${label} \\([\\d-]+\\): high (-?\\d+)\\D*?, low (-?\\d+)\\D*?, ([^,]+), (\\d+|\\?)% chance of rain`).exec(t);
    return m && { high: num(m[1]), low: num(m[2]), conditions: m[3], rain: m[4] === '?' ? null : num(m[4]) };
  };
  const aqi = /Air quality: AQI (\d+) \(([^)]+)\)/.exec(t);
  return {
    stale,
    now: now && { temp: num(now[1]), conditions: now[2], feels: num(now[3]), dir: now[4], wind: num(now[5]), gusts: num(now[6]) },
    today: day('Today'), tomorrow: day('Tomorrow'),
    aqi: aqi && { value: num(aqi[1]), category: aqi[2] },
  };
}

function weatherPart(text) {
  const w = parseWeather(text);
  const out = [];
  // stale "now" is not now: only the forecast is said from cached data
  if (w.now && !w.stale) {
    const n = w.now;
    let s = `${n.temp} degrees and ${n.conditions}`;
    if (Math.abs(n.feels - n.temp) >= 5) s += `, feeling more like ${n.feels}${n.wind >= 10 && windWord(n.dir) ? ` in the ${windWord(n.dir)} wind` : ''}`;
    if (n.gusts >= 30) s += `, gusts up to ${n.gusts}`;
    out.push(s + '.');
  }
  const d = w.today;
  if (d) {
    let s = `A high of ${d.high} today`;
    if (/thunder|snow|freezing|hail/.test(d.conditions)) s += `, with ${d.conditions} about`;
    else if (d.rain >= 60) s += `, and rain is likely`;
    else if (d.rain >= 30) s += `, with a ${d.rain} percent chance of rain`;
    const m = w.tomorrow;
    const later = [];
    if (m) {
      const diff = m.high - d.high;
      if (diff <= -8) later.push(`${m.high < 55 ? 'colder' : 'cooler'} tomorrow at ${m.high}`);
      else if (diff >= 8) later.push(`warmer tomorrow at ${m.high}`);
      if (m.rain >= 60) later.push('rain likely tomorrow');
      if (m.low <= 32) later.push(`a freeze tomorrow morning, down to ${m.low}`);
      else if (m.low <= 36) later.push(`near freezing by tomorrow morning, ${m.low}`);
    }
    out.push(later.length ? `${s}; ${later.join(', and ')}.` : `${s}.`);
  }
  if (w.aqi && w.aqi.value > 100) out.push(`Air quality is ${w.aqi.category} today.`);
  return out.join(' ');
}

// Top headlines, titles only, and only today's: old or undated news from a stale feed is not news.
function newsPart(text, count, nowMs) {
  const t = String(text || '');
  const stale = /last known/i.test(t.split(/\n1\. /)[0]);
  const items = [];
  for (const line of t.split('\n')) {
    const m = /^\d+\. "(.+)" \([^,]+, (\d{4}-\d\d-\d\d \d\d:\d\d) UTC\)/.exec(line) || /^\d+\. "(.+)" \([^,]+, undated\)/.exec(line);
    if (!m) continue;
    const at = m[2] ? Date.parse(m[2].replace(' ', 'T') + ':00Z') : NaN;
    if (Number.isFinite(at) ? nowMs - at > NEWS_MAX_AGE_MS : stale) continue;
    items.push(m[1].replace(/[.!]+$/, ''));
    if (items.length >= count) break;
  }
  if (!items.length) return '';
  return items.length === 1 ? `In the news: ${items[0]}.` : `In the news: ${items.slice(0, -1).join('. ')}. And ${items.at(-1)}.`;
}

// "Pasta timer: 5 minutes left, at 8:05 AM." lines → at most two, said as they are
function timersPart(text) {
  const lines = String(text || '').split('\n').map(one).filter(Boolean);
  if (!lines.length || /^No timers/i.test(lines[0])) return '';
  const shown = lines.slice(0, 2).join(' ');
  return lines.length > 2 ? `${shown} And ${lines.length - 2} more.` : shown;
}

// Battery only when it needs attention: low and not charging. Nothing on a desktop.
function batteryPart(text) {
  const m = /Battery: (\d+)%([^.]*)/.exec(one(text));
  if (!m || /charging|plugged/i.test(m[2]) && !/not charging|discharging/i.test(m[2])) return '';
  const pct = Number(m[1]);
  return pct <= 25 ? `Your battery's at ${pct} percent.` : '';
}

function createBrief({ tools, getConfig, now = () => new Date(), timeoutMs = 8000 }) {
  const ctx = () => ({ turn: { source: 'brief', tainted: false } });
  async function part(name, args, shape) {
    let timer;
    try {
      const r = await Promise.race([
        Promise.resolve().then(() => tools.run(name, args, ctx())),
        new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('timed out')), timeoutMs); }),
      ]);
      if (!r?.ok) return '';
      return one(shape(r.text));
    } catch { return ''; } finally { clearTimeout(timer); }
  }
  async function build() {
    const c = getConfig();
    const count = Math.max(1, Math.min(5, c.brief?.newsCount ?? 3));
    const t = now();
    const parts = await Promise.all([
      part('get_weather', {}, weatherPart),
      part('list_timers', {}, timersPart),
      // ask for a few more than are said: old items are dropped
      part('news_headlines', { count: count + 3 }, x => newsPart(x, count, t.getTime())),
      part('connectivity_status', {}, batteryPart),
    ]);
    return [greeting(t, one(c.user?.name)), ...parts].filter(Boolean).join(' ');
  }
  return { build };
}

module.exports = { createBrief, parseWeather, weatherPart, newsPart };
