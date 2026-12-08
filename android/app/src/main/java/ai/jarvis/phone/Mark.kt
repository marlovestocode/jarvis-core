package ai.jarvis.phone

import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.unit.Dp
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.sin

// The Jarvis mark: the Jarvis Disc's LED dot field with only the dots on a J lit, inside a ring of voice spikes (the
// Disc's Radial effect). It takes the theme's accent, so it fits every accent and Material You. The launcher icon
// (res/drawable/ic_fg.xml) and the opening screen (avd_splash.xml) are the same J at rest.
enum class Mood { Idle, Think, Listen, Talk }

/** The mark's fixed geometry, in a 200-unit box centred on (100, 100), as in the design file. */
class MarkGeo(
    val fieldX: FloatArray, val fieldY: FloatArray, val fieldR: FloatArray, val fieldWave: FloatArray, val fieldAngle: FloatArray, val fieldDist: FloatArray,
    val jX: FloatArray, val jY: FloatArray, val jAlong: FloatArray, val jScatter: FloatArray, val jR: Float,
    val spike: FloatArray,
)

const val MARK_RING = 58f   // where the spikes start
const val MARK_FIELD = 50f  // radius of the dot field

fun buildMarkGeo(k: Float = 0.62f, radius: Float = MARK_FIELD, step: Float = 8f): MarkGeo {
    val c = 100f
    // the J: a stem, then a half circle to the left
    val raw = mutableListOf(120f to 44f, 120f to 112f)
    for (i in 0..10) { val t = i / 10.0 * PI; raw += (96f + cos(t).toFloat() * 24f) to (112f + sin(t).toFloat() * 24f) }
    val pts = raw.map { (x, y) -> (c + (x - 104f) * k) to (c + (y - 91f) * k) }
    val starts = FloatArray(pts.size); var total = 0f
    for (i in 0 until pts.size - 1) { starts[i] = total; total += hypot(pts[i + 1].first - pts[i].first, pts[i + 1].second - pts[i].second) }
    fun near(x: Float, y: Float): Pair<Float, Float> {
        var best = Float.MAX_VALUE; var pos = 0f
        for (i in 0 until pts.size - 1) {
            val (ax, ay) = pts[i]; val (bx, by) = pts[i + 1]
            val dx = bx - ax; val dy = by - ay; val l = dx * dx + dy * dy
            val t = (((x - ax) * dx + (y - ay) * dy) / l).coerceIn(0f, 1f)
            val d = hypot(x - (ax + dx * t), y - (ay + dy * t))
            if (d < best) { best = d; pos = starts[i] + t * kotlin.math.sqrt(l) }
        }
        return best to pos / total
    }
    val f = mutableListOf<FloatArray>(); val j = mutableListOf<FloatArray>()
    for (row in -12..12) for (col in -12..12) {
        val x = c + col * step + (if (row % 2 != 0) step / 2 else 0f)
        val y = c + row * step * 0.866f
        if (hypot(x - c, y - c) > radius) continue
        val (d, along) = near(x, y)
        val scatter = (((col * 73 + row * 151) % 97 + 97) % 97) / 97f   // a fixed scatter per dot
        if (d < step * 0.55f) j += floatArrayOf(x, y, along, scatter)
        else {
            val angle = ((atan2(y - c, x - c) / (2 * PI) + 1.25) % 1.0).toFloat()   // 0 at 12 o'clock, clockwise
            f += floatArrayOf(x, y, step * (0.09f + 0.07f * scatter), ((x + y) - 2 * (c - radius)) / (4 * radius) * 6.5f + scatter * 1.4f, angle, hypot(x - c, y - c) / radius)
        }
    }
    val spike = FloatArray(64) { i -> 4f + 26f * abs(sin(i * 0.37f) * cos(i * 0.11f + 1f) + 0.25f * sin(i * 1.3f)) }
    return MarkGeo(
        FloatArray(f.size) { f[it][0] }, FloatArray(f.size) { f[it][1] }, FloatArray(f.size) { f[it][2] }, FloatArray(f.size) { f[it][3] }, FloatArray(f.size) { f[it][4] }, FloatArray(f.size) { f[it][5] },
        FloatArray(j.size) { j[it][0] }, FloatArray(j.size) { j[it][1] }, FloatArray(j.size) { j[it][2] }, FloatArray(j.size) { j[it][3] }, step * 0.29f,
        spike,
    )
}

