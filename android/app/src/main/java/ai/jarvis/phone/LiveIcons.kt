package ai.jarvis.phone

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathMeasure
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import kotlin.math.abs
import kotlinx.coroutines.launch
import kotlin.math.sin

// Icons that answer: each one shows a change of state with a small, meaningful motion instead of swapping a picture.
// All are line icons on the 24 grid with the design's 1.8 stroke and round caps, so they sit beside Glyph(). They take
// their state as a parameter and animate between states on their own; the caller keeps the state and the click.
//   DrawIn       any SVG path drawn in along its length (the design's "draw" keyframe) — confirmations, empty states
//   CheckMorph   a ring that fills and draws a tick when done (list items, routines)
//   LockMorph    the shackle lifts and swings open on unlock (the fingerprint gate)
//   BellSwing    the bell swings and the badge pops when the count goes up
//   RefreshSpin  turns while busy and settles on a whole turn when done
//   MicLive      the mic becomes a live level meter while listening

private fun stroke(u: Float, w: Float = 1.8f) = Stroke(w * u, cap = StrokeCap.Round, join = StrokeJoin.Round)

/** [d] (an SVG path on a 24 grid) drawn in from its start over [durationMs], once per [key]. */
@Composable
fun DrawIn(d: String, color: Color = LocalPalette.current.accent, size: Dp = 24.dp, modifier: Modifier = Modifier, durationMs: Int = 700, delayMs: Int = 0, key: Any? = Unit, animate: Boolean = true) {
    val path = remember(d) { PathParser().parsePathString(d).toPath() }
    val measure = remember(d) { PathMeasure().apply { setPath(path, false) } }
    val p = remember(key) { Animatable(if (animate) 0f else 1f) }
    LaunchedEffect(key, animate) { if (animate) { p.snapTo(0f); kotlinx.coroutines.delay(delayMs.toLong()); p.animateTo(1f, tween(durationMs, easing = FastOutSlowInEasing)) } else p.snapTo(1f) }
    Canvas(modifier.size(size)) {
        val u = this.size.minDimension / 24f
        val seg = Path()
        measure.getSegment(0f, measure.length * p.value, seg, true)
        scale(u, u, Offset.Zero) { drawPath(seg, color, style = Stroke(1.8f, cap = StrokeCap.Round, join = StrokeJoin.Round)) }
    }
}

@Composable
fun CheckMorph(checked: Boolean, color: Color = LocalPalette.current.accent, size: Dp = 22.dp, modifier: Modifier = Modifier) {
    val p = LocalPalette.current
    val fill by animateFloatAsState(if (checked) 1f else 0f, spring(dampingRatio = 0.55f, stiffness = Spring.StiffnessMediumLow), label = "fill")
    val tick by animateFloatAsState(if (checked) 1f else 0f, tween(if (checked) 360 else 160, delayMillis = if (checked) 90 else 0, easing = FastOutSlowInEasing), label = "tick")
    val measure = remember { PathMeasure().apply { setPath(Path().apply { moveTo(7.2f, 12.4f); lineTo(10.6f, 15.6f); lineTo(16.8f, 8.8f) }, false) } }
    Canvas(modifier.size(size)) {
        val u = this.size.minDimension / 24f
        val c = center
        drawCircle(p.line2, 9.5f * u, c, style = stroke(u, 1.5f))
        if (fill > 0.01f) {
            drawCircle(Brush.radialGradient(listOf(color.copy(alpha = 0.35f * fill), Color.Transparent), c, 13f * u), 13f * u, c)
            drawCircle(color, 9.5f * u * fill.coerceAtMost(1.08f), c)
        }
        if (tick > 0.01f) {
            val seg = Path(); measure.getSegment(0f, measure.length * tick, seg, true)
            scale(u, u, Offset.Zero) { drawPath(seg, p.accInk, style = Stroke(2.2f, cap = StrokeCap.Round, join = StrokeJoin.Round)) }
        }
    }
}

@Composable
fun LockMorph(unlocked: Boolean, color: Color = LocalPalette.current.ink, size: Dp = 24.dp, modifier: Modifier = Modifier, openColor: Color = LocalPalette.current.accent) {
    val o by animateFloatAsState(if (unlocked) 1f else 0f, spring(dampingRatio = 0.5f, stiffness = Spring.StiffnessLow), label = "lock")
    Canvas(modifier.size(size)) {
        val u = this.size.minDimension / 24f
        val col = lerpColor(color, openColor, o.coerceIn(0f, 1f))
        // shackle: lifts 2.5 units, then swings on its left leg
        translate(0f, -2.5f * u * o.coerceIn(0f, 1.2f)) {
            rotate(-28f * o, Offset(7f * u, 11f * u)) {
                val sh = Path().apply { moveTo(7f * u, 11f * u); lineTo(7f * u, 7f * u); arcTo(androidx.compose.ui.geometry.Rect(7f * u, 2f * u, 17f * u, 12f * u), 180f, 180f, false); lineTo(17f * u, 11f * u) }
                drawPath(sh, col, style = stroke(u))
            }
        }
        drawRoundRect(col, Offset(3f * u, 11f * u), Size(18f * u, 11f * u), CornerRadius(2.4f * u), style = stroke(u))
        if (o > 0.02f) drawRoundRect(openColor.copy(alpha = 0.16f * o.coerceIn(0f, 1f)), Offset(3f * u, 11f * u), Size(18f * u, 11f * u), CornerRadius(2.4f * u))
        // keyhole
        drawCircle(col, 1.3f * u, Offset(12f * u, 15.6f * u))
        drawLine(col, Offset(12f * u, 16f * u), Offset(12f * u, 18.4f * u), 1.6f * u, StrokeCap.Round)
    }
}

