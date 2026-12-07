# Trips and commute

JARVIS can plan a drive with live traffic ("how long to drive to Dallas?", "plan a trip to Austin leaving at 3"), choose gas, food and rest stops, work out fuel use and cost, watch the trip until you leave, and tell you when to leave for the next calendar event that has a place. The wallpaper draws the route and the traffic on its map.

Trips need one key (TomTom). Two more keys are optional and only make the plan better.

| Key | Needed? | What it gives | Cost |
|---|---|---|---|
| `TOMTOM_API_KEY` | Yes | Finding addresses, routes with live traffic, stops along the route, the map and traffic tiles | Free tier: 2,500 requests a day (JARVIS stops at 2,000 for routes and 40,000 for map tiles) |
| `GOOGLE_PLACES_API_KEY` | No | Ratings for stops, and posted pump prices at gas stations | Needs a Google Cloud billing account; JARVIS stops at 300 requests a month |
| `FOURSQUARE_API_KEY` | No | Ratings for food stops when Google is not set or refuses (Google is tried first) | $200 free credit, then pay as you go; JARVIS stops at 1,500 requests a month (3 per plan) |
| `EIA_API_KEY` | No | The weekly average fuel price for your state, when no pump price is known | Free |

Without `TOMTOM_API_KEY` the trip tools answer with these steps and make no request, and the watch does not run.

## Getting each key

### TomTom (required)

1. Go to <https://developer.tomtom.com> and create a free account.
2. In the dashboard, create an app (any name). Keep the products it offers by default: Search, Routing, Traffic and Maps.
3. Copy the API key from the app's page.

### Google Places (optional)

1. In <https://console.cloud.google.com>, create a project and attach a billing account. The free monthly credit covers JARVIS's 300 requests, but Google asks for a card.
2. Open "APIs and services", then "Library", and enable **Places API (New)**. The old "Places API" is not the same thing.
3. Under "Credentials", create an API key. Restrict it to Places API (New).

### Foursquare (optional)

1. Sign up at <https://foursquare.com/developers> and create a project.
2. Create a **Service API Key** (not a legacy key).

### EIA open data (optional)

1. Go to <https://www.eia.gov/opendata/> and register for a free key. It arrives by email.

## Setting a key

JARVIS reads keys from Windows user environment variables only. They are never written to a settings file, a log or the wallpaper. In PowerShell:

```powershell
[Environment]::SetEnvironmentVariable('TOMTOM_API_KEY', 'paste-your-key-here', 'User')
[Environment]::SetEnvironmentVariable('GOOGLE_PLACES_API_KEY', 'paste-your-key-here', 'User')   # optional
[Environment]::SetEnvironmentVariable('EIA_API_KEY', 'paste-your-key-here', 'User')             # optional
[Environment]::SetEnvironmentVariable('FOURSQUARE_API_KEY', 'paste-your-key-here', 'User')      # optional
```

Then quit JARVIS completely (tray icon, Quit) and start it again; a running program does not see a changed variable. To check, ask JARVIS to plan a drive. The plugin's health snapshot lists only whether each key is set (`tomtom`, `google`, `foursquare`, `eia`), never the value.

To remove a key: `[Environment]::SetEnvironmentVariable('TOMTOM_API_KEY', $null, 'User')`, then restart.

## First use

1. Tell JARVIS your car: "my car is a 2019 Honda Accord". It looks up the versions and fuel economy at the EPA (fueleconomy.gov). If there is more than one version it asks which. It looks for the tank size and uses it only when two web pages agree; otherwise it asks you for it, and fuel stops are not planned until it knows.
2. Tell it your home: "my home address is 12 Oak Street, Abilene". It repeats the address it matched, so you can correct it. Without a home address trips start from the city in Settings, and the plan says so.
3. Optionally save other places ("save work as 500 Main Street") for commute times.
4. Ask for a trip. Times are understood as local times. You can add stops ("stop at Buc-ee's"), waypoints, "avoid tolls", how full the tank is, an arrival time, and a return time.

