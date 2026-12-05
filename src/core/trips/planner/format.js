'use strict';
// Small formatting and time-zone helpers shared by the planner files. Pure: times come in as epoch ms, zones as IANA names.

const KM_PER_MI = 1.609344;
const fmtCache = new Map();

const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const round = (v, d = 0) => { const n = num(v); if (n === null) return null; const f = 10 ** d; return Math.round(n * f) / f; };

// A zone name Intl rejects is treated as "no zone" (the machine's own).
function safeTz(tz) {
  if (!tz) return undefined;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return tz; } catch { return undefined; }
}

function formatter(tz, key, opts) {
  const k = `${tz || ''}|${key}`;
  let f = fmtCache.get(k);
  if (!f) { f = new Intl.DateTimeFormat('en-US', { timeZone: tz, ...opts }); fmtCache.set(k, f); }
  return f;
}

/** Wall-clock parts { y, mo, d, h, mi, s } of epoch ms in a zone. */
function tzParts(ms, tz) {
  const f = formatter(safeTz(tz), 'parts', { hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
  const p = {};
  for (const x of f.formatToParts(ms)) if (x.type !== 'literal') p[x.type] = Number(x.value);
  return { y: p.year, mo: p.month, d: p.day, h: p.hour % 24, mi: p.minute, s: p.second };
}

/** Zone offset from UTC in ms at that instant (Central standard time is -6 h). */
function tzOffsetMs(ms, tz) {
  const p = tzParts(ms, tz);
  return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - Math.floor(ms / 1000) * 1000;
}

/** Epoch ms of a wall-clock time (month 1 to 12; a day past the month's end rolls over) in a zone. */
function zonedMs(y, mo, d, h, mi, tz) {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const first = guess - tzOffsetMs(guess, tz);
  return guess - tzOffsetMs(first, tz);
}

/** "7:30 AM" or "07:30"; zone: true appends the zone's short name ("CST"). */
function fmtTime(ms, { tz, clock24 = false, zone = false } = {}) {
  if (num(ms) === null) return null;
  const opts = clock24 ? { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } : { hour: 'numeric', minute: '2-digit', hour12: true };
  if (zone) opts.timeZoneName = 'short';
  return formatter(safeTz(tz), `time${clock24}${zone}`, opts).format(ms).replace(/[\u202f\u00a0]/g, ' ');
}

/** "4 h 12 min", "45 min". */
function fmtDur(min) {
  const m = Math.round(num(min) ?? 0);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60), r = m % 60;
  return r ? `${h} h ${r} min` : `${h} h`;
}

/** "289 mi" or "289 km"; under 10 keeps one decimal. */
function fmtDist(km, miles = false) {
  const v = (num(km) ?? 0) / (miles ? KM_PER_MI : 1);
  return `${v < 10 ? Math.round(v * 10) / 10 : Math.round(v)} ${miles ? 'mi' : 'km'}`;
}

const POINTS = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'];
const compass = deg => POINTS[Math.round((((deg % 360) + 360) % 360) / 45) % 8];

module.exports = { KM_PER_MI, num, round, safeTz, tzParts, tzOffsetMs, zonedMs, fmtTime, fmtDur, fmtDist, compass };
