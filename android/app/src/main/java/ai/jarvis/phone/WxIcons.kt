package ai.jarvis.phone

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathOperation
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

// Animated weather icons: soft filled shapes (a warm sun with turning rays, a crescent moon with twinkling stars, clouds
// with a light top and a shaded base) and the weather falling out of them. Drawn on the same 24-unit grid as the line
// glyphs so they sit beside them; the cloud is the design's own cloud outline. Motion is small and slow: a 16 dp icon
// in a list row should look alive, not busy. animate = false gives a still frame.

/** The design's cloud (i-cloud in jarvis-living-instrument.html), on a 24 grid. */
private const val CLOUD = "M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"

fun Sky.label(day: Boolean = true) = when (this) {
    Sky.Clear -> if (day) "Clear" else "Clear night"; Sky.PartCloud -> "Partly cloudy"; Sky.Cloudy -> "Cloudy"; Sky.Fog -> "Fog"
    Sky.Drizzle -> "Drizzle"; Sky.Rain -> "Rain"; Sky.Storm -> "Thunderstorm"; Sky.Snow -> "Snow"
}

@Composable
fun WxIcon(sky: Sky, isDay: Boolean = true, size: Dp = 28.dp, modifier: Modifier = Modifier, animate: Boolean = true) {
    val clock = rememberClock(animate, still = 0.6f)
    val cloud = remember { PathParser().parsePathString(CLOUD).toPath() }
    Canvas(modifier.size(size).semantics { contentDescription = sky.label(isDay) }) { drawWx(sky, isDay, clock.value, cloud) }
}

/** One frame of a weather icon at time [t]; [cloud] is the parsed cloud outline (24 grid). */
fun DrawScope.drawWx(sky: Sky, day: Boolean, t: Float, cloud: Path) {
    val u = size.minDimension / 24f
    val drift = sin(t * 0.9f) * 0.45f
    fun cloudAt(dx: Float, dy: Float, s: Float, dark: Boolean, a: Float = 1f, lit: Float = 0f) = withTransform({ translate((dx + drift) * u, dy * u); scale(s * u, s * u, Offset.Zero) }) {
        val top = lerpColor(if (dark) Color(0xFFC3C9E2) else Color(0xFFF3F7FF), Color.White, lit)
        val bot = lerpColor(if (dark) Color(0xFF6B7598) else Color(0xFFA9BAD2), CloudLit, lit)
        drawPath(cloud, Brush.verticalGradient(listOf(top.copy(alpha = a), bot.copy(alpha = a)), 4f, 19f))
    }
    when (sky) {
        Sky.Clear -> if (day) sunAt(12f, 12f, 5f, t, u) else { moonAt(13f, 12f, 7.5f, u); twinkles(t, u, listOf(Offset(5f, 6f), Offset(6.5f, 16.5f), Offset(19.5f, 4.5f))) }
        Sky.PartCloud -> { if (day) sunAt(9f, 9f, 4f, t, u) else moonAt(9.5f, 9f, 5.5f, u); cloudAt(3.2f, 4.6f, 0.82f, dark = false) }
        Sky.Cloudy -> { cloudAt(-2.4f, -3.2f, 0.72f, dark = true, a = 0.75f); cloudAt(1f, 1.4f, 0.9f, dark = false) }
        Sky.Fog -> {
            cloudAt(0f, -3.5f, 0.9f, dark = false, a = 0.85f)
            for ((k, y) in listOf(16.5f, 19.5f, 22.5f).withIndex()) {
                val sx = sin(t * 0.8f + k * 1.9f) * 1.8f
                drawLine(Vis.Cloud.copy(alpha = 0.85f - k * 0.18f), Offset((4f + k * 1.5f + sx) * u, y * u), Offset((20f - k * 2f + sx) * u, y * u), 1.7f * u, StrokeCap.Round)
            }
        }
        Sky.Drizzle -> { fall(t, u, listOf(8f, 12f, 16f), dots = true, speed = 0.9f); cloudAt(0f, -4f, 0.92f, dark = false) }
        Sky.Rain -> { fall(t, u, listOf(7.5f, 11.5f, 15.5f), dots = false, speed = 1.3f); cloudAt(0f, -4f, 0.92f, dark = true) }
        Sky.Storm -> {
            // a new forked bolt each strike; between strikes it rests, dim and charged, so the icon always reads as a storm
            val st = strike(t + 0.7f, 2.8f, salt = 5)
            fall(t, u, listOf(6.5f, 17.5f), dots = false, speed = 1.5f)
            cloudAt(-2.6f, -5.6f, 0.68f, dark = true, a = 0.8f, lit = st.env * 0.5f)
            val from = Offset(12.6f * u, 10f * u)
            if (st.env > 0f) drawCircle(Brush.radialGradient(listOf(CloudLit.copy(alpha = 0.7f * st.env), Color.Transparent), from, 11f * u), 11f * u, from)
            cloudAt(0f, -4.5f, 0.92f, dark = true, lit = st.env * 0.7f)
            val arms = forkedBolt(st.cycle, Offset(13.4f * u, 12.4f * u), Offset((9.4f + 2.2f * hash01(st.cycle, 90)) * u, 23.2f * u), depth = 3, branches = 1, rough = 0.34f)
            drawBolt(arms, 0.6f + 0.4f * st.env, scale = 1.5f * u / (1.8f * density), halo = false)
        }
        Sky.Snow -> { flakes(t, u); cloudAt(0f, -4f, 0.92f, dark = false) }
    }
}

