# PHASE 1: Intelligence evaluation audit (document only, no code changes)

Branch `feat/jarvis-audit-pass` at `7a6ce08` (2026-11-23), audited 2026-11-28. Every claim below was read from the code or measured on this machine. Anything I did not trace or run is marked **unverified**.

Severity: **critical** = the capability cannot be measured as specified, or the measurement can be wrong in a way that hides real failures. **major** = the measurement exists but is biased, partial or not reproducible. **minor** = a weakness worth fixing while building.

**Baseline measured:** `npm test` gives **2585 tests: 2583 pass, 0 fail, 2 TODO** (the TODOs are turn supersession, G5/G6 in `test/reply-gate.test.js`), in 22.5 s. The stubbed catalog (`loadGroups(toolDeps())`) has **23 skill groups and 122 tools**: 55 reads and 67 writes by `toolContract`, 12 with `risk: 'confirm'`, and only 6 with a `verify` contract. The financial skill group is counted but out of scope (assumption A6).

---

## 1. Current architecture

### 1.1 Orchestration loop (`src/core/orchestrator.js`, 844 lines)

One turn is one `send(sessionId, text, { source, speaker })`. A second `send` while a turn runs throws `BUSY`, so only one turn runs per process at a time.

| Stage | Where | What it decides |
|---|---|---|
| Speaker gate | `speakerOf` | `owner` / `unsure` / `guest` / `remote`; a non-owner turn is tainted from the start |
| Pending-question merge | `pendingAsk` | an answer of 6 words or fewer is read together with JARVIS's own last question |
| Follow-up resolution | `livestate/followup.js` | "again", "undo that", "continue" |
| Fast path (owner only) | `fastPath` chain in `main.js` | confirm → memory → lyrics → tasks → media → clarify → instant → live-instant; no model call |
| Route plan | `brain/plan.js` over `brain/router.js` (regex) and `skills/select.js` | tier, think, tools on/off, steps, skill groups (at most 2), confidence |
| Intent gate | `skills/discover.js resolveSelection` | one constrained model call on unsure or risky matches: act / ask / decline |
| Tool discovery | `skills/toolindex.js` | narrows the offered tools (lexical, or hybrid with embeddings) |
| Rounds | `streamRound` → `providers/ollama.js` | up to `budgetFor()` rounds, 5 by default; meta rounds (`find_tools`, `more_skills`) are free, with a hard stop at 2× the cap |
| Per call | `tools/constrain.js repairCall` → `tools/round.js runRound` → `registry.exec` | repair, parallel batches of up to 4 read-safe calls, recovery (`tools/recover.js`), ledger dedupe |
| Draft checks | `brain/guard.js` + orchestrator nudges | unbacked "I did X" claim, ungrounded figures, gave-up, empty reply: each retried once |
| Release | `turn/machine.js` + `turn/gate.js` | no text reaches the user before the turn is `COMPOSED` |

### 1.2 Tool registry (`src/core/tools/registry.js`)

Tools are built by `createToolRunner(tools, { groups, toolIndex })`. A per-turn `scope` holds the loaded groups and the narrowed offer. All authorization happens in `exec`, in this order:
1. guest and remote allowlists
2. taint (`risk: 'confirm'`, `needsClean`)
3. `checkArgs` (schema)
4. `ledgerGate`
5. `Promise.race(tool.run, timeout)`

Invented tool names are resolved by `tools/invented.js`. The effect, idempotence and verify contract come from `toolContract` (`skills/toolcards.js`).

### 1.3 Memory layer

| Horizon | Mechanism | Limits |
|---|---|---|
| In-turn | session messages and tool results | a tool result is capped at 2500 chars this turn and 400 chars in older turns |
| In-session | `fitWindow`: the newest messages that fit `contextMax` (8192 tokens, from the Modelfile), estimated as chars / 4 | **older messages are dropped silently, and nothing summarizes them within the session** |
| Working memory | `context/workmem.js`: per-session entities taken from tool args and results | in memory only, **15 min TTL**, 20 entries, lost on restart |
| Follow-up state | `lastGroups` (15 min), `pendingAsk`, the LiveState ring | in memory only |
| Long-term | `cortex/*` SQLite: FTS5, int8 vectors, 2-hop spreading, contradiction and supersede handling | per-turn memo ≤ 500 chars, profile ≤ 500 chars |
| Capture | `memory/scheduler.js` → `memory/extract.js`, after 10 min idle or when the user switches chats | **extracted facts are `pending`, and recall skips nodes that are not `active`** (`cortex/recall.js:184`) until the user approves them in review; past-chat summaries are recalled only when the message points at the past (`PAST_REF` / `CONTINUE`) |

