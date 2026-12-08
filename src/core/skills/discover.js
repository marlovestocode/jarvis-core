'use strict';
// Discovery + gating (ADR A-002, Task 3): decides whether a turn needs the intent interpreter at all, which capability
// cards it is shown, and how its answer is merged with the rule result. Interpretation only RECOMMENDS groups:
// risk:'confirm', taint, GUEST_TOOLS and the owner checks still decide what may run.
//   gate(...)            sync: { call, why } - the cheap check that keeps simple commands model-free
//   meaning(...)         async: [group id, score][] by each group's closest phrasing (label, examples, skills/<id> phrasings)
//   shortlist(...)       async: card ids most related to the text (meaning ranks when given, else embedding + lexical, lexical only without embed)
//   resolveSelection(...) async: { action, groups, source, ask?, decline?, intent?, decision }
const { createRanker } = require('./rank');
const { selectGroups, MAX_GROUPS } = require('./select');
const { interpret, BUDGET_MS } = require('./intent');
const { buildCard, groupSideEffects } = require('./capability');
const { clarify } = require('./clarify');
const { FACT } = require('../brain/router');
const { NOT_CLAIM } = require('../brain/guard');

const SHORTLIST = 8;          // a catalog this size or smaller is shown whole
const MULTI_MAX = 3;          // groups when the interpretation names several
const ACT_MIN = 0.6;          // below this a write/external group asks instead of acting
const EMBED_MS = 250;         // the embedding is a nicety: it never eats the interpreter's budget
// Meaning routing (2026-12-07): a group whose closest phrasing scores >= SURE and leads the next group by >= LEAD is picked
// without the model. Set on the owner's real turns: 0 wrong auto-picks on the 14 corrected turns, 2 of 277 on the rest.
const SURE = 0.75;
const LEAD = 0.04;
const QUERY_MAX = 400;
const RISKY = new Set(['write', 'external']);
const ASK_TEXT = 'Could you tell me a bit more about what you would like me to do?';
const QUOTED = /["“”]/;   // the request quotes someone: it may be about the words, not an order

const effectsCache = new WeakMap();
function effectsOf(catalog, id) {
  let m = effectsCache.get(catalog);
  if (!m) { m = new Map(catalog.groups.map(g => [g.id, groupSideEffects(g)])); effectsCache.set(catalog, m); }
  return m.get(id);
}

// Text that may not be an order: a question, discussion, hypothetical or quote (patterns borrowed from router, guard, clarify).
// A polite order ("can you pause the music?") is still an order: its '?' and question shape do not count.
const POLITE = /^(?:please\s+)?(?:(?:can|could|would|will)\s+you\b|please\b)/i;
// FACT's question-word head only: its unanchored read/article/section alternative (capture group 1) says nothing about intent
const asksFact = t => { const m = FACT.exec(t); return !!m && m[1] === undefined; };
function looksUnsure(text, lastGroups) {
  const t = String(text || '').trim();
  // polite head: the '?' is courtesy, but what follows can still be a question ("can you explain how to delete...")
  const rest = t.replace(POLITE, '').trim();
  const question = rest !== t ? asksFact(rest) : /\?\s*$/.test(t) || asksFact(t);
  return question || NOT_CLAIM.test(t) || QUOTED.test(t) || !!clarify(t, { lastGroups });
}

// Model only for the owner, with a constrain-capable provider, and only when the rule match is unsure or a
// high-confidence match would change something on text that may not be an order. High + read-only never calls.
function gate({ text, rule, catalog, provider, owner = false, lastGroups = [] }) {
  if (owner !== true) return { call: false, why: 'not owner' };
  if (!provider || typeof provider.constrain !== 'function') return { call: false, why: 'no provider' };
  const conf = rule?.confidence;
  if (conf === 'low' || conf === 'medium') return { call: true, why: `rule ${conf}` };
  const risky = (rule || []).some(id => id !== 'core' && RISKY.has(effectsOf(catalog, id)));
  if (risky && looksUnsure(text, lastGroups)) return { call: true, why: 'side effect on unsure text' };
  return { call: false, why: risky ? 'high, plain command' : 'high, read-only' };
}

// Lexical index over the cards (label, summary, examples, group hint), one per catalog.
const rankers = new WeakMap();
function cardRanker(catalog) {
  let r = rankers.get(catalog);
  if (!r) {
    r = createRanker(catalog.groups.filter(g => g.id !== 'core').map(g => {
      const c = buildCard(g, null);
      return { name: g.id, aliases: [c.label], hint: c.summary, description: g.hint || '', examples: c.examples };
    }));
    rankers.set(catalog, r);
  }
  return r;
}

const bankVecs = new WeakMap();   // embed fn -> WeakMap<catalog, Promise<{ ids, vecs }>>; a failed embed is retried next turn
const cosine = (a, b) => { let d = 0, x = 0, y = 0; for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; x += a[i] * a[i]; y += b[i] * b[i]; } return x && y ? d / Math.sqrt(x * y) : 0; };
const within = (p, ms) => { let t; return Promise.race([p, new Promise(res => { t = setTimeout(res, ms, null); })]).finally(() => clearTimeout(t)); };

