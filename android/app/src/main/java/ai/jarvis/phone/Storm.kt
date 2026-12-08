package ai.jarvis.phone

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.sin

// The thunderstorm, shared by the ambient sky and the storm icon. Lightning here is generated, not drawn: each strike
// grows a new forked bolt by midpoint displacement (a jagged main channel with branches and twigs), so no two strikes
// look the same. A strike has the shape of the real thing: a dim stepped leader feeling its way down, then a blinding
// return stroke, a dark gap, one or two re-strokes down the same channel, and an afterglow. Between strikes the clouds
// light up from inside (sheet lightning) and far-off flickers wash the horizon.

val BoltCore = Color(0xFFF6F3FF)
val BoltGlow = Color(0xFFA99BFF)     // electric violet-blue: the air around the channel
val CloudLit = Color(0xFFD8D2FF)

class BoltArm(val pts: List<Offset>, val weight: Float)

/** A jagged line from [a] to [b]: each pass splits every segment and pushes its middle sideways by up to [rough] of its length. */
internal fun displace(seed: Int, a: Offset, b: Offset, depth: Int, rough: Float): List<Offset> {
    var pts = listOf(a, b)
    var off = (b - a).getDistance() * rough
    for (lv in 0 until depth) {
        val n = ArrayList<Offset>(pts.size * 2)
        for (i in 0 until pts.size - 1) {
            val p = pts[i]; val q = pts[i + 1]
            n.add(p)
            val dir = q - p; val len = dir.getDistance().coerceAtLeast(1e-3f)
            val perp = Offset(-dir.y / len, dir.x / len)
            n.add((p + q) / 2f + perp * ((hash01(seed * 131 + lv * 977 + i, 71) - 0.5f) * 2f * off))
        }
        n.add(pts.last()); pts = n; off *= 0.52f
    }
    return pts
}

/** A forked bolt: the main channel (weight 1), [branches] side channels off it (thinner), and a twig off some of those. */
fun forkedBolt(seed: Int, start: Offset, end: Offset, depth: Int = 6, branches: Int = 3, rough: Float = 0.2f): List<BoltArm> {
    val main = displace(seed, start, end, depth, rough)
    val arms = arrayListOf(BoltArm(main, 1f))
    val reach = (end - start).getDistance()
    for (k in 0 until branches) {
        val i = (main.size * (0.12f + 0.62f * hash01(seed * 7 + k, 72))).toInt().coerceIn(1, main.size - 2)
        val from = main[i]
        val ahead = main[(i + main.size / 8).coerceAtMost(main.size - 1)] - from
        val len0 = ahead.getDistance().coerceAtLeast(1e-3f)
        val side = if (hash01(seed * 3 + k, 73) > 0.5f) 1f else -1f
        val ang = side * (0.35f + 0.5f * hash01(seed * 5 + k, 74))
        val dir = Offset(ahead.x / len0, ahead.y / len0).let { Offset(it.x * cos(ang) - it.y * sin(ang), it.x * sin(ang) + it.y * cos(ang)) }
        val len = reach * (0.16f + 0.24f * hash01(seed * 11 + k, 75))
        val arm = displace(seed * 13 + k, from, from + dir * len, (depth - 2).coerceAtLeast(2), 0.28f)
        arms.add(BoltArm(arm, 0.5f))
        if (hash01(seed * 17 + k, 76) > 0.35f) {
            val j = arm.size / 2
            val tw = Offset(dir.x * cos(-ang) - dir.y * sin(-ang), dir.x * sin(-ang) + dir.y * cos(-ang))
            arms.add(BoltArm(displace(seed * 19 + k, arm[j], arm[j] + tw * len * 0.45f, (depth - 3).coerceAtLeast(2), 0.3f), 0.28f))
        }
    }
    return arms
}

/**
 * Draws [arms] at [env] (0..1 brightness). [grow] (0..1) shows how far down the leader has reached: arms appear only
 * where the leader has been. [scale] multiplies the line widths (1 = phone-size sky, about 0.1 for a 24-unit icon).
 */
