// Rocket launches for the voice tool (globe_launches): which launch is in what phase, how far away it is, and the words for it. Pure: the clock and the
// time zone come in, nothing is read or sent. Spec: jarvis-desktop docs/superpowers/specs/2026-12-01-launches-design.md ("Voice").
//
// A launch here is one row of the world bridge's /world/layer?name=launches answer (the parser's trimmed shape):
//   { id, name, rocket, provider, mission, type, orbit, orbitName, pad, place, lat, lon, status: 1..8 | null, net: ms, prec: 'SEC' | 'MIN' | 'HR' | text | null,
//     winStart, winEnd, live, prob, streams, updated }
// phase() and countdown() are a COPY of the wallpaper's Launches.phase / Launches.countdown (wallpaper/js/launches.js). Both test files carry the same
// table of cases, so the two copies cannot drift apart unseen (test/globe-launches.test.js, test/launches.test.js).
//
// Rules this file keeps:
//   - the words come from core's own tables, never from the service's status text. A status outside 1 to 8 says nothing.
//   - a launch that is `stale` (its time long gone with no news) is never counted, listed or called next: nothing is claimed about it.
//   - no row ever says "launching now" from time alone: past its NET with no update it "was due ... and the feed has not updated".
//   - no coordinates, no distance from home: the pad's position is not read here at all. The site is the part of `place` before the first comma.
const { safeWords, clause } = require('./feed-words');

const MIN = 60 * 1000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const WEEK_MS = 7 * DAY;
const MAX_LINES = 8;
const NEXT_COUNT = 2;
const OVERDUE_MS = 3 * HOUR;      // past its NET (or the end of its window) by up to this long with no news: overdue; then stale
const FLYING_MS = 6 * HOUR;       // "in flight" counts for this long around its NET; then stale
const DONE = [3, 4, 7];           // success, failure, partial failure

const finite = v => typeof v === 'number' && Number.isFinite(v);
const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

// -> 'upcoming' | 'overdue' | 'flying' | 'done' | 'stale'
function phase(l, now) {
  if (!l || !finite(l.net) || !finite(now)) return 'stale';
  if (DONE.includes(l.status)) return 'done';
  if (l.status === 6) return Math.abs(now - l.net) <= FLYING_MS ? 'flying' : 'stale';
  if (l.net > now) return 'upcoming';
  const end = finite(l.winEnd) ? Math.max(l.net, l.winEnd) : l.net;
  return now <= end + OVERDUE_MS ? 'overdue' : 'stale';
}

// the page's countdown text: 'T-2d 21h' | 'T-5h 12m' | 'T-42m' | 'UNDER 1 MIN' | 'IN FLIGHT' | 'PAST NET · NO UPDATE' | null.
// Precision HR gives the same with a leading ~ and no minutes; a precision that is not SEC, MIN or HR gives days only ('IN 11 DAYS', 'TOMORROW', 'TODAY').
function countdown(l, now) {
  const ph = phase(l, now);
  if (ph === 'flying') return 'IN FLIGHT';
  if (ph === 'overdue') return 'PAST NET · NO UPDATE';
  if (ph !== 'upcoming') return null;
  const d = l.net - now;
  const prec = l.prec;
  if (prec !== 'SEC' && prec !== 'MIN' && prec !== 'HR') {
    const days = Math.floor(d / DAY);
    return days < 1 ? 'TODAY' : days === 1 ? 'TOMORROW' : `IN ${days} DAYS`;
  }
  if (d < MIN) return 'UNDER 1 MIN';
  const tilde = prec === 'HR' ? '~' : '';
  if (d >= 2 * DAY) return `${tilde}T-${Math.floor(d / DAY)}d ${Math.floor((d % DAY) / HOUR)}h`;
  if (d >= HOUR) return prec === 'HR' ? `~T-${Math.floor(d / HOUR)}h` : `T-${Math.floor(d / HOUR)}h ${Math.floor((d % HOUR) / MIN)}m`;
  return `${tilde}T-${Math.floor(d / MIN)}m`;
}

