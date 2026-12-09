package ai.jarvis.phone

import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.semantics.Role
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
    return remember(view) { { kind: Int -> if (Feel.haptics) view.performHapticFeedback(kind) } }
}
const val TICK = HapticFeedbackConstants.CLOCK_TICK
const val TAP = HapticFeedbackConstants.VIRTUAL_KEY
const val CONFIRM = HapticFeedbackConstants.CONFIRM
const val REJECT = HapticFeedbackConstants.REJECT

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
    modifier: Modifier = Modifier, onClick: (() -> Unit)? = null, tint: Color? = null, radius: Dp = 20.dp, pad: Dp = 16.dp,
    lit: Pair<String, Long>? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    val p = LocalPalette.current
    val haptic = rememberHaptics()
    val src = remember { MutableInteractionSource() }
    val pressed by src.collectIsPressedAsState()
    val s by animateFloatAsState(if (pressed) 0.985f else 1f, spring(0.6f, Spring.StiffnessMedium), label = "press")
    val shape = RoundedCornerShape(radius)
    // the edge lights when this card's data has just changed, then eases back
    val now = if (lit != null) rememberNow() else 0L
    val glowEdge by animateFloatAsState(if (lit != null && now - lit.second < 1800) 1f else 0f, tween(600), label = "lit")
    Column(
        modifier
            .scale(s)
            .clip(shape)
            // the Living Instrument panel (.pnl): s2 into s1, a hairline edge that lights when the data changes
            .background(Brush.linearGradient(0f to (if (tint != null) androidx.compose.ui.graphics.lerp(p.s2, tint, 0.08f) else p.s2), 0.6f to p.s1, start = Offset(0f, 0f), end = Offset(180f, 1000f)))
            .border(1.dp, androidx.compose.ui.graphics.lerp(if (tint != null) tint.copy(alpha = 0.3f) else p.line, p.accent.copy(alpha = 0.6f), glowEdge), shape)
            .then(if (onClick != null) Modifier.clickable(src, null, role = Role.Button) { haptic(TAP); onClick() } else Modifier)
            .padding(pad),
        content = content,
    )
}

// ---------- every small button: it dips and dims under your finger with a spring and a haptic tick, then acts. Put it
// first in the modifier chain so the whole button (background included) moves. kind = null when the action already
// gives its own haptic. ----------
fun Modifier.tap(enabled: Boolean = true, kind: Int? = TAP, scale: Float = 0.9f, role: Role? = Role.Button, onClick: () -> Unit): Modifier = composed {
    val haptic = rememberHaptics()
    val src = remember { MutableInteractionSource() }
    val pressed by src.collectIsPressedAsState()
    val s by animateFloatAsState(if (pressed && enabled) scale else 1f, spring(Spring.DampingRatioMediumBouncy, Spring.StiffnessMedium), label = "tap")
    graphicsLayer { scaleX = s; scaleY = s; alpha = 1f - (1f - s) / (1f - scale).coerceAtLeast(0.01f) * 0.25f }
        .clickable(src, null, enabled = enabled, role = role) { kind?.let(haptic); onClick() }
}

// ---------- small type ----------
@Composable
fun Label(text: String, modifier: Modifier = Modifier, color: Color = Muted) =
    Text(text.uppercase(), modifier, style = MaterialTheme.typography.labelSmall, color = color, maxLines = 1, overflow = TextOverflow.Ellipsis)

@Composable
fun Readout(label: String, value: String, modifier: Modifier = Modifier) {
    Column(modifier) {
        Label(label, color = Faint)
        Spacer(Modifier.height(4.dp))
        Text(value, style = MaterialTheme.typography.titleMedium.copy(fontFamily = Mono, fontWeight = FontWeight.Medium, fontSize = 15.sp), maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

// a hairline HUD rule with a lit tick at the start
@Composable
fun HudLine(modifier: Modifier = Modifier) {
    val p = LocalPalette.current
    Box(modifier.fillMaxWidth().height(1.dp).background(p.line))
}

@Composable
fun Dot(color: Color, size: Dp = 7.dp) = Box(Modifier.size(size).clip(CircleShape).background(color))

// ---------- a ring meter (PC load) ----------
@Composable
fun Ring(label: String, pct: Int, size: Dp = 62.dp, color: Color = LocalPalette.current.accent) {
    val LocalLine = LocalPalette.current.line
    val v by animateFloatAsState(pct / 100f, spring(Spring.DampingRatioNoBouncy, Spring.StiffnessVeryLow), label = "ring")
    Column(horizontalAlignment = Alignment.CenterHorizontally) {
        Box(contentAlignment = Alignment.Center) {
            Canvas(Modifier.size(size)) {
                // .ring: r 26 of 62, stroke 5, a line track, the value arc with a soft glow
                val w = 5f / 62f * this.size.minDimension
                val inset = this.size.minDimension * 5f / 62f
                val arc = Size(this.size.width - 2 * inset, this.size.height - 2 * inset)
                drawArc(LocalLine, 0f, 360f, false, Offset(inset, inset), arc, style = Stroke(w))
                drawArc(color.copy(alpha = 0.35f), -90f, 360f * v, false, Offset(inset, inset), arc, style = Stroke(w * 2.2f, cap = StrokeCap.Round))
                drawArc(color, -90f, 360f * v, false, Offset(inset, inset), arc, style = Stroke(w, cap = StrokeCap.Round))
            }
            Text("$pct%", style = TextStyle(fontFamily = Mono, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = LocalPalette.current.ink))
        }
        Spacer(Modifier.height(4.dp))
        Text(label.uppercase(), style = TextStyle(fontFamily = Mono, fontSize = 10.5.sp, letterSpacing = 1.05.sp, color = LocalPalette.current.fnt))
    }
}

@Composable
fun Pill(text: String, color: Color, modifier: Modifier = Modifier) = Chip(text, color, modifier)

fun ago(at: Long): String {
    val m = ((System.currentTimeMillis() - at) / 60000).toInt()
    return when { m < 1 -> "now"; m < 60 -> "${m}m"; m < 2880 -> "${m / 60}h"; else -> "${m / 1440}d" }
}