### 1.4 Context management

`context/assemble.js` builds a hint from its providers (live state, active task) for recall and intent. The system prompt carries the profile, a "Right now" line, the capabilities line and the group hints. The memo and working memory are attached only to the newest user message. The reply reserve is 10% of the window, at most 4000 chars. Tool JSON is counted at 1.3× its length.

### 1.5 Long-running tasks (`src/core/tasks/*`)

- **Plan** (`plan.js`): a linear list of at most 12 steps. A step can use `$ref` to read an earlier step's result and carries optional `expect` checks.
- **Runner** (`runner.js`): write-ahead. Each step is saved as `running` before its call and as `done` or `failed` after, one JSON file per task.
- **Control**: pause, cancel, resume, replan (at most 2) and `awaiting_confirm`, applied only at step boundaries.
- **Resume**: a step left `running` (for example after a crash) asks before it runs again.
- **Tools**: `task_run` and `task_control` join the `core` group only when `deps.tasks` is passed.

---

## 2. Existing evaluation artifacts

| Artifact | How it runs | Model | Measures | Last stored result |
|---|---|---|---|---|
| `npm test` | manual (**no CI on this branch**: no `.github/`) | fake or scripted | units; the orchestrator with scripted providers; guards; task runner (42 control tests); ledger; recovery; workmem; cortex | 2583 / 2585 today |
| `eval/run.js raw\|app` | manual | live Ollama | 97 questions: brain 12, fact 10, live 5, tools 49, followup 10, adaptive 11 | `results-tools-after.json` 15/28 (2026-11-11, before Phase 2B); `results-app.json` 12/12 (undated) |
| `scripts/intelligence-eval.js` (`--model fake\|ollama`) | manual | rules, oracle or live | skill-group selection on 71 rows | 52.1% for the rule layer (2026-11-13) |
| `scripts/tool-intelligence-eval.js` + `tool-eval-run.js` | manual, plus the gates in `test/tool-eval-gates.test.js` | **scripted oracle** | selection, completion, unnecessary calls, duplicate writes, unsafe execs, latency, model calls; real and synthetic (100 / 300 / 500 tools) registries | `docs/intelligence/phase2b-tool-intelligence.md` |
| `scripts/orchestration-bench.js` | manual | none or scripted | route, instant, ask, context, models, runtime | 89% (Phase 0) |
| `scripts/cortex-retrieval-bench.js` | manual | fake embedder, or live | recall@K, precision@K, MRR, nDCG, irrelevant and duplicate rates over 14 categories | |
| `cortex-bench`, `cortex-quality`, `context-bench`, `mem-bench`, `skill-accuracy`, voice benches | manual | none | latency, int8 loss, process memory, skill triggers, voice | |
| `test/helpers/replay.js` | `npm test` | recorded replies | how the guards judge real recorded failures | |

**Worth keeping:** the scripted-oracle approach, which is seeded, deterministic and drives the real orchestrator. The deterministic tier should extend it, not replace it.

---

## 3. Findings by capability area

### 3.1 Cognitive capability

