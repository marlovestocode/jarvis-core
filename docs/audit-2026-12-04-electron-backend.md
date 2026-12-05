# Electron backend audit, 2026-12-04

Scope: everything outside the renderer: the Electron main process (`src/main`), the preloads, IPC, the windows, the tray, the
child processes and the in-process servers started from `src/main/main.js`. Branch `claude/project-thread-hwk4oi`, cut from
`origin/main` at 1b087ed. StockMan internals (`src/core/stockman`) were **not** audited: the vault rules require reading its
438 KB changelog first. Only its process as seen from outside is listed.

## 1. Inventory

No packaging config (no electron-builder or forge): `npm start` runs `electron .`, entry `src/main/main.js`. No `utilityProcess`
and no `worker_threads` anywhere.

**Main-process files** (`src/main`): `main.js` (wiring, app lifecycle: `second-instance`, `window-all-closed`, `will-quit`,
`web-contents-created`), `windows.js` (chat and settings `BrowserWindow`s), `mic.js` (hidden mic window, `ipcMain.on mic:*`),
`ipc.js` + `memory-ipc.js` + `routines-ipc.js` (`ipcMain.handle`, about 50 channels), `preload.js` (`window.jarvis`),
`preload-mic.js` (`window.micBridge`), `tray.js`, `hotkeys.js` (`globalShortcut`), `startup.js` (schtasks / Run key), `crash.js`
(`uncaughtException`, `unhandledRejection`), `guard.js` (blocks navigation and popups), `checks.js`, `selftest.js` (dev only).
All windows use `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`. The default session grants only `media`,
and only to `file:` pages.

