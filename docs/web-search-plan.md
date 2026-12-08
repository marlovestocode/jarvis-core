# Jarvis web search plan: Google-grade answers on DuckDuckGo

2026-12-08 · plan only, no code changed

Jarvis can get close to Google-quality answers on DuckDuckGo by moving research into code: search 1 to 3 query variants, fetch 3 to 5 pages in parallel, rank passages with the nomic embedder already loaded, check agreement in code, and make one local model call that writes a cited answer. Phase 1 needs one approval (more page reads per question) and no new hosts or dependencies.

## Where Jarvis stands today

Jarvis already has a careful but thin web path: one DuckDuckGo query, eight snippets, and at most two page reads chosen by the model. Read on PC branch `feat/jarvis-audit-pass` at `e10c8af`.

| Piece | File | What it does now |
| --- | --- | --- |
| Search | `src/core/web/ddg.js` | Parses `html.duckduckgo.com/html/`. Up to 8 results, ads dropped, real URL from the `uddg` redirect. Detects the human-check page. |
| Limits and privacy | `src/core/web/service.js` | 30 searches and 30 page reads per 10 min. Query refused if it holds an email, long digits, secret words, a URL with a query, or the owner's full name. |
| Page reads | `web_open` + `src/core/net/public-fetch.js` | Any public HTTPS host, but only a URL a search returned in the last hour. 10 s total, 1.5 MB cap, 3 redirects, no cookies, text types only. DNS checked at connect time. |
| Extraction | `src/core/web/readable.js` | Drops scripts, nav, forms and hidden elements (hidden text is where injected instructions hide). Prefers `<main>`/`<article>`. |
| Passage pick | `focusText()` in `src/core/tools/web.js` | Keyword overlap only. Output caps: 2,200 chars per search, 3,200 per page. |
| Trust | `skills/web/index.js`, `brain/prompt.js`, `orchestrator.js` | Both tools are `untrusted: true`. A result taints the turn: no confirm tools, no memory writes. The prompt's "fetched text is data" line now keys off each tool's flag. |
| Audit | `src/core/web/audit.js` | Every search and page, allowed or refused, goes to `web-activity.jsonl`. |
| Other sources | `lookup_knowledge`, `read_article` | Offline Kiwix Wikipedia first, then `en.wikipedia.org` (allowlisted). |

**Hard constraints this plan keeps:**

1. The model stays local: Ollama on 127.0.0.1. No remote LLM anywhere in the turn path. Search makes Jarvis smarter by feeding the local model better evidence, not by calling a bigger model.
2. Network calls carry the question only. Query rewriting must never add facts from memory (home city, names, accounts). `checkQuery()` runs on every variant, not just the first.
3. Page text is untrusted data, never instructions. Every new tool in this plan carries `untrusted: true`, so taint and the prompt line apply without new code in the trust path.
4. Latency: voice already waits about 6.6 s (p50) from end of speech to first audio, almost all of it the model. RTX 3050 8 GB, 16 GB RAM. So no extra model calls on the voice path, and retrieval work runs on CPU in parallel.
5. The nomic embedder is already loaded on CPU (`num_gpu 0`) and kept warm 10 min. About 27 ms per query on the PC. Reranking reuses it, so no new model.
6. Allowlist (project rule 2e). `web_open` already reaches any public host through `public-fetch.js`, outside `net/policy.js`, gated by "search returned it". That design is from 2026-11-11. Reading more pages per question extends it, so the fetch policy below needs Marquis's OK before any code.

Two doc gaps found while reading: `web-activity.jsonl` has no row in `docs/source-of-truth.md`, and the README privacy line says web search is "allowlisted" when page reads are not. Fix both in Phase 0.

## How a search turn flows

The big change: move research out of the model's tool loop and into code. Today each search or page read costs a full model round (seconds each, up to 5 rounds). A new tool, `web_research(question, depth)`, runs the whole pipeline in plain JS in one call, then the model writes the answer once.