// The phrasing bank: per group its card line (label: summary), its card examples and its `phrasings` (skills/<id>/index.js),
// one vector each. A group scores by its CLOSEST phrasing: one averaged card vector blurred a group that is asked for in many
// ways (owner's real turns, 2026-12-07: top-8 recall 87% -> 90%; the 14 corrected turns all in the top 8).
function bank(catalog) {
  return catalog.groups.filter(g => g.id !== 'core').flatMap(g => {
    const c = buildCard(g, null);
    return [[g.id, `${c.label}: ${c.summary}`], ...c.examples.map(e => [g.id, e]), ...(g.phrasings || []).map(e => [g.id, e])];
  });
}

// [id, closest-phrasing cosine][], best first; null when the embedding failed or missed `ms`.
async function meaning(text, catalog, embed, ms) {
  let byCat = bankVecs.get(embed);
  if (!byCat) { byCat = new WeakMap(); bankVecs.set(embed, byCat); }
  let vp = byCat.get(catalog);
  if (!vp) {
    const rows = bank(catalog);
    vp = Promise.resolve(embed(rows.map(r => r[1]), { role: 'doc' })).then(vecs => ({ ids: rows.map(r => r[0]), vecs }));
    byCat.set(catalog, vp);
    vp.catch(() => byCat.delete(catalog));
  }
  const got = await within(Promise.all([vp, Promise.resolve(embed([String(text).slice(0, QUERY_MAX)], { role: 'query' })).then(v => v[0])]).catch(() => null), ms);
  if (!got) return null;
  const [{ ids, vecs }, q] = got;
  const best = new Map();
  ids.forEach((id, i) => { const s = cosine(q, vecs[i]); if (!(best.get(id) >= s)) best.set(id, s); });
  return [...best].sort((a, b) => b[1] - a[1]);
}

// Card ids ranked by relevance, at most `k` plus `keep` (rule and last-turn groups always stay in).
// `ranked` (from meaning()) saves a second embedding when the caller already has one.
async function shortlist(text, catalog, { embed, keep = [], k = SHORTLIST, embedMs = EMBED_MS, ranked: pre } = {}) {
  const ids = catalog.groups.map(g => g.id).filter(id => id !== 'core');
  const lex = new Map(cardRanker(catalog).rank(text).map(r => [r.name, r.score]));
  const top = Math.max(0, ...lex.values()) || 1;
  let sem = null;
  if (typeof embed === 'function' && !pre) { try { const r = await meaning(text, catalog, embed, embedMs); sem = r && new Map(r); } catch { sem = null; } }
  // a turn that already has its meaning ranks is shortlisted by meaning alone (what was measured); otherwise lexical + meaning
  const score = pre ? (m => id => m.get(id) || 0)(new Map(pre)) : id => (lex.get(id) || 0) / top + (sem ? Math.max(0, sem.get(id) || 0) : 0);
  const ranked = ids.map((id, i) => ({ id, i, s: score(id) })).sort((a, b) => b.s - a.s || a.i - b.i).map(x => x.id);
  const out = ranked.slice(0, k);
  for (const id of keep) if (ids.includes(id) && !out.includes(id)) out.push(id);
  return out;
}

// The catalog as the interpreter sees it: only the shortlisted groups (core stays; interpret never offers it).
function view(catalog, ids) {
  const keep = new Set(['core', ...ids]);
  const groups = catalog.groups.filter(g => keep.has(g.id));
  return { ...catalog, groups, ids: groups.map(g => g.id), cardsNow: async () => (await catalog.cardsNow()).filter(c => keep.has(c.id)) };
}

