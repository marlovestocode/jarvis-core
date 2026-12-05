# Phone app, native Android (Kotlin + Jetpack Compose)

Approved by the owner on 2026-12-05: rebuild the phone front end as a native app and keep the PC side (`src/core/phone`).
The web app (`src/ui/phone`) stays until the native app replaces it.

## Look

A sleek, modern, Apple-like design with tech touches: clean spacious layouts, a clear type hierarchy, frosted glass and soft depth,
restrained color with one accent, and fluid spring motion. On top: thin HUD lines, the orb, monospace data readouts and a gentle glow.
The same style for the widgets. The accent and the effects stay customizable (Material You colors as an option).

## Sign-in (approved 2026-12-05)

A passkey cannot work in a native app on the private tailnet name: Android lets an app use passkeys only for a site whose asset
links Google can fetch. So the app makes two P-256 keys in the Android Keystore (`src/core/phone/native.js`):

- **Main key**: usable only after the fingerprint or PIN. Pairing (with the one-time pair code) and every unlock. An unlock gives
  the same in-memory session token as the passkey (15 idle minutes, 12 hours at most).
- **Widget key**: no fingerprint. Never opens a session. `/api/widget` gives only home weather (now, today, tomorrow, 6 hours),
  alert names and the number of waiting inbox items, never their text.
- Each signature covers `jarvis-<purpose>-v1`, the PC's name and a one-use challenge, so it is useless for any other purpose or PC.
  At pairing each key signs the other's hash, so neither can be swapped.
- Unchanged: the Tailscale-only door, the owner's login, strikes and blocks, the remote trust level, panic lock, unpair.
- As with the passkey (attestation none), that the main key needs the fingerprint is the phone's promise; the pair code and the
  Tailscale login decide who may pair.

## Phases

1. PC side: native sign-in and widget read, `/api/weather` (7 days, 24 hours, air quality, alerts in full), `/api/inbox/wait`
   (a 25-second wait: the live connection while the app is open). Tests: `test/phone-native.test.js`.
2. App shell: pairing, fingerprint unlock, home tiles with a local cache, chat with step lines, detail screens, haptics, transitions.
3. Weather screen with charts, home and lock-screen widgets, quick-settings tile, share into Jarvis, reply from a notification.
4. Offline queue and history sync.

Later, only with the owner's OK: radar (a new outbound host), Android Auto, SMS or call summaries.
