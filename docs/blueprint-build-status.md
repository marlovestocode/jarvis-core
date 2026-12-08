# Blueprint build status

Roadmap: section 6 of `docs/architecture-review-2026-11-28.md` (on branch `claude/jarvis-core-architecture-review-4ee96c`).
Built on `claude/blueprint-build-99256a`, cut from `feat/jarvis-audit-pass` at `7a6ce08`. Nothing committed yet.

## User decisions (2026-11-28)
- Typing: JSDoc + `tsc --checkJs --noEmit` in CI. No TypeScript port.
- Order: A-007 G7/G8 before the turn queue (P2).
- Discord during a voice turn: queue in a lower lane; after 60 s reply "busy, try again".
- Remote/guest allowlists from tool contracts: deferred. Only a consistency test; the allowlists stay a vault constraint.
- Open for Expansion: extra utility processes? plugin manifest wanted?

## Foundation: done

| Item | Status | Where |
|---|---|---|
| Windows CI: `npm test` + `tsc --checkJs --noEmit` | [x] built, not yet run on GitHub | `.github/workflows/ci.yml`, `tsconfig.json`, `npm run typecheck` (typescript 6.0.3, @types/node 24.19.2) |
| JSDoc types: bus event map, `ToolResult`, `TurnPlan`, `Task` | [x] first slice checked | `src/core/types/*`; checked: bus, presence, turn/*, pc/confirm, tasks/* |
| Split `state` into `turn.phase`, `voice.mode`, `mic.status` + `presence()` | [x] (main.js wiring not run live) | `src/core/presence.js`, orchestrator, voice controller, proactive, metrics, bridge, main.js |
| `turnId` on events + `trace()` on `turn` | [x] | `bus.withCorr` (AsyncLocalStorage), orchestrator |
| Per-call `AbortController` on tool timeout (A-007 G7) | [x] | `src/core/tools/registry.js`; changelog CL-0134 |
| Confirm `id` + fingerprint (A-007 G8) | [x] | `src/core/pc/confirm.js`, `src/core/tasks/runner.js` |
| Safe matchers instead of model regexes (T5) | [x] | `src/core/tasks/safe-match.js`, `plan.js`, `tools/tasks.js` |

Tests: baseline 2585 tests / 2583 pass. After Foundation: 2650 tests, 2648 pass, 0 fail, 2 todo (G5/G6, P2). `tsc`: 0 errors.
GAP tests for G7 and G8 in `test/baseline-security.test.js` were flipped to BOUNDARY; `docs/intelligence/phase0-baseline.md` updated.
Vault: CL-0134 (G7), CL-0135 (main.js wiring).

## Core refactor: done (not yet run live)

| Item | Status | Where |
|---|---|---|
| Stage extraction + pipeline runner with deadlines, parallel recall (P3/P7) | [x] | `src/core/turn/{pipeline,budget}.js`, `turn/stages/*` (9 stages); budget voice 20 s / text 60 s / remote 90 s, model load not charged; degrades warn on the bus; `turn` event carries `stages` |
| Validator policy table | [x] | `src/core/turn/policy.js`: empty, escalate, claim, describe, gaveUp, ground, cite (order pinned by a test; cite checks web_research citations, 2026-12-08) |
| Voice statechart + injected clock | [x] | `src/core/voice/statechart.js` (11 states, 28 events, full matrix tested); controller rewritten; fake clock in voice tests |
| Model arbiter + per-session queue / supersession (P2) | [x] | `src/core/turn/{arbiter,queue}.js`; lanes voice > text > remote > background; waits voice 20 s, text 30 s, remote 60 s then "busy, try again"; G5/G6 now pass; main.js wraps providers (CL-0138) |
| `ToolResult` envelope with a legacy adapter | [x] | `src/core/tools/result.js`; `status` on every result (CL-0136) |
| Action journal (ledger + actions-log), task step keys | [x] | `actions.log` holds `kind:"call"` lines; unknown kept 24 h across restarts; keys `taskId:stepId:n` (CL-0137 wiring) |
| Task transition table; detached execution with its own signal | [x] | `src/core/tasks/status.js`; `task_run` returns at once, progress via proactive engine; per-task AbortController; header index in `store.js` |

Also: four read-only tools now declare `effect: 'read'` (web_open, memory_list, self_config, connectivity_status), closing the allowlist-consistency todo.
Tests after Core: 2821 tests, 2821 pass, 0 fail, 0 todo. `tsc`: 0 errors. Vault: CL-0136, CL-0137, CL-0138.
Needs a live check: voice turns (statechart), a detached task announcing itself, a voice turn during memory summarising, two quick Discord messages.

## Expansion: done or deferred (not yet run live)

| Item | Status | Where / reason |
|---|---|---|
| Plugin manifest; StockMan boundary + 1-2 skill groups | [x] | `src/core/plugins/{manifest,host}.js`; `src/core/stockman/plugin.js` (boundary only, nothing inside StockMan changed), `src/core/lists/plugin.js`; `remotePolicy` only describes the allowlist, pinned by a test (CL-0140) |
| VAD/audio to a `utilityProcess` | [~] deferred: measure first (user, 2026-11-29) | Built the measurement: `src/core/metrics/lag.js` (event-loop lag p50/p99 split by speech vs idle), `analytics_summary` topic `lag`, dashboard panel with a verdict. Move VAD only if p99 during speech is above 50 ms in 20 %+ of windows |
| Cortex to a worker thread | [~] deferred (user, 2026-11-29) | ~50 nodes; the turn trace now records recall stage ms. Revisit if recall is often above ~200 ms |
| Config schema + versioned migrations | [x] | `src/core/config-schema.js`, `configVersion` 1 + `MIGRATIONS` in `config.js`; enums/ranges for security-relevant switches; defaults unchanged (CL-0139) |
| Remote/guest allowlists from contracts | [~] deferred (user, 2026-11-28) | Allowlists stay a hand-kept vault constraint; `test/tool-allowlists.test.js` checks each listed tool against its contract |

Tests after Expansion: 2852 tests, 2852 pass, 0 fail, 0 todo. `tsc`: 0 errors. Vault: CL-0139, CL-0140; note 07 updated.
Needs a live check: StockMan boot line, `/ai/stockman` page, hourly report, list tools by voice, clean quit, first start on a v0 `config.json`, the dashboard lag panel.