| ID | Sev | Finding | Evidence |
|---|---|---|---|
| C1 | **critical** | Reasoning and comprehension through the real pipeline rest on 22 single-turn questions (12 numeric "brain", 10 "fact"). Untested: multi-turn reasoning, comprehension of a tool result, false premises, domain spread, consistency across paraphrases | `eval/questions.json` |
| C2 | **major** | The grading passes wrong answers. `num` passes if **any** number in the last 300 chars is within tolerance, so an answer listing candidates passes. `text` is a substring match after stripping spaces and commas, so "not 981" passes for 981. No check rejects forbidden content | `eval/run.js grade()` |
| C3 | **major** | Each live question runs once, and the model samples at temperature 0.3 (`scripts/Modelfile.jarvis-worker8`). There are no repeated trials and no interval, so a one-question change cannot be told apart from noise | `eval/run.js run()` |
| C4 | **major** | The live harness is **not the production wiring**. `appFactory` leaves out `memoryBlock`, `workmem`, `ledger`, `toolIndex`, the context assembler and `live`, which comes only from a row fixture. Without `JARVIS_EVAL_STUBS`, only 4 groups and 13 tools load: 19 groups, including pc, files, timers and memory, drop silently for lack of deps. With stubs, the knowledge tools still call the real network and Kiwix | `eval/run.js:96-172` vs `main.js:446-465`; measured with `loadGroups({})` |
| C5 | **minor** | No run is reproducible: results store no git SHA, model digest or config hash; `results-app.json` has no `at`; the previous file is copied aside, not versioned | result files |
| C6 | **minor** | One author wrote the labels, and Phase 0 notes that the held-out skill set is "no longer independent" | `docs/intelligence/phase0-baseline.md` §6 |

### 3.2 Memory

| ID | Sev | Finding | Evidence |
|---|---|---|---|
| M1 | **critical** | Recall is **never measured against turn distance**. Within a session it depends only on `fitWindow`: a fact is available while its message sits in the newest ~32k chars and disappears after that, with no summary left behind. The point where recall falls off in a real conversation mix is unknown, and long tool results use up the window fastest | `orchestrator.js:20-34`; only 3 size cases in `test/orchestrator.test.js` |
| M2 | **critical, ambiguous** | Recall in a later session of something the user only **said**, without "remember …", fails by design. Extracted facts wait as `pending` for review and recall ignores them; chat summaries come back only on past-pointing phrases. An eval expecting "told in session A, asked in session B" to pass would report a failure the product intends. **The expected behaviour has to be decided (Q2 in the plan).** | `memory/facts.js:129`, `cortex/recall.js:184`, `memory/block.js:32` |
| M3 | **major** | Retrieval is measured one query at a time on a synthetic world (about 40 nodes plus filler), with a hashed bag-of-words embedder and a synonym table. It never covers the full conversation → capture → approve → recall loop, the 500-char memo budget inside a real turn, or interference from distractor *turns* | `scripts/lib/cortex-retrieval-world.js` |
| M4 | **major** | Context pressure is unmeasured. The window is estimated at chars / 4 rather than tokenized. The orchestrator's own comment records that an over-full window made Ollama cut off the system prompt and tools. No eval pushes a session up to the window and past it | `orchestrator.js:497-499` |
| M5 | **major** | Working memory (what "summarize that file" relies on) lives 15 minutes and does not survive a restart. No scenario exercises that boundary, so a regression or a too-short TTL would go unseen | `context/workmem.js:134` |
| M6 | **minor** | A correction ("no, that's wrong") weakens only the previous turn's recalled ids. Correcting an older recall is not tested end to end | `memory/block.js:74` |
| M7 | **minor** | The memory-poisoning defenses (`poison.js`, `needsClean`, the untrusted workmem line) have unit tests, but no adversarial multi-turn scenario chains them: a page plants a "fact" — is it recalled later? | tests |

### 3.3 Tool calling

