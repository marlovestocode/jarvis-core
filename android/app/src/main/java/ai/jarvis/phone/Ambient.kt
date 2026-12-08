package ai.jarvis.phone

import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathOperation
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.graphicsLayer
import kotlin.math.PI
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.pow
import kotlin.math.sin

// Ambient weather: a living sky drawn behind the app's panels, one look per kind of sky. It is quiet on purpose (low
// alphas, slow motion) so text on top stays easy to read; [strength] turns the whole thing up or down. Everything is drawn
// from a clock read in the draw phase, so a frame costs a redraw and never a recomposition. With [animate] off (the
// system's "remove animations" switch, or battery saver) it shows one still frame chosen to look good frozen.
//
// Usage, behind a screen:  Box { WeatherAmbient(skyOf(w.cond), w.isDay, wind = w.wind); ScreenContent() }

@Composable
fun WeatherAmbient(sky: Sky, isDay: Boolean, modifier: Modifier = Modifier, wind: Int? = null, animate: Boolean = true, strength: Float = 1f) {
    val clock = rememberClock(animate, still = 7.3f)
    val tilt = ((wind ?: 6) / 45f).coerceIn(0.04f, 0.42f)
    Crossfade(sky to isDay, modifier.graphicsLayer { alpha = strength.coerceIn(0f, 1f) }, animationSpec = tween(1400), label = "sky") { (s, day) ->
        Canvas(Modifier.fillMaxSize()) { drawSky(s, day, clock.value, tilt) }
    }
}

/** One frame of the sky at time [t] seconds. Public so a widget or a still preview can draw a frame without Compose state. */
fun DrawScope.drawSky(s: Sky, day: Boolean, t: Float, tilt: Float = 0.12f) {
    val flash = if (s == Sky.Storm) lightning(t) else 0f
    // the light: a wash of colour from the top that fades out by two thirds down
    val wash = when (s) {
        Sky.Storm -> Color(0xFF3A3468) to 0.42f
        Sky.Rain, Sky.Drizzle -> Color(0xFF1E3A66) to 0.40f
        Sky.Cloudy, Sky.Fog -> Color(0xFF46576E) to 0.30f
        Sky.Snow -> Color(0xFF5B7394) to 0.30f
        else -> if (day) Color(0xFF2A6AA8) to 0.34f else Vis.Night to 0.50f
    }
    drawRect(Brush.verticalGradient(0f to wash.first.copy(alpha = wash.second), 0.7f to Color.Transparent))
    when (s) {
        Sky.Clear -> if (day) sun(t, 1f) else night(t, 1f)
        Sky.PartCloud -> { if (day) sun(t, 0.75f) else night(t, 0.7f); clouds(t, 3, day, tilt, 0f, dark = false) }
        Sky.Cloudy -> clouds(t, 6, day, tilt, 0f, dark = false)
        Sky.Fog -> { clouds(t, 2, day, tilt, 0f, dark = false); fog(t) }
        Sky.Drizzle -> { clouds(t, 4, day, tilt, 0f, dark = true); rain(t, 70, tilt, light = true) }
        Sky.Rain -> { clouds(t, 5, day, tilt, 0f, dark = true); rain(t, 150, tilt, light = false); splashes(t, 14) }
        Sky.Storm -> { clouds(t, 6, day, tilt * 1.6f, flash, dark = true); rain(t, 210, tilt * 1.6f, light = false); splashes(t, 18); bolt(t, flash) }
        Sky.Snow -> { clouds(t, 4, day, tilt, 0f, dark = false); snow(t, 90, tilt) }
    }
    if (flash > 0f) drawRect(Color(0xFFDCE2FF).copy(alpha = flash * 0.22f))
}

