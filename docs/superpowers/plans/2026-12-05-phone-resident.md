# Plan: Mom's own profile on the phone app (2026-12-05)

Status: approved by the owner 2026-12-05 (with her own trips and her own timers, alarms and reminders). Built on `claude/phone-resident`.

As built: her own Tailscale login is required for her pairing (the owner's login is refused for a resident code). Chat can set, list and cancel her timers, alarms and reminders; the Do tab shows her lists, notes and trip (no reminders list there yet). Saving places or her car by chat is refused (those tools need a clean turn, and hers is tainted); planning, showing and cancelling a trip work. Her trips have no leave-by alerts yet.

## Today (from the code)

- `phone/gate.js` refuses any Tailscale login other than `ownerLogin`, so Mom's phone cannot even reach the server.
- Every paired device is the owner. Phone chat is a `'remote'` turn with `REMOTE_TOOLS` (includes StockMan, memory, chat recall, PC stats).
- Lists (`lists.json`), reminders (`timers.json`) and the phone inbox are one shared store each. Every phone gets every alert.
- There is no "notes" feature; memory (cortex) is the owner's.

## How she connects

Mom gets her own free Tailscale account. Marquis shares only the PC with her (Tailscale "share node"). Tailscale serve then sends her login in the identity header, so the PC knows it is her account, not his. Her account can reach only the PC, not his other devices.

## What changes

1. **Pair code with a role.** Settings → PHONE → "New pair code" asks: *My phone* or *Mom's phone*. A Mom code lets one new Tailscale login through the door for pairing only (hello, static files, pair routes). Her device is saved with `role: 'resident'`, `person: 'mom'` and her login. The role is set on the PC and cannot be changed from a phone; to change it, unpair. Existing devices load as `role: 'owner'`. The gate then allows his login plus logins of paired resident devices; anyone else is refused as today.
2. **Her own data**, under `%APPDATA%\jarvis-core\people\mom\`: `lists.json` (her lists, and a "notes" list for her notes) and her own phone inbox. His `lists.json` is untouched. Reminders: `timers.json` gets an optional `person` field (absent = owner, so his reminders stay as they are). Her reminders fire to her phone only: no PC speech, no desktop pop-up, no ping to his phone. His `list_timers` shows only his.
3. **A new turn tier `'resident'`** for her phone chat and voice: tainted, his personal context dropped from the prompt (as for a guest), no memory recall or writes, its own chat session apart from his chat list, and a fixed `RESIDENT_TOOLS` list: time, weather and alerts, news, sports, web lookup and articles, math and units, lyrics, and lists/reminders bound to her store. Not allowed: StockMan, memory, chat recall, PC stats, Jarvis status, routines, trip, anything on the PC.
4. **Server checks by role** (the real lock; the app hiding things is only for looks). For her device: routines, trip, the PC and Jarvis tiles and StockMan are refused. Lists, inbox, push and the widget's waiting count use her store. Security alerts (refused devices, unlocks) go to Marquis only. Her panic button locks only her phone, not his.
5. **Android app**: unlock returns the role. For a resident it shows Home (weather, news), Chat, and Do with her lists, notes and reminders. No PC tile or controls, StockMan, routines or trip, and no alerts of his.
5b. **Her own trips** (owner asked 2026-12-05): `people\mom\trips.json` holds her trip plan, her saved places and her car, through the same trip service. His trips and places are not shown to her. The commute is left out for her, because it reads his PC calendar. Trip routing uses the same allowed hosts as today; no new outbound host.
5c. **Her daily routine** (owner, 2026-12-05: "routines" means timers, alarms, reminders and the like): she can set, see and cancel her own timers, alarms and reminders, repeating ones included, from chat and from her Do tab. They ring on her phone only. PC routines (apps, volume, music) stay his.
6. **Not changed**: cortex.db and stockman.db schemas, the network allowlist, Discord (owner only), and voice ID at the PC (her voice still gets the guest view there; it could use her lists later as a follow-up).

## Test

New `test/phone-resident.test.js` with two paired test identities (owner login and a second "mom" login, synthetic data):
- She sees empty lists, then only her own; his lists are unchanged. The same for reminders and inbox.
- She is refused routines, trip, the PC and Jarvis tiles; her chat turn is refused StockMan, memory and chat recall.
- His security alerts never reach her inbox; her reminder never reaches his.
- A third login is still refused; her panic does not lock his phone; old device records load as owner.

Then the full `npm test`, `npm run typecheck` and `npm run eval:det`.

## Order and overlap

PR 15 (grocery pricing) and the phone redesign thread edit `phone/server.js`, `phone/index.js`, `main.js` and the Android app. I build in my own worktree after PR 15 lands on `feat/jarvis-audit-pass`, rebase onto the redesign work, and land it there for testing. No push without his OK. Jarvis needs a restart, and her phone needs the new app build.
