// Words every globe reader shares: how a refused bridge read is classed and worded, how fresh a feed's answer is and the one clause that says so, and the two text
// helpers for outside text. A leaf module (it requires only knowledge/age), so area.js, place.js and entity.js can all use it. Pure: no clock, no timers (sleep and
// now are passed in).
// Spec: jarvis-desktop docs/superpowers/specs/2026-12-01-entity-context-design.md §2 and §8; questions spec §5.3 and §13 (feed freshness, plan 25).
// tools/globe.js (globe_count, globe_list, globe_followup, globe_whats_this, globe_launches, globe_track) and globe/query.js, entity.js and launches.js use these too: they
// have no threshold, clause text or age sum of their own, and a later reader of a feed adds one row to FRESH_MS (or an envelope case) here and passes ALL its envelopes to clause().
//
//   envelope(feed, body, opts?)  -> Envelope | null       { feed, label, ageMs, stale, failing, tooOld, answeredAt }; opts: { ageS, settled }
//   clause(envelopes)            -> '' | ' (...)'         at most one clause per answer, oldest first
//   aged(envelope, elapsedMs)    -> Envelope | null       the same envelope some time later (a kept list)
//   tooOldLine(envelope)         -> string                the plain refusal for a planes or ships feed past CEILING_MS
//   awaitFreshPoll({...})        -> Promise<boolean>      wake and wait: did the bridge's own data time move within WAKE_WAIT_MS
//   milOnlyLine(body)            -> string                OpenSky is not answering / not set up, so only military planes
// Ages are the bridge's own (body.age, mil.age, t - sources.<n>.at, t - at), never core's clock minus a bridge stamp.
const { describeAge } = require('../knowledge/age');

const MAX_TEXT = 80;

