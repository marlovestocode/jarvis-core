# Context quality and resource leak audit (2026-12-04)

Data: the newest 150 user turns in `%APPDATA%\jarvis-core\history` (2026-11-19 to 2026-12-04, 1,396 turns in all), the per-turn
`turn` rows in `metrics/*.jsonl` (604 rows with real `promptTokens`), `jarvis.log`, Ollama's `server*.log`, a read-only copy of
`cortex.db`, and the live process table. Nothing on the PC was changed except three temp folders this audit made itself.

## 1. What the turns show

| Outcome (150 turns) | Turns | Examples |
|---|---|---|
| A tool should have been called and was not | 14 (9%) | "Take me to the most interesting planet" (said "taking you to Mars", no `globe_focus`); "take me to america"; "What's on my screen right now?" answered from old chat; "What's playing right now?" answered "Nothing" without `media_status`; "Give me stock information" offered to check the tickers in its memory block instead of calling a tool |
| Silent reply: Ollama reported "not running" | 9 log lines (5 in this window) | "What's the weather like today?", "Take me to Tel Aviv", "hello" |
| Stopped by the user or superseded | 8 | not a fault |
| Memory block attached | 17 | 7 unrelated to the ask (41%): "What's 9+10?", "Take me to Israel" and two tab requests got StockMan tickers; a folder path got "YouTube Music" |
| Old chat leaking into the answer | at least 6 | "hey wassup" → "checking the Cowboys' schedule"; a contract-letter request answered with StockMan trade counts; the figure-guard sentence "I do not have access to a figure of 450,000" repeated on four globe turns in a row |

Speaker check: 33 of the 150 turns (22%) were the owner marked `unsure`. An unsure turn gets no memory recall and no interpreter
routing, so it runs on the keyword router alone; several misses above are unsure turns.

## 2. Context size per turn (measured)

From the metrics rows (real Ollama `prompt_eval_count`), `num_ctx` is 8192 for `jarvis-worker`:

| | p10 | p50 | p90 | max |
|---|---|---|---|---|
| Prompt tokens, all turns | 2,126 | 4,995 | 7,455 | 8,038 |
| Voice, deep tier (282 turns) | | 5,840 | | 7,719 |

Rebuilding the 150 turns with the real prompt builder, tool runner and window code: system prompt 7.9k chars at p50 (about 2,000
tokens, 44% of the prompt), tool definitions about 1,500 tokens (32%), chat history 23% on average but up to about 4,000 tokens.
The user's own request is under 1% of what the model reads, and it is not the last thing it reads: the memory block, the
"Recent results" block and the time stamp come after it. Time from speech to first token is 8.5 to 14 s on long chats (log).

## 3. Root causes (ranked)

1. **The chat window has no recency limit.** `fitWindow` (orchestrator.js) keeps every earlier message of the session, newest
   first, until 8192 tokens are full. A voice session lasts all day, so a question about Venus carries the CPU alerts, the morning
   brief, StockMan answers and the last forty turns. Proactive messages (CPU, temperature, StockMan, the brief: 22% of all saved
   messages) go to the model as if JARVIS had said them in the conversation. Old answers to the same question ("what's playing")
   are then repeated instead of calling the tool, and old phrasing is copied.
2. **The current request is buried.** The user message is sent as request, then memory block, then working memory, then the
   time stamp. A 4B model weighs the end of the prompt most.
3. **Recall pads short messages with the previous one.** `memory/block.js` appends the previous user message when the new one has
   under three content words, so "What's 9+10?" after a stock question recalls stock tickers. Confirmed by replaying recall on a
   copy of `cortex.db`: the padding alone produced the ticker block for "What's 9+10?" and "Take me to Israel".
4. **"Ollama is not running" is often a slow `/api/tags`.** Ollama's log shows `GET /api/tags` returning after 4.19 s at the
   moment of a failed turn (system RAM 2.8 GiB free). The provider times out at 4 s, marks Ollama down, and the backoff refuses the
   next turns too, though the model is loaded and serving.
5. **The memory store is mostly StockMan tickers.** 95 of 97 active entities are "XYZ (stock, traded by StockMan on paper)",
   written by the StockMan cortex sync; any message with "stock" pulls five of them. The only two active facts are profile-tier
   instructions ("check the current playing media skill instead of relying on context", "always reference the skill...") that
   ride in every system prompt. (StockMan code: needs the vault process; not changed here.)
