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
            drawCircle(Color(0xFF3A6BFF).copy(alpha = 0.10f * p.glow), radius = size.width * 0.5f, center = Offset(size.width * (0.95f - 0.2f * drift), size.height * 0.75f))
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
            .border(0.6.dp, Brush.verticalGradient(listOf(Color.White.copy(alpha = 0.20f), Color.White.copy(alpha = 0.04f))), shape)
            .then(if (onClick != null) Modifier.clickable(src, null) { haptic(TAP); onClick() } else Modifier)
            .padding(pad),
        content = content,
    )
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

// The orb's clock. Rings used to be infinite tweens whose length changed with `thinking`, so every switch restarted
// them and the rings jumped. Now one frame-clock phase runs at a speed that eases between idle and busy, so the
// rings speed up and settle smoothly at the display's own rate (120 Hz on the S25). The phase is read only while
// drawing, so a frame costs a redraw, not a recomposition.
@Composable
fun rememberOrbPhase(busy: Boolean): Pair<androidx.compose.runtime.State<Float>, Float> {
    val energy by animateFloatAsState(if (busy) 1f else 0f, spring(Spring.DampingRatioNoBouncy, Spring.StiffnessVeryLow), label = "energy")
    val phase = remember { androidx.compose.runtime.mutableFloatStateOf(0f) }
    val e by androidx.compose.runtime.rememberUpdatedState(energy)
    androidx.compose.runtime.LaunchedEffect(Unit) {
        var last = 0L
        while (true) androidx.compose.runtime.withFrameNanos { n ->
            if (last != 0L) phase.floatValue = (phase.floatValue + (n - last) / 1e9f * (1f + 1.9f * e)) % 3600f
            last = n
        }
    }
    return phase to energy
}

// ---------- the logo ("Halo"): one open ring with a bright head circling a glass lens and a soft core. The ring
// speeds up and a second, short arc wakes on the inside while Jarvis is thinking; the core swells with the voice
// level while listening. The launcher icon (res/drawable/ic_fg.xml) is the same drawing at rest. ----------
@Composable
fun Orb(size: Dp, thinking: Boolean = false, modifier: Modifier = Modifier, level: Float = 0f) {
    val p = LocalPalette.current
    val (phase, energy) = rememberOrbPhase(thinking)
    val lv by animateFloatAsState(level.coerceIn(0f, 1f), spring(Spring.DampingRatioLowBouncy, Spring.StiffnessMedium), label = "level")
    Canvas(modifier.size(size)) {
        val s = phase.value
        val r = this.size.minDimension / 2
        val c = center
        val line = maxOf(1.6.dp.toPx(), r * 0.032f)
        val breathe = 0.94f + 0.06f * kotlin.math.sin(s * 2.4f) + 0.24f * lv
        fun box(k: Float) = Offset(c.x - r * k, c.y - r * k) to Size(r * 2 * k, r * 2 * k)
        drawCircle(Brush.radialGradient(listOf(p.accent.copy(alpha = (0.30f + 0.14f * energy + 0.2f * lv) * p.glow), Color.Transparent), c, r), r, c)
        drawCircle(Color.White.copy(alpha = 0.09f), r * 0.90f, c, style = Stroke(0.8.dp.toPx()))
        // the ring: 245 degrees, fading in from its tail to a white head
        rotate(s * 62f, c) {
            val (o, z) = box(0.70f)
            drawArc(Brush.sweepGradient(0f to Color.Transparent, 0.42f to p.accent, 0.68f to Color.White, 0.7f to Color.Transparent, center = c), 0f, 245f, false, o, z, style = Stroke(line, cap = StrokeCap.Round))
        }
        // the busy arc: invisible at rest, fades in while thinking
        if (energy > 0.01f) rotate(-s * 140f, c) {
            val (o, z) = box(0.58f)
            drawArc(p.accentSoft.copy(alpha = 0.75f * energy), 30f, 70f, false, o, z, style = Stroke(line * 0.8f, cap = StrokeCap.Round))
        }
        // the glass lens with a faint highlight across its top
        drawCircle(Color.White.copy(alpha = 0.04f), r * 0.50f, c)
        drawCircle(Color.White.copy(alpha = 0.18f), r * 0.50f, c, style = Stroke(0.7.dp.toPx()))
        val (ho, hz) = box(0.44f)
        drawArc(Color.White.copy(alpha = 0.16f), 205f, 130f, false, ho, hz, style = Stroke(0.9.dp.toPx(), cap = StrokeCap.Round))
        val core = r * 0.24f * breathe
        drawCircle(Brush.radialGradient(0f to Color.White, 0.35f to p.accentSoft, 0.7f to p.accent.copy(alpha = 0.9f), 1f to Color.Transparent, center = c, radius = core), core, c)
    }
}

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