private fun DrawScope.sunAt(cx: Float, cy: Float, r: Float, t: Float, u: Float) {
    val c = Offset(cx * u, cy * u)
    drawCircle(Brush.radialGradient(listOf(Vis.Sun.copy(alpha = 0.38f), Color.Transparent), c, r * 2.3f * u), r * 2.3f * u, c)
    rotate(t * 18f, c) {
        for (i in 0 until 8) {
            val a = i * PI.toFloat() / 4f
            val pulse = 0.5f + 0.5f * sin(t * 2.2f + i * 0.8f)
            val r0 = r + 1.7f; val r1 = r + 3.3f + 0.7f * pulse
            drawLine(Vis.Sun.copy(alpha = 0.7f + 0.3f * pulse), Offset(c.x + r0 * u * cos(a), c.y + r0 * u * sin(a)), Offset(c.x + r1 * u * cos(a), c.y + r1 * u * sin(a)), 1.6f * u, StrokeCap.Round)
        }
    }
    drawCircle(Brush.radialGradient(listOf(Color(0xFFFFF1C9), Vis.SunCore, Vis.Sun), c - Offset(r * 0.35f * u, r * 0.35f * u), r * 1.6f * u), r * u, c)
}

private fun DrawScope.moonAt(cx: Float, cy: Float, r: Float, u: Float) {
    val c = Offset(cx * u, cy * u)
    drawCircle(Brush.radialGradient(listOf(Vis.Moon.copy(alpha = 0.22f), Color.Transparent), c, r * 1.9f * u), r * 1.9f * u, c)
    val disc = Path().apply { addOval(Rect(c, r * u)) }
    val bite = Path().apply { addOval(Rect(c + Offset(r * 0.5f * u, -r * 0.38f * u), r * 0.92f * u)) }
    drawPath(Path().apply { op(disc, bite, PathOperation.Difference) }, Brush.linearGradient(listOf(Color.White, Vis.Moon, Color(0xFFB9C7E8)), c - Offset(r * u, r * u), c + Offset(r * u, r * u)))
}

// four-point sparkles that grow and fade, each on its own beat
private fun DrawScope.twinkles(t: Float, u: Float, at: List<Offset>) = at.forEachIndexed { i, o ->
    val s = 0.5f + 0.5f * sin(t * 2.4f + i * 2.1f)
    val r = (0.7f + 1.1f * s) * u; val c = Offset(o.x * u, o.y * u)
    val p = Path().apply { moveTo(c.x, c.y - r * 1.6f); quadraticBezierTo(c.x, c.y, c.x + r * 1.6f, c.y); quadraticBezierTo(c.x, c.y, c.x, c.y + r * 1.6f); quadraticBezierTo(c.x, c.y, c.x - r * 1.6f, c.y); quadraticBezierTo(c.x, c.y, c.x, c.y - r * 1.6f); close() }
    drawPath(p, Vis.Moon.copy(alpha = 0.35f + 0.65f * s))
}

// drops or drizzle dots falling from under the cloud, staggered so one is always mid-fall
private fun DrawScope.fall(t: Float, u: Float, xs: List<Float>, dots: Boolean, speed: Float) = xs.forEachIndexed { i, x ->
    val p = ((t * speed + i * 0.37f) % 1f)
    val y = 13.5f + p * 9f
    val a = sin(p * PI.toFloat()).coerceAtLeast(0f)
    val sx = x - p * 1.2f
    if (dots) drawCircle(Vis.Rain.copy(alpha = a), 1.1f * u, Offset(sx * u, y * u))
    else drawLine(Vis.Rain.copy(alpha = a), Offset((sx + 0.5f) * u, (y - 1.6f) * u), Offset((sx - 0.5f) * u, (y + 1.6f) * u), 1.6f * u, StrokeCap.Round)
}

private fun DrawScope.flakes(t: Float, u: Float) = listOf(7.5f, 12f, 16.5f).forEachIndexed { i, x ->
    val p = ((t * 0.45f + i * 0.33f) % 1f)
    val c = Offset((x + sin(t * 1.6f + i) * 0.9f) * u, (15f + p * 8f) * u)
    val a = sin(p * PI.toFloat()).coerceAtLeast(0f)
    rotate(t * 40f + i * 30f, c) {
        for (k in 0 until 3) {
            val ang = k * PI.toFloat() / 3f; val r = 1.6f * u
            drawLine(Vis.Snow.copy(alpha = a), Offset(c.x - r * cos(ang), c.y - r * sin(ang)), Offset(c.x + r * cos(ang), c.y + r * sin(ang)), 0.9f * u, StrokeCap.Round)
        }
    }
}

/** A still weather icon on any Canvas (for example a widget bitmap): the same art at frame [t]. */
fun DrawScope.drawWxStill(sky: Sky, day: Boolean, t: Float = 0.6f) = drawWx(sky, day, t, PathParser().parsePathString(CLOUD).toPath())