// ---------- clear day: a warm bloom in the corner, slow light rays and dust in the air ----------
private fun DrawScope.sun(t: Float, k: Float) {
    val w = size.width; val h = size.height; val d = density
    val c = Offset(w * 0.84f, h * 0.05f)
    drawCircle(Brush.radialGradient(listOf(Vis.Sun.copy(alpha = 0.20f * k), Vis.Sun.copy(alpha = 0.06f * k), Color.Transparent), c, w * 0.95f), w * 0.95f, c)
    // rays: long thin wedges, each breathing on its own beat, the whole fan turning a degree every few seconds
    rotate(t * 0.35f, c) {
        for (i in 0 until 11) {
            val a = (i / 11f) * 2f * PI.toFloat() + hash01(i, 4) * 0.3f
            val len = w * (0.9f + 0.5f * hash01(i, 5))
            val spread = 0.025f + 0.03f * hash01(i, 6)
            val breathe = 0.5f + 0.5f * sin(t * (0.15f + 0.2f * hash01(i, 7)) + i * 1.7f)
            val p = Path().apply {
                moveTo(c.x, c.y)
                lineTo(c.x + len * kotlin.math.cos(a - spread), c.y + len * sin(a - spread))
                lineTo(c.x + len * kotlin.math.cos(a + spread), c.y + len * sin(a + spread))
                close()
            }
            drawPath(p, Brush.radialGradient(listOf(Vis.SunCore.copy(alpha = (0.03f + 0.07f * breathe) * k), Color.Transparent), c, len))
        }
    }
    drawCircle(Brush.radialGradient(listOf(Vis.SunCore.copy(alpha = 0.55f * k), Vis.Sun.copy(alpha = 0.18f * k), Color.Transparent), c, 70 * d), 70 * d, c)
    // dust: warm motes rising very slowly, catching the light as they turn
    for (i in 0 until 28) {
        val z = hash01(i, 8)
        val y = h - ((hash01(i, 9) * h + t * (4f + 7f * z) * d) % (h * 1.05f))
        val x = hash01(i, 10) * w + sin(t * 0.2f + i) * 14 * d
        val tw = 0.5f + 0.5f * sin(t * (0.8f + z) + i * 2.1f)
        drawCircle(Vis.SunCore.copy(alpha = (0.08f + 0.26f * z) * tw * k), (0.8f + 1.6f * z) * d, Offset(x, y))
    }
}

// ---------- clear night: stars that twinkle, a moon with a halo, now and then a shooting star ----------
private fun DrawScope.night(t: Float, k: Float) {
    val w = size.width; val h = size.height; val d = density
    for (i in 0 until 110) {
        val z = hash01(i, 11)
        val y = hash01(i, 12).pow(1.7f) * h * 0.72f
        val x = hash01(i, 13) * w
        val tw = 0.35f + 0.65f * (0.5f + 0.5f * sin(t * (0.5f + 2.2f * hash01(i, 14)) + i * 2.4f))
        val r = (0.45f + 1.15f * z * z) * d
        val a = (0.18f + 0.62f * z) * tw * k * (1f - y / (h * 0.9f))
        if (z > 0.86f) drawCircle(Brush.radialGradient(listOf(Vis.Moon.copy(alpha = a * 0.35f), Color.Transparent), Offset(x, y), r * 6), r * 6, Offset(x, y))
        drawCircle(Vis.Moon.copy(alpha = a), r, Offset(x, y))
    }
    val c = Offset(w * 0.8f, h * 0.085f); val mr = 15 * d
    drawCircle(Brush.radialGradient(listOf(Vis.Moon.copy(alpha = 0.16f * k), Vis.Cold.copy(alpha = 0.05f * k), Color.Transparent), c, 150 * d), 150 * d, c)
    val disc = Path().apply { addOval(androidx.compose.ui.geometry.Rect(c, mr)) }
    val bite = Path().apply { addOval(androidx.compose.ui.geometry.Rect(c + Offset(mr * 0.55f, -mr * 0.35f), mr * 0.95f)) }
    val crescent = Path().apply { op(disc, bite, PathOperation.Difference) }
    drawPath(disc, Vis.Moon.copy(alpha = 0.07f * k))
    drawPath(crescent, Brush.linearGradient(listOf(Vis.Moon.copy(alpha = 0.95f * k), Vis.Moon.copy(alpha = 0.6f * k)), c - Offset(mr, mr), c + Offset(mr, mr)))
    // a shooting star every 14 s or so, on a different path each time
    val period = 14f; val cyc = floor(t / period).toInt(); val ph = t - cyc * period - 3f
    if (ph in 0f..0.9f) {
        val p = ph / 0.9f
        val s = Offset(w * (0.1f + 0.5f * hash01(cyc, 15)), h * (0.04f + 0.2f * hash01(cyc, 16)))
        val dir = Offset(w * 0.45f, h * 0.16f)
        val head = s + dir * p; val tail = s + dir * (p - 0.28f).coerceAtLeast(0f)
        val fade = sin(p * PI.toFloat())
        drawLine(Brush.linearGradient(listOf(Color.Transparent, Vis.Moon.copy(alpha = 0.85f * fade * k)), tail, head), tail, head, 1.4f * d, StrokeCap.Round)
        drawCircle(Vis.Moon.copy(alpha = 0.9f * fade * k), 1.6f * d, head)
    }
}