private val GEO by lazy { buildMarkGeo() }

private fun frac(x: Float) = x - floor(x)
private fun bump(u: Float, at: Float, w: Float) = (1f - abs(u - at) / w).coerceAtLeast(0f)

/**
 * The mark, alive. Each state has its own motion (the same as the design page): idle drifts a soft light across the
 * field and runs a shimmer down the J; thinking sweeps a beam round the field and chases a bright head down the J;
 * listening pulls rings inward with your voice; talking sends rings outward with his. States cross-fade, so a change
 * never snaps. One frame clock drives it and is read only while drawing: a frame is a redraw, not a recomposition.
 */
@Composable
fun Orb(size: Dp, modifier: Modifier = Modifier, mood: Mood = Mood.Idle, level: () -> Float = { 0f }) {
    val p = LocalPalette.current
    val soft = spring<Float>(Spring.DampingRatioNoBouncy, Spring.StiffnessLow)
    val wIdle by animateFloatAsState(if (mood == Mood.Idle) 1f else 0f, soft, label = "idle")
    val wThink by animateFloatAsState(if (mood == Mood.Think) 1f else 0f, soft, label = "think")
    val wListen by animateFloatAsState(if (mood == Mood.Listen) 1f else 0f, soft, label = "listen")
    val wTalk by animateFloatAsState(if (mood == Mood.Talk) 1f else 0f, soft, label = "talk")
    val clock = remember { mutableFloatStateOf(0f) }
    val lv = remember { mutableFloatStateOf(0f) }; val motion = rememberMotionOn()   // Remove animations: the mark holds its pose
    LaunchedEffect(Unit) {
        var last = 0L
        while (true) withFrameNanos { n ->
            if (last != 0L) {
                val dt = (n - last) / 1e9f
                if (motion) clock.floatValue = (clock.floatValue + dt) % 3600f
                val want = level().coerceIn(0f, 1f)   // quick to rise, slower to fall, like a meter
                lv.floatValue += (want - lv.floatValue) * (if (want > lv.floatValue) 0.5f else 0.12f)
            }
            last = n
        }
    }
    val g = GEO
    val deep = lerp(p.accent, Color.Black, 0.45f)
    Canvas(modifier.size(size)) {
        val t = clock.floatValue
        val v = lv.floatValue
        val u = this.size.minDimension / 200f
        val o = Offset(center.x - 100f * u, center.y - 100f * u)
        fun at(x: Float, y: Float) = Offset(o.x + x * u, o.y + y * u)
        val c = at(100f, 100f)
        val small = this.size.minDimension < 120f   // top-bar size: the field would be dust, so draw the J and ring only

        // glow behind the J
        val glowAmt = wIdle * (0.4f + 0.2f * sin(t * 1.4f)) + wThink * (0.5f + 0.25f * sin(t * 3.9f)) + (wListen + wTalk) * (0.45f + 0.5f * v)
        drawCircle(Brush.radialGradient(listOf(p.accent.copy(alpha = 0.34f * glowAmt * p.glow), Color.Transparent), c, 70f * u), 70f * u, c)
        // the Disc: dark face, accent bezel, inner hairline
        drawCircle(Color(0xFF07080C).copy(alpha = 0.9f), 97f * u, c)
        drawCircle(Brush.sweepGradient(listOf(p.accentSoft, deep, p.accent, p.accentSoft, deep, p.accentSoft), c), 96f * u, c, style = Stroke(maxOf(1.6f * u, 1f)))
        drawCircle(p.accentSoft.copy(alpha = 0.26f), MARK_RING * 0.965f * u, c, style = Stroke(maxOf(0.7f * u, 0.6f)))

        // the voice ring
        val w = maxOf(2.2f * u, if (small) 1.2f else 1f)
        for (i in 0 until 64) {
            val a = i / 64f * 2f * PI.toFloat() - PI.toFloat() / 2f
            val idle = 0.22f + 0.2f * (0.5f + 0.5f * sin(t * 0.98f + i * 0.7f))
            val head = exp(-frac((t - i / 64f * 1.6f) / 1.6f) * 7f)
            val think = 0.22f + 0.78f * head
            val listen = 0.2f + 0.5f * (0.5f + 0.5f * sin(t * 11f + i * 1.3f)) * (0.3f + 0.7f * v)
            val talk = 0.3f + 0.7f * (0.5f + 0.5f * sin(t * 6.3f + i * 0.9f + (i % 5))) * (0.35f + 0.65f * v)
            val k = wIdle * idle + wThink * think + wListen * listen + wTalk * talk
            val alpha = (0.55f + 0.45f * k) * (1f - wThink * (0.55f - 0.65f * head)).coerceIn(0.3f, 1f)
            val len = g.spike[i] * k
            val ca = cos(a); val sa = sin(a)
            val r0 = MARK_RING
            drawLine(lerp(p.accent, p.accentSoft, k).copy(alpha = alpha), at(100f + ca * r0, 100f + sa * r0), at(100f + ca * (r0 + len), 100f + sa * (r0 + len)), w, StrokeCap.Round)
        }

        // the dot field
        if (!small) for (i in g.fieldX.indices) {
            val idle = 0.08f + 0.42f * bump(frac((t - g.fieldWave[i]) / 6.5f), 0.12f, 0.12f)
            val think = 0.06f + 0.7f * exp(-frac((t - g.fieldAngle[i] * 2.4f) / 2.4f) * 7f)
            val listen = 0.06f + 0.64f * exp(-frac((t - (1f - g.fieldDist[i]) * 1.1f) / 1.1f) * 6f) * (0.45f + 0.55f * v)
            val talk = 0.06f + 0.64f * exp(-frac((t - g.fieldDist[i] * 1.1f) / 1.1f) * 6f) * (0.45f + 0.55f * v)
            val b = wIdle * idle + wThink * think + wListen * listen + wTalk * talk
            drawCircle(p.accentSoft.copy(alpha = b.coerceIn(0f, 1f)), g.fieldR[i] * u, at(g.fieldX[i], g.fieldY[i]))
        }

        // the J
        val jr = g.jR * u * (if (small) 1.25f else 1f)
        for (i in g.jX.indices) {
            val pAlong = g.jAlong[i]
            val idle = 0.78f + 0.22f * bump(frac((t - pAlong * 3.2f) / 3.2f), 0.1f, 0.1f)
            val think = 0.28f + 0.72f * exp(-frac((t - pAlong * 1.6f) / 1.6f) * 5f)
            val listen = 0.6f + 0.4f * bump(frac(t - (1f - pAlong) * 0.5f), 0.2f, 0.2f)
            val talk = 0.55f + 0.45f * (0.5f + 0.5f * sin(t * 15f + pAlong * 6f + g.jScatter[i] * 4f)) * (0.4f + 0.6f * v)
            val b = (wIdle * idle + wThink * think + wListen * listen + wTalk * talk).coerceIn(0f, 1f)
            val at = at(g.jX[i], g.jY[i])
            drawCircle(Brush.radialGradient(0f to Color.White.copy(alpha = b), 0.45f to p.accentSoft.copy(alpha = b), 1f to p.accent.copy(alpha = b * 0.9f), center = at, radius = jr), jr, at)
        }
    }
}

/** The J alone, still: Jarvis's small sign beside each reply. No clock, so a long chat costs nothing per frame. */
@Composable
fun MarkGlyph(size: Dp, modifier: Modifier = Modifier) {
    val p = LocalPalette.current
    val g = GEO
    Canvas(modifier.size(size)) {
        val u = this.size.minDimension / 200f
        val o = Offset(center.x - 100f * u, center.y - 100f * u)
        drawCircle(Color(0xFF07080C), 98f * u, center)
        drawCircle(Brush.sweepGradient(listOf(p.accentSoft, lerp(p.accent, Color.Black, 0.45f), p.accent, p.accentSoft), center), 94f * u, center, style = Stroke(maxOf(6f * u, 1f)))
        // the glyph is small, so the J is drawn bigger than in the full mark: it fills the disc
        val k = 1.55f
        for (i in g.jX.indices) {
            val at = Offset(o.x + (100f + (g.jX[i] - 100f) * k) * u, o.y + (100f + (g.jY[i] - 100f) * k) * u)
            drawCircle(p.accentSoft, g.jR * k * u, at)
        }
    }
}
