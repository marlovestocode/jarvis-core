# Trips and commute

JARVIS can plan a drive with live traffic ("how long to drive to Dallas?", "plan a trip to Austin leaving at 3"), choose gas, food and rest stops, work out fuel use and cost, watch the trip until you leave, and tell you when to leave for the next calendar event that has a place. The wallpaper draws the route and the traffic on its map.

Trips need one key (TomTom). Two more keys are optional and only make the plan better.

| Key | Needed? | What it gives | Cost |
|---|---|---|---|
| `TOMTOM_API_KEY` | Yes | Finding addresses, routes with live traffic, stops along the route, the map and traffic tiles | Free tier: 2,500 requests a day (JARVIS stops at 2,000 for routes and 40,000 for map tiles) |
| `GOOGLE_PLACES_API_KEY` | No | Ratings for stops, and posted pump prices at gas stations | Needs a Google Cloud billing account; JARVIS stops at 300 requests a month |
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

### EIA open data (optional)

1. Go to <https://www.eia.gov/opendata/> and register for a free key. It arrives by email.

## Setting a key

JARVIS reads keys from Windows user environment variables only. They are never written to a settings file, a log or the wallpaper. In PowerShell:

```powershell
[Environment]::SetEnvironmentVariable('TOMTOM_API_KEY', 'paste-your-key-here', 'User')
[Environment]::SetEnvironmentVariable('GOOGLE_PLACES_API_KEY', 'paste-your-key-here', 'User')   # optional
[Environment]::SetEnvironmentVariable('EIA_API_KEY', 'paste-your-key-here', 'User')             # optional
```

Then quit JARVIS completely (tray icon, Quit) and start it again; a running program does not see a changed variable. To check, ask JARVIS to plan a drive. The plugin's health snapshot lists only whether each key is set (`tomtom`, `google`, `eia`), never the value.

To remove a key: `[Environment]::SetEnvironmentVariable('TOMTOM_API_KEY', $null, 'User')`, then restart.

## First use

1. Tell JARVIS your car: "my car is a 2019 Honda Accord". It looks up the versions and fuel economy at the EPA (fueleconomy.gov). If there is more than one version it asks which. It looks for the tank size and uses it only when two web pages agree; otherwise it asks you for it, and fuel stops are not planned until it knows.
2. Tell it your home: "my home address is 12 Oak Street, Abilene". It repeats the address it matched, so you can correct it. Without a home address trips start from the city in Settings, and the plan says so.
3. Optionally save other places ("save work as 500 Main Street") for commute times.
4. Ask for a trip. Times are understood as local times. You can add stops ("stop at Buc-ee's"), waypoints, "avoid tolls", how full the tank is, an arrival time, and a return time.

Once a trip is planned JARVIS keeps it fresh (every 15 minutes, every 5 in the last hour before you leave, for up to 6 hours ahead) and says so when the arrival time moves by 10 minutes or more or a faster route appears. The two proactive monitors, `leaveBy` and `tripWatch`, are on by default and can be switched off in the proactive settings. The commute check needs the calendar that the system monitor serves; an event with no place, an all-day event or one more than 12 hours away is ignored.

## What each provider receives

| Provider | Receives | Never receives |
|---|---|---|
| TomTom | Your home address and the destinations, stops and waypoints you name (to find them and route to them), and the route's points when it searches for stops along it; map tile positions | Your name, your conversations |
| Google Places (optional) | The route line **minus its first 5 km** (so your home is not in it), to search for stops along it | Your home address, your start point |
| Open-Meteo and the National Weather Service | Route points **minus the first 5 km** from home, to read the weather and alerts along the way. The weather at the start of the trip is read for the city in Settings, as before | Your home address |
| EIA | The state from your city in Settings, for a fuel price | Anything else |
| fueleconomy.gov (EPA) and NHTSA vPIC | The year, make and model of your car (a VIN only if you give one, and only to NHTSA; it is not saved) | Anything else |

All of these hosts are on JARVIS's network allow-list under one source, `maps` (`online.maps`, on by default); turning that off stops every trips request.

Where things are kept:

- Your home address and saved places are in `trips.json` in JARVIS's data folder, and nowhere else: not in memory, the cortex, the log, events or anything sent to the wallpaper (the wallpaper gets the route, not your address). When you save a place, JARVIS reads the matched address back to you once.
- Map tiles are cached on disk under `<data>/tiles/` (the road map for a day, the traffic layer for two minutes) and tiles older than two days are removed at start.
- Keys are never logged or returned. Errors shown to you are fixed phrases, never a provider's own message.
- Trip history keeps the place name and the planned time and distance of each trip you planned. "You planned Dallas 3 times this year" counts plans; JARVIS never claims how long a drive actually took.

## Limits and honesty

- Drive times and arrival times are TomTom's estimates with live traffic, and later traffic can change them.
- Fuel use is an estimate from the EPA's fuel economy and the road type; cost uses a posted pump price when Google has one, else the EIA regional average, and the plan says which. With no tank size, no price or no MPG the plan lists what is not known instead of guessing.
- When TomTom's daily limit is used up, the existing plan stays as it was and is marked as not live; it is not changed to a guess.

## For developers

- Tools (`src/core/tools/trips.js`): `vehicle_set`, `vehicle_show`, `place_save`, `place_list`, `place_forget`, `trip_plan`, `trip_history`, `trip_status`, `trip_show`, `trip_cancel`, `commute_time`. Group `trips` (`src/core/skills/trips`). None are allowed over remote chat.
- Plugin (`src/core/trips/plugin.js`): builds the store, providers and service; runs `service.tick` every 60 s; feeds `leave:` items to the `leaveBy` monitor and `trip:` items to the `tripWatch` monitor through a short queue.
- Bridge (`src/core/bridge.js`, same origin rule as `/ai/activity`): `GET /ai/trip` (the plan or `{}`), `GET /ai/commute`, `GET /ai/trip/tiles/(road|flow)/{z}/{x}/{y}.png` (z 3 to 18). Events `trip` (`op`, `id`, `rev`) and `commute` (`rev`) go out on `/ai/stream`.
