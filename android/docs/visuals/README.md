# Phone visuals: ambient skies, weather icons, live icons, charts

Standalone Compose components for the Living Instrument redesign. None of the existing screens use them yet; each one is
a drop-in that takes plain values. All colours follow the app's rules: green is never used (it only means OK), RAM is
blue (`RamSeries`), rain is `--rain` blue, warm weather is `--warn` amber, hot or alerting values use `Warn`.

Every animated piece takes `animate`; pass `rememberMotionOn()` (Motion.kt) so it holds a still frame when the owner has
turned system animations off. Animations are driven by a clock read in the draw phase, so a frame redraws without
recomposing.

## Ambient weather backgrounds (`Ambient.kt`, `Sky.kt`)

![ambient skies](ambient.gif)

Clear day, clear night, partly cloudy, cloudy, fog, drizzle, rain, thunderstorm, snow. Still frames: [ambient.jpg](ambient.jpg).

```kotlin
Box(Modifier.fillMaxSize()) {
    WeatherAmbient(skyOf(w.cond), w.isDay, Modifier.fillMaxSize(), wind = w.wind, animate = rememberMotionOn())
    WeatherContent()
}
```

- `skyOf(cond)` maps the forecast's condition text to one of 8 skies.
- Changing sky crossfades over 1.4 s. `strength` (0..1) turns the whole layer down behind dense screens.
- Wind tilts the rain and speeds the clouds.
- The thunderstorm (`Storm.kt`) grows a new forked bolt for every strike (midpoint displacement, with branches and
  twigs). Each strike plays out like a real one: a dim leader, a blinding return stroke, re-strokes down the same channel,
  then an afterglow. The clouds light from inside, sheet lightning flickers between strikes, a far-off glow sits on the
  horizon, and the rain gusts and catches the flash.

![storm](storm.gif)
- `DrawScope.drawSky(sky, isDay, t)` draws one frame on any canvas, for example a widget bitmap.

## Animated weather icons (`WxIcons.kt`)

![weather icons](icons.gif)

`WxIcon(sky, isDay, size = 28.dp)`: a sun with turning rays, a crescent moon with twinkling stars, clouds with a lit top,
and rain, drizzle, snow and fog falling out of them. The storm icon draws a new tapered, forked bolt on every strike,
and its cloud lights up from inside ([storm-icon.gif](storm-icon.gif)). They read at 16 dp in a list row and at 64 dp in a hero.
`DrawScope.drawWxStill(...)` gives a still frame for widgets.

## Live icons (`LiveIcons.kt`)

![live icons](live-icons.gif)

Line icons that show a change of state with motion. The caller keeps the state and the click.

| Component | What it does |
|---|---|
| `CheckMorph(checked)` | ring fills with a spring and the tick draws in (list items, routines) |
| `LockMorph(unlocked)` | shackle lifts and swings open (fingerprint gate) |
| `BellSwing(count)` | bell swings and the badge pops when the count goes up |
| `RefreshSpin(spinning)` | turns while busy, settles on a whole turn when done |
| `MicLive(listening, level)` | mic turns into a live five-bar level meter |
| `DrawIn(svgPath)` | any 24-grid SVG path drawn in along its length (the design's `draw` keyframe) |

## Charts (`Charts.kt`)

![charts](charts.gif) ![scrub](charts-scrub.png)

- `TempRainChart(temps, rain, labels)`: temperature curve coloured warm to cool over rain-chance bars; only the high and
  low are labelled, and a tap or a drag reads out the hour.
- `LineChart(series)`: one or more series (CPU and RAM history, a stock line) with a smooth monotone curve that never
  overshoots the data, a pulsing live end point and a shared scrub readout.
- `ArcGauge(frac, value, label, hot)`: a 270° dial with lit ticks and a glowing tip; `hot` turns it `Warn` and makes
  the tip beat.
- `DayRange(low, high, min, max, now)`: a day's range on the week's scale, filled with the slice of the cool-to-warm
  ramp it covers.

Every chart draws itself in once and reports the scrubbed index through `onPick`, so the screen can tick a haptic.

## Previews without a phone

`android/tools/visuals-preview` renders all of the above to PNG frames on a desktop JVM with Compose for Desktop:

```
gradle -p android/tools/visuals-preview render --args="out all"   # or icons | live | charts | ambient | storm
gradle -p android/tools/visuals-preview test                      # VisualsTest: sky mapping, curve, lightning
```
