// The view summary line (plan 22): one short caption for what the Explore view holds ("HEAVY AIR TRAFFIC OVER TEXAS"). Plain code decides what is true
// and what is allowed; the local model only picks words from a closed list, and anything it says that the check does not accept becomes the template.
// Spec: jarvis-desktop docs/superpowers/specs/2026-12-01-view-summary-design.md. Routes: docs/jarvis-core-view-summary-routes.md.
//
//   shortPlace(text) -> 'TEXAS' | '' (the place under the middle of the view, upper case, letters and spaces)
//   factsOf(view) -> Facts | null          view is describeView's result; null means "no line"
//   template(facts) -> string | null       the fallback and the model's ground truth (null: no form fits in 48 characters and 8 words)
//   promptOf(facts) -> { system, user, words, schema, fallback } | null
//   check(raw, facts) -> string | null     the model's answer held to the rules; null means "use the template"
//   summarize(facts, { model, signal, busy, limiter, timeoutMs }) -> Promise<{ line, source: 'model' | 'template' } | null>   never throws
//   createLimiter({ now }) -> { allow(), take() }          one model call per 8 s and 120 an hour
//   createSummaryService({ viewState, describe, model, wordsOn, busy, now, log }) -> { line(), wordsOn() }       what the bridge route calls
//
// Rules this file keeps:
//   - no number, coordinate, width or home position ever reaches the model: the prompt holds a place name (or HOME), SCALE, a level word and constants
//   - the model is never loaded, named or waited for: no `resident` answer of true means no call; a busy core, the spacing or the hourly cap means the template at once
//   - nothing here is put on the bus, in the journal, in a chat or in a log line: the log gets "model 412 ms" or "template", never the words
//   - no timers of its own except the 8 s deadline of one call
const { LAYER_WORDS } = require('./entity');

const MAX_CHARS = 48;
const MAX_WORDS = 8;
const WIDE_DEG = 12;
const MAX_SPAN_DEG = 90;
const MI_PER_DEG = 69;
const CALL_GAP_MS = 8000;
const CALLS_PER_HOUR = 120;
const FACTS_TTL_MS = 60000;
const DEADLINE_MS = 8000;
const HINTS = Object.freeze({ tier: 'fast', think: false, tools: false });
const SCHEMA = Object.freeze({ type: 'object', properties: { line: { type: 'string' } }, required: ['line'], additionalProperties: false });

const SYSTEM = 'You write one caption for a map view. Use 2 to 8 words, upper case, letters and spaces only, no numbers and no punctuation. '
  + 'Use only words from WORDS. Name the place exactly as PLACE says. Do not add anything the facts do not say. If you cannot, repeat DEFAULT.';

// the layers a fallback line may name, in this order (spec "The template", row 5)
const WATCH_ORDER = Object.freeze(['flights', 'ships', 'fires', 'quakes', 'storms', 'lightning', 'radar', 'smoke', 'air', 'wind', 'ocean', 'clouds', 'aurora']);
const CONNECTORS = Object.freeze(['OVER', 'IN', 'AROUND', 'NEAR', 'THE', 'OF', 'AND', 'WATCHING']);
const LEVEL_WORDS = Object.freeze({ heavy: ['HEAVY', 'BUSY', 'DENSE', 'CROWDED'], steady: ['STEADY', 'MODERATE'], light: ['LIGHT', 'QUIET', 'SPARSE'] });
const SUBJECT_WORDS = Object.freeze({
  flights: ['AIR', 'TRAFFIC', 'FLIGHTS', 'PLANES', 'AIRCRAFT', 'SKIES'],
  ships: ['SHIPPING', 'SHIPS', 'VESSELS', 'TRAFFIC'],
  quakes: ['RECENT', 'QUAKES', 'EARTHQUAKES', 'TREMORS'],
  fires: ['ACTIVE', 'WILDFIRES', 'FIRES', 'BLAZES'],
});
// per 100,000 square miles in the view's own circle, with a floor on the count: [density, count]. Starting values from one snapshot (spec "The facts"), not a calibration.
const BANDS = Object.freeze({ flights: { steady: [8, 5], heavy: [40, 30] }, ships: { steady: [20, 5], heavy: [100, 30] } });
const RANK = Object.freeze({ light: 1, steady: 2, heavy: 3 });

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const finite = v => typeof v === 'number' && Number.isFinite(v);
const wordsIn = s => (s ? s.split(' ') : []);