Once a trip is planned JARVIS keeps it fresh (every 15 minutes, every 5 in the last hour before you leave, for up to 6 hours ahead) and says so when the arrival time moves by 10 minutes or more or a faster route appears. The two proactive monitors, `leaveBy` and `tripWatch`, are on by default and have a switch each in Settings (the heads-up list: "When to leave for a calendar event" and "A planned trip's arrival or route changes"); they are `proactive.monitors.leaveBy.enabled` and `proactive.monitors.tripWatch.enabled` in `config.json`. A switched-off monitor makes no TomTom call. The commute check needs the calendar that the system monitor serves; an event with no place, an all-day event or one more than 12 hours away is ignored.

## What each provider receives

| Provider | Receives | Never receives |
|---|---|---|
| TomTom | Your home address and the destinations, stops and waypoints you name (to find them and route to them), and the route's points when it searches for stops along it; map tile positions | Your name, your conversations |
| Google Places (optional) | The route line **minus its first 5 km** (so your home is not in it), to search for stops along it | Your home address, your start point |
| Open-Meteo and the National Weather Service | Route points **minus the first 5 km** from home, to read the weather and alerts along the way. The weather at the start of the trip is read for the city in Settings, as before | Your home address |
| Foursquare (optional) | Three points along the route **beyond its first 5 km**, to search for restaurants near them | Your home address, your start point |
| EIA | The state from your city in Settings, for a fuel price | Anything else |
| fueleconomy.gov (EPA) and NHTSA vPIC | The year, make and model of your car (a VIN only if you give one, and only to NHTSA; it is not stored in `trips.json` or written to the action journal) | Anything else |

All of these hosts are on JARVIS's network allow-list under one source, `maps` (`online.maps`, on by default); turning that off stops every trips request.

Where things are kept, precisely:

