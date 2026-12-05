'use strict';
// Calendar events for the commute: read from sysmon on this PC (GET /calendar, plain fetch like the other sysmon reads) and cut down
// to the ones with a place a car can drive to. Nothing here leaves the PC and nothing throws: a calendar that cannot be read comes
// back as null, which the commute treats as "no news" (not as an empty calendar).
const { SYSMON } = require('../net/services');

const NOT_A_PLACE = /\b(?:zoom|teams|meet|webex|call|phone|tbd|online|virtual|remote)\b/i;
const URL_TEXT = /\b(?:https?|webcal):\/\/|\bwww\./i;

/** True for text that names somewhere to drive to: not empty, not a link, not a call or a meeting room on the internet. */
function isPlaceText(where) {
  if (typeof where !== 'string') return false;
  const t = where.trim();
  return t !== '' && !URL_TEXT.test(t) && !NOT_A_PLACE.test(t);
}

/**
 * Events from sysmon's list ({ title, where, start, end, allDay }, times as ISO text) that start after `now` and within horizonMs
 * and have a place, soonest first, as { title, where, start, end } in epoch ms. All-day events have no time to leave for.
 */
function upcomingPlaceEvents(list, now, horizonMs) {
  const out = [];
  for (const e of Array.isArray(list) ? list : []) {
    if (!e || typeof e !== 'object' || e.allDay || !isPlaceText(e.where)) continue;
    const start = typeof e.start === 'number' ? e.start : Date.parse(e.start);
    if (!Number.isFinite(start) || start <= now || start > now + horizonMs) continue;
    const end = typeof e.end === 'number' ? e.end : Date.parse(e.end);
    out.push({ title: String(e.title || 'your event'), where: e.where.trim(), start, end: Number.isFinite(end) ? end : null });
  }
  return out.sort((a, b) => a.start - b.start);
}

/**
 * readCalendar() for the service: the raw list from sysmon; [] when no calendar is set up (404); null when sysmon is down, answers
 * badly or takes over timeoutMs. The two differ on purpose: a failed read must not look like an empty calendar.
 */
function createCalendarReader({ fetch = globalThis.fetch, timeoutMs = 3000 } = {}) {
  return async function readCalendar() {
    try {
      const r = await fetch(`${SYSMON}/calendar`, { signal: AbortSignal.timeout(timeoutMs) });
      if (r.status === 404) return [];
      if (!r.ok) return null;
      const list = await r.json();
      return Array.isArray(list) ? list : null;
    } catch { return null; }
  };
}

module.exports = { isPlaceText, upcomingPlaceEvents, createCalendarReader };
