<div align="center">

# JARVIS for YouTube Music

**The Chrome half of JARVIS: music in your YouTube Music tab, and (only if you allow it) your browser tabs.**

![Version](https://img.shields.io/badge/version-1.7.0-blue)
![Manifest](https://img.shields.io/badge/Manifest-V3-4285F4?logo=googlechrome&logoColor=white)
![Talks to](https://img.shields.io/badge/talks%20to-127.0.0.1%20only-success)

</div>

It talks only to JARVIS on this PC (`127.0.0.1:47830–47832`), and JARVIS accepts only this extension, after both sides prove they hold the same link key.

| | |
|---|---|
| 🎵 **Music** | search, play, queue, like, repeat and shuffle in your YouTube Music tab |
| 📚 **Your library** | play, read and edit your own playlists, with undo |
| 📊 **Listening log** | a private log of what you play, for stats like "my top artists this month" |
| ▶️ **Keeps playing** | confirms "Continue watching?" prompts your account already allows |
| 🗂️ **Browser control** | tabs, groups, split view, page text, history, bookmarks, downloads. Off until you turn it on |

---

## Install (once, about 2 minutes)

1. Open `chrome://extensions` and turn on **Developer mode** (top right).
2. Click **Load unpacked** and pick the `extension` folder of your jarvis-core clone.
3. Check the card says **JARVIS for YouTube Music** with ID `kekfpeebafdohogkjmlnakddhbpednea`.
4. Pin it from the puzzle icon (optional: the icon shows status).
5. Restart JARVIS (tray → Quit, then start it again) so it opens the link.
6. Tray → **Copy extension link key**, click the extension icon, paste, **Save key and connect**.
7. **JARVIS link: connected** in the popup means it works.

> The key is needed once per browser profile, and again if you delete `link.key` in the JARVIS data folder. Nothing on this PC without it can drive the extension. Sign in to YouTube Music as usual; likes need a signed-in account.

**Updating:** after JARVIS updates this folder, click the reload arrow on the extension card in `chrome://extensions`, then refresh the YouTube Music tab.

---

## Say or type

<details open>
<summary><b>Playback and queue</b></summary>

- "play blinding lights by the weeknd", "play the album american idiot", "play some lofi"
- "play mr brightside next", "add take on me to the queue"
- "what's up next?", "remove the next song", "clear the queue"
- "repeat this song", "repeat off", "shuffle", "like this song", "thumbs down"
- Pause, skip, seek, volume and "what's playing" work with or without the extension (Windows media control).

</details>

<details>
<summary><b>Your playlists</b></summary>

- "what playlists do I have?", "what's in my gym playlist?", "show more": read live from your library.
- "play my gym playlist", "shuffle my chill playlist", "play stronger from my gym playlist", "play my liked songs".
- "add this to gym" (the song playing), "add this song" (JARVIS asks which playlist), "add stronger by kanye west to my gym playlist", "undo".
- If two playlists fit, JARVIS asks which one ("the second one" works). "My" means your library only; a loose phrase tries your library first, then search.
- JARVIS skips songs already in the playlist, asks when a name fits two songs, and says it's done only after reading the playlist back.

</details>

<details>
<summary><b>Listening stats</b></summary>

- "what are my top artists this month?", "how often do I skip this artist?", "when do I listen most?", "how has my taste changed?", "what did I replay this week?"

</details>

---

## Listening log

While a YouTube Music tab is open, the extension notes each track you play: title, artist, album, when, how long you actually heard it, how far you got, seeks, whether it ended, was skipped or replayed, the playlist it came from, and your like state. Each finished play goes to JARVIS on this PC (`music-plays.jsonl` in the JARVIS data folder). Plays heard while JARVIS is closed wait in the browser profile (up to 5,000) and are sent when it reconnects.

Nothing leaves your computer. Turn it off in JARVIS Settings ("Log what I listen to").

## Keeping the music playing

YouTube Music sometimes stops with **"Video paused. Continue watching?"** or a content notice. The extension clicks the button that confirms it, checking when the page changes, when the player pauses, and every 10 seconds as a backup.

- It only confirms what your signed-in account is already allowed to accept ("Yes", "Continue watching", "I understand and wish to proceed").
- It never signs in, never verifies an age, never enters a birth date, and leaves any "unavailable for your account" dialog alone.
- It stops after 4 confirmations in a minute, in case a page keeps asking.
- Turn it off with the checkbox in the popup. It runs only on `music.youtube.com`.
- Written against how the site has looked and a mock page; if a prompt is missed, the match words live in `extension/prompts.js`.

## Browser control (off by default)

JARVIS can list, switch, open, close (asks first), pin, refresh, group and ungroup tabs, put two tabs in split view, run a search, read the text of a page, and look through downloads, history and bookmarks. It is **off** until you turn it on in two places:

1. JARVIS Settings: the **Browser control** switch.
2. This extension's popup: **Allow** each permission you want. Chrome asks every time; **Remove** takes one back.

JARVIS sends only a command name and plain arguments (`browser_tabs`, `browser_tab_open { url }`, …), never code. The commands are a fixed list in `browser.js`, every argument is checked, only `http` and `https` addresses open, and page text comes back as quoted text that JARVIS treats as untrusted.

## What it can see is visible

- **Recent actions** in the popup lists every command JARVIS ran through the extension (what, how long, whether it worked), connection changes and every prompt above. The toolbar icon shows a dot (green: worked, red: failed) for a few seconds after each one.
- **Permissions at install:** `scripting`, `tabGroups`, `alarms`, `storage` and `music.youtube.com`. Everything else is optional and asked for in the popup, one at a time: tab titles and addresses, history, bookmarks, downloads, searches, and page text on all sites.
- **Reconnecting:** growing, jittered delays (2 s up to 30 s), all three ports at once, a silent link dropped after 50 seconds, and plays kept until JARVIS is back.

## Good to know

- **One tab.** JARVIS uses your open YouTube Music tab and opens one in the background only if none is open.
- **Autoplay.** If Chrome blocks it, JARVIS says so. Press play once in the tab; after that it plays on its own.
- **Shuffle.** YouTube Music shuffles the queue once; there is no shuffle mode to turn off.

## Troubleshooting

| Symptom | Fix |
|---|---|
| **Not connected** | JARVIS isn't running or is older. Restart it, then **Reconnect** in the popup. |
| **Link key does not match** / **Paste the link key** | Copy the key again from the tray menu and save it in the popup. |
| **Wrong ID** | Don't edit `manifest.json`: its `key` sets the ID JARVIS trusts. |
| **Remove it** | `chrome://extensions` → Remove. JARVIS keeps working without song search, queue or browser control. |
