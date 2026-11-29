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

## Core refactor: not started

- [ ] Stage extraction + pipeline runner with deadlines, parallel recall (P3/P7)
- [ ] Validator policy table
- [ ] Voice statechart + injected clock
- [ ] Model arbiter + per-session queue / supersession (P2)
- [ ] `ToolResult` envelope with a legacy adapter
- [ ] Action journal (ledger + actions-log), task step keys
- [ ] Task transition table; detached execution with its own signal

## Expansion: not started

- [ ] Plugin manifest; StockMan boundary + 1-2 skill groups (needs a decision)
- [ ] VAD/audio to a `utilityProcess` (needs a decision)
- [ ] Cortex to a worker thread (only if traces justify it)
- [ ] Config schema + versioned migrations
- [~] Remote/guest allowlists from contracts: deferred by the user; consistency test only
