// get_time: local ISO time with offset, weekday and the time zone's plain name; with `until` or `add`, the clock math too.
// Clock math is code, never the model: asked "how long until 10 PM" at 6:31 PM, the model said "1 hour and 29 minutes"
// with the right Now line in front of it (2026-12-08). timeUntil/timeAfter also back the instant answers in brain/instant-more.js.
const { parseWhen, parseDuration, sayTime } = require('../timers/parse');

const pad = n => String(n).padStart(2, '0');

function localIso(d) {
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const a = Math.abs(off);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${sign}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
}

// "Central Standard Time", never the IANA id: from "America/Chicago" the model told a user elsewhere in the zone it was
// "here in Chicago" (2026-12-07). The home city is in the user section; the zone id is not a location.
function zoneName(d = new Date()) {
  const part = new Intl.DateTimeFormat('en-US', { timeZoneName: 'long' }).formatToParts(d).find(x => x.type === 'timeZoneName');
  return part ? part.value : 'local time';
}

// 6:31 PM, local
function clock12(d) {
  return `${d.getHours() % 12 || 12}:${pad(d.getMinutes())} ${d.getHours() < 12 ? 'AM' : 'PM'}`;
}

// 209 → "3 hours and 29 minutes"
function sayMinutes(total) {
  const n = Math.max(0, Math.round(total));
  const d = Math.floor(n / 1440), h = Math.floor((n % 1440) / 60), m = n % 60;
  const word = (v, w) => `${v} ${w}${v === 1 ? '' : 's'}`;
  const parts = [d && word(d, 'day'), h && word(h, 'hour'), m && word(m, 'minute')].filter(Boolean);
  if (!parts.length) return 'less than a minute';
  return parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

// "10 pm", "10 tonight", "midnight", "7:45 tomorrow" → "3 hours and 29 minutes until 10:00 PM today. It's 6:31 PM now."
// Counted in whole minutes from the clock's current minute, so it matches the times the user sees. null if not a clock time.
function timeUntil(text, now = new Date()) {
  const t = now.getTime();
  const w = parseWhen(String(text ?? '').replace(/^(?:until|till|til|'til|before)\s+/i, ''), t);
  if (!w) return null;
  const mins = Math.round((w.at - Math.floor(t / 60e3) * 60e3) / 60e3);
  return { minutes: mins, at: w.at, text: `${sayMinutes(mins)} until ${sayTime(w.at, t)}. It's ${clock12(now)} now.` };
}

// "90 minutes", "2 hours 15" → "In 90 minutes it will be 8:01 PM today." null if not a duration.
function timeAfter(text, now = new Date()) {
  const ms = parseDuration(text);
  if (!ms) return null;
  const t = now.getTime();
  const at = Math.floor(t / 60e3) * 60e3 + Math.round(ms / 60e3) * 60e3;
  return { at, text: `In ${sayMinutes(ms / 60e3)} it will be ${sayTime(at, t)}.` };
}

const timeTool = {
  name: 'get_time',
  volatile: true,
  hint: 'get_time: the time; until/add do exact clock math (never do it yourself).',
  description: 'Get the current local date, time, weekday and time zone. With until (a clock time like "10 pm", "midnight", "7:30 tomorrow") it also gives the exact hours and minutes left until then; with add (a duration like "90 minutes") the clock time after it.',
  params: { type: 'object', properties: {
    until: { type: 'string', description: 'a clock time to count down to, e.g. "10 pm", "10 pm tonight", "7:30 am tomorrow"' },
    add: { type: 'string', description: 'a duration to add to now, e.g. "90 minutes", "2 hours 15 minutes"' },
  }, additionalProperties: false },
  async run(a = {}) {
    const d = new Date();
    const weekday = d.toLocaleDateString('en-US', { weekday: 'long' });
    const out = [`${localIso(d)} ${weekday}, ${clock12(d)} (${zoneName(d)})`];
    if (a.until) { const u = timeUntil(a.until, d); out.push(u ? u.text : `Could not read "${a.until}" as a clock time; ask the user which time they mean.`); }
    if (a.add) { const r = timeAfter(a.add, d); out.push(r ? r.text : `Could not read "${a.add}" as a duration.`); }
    return out.join('\n');
  },
};

module.exports = { timeTool, localIso, zoneName, timeUntil, timeAfter, sayMinutes, clock12 };
