package ai.jarvis.phone

import android.view.HapticFeedbackConstants
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.withFrameNanos
import kotlin.math.sin
import kotlin.math.cos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

// ---------- haptics ----------
@Composable
fun rememberHaptics(): (Int) -> Unit {
    val view = LocalView.current
    return remember(view) { { kind: Int -> view.performHapticFeedback(kind) } }
}
const val TICK = HapticFeedbackConstants.CLOCK_TICK
const val TAP = HapticFeedbackConstants.VIRTUAL_KEY
const val CONFIRM = HapticFeedbackConstants.CONFIRM
const val REJECT = HapticFeedbackConstants.REJECT

// ---------- backdrop: a holographic HUD behind everything. A large reticle half off the right edge (segmented arcs,
// a tick scale, reactor-style arc bars, a radar sweep), a smaller counter-rotating one low on the left, a dot grid
// that lights up as a scan band passes, a scrolling edge ruler, and two tiny readouts. All thin lines in the accent
// at low alpha, so it reads as instruments behind glass, never over the cards. The clock is read only while drawing:
// one redraw a frame, no recomposition, no blur. ----------
@Composable
fun Backdrop(content: @Composable BoxScope.() -> Unit) {
    val p = LocalPalette.current
    val clock = remember { mutableFloatStateOf(0f) }
    LaunchedEffect(Unit) { val t0 = withFrameNanos { it }; while (true) withFrameNanos { clock.floatValue = (it - t0) / 1e9f } }
    val measurer = rememberTextMeasurer()
    val tiny = TextStyle(fontFamily = Mono, fontSize = 8.sp, letterSpacing = 1.2.sp)
    Box(Modifier.fillMaxSize().background(p.bg)) {
        Canvas(Modifier.fillMaxSize()) {
            val t = clock.floatValue
            val w = size.width; val h = size.height
            val g = p.glow.coerceIn(0.15f, 1f)
            val line = p.accentSoft
            val px = 1.dp.toPx()
            // depth: two dim light pools
            fun pool(color: Color, a: Float, x: Float, y: Float, r: Float) {
                val c = Offset(w * x, h * y)
                drawCircle(Brush.radialGradient(listOf(color.copy(alpha = a * g), color.copy(alpha = 0f)), c, w * r), w * r, c)
            }
            pool(p.accent, 0.10f, 0.85f + 0.05f * sin(t / 23f), 0.42f, 0.8f)
            pool(p.glow2, 0.08f, 0.1f, 0.86f + 0.04f * cos(t / 19f), 0.6f)

            // dot grid, brightened where the scan band passes (one sweep every 9 s)
            val step = 22.dp.toPx()
            val scanY = ((t / 9f) % 1f) * (h + 200 * px) - 100 * px
            var y = step / 2
            while (y < h) {
                val near = (1f - kotlin.math.abs(y - scanY) / (90 * px)).coerceIn(0f, 1f)
                val a = (0.035f + 0.16f * near * near) * g
                var x = step / 2
                while (x < w) { drawCircle(line.copy(alpha = a), 0.75f * px, Offset(x, y)); x += step }
                y += step
            }
            drawRect(Brush.verticalGradient(listOf(line.copy(alpha = 0f), line.copy(alpha = 0.05f * g), line.copy(alpha = 0f)), scanY - 40 * px, scanY + 40 * px), Offset(0f, scanY - 40 * px), Size(w, 80 * px))
            drawLine(line.copy(alpha = 0.10f * g), Offset(0f, scanY), Offset(w, scanY), 0.6f * px)

            // the reticle: segments, ticks, reactor bars, sweep
            fun reticle(c: Offset, r: Float, spin: Float, a: Float) {
                val col = line.copy(alpha = a * g)
                drawCircle(col.copy(alpha = a * g * 0.5f), r * 1.14f, c, style = Stroke(0.6f * px, pathEffect = PathEffect.dashPathEffect(floatArrayOf(2 * px, 7 * px))))
                rotate(spin * 6f, c) { for (i in 0 until 12) drawArc(col, i * 30f + 3f, 22f, false, Offset(c.x - r, c.y - r), Size(2 * r, 2 * r), style = Stroke(1.2f * px)) }
                val r2 = r * 0.86f
                rotate(-spin * 3f, c) {
                    for (i in 0 until 120) {
                        val ang = Math.toRadians(i * 3.0); val len = if (i % 10 == 0) 9 * px else 4 * px
                        val cx = cos(ang).toFloat(); val sy = sin(ang).toFloat()
                        drawLine(col.copy(alpha = a * g * (if (i % 10 == 0) 1f else 0.6f)), Offset(c.x + cx * r2, c.y + sy * r2), Offset(c.x + cx * (r2 - len), c.y + sy * (r2 - len)), 0.8f * px)
                    }
                }
                val r3 = r * 0.7f
                rotate(spin * 14f, c) {
                    for ((st, sw) in listOf(0f to 40f, 130f to 24f, 220f to 62f)) drawArc(p.accent.copy(alpha = a * g * 1.3f), st, sw, false, Offset(c.x - r3, c.y - r3), Size(2 * r3, 2 * r3), style = Stroke(3 * px, cap = StrokeCap.Round))
                }
                drawCircle(col.copy(alpha = a * g * 0.6f), r * 0.5f, c, style = Stroke(0.6f * px))
                rotate(spin * 30f, c) {
                    drawArc(Brush.sweepGradient(listOf(p.accent.copy(alpha = 0f), p.accent.copy(alpha = 0f), p.accent.copy(alpha = 0.09f * g)), c), -60f, 60f, true, Offset(c.x - r2, c.y - r2), Size(2 * r2, 2 * r2))
                }
                drawLine(col, Offset(c.x - r * 0.08f, c.y), Offset(c.x + r * 0.08f, c.y), 0.8f * px)
                drawLine(col, Offset(c.x, c.y - r * 0.08f), Offset(c.x, c.y + r * 0.08f), 0.8f * px)
            }
            val big = Offset(w * 1.02f, h * 0.44f)
            reticle(big, w * 0.46f, t, 0.15f)
            reticle(Offset(w * 0.04f, h * 0.9f), w * 0.2f, -t * 1.3f, 0.11f)

            // edge ruler on the left, scrolling slowly, with a marker that drifts along it
            val tick = 12.dp.toPx(); val off = (t * 8 * px) % tick
            var ry = -off
            while (ry < h) { val major = (((ry + off) / tick).toInt() % 5 == 0); drawLine(line.copy(alpha = (if (major) 0.10f else 0.05f) * g), Offset(0f, ry), Offset(if (major) 10 * px else 5 * px, ry), 0.8f * px); ry += tick }
            val my = h * (0.5f + 0.3f * sin(t / 6f))
            drawLine(p.accent.copy(alpha = 0.35f * g), Offset(0f, my), Offset(16 * px, my), 1.2f * px)

            // readouts next to the big reticle: its bearing and the scan line's position
            val brg = ((t * 6f) % 360f + 360f) % 360f
            drawText(measurer, "BRG %05.1f".format(brg), Offset(w * 0.5f, h * 0.44f - w * 0.46f - 14 * px), tiny.copy(color = line.copy(alpha = 0.28f * g)))
            drawText(measurer, "SCN %03d".format((((scanY / h).coerceIn(0f, 1f)) * 999).toInt()), Offset(w * 0.58f, h * 0.44f + w * 0.46f + 4 * px), tiny.copy(color = line.copy(alpha = 0.22f * g)))
        }
        content()
    }
}