// ---- words for the voice ----

// the status, said the way core says it ('go for launch'); null for an id the service has but we do not know (nothing is guessed)
const STATUS = { 1: 'go for launch', 2: 'launch time not set yet', 5: 'on hold', 8: 'to be confirmed' };
const statusWord = l => (l && Object.hasOwn(STATUS, l.status) ? STATUS[l.status] : null);

// a length of time, at most two units: 'under a minute', '42 minutes', '5 hours 12 minutes', '2 days 21 hours'
function dur(ms, { fine = true } = {}) {
  if (!finite(ms) || ms < MIN) return 'under a minute';
  if (ms >= DAY) { const d = Math.floor(ms / DAY), h = Math.floor((ms % DAY) / HOUR); return h && fine ? `${plural(d, 'day')} ${plural(h, 'hour')}` : plural(d, 'day'); }
  if (ms >= HOUR) { const h = Math.floor(ms / HOUR), m = Math.floor((ms % HOUR) / MIN); return m && fine ? `${plural(h, 'hour')} ${plural(m, 'minute')}` : plural(h, 'hour'); }
  return plural(Math.floor(ms / MIN), 'minute');
}

// how far away an upcoming launch is, the way its precision allows: 'in 2 days 21 hours', 'in about 5 hours', 'tomorrow', 'in about 11 days'
function inText(l, now) {
  const d = l.net - now;
  if (l.prec === 'SEC' || l.prec === 'MIN') return `in ${dur(d)}`;
  if (l.prec === 'HR') return d < HOUR ? `in about ${dur(d)}` : `in about ${dur(d, { fine: false })}`;
  const days = Math.floor(d / DAY);
  return days < 1 ? 'today' : days === 1 ? 'tomorrow' : `in about ${days} days`;
}

// ---- the PC's clock ----
// A time zone that Intl does not know is dropped (the PC's own zone is used), never thrown.
function zone(tz) {
  if (typeof tz !== 'string' || !tz) return undefined;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return tz; } catch { return undefined; }
}
function parts(ms, tz, opts) {
  const out = {};
  for (const p of new Intl.DateTimeFormat('en-US', { timeZone: zone(tz), ...opts }).formatToParts(new Date(ms))) out[p.type] = p.value;
  return out;
}
const dayKey = (ms, tz) => { const p = parts(ms, tz, { year: 'numeric', month: '2-digit', day: '2-digit' }); return `${p.year}-${p.month}-${p.day}`; };

// 'NET Wednesday 4:55 PM' | 'NET Wednesday about 11 AM' (hour precision) | 'NET Saturday Dec 12' (no time known)
function netText(l, tz) {
  if (l.prec === 'SEC' || l.prec === 'MIN') {
    const p = parts(l.net, tz, { weekday: 'long', hour: 'numeric', minute: '2-digit', hour12: true });
    return `NET ${p.weekday} ${p.hour}:${p.minute} ${p.dayPeriod}`;
  }
  if (l.prec === 'HR') {
    const p = parts(l.net, tz, { weekday: 'long', hour: 'numeric', hour12: true });
    return `NET ${p.weekday} about ${p.hour} ${p.dayPeriod}`;
  }
  const p = parts(l.net, tz, { weekday: 'long', month: 'short', day: 'numeric' });
  return `NET ${p.weekday} ${p.month} ${p.day}`;
}

// ---- which launches ----
const byNet = (a, b) => a.net - b.net || String(a.id).localeCompare(String(b.id));

