// Words every globe reader shares: how a refused bridge read is classed and worded, the stale-data clause, and the two text helpers for
// outside text. A leaf module (it requires only knowledge/age), so area.js, place.js and entity.js can all use it. Pure.
// Spec: jarvis-desktop docs/superpowers/specs/2026-12-01-entity-context-design.md §2 and §8; questions spec §5.3 and §5.4.
// tools/globe.js (globe_count, globe_list, globe_followup, globe_whats_this, globe_launches) uses these too: it has no copies of its own.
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

const FEED_OF = { flight: { label: 'flights feed', thing: 'plane', setup: 'no OpenSky login' }, ship: { label: 'ships feed', thing: 'ship', setup: 'no AIS key' },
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
    case 'gone': return f.thing ? `Could not find that ${f.thing} in the feed any more: it may have landed or left coverage.` : 'Could not look that up.';
    default: return 'Could not look that up.';
  }
}

module.exports = { cleanText, safeWords, titleCase, whyOf, staleClause, missingLine, MAX_TEXT };