fun DrawScope.drawBolt(arms: List<BoltArm>, env: Float, grow: Float = 1f, scale: Float = 1f, core: Color = BoltCore, glow: Color = BoltGlow, halo: Boolean = true) {
    if (env <= 0.01f || arms.isEmpty()) return
    val top = arms[0].pts.first().y; val bottom = arms[0].pts.last().y
    val reachY = top + (bottom - top) * grow.coerceIn(0f, 1f)
    val d = density * scale
    for (arm in arms) {
        val path = Path(); var started = false
        for (p in arm.pts) { if (p.y > reachY + 0.5f && grow < 1f) break; if (!started) { path.moveTo(p.x, p.y); started = true } else path.lineTo(p.x, p.y) }
        if (!started) continue
        val wt = arm.weight
        val join = if (halo) StrokeJoin.Round else StrokeJoin.Miter
        if (halo) drawPath(path, glow.copy(alpha = 0.07f * env), style = Stroke(20f * d * wt, cap = StrokeCap.Round, join = StrokeJoin.Round))
        if (halo) drawPath(path, glow.copy(alpha = 0.22f * env), style = Stroke(7f * d * wt, cap = StrokeCap.Round, join = join))
        else if (wt >= 1f) for (k in 1..3) {
            // small sizes: a soft glow pooled along the channel instead of an outline
            val c = arm.pts[(arm.pts.size - 1) * k / 4]; val r = 6f * d
            drawCircle(Brush.radialGradient(listOf(glow.copy(alpha = 0.4f * env), Color.Transparent), c, r), r, c)
        }
        // the channel itself: a ribbon that tapers toward its tip, with sharp corners, so it reads as electricity, not a tube
        val shown = if (grow < 1f) arm.pts.takeWhile { it.y <= reachY + 0.5f } else arm.pts
        if (shown.size >= 2) drawPath(ribbon(shown, (2.4f * wt).coerceAtLeast(0.9f) * d), core.copy(alpha = (0.55f + 0.45f * wt) * env.coerceAtMost(1f)))
    }
}

/** A filled outline around [pts], [width] wide at the start and narrowing to a quarter of that at the end. */
internal fun ribbon(pts: List<Offset>, width: Float): Path {
    val n = pts.size
    val left = ArrayList<Offset>(n); val right = ArrayList<Offset>(n)
    for (i in 0 until n) {
        val a = pts[(i - 1).coerceAtLeast(0)]; val b = pts[(i + 1).coerceAtMost(n - 1)]
        val dir = b - a; val len = dir.getDistance().coerceAtLeast(1e-3f)
        val nrm = Offset(-dir.y / len, dir.x / len)
        val hw = width / 2f * (1f - 0.75f * i / (n - 1).coerceAtLeast(1))
        left.add(pts[i] + nrm * hw); right.add(pts[i] - nrm * hw)
    }
    return Path().apply {
        moveTo(left[0].x, left[0].y); for (i in 1 until n) lineTo(left[i].x, left[i].y)
        for (i in n - 1 downTo 0) lineTo(right[i].x, right[i].y); close()
    }
}

// ---------- timing ----------

/** One strike: which one ([cycle]), its brightness now ([env]), and how far its leader has grown ([grow]). */
class Strike(val cycle: Int, val env: Float, val grow: Float)

private const val STRIKE_EVERY = 7f

/** The strike envelope at [t]: leader, return stroke, gap, re-strokes, afterglow; dark most of the time. */
fun strike(t: Float, every: Float = STRIKE_EVERY, salt: Int = 0): Strike {
    val c = floor(t / every).toInt()
    val dt = t - c * every - (1.2f + (every - 2.8f) * hash01(c, 77 + salt))
    val third = hash01(c, 78 + salt) > 0.45f
    val env = when {
        dt < 0f -> 0f
        dt < 0.07f -> 0.3f * (dt / 0.07f)            // stepped leader, dim
        dt < 0.12f -> 1f                               // return stroke
        dt < 0.17f -> 0.12f
        dt < 0.25f -> 0.85f                            // re-stroke
        dt < 0.31f -> 0.1f
        dt < 0.36f -> if (third) 0.6f else 0.1f
        else -> (0.42f * exp(-(dt - 0.36f) * 4.5f)).let { if (it < 0.01f) 0f else it }
    }
    return Strike(c, env, if (dt < 0f) 0f else (dt / 0.07f).coerceAtMost(1f))
}