// when: 'next' | 'today' | 'week' -> { items, total }. items is the part that is spoken (the next two; at most 8 for the others), total the true count.
//   next:  the earliest that are flying, overdue or upcoming.
//   today: everything on the PC's calendar day, flown or to come (not stale).
//   week:  the upcoming ones in the next 7 days.
function pick(launches, when, now, tz) {
  const rows = (Array.isArray(launches) ? launches : []).filter(l => l && finite(l.net));
  let list;
  if (when === 'today') { const today = dayKey(now, tz); list = rows.filter(l => phase(l, now) !== 'stale' && dayKey(l.net, tz) === today); }
  else if (when === 'week') list = rows.filter(l => phase(l, now) === 'upcoming' && l.net <= now + WEEK_MS);
  else list = rows.filter(l => ['flying', 'overdue', 'upcoming'].includes(phase(l, now)));
  list.sort(byNet);
  return { items: list.slice(0, when === 'next' ? NEXT_COUNT : MAX_LINES), total: list.length };
}

// "Falcon 9 carrying Starlink Group 17-4 from Vandenberg SFB": outside text cut down to letters, digits and a few marks (40 characters each)
function head(l) {
  const rocket = safeWords(l.rocket) || safeWords(l.name) || 'A rocket';
  const mission = safeWords(l.mission);
  const site = safeWords(String(l.place == null ? '' : l.place).split(',')[0]) || safeWords(l.pad);
  return `${rocket}${mission && mission !== rocket ? ` carrying ${mission}` : ''}${site ? ` from ${site}` : ''}`;
}

// one launch, one sentence, by phase
function lineOf(l, now, tz) {
  const ph = phase(l, now);
  const h = head(l);
  if (ph === 'flying') return `${h}, is in flight`;
  if (ph === 'overdue') return `${h}, was due ${dur(now - l.net)} ago and the feed has not updated`;
  if (ph === 'done') return `${h}, launched ${dur(now - l.net)} ago${l.status === 4 ? ' and failed' : l.status === 7 ? ' and partly failed' : ''}`;
  const status = statusWord(l);
  return `${h}, ${netText(l, tz)} (${inText(l, now)})${status ? `, status: ${status}` : ''}`;
}

const NONE_WORDS = { next: 'in the next 7 days', week: 'in the next 7 days', today: 'today' };
const NET_NOTE = 'NET means no earlier than; launch times move.';

// the answer for a loaded list -> { text, wrap }. wrap: the text holds outside names, so it is quoted as source data. An empty window is said only for a
// fresh, whole list: a stale one or one cut short cannot say "none".
//   { launches, when, now, tz, stale: bool, env: Envelope | null, capped: bool }
// stale: the bridge's own flag (the list is out of date: it cannot say "none"). env: the list's freshness envelope (globe/feed-words.js: age from the bridge's own stamps, and whether the
// last refresh failed); the clause says how old the list is whenever the envelope is stale, and says nothing otherwise.
function compose({ launches, when = 'next', now, tz, stale = false, env = null, capped = false }) {
  const w = Object.hasOwn(NONE_WORDS, when) ? when : 'next';
  const { items, total } = pick(launches, w, now, tz);
  const age = clause([env]);
  if (!items.length) {
    if (stale) return { text: `Could not say whether any launches are listed ${NONE_WORDS[w]}: the launch list is out of date${age}.`, wrap: false };
    if (capped) return { text: `Could not say whether any launches are listed ${NONE_WORDS[w]}: the launch list was cut short.`, wrap: false };
    return { text: `No launches are listed ${NONE_WORDS[w]}${age}.`, wrap: false };
  }
  const shown = items.length < total ? `, showing the first ${items.length}` : '';
  const count = `${total} ${total === 1 ? 'launch' : 'launches'}`;
  const lead = w === 'next' ? `${items.length === 1 ? 'The next launch' : `The next ${items.length} launches`} (times are local)${age}:`
    : `${count} ${w === 'today' ? 'today' : 'in the next 7 days'} (times are local)${shown}${age}:`;
  const lines = items.map((l, i) => `${i + 1}. ${lineOf(l, now, tz)}`);
  const tail = capped ? `${NET_NOTE} The list was cut short, so later launches may be missing.` : NET_NOTE;
  return { text: `${lead}\n${lines.join('\n')}\n${tail}`, wrap: true };
}

module.exports = { phase, countdown, statusWord, dur, inText, netText, dayKey, pick, lineOf, compose, MAX_LINES, NET_NOTE };
