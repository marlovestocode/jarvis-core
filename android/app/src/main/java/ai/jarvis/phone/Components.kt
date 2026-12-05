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

// ---------- backdrop: near-black with two slow, blurred accent glows ----------
@Composable
fun Backdrop(content: @Composable BoxScope.() -> Unit) {
    val p = LocalPalette.current
    val t = rememberInfiniteTransition(label = "bg")
    val drift by t.animateFloat(0f, 1f, infiniteRepeatable(tween(18000, easing = LinearEasing), RepeatMode.Reverse), label = "drift")
    Box(Modifier.fillMaxSize().background(p.bg)) {
        Canvas(Modifier.fillMaxSize().blur(90.dp)) {
            drawCircle(p.accent.copy(alpha = 0.22f * p.glow), radius = size.width * 0.55f, center = Offset(size.width * (0.15f + 0.2f * drift), size.height * 0.12f))
            drawCircle(p.glow2.copy(alpha = (if (p.disc) 0.16f else 0.10f) * p.glow), radius = size.width * 0.5f, center = Offset(size.width * (0.95f - 0.2f * drift), size.height * 0.75f))
        }
        // the Disc's bezel: fine gold rings around the top bar's mark, as if the app sits inside the Disc's face
        if (p.disc) Canvas(Modifier.fillMaxSize()) {
            val c = Offset(size.width * 0.5f, size.height * 0.04f)
            for (i in 1..7) drawCircle(p.accentSoft.copy(alpha = 0.055f - i * 0.006f), radius = size.width * (0.22f + i * 0.17f), center = c, style = Stroke(0.7.dp.toPx()))
        }
        content()
    }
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