/** The ambient storm's main strike brightness (kept for callers that want one number, such as a haptic or a sound cue). */
internal fun lightning(t: Float): Float = strike(t).env

/** Sheet lightning: a cloud lighting up from inside at ([x], [y]) as fractions of the frame. */
private class Sheet(val env: Float, val x: Float, val y: Float)

private fun sheet(t: Float): Sheet {
    val every = 3.1f; val c = floor(t / every).toInt()
    val dt = t - c * every - (0.3f + 2.2f * hash01(c, 80))
    val env = when {
        dt < 0f -> 0f
        dt < 0.08f -> 0.6f
        dt < 0.14f -> 0.15f
        dt < 0.22f -> 0.45f
        else -> (0.35f * exp(-(dt - 0.22f) * 6f)).let { if (it < 0.01f) 0f else it }
    }
    return Sheet(env, 0.1f + 0.8f * hash01(c, 81), 0.06f + 0.2f * hash01(c, 82))
}

// ---------- the ambient storm ----------

internal fun DrawScope.storm(t: Float, day: Boolean, tilt0: Float) {
    val w = size.width; val h = size.height
    val gust = 0.5f + 0.5f * sin(t * 0.33f) * sin(t * 0.11f + 1f)
    val tilt = tilt0 * 1.4f + 0.16f * gust
    val st = strike(t); val sh = sheet(t)
    // the strike's geometry, new every cycle
    val x0 = w * (0.15f + 0.7f * hash01(st.cycle, 83))
    val start = Offset(x0, h * 0.09f)
    val end = Offset(x0 + (hash01(st.cycle, 84) - 0.5f) * w * 0.35f, h * (0.6f + 0.25f * hash01(st.cycle, 85)))
    // heavy shelf: a dark band hanging over the top
    drawRect(Brush.verticalGradient(0f to Color(0xFF0E0C1E).copy(alpha = 0.55f), 0.38f to Color.Transparent))
    // light inside the clouds, behind them
    if (sh.env > 0f) { val c = Offset(sh.x * w, sh.y * h); drawCircle(Brush.radialGradient(listOf(CloudLit.copy(alpha = 0.32f * sh.env), Color.Transparent), c, w * 0.5f), w * 0.5f, c) }
    if (st.env > 0f) drawCircle(Brush.radialGradient(listOf(CloudLit.copy(alpha = 0.5f * st.env), BoltGlow.copy(alpha = 0.12f * st.env), Color.Transparent), start, w * 0.8f), w * 0.8f, start)
    // far-off flicker low on the horizon
    val far = strike(t + 2.3f, 4.3f, salt = 9).env * 0.5f
    if (far > 0f) { val c = Offset(w * (0.2f + 0.6f * hash01(floor((t + 2.3f) / 4.3f).toInt(), 86)), h * 0.5f); drawCircle(Brush.radialGradient(listOf(BoltGlow.copy(alpha = 0.16f * far), Color.Transparent), c, w * 0.45f), w * 0.45f, c) }
    val lit = (st.env + sh.env * 0.5f).coerceAtMost(1f)
    clouds(t, 8, day, tilt * 1.3f, lit, dark = true)
    drawBolt(forkedBolt(st.cycle, start, end, depth = 6, branches = 3 + (hash01(st.cycle, 87) * 2).toInt()), st.env, st.grow)
    rain(t, 230, tilt, light = false, lit = lit)
    splashes(t, 20)
    // where it lands
    if (st.env > 0.05f && st.grow >= 1f) drawCircle(Brush.radialGradient(listOf(BoltCore.copy(alpha = 0.3f * st.env), BoltGlow.copy(alpha = 0.1f * st.env), Color.Transparent), end, w * 0.32f), w * 0.32f, end)
    val flash = st.env * 0.2f + sh.env * 0.05f + far * 0.03f
    if (flash > 0f) drawRect(Color(0xFFDCE0FF).copy(alpha = flash))
}
