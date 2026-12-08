<div align="center">

# J.A.R.V.I.S. Core

**A private, local-first AI assistant for one Windows PC.**
Talk to it by voice or chat. It thinks with a local language model on your GPU, acts through 120+ tools, remembers what matters, and keeps everything on your machine.

[![CI](https://github.com/marlovestocode/jarvis-core/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/marlovestocode/jarvis-core/actions/workflows/ci.yml)
![Platform](https://img.shields.io/badge/platform-Windows%2010%20%7C%2011-0078D6?logo=windows&logoColor=white)
![Electron](https://img.shields.io/badge/Electron-45-47848F?logo=electron&logoColor=white)
![Node](https://img.shields.io/badge/Node-22.13%2B-339933?logo=node.js&logoColor=white)
![Model](https://img.shields.io/badge/LLM-Ollama%20(local%20only)-000000?logo=ollama&logoColor=white)
![Tests](https://img.shields.io/badge/tests-3%2C797%20passing-brightgreen)

[What it does](#-what-it-does) ·
[How it works](#-how-it-works) ·
[Tool reference](#-tool-reference) ·
[Setup](#-setup) ·
[Safety](#-safety-model) ·
[Roadmap](#-roadmap)

</div>

---

## ✦ At a glance

| | |
|---|---|
| 🎙️ **Voice first** | Wake word ("Jarvis"), push-to-talk, Silero VAD, GPU Whisper speech-to-text, a Kokoro British neural voice, barge-in, and an optional speaker gate so only your enrolled voice is obeyed. |
| 🧠 **Local brain** | Any [Ollama](https://ollama.com) model on `127.0.0.1`. A router sends small talk to a fast path and tool requests to the main model; remote Ollama hosts are refused in code. |
| 🛠️ **Real actions** | 24 skill groups: music, timers, PC and window control, files with undo, hardware stats, weather, news, Wikipedia, live questions about the globe (how many planes, ships, quakes or fires; it says when the data is old), web, math, lists, screen reading, multi-step tasks, routines, and more. |
| 🗂️ **Memory** | The *cortex*: one local SQLite graph of facts, chat summaries, entities and events, with embeddings and spreading-activation recall. |
| 📈 **StockMan** | A plugin that runs a market-data and paper-trading research engine in its own process. Paper only: there is no live-money route. |
| 🛡️ **Guard rails** | Taint tracking for outside text, confirm-before-act on risky tools, a claim guard against invented actions, a network allowlist, and memory that refuses secrets. |
| 🖥️ **Desktop link** | A local event stream drives the 3D wallpaper, palette and sounds in the companion repo [jarvis-desktop](https://github.com/marlovestocode/jarvis-desktop). |
| 📱 **From your phone** | Optional Discord DM bridge: read-only questions, the hourly StockMan report, and a pause switch. Or the Jarvis phone app: an installable web app over your private Tailscale tunnel, paired by code, opened with the phone's fingerprint or PIN, strangers refused, logged and blocked (Settings → PHONE). Hold-to-talk with replies in Jarvis's own voice (a guess Whisper is unsure of is shown for you to fix, not acted on), photos, weather where you are, a trip globe that plans and draws your drive, a News screen with sections from your own feed sites, home tiles with presets, and push alerts that carry no words. |

> **Privacy in one line:** the model, speech, memory and data all live on your PC. The only network calls are allowlisted lookups (weather, news, Wikipedia, lyrics, market data) and web search, and they carry the question, never personal data. Web search may read any public page a search just returned (https only, no cookies or logins, logged in `web-activity.jsonl`). The phone app's optional push alert is an empty ping through Google; the words stay on your PC.

---

## ✦ What it does

### Talk to it

| Do this | To |
|---|---|
| <kbd>Ctrl</kbd> + <kbd>Space</kbd> | open the chat window |
| <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Space</kbd> | push-to-talk |
| say **"Jarvis"** | talk hands-free (turn the wake word on in Settings → Voice) |
| say **"Jarvis"** while he speaks | interrupt him |
| tray → **Settings** | model, your name and city, voice, knowledge sources, monitors, routines, hotkeys, startup |
| tray → **Analytics dashboard** | the analytics page: latency, tool success, memory, event-loop lag |
| tray → **StockMan dashboard** | the live StockMan page |
| tray → **Web activity log** | every search and page fetch the web tools made |

Things to try: *"what's my GPU temperature"*, *"play something by Daft Punk"*, *"set a timer for 10 minutes"*, *"what's the weather tomorrow"*, *"who was Ada Lovelace"*, *"find my biggest files in Downloads"*, *"split Chrome and VS Code side by side"*, *"what's on my screen?"*, *"add milk to the grocery list"*, *"remember that I prefer Celsius"*, *"run diagnostics"*.

### Highlights

- **⚡ Fast path.** Confirmations ("yes, do it"), memory commands, the morning brief, routines and common media commands never reach the model. They answer in milliseconds.
- **☀️ Morning brief.** "Morning brief" (or the first wake of the day) gives a short, spoken rundown: weather now and today, rain only when it matters, two or three fresh headlines, your next timers, and the battery only when it is low. Never during quiet hours or Do not disturb.
- **🔁 Routines.** Build named routines in Settings → Routines (close apps, open apps, focus assist, volume, output device, brightness, night light, Bluetooth, power plan, music). Say "game mode" to run one. JARVIS snapshots what it changes, so "undo game mode" puts it all back for up to 7 days. Apps are closed politely, never by force.
- **🧩 Multi-step tasks.** `task_run` turns a job into a stored plan of tool steps with checks; it runs detached, can be paused, resumed, cancelled or re-planned, and announces itself when it ends.
- **🔔 Proactive monitors.** Opt-in heads-ups: timers soon, CPU/RAM/disk/temperature thresholds, followed teams, low battery, finished tasks. Severe-weather alerts and the StockMan watch are on by default. Quiet hours, a chime, a cooldown and a per-hour cap keep him polite.
- **👁️ Screen vision.** "What's on my screen?" reads the front window's text first (Windows UI Automation, milliseconds, no GPU). Only when that text is thin, or the question is about how something looks, does it send one shrunk screenshot to the main local model, which can see images.
- **🌍 Globe control.** `globe_focus` flies the wallpaper globe to any city, the Moon, the Sun, any planet or the whole solar system, with real positions and distances.
- **🎵 Music that knows you.** YouTube Music search, queue, likes and your own playlists (add and remove with undo), plus a private listening log: top artists, skips, replays, when you listen most.

---

## ✦ How it works

### One turn, end to end

```mermaid
flowchart TD
    U([You: voice or chat]) -->|voice| V[Wake word → Silero VAD → Whisper on GPU]
    U -->|chat| O
    V --> O[Orchestrator]
    O -->|confirm · memory · brief · routines · media| F[[Fast path: no model]]
    O --> P[Turn pipeline<br/>perceive → intent → recall → plan → skills]
    P --> R{Router}
    R -->|small talk| M1[Fast model]
    R -->|needs tools| S[Pick top skill groups]
    S --> M2[Main model, streaming]
    M2 <-->|tool calls| T[Tool runner<br/>timeouts · abort · taint · confirm · journal]
    M1 --> G
    M2 --> G[Reply gate + claim guard<br/>no 'I did X' without a real tool result]
    F --> OUT
    G --> OUT([Chat window · Kokoro voice · wallpaper events])
```

1. **Perceive.** The voice controller (an 11-state statechart) turns speech into text, or the chat window sends it. A live-state snapshot (what is playing, recent tools, front window if allowed) is attached.
2. **Fast path.** Plain code answers confirmations, memory commands, routines, the brief and common media commands.
3. **Pipeline.** Nine stages with a time budget (voice 20 s, text 60 s, remote 90 s) recall memories, read intent and select the 1 or 2 skill groups the request needs. Groups not loaded are still listed, and `more_skills` loads one on demand, so the prompt stays small on an 8 B model.
4. **Model ⇄ tools.** Ollama streams the reply; tool calls run through the registry, which validates arguments (and repairs a bad call with a schema-constrained decode), enforces risk levels, aborts on timeout, and journals every effect.
5. **Gate and guard.** Nothing is spoken until the reply is committed. A reply that claims an action no tool performed is corrected before it is shown or saved.
6. **Out.** Text to the chat window, speech to Kokoro (sentence by sentence while the rest is still being written), and structural events to the wallpaper bridge.

### The parts

```mermaid
flowchart LR
    subgraph Electron main process
      MAIN[main.js<br/>composition root] --> ORCH[orchestrator +<br/>turn pipeline]
      ORCH --> REG[tool registry<br/>24 skill groups]
      ORCH --> CORTEX[(cortex.db<br/>memory graph)]
      MAIN --> VOICE[voice controller<br/>statechart]
      MAIN --> BRIDGE[bridge :47801<br/>SSE + dashboards]
      MAIN --> PLUG[plugin host]
    end
    PLUG --> SM[[StockMan worker<br/>child process<br/>stockman.db]]
    VOICE --> ENG[[whisper-server · Kokoro worker<br/>Silero · WeSpeaker]]
    REG --> HOSTS[[PowerShell hosts<br/>PC · media · speech]]
    REG --> EXT[[Chrome extension<br/>:47830]]
    ORCH --> OLL[[Ollama<br/>127.0.0.1:11434]]
    BRIDGE --> WALL[[jarvis-desktop<br/>wallpaper]]
```

| Area | Where | What it holds |
|---|---|---|
| Composition root | `src/main/main.js` | builds one `ctx`, wires every part, boot stages, quit hooks |
| Turn loop | `src/core/orchestrator.js`, `src/core/turn/` | fast path, pipeline stages and budgets, router, model arbiter (voice > text > remote > background), per-session queue, reply gate, validator policy |
| Prompt | `src/core/brain/` | prompt rules ([why each exists](docs/jarvis-prompt-rules.md)), router, claim guard, math/units/dates |
| Tools | `src/core/tools/`, `src/core/skills/<group>/` | tool bodies with `risk`, `untrusted`, `effect` flags; groups in `skills/index.js` `ORDER` |
| Memory | `src/core/cortex/`, `src/core/memory/` | SQLite graph with provenance, weighted edges, embeddings (`nomic-embed-text`), consolidation, daily backups and a restore check |
| Voice | `src/core/voice/` | statechart, Whisper, Kokoro, Piper, Silero VAD, speaker ID, Windows speech fallback, spoken-text polish and dialect |
| Plugins | `src/core/plugins/` | manifest + host: a plugin declares tools, groups, events, routes, health and boot stage. StockMan and Lists use it |
| Network | `src/core/net/` | one fetch policy: exact-host allowlist per source, public-IP checks, size caps, cache, retry |
| Live picture | `src/core/livestate/`, `src/core/context/` | metadata-only "what is happening now", working memory, context assembly |
| Desktop | `src/core/bridge.js` | SSE event stream, cortex shape for the wallpaper, radar frames, analytics and StockMan pages |
| UI | `src/ui/` | chat, settings, mic, dashboards: plain HTML/CSS/JS with a shared HUD kit, no framework |

---

## ✦ Tool reference

Each group loads only when a request needs it. Tools marked **⚠** ask for your spoken or typed "yes" first; **↩** means the change is journaled and can be undone.

<details open>
<summary><b>Core, time and self</b></summary>

| Group | Tools | What they do |
|---|---|---|
| `core` | `get_time`, `jarvis_status`, `more_skills`, `find_tools`, `task_run`, `task_control` | time and date, JARVIS's state, load another group, search the tool index, run and steer multi-step tasks |
| `self` | `self_diagnostics`, `skills_list`, `self_config`, `self_log`, `analytics_summary`, `open_dashboard` | live health checks of every subsystem, what he can do, version and settings, recent errors, latency and lag analytics |
| `memory` | `remember`, `forget_memory`, `recall_chats`, `memory_about`, `memory_list` | store and forget facts about you, recall past chats, list what he knows |
| `monitors` | `monitor_set` | turn proactive heads-ups on or off and set their thresholds |
| `routines` | `routine_close` + the routine fast path | run, undo and manage saved routines |

</details>

<details>
<summary><b>Music and media</b></summary>

| Group | Tools | What they do |
|---|---|---|
| `media` | `media_control`, `media_status`, `youtube_music` | play, pause, skip, seek and volume for whatever Windows is playing; search, play and queue on YouTube Music |
| `ytmusic` | `ytm_library`, `ytm_play_library`, `ytm_playlist_edit` ↩, `music_stats` | your playlists and liked songs, add and remove songs with undo, listening stats and "surprise me" picks |
| `lyrics` | `get_lyrics`, `find_song_by_lyric` | lyrics (LRCLIB, Genius) and naming a song from a remembered line |

</details>

<details>
<summary><b>Time, lists and knowledge</b></summary>

| Group | Tools | What they do |
|---|---|---|
| `timers` | `set_timer`, `set_alarm`, `set_reminder`, `list_timers`, `cancel_timer` | spoken when they fire, kept across restarts |
| `lists` | `list_add`, `list_show`, `list_remove`, `list_clear` ⚠, `list_add_usual`, `list_price`, `price_check`, `price_record` | named lists: grocery, todo, shopping; "add my usual", what a list costs at your usual stores, and item prices from your own receipts (`src/core/prices`) |
| `phone` | `phone_card` | up to 4 short lines shown first on the phone app's weather card, for a while (only when the phone is set up) |
| `knowledge` | `get_weather`, `weather_alerts`, `weather_threat`, `news_headlines`, `sports_scores`, `lookup_knowledge`, `read_article`, `globe_focus` | weather (with rain start/stop times, the official NWS forecast and forecasters' discussion, and which models disagree) and severe-weather threat with the SPC outlook, headlines from your feeds, scores for followed teams, Wikipedia (offline via Kiwix, or online), and the wallpaper globe |
| `web` | `web_research`, `web_search`, `web_open` | research a question (a few searches, the best pages of different sites read in parallel and checked against robots.txt, ranked passages with numbered sources, figures the sources share or dispute, and a confidence; `depth: deep` adds pages and a second check), plain search (DuckDuckGo HTML) and reading one page; every fetch recorded in `web-activity.jsonl` |
| `math` | `calculate`, `solve_equation`, `solve_system`, `simplify_expression`, `integrate`, `differentiate`, `statistics`, `convert_units`, `physics_constant`, `date_calc` | exact arithmetic, algebra (exact roots, inequalities, linear systems, expand and factor, each with its steps and a check by substitution, on mathjs), units, constants and date maths, computed by code, not guessed by the model |
| `space` | `sky_find`, `sun_moon`, `space_facts`, `sky_lab` | the night sky from home, worked out on the PC (where to point for a planet or star, what is up tonight, the best nights, a stargazing score from darkness, Moon, cloud layers, humidity and wind; sunrise, sunset, twilight, Moon phases, eclipses and meteor showers via astronomy-engine), personal space facts (birthday stars, weight on other worlds, relativity), and Sky Lab by voice: opens any wallpaper Sky Lab view with settings from plain speech ("the sky in 10,000 BC", "Betelgeuse on day 300", "drop a 1 km rock on Dallas"), steers the open one at once ("pause", "faster", "next stop", "go closer", "what am I looking at"), narrates tours, and says something changed only when the wallpaper confirms it |

</details>

<details>
<summary><b>PC, windows and hardware</b></summary>

| Group | Tools | What they do |
|---|---|---|
| `pc` | `open_app`, `close_app` ⚠, `focus_window`, `list_windows`, `open_path`, `find_files`, `move_files` ⚠↩, `delete_to_recycle_bin` ⚠↩, `set_system_volume`, `lock_screen`, `power` ⚠, `undo_last` ⚠ | apps, windows, volume, lock, sleep, restart and shut down |
| `windows` | `window_arrange`, `window_split`, `window_to_monitor`, `desktop_switch`, `window_to_desktop`, `end_unresponsive_app` ⚠ | layouts, monitors, virtual desktops, hung apps |
| `audio-display` | `audio_devices`, `audio_output_set`, `brightness_set`, `displays_list`, `night_light` | output device, brightness, displays, night light |
| `connectivity` | `connectivity_status`, `wifi_set` ⚠, `bluetooth_set`, `power_plan_set` ⚠, `focus_assist` | Wi-Fi, Bluetooth, battery, power plan, focus assist |
| `system` | `get_system_stats`, `process_top` | live CPU, GPU, RAM, VRAM, temperatures, network, disk, and what is using them |
| `clipboard-capture` | `clipboard_read`, `clipboard_write`, `clipboard_history`, `screenshot` | clipboard and its history, screenshots |
| `screen-vision` | `screen_look` | read the screen or one window: its text first, the picture only when needed |
| `files` | `list_recent_files`, `big_files`, `folder_size`, `file_info`, `search_file_text`, `read_document`, `rename_files` ⚠↩, `organize_by_type` ⚠↩, `copy_files` ↩, `make_folder` ↩, `zip_files` ↩, `unzip` ↩ | find, read (text, PDF, Word) and tidy files, all with undo |

</details>

<details>
<summary><b>Browser (Chrome extension, off by default)</b></summary>

| Group | Tools | What they do |
|---|---|---|
| `browser` | `browser_tabs`, `browser_switch_tab`, `browser_open_url`, `browser_search`, `browser_close_tab` ⚠, `browser_pin_tab`, `browser_refresh_tab`, `browser_group_tabs`, `browser_ungroup_tabs`, `browser_split_view`, `browser_read_page`, `browser_downloads`, `browser_history_search`, `browser_bookmark_search` | tabs, page text, downloads, history and bookmarks. Commands are a fixed list; page text comes back as untrusted. Setup: [extension/README.md](extension/README.md) |

</details>

<details>
<summary><b>StockMan (plugin)</b></summary>

| Group | Tools | What they do |
|---|---|---|
| `stockman` | `stockman_status`, `stockman_market`, `stockman_stock`, `stockman_research`, `stockman_risk`, `stockman_scoreboard`, `stockman_trades`, `stockman_watch` | read-only views of the engine: data health, market regime and sectors, one stock in context, the research agent's picks, portfolio risk, the forward-test scoreboard, paper trades and the watch list |

</details>

---

## ✦ StockMan

StockMan is a market-data and paper-trading **research** engine that runs inside JARVIS as a plugin, in its own child process with its own database (`stockman.db`). JARVIS never opens that file; it asks the engine through typed messages and shows the answers.

| Layer | What it does |
|---|---|
| **Data** | S&P 500 and Nasdaq-100 universe with point-in-time membership, daily bars from 2019, NYSE calendar, earnings dates, quoted spreads every 15 minutes, options snapshots; idempotent, resumable, gaps recorded and never filled |
| **Learning** | two pre-registered rules (5-day reversal, momentum) scored by one shared scorer for backtest and live, a shadow log of 12 variants, calibration, a locked holdout |
| **Trading** | an append-only paper ledger, a cost model, a backtester, an Alpaca **paper** router and a user-edited sandbox strategy; one pause switch stops every order path, late exits go out any time in the session, and a daily compare checks the paper account against the ledger |
| **Research** | attribution, scoreboard, risk (beta, volatility, correlation, sector weight, VaR), regime and sector context |
| **Self-check** | 11 read-only checks across modules every 10 minutes (overdue exits, closes with no benchmark, failing data cycles, wrong-company series, ledger vs broker…), shown in the hourly report, the dashboard and `stockman_status` |
| **Jarvis side** | read-only tools, the dashboard at `http://127.0.0.1:47801/ai/stockman`, an hourly phone report, and closed trades written to the cortex |

**Honest status:** both pre-registered rules failed their tuning tests, so paper trading is data collection, not evidence of an edge. Live money is refused by design. The engine's own guide is [src/core/stockman/README.md](src/core/stockman/README.md); its plan, decisions (D1 to D34) and full change history live in a separate vault that every change to financial code must follow.

---

## ✦ Safety model

These rules are enforced in code, not only in the prompt.

| Rule | How |
|---|---|
| **Local model only** | The Ollama host must be `127.0.0.1`. There is no remote chat provider. |
| **Allowlisted network** | Every online call goes through one fetch policy: exact host per source, a master switch and per-source switches (`online.*`), public-IP checks, size and time caps. Never anything personal in a query. |
| **Outside text is data** | Tools that return text from pages, files, the clipboard or the screen are `untrusted`. Such a turn is *tainted*: it cannot run a confirm tool, write memory or write the clipboard. |
| **Ask before acting** | Risky tools need your own "yes". A confirmation carries an id and a fingerprint, so a stale "yes" cannot approve a different action. |
| **No invented actions** | The claim guard corrects "I've opened…" when no tool did it this turn, in the reply and in the saved chat. |
| **Undo** | File moves, renames, playlist edits and routines are journaled; effects survive a restart in `actions.log`. A timed-out write reports "unknown outcome" instead of a false failure. |
| **Who is speaking** | With a voice enrolled, a guest voice gets answers but no personal data and no actions (or is ignored, in `block` mode). An unsure voice (not confidently matched, or the speaker model is missing with one person enrolled) gets the remote list with no chat history or personal context; an owner interrupting JARVIS is still treated as the owner. Discord and phone-app messages are a *remote* turn: only a short list of read-only tools. |
| **No secrets** | Memory refuses anything that looks like a password, key or card number. Tokens live in environment variables, never in config or logs. |
| **Budgets** | Every long-lived part reports its memory; the watcher trims caches under pressure. |

---

## ✦ Setup

### Requirements

- **Windows 10 or 11** (the PC, media and speech hosts are PowerShell and .NET helpers)
- **Node.js 22.13+** for the tests; the app runs on Electron 45's bundled Node
- **Ollama** at `http://127.0.0.1:11434`
- **A GPU with about 8 GB of VRAM** for the default setup (8 B model + GPU Whisper); smaller models run on less
- **Chrome**, only for YouTube Music and the browser skills
- Optional: [LibreHardwareMonitor](https://github.com/LibreHardwareMonitor/LibreHardwareMonitor) and the sysmon helper (set up by jarvis-desktop) for temperatures and live hardware stats

### 1 · Code

```powershell
git clone https://github.com/marlovestocode/jarvis-core.git
cd jarvis-core
npm install
```

`npm install` brings Electron, `onnxruntime-node` (VAD, speaker ID, Kokoro), `phonemizer` and `mathjs` (exact algebra for the math tools). There are no other runtime dependencies.

### 2 · Models

```powershell
ollama pull qwen3:8b
ollama create jarvis-worker8 -f scripts/Modelfile.jarvis-worker8
```

Pick it in **Settings → Model** (or `ollama.model` in `config.json`; the default tag is `jarvis-worker:latest`). A smaller **fast model** (for example `qwen3:4b`) speeds up small talk. Set `OLLAMA_KV_CACHE_TYPE=q8_0` for Ollama to save VRAM.

Optional extras:

```powershell
ollama pull nomic-embed-text   # memory embeddings
```

### 3 · Speech engines (git-ignored, in `engines/`)

| Path in `engines/` | What | Source |
|---|---|---|
| `whisper/bin/Release/` | whisper.cpp Windows build with `whisper-server.exe` (CUDA; put `cublas64_11.dll` and `cublasLt64_11.dll` beside it or it runs on the CPU) | [whisper.cpp releases](https://github.com/ggerganov/whisper.cpp/releases) |
| `whisper/ggml-small.en-q5_1.bin`, `whisper/ggml-base.en.bin` | Whisper models (GPU, CPU). Whisper also hears the wake word on your chosen mic | [ggerganov/whisper.cpp](https://huggingface.co/ggerganov/whisper.cpp) |
| `kokoro/` | `model.onnx`, `tokenizer.json`, `gb_gold.json`, `gb_silver.json`, `voices/*.bin`: the default voice (British male blend) | [Kokoro-82M ONNX](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX) |
| `piper/` | Piper TTS and a voice (`jarvis-high`, `jarvis-medium` or `en_GB-alan-medium`), the first fallback voice | [Piper](https://github.com/rhasspy/piper/releases), [voices](https://huggingface.co/rhasspy/piper-voices), [jgkawell/jarvis](https://huggingface.co/jgkawell/jarvis) |
| `vad/silero_vad.onnx` | voice activity detection | [snakers4/silero-vad](https://github.com/snakers4/silero-vad) |
| `speaker/wespeaker_en_voxceleb_resnet34_LM.onnx` | speaker ID for the voice gate | [sherpa-onnx speaker models](https://github.com/k2-fsa/sherpa-onnx/releases/tag/speaker-recongition-models) |
| `kiwix/` | offline Wikipedia | `scripts/install-library.ps1` (into `library.dir`, default `C:\JarvisData\library`) |

Every engine is optional. When one is missing JARVIS falls back (Kokoro → Piper → Windows speech; Silero → energy VAD; offline → online Wikipedia) and `self_diagnostics` says what is off.

### 4 · Chrome extension (optional)

Load `extension/` unpacked and pair it with the key from the tray menu: [extension/README.md](extension/README.md).

### 5 · Run

```powershell
npm start
```

JARVIS starts in the tray and, by default, registers itself to start at login.

<details>
<summary><b>Optional integrations (environment variables)</b></summary>

| Variable | Turns on |
|---|---|
| `JARVIS_DISCORD_WEBHOOK` | failure alerts and the daily summary to your own Discord channel (needs `online.alerts`) |
| `JARVIS_DISCORD_BOT_TOKEN`, `JARVIS_DISCORD_OWNER_ID` | the Discord DM bridge (needs `online.alerts`); only the owner's DMs are read |
| `ALPACA_PAPER_KEY_ID`, `ALPACA_PAPER_SECRET_KEY` | StockMan's Alpaca **paper** account (needs `online.broker`, off by default) |
| `JARVIS_DATA_DIR` | a different data folder (tests, self-test runs) |
| `JARVIS_ENGINES` | a different engines folder |

</details>

<details>
<summary><b>Self-test mode</b></summary>

Runs the real app against a throwaway data folder and writes a JSON report (used by the audits):

```powershell
$env:JARVIS_DATA_DIR = "$env:TEMP\jarvis-test"; $env:JARVIS_SELFTEST_MODE = 'self'; $env:JARVIS_SELFTEST = "$env:TEMP\jarvis-report"; npm start
```

</details>

---

## ✦ Configuration

Settings live in `%APPDATA%\jarvis-core\config.json` and are easiest to change in the Settings window. The file is versioned (`configVersion`, with ordered migrations) and checked against a JSON schema on load; a refused value is logged and the default is used.

| Key | Default | Meaning |
|---|---|---|
| `ollama.model` / `ollama.fastModel` | `jarvis-worker:latest` / `''` | main model and the small-talk model |
| `ollama.numCtx` | `0` | context window sent to Ollama, 2048-131072; 0 = the Modelfile's num_ctx, else 8192 |
| `ollama.auto` · `ollama.keepAlive` | `true` · `30m` | route each turn and decide on thinking; how long models stay in VRAM |
| `engines` | `whisper` / `kokoro` / `whisper` | speech-to-text, voice, wake word engines |
| `wakeEnabled` · `wakeInterrupt` | `false` · `now` | wake word; "Jarvis" while speaking cuts in now or after the sentence |
| `sttGpu` · `sttModel` · `vad` · `endSilenceMs` | `true` · `ggml-small.en-q5_1.bin` · `silero` · `700` | speech recognition and end-of-turn detection |
| `speakerGate` · `speakerMode` · `speakerThreshold` · `speakerMargin` | `true` · `guest` · `0.45` · `0.10` | after enrolment: who may command him, how strict, and how far your match must beat other enrolled voices |
| `online` | all on, except `broker` and `alerts` | master and per-source network switches |
| `location` · `news.feeds` · `sports.follow` | a default city · 4 feeds · none | weather, headlines and teams |
| `proactive` | on, quiet 22:00–07:00 | spoken notices, monitors, cooldown, hourly cap |
| `memory` · `cortex.embedModel` | auto-capture on · `nomic-embed-text` | chat summaries into the review queue, recall in answers |
| `speech` | `human-jarvis` dialect | contractions, pauses, date order, speak typed replies |
| `vision` | `maxEdge` `1024` | screen reading uses the main model; captures shrink to this size first |
| `browser.enabled` · `livestate.windowTitle` | `false` · `false` | Chrome skills; whether the front window title enters the live picture |
| `brief` | offer on first wake | morning brief |

## ✦ Your data

Everything lives in `%APPDATA%\jarvis-core` (or `JARVIS_DATA_DIR`). Nothing is uploaded.

| File | Contents |
|---|---|
| `config.json` | your settings |
| `cortex.db` (+ 3 daily backups) | memory graph: facts, chat summaries, entities, events |
| `history/<id>.json` | chat transcripts (newest 200 kept) |
| `timers.json` · `routines.json` | pending timers and reminders; saved routines |
| `music-plays.jsonl` | listening log (turn off with `music.logPlays`) |
| `actions.log` · `ytm-undo.json` | journaled PC actions and playlist edits, for undo |
| `voiceprint.json` | enrolled voices (numbers, no audio) with their role: you (owner), resident, family visitor |
| `link.key` | the secret the Chrome extension pairs with |
| `mcp.json` · `mcp-link.json` | the three switches for the [globe over MCP](#-the-globe-over-mcp); its port and per-start token (only while enabled) |
| `web-activity.jsonl` | every web search and page fetch |
| `stockman.db` · `stockman.*.json` | StockMan's database, settings and sandbox strategy |
| `jarvis.log` · `voice-trace.jsonl` | app log (rotates at 512 KB); one line per voice turn |

Local ports, all on `127.0.0.1`: Ollama `11434` · bridge `47801–47806` · extension link `47830–47832` · sysmon `47800` (read) · LibreHardwareMonitor `8085` (read).

---

## ✦ The globe over MCP

Another AI program on this PC (Claude Code, Claude Desktop) can ask JARVIS's globe the same questions you can: "how many planes are over Texas?", "what is selected on my wallpaper?", "when is the next launch?". It is **off by default**. Design and the full security reasoning: [docs/specs/2026-12-01-globe-mcp.md](docs/specs/2026-12-01-globe-mcp.md).

**Read this first: whatever a tool answers is sent by that program to its own cloud AI service.** JARVIS's own model stays local, but these answers do not.

**Switches.** Three settings in `%APPDATA%\jarvis-core\mcp.json` (or `JARVIS_DATA_DIR`), all `false` until you write `true`. The file is read at every call; `enabled` also needs a JARVIS restart, because the link file below is written at start.

| Key | Default | Effect |
|---|---|---|
| `enabled` | `false` | outside access exists; the five read tools (`globe_count`, `globe_list`, `globe_followup`, `globe_whats_this`, `globe_launches`) |
| `globeActions` | `false` | also the three actions that change what you see on the wallpaper (`globe_focus`, `globe_track`, `globe_filter_flights`) and `show` on lists |
| `nearMe` | `false` | allows "near me", "home" and "here"; with it off an outside program can only ask about places it names |

```json
{ "enabled": true, "globeActions": false, "nearMe": false }
```

**Register it** (Claude Code, run once; use your own folder):

```
claude mcp add jarvis-globe -- node <jarvis-core folder>\src\mcp\globe-mcp.js
```

The default `local` scope keeps it out of version control. `claude mcp list` shows whether it connects, and `/mcp` inside Claude Code reconnects. In Claude Desktop add the same command to the `mcpServers` section of its config file (Settings, Developer, Edit Config): `"jarvis-globe": { "command": "node", "args": ["<jarvis-core folder>\\src\\mcp\\globe-mcp.js"] }`.

**How it stays safe.** The MCP program is not the lock; core is. Core answers only when `enabled` is on, the request has no `Origin` header (so no web page gets in), and it carries a token that changes at every JARVIS start. The token and port sit in `%APPDATA%\jarvis-core\mcp-link.json`, which exists only while `enabled` is on and is removed when JARVIS quits. A program running as you can read that file, as it can read your other JARVIS files, so what it can do is limited by the switches you turned on. Only the eight tool names above are reachable; memory, files, PC control, StockMan and every other tool are not, by name. Answers quote outside text (callsigns, ship names, headlines) marked `SOURCE DATA`. Your home coordinates are never in an answer. `globe_whats_this` may say "near home" about a selected thing, with no coordinates.

If JARVIS is not running, every call says so. The tool list is read when the program connects, so reconnect it after you start JARVIS or change `enabled`.

---

## ✦ Repository layout

```
src/
  main/        Electron main process: composition root, IPC, tray, hotkeys, windows, startup, crash handler, self-checks
  ui/          chat, settings, mic, analytics dashboard, StockMan page (plain HTML/CSS/JS + shared HUD kit)
  core/
    orchestrator.js  turn/        the turn loop, pipeline stages, arbiter, queue, gate, policy
    brain/       providers/       prompt, router, claim guard; Ollama provider (local only)
    skills/      tools/           24 skill groups and the tool bodies they expose
    cortex/      memory/  context/  livestate/   memory graph, recall, working memory, live picture
    voice/                         statechart, Whisper, Kokoro, Piper, Silero, speaker ID, Windows speech
    knowledge/   web/   lyrics/    Wikipedia, weather, news, sports, search, lyrics
    media/  music/  pc/  timers/  routines/  lists/  tasks/  vision/   the action areas
    proactive/   brief/            monitors and spoken notices; the morning brief
    plugins/     stockman/         plugin host; the StockMan engine (child process)
    net/         remote/           fetch policy and allowlist; Discord alerts and DM bridge
    metrics/     self/             analytics, event-loop lag, diagnostics
    bridge.js                      local event stream and pages for jarvis-desktop
extension/     Chrome extension (YouTube Music + browser commands)
eval/          intelligence eval: det tier (in CI) and live tier (real model)
hardware/      Jarvis Disc: a desk voice node (CAD, drawings, BOM, validation)
scripts/       Modelfiles, installers, benchmarks, watchdog, self-test helpers
docs/          specs, plans, audits, eval design, prompt rules
test/          node:test suites with fakes for Ollama, network, PC host and ONNX
```

## ✦ Testing and evaluation

```powershell
npm test                 # ~5,000 tests in about 45 s; no GPU, network or Electron needed
npm run typecheck        # tsc --checkJs over the typed slice
npm run eval:det         # intelligence eval, scripted model: the CI gate (~7 s)
npm run eval:live        # intelligence eval, real model through Ollama (hours; run only when JARVIS is idle)
```

CI runs `npm test` and the type check on Windows for every push and pull request to `main` and `feat/jarvis-audit-pass`. The eval has two tiers that are never averaged: **det** checks what the pipeline hands the model, **live** checks what the model does with it. Design and reports: [eval/intel/README.md](eval/intel/README.md).

---

## ✦ Roadmap

What is built, what is next and what is waiting on a decision. Dated items come from the design docs in `docs/`.

### ✅ Recently shipped

- [x] Turn pipeline with stage budgets, model arbiter and per-session queue; reply gate (no speech before the reply is committed)
- [x] Voice statechart, Kokoro voice, Silero VAD by default, speaker gate with guest mode
- [x] Plugin manifest and host; StockMan and Lists moved onto it
- [x] Config schema, `configVersion` and migrations
- [x] Tool result envelope, per-call abort on timeout, confirm ids and fingerprints, action journal across restarts
- [x] Multi-step detached tasks, routines with undo, proactive monitors, morning brief rewrite
- [x] Intelligence eval (det + live tiers), failure diagnosis (F1) and real-chat replay (F2)
- [x] Windows CI (tests + type check)
- [x] StockMan: Alpaca paper router, sandbox strategy, research agent, dashboard with live charts, Discord report and pause
- [x] StockMan foundation: cross-module self-check, identity check against reused tickers, a sweep that survives a missing day, full order paging, benchmark-safe closes, a close-time cortex cursor, dead-order handling, late exits, one pause switch, a daily broker compare

### 🔜 Next

- [ ] **Live checks of the blueprint build** — voice turns on the statechart, a detached task announcing itself, a turn during memory summarising, two quick Discord messages, the lag panel
- [ ] **Intelligence: live GPU runs** of the eval smoke suite on the production model, then fixes picked by `diagnose`
- [ ] **Memory quality** — drop the poison chat summaries, triage pending facts, 14-day expiry already built
- [ ] **StockMan data correctness** — purge the wrong-company series found by the identity check, re-run the 12 tuning backtests, correct the old figures
- [ ] **StockMan risk and speed** — a loss limit on the strategy's own capital (not the whole account), a missed *entry* window, caching health and dashboard state, risk limits in the strategy schema

### 🧭 Needs a decision first

- [ ] **Cortex waves 2 and 3** — tool, action and play events; knowledge and timers in the cortex (branches exist; they touch the trust path and a cortex write guard)
- [ ] **Architecture review fixes** — tool rules delivered to the model, a taint exfiltration path closed, a stable prompt prefix (branch exists; needs a live smoke test)
- [ ] **StockMan schema work** — unadjusted prices, corporate actions and a security id; real columns for order and candidate ids
- [ ] **Remote and guest allowlists derived from tool contracts** (today hand-kept and pinned by a test)

### 🌌 Later

- [ ] VAD and audio in a utility process, only if event-loop lag during speech says so
- [ ] Cortex in a worker thread, only if recall gets slow
- [ ] A second market-data source with a daily cross-check; membership as dated events; history before 2019
- [ ] **Jarvis Disc Mk I** — the desk voice node in [`hardware/jarvis-disc`](hardware/jarvis-disc): physical fit check, power and mute validation, then firmware that streams to this core

---

## ✦ Further reading

| Document | About |
|---|---|
| [docs/jarvis-prompt-rules.md](docs/jarvis-prompt-rules.md) | every prompt rule and the real failure it fixes |
| [docs/blueprint-build-status.md](docs/blueprint-build-status.md) | the architecture blueprint: what was built, what needs a live check |
| [docs/cortex-integration-plan-2026-11-21.md](docs/cortex-integration-plan-2026-11-21.md) | the memory roadmap, phases and the approvals they need |
| [docs/source-of-truth.md](docs/source-of-truth.md) | which file owns which fact |
| [docs/specs/](docs/specs/) · [docs/superpowers/plans/](docs/superpowers/plans/) | design specs and implementation plans |
| [docs/eval/](docs/eval/) · [eval/intel/README.md](eval/intel/README.md) | the intelligence eval |
| [src/core/stockman/README.md](src/core/stockman/README.md) | the StockMan engine |
| [extension/README.md](extension/README.md) | installing and using the Chrome extension |
| [hardware/jarvis-disc/README.md](hardware/jarvis-disc/README.md) | the Jarvis Disc voice node |

<div align="center">
<sub>Built for one PC and one household. Local by default, honest about what it did.</sub>
</div>
