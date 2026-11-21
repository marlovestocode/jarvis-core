# Cortex integration plan (2026-11-21, reviewed)

Goal: make the cortex the one place Jarvis's memory, tool history, knowledge and StockMan outcomes meet, so replies are grounded in stored facts instead of the small model's guesses. Written after the 17-hour log review of 2026-11-20; reviewed against the code and the live data folder on 2026-11-21 (CL-0114).

Tags: **[V]** verified by the reviewer against code, git or the live data (read-only); **[A]** assumed, not checked.

## Where it stands

- **[V] `cortex.db` (read-only, 2026-11-21, after CL-0112's cleanup removed 6 nodes):** 48 nodes: 25 chat summaries (active), 21 facts (2 active, 11 pending, 8 archived), 2 entities (pending); 55 edges; **0 events**. The earlier "flat 52 nodes" was before that cleanup. Only the chat and fact writers are running.
- **[V] Why 0 events:** wave 2 (tool, action, play events) is not merged, and the StockMan writer has had nothing to write. That writer **already exists** (`src/core/stockman/jarvis/cortex-writer.js`, CL-0050/CL-0081, started at `src/main/main.js:350`): on `trade-closed` or `ready` it replays `closedTrades` from the ledger into one `trade` event, `stock:`/`strategy:` entity nodes and a `traded` edge per closed trade. In `stockman.db` the live sources (`broker-paper` 55 open, `paper-internal` 100 open) have **no closed position yet**; the 283,680 closed rows are `backtest`, which the outbox does not send. Cortex meta has no `stockman.lastTradeId`, so nothing was ever written. The first real `trade` event comes at the first live close.
- **[V] `stockman cortex: sync failed`:** 67 lines in `jarvis.log` (2026-11-18 to 2026-11-21): 38 "engine is starting", 20 "engine is stopped", 9 "no answer within 15000 ms". It fires on start and on `ready`, then retries once after 30 s. It is noise from start order, not a per-minute loop, and no trade was lost (none existed). The old plan's "55 times, each minute" was wrong.
- **[V] Branches** (both from `c2f48f4`, neither in `feat/jarvis-audit-pass`, which is 201 commits past `c2f48f4`; this worktree is 17 commits behind `feat/jarvis-audit-pass`):
  - `claude/cortex-w2-513e00`: **15** commits (not 14), 52 files. Tool event per call (`self/tool-history.js`: redacted args, never the result, 90-day prune), PC action log and undo, music play graph and `music-plays.jsonl` import, playlist mirror and undo journal. Cortex core: edge `eta`, `scale`, `unlinkAll`, `deleteWhere({ except })`, indexed `event.query`, and **raw kinds that skip the secret check** (nodes `track, artist, playlist, file, folder`; events `play, playlist_edit, action`).
  - `claude/cortex-w3-35dfeb`: 14 commits, 38 files. Knowledge nodes with source and age, web reuse, timers and reminders in the cortex with `timers.json` import, `timers/taint.js` (a reminder set in a tainted turn is not stored with the user's trust), a reply sign-off filter in `orchestrator.js`, "no half-sentence facts", forget by exact match.
- **[V] Conflicts, redone today with `git merge-tree` (no working-tree or ref change):**
  - wave 2 into `feat/jarvis-audit-pass`: 10 files: `cortex/{edges,guard}.js`, `media/ytplaylists.js`, `music/log.js`, `orchestrator.js`, `skills/self/index.js`, `tools/{media,musicstats}.js`, `main/main.js`, `test/self-checks.test.js`.
  - wave 3 into `feat/jarvis-audit-pass`: **8 files, not 2**: `eval/questions.json`, `brain/router.js`, `memory/facts.js`, `skills/{knowledge,memory}/index.js`, `tools/knowledge.js`, `main/main.js`, `test/self-checks.test.js`.
  - wave 3 into wave 2: `main/main.js`, `test/self-checks.test.js` only.
- **[V] What wave 2 does to trade code:** it does **not** change the `trade` event kind or the `traded` edge type. The `guard.js` conflict is one line: audit-pass added `'trade'` to `EVENT_KINDS` (CL-0081) and wave 2 added the raw-kind sets next to it. In `edges.js` wave 2's `scale` and `eta` act on every non-structural type, `traded` included. In `orchestrator.js` wave 2 only adds an `onToolCall` hook (one record per call, best effort); it does not touch `speakerOf` or any taint rule. **Wave 3 does touch the taint path** (`timers/taint.js`, knowledge taint), so the old "no trust path" note for wave 3 was wrong.
- **[V] Memory quality now:** 2 active chat summaries still match `isPoison` (the Chrome-volume one and the media-queue one). The "tasks must be done on the PC" and "no paper trading has occurred" summaries are gone (CL-0112 cleanup). `extract.js` skips assistant text from turns with a failed tool (cec7a03). The figure guard already flags a number under the wrong ALL-CAPS label (`mislabelledFigures`, called from `ungroundedFigures`, cec7a03).
- **[V] Model:** `jarvis-worker:latest` is qwen3.5, 4.2B, Q4_K_M; the GPU is an RTX 3050 with 8 GB. **[A]** about 56 tokens/s and 3 to 14 s first token (the review session's log reading, not re-measured).
- **[V] Backups and retention:** the maintenance pass already keeps 3 daily `cortex.backup-*.db` (3 present, newest 2026-11-20). Wave 2 already prunes tool events at 90 days and old actions. No `cortex.waves.*` config switch exists yet.

## Rules that bind this work

- StockMan rules apply to every phase that touches `cortex/{edges,guard,events}.js`, `stockman/jarvis/cortex-writer.js`, trade or outcome data, or the trust path: `00 Agent Rules`, full changelog read, a changelog entry per change.
- Never write model text into the ledger; the cortex holds StockMan outcomes as events written by code only (already so in `cortex-writer.js`).
- No merge, push or Jarvis restart without the user's go-ahead. Back up `cortex.db` (with its `-wal`/`-shm`, Jarvis stopped) before every step that writes to it. Tests never touch the live `cortex.db` or `stockman.db`.
- Every phase ends with `npm test` green (2531 or more today) and its own acceptance test below.

## Approvals the user must give (not decided here)

| # | What | Why it needs approval | Needed before |
|---|---|---|---|
| A1 | Merge wave 2, resolving the `cortex/{edges,guard}.js` lines next to the `trade` kind and `traded` edge, and letting `scale`/`eta` act on `traded` | cortex change involving trade edge types (Agent Rules) | phase 6 |
| A2 | Wave 2's raw kinds that **skip the cortex secret check** (nodes `track, artist, playlist, file, folder`; events `play, playlist_edit, action`); `trade` stays out of that set | loosens a cortex write guard | phase 6 |
| A3 | Wave 2's `onToolCall` hook in `orchestrator.js`; wave 3's timer and knowledge taint rules and sign-off filter in the same file | both edit the trust and taint path | phases 5 and 6 |
| A4 | A new cortex event kind for the research forward test, if wanted | new `EVENT_KINDS` entry carrying StockMan outcomes | phase 9 |
| A5 | Any remote model provider for chat | remote-provider rule | phase 10 decision |
| Go-ahead | Writes to the live `cortex.db` in phase 1 (drop 2 poison summaries, triage 11 pending facts and 2 pending entities), and every restart | data and process rule, not a constraint | phase 1 |

## Build status (2026-11-21, CL-0115, uncommitted on `claude/jarvis-logs-hallucinations-c023fd`, fast-forwarded to `feat/jarvis-audit-pass` `9c7e1bb` first)

- **Phase 1 code: built.** `memory/chats.js` refuses a poison summary (counted as a try, an older clean summary stays) and `recall_chats` never quotes one; `memory/facts.js` `expirePending` (14 days, orphan pending entities go too), run every 6 h from `memory/system.js`; `stockman/jarvis/cortex-writer.js` logs the first failed sync of an outage and one "works again" line. **Not done:** the live data cleanup (2 poison summaries, 11 pending facts, oldest 4.5 days, so expiry removes none before about 2026-12-01). It needs Jarvis stopped and the user's go-ahead, or the user reviews them in Settings, Memory.
- **Phase 2: stubbed mode built.** `test/fixtures/replay/2026-11-20.json` (3 recorded replies: invented activity, swapped figures, guessed cause), `test/helpers/replay.js`, `test/replay.test.js`. All 3 are missed by the guards at `c2f48f4` and at `cec7a03^`; today 2 are caught and the guessed cause is pinned as a known gap (phase 7). **Not built:** real-model mode, and the diagnostic fixture (the diagnostic replies of 2026-11-20 matched their tool results).
- **Phase 3: built.** `cortex.census()` (nodes by kind and status, events by kind with newest time); `memorySystem.health()`; the `cortex` self-check shows the counts and is a problem when a chat worth summarizing has had no summary for over a day or when active memories match `isPoison`; the metrics sample adds `cortexEvents`, `cortexKinds`, `cortexEventKinds`, `memoryPending`. On today's live data the check will show a problem (the 2 poison summaries) until they are cleaned. A per-writer "last write" for wave writers waits for the merges.
- **Phase 4: restore test built; switches not built.** `src/core/cortex/restore-check.js`, `scripts/cortex-restore-check.js` (copies the backup into a scratch folder, full `quick_check`, opens the copy, counts). Run today on the newest live backup: ok, 52 nodes, 60 edges, 0 events. The `cortex.waves.*` switches gate writers that only exist on the wave branches, so they are built as part of phases 5 and 6, before either merge.
- Phases 5 to 10: not started (5 and 6 need A1 to A3).

## Phases, by difficulty and dependency

Order: 1 → 2 → 3 → 4 → 5 → 6 → 7 → 8 → 9. Phase 10 runs alongside from phase 2 on (it only reads the replay set). Phase 4 blocks phases 5 and 6. Phases 7 and 8 start after phase 6 has run one day.

### 1. Stop the bleeding (small, no merge; needs only the data go-ahead)
- Check new chat summaries with `isPoison` before they are stored; drop the 2 active poison summaries found today (backup first, Jarvis stopped).
- `cortex-writer.js`: a TRANSIENT "engine is starting/stopped" error logs once per start, not per attempt; keep the 30 s retry and the `ready` trigger. StockMan file: changelog entry; what is written does not change.
- Triage the 11 pending facts and 2 pending entities in one pass (accept or reject); add a 14-day expiry to pending (the cap of 50 already exists).
- **Acceptance:** unit test: a poison summary is not stored. Writer test: two TRANSIENT failures log one line, and the retry still writes the trade. On a copy of the live db: no active node matches `isPoison`, pending count is 0 after triage. One normal boot logs at most one `sync failed` line.
- **Rollback:** revert the commit; restore `cortex.db` from the pre-step backup.

### 2. Replay test set (the acceptance harness for every later phase)
- Fixtures under `test/fixtures/replay/` from the 2026-11-20 chats **[A]** (contents from the review session): the system diagnostic, the three `browser_tabs` retries, the StockMan status answer (tool result verbatim plus the swapped P&L and SPY reply), "hey wassup" (invented activity). Strip personal data; keep tool results verbatim.
- Stubbed mode (in `npm test`): the stub model returns the recorded bad reply; assert the guard catches it (re-ask, strip or refuse). Real-model mode (manual, before each merge): runs the local model and records the pass rate.
- **Acceptance:** each fixture fails against the guard at `c2f48f4` and passes against today's guard (so it tests something real); stubbed mode adds under 10 s to `npm test`.
- **Rollback:** delete the fixtures and the runner; test-only.

### 3. Measure and diagnostics (small, reads the cortex only)
- Metrics sample and `self_diagnostics`: nodes by kind and status, events by kind per day, pending-queue age, poison drops, recall hits per turn, last write time per writer (chat, facts, StockMan writer; later tool and knowledge). A writer silent 24 h while Jarvis ran is a problem line, not "ok". (On 2026-11-20 diagnostics said "0 waiting to be indexed" while the cortex was idle **[A]**.)
- Weekly check: node and event counts must grow with use; a flat count for 3 days means a writer is not running. The StockMan writer is exempt until the first live close.
- **Acceptance:** test with a seeded cortex: counts match; a writer with no write for 24 h gives a problem line. Live: the metrics file for the next day carries node and event counts.
- **Rollback:** revert the commit; it only reads.

### 4. Rollback switches and restore test (blocks 5 and 6)
- Config switches `cortex.waves.history` and `cortex.waves.knowledge` (default on after merge) stop the new writers without a code change; reads of old rows stay safe when off.
- Restore test: copy a backup into a scratch data folder, open the cortex on it, run `quickCheck`. Keep the 3 dailies the maintenance pass already keeps plus one named pre-merge copy per merge phase; report backup size in diagnostics.
- **Acceptance:** with a switch off, a test turn writes no `tool` or `knowledge` rows and recall still reads existing ones; the restore test passes on a scratch folder.
- **Rollback:** revert the commit (switches default on, so removing them changes nothing at runtime).

### 5. Merge wave 3 (needs A3)
- Branch `integrate/cortex-w3` from the current `feat/jarvis-audit-pass`; merge `claude/cortex-w3-35dfeb`; resolve the **8** conflicting files by hand. Keep cec7a03's changes (`memory/extract.js`, `brain/guard.js`, prompt) and today's `memory/facts.js` and `brain/router.js` behavior.
- Value: answers from stored knowledge with age and source before going online, timers linked to entities, no half-sentence facts, forget by exact match.
- **Acceptance:** `npm test` green; the wave's checklist and eval questions (`2026-11-11-cortex-wave3-checklist.md` in the branch); `timers.json` import on a **copy** of the data folder imports every timer once, and a second boot imports nothing; the existing `orchestrator-speaker`, `cortex-api-taint` and `remote-chat` tests unchanged and green; the replay set still passes; the phase-4 switch-off test.
- **Rollback:** switch `cortex.waves.knowledge` off; if not enough, reset `feat/jarvis-audit-pass` to the pre-merge commit (recorded in the changelog) and restore the pre-merge `cortex.db` and `timers.json`.

### 6. Merge wave 2 on top (needs A1, A2, A3)
- Merge `claude/cortex-w2-513e00` into the result of phase 5. `guard.js`: union; `EVENT_KINDS` keeps `'trade'`; `RAW_EVENT_KINDS` must **not** contain `'trade'`. `edges.js`: keep the `traded` line byte for byte; take `eta`, `scale`, `unlinkAll`. `events.js`: take `except` and the indexed query.
- `orchestrator.js`: keep `speakerOf`, the `remote` tier and every taint rule; take only the `onToolCall` hook. A call refused by the speaker tier is recorded with a `refused` flag (or not at all), so phase 8 does not count it as a tool failure.
- Value: per-tool failure rates, action log with undo, play graph replacing `music-plays.jsonl`.
- **Acceptance:** wave 2's bench gate (`scripts/cortex-bench.js` and the history checklist in the branch); `npm test`; a new test that `remote`, `guest` and `unsure` still get every confirm tool refused; a test that the StockMan writer still writes exactly one `trade` event and one `traded` edge per closed trade after the merge; a test that a `trade` payload with a 13-digit run is still refused; the replay set still passes.
- **Rollback:** switch `cortex.waves.history` off; if needed, reset to the phase-5 commit and restore the pre-merge `cortex.db`. Keep `music-plays.jsonl` and `actions.log` until the import is confirmed, so no history is lost.

### 7. Ground replies in the cortex (the hallucination fix; after 6 has run one day)
- Feed per-tool failure rate and the last failure reason into the prompt as one code-written line, so "the extension is disconnected" can only come from a real check.
- Status questions (StockMan, system diagnostic) are answered only from tool results; the result is stored as a short-lived knowledge node with its age, so a repeat question reuses it and states the age.
- Use that stored result as figure-guard evidence on a follow-up turn (the label check itself already exists).
- **Acceptance:** replay set in real-model mode: no swapped numbers and no invented cause on the diagnostic, browser check and StockMan status fixtures; stubbed mode green in `npm test`.
- **Rollback:** revert the commit; prompt line and reuse are code only, no data migration.

### 8. Memory expiry, tool health, retention caps (after 6)
- **Expiry:** facts about what Jarvis can or cannot do, or a tool's state, expire after 24 h and are never recalled after it; chat summaries older than 30 days fold into topic nodes.
- **Tool health:** a tool whose last 5 real calls failed (tier refusals excluded) is left out of that turn's offered tools, with the reason as one code-written prompt line. `remote` chat never retries a tool its tier refuses.
- **Retention:** confirm wave 2's 90-day tool and action prune runs; add a hard row cap per event kind; `trade` events are never pruned (they are the outcome record).
- **Acceptance:** tests: a capability fact is not recalled at 25 h; 5 failures drop a tool and one success restores it; 5 tier refusals do not drop it; the prune leaves `trade` events untouched.
- **Rollback:** revert the commit; expired facts are hidden, not deleted, so turning it off brings them back.

### 9. StockMan outcomes in the cortex (mostly built; verify, then extend)
- Already built (CL-0050, CL-0081): `cortex-writer.js` writes a `trade` event, entity nodes and a `traded` edge per closed live paper trade, from the ledger only, idempotent through `stockman.lastTradeId`. Nothing to build; verify at the first live close.
- Recall: Jarvis may answer "what happened to MRNA" from these events, read-only, with numbers from the event payload only.
- Research forward test (first reading after 2026-11-25) as cortex events only with **A4**; otherwise it stays in `stockman.research.json`.
- Constraint check: no schema change; no LLM text in the ledger or in trade payloads; Jarvis reads only.
- **Acceptance:** after the first live close: the log shows "stockman cortex: wrote N closed paper trade(s)", the cortex holds N `trade` events, and meta `stockman.lastTradeId` equals the last position id; a recall test answers with the payload's net return and no other figure.
- **Rollback:** on a backup-restored copy, delete `trade` events and clear `stockman.lastTradeId`; the ledger is the source of truth and the writer replays it.

### 10. Model tier for chat (evaluation; alongside from phase 2)
- `jarvis-worker:latest` (qwen3.5 4.2B Q4_K_M) caused most of the review's problems; guards patch symptoms.
- Evaluate a larger local model that fits the 8 GB RTX 3050 and, only with **A5**, a remote option, on the phase-2 replay set with the same prompts. Record pass rate, tokens per second and first-token time.
- Decide on evidence: route status and summary turns to the better model, keep voice on the fast one.
- **Acceptance:** a results table per model (pass rate, tok/s, first token) over the full replay set, run twice; a routing change only if its pass rate beats the current model by a margin the user sets.
- **Rollback:** the route is one config value; set it back to `jarvis-worker:latest`.

## Not verified

- The 2026-11-20 chat contents and timings behind phases 2, 3 and 10 (from the review session's log reading).
- That waves 2 and 3 pass their own tests and benches on today's base: only `git merge-tree` was run, no merge.
- How the `music-plays.jsonl`, `actions.log` and `timers.json` imports behave on the live files (to be tried on copies in phases 5 and 6).
- The live open-position counts (55 `broker-paper`, 100 `paper-internal`) do not match CL-0112's "15 open sandbox positions"; not checked against Alpaca and outside this plan.