**In-process servers and timers** (started by main.js): `core/bridge.js` (HTTP + SSE on 127.0.0.1:47801..47806),
`core/media/ytmusic-link.js` (WebSocket on 127.0.0.1:47830), the cortex flush, memory idle tick, memwatch, metrics sampler,
monitors, scheduler, proactive engine, Discord bot poll, home-weather refresh. Each has a stop or close in `ctx.onQuit`
(`main.js:677`) except the home-weather interval (unref'd, see M5).

**Processes, measured on the live instance** (started 17:08 local, sampled 17:18 and 17:26):

| Process | How it starts | WS / private MB | Handles |
|---|---|---|---|
| main (electron.exe) | `electron .` | 163-186 / 176-198 | 1329 → 1333 |
| chat renderer | `ensureChat()` at ready | 102-117 / 81-87 | 348-351 |
| mic renderer (hidden) | first `mic.start()` (wake word on) | 47-80 / 52-55 | 378 |
| GPU, network, audio helpers | Chromium | 41, 27, 39 | |
| kokoro-worker.js | `fork`, first sentence | 532-637 / 698-702 | 386-392 |
| stockman worker.js | `fork` (plugin) | 76 / 81 | 245 |
| media-host.ps1 | `spawn`, warmed at startup | 24-47 / 66 | 611-628 |
| pc-host.ps1 | `spawn`, boot stage | 52-85 / 84-89 | 702-708 |
| whisper-server.exe | `spawn`, voice boot stage | 66-223 / 1297 | 273 |
| speech-host.ps1, kiwix-serve.exe, piper.exe | lazy, not running now | | |

Handle counts did not grow between the two samples, but the owner used voice in between, so this is not a clean idle leak test.

## 2. Findings, ranked

Leaks first, then resource drains, then minor waste. "Fixed" means changed on this branch.

### L1. A crashed renderer is never released or rebuilt (fixed)
- **Where:** `src/main/windows.js:24-40` and `:61-71`; `src/main/mic.js:20-29`.
- **Cause:** nothing listens for `render-process-gone`. A crashed page leaves its `BrowserWindow` alive, so `ensureChat()`,
  `showSettings()` and the mic's `ensure()` keep returning the dead window.
- **Impact:** after a chat crash the chat stays blank until JARVIS restarts. After a mic-page crash, mic, wake word and all
  speech stop until restart; every sentence `play()`s into the dead page and waits out its guard (length + 3 s); no
  status is reported, so the UI still shows the mic as fine.
- **Fix:** destroy the crashed window. The chat and settings windows are rebuilt on the next open. The mic fails its waiting
  sounds at once, reports a mic failure (same path as a failed device), and builds a fresh page after the existing back-off
  (2 s doubling to 60 s), so a page that crashes as it loads cannot loop.
- **Verified:** in real Electron 45 (scratch harness, `forcefullyCrashRenderer()`, no mic opened). Old code: chat window kept,
  `ensureChat()` returned the dead one, live renderers after the crashes 0, the pending 4 s sound "resolved" after 6.8 s.
  New code: both windows rebuilt, renderers back to 2, the sound failed in 5 ms with "the mic page stopped", status
  `{ ok: false, reason: 'the mic page stopped (crashed)' }`. Unit tests in `test/mic-backoff.test.js` and
  `test/mem-budgets.test.js` fail on the old code.

### L2. `settings:capture` adds a `closed` listener on every capture (fixed)
- **Where:** `src/main/ipc.js:112` (before the fix).
- **Cause:** each time a hotkey field starts capturing, `windows.settings.once('closed', ...)` is added. They only go away when
  the window closes.
- **Impact:** small: one closure per capture while Settings stays open. Past 10, Node prints a MaxListeners warning.
- **Fix:** one listener per settings window. Test: 20 capture cycles add 1 listener, and closing mid-capture still restores
  the hotkeys.

### M1. Synchronous `schtasks`/`reg` calls on the main thread (fixed)
- **Where:** `src/main/startup.js:9` (`execFileSync`), run 4 s after ready (`main.js:751`) and on every settings save that
  changes `startAtLogin` (`ipc.js:87`).
- **Cause:** with the scheduled task present (it is, here) one apply runs up to four commands in a row: query, change,
  query XML, `reg delete`.
- **Impact:** the main thread is frozen for all of them; mic frames, IPC and the UI wait. Measured on this PC: `schtasks
  /Query` 41 ms, `/Query /XML` 32 ms, `reg query` 30 ms. The `/Change` calls were not timed (they modify the task).
- **Fix:** `execFile` promisified, `apply()` is async, and `ctx.applyLogin` queues applies so two never interleave and each
  reads the config when it runs. Tests updated to async fakes.

### M2. `whisper-server.exe` and `kiwix-serve.exe` are orphaned if the main process dies hard (not changed)
- **Where:** `src/core/voice/whisper.js:55`, `src/core/knowledge/kiwix.js:255`.
- **Cause:** they are killed in `ctx.onQuit` (clean quit and `uncaughtException`), but a hard kill (Task Manager, a native
  crash) skips that. The PowerShell hosts exit when stdin closes, and the forked workers exit on `disconnect`, but these
  two native servers keep running.
- **Impact:** whisper keeps ~1.3 GB private memory (and VRAM in GPU mode) and port 47810. The next start's `waitUp()` sees
  the orphan answer, while its own server fails to bind and exits, so each later `ensure()` spawns another one that fails.
  `close()` can never kill the orphan.
- **Unconfirmed in practice:** no orphan is running now and the log since 2026-11-22 has no restart pattern that points to
  one. Fix options for later: a pid file per server checked at start, or a Windows Job object.

### M3. Discord remote chat polls every 4 s (not changed)
- **Where:** `src/core/net/discord-bot.js:25,93`. About 21,600 HTTPS requests a day while `online.alerts` is on.
- The event-driven route is Discord's Gateway WebSocket, which is a new outbound host and needs the owner's OK on the
  allowlist. Not changed.

### M4. Mic frames cross IPC 50 times a second while the wake word is on (not changed, by design)
- **Where:** `src/ui/mic-worklet.js:5-16`, `src/main/mic.js:35`. 640-byte frames, VAD and wake-word buffering in the main
  thread. `core/metrics/lag.js` already measures this before a planned move to a `utilityProcess`. No change.

### W1. `play()` waited for the mic page by polling every 20 ms (fixed)
- **Where:** `src/main/mic.js:89-99` (before). Each concurrent `play()` ran its own 20 ms loop for up to 10 s.
- **Fix:** `mic:ready` wakes the waiters; one 10 s timeout each. The existing "gives up after 10 s" test still passes, and a
  new test checks nothing is sent before ready.

### W2. Every bus event is also sent to the Settings window, which never listens (not changed)
- **Where:** `src/main/main.js:726`, `src/main/windows.js:73-78`. `settings.js` never calls `onEvent`. Only while Settings is
  open, so the cost is small; left alone so a later listener in Settings still works.

### W3. Home-weather interval is not stopped at quit (not changed)
- **Where:** `src/main/main.js:260`. It is `unref`'d and the process exits, so nothing leaks. Noted for completeness.

### W4. Synchronous log writes (not changed)
- **Where:** `src/main/main.js:137-160`: `existsSync` + `statSync` + `appendFileSync` per line. The live log averages about
  400 lines a day (4,831 lines since 2026-11-22), so this costs nothing measurable.

### Bug found on the way: speaker IPC handlers lost their arguments (fixed)
- **Where:** `src/main/ipc.js:97,101,103` (before). `h()` already drops the IPC event, but `speaker:enroll`,
  `speaker:finish` and `speaker:remove` were written as `(_e, o)`, so the renderer's payload landed in `_e`.
- **Impact:** "add another person" (`append: true`) **replaced** every enrolled voice instead (a `voiceprint.json.bak` copy
  was kept), the name typed for the voice was ignored, and Settings → forget one voice removed nothing.
- Not a resource issue; fixed because it is a confirmed IPC payload bug in scope. Test in `test/ipc.test.js`.

### Checked and clean
Bus listeners added per turn are removed (`orchestrator.js:292/820`, `voice/controller.js:233-241`). The bridge, ytmusic link,
cortex, memory, metrics, memwatch, presence, monitors, scheduler and every child-process wrapper clear their timers and kill
their child on close. The speech, media and pc hosts restart once and then give up; kokoro gives up after 3 quick exits.
Silero and the speaker model load lazily. `preload.js` returns an unsubscribe for each listener. Session list reads are
indexed in memory.

## 3. Verification
- `npm test`: 3825 tests, 3825 pass, 0 fail (baseline before the changes: 3820 pass).
- Real-Electron crash harness, old vs new code: see L1.
- `npm run typecheck`: **not run**. `@types/node` is not installed in this PC's `node_modules`, so `tsc` stops at TS2688 on
  `main` too. Not a regression; installing dev dependencies was out of scope.
- Not done: no live run of JARVIS on this branch (the live instance was not stopped), no `/Change` timing.
