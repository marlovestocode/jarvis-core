# Gated reply pipeline: no output before the reply is committed

Date: 2026-11-23. Code audited: `claude/jarvis-premature-response-fix-5c219c` after merging `feat/jarvis-audit-pass` (fdbe56e).
Status: **P0 built** (2026-11-23): `src/core/turn/machine.js`, `src/core/turn/gate.js`, orchestrator wired through the gate, validators run for voice too, `retract` no longer emitted; token weights move to a text-free `draft` event (orb-mini and the bridge's wallpaper spark use it). `test/reply-gate.test.js` G1–G4 and G7–G9 pass; G5–G6 stay `todo` until P2.
**P1 built** (2026-11-23): voice filler line and the dialect `working` strings removed (voice is silent until the committed reply, then speaks it sentence by sentence); chat UI no longer handles `retract`; bridge forwards `reply` (kind, length) instead of `retract`. Tests G10 (voice), G11 (bridge/UI). P2–P7 not started.

## 0. Assumptions and corrections to the brief

| Brief says | The code says | Effect on this design |
|---|---|---|
| Ubuntu machine, Python/TypeScript | Electron + Node.js (CommonJS JS), Windows-only hosts (`pc-host.ps1`, `speech-host.ps1`, SAPI) | Interfaces are written as JSDoc typedefs that convert 1:1 to TypeScript `.d.ts`. No Python. Ubuntu is not a supported target today; porting the PowerShell hosts is out of scope. |
| "Cortex" = memory/knowledge store | `src/core/cortex/*` (SQLite + vectors + edges), read through `memory/block.js` (`forTurn`) and the cross-system `context/assemble.js` | Recall stage wraps those two, unchanged. |
| A single "reasoning finished" moment | The turn is a ReAct loop (`orchestrator.js` `send()` lines 476–734): the model plans by calling tools, round by round | Planning is split: a **turn plan** (mode, tool scope, budget) is committed before the loop; per-round tool choices are Execution. Composition is the first round that ends with no tool calls **and** passes validation. |
| Remove all canned replies | Many fixed strings exist, but several are deterministic answers computed from the prompt (time, arithmetic, timer confirmations, the morning brief built from tool text) | Computed answers stay (they are derived from the prompt and state). Personality/filler lines go. Error lines become a rendering of the actual error object, because when the model is down nothing else can compose. See §7. |
| Not stated | Today a second message while a turn runs is rejected with `BUSY` (voice says a fixed "busy" line) | New: supersession rules in §5. |

## 1. Audit: where premature output comes from

Boot (`src/core/boot.js`, `src/main/main.js`) only emits `boot` stage events; it never emits reply text. The proactive engine (`proactive/engine.js`) already holds speech while state is `thinking`/`speaking`. The SSE bridge (`bridge.js:103`) strips token text. **All premature output comes from the turn path.**

Every reply leaves through `bus.emit('token', …)`. Consumers: voice (`voice/controller.js:449` splits tokens into sentences and pushes each to TTS immediately), chat UI (`ui/chat.js:219` renders live), mini orb. Emission sites in `src/core/orchestrator.js`:

| # | Site | What leaks | Severity |
|---|---|---|---|
| E1 | `streamRound` line 183: `bus.emit('token')` for **every** model token of **every** round | Preamble text in tool-call rounds ("Let me check that for you" + tool call) is spoken before the tool runs. Text of rounds later rejected by a validator is shown/spoken. | **Root cause** |
| E2 | Validators at 558, 576, 584, 595, 607 are all guarded by `source !== 'voice'` | Voice has already spoken the draft, so voice turns skip escalation, claim retry, gave-up retry, describe retry and grounding check. Voice gets the least-checked replies. | High |
| E3 | `bus.emit('retract')` at 572/579/590/601/613 | Text chat shows the bad draft, then wipes it. Visible flicker and proof that output preceded validation. | High |
| E4 | Line 761: voice appends `UNBACKED_FIX` after the false claim was already spoken | User hears a false claim, then a correction. | High |
| E5 | Line 548–551: empty answer → raw last tool result (`capText(lastTool.content, 400)`) emitted as the reply | Unverified, uncomposed tool text reaches the user. | Medium |
| E6 | `voice/controller.js:431–434`: filler `line('working')` after `fillerMs` (1.5 s) when a tool starts and no text has arrived | Canned speech before any result exists. | Medium |
| E7 | `stop()` mid-stream (line 525–531): partial reply saved and already spoken | A half sentence was heard. | Low |
| E8 | `send()` line 203: second message → `BUSY`; voice `sayLine('busy')` | Follow-up is lost; canned line. | Medium |

Sites that emit **after** a decision is made and are correct in timing (they only need to go through the gate for uniformity): fast path (270), clarify ask/decline (348), not-permitted (396), direct tool result (702), confirm question (710).

Race conditions found: none on shared state inside `send()` (single `current` controller). The race is temporal: emission is concurrent with reasoning by construction (E1).

## 2. Stage diagram

```mermaid
flowchart LR
  IN([user message<br/>text / voice / remote]) --> P[1 Perception]
  P --> R[2 Recall]
  P --> I[2b Intent classify]
  R --> F[3 Filtering]
  I --> F
  F --> L[4 Linking]
  L --> PL[5 Planning<br/>commit TurnPlan]
  PL -->|mode=answer / act| X[6 Execution<br/>tool rounds]
  PL -->|mode=clarify / decline / instant| C
  X --> C[7 Composition<br/>draft + validate]
  C -->|validation failed, retries left| X
  C -->|committed| G{{EMISSION GATE<br/>state == COMPOSED}}
  G --> E[8 Emission<br/>text / voice / remote]
  subgraph closed [gate closed: buffer only, nothing visible]
    P; R; I; F; L; PL; X; C
  end
  FU([follow-up mid-turn]) -.->|before first write| SUP[supersede: abort + replan with both]
  FU -.->|after a write ran| Q[queue behind this turn]
```

State machine (one per turn, `src/core/turn/machine.js`):

```
IDLE → PERCEIVING → RECALLING → FILTERING → LINKING → PLANNED → EXECUTING ⇄ COMPOSING → COMPOSED → EMITTING → DONE
any state before COMPOSED → SUPERSEDED | STOPPED | FAILED   (terminal, emit nothing except a composed error outcome for FAILED)
```

Transitions are only legal forward along that list (plus `COMPOSING → EXECUTING` for a validator retry). `emit()` throws `GateClosedError` unless state is `COMPOSED`; it moves state to `EMITTING`. Every transition records `{stage, ms}` on the `turn` bus event.

## 3. Stage contracts

JSDoc in `src/core/turn/types.js`; each converts directly to a TS interface. All stages take `(input, ctx)` where `ctx = { signal: AbortSignal, deadlineMs: number, log }` and must return before `deadlineMs` or resolve to their documented fallback.

```js
/** @typedef {'owner'|'unsure'|'guest'|'remote'} Speaker */
/** @typedef {'text'|'voice'|'remote'} Source */

/** 1 Perception */
/** @typedef {{ sessionId:string|null, text:string, source:Source, speaker?:string, at:number }} RawInput */
/** @typedef {{ turnId:string, sessionId:string, text:string, routeText:string, source:Source, speaker:Speaker,
 *   owner:boolean, answersAsk:string|null, followUp:null|{kind:string,groups?:string[]}, snapshot:object|null }} Percept */

/** 2 Recall (parallel with 2b) */
/** @typedef {{ id:string, kind:'memory'|'context'|'workmem'|'live', text:string, score:number, source:string }} RecallItem */
/** @typedef {{ items:RecallItem[], errors:string[], ms:number }} Recalled */

/** 2b Intent classification */
/** @typedef {{ kind:'chat'|'question'|'command'|'answer'|'cancel'|'correction', groups:string[],
 *   confidence:number, effect:'read'|'write'|'external'|null, via:'rule'|'embed'|'model' }} Intent */

/** 3 Filtering */
/** @typedef {{ kept:RecallItem[], dropped:{id:string, why:'below_floor'|'off_topic'|'stale'|'tainted'|'budget'}[],
 *   intent:Intent }} Filtered */

/** 4 Linking */
/** @typedef {{ memo:string, contextHint:string, workmem:string, gaps:{slot:string, why:string}[],
 *   memoryIds:string[] }} Linked */

/** 5 Planning — the committed plan. Frozen (Object.freeze) once returned. */
/** @typedef {{ mode:'instant'|'answer'|'act'|'clarify'|'decline',
 *   instant?:{ text:string, tool?:string },            // fast path / direct skill, already executed by rule code
 *   question?:string, decline?:string,                // clarify / decline: model-written, see §7
 *   groups:string[], offeredTools:string[], tier:string, model:string|null,
 *   budget:{ rounds:number, tokenCap:number, deadlineMs:number }, reason:string }} TurnPlan */

/** 6 Execution */
/** @typedef {{ callId:string, tool:string, args:object, ok:boolean, changed:boolean|null, effect:'read'|'write'|'external',
 *   text:string, untrusted:boolean, ms:number }} ToolResult */
/** @typedef {{ results:ToolResult[], rounds:number, pendingConfirm:string|null, wroteSomething:boolean,
 *   draft:string|null, stop:'answer'|'cap'|'confirm'|'direct'|'error' }} Executed */

/** 7 Composition */
/** @typedef {{ text:string, claims:{ toolCallId:string }[], figures:{ value:string, toolCallId:string|null }[] }} Draft  // schema-constrained model output */
/** @typedef {{ ok:true, reply:string, record:string, kind:'answer'|'question'|'decline'|'confirm'|'partial'|'error' }
 *   | { ok:false, retry:{ nudge:string, widen:boolean } }} Composed */

/** 8 Emission */
/** @typedef {{ turnId:string, reply:string, kind:Composed['kind'], source:Source }} Emitted */
```

Mapping to today's code (what each stage wraps, so the change is a re-wiring, not a rewrite):

| Stage | Existing code |
|---|---|
| Perception | `send()` 214–255: session load, `speakerOf`, `pendingAsk` merge (`routeText`), `live.snapshot()`, `resolveFollowUp` |
| Recall | `turnContext()` → `assembler.assemble`; `memoryBlock.forTurn`; `workmem.hint`; `liveContext(snap)` |
| Intent | `route()`, `selectGroups()`, `discover.resolveSelection` (gate + interpreter), `toolIndex.find` |
| Filtering | cortex `recall.js` scoring floors, assembler `budgetChars`/`dropped`, `memoryBlock.prune`, `GUEST_DROP`, taint |
| Linking | memo/wm attached to the user message (447, 322), `buildSys()`, `fitWindow` |
| Planning | `fastPath`, `plan()`, discover `act/ask/decline`, `budgetFor`, model resolve |
| Execution | loop 476–734 minus the final answer round; `runRound`, `repairCall`, `progress.step` |
| Composition | the no-tool round + validators (claim, gave-up, describe, grounding, date-stamp strip) |
| Emission | new `gate.emit()` — the only caller of `bus.emit('token')` and `bus.emit('reply')` |

## 4. Enforcing the gate

1. **`streamRound` stops emitting.** It accumulates into a `RoundBuffer` and returns `{ text, toolCalls, usage }`. It may emit `bus.emit('progress', { stage, chars })` (no text) so the UI orb and the voice "thinking" state stay alive.
2. **One emitter.** `src/core/turn/gate.js`:
   ```js
   function createGate({ bus, machine }) {
     return {
       emit(composed) {
         machine.assert('COMPOSED');            // throws GateClosedError otherwise
         machine.to('EMITTING');
         bus.emit('reply', { turnId: machine.turnId, text: composed.reply, kind: composed.kind });
         bus.emit('token', { text: composed.reply });   // compatibility: chat.js, orb, voice splitter keep working unchanged
         machine.to('DONE');
       },
     };
   }
   ```
   Lint guard: a test greps `src/` and fails if `emit('token'` appears outside `turn/gate.js` (same style as `test/syntax.test.js`).
3. **Cancellation.** Every stage gets the turn's `AbortSignal`. `stop()`, supersession, and per-stage deadlines abort it; a buffer that was never committed is dropped. Nothing to retract, so `retract` events go away.
4. **Voice.** `controller.js` subscribes to `reply` (or keeps `token`, which now arrives once). It still splits the committed text into sentences so Piper synthesizes sentence 1 while sentence 2 queues: first audio stays ~one sentence of synthesis after commit.
5. **Validators run for every source.** Remove all `source !== 'voice'` guards (E2) and the voice branch of line 761 (E4).

## 5. Follow-up mid-pipeline

Replace `if (current) throw busyError()` with a per-session turn queue:

- **Before Execution has run any `write`/`external` tool:** abort the running turn (state → `SUPERSEDED`, nothing emitted, its user message stays in history), then run a new turn whose Perception sees both messages (the earlier one is already in the window). This is "actually make it ten".
- **After a write ran:** the side effect cannot be undone. Let the turn finish and emit, then run the follow-up. Reply order is preserved.
- **`cancel` intent** ("never mind", "stop"): abort, emit nothing, no new turn. Replaces `ASK_DROPPED` regex for this case.
- A different session (remote chat vs desktop) still gets `BUSY` today because the provider is single-flight; the queue makes it wait instead, with the remote side's own timeout.

## 6. Test cases

In `test/reply-gate.test.js` now (todo until each change lands; run `node --test test/reply-gate.test.js`):

| ID | Asserts | Fails today because |
|---|---|---|
| G1 | Preamble before a tool call is never emitted; first token after last tool end; emitted == reply | E1 |
| G2 | A rejected draft is never emitted, no `retract` | E1/E3 |
| G3 | Voice gets the claim retry too (3 provider calls) | E2 |
| G4 | `stop()` mid-composition emits zero tokens | E7 |
| G5 | Follow-up mid-pipeline supersedes: turn 1 `{superseded:true}` and emits nothing; one reply; the model saw both messages | E8 (`BUSY`) |
| G6 | Follow-up after a write tool: write runs exactly once; both replies emitted whole, in order | E8 |

To add with the changes: G7 gate unit test (`emit` before `COMPOSED` throws); G8 the `emit('token'` grep guard; G9 per-stage deadline (a hanging recall provider still yields a reply inside the Recall budget); G10 voice controller speaks nothing until `reply` (fake TTS records pushes, assert none before the event).

Existing tests that assert streaming and must be updated: `orchestrator.test.js` "tokens emitted in order" (`['Hel','lo']` → `['Hello']`), "stop() mid-stream: partial reply saved" (partial still saved with `stopped:true`, but not emitted), every test that counts `retract` events, and voice-controller tests that feed tokens incrementally.

## 7. Regex checks → semantic / schema checks

| Today (regex) | Replace with | Cost |
|---|---|---|
| `guard.js` `CLAIMS` / `unbackedClaim` | Composition output is schema-constrained (`Draft`: every action claim cites a `toolCallId`). Validator: each cited id exists, ran, `ok && changed !== false`. Uses the provider's existing `constrain` (Ollama `format` JSON schema). Regex kept only as a fallback when the provider cannot constrain. | 0 extra calls |
| `SOFT_FAIL` on tool text | Tool contract returns `changed: boolean` (most PC/media tools already know). Text regex remains for tools not yet migrated. | 0 |
| `ungroundedFigures` | Draft lists `figures` with source `toolCallId`; validator checks value appears in that result (numeric tolerance as today). | 0 |
| `GAVE_UP`, `REFUSAL` | Intent of the draft via the embedding model already loaded for cortex: cosine to a small labelled set ("refuse / ask to clarify / answer") ≥ threshold. | ~10–20 ms |
| `ASK_DROPPED` | Intent `kind:'cancel'` from 2b | in 2b |
| `router.js` FACT, `discover.js` POLITE/`looksUnsure` | Already backed by the interpreter + embeddings when gated; keep regex as the zero-cost first pass for high-confidence commands (it is the latency win), and send uncertain ones to the embedding classifier rather than the 4 s interpreter. | 10–20 ms vs 4 s cap |
| Stage outputs | Each stage's return validated against its typedef in dev/test (`assertShape`), off in production. | 0 in prod |

Canned strings to remove or derive:

| String | Where | Change |
|---|---|---|
| filler `line('working')` | `controller.js:433` | Remove. Use the chime/orb `thinking` state (non-verbal). |
| `sayLine('busy')` | `controller.js:464` | Gone with §5 (no BUSY). |
| `sayLine('failed'/'noModel')`, `brainFallback`, "I ran out of steps…", `UNBACKED_FIX`, `ASK_TEXT`, `speakerReason` default | various | One `outcome` renderer: Composition gets a structured outcome `{kind:'error', cause, what_ran, what_failed}`; when the model is up it composes the sentence; when the model is down a deterministic renderer states the actual cause. No personality line. |
| raw tool text as reply (E5) | `orchestrator.js:548` | Treat as `partial` outcome composed from results, never the raw text. |
| `null-provider` fixed sentence | `providers/null-provider.js` | Keep as the explicit "no model chosen" status, rendered through the outcome renderer. |
| Internal `NUDGE_*` strings | `orchestrator.js` | Not user-facing; keep. |
| Instant answers, direct tool replies, morning brief | `brain/instant*.js`, `tools/timers.js` `direct`, `brief/` | Keep: computed from the prompt and live state, not pre-written replies. |

## 8. Speed: parallelism, timeouts, caching

Today Recall-side work is sequential: `providerStatus` (283) → `turnContext()` (336) → `resolveSelection` (339) → `promptInfo` (431) → `memoryBlock.forTurn` (446). New order:

```
Perception ──► Promise.all([
                 providerStatus (cached),
                 promptInfo (cached),
                 assembler.assemble,          ─┐ Recall
                 memoryBlock.forTurn,          ─┘ (forTurn takes the assembler hint as optional; start both, pass when ready)
                 intent: rule pass → embedding classifier → interpreter only if still unsure
               ]) ──► Filtering ──► Linking ──► Planning
```

Per-stage deadlines (abort → documented fallback, never a hang):

| Stage | Target p50 | Deadline | Fallback on deadline |
|---|---|---|---|
| Perception | 5 ms | 50 ms | none (pure) |
| Recall (parallel) | 150 ms | 400 ms (assembler already 300 ms per provider) | empty items |
| Intent | rule 1 ms / embed 20 ms / interpreter 900 ms | 1500 ms (today `BUDGET_MS` = 4000) | rule result |
| Filtering + Linking | 10 ms | 50 ms | unfiltered top-k |
| Planning | 5 ms (rules) | 50 ms | plain `answer` plan |
| Execution, per model round | 600–1200 ms | `timeoutMs` 60 s idle (keep), plus turn deadline 20 s | `partial` outcome |
| Execution, per tool | 50–800 ms (web up to 3 s) | per-tool contract timeout | tool error result |
| Composition | 0.8–1.5 s (≈40 tokens) | inside turn deadline | `partial` outcome |
| Validation | 5–20 ms | 100 ms | accept draft, log |
| Emission (text) | 5 ms | — | — |
| Emission (voice, first audio) | 250–400 ms (Piper first sentence) | — | — |

Expected totals (owner, warm model). Model figures are **assumptions** for a local 7–8B model at 40–60 tok/s; confirm with the existing `turn` event (`ms`, `tps`) and `scripts/orchestration-bench.js`:

| Turn type | Today (first visible text) | Gated (reply visible) |
|---|---|---|
| Instant / fast path | ~50 ms | ~50 ms (unchanged) |
| Chat, no tools | ~0.6 s first token, ~1.5 s complete | ~1.3–2.0 s |
| One read tool | ~0.6 s (preamble!) / ~2.5–3.5 s complete | ~2.5–3.5 s |
| Voice, one tool, add STT end→text ~1.0 s (measured p50, `eval/voice/p4-latency.json`) | first audio ~1.6 s (premature) | first audio ~3.8–4.9 s |

The honest trade: gating removes token-to-speech overlap, so voice first audio on a model-composed reply moves later by roughly the composition time (≈0.8–1.5 s). It is partly paid back by the parallel Recall (saves ~200–500 ms on owner turns) and the cheaper intent path (saves up to several seconds when the interpreter would have run).

Safe caches: `providerStatus` (TTL 5 s, invalidate on `modelfail`), `promptInfo` hardware part (process lifetime), query embedding (LRU 256, key = normalized text), capability cards / tool index (rebuild on registry change), system prompt text (already stable for the Ollama KV cache). **Not** cached: memory recall across turns (a correction must take effect), live state, any tool result, anything across speakers.

## 9. Prioritized change list

| P | Change | Files | Tests |
|---|---|---|---|
| P0 | Turn state machine + emission gate; `streamRound` buffers; all 8 `token` emit sites (lines 183, 270, 348, 396, 551, 702, 710, 761) route through `gate.emit`; delete `retract` emits; validators for every source | new `src/core/turn/machine.js`, `src/core/turn/gate.js`, `src/core/turn/types.js`; `src/core/orchestrator.js` | G1, G2, G4, G7, G8; update orchestrator tests |
| P1 | Voice speaks on commit; remove filler; remove line-761 voice correction | `src/core/voice/controller.js` | G3, G10; voice-controller tests |
| P1 | Chat UI: drop `retract` handling, show a "thinking" stage label from `progress` events | `src/ui/chat.js`, `src/core/bridge.js` (add `reply`/`progress` to `PUBLIC_FIELDS`, no text) | UI smoke |
| P2 | Per-session turn queue + supersession; remove `BUSY` paths | `orchestrator.js`, `voice/controller.js`, `main/ipc.js`, `main/main.js` (remote brain) | G5, G6 |
| P3 | Parallel Recall + per-stage deadlines; interpreter budget 4000 → 1500 ms | `orchestrator.js` → extract `src/core/turn/stages/{perceive,recall,plan}.js`; `skills/intent.js` | G9; `scripts/orchestration-bench.js` before/after |
| P4 | Schema-constrained composition (`Draft` with claims/figures) + `changed` in tool contract; regex as fallback | `brain/guard.js`, `tools/constrain.js`, `skills/toolcards.js`, `tools/*.js` | guard tests, `tool-intelligence-eval` |
| P5 | Outcome renderer replaces fixed error/fallback lines | new `src/core/turn/outcome.js`; `remote/chat.js`, `controller.js` | per-outcome tests |
| P6 | Embedding intent classifier for GAVE_UP/REFUSAL/cancel | `skills/intent.js`, `cortex/embedder.js` | `intelligence-eval` |
| P7 | Extract remaining stages to `src/core/turn/stages/*` with typed contracts; `.d.ts` generation via `tsc --allowJs --declaration` | `src/core/turn/**` | shape assertions |

P0 alone fixes the reported symptom. P0–P2 are each one PR and leave every existing feature working; P3+ are optimization and cleanup.
