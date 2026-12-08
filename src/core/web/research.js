// web_research: the research for one question done in code, so the local model writes ONE answer from good evidence instead of
// spending a model round on every search and page (plan: "Jarvis web search plan", 2026-12-08, Phase 1).
//   intent → 1 to 3 query variants → DuckDuckGo through web.search (privacy check, limits, audit) → rank the results → read the
//   best pages in parallel under a deadline through web.open (only addresses a search returned) → passages → rank passages with
//   the local embedder (keyword overlap when it is missing or slow) → figures that independent sites share → an evidence pack.
// Everything here is page text from strangers: the tool stays untrusted and the pack is quoted source data, never instructions.
// Nothing from memory or settings is added to a query: variants are made from the question's own words only.

const STOP = new Set(('a an the and or but of to in on at for from by with about into over under is are was were be been being do does did ' +
  'have has had i me my we our you your he she it its they them their this that these those what which who whom whose when where why how ' +
  'can could should would will shall may might must not no yes so as if then than too very just also please tell show give find get ' +
  'search look up online web internet google jarvis hey ok okay some any all more most much many there here').split(' '));
const words = s => String(s || '').toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'.-]*/gu)?.map(w => w.replace(/[.'-]+$/, '')).filter(Boolean) || [];
const content = s => words(s).filter(w => w.length > 1 && !STOP.has(w));

// ---- understanding (no model call: voice has no time for one) ----
/** @type {Array<[string, RegExp]>} */
const INTENTS = [
  ['comparison', /\b(?:vs\.?|versus|compared? (?:to|with)|comparison|difference between|differences between|better than|which is better)\b/i],
  ['howto', /^\s*how (?:do|can|should|would) (?:i|you|we)\b|\bhow to\b|\bsteps to\b|\btutorial\b|\bstep by step\b/i],
  ['news', /\b(?:latest|news|today|tonight|yesterday|last night|this (?:week|morning)|breaking|right now|current(?:ly)?|recent(?:ly)?|just (?:announced|happened|released))\b/i],
  ['opinion', /\b(?:best|worst|reviews?|worth (?:it|learning|buying|the money)|should i|recommend(?:ed|ations?)?|opinions?|top \d+|pros and cons)\b/i],
  ['definition', /^\s*(?:define|definition of|meaning of|what does .{1,40} mean)\b/i],
];
const FRESH = /\b(?:price|prices|cost|costs|score|scores|stock|release date|schedule|standings|rates?)\b/i;

function intentOf(question) {
  const q = String(question || '');
  const hit = INTENTS.find(([, re]) => re.test(q));
  const intent = hit ? hit[0] : 'fact';
  return { intent, fresh: intent === 'news' || FRESH.test(q) };
}

// the question as a search: leading request words and trailing politeness off
function cleanQuestion(question) {
  let q = String(question || '').replace(/\s+/g, ' ').trim();
  q = q.replace(/^(?:hey |ok |okay )?(?:jarvis[,]? )?/i, '')
    .replace(/^(?:(?:can|could|would) you |please )*(?:(?:search|look|google|check|find)(?: up)?(?: the web| online| the internet)?(?: for| on| up)? |research |tell me |find out |look into )/i, '')
    .replace(/[?.!\s]+$/, '').replace(/\s+(?:please|for me|online|on the web)$/i, '').trim();
  return q || String(question || '').trim();
}