6. **System prompt size.** About 2,000 tokens of rules every turn; the song-picking and secret-pick rules (1,600 chars) ride on
   every media turn, the voice style line is 1,578 chars.

## 4. Resources

- **The ~743,000 temp items** came from the test suite. A plain `node --test "test/**/*.test.js"` leaves 1,314 folders and 3,833
  entries (33 MB) in `%TEMP%` (measured with `%TEMP%` pointed at a scratch folder): 97 of 125 test files that call `mkdtempSync`
  never remove the folder; the worst is `test/helpers/tool-deps.js` (200 folders per run, also used by eval scripts). About 200
  full runs across agent worktrees gives the count. It recurs on every run that is not wrapped. `%TEMP%` holds 60 items now; the
  only Jarvis leftover is `jarvis-eval-main-ad64483` (266 entries, 2 Dec).
- **Uncommitted fix in the main checkout:** `scripts/test.js` (per-run `%TEMP%` and a sweep) and an `npm test` change to run it
  exist only as uncommitted edits on `feat/jarvis-audit-pass`; direct `node --test` runs still leak. F5 below is independent of
  it; if `scripts/test.js` is kept, its `node --test` call should also pass `--require ./test/helpers/tmp-cleanup.js`.
- **Runtime temp files are cleaned:** STT WAVs, screenshots for the vision model and Piper WAVs are all removed in `finally` or by
  age. No leak found.
- **Timers and children:** every runtime `setInterval` is cleared or `unref`'d; host processes are closed in `onQuit`. Live check:
  Jarvis main 95 MB, renderers 380 MB, whisper-server 50 MB, handles stable (234 to 1,334 per process).
- **GPU:** 5.7 of 8 GB used; `jarvis-worker` 3.2 GB with a 30 min keep-alive; vision model leaves after 1 min; the embedder runs on
  CPU. Ollama's global `OLLAMA_CONTEXT_LENGTH=8192` also asks 8192 of `nomic-embed-text` (trained on 2048; warning in the log).
- **RAM pressure:** eight `jarvis-desktop\tools\*-bridge.js` node processes (about 470 MB) start at login, outside this repo.

## 5. Fix plan

| # | Fix | Where | Status |
|---|---|---|---|
| F1 | History window: turns before a pause of more than 30 min are not sent, at most 24 earlier turns; proactive alerts are sent only when said since the user last spoke (all stay in the saved chat). Switch: `intelligence.history: false` | orchestrator.js | this PR |
| F2 | Current request last: memory and working-memory blocks first, then `Request: <text>`, then the time stamp | orchestrator.js | this PR |
| F3 | Recall pads a short message with the previous one only when it reads as a follow-up (connector, pronoun, or one or two plain words) | memory/block.js | this PR |
| F4 | A `/api/tags` timeout keeps the cached model info and never marks Ollama down; with no cache the turn says "Ollama is busy" (not a model failure) | providers/ollama.js | this PR |
| F5 | Test temp folders removed at exit (`--require test/helpers/tmp-cleanup.js` in `npm test`; `tool-deps.js` loads it too, for eval scripts) | test/helpers, package.json | this PR |

Measured on the same 150 turns with F1: history sent at p50 falls from 1,225 to 292 characters, p90 from 10,636 to 7,817 (the
long sittings stay; the cut removes earlier sittings), and every proactive alert from before the last user turn is gone. F5: a full
`npm test` leaves 15 folders in `%TEMP%` instead of 1,314 (the rest hold SQLite files still open at exit). The full suite passes
(3,808 tests) and the det eval gate holds against `baseline-det.json`.
| F6 | Song-picking and secret-pick rules only when the request asks for picks | brain/prompt.js | proposed |
| F7 | StockMan tickers out of general recall (or one summary entity) | StockMan cortex sync | needs vault process and owner OK |
| F8 | Review the two profile facts in Settings > Memory | owner | owner action |
| F9 | Speaker `unsure` rate 22% for the owner: re-enrol or adjust the threshold | voice/speaker, config | owner decision (trust path) |
| F10 | Delete `%TEMP%\jarvis-eval-main-ad64483` | owner's PC | ask first |
