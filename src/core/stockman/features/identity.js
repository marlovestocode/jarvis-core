'use strict';
// Identity check for a deep-history series (audit B2, vault note 11): is the series the provider returned for a ticker the company the
// index lists called that ticker? A ticker can be reused by another security after the first company leaves (PARA is now "Parabolic
// Technologies", FB an ETF). Pure functions, no database. Used by bars.deepen and by the stored-series audit; applied ONLY to former
// members (a symbol in today's lists cannot be a reused ticker: the provider's current series for a current member is that company).
// Tuning rule: a too-lenient name match lets a wrong company in; a too-strict one only sends the symbol to recovery (rename map, then
// Alpaca history), which is why the matcher accepts on any of four signals and the measured refusals are reviewed by eye (CL-0144, CL-0145). Every signal ties the
// provider's name to the LISTED company's name; none looks at the ticker (a new owner of a reused ticker often has a name that fits it).
const { addDays } = require('./ny-time');

const COVERAGE_MARGIN_DAYS = 100;   // membership dates are quarterly snapshots: a company can trade a while after its last one
// words that carry no identity: legal forms and glue
const FILLER = new Set(['the', 'inc', 'incorporated', 'corp', 'corporation', 'company', 'companies', 'co', 'plc', 'ltd', 'limited', 'holdings',
  'group', 'class', 'and', 'of', 'nv', 'sa', 'ag', 'lp', 'trust']);
// words many companies share; they must not make two different companies look alike (checked against the live lists, CL-0144)
const GENERIC = new Set(['global', 'technologies', 'technology', 'international', 'financial', 'energy', 'resources', 'industries', 'systems',
  'services', 'brands', 'bank', 'american', 'national', 'first', 'united', 'new', 'health', 'healthcare', 'capital', 'partners', 'pharmaceuticals',
  'communications', 'networks', 'solutions', 'enterprises', 'etf', 'fund', 'shares']);

const words = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/['’`]/g, '').replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
const sig = w => w.length >= 3 || (w.length >= 2 && /\d/.test(w));   // "3m" counts, "d" and "r" do not

// does `providerName` plausibly name the same company as one of `listNames`? → { ok, rule }
function nameMatches(providerName, listNames) {
  const pw = words(providerName).filter(w => !FILLER.has(w));
  if (!pw.length) return { ok: false, rule: 'the provider gave no company name' };
  const names = (listNames || []).filter(n => String(n || '').trim());
  if (!names.length) return { ok: true, rule: 'no list name to compare' };
  const pSig = pw.filter(w => !GENERIC.has(w) && sig(w));
  for (const name of names) {
    const lw = words(name).filter(w => !FILLER.has(w));
    const lSig = lw.filter(w => !GENERIC.has(w) && sig(w));
    if (pSig.some(w => lSig.includes(w))) return { ok: true, rule: 'shared word' };
    if (pSig.some(p => lSig.some(l => (p.length >= 4 && l.startsWith(p)) || (l.length >= 4 && p.startsWith(l)))) ) return { ok: true, rule: 'word prefix' };
    const initials = ws => ws.map(w => w[0]).join('');
    const pi = initials(pw), li = initials(lw);
    // the initials of one name equal a word of the OTHER name ("International Business Machines" against "IBM"; "National Oilwell Varco" against
    // "NOV Inc."). Initials compared with the ticker prove nothing and are not used (review of CL-0144).
    if (pi.length >= 2 && lw.includes(pi)) return { ok: true, rule: 'initials' };
    if (li.length >= 2 && pw.includes(li)) return { ok: true, rule: 'initials' };
  }
  return { ok: false, rule: 'name' };
}

// identity: { current, names, firstMember, lastMember } (universe.identityOf) or null; series: { providerName, firstDay, lastDay }
// → { ok: true } or { ok: false, rule: 'name' | 'coverage' | ..., why }
function identityVerdict(identity, { providerName, firstDay, lastDay = null }) {
  if (!identity || identity.current) return { ok: true, rule: 'exempt' };
  if (firstDay && identity.lastMember && firstDay > addDays(identity.lastMember, COVERAGE_MARGIN_DAYS)) {
    return { ok: false, rule: 'coverage', why: `the series starts ${firstDay}, after the membership ended (${identity.lastMember}, plus ${COVERAGE_MARGIN_DAYS} days)` };
  }
  if (lastDay && identity.firstMember && lastDay < identity.firstMember) {
    return { ok: false, rule: 'coverage', why: `the series ends ${lastDay}, before the membership began (${identity.firstMember})` };
  }
  const n = nameMatches(providerName, identity.names);
  if (!n.ok) return { ok: false, rule: n.rule === 'name' ? 'name' : 'no provider name', why: n.rule === 'name' ? 'the provider name does not match the listed name' : n.rule };
  return { ok: true, rule: n.rule };
}

const refusalNote = (v, { providerName, identity }) =>
  `identity check failed: ${v.rule} (${v.why}); provider "${String(providerName || '').slice(0, 60)}", list "${(identity.names || []).join(' | ').slice(0, 100)}", membership ${identity.firstMember}..${identity.lastMember}`;

module.exports = { nameMatches, identityVerdict, refusalNote, COVERAGE_MARGIN_DAYS };