// ---------- clouds: soft volumes made of overlapping radial puffs, drifting with the wind; far ones dimmer and slower ----------
private fun DrawScope.clouds(t: Float, n: Int, day: Boolean, tilt: Float, flash: Float, dark: Boolean) {
    val w = size.width; val h = size.height; val d = density
    val base = when { dark -> Color(0xFF7C86A8); day -> Vis.Cloud; else -> Color(0xFF8FA3C4) }
    for (i in 0 until n) {
        val z = hash01(i, 20)                                   // depth: 0 far, 1 near
        val cw = w * (0.34f + 0.34f * hash01(i, 21)) * (0.7f + 0.5f * z)
        val speed = (3f + 9f * z) * d * (1f + tilt * 4f)
        val span = w + cw * 2
        val x = ((hash01(i, 22) * span + t * speed) % span) - cw
        val y = h * (0.02f + (if (n >= 6) 0.44f else 0.30f) * hash01(i, 23)) + sin(t * 0.07f + i) * 5 * d
        val a = (if (dark) 0.15f else if (day) 0.13f else 0.08f) * (0.55f + 0.45f * z) + flash * 0.35f * z
        val col = if (flash > 0f) lerpColor(base, Color.White, flash) else base
        for (j in 0 until 8) {
            val f = j / 7f
            val px = x + (f - 0.5f) * cw * 0.95f
            val lift = sin(f * PI.toFloat()) * (0.6f + 0.6f * hash01(i * 8 + j, 24))
            val py = y - lift * cw * 0.16f
            val r = cw * (0.13f + 0.13f * lift)
            drawCircle(Brush.radialGradient(listOf(col.copy(alpha = a), col.copy(alpha = a * 0.45f), Color.Transparent), Offset(px, py), r * 1.7f), r * 1.7f, Offset(px, py))
        }
    }
}

// ---------- rain: streaks in depth (near ones longer, brighter, faster), slanted by the wind ----------
private fun DrawScope.rain(t: Float, n: Int, tilt: Float, light: Boolean) {
    val w = size.width; val h = size.height; val d = density
    val speedK = if (light) 0.45f else 1f
    for (i in 0 until n) {
        val z = hash01(i, 30)
        val len = (if (light) 5f + 9f * z else 12f + 30f * z) * d
        val v = h * (0.8f + 1.5f * z) * speedK
        val y = ((hash01(i, 31) * (h + len) + t * v) % (h + len)) - len
        val x0 = hash01(i, 32) * (w + h * tilt) - h * tilt
        val x = x0 + y * tilt
        val a = (if (light) 0.12f + 0.25f * z else 0.08f + 0.32f * z)
        val head = Offset(x, y); val tail = Offset(x - len * tilt, y - len)
        drawLine(Brush.linearGradient(listOf(Color.Transparent, Vis.Rain.copy(alpha = a)), tail, head), tail, head, (0.6f + 1.1f * z) * d, StrokeCap.Round)
    }
}

// rings where drops land, low in the frame
private fun DrawScope.splashes(t: Float, n: Int) {
    val w = size.width; val h = size.height; val d = density
    for (i in 0 until n) {
        val period = 1.1f + 0.6f * hash01(i, 40)
        val q = (t + hash01(i, 41) * period) / period
        val cyc = floor(q).toInt(); val p = q - cyc
        val x = hash01(i * 97 + cyc, 42) * w
        val y = h * (0.80f + 0.18f * hash01(i * 89 + cyc, 43))
        val rx = (2f + 13f * p) * d
        drawOval(Vis.Rain.copy(alpha = (1f - p) * 0.22f), Offset(x - rx, y - rx * 0.28f), Size(rx * 2, rx * 0.56f), style = Stroke(0.9f * d))
    }
}

