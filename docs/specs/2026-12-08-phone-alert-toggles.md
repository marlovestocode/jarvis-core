# Phone: turn smart alerts on and off (owner only)

The Weather page's Smart alerts card (WX-10) now has a switch per alert on the owner's phone. The app is done; the PC needs one route.

## What the PC has today

- `/api/weather/detail` returns `alertsOn: { rainSoon, clearTonight, forecastShift, severe }` (null for a resident), read from
  `config.proactive.monitors` (`severe` is `weatherAlerts`).
- Settings on the PC already write these through `settings.js` → `patchMonitors`.
- There is no phone route that writes them.

## Proposed route

`POST /api/alerts/set { key, on, challenge?, signature? }` in `src/core/phone/server.js`, with a live session (`bearer`).

1. No session → 401 `{ error: 'locked' }`.
2. `device.role === 'resident'` → 403 `{ error: "Only the owner's phone can change alerts." }`.
3. `key` not one of `rainSoon | clearTonight | forecastShift | severe`, or `on` not a boolean → 400.
4. Always ask for the fingerprint, with the existing helper:
   `confirmed(body, device, id, rp, res, \`alert:${key}:${on ? 'on' : 'off'}\`, \`Turn ${on ? 'on' : 'off'} ${name} alerts?\`)`
   (the app signs the action text with the main key; `pairing.checkConfirm`). Native app only, like `/api/confirm/start`.
5. Map `severe` → `weatherAlerts`, then save `{ proactive: { monitors: { [monitor]: { enabled: on } } } }` the same way settings.js does.
6. Drop or patch the weather-detail cache so the next `/api/weather/detail` shows the change.
7. Answer `{ ok: true, text: 'Rain soon alerts off.', alertsOn: { rainSoon, clearTonight, forecastShift, severe } }` (the full object, after the save).
8. Log one line: `phone: <device name> turned <key> <on|off>`.

## What the app does

- Owner's phone only (no switches on a resident's phone, or while the PC is offline).
- Tap a switch → the PC answers `{ confirm, action }` → fingerprint prompt with the PC's question → sent again signed.
- On success the card and the cached detail take the PC's `alertsOn`. Cancel, 403, 404 (route missing) and offline leave the
  switch where it was and say why on the card.
- Until the PC has this route, a tap says "The PC can't change alerts yet. Use Jarvis settings on the PC."