// outside text -> control characters turned to spaces, quotes and backticks removed, cut to n characters
const cleanText = (s, n = MAX_TEXT) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/["`]/g, '').replace(/\s+/g, ' ').trim().slice(0, n).trim();

// outside text -> only letters, digits, spaces and . ' & / - (anything else becomes a space, but zero-width and text-direction marks are removed outright), cut to n characters: for words that go into a spoken answer
const safeWords = (s, n = 40) => String(s == null ? '' : s).replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/[^A-Za-z0-9 .'&\/-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);

// all-caps names (SOUTHERN OCEAN, AMERICAN AIRLINES INC) -> Title Case; mixed case is left alone
const titleCase = s => (s === s.toUpperCase() ? s.toLowerCase().replace(/(^|\s)\S/g, c => c.toUpperCase()) : s);

// a refused local-bridge read ({ reason, status }) -> 'off' | 'not-running' | 'warming' | 'bad'
function whyOf(res) {
  const reason = res && res.reason, status = res && res.status;
  if (reason === 'online lookups are off') return 'off';
  if (reason === 'not running' || reason === 'not ours' || reason === 'unknown bridge') return 'not-running';
  if (reason === 'timed out' || status === 502 || status === 503) return 'warming';
  return 'bad';
}

// the clause a stale snapshot adds: describeAge without its `stale` argument ("7 min ago"), which would claim "could not refresh"
const staleClause = ageMs => (typeof ageMs === 'number' && Number.isFinite(ageMs) && ageMs >= 0 ? ` (this is from ${describeAge(ageMs)})` : ' (this may be out of date)');

// ---- freshness (plan 25, spec §13) ----

const num = v => typeof v === 'number' && Number.isFinite(v);
const known = v => num(v) && v >= 0;
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);

// stale when the bridge's age is over this, or unknown. The world feeds (quakes, fires, disasters, launches) use the bridge's own `stale` flag instead: core keeps no copy of their `every`.
// A reader of another feed (lightning 3 min, ...) adds its row here with its first tool. radio_play and radio_stop make no freshness claim: they say only what the page confirmed.
const FRESH_MS = Object.freeze({ flights: 5 * 60000, military: 4 * 60000, ships: 10 * 60000, transit: 2 * 60000 });   // transit: the bridge polls every 15 s and drops a vehicle silent for 5 min
const CEILING_MS = 30 * 60000;      // OpenSky planes and ships older than this are not counted, listed or described (the ships bridge drops a silent vessel at the same age)
const QUIET_MS = 5 * 60000;         // a world source the bridge flags stale (or whose last run failed) says so only when its data is at least this old
const WAKE_WAIT_MS = 3000;          // a paused bridge is not down: wait this long for its poll
const WAKE_POLL_MS = 500;

const LABELS = Object.freeze({ flights: 'the flights feed', military: 'the military list', ships: 'the ships feed', transit: 'the transit feed', quakes: 'the quake feed', fires: 'the fire feed', disasters: 'the disaster feed', launches: 'the launch list' });
const WORLD_KEY = Object.freeze({ quakes: 'quakes', fires: 'fires', disasters: 'gdacs' });

const make = (feed, ageMs, stale, o) => ({ feed, label: LABELS[feed], ageMs, stale, failing: false, tooOld: false, answeredAt: null, ...o });

// a feed's answer body -> how fresh it is; null when the body has no such feed. opts.ageS: one contact's own row age (seconds), added to the feed's. opts.settled: the read came after the wake wait
function envelope(feed, body, opts) {
  if (typeof feed !== 'string' || !Object.hasOwn(LABELS, feed) || !isObj(body)) return null;
  const o = isObj(opts) ? opts : {};
  if (feed === 'flights' || feed === 'ships') {
    const feedAge = known(body.age) ? body.age : null;
    const ageMs = feedAge === null ? null : feedAge + (known(o.ageS) ? o.ageS * 1000 : 0);
    const stale = ageMs === null || ageMs > FRESH_MS[feed];
    return make(feed, ageMs, stale, { failing: feed === 'ships' && stale && body.connected === false && o.settled === true, tooOld: ageMs !== null && ageMs > CEILING_MS,
      answeredAt: feedAge !== null && num(body.t) ? body.t + feedAge : null });
  }
  if (feed === 'transit') {
    // the transit bridge serves no feed age of its own: the age is the newest vehicle's report age (the rows' own ageS, as of the bridge's snapshot); the bridge's note that the
    // agency's own feed is old (state 'stale', reason 'old feed') makes it stale whatever the rows say. No rows: nothing to age.
    const rows = Array.isArray(body.vehicles) ? body.vehicles : [];
    let youngest = null;
    for (const r of rows) { const a = Array.isArray(r) ? r[6] : null; if (known(a) && (youngest === null || a < youngest)) youngest = a; }
    const ageMs = youngest === null ? null : youngest * 1000 + (known(o.ageS) ? o.ageS * 1000 : 0);
    const old = body.state === 'stale' && body.reason === 'old feed';
    return make(feed, ageMs, old || (ageMs !== null && ageMs > FRESH_MS.transit), {});
  }
  if (feed === 'military') {
    const mil = isObj(body.mil) ? body.mil : null;
    if (!mil) return null;
    const ageMs = known(mil.age) ? mil.age : null;
    return make(feed, ageMs, ageMs === null || ageMs > FRESH_MS.military, { answeredAt: ageMs !== null && num(mil.t) ? mil.t + ageMs : null });
  }
  if (feed === 'launches') {
    const diff = num(body.t) && num(body.at) ? body.t - body.at : null;
    const ageMs = known(diff) ? diff : null;
    const failing = isObj(body.source) && body.source.ok === false;
    const flagged = body.stale === true || failing;
    return make(feed, ageMs, flagged && (ageMs === null || ageMs >= QUIET_MS), { failing, answeredAt: num(body.t) ? body.t : null });
  }
  const s = isObj(body.sources) && Object.hasOwn(body.sources, WORLD_KEY[feed]) && isObj(body.sources[WORLD_KEY[feed]]) ? body.sources[WORLD_KEY[feed]] : null;
  if (!s) return null;
  const diff = num(s.at) && num(body.t) ? body.t - s.at : null;
  const ageMs = known(diff) ? diff : null;
  const failing = s.ok === false;
  return make(feed, ageMs, (s.stale === true || failing) && (ageMs === null || ageMs >= QUIET_MS), { failing, answeredAt: num(body.t) ? body.t : null });
}

// the same envelope `elapsedMs` later, as a kept list is judged when it is followed up (all of it core's own elapsed time). Planes and ships are judged again at the new age;
// the world's flag is the one the bridge gave when the list was read.
function aged(env, elapsedMs) {
  if (!isObj(env)) return null;
  const ageMs = known(env.ageMs) ? env.ageMs + (known(elapsedMs) ? elapsedMs : 0) : null;
  const stale = Object.hasOwn(FRESH_MS, env.feed) ? ageMs === null || ageMs > FRESH_MS[env.feed] : env.stale === true;
  return { ...env, ageMs, stale };
}

const labelOf = e => (Object.hasOwn(LABELS, e.feed) ? LABELS[e.feed] : 'that feed');
// one stale envelope as it reads alone ("this is from 7 min ago") and in a list ("the quake feed is from 7 h ago")
function alone(e) {
  if (e.failing) return known(e.ageMs) ? `${labelOf(e)} is not updating; this is from ${describeAge(e.ageMs)}` : `${labelOf(e)} is not updating`;
  if (e.feed === 'military') return known(e.ageMs) ? `${labelOf(e)} is from ${describeAge(e.ageMs)}` : `${labelOf(e)} may be out of date`;
  return staleClause(e.ageMs).slice(2, -1);
}
function inList(e) {
  if (e.failing) return known(e.ageMs) ? `${labelOf(e)} is not updating and is from ${describeAge(e.ageMs)}` : `${labelOf(e)} is not updating`;
  return known(e.ageMs) ? `${labelOf(e)} is from ${describeAge(e.ageMs)}` : `${labelOf(e)} may be out of date`;
}

// the clause an answer adds: '' when nothing is stale, else one parenthesis for all of it, the oldest feed first (an unknown age last). It never starts a sentence and never says "Could not".
function clause(envelopes) {
  const stale = (Array.isArray(envelopes) ? envelopes : []).filter(e => isObj(e) && e.stale === true);
  if (!stale.length) return '';
  if (stale.length === 1) return ` (${alone(stale[0])})`;
  const ordered = stale.map((e, i) => ({ e, i })).sort((a, b) => {
    const ka = known(a.e.ageMs), kb = known(b.e.ageMs);
    if (ka !== kb) return ka ? -1 : 1;
    return ka && a.e.ageMs !== b.e.ageMs ? b.e.ageMs - a.e.ageMs : a.i - b.i;
  }).map(x => inList(x.e));
  return ` (${ordered.length === 2 ? ordered.join(' and ') : `${ordered.slice(0, -1).join(', ')} and ${ordered[ordered.length - 1]}`})`;
}

// planes or ships past CEILING_MS: the refusal that is the whole answer (starts "Could not", so it is a soft failure; says the feed's age, nothing from its body)
function tooOldLine(env) {
  const ships = isObj(env) && env.feed === 'ships';
  const label = ships ? LABELS.ships : LABELS.flights;
  const span = isObj(env) && known(env.ageMs) ? describeAge(env.ageMs).replace(/ ago$/, '') : 'a long while';
  return `Could not answer: ${label} has not updated for ${span}, so it is too old to say ${ships ? 'where ships are' : 'what is in the air'} now. Say plainly that ${label} is out of date.`;
}

// the flights bridge serves only the military feed (no OpenSky login, or OpenSky is down): a plane question that is not about military planes gets this
function milOnlyLine(body) {
  const why = isObj(body) && body.configured === false ? 'OpenSky is not set up (no login)' : 'OpenSky is not answering';
  return `Could not answer: ${why}, so I can only see military planes right now. Ask about military planes.`;
}

// Wake and wait: a paused or asleep bridge is not down. Any read already woke it, so this waits for the bridge's own data time (health body, picked by `pick`) to move past `since` (the
// bridge's own instant of the read, same clock) for up to WAKE_WAIT_MS, asking `health(name)` every WAKE_POLL_MS. -> true when it moved; false when it did not, health refused, or the turn was cancelled.
async function awaitFreshPoll({ name, since, pick, health, sleep, now, signal } = {}) {
  if (typeof health !== 'function' || typeof sleep !== 'function' || typeof pick !== 'function' || !num(since)) return false;
  const clock = typeof now === 'function' ? now : () => 0;
  const start = clock();
  for (let i = 0; i <= WAKE_WAIT_MS / WAKE_POLL_MS; i++) {            // one more check than sleeps: a poll in the last 500 ms is seen and the last sleep is not wasted
    if (signal && signal.aborted) return false;
    try {
      const r = await health(name);
      if (!r || r.ok !== true || !isObj(r.body)) return false;
      const at = pick(r.body);
      if (num(at) && at > since) return true;
      if (clock() - start >= WAKE_WAIT_MS || i >= WAKE_WAIT_MS / WAKE_POLL_MS) return false;
      await sleep(WAKE_POLL_MS);
    } catch { return false; }
  }
  return false;
}

// the bridge field that moves when the bridge polls (its /health body), per layer, for the wake-and-wait
const WAKE_PICK = Object.freeze({
  flights: h => h.lastPoll, ships: h => h.lastMsg,
  quakes: h => h.sources?.quakes?.at, fires: h => h.sources?.fires?.at, disasters: h => h.sources?.gdacs?.at,
});

const FEED_OF = { transit: { label: 'transit feed', thing: null, setup: 'no transit.json' }, flight: { label: 'flights feed', thing: 'plane', setup: 'no OpenSky login' }, ship: { label: 'ships feed', thing: 'ship', setup: 'no AIS key' },
  point: { label: 'world feed', thing: null, setup: null }, launch: { label: 'launch list', thing: null, setup: null }, radio: { label: 'radio list', thing: null, setup: null } };

// a Missing { kind, why } -> the line the tool says (the questions spec's §5.3 wording). Always opens with "Could not", so it reads as a soft failure.
function missingLine(m) {
  const why = m && m.why;
  if (why === 'off') return 'Could not check: online lookups are off.';
  const f = m && Object.hasOwn(FEED_OF, m.kind) ? FEED_OF[m.kind] : null;
  if (!f) return 'Could not look that up.';
  switch (why) {
    case 'warming': return `Could not read the ${f.label} yet: it is still warming up. Say it is warming up and to try again in a minute; do not say there are none.`;
    case 'not-running': return `Could not read the ${f.label} (it is not running). Say plainly that you can't see the ${f.label} right now.`;
    case 'unconfigured': return f.setup ? `Could not read the ${f.label}: it is not set up (${f.setup}).` : `Could not read the ${f.label}: it is not set up.`;
    case 'bad': return `Could not read the ${f.label} (it answered badly).`;
    case 'old': return `Could not read the ${f.label}: it has not updated for a long while, so it is too old to use. Say plainly that the ${f.label} is out of date.`;
    case 'gone': return f.thing ? `Could not find that ${f.thing} in the feed any more: it may have landed or left coverage.` : 'Could not look that up.';
    default: return 'Could not look that up.';
  }
}

module.exports = { cleanText, safeWords, titleCase, whyOf, staleClause, missingLine, MAX_TEXT, envelope, clause, aged, tooOldLine, milOnlyLine, awaitFreshPoll, WAKE_PICK, FRESH_MS, CEILING_MS, QUIET_MS, WAKE_WAIT_MS };