// The ids still usable now, by the same rule as validateIntent: down groups out, unknown write/external out (fail closed).
async function usable(catalog, ids) {
  let cards = [];
  try { cards = typeof catalog.cardsNow === 'function' ? await catalog.cardsNow() : []; } catch { cards = null; }
  const byId = new Map((cards || []).map(c => [c.id, c]));
  return ids.filter(id => {
    const c = byId.get(id);
    const avail = cards === null ? null : c ? c.available : true;
    if (avail === false) return false;
    return !(avail === null && RISKY.has(c?.sideEffects || effectsOf(catalog, id)));
  });
}

const withConf =(arr, conf) => { Object.defineProperty(arr, 'confidence', { value: conf, enumerable: false }); return arr; };
const sameSet = (a, b) => a.length === b.length && a.every(x => b.includes(x));

// resolveSelection({ text, rule?, history?, lastGroups?, hint?, live?, memory?, catalog, provider?, embed?, owner?, budgetMs?, signal?, hints?, now? })
async function resolveSelection({ text, rule, history, lastGroups = [], hint, live, memory, catalog, provider, embed, owner = false, budgetMs = BUDGET_MS, signal, hints, now = Date.now } = {}) {
  const r = rule || selectGroups(text, { lastGroups }, catalog);
  const ruleGroups = [...r];
  const decision = { kind: null, confidence: null, reasoning: '', status: 'skipped', ms: 0, ruleGroups, finalGroups: ruleGroups, gated: true, why: '' };
  const asRule = extra => ({ action: 'act', groups: r, source: 'rule', ...extra, decision });
  const g = gate({ text, rule: r, catalog, provider, owner, lastGroups });
  decision.why = g.why;
  // a guest or unsure speaker never reaches the model, but still gets the fixed, model-free clarify answer the old path gave
  // (gate stays closed: the route payload stays plain)
  if (!g.call && owner !== true && r.confidence === 'low' && provider && typeof provider.constrain === 'function') {
    const hit = clarify(text, { lastGroups });
    if (hit) { decision.status = 'rule'; decision.why = `clarify ${hit.kind} (not owner)`; return hit.kind === 'ask' ? { action: 'ask', groups: r, source: 'rule', ask: hit.reply, decision } : { action: 'decline', groups: r, source: 'rule', decline: hit.reply, decision }; }
  }
  // Meaning check (owner with a model only): the turn is compared with every group's phrasings, one embedding capped at 250 ms.
  // It only RECOMMENDS groups, like the interpreter. A rule that meaning agrees with keeps today's path; a sure meaning pick on an
  // unsure rule acts without the model; a sure rule goes to the model only when a SURE meaning disputes it (an unsure meaning
  // must not add model calls to plain commands). A failed or slow embedding changes nothing.
  let ranked = null;
  let call = g.call;
  if (owner === true && provider && typeof provider.constrain === 'function' && typeof embed === 'function') {
    try { ranked = await meaning(text, catalog, embed, Math.min(EMBED_MS, budgetMs / 4)); } catch { ranked = null; }
  }
  if (ranked?.length) {
    const ruleOwn = r.confidence === 'low' ? [] : ruleGroups.filter(id => id !== 'core');
    const [top, s1] = ranked[0];
    const sure = s1 >= SURE && s1 - (ranked[1]?.[1] ?? 0) >= LEAD;
    decision.meaning = ranked.slice(0, 3).map(([id, s]) => ({ id, s: Math.round(s * 1000) / 1000 }));
    if (r.confidence === 'high') {
      if (sure && !ranked.slice(0, 2).some(([id]) => ruleOwn.includes(id))) { call = true; decision.why = `meaning disputes rule (${top})`; }
    } else if (sure && !(RISKY.has(effectsOf(catalog, top)) && looksUnsure(text, lastGroups))) {
      const ok = await within(usable(catalog, [top]), Math.max(1, budgetMs / 4));
      if (ok?.length) {
        // meaning's pick first; a medium rule's own picks stay loaded under the cap (meaning adds, it never drops a rule match)
        const picked = [...new Set([top, ...ruleOwn])].slice(0, MAX_GROUPS);
        const groups = withConf(['core', ...picked], 'medium');
        Object.assign(decision, { gated: false, status: 'meaning', why: `meaning ${top} ${s1.toFixed(2)}`, finalGroups: [...groups] });
        return { action: 'act', groups, source: sameSet(picked, ruleOwn) ? 'rule' : 'meaning', decision };
      }
    }
  }
  if (!call) return asRule();   // the simple-command path: no provider touch

  decision.gated = false;
  // the hand-written ask/decline rules answer an unmatched turn first, with no model call
  if (r.confidence === 'low') {
    const hit = clarify(text, { lastGroups });
    if (hit) { decision.status = 'rule'; decision.why = `clarify ${hit.kind}`; return hit.kind === 'ask' ? { action: 'ask', groups: r, source: 'rule', ask: hit.reply, decision } : { action: 'decline', groups: r, source: 'rule', decline: hit.reply, decision }; }
  }
  const t0 = now();
  const prev = lastGroups.filter(id => id !== 'core' && catalog.ids.includes(id));
  let cat = catalog;
  if (catalog.ids.length - 1 > SHORTLIST) {
    const ids = await shortlist(text, catalog, { embed, keep: [...ruleGroups.filter(id => id !== 'core'), ...prev], embedMs: Math.min(EMBED_MS, budgetMs / 4), ranked });
    cat = view(catalog, ids);
  }
  const intent = await interpret({ text, history, lastGroups, hint, live, memory, catalog: cat, provider, budgetMs: Math.max(1, budgetMs - (now() - t0)), signal, hints, now });
  Object.assign(decision, { kind: intent.kind, confidence: intent.confidence, reasoning: intent.reasoning, status: intent.status, ms: Math.max(0, now() - t0) });
  if (intent.status !== 'ok') return asRule({ intent });   // graceful fallback: the rule result, unchanged

  let picked = intent.groups.filter(id => catalog.ids.includes(id));
  // a continuation with no new area reuses the last ones, but never past an honest decline or a group that is down now
  // group statuses may be slow: they share the turn's budget, and running out keeps the rule result
  if (!picked.length && !intent.decline && ['followup', 'correction', 'modify'].includes(intent.kind)) {
    const ok = await within(usable(catalog, prev), Math.max(1, budgetMs - (now() - t0)));
    if (!ok) { decision.status = 'timeout'; return asRule({ intent }); }
    picked = ok;
  }
  if (!picked.length) {
    if (intent.decline) return { action: 'decline', groups: r, source: 'model', decline: intent.decline, intent, decision };
    if (intent.ask) return { action: 'ask', groups: r, source: 'model', ask: intent.ask, intent, decision };
    if (intent.kind === 'chat' && intent.confidence >= ACT_MIN) {
      const groups = withConf(['core', ...(catalog.ids.includes('knowledge') ? ['knowledge'] : [])], 'medium');
      decision.finalGroups = [...groups];
      return { action: 'act', groups, source: sameSet(groups, ruleGroups) ? 'rule' : 'model', intent, decision };
    }
    // the model named no area (and this is not confident chat): a rule pick that changes things asks rather than acts
    if (ruleGroups.some(id => id !== 'core' && RISKY.has(effectsOf(catalog, id)))) {
      return { action: 'ask', groups: r, source: 'rule', ask: intent.ask || ASK_TEXT, intent, decision };
    }
    return asRule({ intent });
  }
  // a sure (or the only) reading replaces the rule pick; an unsure one is added to the rule's own matches (model's pick first,
  // so the cap never cuts the group the ask below must see)
  const ruleOwn = r.confidence === 'low' ? [] : ruleGroups.filter(id => id !== 'core');
  const merged = intent.confidence >= ACT_MIN || !ruleOwn.length ? picked : [...new Set([...picked, ...ruleOwn])];
  const cap = picked.length > 1 ? MULTI_MAX : MAX_GROUPS;
  const final = merged.slice(0, cap);
  const groups = withConf(['core', ...final], 'medium');
  decision.finalGroups = [...groups];
  const source = sameSet(final, ruleOwn) ? 'rule' : final.some(id => ruleOwn.includes(id)) ? 'merged' : 'model';
  if (intent.confidence < ACT_MIN && final.some(id => RISKY.has(effectsOf(catalog, id)))) {
    return { action: 'ask', groups, source, ask: intent.ask || ASK_TEXT, intent, decision };
  }
  return { action: 'act', groups, source, intent, decision };
}

module.exports = { resolveSelection, gate, shortlist, meaning, looksUnsure, cosine, within, SHORTLIST, MULTI_MAX, ACT_MIN, SURE, LEAD };