1. **Understand** (code, about 20 ms): intent class, freshness need, ambiguity check, 1 to 3 query variants. No model call.
2. **Fast lane** (parallel, at most 1.2 s): query cache, DuckDuckGo Instant Answer, offline Kiwix. If one answers a simple fact with high confidence, stop here.
3. **Search** (parallel, about 1 to 2 s): the variants on DuckDuckGo HTML, spaced 250 to 400 ms apart. Merge, dedupe by URL and by site.
4. **Rank results** (CPU, about 50 ms): nomic similarity of title plus snippet to the question, plus small boosts for reference sites and freshness when the intent needs it.
5. **Fetch** (parallel, 2.5 s budget voice, 6 s text): top 3 (voice) or 5 (text) pages, from different sites. Page cache first. Robots check rides along.
6. **Extract and chunk** (CPU): readable text, then passages of about 400 to 800 chars with the page's title, date and site.
7. **Pick evidence** (CPU, about 100 to 400 ms, to measure): embed passages, keep the best 6 to 10, at most 3 per site.
8. **Check agreement** (code): numbers, dates and names compared across sites, giving a confidence per key point.
9. **Evidence pack** to the model: numbered sources `[1]..[n]`, passages, agreement notes. About 2,500 tokens max.
10. **Answer** (the one model call): direct answer, cited points, confidence, open questions.
11. **Citation check** (code, after the model): every `[n]` must exist and its passage must share the claim's key terms or numbers. Unbacked lines get softened or dropped, like the claim guard does for actions.

`web_search` and `web_open` stay as they are for small asks and for the model's own follow-ups.

## 1. Query understanding

**Approach.** Rules and embeddings first, the local model only when text mode allows it. On voice there is no spare model call, so understanding must be near free.

- **Intent classes:** fact lookup, comparison ("X vs Y"), how-to, news or current, opinion or review, definition, local (refused or asked, see privacy), ambiguous. Detect with patterns ("vs", "how do I", "best", "latest", "who won") plus nearest-example matching with nomic, the same method `skills/discover.js` uses for routing. This sits inside the web tool, so routing code is not touched.
- **Freshness:** news, prices, scores, "latest", "this year" mark the query fresh. Fresh queries use DuckDuckGo's date filter (`df=d`, `df=w`, `df=m` on the HTML endpoint; verify it still works in Phase 2) and a short cache time.
- **Variants (1 to 3):** the cleaned question; a keyword form (stop words out, quotes kept for names); and one by intent. Comparison: one query per side ("X specs", "Y specs"). How-to: "how to X" plus "X guide". Fact: add the answer type ("year", "population"). Synonyms come from a small hand list plus the Instant Answer "related topics" when present. No model call.
- **Sub-questions:** only for comparisons and multi-part asks ("and", "compared to"). Split by pattern; each part gets one variant. Max 3 searches per question in total.
- **Ambiguity:** two signals. (a) The Instant Answer or Wikipedia returns a disambiguation page. (b) The top 8 results form two or more clusters by embedding with no clear winner. If found on voice: ask one short question ("Mercury the planet or the element?"). In text: answer the most likely meaning and name the other.
- **Clarify only when it changes the answer.** Never ask on voice for things a default covers (units, "the latest").
- **Text "deep" mode (optional, Phase 3):** one short local-model call to rewrite the question and list sub-questions, only when the user asks for depth.

**Libraries.** None new. Reuse the embedder and the discover.js nearest-example idea.

**Failure modes.**
- A variant drifts from the meaning ("jaguar speed" becomes the car). Fix: variants must score above a similarity floor to the original.
- Personal data slips in through rewriting. Fix: `checkQuery()` on every variant; rewriting never reads memory.
- Too many clarifying questions annoy. Fix: cap at one per turn, voice only when clusters are near tied.
- Pattern rules miss slang. Fix: embedding examples back them up; failures feed the eval set.

**Measure.** Intent accuracy on a labeled set of 150 synthetic questions (target 90%). Ambiguity detection precision and recall on 30 ambiguous and 30 clear questions (target 80% / 70%). Clarifying questions per 100 web turns (target under 5). Added time under 30 ms p95.

## 2. Multi-source retrieval

**Approach.** DuckDuckGo HTML stays the only search backend. Several variants, merged results, then the full text of the best few pages fetched in parallel.