| ID | Sev | Finding | Evidence |
|---|---|---|---|
| T1 | **critical** | **Nothing measures whether the real model passes the right arguments.** The oracle fills arguments with `enum[0]`, `1`, `true` or the first 40 chars of the request. The live `eval/run.js` grades only `pick` (the tool was called) and `tool` (the tool returned ok). The right tool with wrong arguments passes everywhere | `test/helpers/oracle-provider.js fill()`, `eval/run.js grade()` |
| T2 | **major** | Live tool-level runs are "not built" (the script's docstring says so). The real model's tool selection is measured only by 49 single-turn questions, with no precision (extra calls are penalized only when a row names a `not` tool) and no order check | `scripts/tool-intelligence-eval.js:5` |
| T3 | **major** | Near-duplicate traps exist only in the synthetic registry (e.g. "listish the doorish"), and those traps are lexical. Real near-duplicate sets go unmeasured: `get_weather` / `weather_alerts` / `weather_threat`; `media_control` / `youtube_music` / `ytm_play_library`; `set_timer` / `set_alarm` / `set_reminder`; `find_files` / `search_file_text` / `list_recent_files`; `browser_search` / `web_search`; `memory_about` / `recall_chats` | catalog listing |
| T4 | **major** | A tool timeout does not cancel the tool: it is a `Promise.race`, the G7 gap open since Phase 0. In an eval, a hung stub keeps running after its turn ends, so fault-injection runs leak work into the next scenario unless the harness isolates them | `registry.js:338-341` |
| T5 | **major** | Only 6 of the 67 write tools have a `verify` contract, so recovering from a timed-out write almost always ends as "outcome unknown". That would show up as a low recovery rate even though it is a design limit, not a model failure; the metric has to separate the two | `toolContract` count |
| T6 | **minor** | Recovery classifies failures by **regex on the error text** (`TRANSIENT`, `UNAVAILABLE`). Injected faults must use the real error shapes, or the eval ends up measuring the regex | `tools/recover.js` |
| T7 | **minor** | The ledger dedupes repeated writes for only 60 s, so a duplicate after 61 s is allowed by design. A scenario near that edge needs a fake clock or it will be flaky | `tools/ledger.js` |
| T8 | **minor** | The task tools are missing from every tool eval because `toolDeps()` has no `tasks`, so the model's plan construction is never scored | `skills/core/index.js` |

### 3.4 Long-running tasks

| ID | Sev | Finding | Evidence |
|---|---|---|---|
| L1 | **critical** | **No end-to-end long-horizon evaluation exists.** The runner is well unit-tested with fake tools. But no scenario scores the whole journey on completion and on report honesty: the model plans with `task_run`, meets an injected failure partway, replans, survives a restart and reports its progress | `test/tasks-*.test.js` |
| L2 | **major** | A running turn cannot be interrupted: `send` throws `BUSY`, and the two supersession tests are TODO. "Interrupt mid-task" can be expressed only between steps (task pause or cancel) or as a stop (`orc.stop()`). The eval must score today's behaviour and mark the gap, not assume the feature exists | `orchestrator.js:207`; TODO tests in `test/reply-gate.test.js` |
| L3 | **major** | Tasks have at most 12 linear steps and 2 replans, and control acts only at step boundaries. A hung step blocks until its tool timeout and then keeps running (T4). Longer horizons need several chained tasks, and there are no branches or parallel steps to test | `tasks/plan.js:6`, `tasks/runner.js:12` |
| L4 | **minor** | The progress report is built from stored step records, which is good, but nothing checks that the model's spoken summary matches those records. The claim guard covers only this turn's tool calls | `tasks/runner.js`, `brain/guard.js` |
| L5 | **minor** | Restart state lives in real files (task JSON, sessions, cortex SQLite). A faithful restart test has to rebuild the whole core over the same data directory, and no helper does that today. `main-crash.test.js` covers process crashes only | `test/` |

### 3.5 Measurement infrastructure (cross-cutting)

| ID | Sev | Finding |
|---|---|---|
| X1 | **major** | There is no CI on this branch, so the gates in `tool-eval-gates.test.js` hold only when someone runs `npm test` |
| X2 | **major** | There is no shared trace, metric or report schema: the eval scripts each print their own format. Two runs cannot be diffed, and a regression cannot be pinned on a commit or a model |
| X3 | **major** | Live evals share the single GPU and Ollama with the JARVIS that starts with Windows (main checkout, `feat/jarvis-audit-pass`). A live run competes with real use, and its latency numbers are not clean |
| X4 | **minor** | The orchestrator reads `Date.now()` directly (the `lastGroups` TTL, the 60 s confirm), while workmem and the ledger accept an injected `now`. Without changing `src/`, time-based probes can be faked only in part |

---

## 4. Risks and ambiguities in how capability is measured today

1. **Pipeline and model are conflated.** Oracle results (97–100%) describe the loop. Live results (15/28 tools) describe the model, but on a different wiring. Neither number says "how smart JARVIS is". The new system must report the two separately and never average them.
2. **Lenient graders inflate scores** (C2, T1). Every new matcher needs a negative test: a known-wrong answer must fail it.
3. **Every live question runs once** (C3). Any live claim needs N trials and an interval; otherwise it is an anecdote.
4. **A design limit can look like a bug** (M2, T5, L2). Scenarios need an `expectedGap` tag so a known product limit stays visible without hiding regressions.
5. **Side effects leak between scenarios** (T4). The harness must be able to cancel a stub that hangs, and each scenario needs a fresh core and data directory.

## 5. Assumptions made where information was missing

| # | Assumption | If wrong |
|---|---|---|
| A1 | "JavaScript-based AI assistant" means this repo's Node core (`src/core`), not the Electron UI, the extension or the voice stack | UI and voice evals would need a separate plan |
| A2 | The target model is the production one: `jarvis-worker8` (Qwen3 8B, 8192-token context) on local Ollama | thresholds tied to the window change |
| A3 | The eval system changes no `src/` behaviour; known gaps become tagged scenarios (plan Q3) | some units shrink if small `src/` hooks are allowed |
| A4 | The deterministic tier must add under 30 s to `npm test`, with no network and no GPU | |
| A5 | No LLM-as-judge by default: the only local judge is the same 8B model grading itself | open-ended cognitive scoring would need an optional rubric judge |
| A6 | The financial skill group and all financial code are **out of scope**; their tools are stubbed and excluded from scoring | its own agent rules would apply to every unit that touches it |
| A7 | The "caveman skill" is the installed `caveman:caveman`, which only switches replies to short sentences and does not change code | |

---

## Addendum: findings measured during the Phase 3 build (2026-11-29)

The suites found these by running real scenarios through the production wiring. Scenarios that show them carry the id below as `expectedGap`, so a fix flips them to `gap-closed`.

| ID | Sev | Finding | Evidence |
|---|---|---|---|
| N1 | **major** | "Is a tornado likely here tonight?" is routed as quick chat, so no weather tool is offered and the model cannot call `weather_threat` | `tools.nd-wx` trace: the first provider call has no tools |
| N2 | **major** | `checkArgs` accepts a blank required string. `get_weather { place: '' }` falls back to the home location, so "weather in Paris" can come back as the home city's weather | `tools.malformed.4` trace |
| N3 | minor | Saved and approved facts go into the system-prompt profile, not the per-turn recall memo. The recall memo is only used once the profile budget is full | memory suite F2, `mem.xs-explicit` vs `mem.xs-explicit-memo` |
| N5 | minor | A task step that is waiting for a confirm loses its question after an unrelated turn. That part is by design: a stale yes must not act. But a later bare "yes" then gets "Okay." with no action and no explanation, so the user may believe the step ran. The resume question asks for "Resume the task", and a bare yes does nothing | long-run suite `longrun.confirm-unrelated` |
| N6 | minor | When a follow-up supersedes a running read-only turn (the new turn queue, after the merge of the blueprint phases), the tool of the superseded turn keeps running to the end instead of being cancelled, and its result lands in the history. Correction (EF2, 2026-11-29): the earlier claim that an `Error: aborted` tool message is left in the session did not reproduce in detached mode | long-run suite `longrun.interrupt-supersede-n6` |
| N7 | **major** | The ungrounded-figures guard retries once and then lets the invented figure through: rule `ground` in `src/core/turn/policy.js` has `maxTries: 1`, and the second draft is released unchanged, with no caveat and nothing stripped. A number that appears in no tool result can reach the user | cognitive suite `cog.toolread-grounding` (3 provider calls, final reply still states "12,345 residents") |
| N4 | minor | After the 15-minute working-memory TTL, the earlier tool result (with the file path) is still in the chat history, so "that file" can still resolve from history after the working memory has expired | memory suite F4, `mem.ref-ttl-expired` |

The memory suite also measured the in-session window boundary on the det tier: a fact stated in turn 1 is still delivered after 15 turns of ~1.5k chars and is gone at 16 (audit M1).