function comparisonSides(q) {
  const m = /^(?:what(?:'s| is| are) the )?differences? between (.+?) and (.+)$/i.exec(q) || /^(.+?)\s+(?:vs\.?|versus|compared? (?:to|with)|or)\s+(.+)$/i.exec(q);
  if (!m) return null;
  const a = m[1].replace(/^(?:is|which is better,?|should i (?:get|buy))\s+/i, '').trim(), b = m[2].replace(/\s*(?:better|which is better)$/i, '').trim();
  return a && b && a.length < 60 && b.length < 60 ? [a, b] : null;
}

// 1 to 3 searches, all made from the question's own words
function variantsFor(question, { intent }, mode) {
  const q = cleanQuestion(question);
  const out = [q];
  const keys = content(q);
  if (intent === 'comparison') {
    const sides = comparisonSides(q);
    if (sides) { out.push(`${sides[0]} vs ${sides[1]}`); if (mode !== 'voice') out.push(...sides.map(s => s + ' specs features')); }
  } else if (mode !== 'voice') {
    if (keys.length >= 2 && keys.join(' ') !== q.toLowerCase()) out.push(keys.join(' '));
    if (intent === 'howto' && keys.length) out.push(keys.join(' ') + ' guide');
  }
  const seen = new Set();
  const max = mode === 'voice' ? (intent === 'comparison' ? 2 : 1) : 3;
  return out.filter(v => { const k = v.toLowerCase(); if (v.length < 2 || seen.has(k)) return false; seen.add(k); return true; }).slice(0, max);
}

// ---- sites ----
const SECOND_LEVEL = new Set(['co', 'com', 'org', 'net', 'gov', 'ac', 'edu', 'ne', 'or', 'go']);
function siteOf(host) {
  const parts = String(host || '').toLowerCase().replace(/^www\./, '').split('.').filter(Boolean);
  if (parts.length <= 2) return parts.join('.');
  const n = parts.length;
  return parts[n - 1].length === 2 && SECOND_LEVEL.has(parts[n - 2]) ? parts.slice(-3).join('.') : parts.slice(-2).join('.');
}
const { isPreferred, isSkipped } = require('./sites');
const isReference = isPreferred;   // reference and primary sources (web/sites.js)

// ---- text ----
function passagesOf(text, { min = 60, max = 800 } = {}) {
  const out = [];
  let cur = '';
  const push = s => { const t = s.trim(); if (t.length >= min) out.push(t); };
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    if (line.length > max) {
      push(cur); cur = '';
      let buf = '';
      for (const s of line.split(/(?<=[.!?])\s+/)) { if (buf && buf.length + s.length + 1 > max) { push(buf); buf = ''; } buf += (buf ? ' ' : '') + s; }
      push(buf.slice(0, max));
      continue;
    }
    if (cur && cur.length + line.length + 1 > max) { push(cur); cur = ''; }
    cur += (cur ? '\n' : '') + line;
    if (cur.length >= max * 0.5) { push(cur); cur = ''; }
  }
  push(cur);
  return out;
}

const PAYWALL = /\b(?:subscribe to (?:continue|read)|subscribers only|for subscribers|already a subscriber|sign in to (?:continue|read)|create a free account to|start your free trial|this content is for members)\b/i;
const isPaywalled = text => String(text || '').length < 1500 && PAYWALL.test(String(text || ''));

const YEAR = /\b(?:1[5-9]\d\d|20\d\d)\b/g;
const FIGURE = /(?:[$€£]\s?\d[\d,]*(?:\.\d+)?(?:\s?(?:million|billion|trillion|k|m|bn))?|\b\d[\d,]*(?:\.\d+)?\s?(?:%|percent|km|kilometres|kilometers|miles|mi|m|metres|meters|feet|ft|kg|lbs?|pounds|mph|km\/h|°[cf]|degrees|million|billion|trillion|years|days|hours|minutes|gb|tb|mb|mah|w|kw|hp|inches|in|cm|mm)\b)/gi;
const normFigure = s => s.toLowerCase().replace(/,/g, '').replace(/\s+/g, ' ').replace(/\b(metres|meters)\b/, 'm').replace(/\b(kilometres|kilometers)\b/, 'km').replace(/\bpercent\b/, '%').replace(/\s(?=%)/, '').trim();
function figuresIn(text) {
  const s = String(text || '');
  return [...new Set([...(s.match(FIGURE) || []).map(normFigure), ...(s.match(YEAR) || [])])];
}

// how many independent sources back each figure among the picked passages (copies of one text count once: p.group)
function agreementOf(picked) {
  const by = new Map();
  for (const p of picked) for (const f of figuresIn(p.text)) {
    if (!by.has(f)) by.set(f, { value: f, groups: new Set(), refs: new Set() });
    by.get(f).groups.add(p.group || p.site); by.get(f).refs.add(p.n);
  }
  return [...by.values()].filter(x => x.groups.size >= 2).sort((a, b) => b.groups.size - a.groups.size).slice(0, 5)
    .map(x => ({ value: x.value, sites: x.groups.size, refs: [...x.refs].sort((a, b) => a - b) }));
}

// the kind of a figure, so only like is compared with like: "1937" with "1950", "1,280 m" with "1,180 m", never a year with a length
const unitOf = f => (/^(?:1[5-9]|20)\d\d$/.test(f) ? 'year' : /^[$€£]/.test(f) ? f[0] + (/\b(?:million|billion|trillion|bn|k|m)\b/.exec(f)?.[0] || '') : (/[a-z%°/]+$/.exec(f)?.[0] || ''));
const valueOf = f => Number(String(f).replace(/[^\d.]/g, '')) || 0;

// Sources that disagree: in sentences about the question (at least half its words), a figure kind where two independent sources give
// values that do not overlap, and no value of that kind is shared. Each side keeps the sources that said it.
function conflictsOf(picked, question) {
  const qw = new Set(content(question));
  const byUnit = new Map();
  for (const p of picked) {
    if (p.snippet) continue;
    for (const sentence of String(p.text).split(/(?<=[.!?])\s+|\n+/)) {
      if (!qw.size || overlap(qw, sentence) < 0.5) continue;
      for (const f of figuresIn(sentence)) {
        const u = unitOf(f);
        if (!u) continue;
        if (!byUnit.has(u)) byUnit.set(u, new Map());
        const vals = byUnit.get(u);
        if (!vals.has(f)) vals.set(f, { groups: new Set(), refs: new Set() });
        vals.get(f).groups.add(p.group || p.site); vals.get(f).refs.add(p.n);
      }
    }
  }
  const out = [];
  for (const [unit, vals] of byUnit) {
    const list = [...vals.entries()].map(([value, v]) => ({ value, groups: v.groups, refs: [...v.refs].sort((a, b) => a - b) }));
    if (list.length < 2 || list.some(x => x.groups.size >= 2)) continue;   // one value is shared: that is agreement, not a conflict
    const allGroups = new Set(list.flatMap(x => [...x.groups]));
    if (allGroups.size < 2) continue;   // one source giving several numbers is not a disagreement
    // figures far apart in size are usually different things (a year built vs a year renovated is still a real difference: keep years)
    const nums = list.map(x => valueOf(x.value)).filter(Boolean);
    if (unit !== 'year' && nums.length && Math.max(...nums) / Math.min(...nums) > 3) continue;
    out.push({ unit, values: list.slice(0, 3).map(x => ({ value: x.value, refs: x.refs })) });
  }
  return out.slice(0, 3);
}

// pages that are copies of one text (a wire story on several sites): same group, so they count as one source
function shingles(text) {
  const w = content(String(text).slice(0, 4000));
  const set = new Set();
  for (let i = 0; i + 5 <= w.length; i++) set.add(w.slice(i, i + 5).join(' '));
  return set;
}
function groupCopies(sources) {
  const read = sources.filter(s => s.read);
  const sh = read.map(s => shingles(s.text || ''));
  for (let i = 0; i < read.length; i++) {
    read[i].group ||= read[i].site;
    for (let j = i + 1; j < read.length; j++) {
      if (read[j].group || read[j].site === read[i].site) continue;
      const a = sh[i], b = sh[j];
      if (!a.size || !b.size) continue;
      let inter = 0;
      for (const x of a) if (b.has(x)) inter++;
      if (inter / Math.min(a.size, b.size) > 0.5) read[j].group = read[i].group;
    }
  }
  for (const s of sources) s.group ||= s.site;
}

// several meanings: a disambiguation result, or top results naming the same thing with different qualifiers ("Mercury (planet)", "Mercury (element)")
function ambiguityOf(ranked, question) {
  const top = ranked.slice(0, 8);
  const options = new Set();
  let disamb = false;
  const q = content(question);
  for (const r of top) {
    if (/\(disambiguation\)|\bmay refer to\b/i.test(`${r.title} ${r.snippet}`)) disamb = true;
    const m = /^(.{2,40}?)\s+\(([^)]{2,40})\)/.exec(r.title || '');
    // "(1648)", "(film, 2019)" or "(French)" is a date or a language, not a second meaning
    const qual = m?.[2]?.trim().toLowerCase();
    if (m && content(m[1]).some(w => q.includes(w)) && !/disambiguation|\d|^(?:english|french|german|spanish|italian|latin|book|video)$/i.test(qual)) options.add(qual);
  }
  if (options.size >= 2 || (disamb && options.size >= 1)) return { options: [...options].slice(0, 4) };
  if (disamb) return { options: [] };
  return null;
}

