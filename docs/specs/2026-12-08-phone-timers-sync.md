# One set of timers, alarms and reminders on the PC and the phone

Asked for by the owner on 2026-12-08: timers and reminders should work the same on the PC and the phone, together; timers
should follow him to the phone and ring there like a normal timer, through a phone implementation of its own rather than a
mirror of the PC.

## What it does

- **One list.** The PC's store (`<data>/timers.json`, `src/core/timers/store.js`) is the shared list. A timer set by voice at
  the desk, typed in the phone chat, said to the phone, or tapped in Ops → Reminders is the same timer on both.
- **The phone rings it itself.** The app keeps its own copy (`Timers.kt`, prefs `jarvis.timers`) and arms the next one with
  `AlarmManager.setAlarmClock` (`TimerRing.kt`). It rings with the alarm sound until stopped, with a full screen over the lock
  screen (Stop, +1 min or Snooze 10 min), and works with the PC off or out of reach.
- **Made on the phone, works offline.** "Set a timer for 10 minutes", "wake me up at 7", "remind me at 5 to call Mom" are
  understood on the phone (`Timers.parse`). They ring on time even if the PC never hears of them; the change waits as an op
  and goes up on the next sync. Repeats ("every weekday") go to the PC, which understands more of them, and come back down.
- **A running timer on the lock screen.** The next timer within the hour shows as a countdown notification (the Now Bar on
  Android 16), with Cancel.

## Who rings

`timers/sync.js ringFor`, decided once per timer and kept for 15 minutes so both sides agree:

| Situation | PC | Phone |
| --- | --- | --- |
| You're at the PC (input in the last 2 minutes, screen unlocked) | says it out loud | quiet "Jarvis said it on your PC" |
| You're away and the phone has the timer | desktop notification only | rings |
| No phone has it yet (set on the PC since the phone's last sync) | says it | nothing |
| The PC was off when it came due, and the phone had it | logged, not said | rang at the time |
| The phone can't reach the PC within 3.5 s as it goes off | (decides on its own) | rings |

A timer the phone has never gets a second notice in the phone inbox.

## Sync

| Route | Auth | What |
| --- | --- | --- |
| `POST /api/timers { ops?, follow? }` | session (unlocked) | the phone's ops, then the list with labels |
| `POST /api/timers/sync { deviceId, challenge, signature, ops }` | widget key, purpose `timers`, signed over SHA-256 of the ops text | the same, but the list has no labels (`named: true` instead) |
| `POST /api/timers/ring { deviceId, challenge, signature, id, due }` | widget key, purpose `timers-ring`, signed over `id:due` | `{ ring: 'phone' \| 'pc' }` |

The widget-key routes take their challenge from `/api/widget/start`. Ops: `add` (the phone's own id, `p` + 6 to 30 lowercase
letters/digits, kept by the PC), `cancel`, `done` (rang on the phone at that `due`; a repeat moves on under the same id).
At most 20 ops a call and 60 timers a person. Each list a phone takes marks those timers as on that phone (`phones` in the
store), which is how the PC knows the phone will ring them, even after a restart.

The phone syncs on unlock, after every chat or voice turn, about once a minute while the app is open, on each background
check (AlertWatch, about every 15 minutes), and right after a change made on the phone. With no push channel to the app, a
timer set at the PC while the app is closed reaches the phone on the next background check; until then the PC rings it.

## Privacy

The widget key needs no fingerprint, so its list carries times and kinds only. The words come with the next unlocked sync.
The lock screen's public version of every notification says only "Timer", "Alarm" or "Reminder"; the full screen shows a
timer's or alarm's name (like the Clock app) but not a reminder's words while the phone is locked.

A resident's phone gets her own timers (`people/<person>/timers.json`); the PC never says hers out loud.

## Limits

- If the phone has no network as a timer goes off while you are at the PC, both ring.
- Android 14+ can switch off full-screen alarms and exact alarms per app: Ops → Reminders shows buttons to allow them.