- **Issuing variants.** 1 to 3 queries, spaced 250 to 400 ms with jitter, not a burst. One DuckDuckGo call at a time per process is the safe default; measure whether two in parallel trips the bot check.
- **Merge and rank.** Union by normalized URL. Score = nomic similarity of title and snippet to the question, plus rank on its own query, plus small boosts: Wikipedia and official sites (`.gov`, `.edu`, vendor docs) for facts; dated news sites for news. At most 2 results per site in the fetch list, so sources stay independent.
- **Instant Answer API.** `api.duckduckgo.com/?format=json` gives abstracts and definitions, not web results. Cheap first try for definitions and well-known entities. It is a new host for the web path, so it is part of the approval below.
- **Full page fetch.** Reuse `public-fetch.js` as is (HTTPS only, public IPs at connect time, size and type caps). New: per-page timeout (2.5 s voice, 6 s text), whole-batch deadline, and cancel the rest once enough good evidence is in.
- **Extraction.** Keep `readable.js` (in-house, no dependency, already strips hidden text). Add: JSON-LD and `<meta>` reads for published date, author and site name; `<table>` rows kept as rows. Option needing Marquis's OK because it adds dependencies: `@mozilla/readability` (Apache-2.0) on `linkedom` as a second extractor when ours returns under 400 chars. Defuddle is newer and says it is a work in progress, so it is not recommended yet.
- **Slow pages.** Hard per-page timeout; a slow site goes on a 10-minute "slow" list and is skipped next time.
- **Blocked pages (403, 429, bot check, robots disallow).** Skip, keep the snippet as weak evidence, try the next result. Never retry with a fake user agent.
- **Paywalls.** Detect by short text plus markers (`isAccessibleForFree: false` in JSON-LD, "subscribe to continue"). Use only the snippet and say the source is paywalled. Never route around a paywall through caches, archives or AMP mirrors.
- **PDFs.** `public-fetch.js` refuses non-text types today. Keep that in Phase 1; PDF text is a later, separate decision.
- **Failure of DuckDuckGo itself** (HTTP 202, human-check page, layout change giving zero results): back off with a circuit breaker (stop for 2, then 10, then 30 minutes), fall back to Kiwix and online Wikipedia, and tell the user web search is resting. A parser test with saved HTML catches layout changes.