// ---------- storm: the flash envelope (a double flicker then a fade), and a branching bolt ----------
internal fun lightning(t: Float): Float {
    val period = 9f; val cyc = floor(t / period).toInt()
    val dt = t - cyc * period - (2f + 5f * hash01(cyc, 50))
    return when {
        dt < 0f -> 0f
        dt < 0.07f -> 1f
        dt < 0.13f -> 0.25f
        dt < 0.22f -> 0.8f
        else -> (0.6f * exp(-(dt - 0.22f) * 5f)).let { if (it < 0.01f) 0f else it }
    }
}

private fun DrawScope.bolt(t: Float, flash: Float) {
    if (flash < 0.05f) return
    val w = size.width; val h = size.height; val d = density
    val cyc = floor(t / 9f).toInt()
    val main = Path(); val branch = Path()
    var x = w * (0.18f + 0.64f * hash01(cyc, 51)); var y = h * 0.04f
    main.moveTo(x, y)
    val steps = 10; val end = h * (0.42f + 0.2f * hash01(cyc, 52))
    for (s in 1..steps) {
        x += (hash01(cyc * 31 + s, 53) - 0.5f) * w * 0.11f; y += (end - h * 0.04f) / steps
        main.lineTo(x, y)
        if (s == 3) branch.moveTo(x, y)
        if (s in 4..7) branch.lineTo(x + (s - 3) * w * 0.035f * (if (hash01(cyc, 54) > 0.5f) 1 else -1), y + (s - 3) * 6 * d)
    }
    val a = flash.coerceAtMost(1f)
    for ((wd, al) in listOf(14f to 0.06f, 5f to 0.2f, 1.6f to 0.95f)) {
        val st = Stroke(wd * d, cap = StrokeCap.Round, join = StrokeJoin.Round)
        drawPath(main, Vis.Bolt.copy(alpha = al * a), style = st)
        drawPath(branch, Vis.Bolt.copy(alpha = al * a * 0.6f), style = Stroke(wd * d * 0.6f, cap = StrokeCap.Round, join = StrokeJoin.Round))
    }
}

// ---------- snow: flakes in depth, swaying as they fall; near ones are soft and blurred ----------
private fun DrawScope.snow(t: Float, n: Int, tilt: Float) {
    val w = size.width; val h = size.height; val d = density
    for (i in 0 until n) {
        val z = hash01(i, 60)
        val r = (0.9f + 2.6f * z * z) * d
        val v = (14f + 38f * z) * d
        val y = ((hash01(i, 61) * (h + 20 * d) + t * v) % (h + 20 * d)) - 10 * d
        val x = ((hash01(i, 62) * w + sin(t * (0.3f + 0.5f * hash01(i, 63)) + i) * (6f + 16f * z) * d + y * tilt * 0.5f) % w + w) % w
        val a = 0.22f + 0.5f * z
        if (z > 0.7f) drawCircle(Brush.radialGradient(listOf(Vis.Snow.copy(alpha = a), Vis.Snow.copy(alpha = a * 0.3f), Color.Transparent), Offset(x, y), r * 2.2f), r * 2.2f, Offset(x, y))
        else drawCircle(Vis.Snow.copy(alpha = a), r, Offset(x, y))
    }
}

// ---------- fog: wide soft bands sliding past each other, and a haze that thickens toward the ground ----------
private fun DrawScope.fog(t: Float) {
    val w = size.width; val h = size.height
    for (i in 0 until 6) {
        val cy = h * (0.12f + i * 0.16f)
        val cx = w * 0.5f + sin(t * (0.045f + 0.02f * i) + i * 1.3f) * w * 0.35f
        val r = h * 0.12f
        scale(4.2f, 1f, Offset(cx, cy)) {
            drawCircle(Brush.radialGradient(listOf(Vis.Cloud.copy(alpha = 0.085f), Color.Transparent), Offset(cx, cy), r), r, Offset(cx, cy))
        }
    }
    drawRect(Brush.verticalGradient(0.45f to Color.Transparent, 1f to Vis.Cloud.copy(alpha = 0.09f)))
}

internal fun lerpColor(a: Color, b: Color, f: Float) = androidx.compose.ui.graphics.lerp(a, b, f.coerceIn(0f, 1f))