// ---------- rise: a screen's cards arrive one after another (fade and a short lift) when the screen opens. Cards
// scrolled back into view later just appear: only cards composed within the first moment after "born" animate. ----------
fun Modifier.rise(index: Int, born: Long): Modifier = composed {
    val fresh = remember { System.currentTimeMillis() - born < 500 }
    val a = remember { androidx.compose.animation.core.Animatable(if (fresh) 0f else 1f) }
    LaunchedEffect(Unit) { if (fresh) { kotlinx.coroutines.delay(45L * index.coerceAtMost(8)); a.animateTo(1f, spring(0.9f, Spring.StiffnessLow)) } }
    graphicsLayer { alpha = a.value; translationY = (1f - a.value) * 18.dp.toPx() }
}

// ---------- glass card: frosted fill, hairline edge, a top highlight, spring press ----------
@Composable
fun Glass(
    modifier: Modifier = Modifier, onClick: (() -> Unit)? = null, tint: Color? = null, radius: Dp = 26.dp, pad: Dp = 18.dp,
    content: @Composable ColumnScope.() -> Unit,
) {
    val p = LocalPalette.current
    val haptic = rememberHaptics()
    val src = remember { MutableInteractionSource() }
    val pressed by src.collectIsPressedAsState()
    val s by animateFloatAsState(if (pressed) 0.97f else 1f, spring(Spring.DampingRatioMediumBouncy, Spring.StiffnessMedium), label = "press")
    val shape = RoundedCornerShape(radius)
    val accent = tint ?: Color.White
    Column(
        modifier
            .scale(s)
            .clip(shape)
            .background(Brush.verticalGradient(listOf(accent.copy(alpha = if (tint != null) 0.14f else 0.075f), Color.White.copy(alpha = 0.025f))))
            .border(0.6.dp, Brush.verticalGradient(listOf(p.edge.copy(alpha = if (p.disc) 0.30f else 0.20f), p.edge.copy(alpha = 0.04f))), shape)
            .then(if (onClick != null) Modifier.clickable(src, null) { haptic(TAP); onClick() } else Modifier)
            .padding(pad),
        content = content,
    )
}