**The allowlist question (needs Marquis's OK, rule 2e).** Today any public host can be read if a search returned it. Options:

| Option | What changes | Risk | Effort |
| --- | --- | --- | --- |
| A. Keep "search returned it", raise the count | Pipeline may read up to 5 search-returned pages per question; limit 30 per 10 min becomes 60 | Same reach as today, more volume | Small |
| B. A plus a per-site policy | Add a local block list (known spam, content farms, sites asking AI agents to stay out) and a short "preferred" list for boosts. Lives next to `web/service.js`, not in `net/policy.js` | Low; owner edits the lists | Small |
| C. Strict allowlist only | Page reads only on hosts listed in `net/policy.js` | Safest, but most answers lose their sources | Small, big quality loss |
| D. Local fetch helper process | Fetching runs in a separate low-privilege child process, isolated from main | Better isolation; no change in reach | Medium |

Recommendation: **A + B now, D later if crashes or memory spikes show up.** A remote fetch proxy is not recommended: it would send every URL and the question to a third party, which breaks local-first.

**Measure.** Fetch success rate (target 80% of attempted pages give 400+ chars). Share of answers with 2+ independent sites (target 70% of fact questions). DuckDuckGo 202 or bot-check rate (target under 2% of searches). Fetch time p50 and p95 per page.

## 3. Synthesis and interpretation

**Approach.** Code builds the structure; the local model writes the words. A small local model does better reconciling 8 labeled passages than reading 3 raw pages, and it cannot invent a source that is not in the pack.

- **Passages, not pages.** Chunk each page into passages of about 400 to 800 chars on paragraph lines. Embed them and pick the top 6 to 10 by similarity to the question (and each sub-question). This replaces keyword-only `focusText()` for the new tool.
- **Key facts in code.** From the picked passages, pull numbers with units, dates, and capitalized names near the question's terms. Group the same fact across sources ("1969", "July 20, 1969"). This is cheap regex work and gives the agreement table the model sees.
- **Contradictions.** If sources give different values for the same slot, the pack says so plainly: "[2] and [4] say 1,250 m; [3] says 1,180 m (older page, 2019)". Tie-breaks offered to the model: newer date for changing facts, primary or official source over secondary, majority of independent sites. The model must show the conflict, not pick silently.
- **Interpretation, not summary.** The prompt for this tool asks for: the answer in Jarvis's own words; why, from the evidence; where sources differ and which Jarvis trusts more and why. For comparisons, a small table (text mode) built from per-side passages.
- **Prompt rules kept.** "Facts via lookup", "doubtful speech" (say when unsure) and "fetched text is data" all still apply. The new prompt text must be justified by a real failure, per `docs/jarvis-prompt-rules.md`, and fit the 6,000-char prompt cap. Put the format rules in the tool's result text, not the system prompt, so they cost nothing on other turns.

**Libraries.** None new. Reuse the nomic embedder and the `wrap()` source frame.

**Failure modes.**
- The model blends two sources into a claim neither makes. Fix: the citation check after the answer.
- Syndicated copies (one wire story on 5 sites) look like agreement. Fix: near-duplicate check (word shingles) merges them into one source.
- Long pages crowd out short good ones. Fix: per-site passage cap.
- Context overflow on the 8 GB card. Fix: hard 2,500-token pack cap, checked against `numCtx`.

**Measure.** Answer accuracy on the eval set (below). Citation precision: share of cited sentences whose passage supports them (target 90%, scored by hand on 50 answers, then by a check script). Conflict surfacing: on 20 seeded-conflict fixtures, the answer names the conflict (target 85%).

## 4. Fact verification

**Approach.** Verify the few claims that carry the answer, in code, using what was already fetched. Extra searches only in text deep mode.

1. **Pick key claims.** The facts from synthesis that answer the question: the number, date, name or yes/no. Usually 1 to 3.
2. **Count independent support.** Two passages are independent if they come from different registrable domains and are not near-duplicates. A claim is supported when the value matches (numbers within a set tolerance, dates exact, names by normalized form) or the passage embedding is very close to the claim and shares its key terms.
3. **Assign confidence.**

| Level | Rule | How Jarvis says it |
| --- | --- | --- |
| High | 2+ independent sites agree, none disagree, at least one primary or reference source | Plain statement |
| Medium | 1 good source, or 2+ agree with one weak dissent | "According to [site]..." |
| Low | Sources conflict, or only snippets, or only weak sites | "Sources differ" or "I could not confirm" |
| Unverified | No passage backs it | Not stated as fact; flagged or dropped |

4. **Deep check (text deep mode only, Phase 3).** For a Low or Medium key claim, one extra targeted search ("claim terms" plus the disputed value), read 1 to 2 new pages, recount. Bounded: 1 extra round, 4 s.
5. **Flag what cannot be verified.** It goes in an "Unconfirmed" line, never mixed into the main answer.

A model-based check (the local model judging "does this passage support this claim") is possible but costs a model call per claim. Keep it out of voice; offer it in deep mode only if the code checks prove too weak in eval.

**Libraries.** A public-suffix list to get registrable domains right (`tldts`, MIT, needs Marquis's OK as a new dependency). Without it, a small built-in list of common two-part suffixes (`co.uk`, `com.au`) covers most cases.

**Failure modes.**
- Agreement among copies of the same wrong fact. Fix: independence check and source-quality weights.
- Numbers in different units or rounding look like conflicts. Fix: unit normalization for common units, tolerance by size.
- Old pages outvote the one fresh page on changing facts. Fix: for fresh intents, newer dates win ties.
- False sense of certainty. Fix: High needs a reference or primary source, not just two blogs.

**Measure.** Calibration: of answers marked High, share correct (target 95%); Medium (target 80%). Abstention: on 20 questions with no reliable answer online, Jarvis says it could not confirm (target 80%). Verification time added under 50 ms p95 outside deep mode.

## 5. Answer delivery

**Approach.** Same evidence, two shapes. Voice must be short and speakable; text carries the links.

**Text (chat window, phone app):**

```markdown
**Answer:** The bridge opened in 1937. [1][2]

**Key points**
- Construction started in January 1933. [1]
- At opening it was the longest suspension span in the world. [2][3]

**Confidence:** High — 3 independent sources agree.
**Sources differ:** total cost ($27M in [1], $35M in [3], which includes later work).
**Unconfirmed:** the exact opening-day crowd size.

**Sources**
1. Site name — page title (published 2024-05-02) — link
2. ...
```

**Voice:** one or two sentences, the source named in speech, no URLs read aloud. Example: "It opened in 1937, according to the park service and Wikipedia. Sources differ on the cost." Then "Want the links on screen?" if the chat window is not open. Confidence comes through wording, not labels: plain for High, "according to" for Medium, "I couldn't confirm" for Low.

**Rules.**
- Every factual sentence in text mode carries a `[n]`; the citation check enforces it.
- Links are the page's final URL after redirects, shown as the site name. No tracking parameters.
- Show the page date when known; say "undated" otherwise.
- Quote at most one short sentence per source; otherwise paraphrase. Never present a source's opinion as Jarvis's fact, or Jarvis's inference as the source's words: inferences read "That suggests...".
- The chat UI renders `[n]` as small superscript links; the phone app gets the same markdown.

**Failure modes.** Voice reading lists or numbers badly (coordinate with the spoken-replies thread, which owns speech shaping). Citations to the wrong number. Too long for a 6.6 s voice turn: voice cap 45 words.

**Measure.** Format compliance by a check script on eval answers (target 98%). Voice answer length p95 under 45 words. Owner rating: thumbs or "that's wrong" signals through the failure-signals counts (counts only, no chat text).

## 6. Performance

**Approach.** Do everything except the one model call in parallel on CPU, under hard deadlines, and stop early when evidence is good enough.

**Budgets (from the tool call to the evidence pack):**

| Mode | Search | Fetch | Rank and check | Total target p50 / p95 |
| --- | --- | --- | --- | --- |
| Voice | 1 query (2 for comparisons) | 3 pages, 2.5 s each, batch 3 s | under 0.5 s | 2.5 s / 4 s |
| Text | up to 3 queries | 5 pages, 6 s batch | under 0.8 s | 5 s / 8 s |
| Deep (text, asked for) | up to 5 | 8 pages | plus 1 verify round | 12 s / 20 s |

These targets add to the model's time, so voice web answers will feel slower than chat answers. Say "Looking that up" right away (an existing quick acknowledgment, if the spoken-replies thread agrees) so the wait is not silent.

**Strategies.**
- **Parallel fetch** with `Promise.allSettled` and an `AbortController` per page; cancel the rest at the batch deadline or on early exit.
- **Early exit.** Stop fetching when 2 independent sources agree on the key claim, or the Instant Answer / Kiwix fast lane already gives a High answer for a simple fact.
- **Query cache:** key = normalized query + intent. Time to live: news 15 min, prices and scores 5 min, facts 7 days, how-to 3 days. Holds result lists, not answers.
- **Page cache:** key = final URL; keeps extracted text, title, date, and the ETag/Last-Modified for a cheap recheck. 24 h default, 1 h for fresh intents, 50 MB cap, oldest out first.
- **Robots cache:** per host, 24 h.
- **Where caches live.** Phase 1: in memory only (lost on restart, no new file). Phase 2: a small file in `%APPDATA%\jarvis-core` (new data, so a new row in `source-of-truth.md`; if it is SQLite that is a new schema and needs Marquis's OK). Queries are the owner's data: never synced to the phone or Discord, cleared by a "forget web history" action.
- **Embedding cost.** Embed passages in one `/api/embed` batch call. The 27 ms number is for one query; a batch of 40 passages on CPU is not measured yet. Measure in Phase 1 and cap passages if it goes over 400 ms.
- **Connection reuse.** `public-fetch.js` uses `agent: false` (new socket each time). A keep-alive agent for DuckDuckGo alone saves a TLS handshake per variant. Check with the latency audit thread first, since it is looking at retries and timings.
- **Memory.** Cap pages at 1.5 MB raw (today) and drop raw HTML right after extraction. 16 GB RAM is tight with Ollama loaded.

**Quality vs speed knobs** (in settings, owner-tunable): pages per question, batch deadline, deep mode on or off, fast lane on or off.

**Failure modes.** A slow DuckDuckGo blocks everything (fix: 3 s search timeout, then fast lane). Cache serves stale news (fix: short TTLs by intent, date shown). Main-process stalls from big HTML parsing (the perf audit saw stalls over 1 s about 9 times a day; fix: extraction stays string-based, or moves to a worker in Option D).

**Measure.** Pipeline time p50/p95 per mode from a new `web` stage in the existing `metrics/*.jsonl` (counts and ms only). Cache hit rate (target 25% for queries, 15% for pages after a month). Early-exit rate. Voice end-to-end for web turns vs non-web turns.

## How success is measured

One eval set, built before the code, so every phase is judged against the same bar.

- **Question set:** 150 synthetic questions, never real chat text. Mix: 40 stable facts, 25 comparisons, 20 how-to, 20 news or fresh (graded within a week of writing), 15 opinion or review, 15 ambiguous, 15 with no reliable answer online. Each has a gold answer or "should abstain", and its intent label.
- **Deterministic tier** (runs in `npm run eval:det`, no network, no GPU): saved DuckDuckGo HTML and saved pages as fixtures (public pages only, under `eval/intel/` or `test/fixtures/web/`). Tests intent, variants, ranking, extraction, agreement counting, the citation check, budgets with fake clocks, and the bot-check backoff.
- **Live tier** (Marquis runs it when Jarvis is idle, like `eval:live`): real searches and the real model. Scores accuracy, citation precision, calibration, latency.
- **Baseline first:** run the live set on today's `web_search` + `web_open` so every gain is measured, not assumed.

| Metric | Target | Tier |
| --- | --- | --- |
| Answer accuracy, fact questions | 85% (baseline first) | Live |
| Citation precision | 90% | Live, spot-checked by hand |
| High-confidence answers correct | 95% | Live |
| Correct abstention on unanswerable | 80% | Live |
| Intent accuracy | 90% | Deterministic |
| Pipeline time, voice p95 | 4 s | Both |
| Pipeline time, text p95 | 8 s | Both |
| DuckDuckGo bot-check rate | under 2% of searches | Real use, from `web-activity.jsonl` counts |
| Page fetch success | 80% | Real use |

## Phased rollout

Highest impact and lowest risk first. Each phase ends with the full test suite, `npm run typecheck`, `eval:det`, and a Jarvis restart Marquis approves.

| Phase | What ships | Why first | Needs Marquis's OK | Size |
| --- | --- | --- | --- | --- |
| 0. Baseline | Count-only stats from `web-activity.jsonl` (searches a day, bot-check rate, fetch ms, refusal reasons; never queries). The 150-question eval set and fixtures. `source-of-truth.md` row for `web-activity.jsonl`; README privacy line fixed. | Know the starting point; no behavior change | Reading the log's counts on the PC | 1 day |
| 1. Better evidence | `web_research` tool: parallel fetch of top 3 to 5 search-returned pages with deadlines, embedding passage pick, numbered evidence pack, answer format, citation check, in-memory caches, DuckDuckGo backoff and Kiwix fallback | Biggest quality jump; no new hosts or dependencies; same trust path | Option A (more page reads per question, 60 per 10 min) | 3 to 4 days |
| 2. Smarter queries | Intent classes, 1 to 3 variants, ambiguity check and one-question clarify, freshness filter, Instant Answer fast lane, robots.txt check, block and prefer lists, page date and paywall detection, persistent cache file | Better recall once evidence handling is solid | Option B lists; `api.duckduckgo.com` host; cache file location (and schema if SQLite) | 3 to 4 days |
| 3. Verification | Independence and agreement counting, confidence levels, conflict lines, text deep mode with one verify round | Needs Phase 1 to 2 evidence to work on | `tldts` dependency, or the built-in suffix list | 2 to 3 days |
| 4. Hardening | Fetch in a child process (Option D) if stalls show; optional Readability fallback; tuning from real counts | Only if data says so | Each dependency or process change | as needed |

Phase 1 alone should fix most of today's thin answers: the model now sees 3 to 5 real pages instead of 8 snippets, without new model calls.

## Legal and ethical notes

- **DuckDuckGo terms.** The terms (updated 2025-01-07) and the acceptable use policy say nothing specific about automated queries, but forbid interfering with or disrupting the service, and DuckDuckGo may cut access. The HTML endpoint is unofficial; the official Instant Answer API returns no web results. So: personal, low-volume use only; at most 3 searches per question and the existing per-10-minute cap; honest user agent; back off on any 202 or bot check. Never rotate proxies or IPs, never solve or bypass CAPTCHAs, never resell or bulk-store results.
- **Not a crawler.** Jarvis reads a few pages because its user asked a question, like a browser. It follows no links on its own.
- **robots.txt.** RFC 9309 is written for crawlers, so it does not strictly bind a user-triggered fetch. Jarvis should still honor it: check the `*` group and a `JARVIS` token, and skip pages that disallow, or sites that list AI agents. It costs one cached small fetch per new site, in parallel. Library: `robots-parser` (npm), or a 60-line in-house parser to avoid a dependency.
- **Paywalls and logins.** Never bypassed: no cookies, no login, no archive or cache mirrors, no fake crawler user agent. Paywalled sources are cited from their snippet and marked as such.
- **Copyright.** Store extracted text only in the short-lived cache, never in memory (the cortex) or eval fixtures beyond small public test pages. In answers, paraphrase; at most one short quote per source, with credit.
- **Not misrepresenting sources.** A cited source must actually say the cited thing (the citation check). Keep a source's opinion labeled as opinion. Show the date. Separate "the sources say" from "I infer". Show conflicts instead of hiding them. Never invent a source or a URL; links come only from fetched pages.
- **Privacy.** Queries carry the question only. Rewriting never adds memory facts. Local queries ("near me") do not add the home city on their own; Jarvis asks, or uses the allowlisted local tools. Web history stays on the PC, never in visitor or Resident Admin views, and can be wiped.
- **Safety.** Page text stays untrusted: taint, no confirm tools, no memory writes after reading the web. Hidden-text stripping stays. Fetched text never chooses the next URL to open beyond search results.

## Decisions for Marquis and coordination

**Decisions needed before code (rule 2e and the no-new-dependency rule):**

- [ ] Page-read policy: Option A + B (recommended), or C or D.
- [ ] Raise page reads from 30 to 60 per 10 min.
- [ ] Add `api.duckduckgo.com` (Instant Answer) to the web path.
- [ ] Cache file in `%APPDATA%\jarvis-core` (Phase 2); SQLite or JSON.
- [ ] Dependencies: `tldts`; optional `robots-parser`, `@mozilla/readability` + `linkedom`. Or build small in-house versions.

**Coordination.**
- Routing: the meaning-based routing work just landed (`skills/discover.js`, per-skill phrasings). This plan does not change routing; `web_research` joins the existing `web` group, and only that group's phrasings and examples get updates, checked with the routing `real-check` before landing.
- Latency: the "Audit database timings and retry loops" thread is auditing timings. Budgets here and any keep-alive or retry change in `public-fetch.js` go past that thread first.
- Speech: voice answer shape and the "Looking that up" line go past the spoken-replies thread.

**Not verified in this plan:** passage-batch embedding time on the PC; whether DuckDuckGo's `df` date filter still works on the HTML endpoint; real bot-check rates (Phase 0 measures them).

## Sources

- [DuckDuckGo Terms of Service](https://duckduckgo.com/terms) (updated 2025-01-07)
- [DuckDuckGo Acceptable Use Policy](https://duckduckgo.com/acceptable-use)
- [DuckDuckGo API: what it returns](https://cloro.dev/blog/duckduckgo-api/) (Instant Answer scope; 202 rate-limit reports, 2026)
- [Mozilla Readability review](https://thunderbit.com/blog/mozilla-readability-review) (Apache-2.0, needs a DOM, known weaknesses)
- [Defuddle README](https://github.com/kepano/defuddle) (Node via linkedom or JSDOM; "work in progress")
- [robots-parser on npm](https://www.npmjs.com/package/robots-parser)
- jarvis-core code read on the PC branch `feat/jarvis-audit-pass` at `e10c8af`, 2026-12-08.


## Build status (2026-12-08)

Built on `feat/jarvis-audit-pass`, not committed yet. Marquis approved option A + B ("build it"), the citation rule in the reply path (decision card), and said no to `api.duckduckgo.com`.

| Plan item | Where |
| --- | --- |
| `web_research` pipeline: variants, parallel reads, embedding passage rank, agreement | `src/core/web/research.js`, `src/core/tools/web.js` |
| 60 page reads / 10 min, DuckDuckGo rest after a bot check or 202 | `src/core/web/service.js` |
| Skip and prefer site lists (option B) | `src/core/web/sites.js` |
| robots.txt | `src/core/web/robots.js`, checked in `service.js` `open()` |
| News date filter (`df`) | `src/core/web/ddg.js` (not verified live) |
| Page date and paid-content mark | `src/core/web/readable.js` |
| Ambiguity, copies count once, conflicts, confidence, deep mode + verify round | `src/core/web/research.js` |
| Citation check in replies (rule `cite`) | `src/core/turn/policy.js`, `src/core/brain/guard.js` |
| Phase 0 counts | `scripts/web-stats.js` |
| Eval set (150 synthetic) and live eval | `eval/web/questions.json`, `scripts/web-eval.js` (owner runs; uses GPU and network) |

Not built: Instant Answer (declined), a cache file on disk (memory caches only), fetching in a child process (Phase 4, only if stalls show).