// ---- the place ----

function shortPlace(text) {
  if (typeof text !== 'string') return '';
  let s = text.split(',')[0].normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();
  s = s.replace(/['’]/g, '').replace(/[^A-Z0-9 ]/g, ' ').replace(/ +/g, ' ').trim();
  return s.replace(/^THE /, '').replace(/ OCEAN$/, '').trim();
}

// ---- the facts ----

function levelOf(layer, n, spanDeg) {
  if (!finite(n) || n < 1) return null;                                         // a zero can be a quiet sky or a sea outside coverage: no claim
  const r = spanDeg / 2 * MI_PER_DEG;
  const density = n / (Math.PI * r * r / 1e5);
  const b = BANDS[layer];
  if (density >= b.heavy[0] && n >= b.heavy[1]) return 'heavy';
  if (density >= b.steady[0] && n >= b.steady[1]) return 'steady';
  return 'light';
}

function factsOf(view) {
  if (!isObj(view) || view.mode !== 'explore') return null;                    // the home view, the solar system and the memory view are never summarised
  const span = view.spanDeg;
  if (!finite(span) || span <= 0 || span > MAX_SPAN_DEG) return null;          // a hemisphere is not described by its middle
  const nearHome = view.where === 'near-home';
  let place = null;
  if (!nearHome) {
    if (view.where !== 'place' || !['state', 'country', 'sea'].includes(view.placeKind)) return null;   // whole-degree coordinates are not a name
    place = shortPlace(view.place);
    if (!place) return null;
  }
  const on = Array.isArray(view.layersOn) ? view.layersOn : [];
  const watch = WATCH_ORDER.filter(id => on.includes(id) && Object.hasOwn(LAYER_WORDS, id)).slice(0, 2).map(id => LAYER_WORDS[id].toUpperCase());
  if (!watch.length) return null;                                              // nothing the view shows is speakable
  const counts = isObj(view.counts) ? view.counts : {};
  const stale = Array.isArray(view.staleLayers) ? view.staleLayers : [];
  const capped = Array.isArray(view.capped) ? view.capped : [];
  const usable = l => finite(counts[l]) && !stale.includes(l);                 // a stale count is left out, never worded (plan 25, R12)
  const some = l => usable(l) && (counts[l] >= 1 || capped.includes(l));
  const lv = { flights: usable('flights') ? levelOf('flights', counts.flights, span) : null, ships: usable('ships') ? levelOf('ships', counts.ships, span) : null };
  let subject = null, level = null;
  if (some('fires')) subject = 'fires';
  else if (some('quakes')) subject = 'quakes';
  else if (lv.flights && (!lv.ships || RANK[lv.flights] >= RANK[lv.ships])) { subject = 'flights'; level = lv.flights; }
  else if (lv.ships) { subject = 'ships'; level = lv.ships; }
  return { place, nearHome, wide: span > WIDE_DEG, subject, level, watch };
}

// ---- the template ----

const fits = line => line.length <= MAX_CHARS && wordsIn(line).length <= MAX_WORDS;

// the forms for these facts, fullest first: each is { concept, prep, line }. The first that fits is the template.
function forms(f) {
  const around = f.nearHome || f.wide;
  const T = f.nearHome ? 'HOME' : f.place;
  const make = (concept, over) => { const prep = around ? 'AROUND' : over ? 'OVER' : 'IN'; return { concept, prep, line: `${concept} ${prep} ${T}` }; };
  const L = f.level ? f.level.toUpperCase() : '';
  switch (f.subject) {
    case 'fires': return [make('ACTIVE WILDFIRES')];
    case 'quakes': return [make('RECENT QUAKES')];
    case 'flights': return [make(`${L} AIR TRAFFIC`, true), make('AIR TRAFFIC', true), make('TRAFFIC', true)];
    case 'ships': return [make(`${L} SHIPPING`), make('SHIPPING')];
    default: {
      const w = f.watch || [];
      return [w.length > 1 ? make(`WATCHING ${w[0]} AND ${w[1]}`) : null, make(`WATCHING ${w[0]}`)].filter(Boolean);
    }
  }
}

function pick(f) {
  if (!isObj(f) || !Array.isArray(f.watch) || !f.watch.length || (!f.nearHome && !f.place)) return null;
  return forms(f).find(x => fits(x.line)) || null;
}
const template = f => { const x = pick(f); return x ? x.line : null; };

// ---- the prompt ----

const uniq = a => [...new Set(a)];
// the words the model may use: connectors, the synonyms of the concepts that are in the facts, and the place. A concept that is not there brings none.
function wordsOf(f) {
  const out = [...CONNECTORS];
  if (f.level) out.push(...LEVEL_WORDS[f.level]);
  if (f.subject) out.push(...SUBJECT_WORDS[f.subject]);
  else for (const w of f.watch) out.push(...wordsIn(w));
  out.push(...(f.nearHome ? ['HOME'] : wordsIn(f.place)));
  return uniq(out);
}
// the words of the subject's concept (the level is not one): at least one has to be in the line
const subjectWordsOf = f => (f.subject ? SUBJECT_WORDS[f.subject] : f.watch.flatMap(wordsIn).filter(w => w !== 'THE'));

function promptOf(f) {
  const x = pick(f);
  if (!x) return null;
  const words = wordsOf(f);
  const user = [`PLACE: ${f.nearHome ? 'HOME' : f.place}`, `SCALE: ${f.wide ? 'WIDE' : 'NARROW'}`, `FACTS: ${x.concept}`, `WORDS: ${words.join(' ')}`, `DEFAULT: ${x.line}`].join('\n');
  return { system: SYSTEM, user, words, schema: SCHEMA, fallback: x.line };
}

// ---- the check ----

function check(raw, f) {
  if (typeof raw !== 'string' || raw.length > 200 || !isObj(f)) return null;
  const x = pick(f);
  if (!x) return null;
  let s = raw.trim().toUpperCase();
  s = s.replace(/^"(.*)"$/s, '$1').replace(/^'(.*)'$/s, '$1').trim().replace(/\.$/, '').trim().replace(/ +/g, ' ');
  if (!/^[A-Z ]+$/.test(s)) return null;                                       // letters and spaces: a digit, punctuation or a newline rejects
  const ws = wordsIn(s);
  if (ws.length < 2 || ws.length > MAX_WORDS || s.length > MAX_CHARS) return null;
  const allowed = new Set(wordsOf(f));
  if (!ws.every(w => allowed.has(w))) return null;
  const place = f.nearHome ? ['HOME'] : wordsIn(f.place);
  let at = -1;
  for (let i = 0; i + place.length <= ws.length && at < 0; i++) if (place.every((w, j) => ws[i + j] === w)) at = i;
  if (at < 0) return null;
  if (!f.nearHome && ws.includes('HOME') && !place.includes('HOME')) return null;
  const subject = subjectWordsOf(f);
  if (!ws.some((w, i) => subject.includes(w) && !(i >= at && i < at + place.length))) return null;   // OVER TEXAS alone has no subject
  const seen = new Map();
  for (const w of ws) { seen.set(w, (seen.get(w) || 0) + 1); if (seen.get(w) > 2) return null; }
  return s;
}

// ---- the call ----

// one model call per 8 s and 120 an hour, for any caller. allow() looks, take() spends.
function createLimiter({ now = Date.now, gapMs = CALL_GAP_MS, perHour = CALLS_PER_HOUR } = {}) {
  let last = -Infinity;
  let hour = [];
  const prune = t => { hour = hour.filter(at => t - at < 3600000); };
  return {
    allow() { const t = now(); prune(t); return t - last >= gapMs && hour.length < perHour; },
    take() { const t = now(); prune(t); if (t - last < gapMs || hour.length >= perHour) return false; last = t; hour.push(t); return true; },
  };
}

const abortError = () => Object.assign(new Error('aborted'), { name: 'AbortError' });

// the facts -> { line, source } | null (null: there is no line to say). The template is the answer to every trouble; nothing here throws.
async function summarize(facts, { model, signal, busy, limiter, timeoutMs = DEADLINE_MS, log = () => {}, now = Date.now } = {}) {
  const p = promptOf(facts);
  if (!p) return null;
  const fallback = { line: p.fallback, source: 'template' };
  try {
    if (!model || typeof model.constrain !== 'function' || typeof model.resident !== 'function') return fallback;
    if (signal && signal.aborted) return fallback;
    if (typeof busy === 'function' && busy()) return fallback;                 // a turn, the voice or the arbiter's slot: the model belongs to the user
    if (limiter && !limiter.allow()) return fallback;
    if (!(await model.resident(HINTS))) return fallback;                       // never loads a model, never names one
    if (signal && signal.aborted) return fallback;
    if (typeof busy === 'function' && busy()) return fallback;                 // a turn may have begun while resident() was asking
    if (limiter && !limiter.take()) return fallback;
    const t0 = now();
    const ac = new AbortController();
    const onAbort = () => ac.abort();
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    let timer;
    const deadline = new Promise((_, rej) => { timer = setTimeout(() => { ac.abort(); rej(abortError()); }, timeoutMs); });
    try {
      const out = await Promise.race([model.constrain({ messages: [{ role: 'system', content: p.system }, { role: 'user', content: p.user }], schema: p.schema, hints: { ...HINTS }, signal: ac.signal }), deadline]);
      const line = check(isObj(out) ? out.line : null, facts);
      if (line) { log(`globe summary: model ${Math.max(0, Math.round(now() - t0))} ms`); return { line, source: 'model' }; }
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    }
  } catch { /* an abort (yield, deadline), a throw or a hang: the template */ }
  log('globe summary: template');
  return fallback;
}

// ---- the service behind GET /ai/globe/summary ----

// viewState.current() -> state | null; describe(state) -> Promise<View> (describeView with the bridge client, no sleep: a sleeping feed is left out, not waited for);
// model() -> provider | null (the arbiter's background view); busy() -> boolean; wordsOn() -> boolean (cortex.wallpaperLabels).
function createSummaryService({ viewState, describe, model, wordsOn = () => true, busy = () => false, now = Date.now, log = () => {}, limiter = createLimiter({ now }), timeoutMs = DEADLINE_MS } = {}) {
  let entry = null;          // { key, at, facts, model: { line, source } | null }: the facts of the exact state for 60 s; the line only when the model made it
  let flight = null;         // { key, ac, promise }

  const keyOf = s => JSON.stringify([s.mode, s.center ? [s.center.lat, s.center.lon] : null, s.spanDeg, [...s.layers].sort()]);   // the selection is not part of the view

  async function build(state, key, ac) {
    let facts;
    if (entry && entry.key === key && now() - entry.at < FACTS_TTL_MS) {
      if (entry.model) return entry.model;
      facts = entry.facts;
    } else {
      facts = factsOf(await describe(state));
      entry = { key, at: now(), facts, model: null };
    }
    if (!facts) return null;
    const res = await summarize(facts, { model: model(), signal: ac.signal, busy, limiter, timeoutMs, log, now });
    if (res && res.source === 'model' && entry && entry.key === key && !ac.signal.aborted) entry.model = res;
    return res;
  }

  return {
    wordsOn: () => { try { return !!wordsOn(); } catch { return false; } },
    // → { line, source } | null (null: nothing to say). Rejects only when the facts could not be built at all.
    async line() {
      const state = viewState.current();
      if (!state) return null;
      const key = keyOf(state);
      if (flight && flight.key === key) return flight.promise;                 // the same view joins the call in flight
      if (flight) flight.ac.abort();                                           // a different view drops the older one
      const ac = new AbortController();
      const mine = { key, ac, promise: null };
      mine.promise = build(state, key, ac).finally(() => { if (flight === mine) flight = null; });
      flight = mine;
      return mine.promise;
    },
  };
}

module.exports = { shortPlace, factsOf, template, promptOf, check, summarize, createLimiter, createSummaryService, HINTS, SYSTEM, MAX_CHARS, MAX_WORDS };