@Composable
fun BellSwing(count: Int, color: Color = LocalPalette.current.mut, size: Dp = 24.dp, modifier: Modifier = Modifier, badge: Color = Warn, showBadge: Boolean = true) {
    val swing = remember { Animatable(0f) }
    val pop = remember { Animatable(if (count > 0) 1f else 0f) }
    val last = remember { intArrayOf(count) }
    val ring = LocalPalette.current.bg
    LaunchedEffect(count) {
        val up = count > last[0]; last[0] = count
        if (count == 0) { pop.animateTo(0f, tween(180)); return@LaunchedEffect }
        if (up) {
            kotlinx.coroutines.coroutineScope {
                launch { pop.snapTo(0.4f); pop.animateTo(1f, spring(dampingRatio = 0.4f, stiffness = Spring.StiffnessMedium)) }
                launch { for (a in listOf(18f, -15f, 11f, -7f, 4f, 0f)) swing.animateTo(a, tween(110, easing = LinearEasing)) }
            }
        } else pop.snapTo(1f)
    }
    Canvas(modifier.size(size)) {
        val u = this.size.minDimension / 24f
        rotate(swing.value, Offset(12f * u, 3f * u)) {
            val bell = Path().apply {
                moveTo(6f * u, 8f * u); cubicTo(6f * u, 4.7f * u, 8.7f * u, 2f * u, 12f * u, 2f * u); cubicTo(15.3f * u, 2f * u, 18f * u, 4.7f * u, 18f * u, 8f * u)
                cubicTo(18f * u, 15f * u, 21f * u, 17f * u, 21f * u, 17f * u); lineTo(3f * u, 17f * u); cubicTo(3f * u, 17f * u, 6f * u, 15f * u, 6f * u, 8f * u)
            }
            drawPath(bell, color, style = stroke(u))
            // the clapper swings a little behind the bell
            translate(-swing.value * 0.06f * u, 0f) { drawArc(color, 0f, 180f, false, Offset(9.8f * u, 18.6f * u), Size(4.4f * u, 3.6f * u), style = stroke(u)) }
        }
        if (showBadge && pop.value > 0.01f) {
            val c = Offset(18.5f * u, 5f * u)
            drawCircle(ring, 4.6f * u * pop.value, c)
            drawCircle(badge, 3.4f * u * pop.value, c)
        }
    }
}

@Composable
fun RefreshSpin(spinning: Boolean, color: Color = LocalPalette.current.mut, size: Dp = 24.dp, modifier: Modifier = Modifier) {
    val turn = remember { Animatable(0f) }
    LaunchedEffect(spinning) {
        if (spinning) while (true) turn.animateTo(turn.value + 360f, tween(900, easing = LinearEasing))
        else { val to = (kotlin.math.ceil(turn.value / 360f) * 360f).let { if (it - turn.value < 40f) it + 360f else it }; turn.animateTo(to, spring(dampingRatio = 0.6f, stiffness = Spring.StiffnessLow)); turn.snapTo(0f) }
    }
    val path = remember { PathParser().parsePathString("M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8M21 3v5h-5M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16M8 16H3v5").toPath() }
    Canvas(modifier.size(size)) {
        val u = this.size.minDimension / 24f
        rotate(turn.value, center) { scale(u, u, Offset.Zero) { drawPath(path, color, style = Stroke(1.8f, cap = StrokeCap.Round, join = StrokeJoin.Round)) } }
    }
}

/** The mic; while [listening] it turns into five bars that follow [level] (0..1, the input loudness) with a little life of their own. */
@Composable
fun MicLive(listening: Boolean, level: Float = 0.5f, color: Color = LocalPalette.current.accent, size: Dp = 24.dp, modifier: Modifier = Modifier) {
    val m by animateFloatAsState(if (listening) 1f else 0f, tween(320, easing = FastOutSlowInEasing), label = "mic")
    val lv by animateFloatAsState(level.coerceIn(0f, 1f), spring(stiffness = Spring.StiffnessMedium), label = "lv")
    val clock = rememberClock(listening)
    Canvas(modifier.size(size)) {
        val u = this.size.minDimension / 24f
        if (m < 0.999f) {
            val a = 1f - m
            scale(1f - 0.3f * m, center) {
                drawRoundRect(color.copy(alpha = a), Offset(9f * u, 2f * u), Size(6f * u, 13f * u), CornerRadius(3f * u), style = stroke(u))
                drawArc(color.copy(alpha = a), 0f, 180f, false, Offset(5f * u, 3f * u), Size(14f * u, 14f * u), style = stroke(u))
                drawLine(color.copy(alpha = a), Offset(12f * u, 19f * u), Offset(12f * u, 22f * u), 1.8f * u, StrokeCap.Round)
            }
        }
        if (m > 0.001f) {
            val t = clock.value
            for (i in 0 until 5) {
                val mid = 1f - abs(i - 2) / 2.6f
                val wob = 0.5f + 0.5f * sin(t * (6f + i * 1.3f) + i * 1.7f)
                val hgt = (3f + 15f * mid * (0.35f + 0.65f * lv) * (0.55f + 0.45f * wob)) * m
                val x = (4f + i * 4f) * u
                drawLine(color, Offset(x, 12f * u - hgt * u / 2), Offset(x, 12f * u + hgt * u / 2), 2.2f * u, StrokeCap.Round)
            }
        }
    }
}