- **`trips.json`** (JARVIS's data folder) is the one store of your home address, saved places, cars, the current plan, trip history, the geocode cache and the request counters. The only other thing the trips code writes is the map tile cache (see Tiles below), plus the move-aside copy described next. If `trips.json` cannot be read (another program holds it open at boot) it is tried twice; if it is still unreadable or is corrupt it is renamed to `trips.json.bad-<time>` before JARVIS starts with an empty store, so the first write cannot destroy it. Copy your home address and cars back from that file if this ever happens.
- **Not sent to the wallpaper or the bus.** Events carry only an operation, a trip id and a revision. The wallpaper reads the plan from the local bridge (`/ai/trip`). Be clear about who else can: the bridge refuses web pages from other origins, but any program running on this PC that sends no `Origin` header (a script, `curl`, any local process) can read `/ai/trip`, which holds your home position (the plan's origin and the first point of its route), the destination and the stops, and `/ai/commute`, which holds the place text of your next calendar event as the calendar gave it. Treat the bridge as readable by everything you run on this PC.
- **Action journal (`actions.log`).** `place_save`, `vehicle_set` and `trip_plan` are logged like any action that changes something, but the address, the VIN and the destination, via and stop names are written as `[redacted]` and their results are not logged at all. `place_forget` logs the place name you gave. The Activity panel (`/ai/activity`) honours the same list: those arguments show as `[redacted]`, and a `place_save` step shows no result text and no question or answer for its turn.
- **Memory and the cortex.** A turn in which you save a place is left out of the memory capture entirely (the tool is flagged `summaryExclude`): neither JARVIS's reply, which repeats the matched address, nor the line you typed is read for the chat summary, and no fact is taken from that turn. The rest of the chat is summarised as usual. The turn is not otherwise treated as suspicious: saving a place counts as done like any action.
- **Chat history.** The conversation transcript (your line, the tool result that reads the matched address back, JARVIS's reply) is kept in the session history on disk like every conversation. Clear the chat to remove it. `place_list` never reads the home address out again, but a plan to a destination names the destination, and a trip to your own address is called "Home".
- **Logs.** Keys, addresses and provider messages never go into a log line; errors are logged by code only.
- **Tiles** are cached on disk under `<data>/tiles/` (the road map for a day, the traffic layer for two minutes); tiles older than two days are removed at start and once a day after that. They hold no key and no address.
- **Trip history** keeps the place name and the planned time and distance of each trip you planned. "You planned Dallas 3 times this year" counts plans; JARVIS never claims how long a drive actually took.
- **Keys** are never logged or returned. Errors shown to you are fixed phrases, never a provider's own message.
- `place_save`, `place_forget` and `vehicle_set` refuse to run on a turn that has read outside text (a web page, a file, trip results), because they decide where every later trip starts. Ask again in a fresh message.

## Limits and honesty

- Drive times and arrival times are TomTom's estimates with live traffic, and later traffic can change them.
- Fuel use is an estimate from the EPA's fuel economy and the road type; cost uses a posted pump price when Google has one, else the EIA regional average, and the plan says which. With no tank size, no price or no MPG the plan lists what is not known instead of guessing.
- With no home address saved, drive times start from the middle of the city in Settings, and the card, the plan and the spoken leave-by say so ("from central Abilene — set your home address for exact times").
- TomTom's free tier also limits requests per second. JARVIS keeps at most two in flight, and when TomTom answers "too many requests" while the day's count is not used up it waits about a second and tries once more, then gives up on that call (an optional lookup is simply left out of the plan). A very long route that is too big with its alternatives is asked again without them.
- Planning a trip can take up to 45 seconds, and the other trip tools up to 30, before JARVIS gives up on them.
- When TomTom's daily limit is used up, the existing plan stays as it was and is marked as not live; it is not changed to a guess.

## On the phone

Trips can go to any country TomTom can drive to; across an ocean JARVIS says there is no road route (flights are not planned).

Ask the phone app to plan a drive ("plan a trip to Dallas Saturday at 9"), typed or held-to-talk. When Jarvis plans one, the trip globe opens: the Earth, lit by the real sun with city lights on the night side, turns to the route and dives in; at road level the map is the same TomTom night map the wallpaper uses, with live traffic. The road draws itself, then the stops drop in, and the card shows leave-by, arrival, drive time and stops. The Do tab's trip card opens it too ("Open on the globe").

- **Where you are** is read on the phone (location permission, asked the first time you tap the locate button) while the globe is open, and stays on the phone. One exception, owner-approved 2026-12-06 and off until you switch it on (Settings, Trips, "Start trips where I am"): a drive question ("how far am I from…", "plan a trip to…") carries the phone's location to your PC, which plans from there instead of home. A typed message sends it only when it reads like a drive question; a spoken one sends it with the audio and the PC drops it unless the words it heard are about a drive. The PC keeps it in the plan (`trips.json`, so a refresh starts from the same place) and never sends it on: Google and Foursquare get the route minus its first 5 km from that point, like home. The Discord bridge never carries it. With it the card shows miles left, arrival from where you are, progress, your speed and the next stop. There is no turn-by-turn: the plan has the route line, not the turns.
- **Map tiles** come from the PC's own tile cache (`/api/map`), so they count toward the same TomTom tile budget; one phone may pull at most 4,000 a day.
- **The world outline** (coasts, lakes, borders, states, cities) is Natural Earth, public domain, built into the app (`scripts/make-phone-world.js` makes `android/app/src/main/assets/world.bin`).
- `/api/trip` carries `plan.map` (`src/core/phone/tripmap.js`): the two ends by name (your start is called "Home", no address), the route, traffic spans, stops and weather points, for your own paired phone only.

## For developers

- Tools (`src/core/tools/trips.js`): `vehicle_set`, `vehicle_show`, `place_save`, `place_list`, `place_forget`, `trip_plan`, `trip_history`, `trip_status`, `trip_show`, `trip_cancel`, `commute_time`. Group `trips` (`src/core/skills/trips`). Over remote chat (the phone app and the Discord DM bridge; owner-approved 2026-12-05) `trip_plan`, `trip_cancel`, `trip_status`, `trip_show`, `trip_history`, `commute_time` and `place_list` run, and `vehicle_set`/`vehicle_show` (the car) from the paired phone only, on a turn that has read no outside text (owner-approved 2026-12-06); `place_save` and `place_forget` stay on the PC. A destination asked for over Discord passes through Discord like any message there.
- Plugin (`src/core/trips/plugin.js`): builds the store, providers and service; runs `service.tick` every 60 s; feeds `leave:` items to the `leaveBy` monitor and `trip:` items to the `tripWatch` monitor through a short queue.
- Bridge (`src/core/bridge.js`, same origin rule as `/ai/activity`): `GET /ai/trip` (the plan or `{}`), `GET /ai/commute`, `GET /ai/trip/tiles/(road|flow)/{z}/{x}/{y}.png` (z 3 to 18). Events `trip` (`op`, `id`, `rev`) and `commute` (`rev`) go out on `/ai/stream`.