function confidenceOf({ sources, shared, conflicts = [] }) {
  const read = sources.filter(s => s.read && !s.paywalled);
  const groups = new Set(read.map(s => s.group || s.site));
  if (!read.length) return { level: 'low', why: 'only search snippets, no page could be read' };
  if (conflicts.length && !shared.length) return { level: 'low', why: `sources disagree (${conflicts.map(c => c.values.map(v => v.value).join(' vs ')).join('; ')})` };
  if (groups.size >= 2 && shared.length && !conflicts.length && read.some(s => isReference(s.host))) return { level: 'high', why: `${groups.size} independent sources read and they agree on figures, one is a reference or primary source` };
  if (groups.size >= 2) return { level: 'medium', why: `${groups.size} independent sources read${shared.length ? ', they share figures' : ', no shared figure found'}${conflicts.length ? ', but they differ on some figures' : ''}` };
  return { level: 'medium', why: read.length > 1 ? 'the pages read are copies of one source' : 'one source read' };
}

const cosine = (a, b) => { let s = 0; for (let i = 0; i < a.length && i < b.length; i++) s += a[i] * b[i]; return s; };   // embedder vectors are unit length
function overlap(qWords, text) {
  if (!qWords.size) return 0;
  const w = new Set(content(text));
  let n = 0;
  for (const x of qWords) if (w.has(x)) n++;
  return n / qWords.size;
}