// ---------- every small button: it dips and dims under your finger with a spring and a haptic tick, then acts. Put it
// first in the modifier chain so the whole button (background included) moves. kind = null when the action already
// gives its own haptic. ----------
fun Modifier.tap(enabled: Boolean = true, kind: Int? = TAP, scale: Float = 0.9f, onClick: () -> Unit): Modifier = composed {
    val haptic = rememberHaptics()
    val src = remember { MutableInteractionSource() }
    val pressed by src.collectIsPressedAsState()
    val s by animateFloatAsState(if (pressed && enabled) scale else 1f, spring(Spring.DampingRatioMediumBouncy, Spring.StiffnessMedium), label = "tap")
    graphicsLayer { scaleX = s; scaleY = s; alpha = 1f - (1f - s) / (1f - scale).coerceAtLeast(0.01f) * 0.25f }
        .clickable(src, null, enabled = enabled) { kind?.let(haptic); onClick() }
}

// ---------- small type ----------
@Composable
fun Label(text: String, modifier: Modifier = Modifier, color: Color = Muted) =
    Text(text.uppercase(), modifier, style = MaterialTheme.typography.labelSmall, color = color, maxLines = 1)

@Composable
fun Readout(label: String, value: String, modifier: Modifier = Modifier) {
    Column(modifier) {
        Label(label, color = Faint)
        Spacer(Modifier.height(4.dp))
        Text(value, style = MaterialTheme.typography.titleMedium.copy(fontFamily = Mono, fontWeight = FontWeight.Medium, fontSize = 15.sp), maxLines = 1)
    }
}

// a hairline HUD rule with a lit tick at the start
@Composable
fun HudLine(modifier: Modifier = Modifier) {
    val p = LocalPalette.current
    Row(modifier.fillMaxWidth().height(1.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.width(18.dp).height(1.dp).background(p.accent))
        Box(Modifier.weight(1f).height(1.dp).background(Brush.horizontalGradient(listOf(Hairline, Color.Transparent))))
    }
}

@Composable
fun Dot(color: Color, size: Dp = 7.dp) = Box(Modifier.size(size).clip(CircleShape).background(color))

// ---------- a ring meter (PC load) ----------
@Composable
fun Ring(label: String, pct: Int, size: Dp = 64.dp, color: Color = LocalPalette.current.accent) {
    val v by animateFloatAsState(pct / 100f, spring(Spring.DampingRatioNoBouncy, Spring.StiffnessVeryLow), label = "ring")
    Column(horizontalAlignment = Alignment.CenterHorizontally) {
        Box(contentAlignment = Alignment.Center) {
            Canvas(Modifier.size(size)) {
                val w = 5.dp.toPx()
                drawArc(Color.White.copy(alpha = 0.08f), 0f, 360f, false, Offset(w / 2, w / 2), Size(this.size.width - w, this.size.height - w), style = Stroke(w))
                drawArc(color, -90f, 360f * v, false, Offset(w / 2, w / 2), Size(this.size.width - w, this.size.height - w), style = Stroke(w, cap = StrokeCap.Round))
            }
            Text("$pct%", style = MaterialTheme.typography.labelMedium.copy(color = Ink, fontWeight = FontWeight.SemiBold))
        }
        Spacer(Modifier.height(6.dp))
        Label(label, color = Faint)
    }
}

@Composable
fun Pill(text: String, color: Color, modifier: Modifier = Modifier) {
    Row(
        modifier.clip(RoundedCornerShape(50)).background(color.copy(alpha = 0.10f)).border(0.6.dp, color.copy(alpha = 0.35f), RoundedCornerShape(50)).padding(horizontal = 10.dp, vertical = 5.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Dot(color, 6.dp)
        Spacer(Modifier.width(6.dp))
        Text(text, style = MaterialTheme.typography.labelMedium.copy(color = Ink.copy(alpha = 0.85f)), maxLines = 1)
    }
}

fun ago(at: Long): String {
    val m = ((System.currentTimeMillis() - at) / 60000).toInt()
    return when { m < 1 -> "now"; m < 60 -> "${m}m"; else -> "${m / 60}h" }
}