const MODES = {
  voice: { pages: 3, enough: 2, perPageMs: 2500, batchMs: 3000, passages: 5, perSite: 2 },
  text: { pages: 5, enough: 3, perPageMs: 6000, batchMs: 6000, passages: 8, perSite: 3 },
  // asked for depth (text only): more pages, and one more round that searches for what is still unsure (verify)
  deep: { pages: 8, enough: 6, perPageMs: 7000, batchMs: 9000, passages: 10, perSite: 3, verify: { pages: 2, batchMs: 4000 } },
};
const TTL = { news: 15 * 60e3, fresh: 5 * 60e3, fact: 7 * 864e5, definition: 7 * 864e5, howto: 3 * 864e5, comparison: 864e5, opinion: 864e5 };
const SEARCH_REUSE_MS = 50 * 60e3;
const FAIL_MS = 10 * 60e3;   // web.open only accepts addresses a search returned in the last hour

/** @param {{ web: any, embed?: ((texts: string[], o?: object) => Promise<Float32Array[]>) | null, now?: () => number, sleep?: (ms: number) => Promise<any>, gapMs?: number, embedMs?: number }} opts */
function createResearch({ web, embed = null, now = Date.now, sleep = ms => new Promise(r => setTimeout(r, ms)), gapMs = 300, embedMs = 1500 }) {
  if (!web) throw new Error('web research needs the web service');
  const searchCache = new Map();   // intent|query → { at, results } (memory only: lost on restart, never written to disk)
  const pageCache = new Map();     // url → { at, page }
  const failed = new Map();        // url → time a read failed or timed out: skipped for 10 minutes instead of waited on again
  const trim = (m, max) => { while (m.size > max) m.delete(m.keys().next().value); };

  async function vectors(texts, role, signal) {
    if (!embed || !texts.length) return null;
    try {
      const sig = signal ? AbortSignal.any([signal, AbortSignal.timeout(embedMs)]) : AbortSignal.timeout(embedMs);
      const v = await Promise.race([embed(texts, { role, signal: sig }), new Promise((_, rej) => setTimeout(() => rej(new Error('embed slow')), embedMs).unref?.())]);
      return Array.isArray(v) && v.length === texts.length ? v : null;
    } catch { return null; }
  }

  async function searchAll(queries, ttl, signal, freshness = '') {
    const lists = [];
    let refused = null, failed = null;
    for (let i = 0; i < queries.length; i++) {
      if (signal?.aborted) break;
      const q = queries[i];
      const df = i === 0 ? freshness : '';   // the main search gets the date filter, the variants do not, so older background still comes in
      const key = q.toLowerCase() + (df ? '|' + df : '');
      const hit = searchCache.get(key);
      if (hit && now() - hit.at < Math.min(ttl, SEARCH_REUSE_MS)) { lists.push({ q, results: hit.results, cached: true }); continue; }
      if (i > 0 && gapMs) await sleep(gapMs + Math.floor(Math.random() * gapMs * 0.3));   // spaced, never a burst at the provider
      try {
        let results = await web.search(q, df ? { freshness: df } : undefined);
        if (df && !results.length && queries.length === 1) { await sleep(gapMs); results = await web.search(q); }   // nothing that recent: once without the filter
        searchCache.set(key, { at: now(), results }); trim(searchCache, 200);
        lists.push({ q, results });
      } catch (err) {
        if (err.code === 'REFUSED' && i === 0) refused = err;   // the question itself was refused (personal data, switched off): say why
        else failed ||= err;
        if (i === 0 && err.code === 'REFUSED') break;
        if (/human check|resting/i.test(err.message)) break;   // the provider asked us to slow down: no more variants
      }
    }
    if (refused) throw refused;
    if (!lists.length && failed) throw failed;
    return lists;
  }

  async function rankResults(question, lists, qVec, signal) {
    const merged = new Map();
    for (const { results } of lists) results.forEach((r, i) => {
      const k = r.url.replace(/#.*$/, '');
      const cur = merged.get(k);
      if (cur) { cur.hits++; cur.rank = Math.min(cur.rank, i); } else merged.set(k, { ...r, site: siteOf(r.host), rank: i, hits: 1 });
    });
    const all = [...merged.values()];
    const qWords = new Set(content(question));
    const vecs = qVec ? await vectors(all.map(r => `${r.title}. ${r.snippet}`), 'doc', signal) : null;
    for (let i = 0; i < all.length; i++) {
      const r = all[i];
      const sim = vecs ? cosine(qVec, vecs[i]) : overlap(qWords, `${r.title} ${r.snippet}`);
      r.score = sim + 0.25 / (1 + r.rank) + 0.05 * (r.hits - 1) + (isReference(r.host) ? 0.06 : 0);
    }
    return all.sort((a, b) => b.score - a.score);
  }

  // read pages in parallel; stop waiting once `enough` good pages are in, or at the deadline
  function readPages(list, m, ttl, signal) {
    return new Promise(resolve => {
      const out = list.map(r => ({ result: r, page: null, error: null }));
      let done = 0, good = 0, finished = false;
      const finish = () => { if (!finished) { finished = true; clearTimeout(timer); resolve(out); } };
      const timer = setTimeout(finish, m.batchMs);
      signal?.addEventListener?.('abort', finish, { once: true });
      if (!list.length) return finish();
      list.forEach((r, i) => {
        const cached = pageCache.get(r.url);
        const bad = failed.get(r.url);
        const p = bad !== undefined && now() - bad < FAIL_MS ? Promise.reject(new Error('this page failed a moment ago'))
          : cached && now() - cached.at < Math.min(ttl, 864e5) ? Promise.resolve(cached.page)
          : web.open(r.url, { timeoutMs: m.perPageMs }).then(page => { pageCache.set(r.url, { at: now(), page }); trim(pageCache, 60); return page; });
        p.then(page => { if (finished) return; out[i].page = page; if (String(page.text || '').length >= 400 && !page.paywalled && !isPaywalled(page.text)) good++; },
          err => { out[i].error = err?.message || String(err); if (bad === undefined || now() - bad >= FAIL_MS) { failed.set(r.url, now()); trim(failed, 200); } })
          .finally(() => { done++; if (done === list.length || good >= m.enough) finish(); });
      });
    });
  }

  // read the chosen results and turn them into numbered sources and candidate passages (numbering continues from `sources`)
  async function gather(pick, ranked, m, ttl, signal, sources, cands, extraSnippets) {
    const reads = await readPages(pick, m, ttl, signal);
    for (const { result: r, page, error } of reads) {
      const n = sources.length + 1;
      const paywalled = !!page && (!!page.paywalled || isPaywalled(page.text));
      const read = !!page && !paywalled && String(page.text || '').length >= 200;
      sources.push({ n, title: (page?.title || r.title || '').slice(0, 160), host: page?.host || r.host, site: r.site, url: page?.url || r.url, published: page?.published || '', read, paywalled, error: page ? null : error, snippet: r.snippet, text: read ? page.text : '' });
      if (read) for (const t of passagesOf(page.text)) cands.push({ n, site: r.site, title: page.title || r.title || '', text: t, snippet: false, lex: 0, score: 0 });
      else if (r.snippet) cands.push({ n, site: r.site, title: '', text: r.snippet, snippet: true, lex: 0, score: 0 });
    }
    // snippets of results not read still count as weak evidence
    for (const r of ranked.filter(x => !pick.includes(x) && !sources.some(s => s.url === x.url)).slice(0, extraSnippets)) {
      if (!r.snippet) continue;
      const n = sources.length + 1;
      sources.push({ n, title: r.title, host: r.host, site: r.site, url: r.url, published: '', read: false, paywalled: false, error: null, snippet: r.snippet, snippetOnly: true, text: '' });
      cands.push({ n, site: r.site, title: '', text: r.snippet, snippet: true, lex: 0, score: 0 });
    }
  }

  // passages: keyword prefilter to a batch the embedder can do quickly, then meaning; at most perSite per site
  async function pickPassages(q, qVec, cands, sources, m, signal) {
    const qWords = new Set(content(q));
    const groupOf = new Map(sources.map(s => [s.n, s.group || s.site]));
    // a passage is read with its page title: "330 metres" on a page titled "Eiffel Tower" is about the Eiffel Tower
    for (const c of cands) { c.lex = overlap(qWords, `${c.title || ''} ${c.text}`); c.group = groupOf.get(c.n) || c.site; }
    const pool = cands.slice().sort((a, b) => b.lex - a.lex).slice(0, 48);
    const pv = qVec ? await vectors(pool.map(c => c.text), 'doc', signal) : null;
    pool.forEach((c, i) => { c.score = (pv ? cosine(qVec, pv[i]) : 0) + 0.3 * c.lex - (c.snippet ? 0.05 : 0); });
    const perSite = new Map();
    const picked = [];
    for (const c of pool.sort((a, b) => b.score - a.score)) {
      if (picked.length >= m.passages) break;
      const k = perSite.get(c.site) || 0;
      if (k >= m.perSite) continue;
      perSite.set(c.site, k + 1); picked.push(c);
    }
    return picked.sort((a, b) => a.n - b.n);
  }

  // the best result of each site first, so the sources are independent; sites that need a login are never opened
  function choose(ranked, count, taken = new Set()) {
    const pick = [];
    for (const r of ranked) { if (pick.length >= count) break; if (!taken.has(r.site) && !isSkipped(r.host)) { taken.add(r.site); pick.push(r); } }
    return pick;
  }

  async function run(question, { mode = 'text', depth = 'normal', signal = undefined } = {}) {
    const t0 = now();
    const deep = depth === 'deep' && mode !== 'voice';   // voice has no time for a deep pass
    const m = deep ? MODES.deep : MODES[mode] || MODES.text;
    const q = String(question || '').replace(/\s+/g, ' ').trim();
    web.checkQuery(q);   // the same privacy rules as a plain search, before anything is made from it
    const understood = intentOf(q);
    const ttl = understood.fresh ? (understood.intent === 'news' ? TTL.news : TTL.fresh) : (TTL[understood.intent] || TTL.fact);
    const queries = variantsFor(q, understood, mode === 'voice' ? 'voice' : 'text');
    const freshness = understood.intent === 'news' ? (/\b(?:today|tonight|yesterday|right now|breaking|this morning|this week)\b/i.test(q) ? 'w' : 'm') : '';
    const timings = {};
    const qVecP = vectors([cleanQuestion(q)], 'query', signal).then(v => v?.[0] || null);
    const lists = await searchAll(queries, ttl, signal, freshness);
    timings.searchMs = now() - t0;
    const qVec = await qVecP;
    const ranked = await rankResults(q, lists, qVec, signal);
    timings.rankMs = now() - t0 - timings.searchMs;
    const ambiguous = ambiguityOf(ranked, q);

    const taken = new Set();
    const pick = choose(ranked, m.pages, taken);
    const t1 = now();
    const sources = [], cands = [];
    await gather(pick, ranked, m, ttl, signal, sources, cands, 4);
    timings.readMs = now() - t1;
    groupCopies(sources);
    const t2 = now();
    let picked = await pickPassages(q, qVec, cands, sources, m, signal);
    timings.passageMs = now() - t2;
    let shared = agreementOf(picked.filter(p => !p.snippet));
    let conflicts = conflictsOf(picked, q);
    let confidence = confidenceOf({ sources, shared, conflicts });

    // deep: one verify round when the answer is still unsure: a search aimed at what is disputed (or at the question's key words), new sites only
    let verified = null;
    if (deep && m.verify && confidence.level !== 'high' && !signal?.aborted) {
      const key = content(cleanQuestion(q)).join(' ');
      const vq = conflicts.length ? `${key} ${conflicts[0].values.map(v => v.value).join(' or ')}` : `${key} facts`;
      try {
        if (gapMs) await sleep(gapMs);
        const more = await searchAll([vq], ttl, signal);
        const moreRanked = await rankResults(q, more, qVec, signal);
        const vpick = choose(moreRanked, m.verify.pages, new Set(sources.map(s => s.site)));
        const before = sources.length;
        await gather(vpick, [], { ...m, batchMs: m.verify.batchMs, enough: m.verify.pages }, ttl, signal, sources, cands, 0);
        groupCopies(sources);
        picked = await pickPassages(q, qVec, cands, sources, m, signal);
        shared = agreementOf(picked.filter(p => !p.snippet));
        conflicts = conflictsOf(picked, q);
        confidence = confidenceOf({ sources, shared, conflicts });
        verified = { query: vq, newSources: sources.length - before };
      } catch (err) { verified = { query: vq, error: err.message }; }
    }
    timings.totalMs = now() - t0;
    for (const s of sources) delete s.text;   // page text stays in the page cache, not in the result
    return { question: q, mode, depth: deep ? 'deep' : 'normal', ...understood, freshness, queries, sources, passages: picked.map(p => ({ n: p.n, text: p.text, snippet: !!p.snippet })), shared, conflicts, ambiguous, confidence, verified, timings, embedded: !!qVec };
  }

  return { run, clear: () => { searchCache.clear(); pageCache.clear(); failed.clear(); } };
}

// ---- after the answer: does each [n] point at a passage that says something the sentence says? ----
// Used by the 'cite' draft rule (turn/policy.js through brain/guard.js) on text replies after web_research.
const MARKER = /\[(\d{1,2})\]/g;
// "...in 1937. [1]" cites the sentence before the marker: a sentence ends after its full stop AND the markers that follow it
const sentencesOf = line => line.split(/(?<=[.!?](?:\s*\[\d{1,2}\])*)\s+(?!\[\d)/).map(x => x.trim()).filter(Boolean);

function checkSentence(s, byN) {
  const refs = [...s.matchAll(MARKER)].map(x => Number(x[1]));
  if (!refs.length) return null;
  const claim = s.replace(MARKER, '');
  const cw = new Set(content(claim)), cf = figuresIn(claim);
  // the sentence is backed when ANY source it cites states it (a fact cited [1][3] may come from either); a cited number that does not exist is
  // always wrong
  const bad = [];
  let reason = null;
  for (const n of refs) {
    if (!byN.has(n)) { bad.push({ sentence: s, n, reason: 'no such source' }); continue; }
    const text = byN.get(n);
    const tf = figuresIn(text);
    const figureOk = !cf.length || cf.some(f => tf.includes(f));
    const wordsOk = overlap(cw, text) >= (cw.size <= 3 ? 0.34 : 0.15);
    if (figureOk && wordsOk) return bad;
    reason ||= !figureOk ? 'the figure is not in that source' : 'that source does not say this';
  }
  if (reason) bad.push({ sentence: s, n: refs.find(n => byN.has(n)), reason });
  return bad;
}

// research: { passages: [{ n, text }], sources?: [{ n }] }. A source with no passage exists but backs nothing.
function sourceTexts(research) {
  const byN = new Map();
  for (const s of research?.sources || []) if (!byN.has(s.n)) byN.set(s.n, s.title ? String(s.title) : '');
  for (const p of research?.passages || []) byN.set(p.n, (byN.get(p.n) || '') + '\n' + p.text);
  return byN;
}

// the reply's own list of sources ("Sources:" and the "[1] Site - title https://..." lines under it) is not a claim
const SOURCES_HEAD = /^\s*(?:#+\s*)?\**\s*(?:sources?|references?|links?)\s*:?\s*\**\s*:?\s*$/i;
const isSourceLine = line => /https?:\/\//i.test(line) && (/^\s*(?:[-*]\s*)?(?:\[\d{1,2}\]|\d{1,2}[.)])\s*/.test(line) || content(line.replace(/https?:\/\/\S+/g, '')).length <= 8);
function claimLines(answer) {
  const out = [];
  let inSources = false;
  for (const line of String(answer || '').split('\n')) {
    if (SOURCES_HEAD.test(line)) inSources = true;
    out.push({ line, claim: !inSources && !isSourceLine(line) });
  }
  return out;
}

function checkCitations(answer, research) {
  const byN = sourceTexts(research);
  const bad = [];
  let cited = 0;
  for (const { line, claim } of claimLines(answer)) if (claim) for (const s of sentencesOf(line)) {
    const b = checkSentence(s, byN);
    if (!b) continue;
    cited++;
    bad.push(...b);
  }
  return { ok: bad.length === 0, cited, bad };
}

// the answer with every sentence whose citation fails taken out, lines and list items kept; null when nothing would be left
function dropUnbacked(answer, research) {
  const byN = sourceTexts(research);
  let removed = 0;
  const lines = [];
  for (const { line, claim } of claimLines(answer)) {
    if (!line.trim() || !claim) { lines.push(line); continue; }
    const indent = /^\s*(?:[-*]\s+|\d+\.\s+)?/.exec(line)[0];
    const kept = sentencesOf(line.slice(indent.length)).filter(s => { const b = checkSentence(s, byN); if (b && b.length) { removed++; return false; } return true; });
    if (kept.length) lines.push(indent + kept.join(' '));
  }
  if (!removed) return String(answer || '');
  const text = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return /[\p{L}\p{N}]/u.test(text) ? text : null;
}

module.exports = { createResearch, checkCitations, dropUnbacked, conflictsOf, ambiguityOf, groupCopies, unitOf, intentOf, variantsFor, cleanQuestion, siteOf, passagesOf, figuresIn, agreementOf, isPaywalled, isReference, MODES };
