package ai.jarvis.phone

import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.scale
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.layout.boundsInParent
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.toggleableState
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

// The Living Instrument (design/jarvis-living-instrument.html in jarvis-phone-apk), in Compose: panels with a rail
// (code, title, live status, age, a menu), section heads, the dock with its centre mic, the drawer, the notification
// centre and the listening screen. Sizes follow the design's CSS one for one (px there = dp here).

// ---------- line icons: the design's own SVG paths on a 24 grid, stroke 1.8, round caps ----------
private fun c(cx: Float, cy: Float, r: Float) = "M${cx - r} ${cy}a$r $r 0 1 0 ${2 * r} 0a$r $r 0 1 0 ${-2 * r} 0"
private fun rr(x: Float, y: Float, w: Float, h: Float, r: Float) =
    "M${x + r} ${y}h${w - 2 * r}a$r $r 0 0 1 $r ${r}v${h - 2 * r}a$r $r 0 0 1 ${-r} ${r}h${-(w - 2 * r)}a$r $r 0 0 1 ${-r} ${-r}v${-(h - 2 * r)}a$r $r 0 0 1 $r ${-r}z"

/** The PC series colours, shared by Home and the PC screen: CPU takes the accent; RAM and GPU colours carry no OK/busy meaning. */
val RamSeries = Color(0xFF7FB2FF)
val GpuSeries = Color(0xFFE9E4F2)

enum class G(val d: String) {
    Home("m3 10 9-7 9 7v10a2 2 0 0 1-2 2h-4v-7H9v7H5a2 2 0 0 1-2-2z"),
    Chat("M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"),
    Ops("M13 2 3 14h9l-1 8 10-12h-9l1-8z"),
    You(c(12f, 8f, 4f) + "M20 21a8 8 0 0 0-16 0"),
    Menu("M4 7h16M4 12h10M4 17h16"),
    Bell("M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.94 1.94 0 0 0 3.4 0"),
    More(c(12f, 5f, 1f) + c(12f, 12f, 1f) + c(12f, 19f, 1f)),
    Cloud("M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"),
    Cpu(rr(4f, 4f, 16f, 16f, 2f) + "M9 9h6v6H9z" + "M15 2v2M15 20v2M2 15h2M2 9h2M20 15h2M20 9h2M9 2v2M9 20v2"),
    Alert("m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3ZM12 9v4M12 17h.01"),
    News("M4 22h16a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2H8a2 2 0 0 0-2 2v16a2 2 0 0 1-2 2Zm0 0a2 2 0 0 1-2-2v-9c0-1.1.9-2 2-2h2M18 14h-8M15 18h-5M10 6h8v4h-8V6Z"),
    List("M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"),
    Spark("M12 3l1.8 5.4a2 2 0 0 0 1.3 1.3L20.5 11.5l-5.4 1.8a2 2 0 0 0-1.3 1.3L12 20l-1.8-5.4a2 2 0 0 0-1.3-1.3L3.5 11.5l5.4-1.8a2 2 0 0 0 1.3-1.3z"),
    Mic(rr(9f, 2f, 6f, 13f, 3f) + "M19 10v2a7 7 0 0 1-14 0v-2M12 19v3"),
    Up("M12 19V5M5 12l7-7 7 7"),
    X("M18 6 6 18M6 6l12 12"),
    Check("M20 6 9 17l-5-5"),
    Plus("M12 5v14M5 12h14"),
    Refresh("M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8M21 3v5h-5M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16M8 16H3v5"),
    Copy(rr(8f, 8f, 14f, 14f, 2f) + "M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"),
    Vol("M11 5 6 9H2v6h4l5 4V5zM15.54 8.46a5 5 0 0 1 0 7.070M19.07 4.93a10 10 0 0 1 0 14.14"),
    Chev("m9 18 6-6-6-6"),
    Back("m15 18-6-6 6-6"),
    Link("M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"),
    Lock(rr(3f, 11f, 18f, 11f, 2f) + "M7 11V7a5 5 0 0 1 10 0v4"),
    Clock(c(12f, 12f, 10f) + "M12 6v6l4 2"),
    History("M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8M3 3v5h5M12 7v5l4 2"),
    Pin("M12 17v5M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"),
    Search(c(11f, 11f, 8f) + "m21 21-4.3-4.3"),
    Trash("M3 6h18M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"),
    Moon("M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"),
    Drop("M12 22a7 7 0 0 0 7-7c0-2-1-3.9-3-5.5s-3.5-4-4-6.5c-.5 2.5-2 4.9-4 6.5C6 11.1 5 13 5 15a7 7 0 0 0 7 7z"),
    Play("m6 3 14 9-14 9V3z"),
    Camera("M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z" + c(12f, 13f, 3f)),
    Image(rr(3f, 3f, 18f, 18f, 2f) + c(9f, 9f, 2f) + "m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"),
    Scan("M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2M7 12h10"),
    Globe(c(12f, 12f, 10f) + "M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20M2 12h20"),
    Cart(c(8f, 21f, 1f) + c(19f, 21f, 1f) + "M2.05 2.05h2l2.66 12.42a2 2 0 0 0 2 1.58h9.78a2 2 0 0 0 1.95-1.57l1.65-7.43H5.12"),
    Power("M12 2v10M18.4 6.6a9 9 0 1 1-12.77.04"),
    Wind("M17.7 7.7a2.5 2.5 0 1 1 1.8 4.3H2M9.6 4.6A2 2 0 1 1 11 8H2M12.6 19.4A2 2 0 1 0 14 16H2"),
    Sun(c(12f, 12f, 4f) + "M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"),
    Car("M19 17h2c.6 0 1-.4 1-1v-3c0-.9-.7-1.7-1.5-1.9C18.7 10.6 16 10 16 10s-1.3-1.4-2.2-2.3c-.5-.4-1.1-.7-1.8-.7H5c-.6 0-1.1.4-1.4.9l-1.4 2.9A3.7 3.7 0 0 0 2 12v4c0 .6.4 1 1 1h2M9 17h6" + c(7f, 17f, 2f) + c(17f, 17f, 2f)),
    Sliders("M4 7h16M4 17h16" + c(9f, 7f, 2.6f) + c(15f, 17f, 2.6f)),
    Ruler("M21.3 15.3a2.4 2.4 0 0 1 0 3.4l-2.6 2.6a2.4 2.4 0 0 1-3.4 0L2.7 8.7a2.41 2.41 0 0 1 0-3.4l2.6-2.6a2.41 2.41 0 0 1 3.4 0ZM14.5 12.5l2-2M11.5 9.5l2-2M8.5 6.5l2-2M17.5 15.5l2-2"),
}

@Composable
fun Glyph(g: G, color: Color = LocalPalette.current.mut, size: Dp = 18.dp, modifier: Modifier = Modifier, stroke: Float = 1.8f) {
    val path = remember(g) { PathParser().parsePathString(g.d).toPath() }
    Canvas(modifier.size(size)) {
        val u = this.size.minDimension / 24f
        scale(u, u, pivot = Offset.Zero) { drawPath(path, color, style = Stroke(stroke, cap = StrokeCap.Round, join = StrokeJoin.Round)) }
    }
}

// ---------- type ----------
val MonoS = TextStyle(fontFamily = Mono)
@Composable fun monoStyle(size: Float, color: Color, weight: FontWeight = FontWeight.Normal, track: Float = 0f) =
    TextStyle(fontFamily = Mono, fontSize = size.sp, color = color, fontWeight = weight, letterSpacing = (size * track).sp)

// ---------- a live dot with a soft glow (.live i, .pill i, .lk i) ----------
@Composable
fun LiveDot(color: Color, size: Dp = 6.dp, glow: Boolean = false) {
    Box(Modifier.size(size).drawBehind {
        if (glow) drawCircle(Brush.radialGradient(listOf(color.copy(alpha = 0.55f), Color.Transparent), center, this.size.minDimension * 1.6f), this.size.minDimension * 1.6f)
        drawCircle(color)
    })
}

// ---------- the panel: .pnl — 20 radius, a line border, s2 into s1, a rail on top ----------
data class PanelAction(val label: String, val glyph: G, val danger: Boolean = false, val run: () -> Unit)

@Composable
fun Panel(
    code: String, title: String, modifier: Modifier = Modifier,
    status: String = "", statusColor: Color = Good, age: String = "",
    onClick: (() -> Unit)? = null, actions: List<PanelAction> = emptyList(),
    lit: Pair<String, Long>? = null, compact: Boolean = false, scanning: Boolean = false,
    body: PaddingValues = PaddingValues(start = 16.dp, end = 16.dp, top = 10.dp, bottom = 16.dp),
    content: @Composable ColumnScope.() -> Unit,
) {
    val p = LocalPalette.current
    val haptic = rememberHaptics()
    val src = remember { MutableInteractionSource() }
    val pressed by src.collectIsPressedAsState()
    val s by animateFloatAsState(if (pressed && onClick != null) 0.985f else 1f, spring(0.6f, Spring.StiffnessMedium), label = "press")
    val now = if (lit != null) rememberNow() else 0L
    val fresh = lit != null && now - lit.second < 1800
    val litA by animateFloatAsState(if (fresh || scanning) 1f else 0f, tween(500), label = "lit")
    val shape = RoundedCornerShape(20.dp)
    // the refresh sweep (.pnl.scan): a bright band runs down the panel twice
    val sweep = remember { Animatable(-1f) }
    LaunchedEffect(scanning) { if (scanning) repeat(2) { sweep.snapTo(-0.2f); sweep.animateTo(1.2f, tween(900, easing = FastOutSlowInEasing)) }; sweep.snapTo(-1f) }
    Column(
        modifier
            .scale(s)
            .drawBehind {
                // .pnl.lit: an accent ring and a soft outer glow
                if (litA > 0f) for (k in 1..5) {
                    val g = k * 3.dp.toPx()
                    drawRoundRect(p.accent.copy(alpha = 0.07f * litA * (1f - k / 6f)), Offset(-g, -g), Size(size.width + 2 * g, size.height + 2 * g), CornerRadius(20.dp.toPx() + g), style = Stroke(3.dp.toPx()))
                }
            }
            .clip(shape)
            .background(Brush.linearGradient(0f to p.s2, 0.6f to p.s1, start = Offset(0f, 0f), end = Offset(180f, 1000f)))
            .border(1.dp, lerp(p.line, p.accent.copy(alpha = 0.6f), litA), shape)
            .drawWithContent {
                drawContent()
                if (sweep.value > -0.5f) {
                    val y = size.height * sweep.value
                    drawRect(Brush.verticalGradient(listOf(Color.Transparent, p.accent.copy(alpha = 0.22f), Color.Transparent), y - 40.dp.toPx(), y + 6.dp.toPx()))
                }
            }
            .then(if (onClick != null) Modifier.clickable(src, null) { haptic(TAP); onClick() } else Modifier)
            .semantics(mergeDescendants = onClick != null) { if (onClick != null) { role = Role.Button; contentDescription = listOf(title, status, age).filter { it.isNotBlank() }.joinToString(", ") } },
    ) {
        Rail(code, title, status, statusColor, age, actions, compact)
        // the PC is offline: the reading is the last one it sent, so it goes grey (the rail keeps its colour and says "Offline")
        Column(Modifier.fillMaxWidth().stale(LocalStale.current).padding(body), content = content)
    }
}

@Composable
private fun Rail(code: String, title: String, status: String, statusColor: Color, age: String, actions: List<PanelAction>, compact: Boolean) {
    val p = LocalPalette.current
    val head = @Composable { CodeChip(code) }
    val live = @Composable {
        if (status.isNotEmpty()) Row(verticalAlignment = Alignment.CenterVertically) {
            LiveDot(statusColor); Spacer(Modifier.width(5.dp))
            Text(status, style = monoStyle(11f, p.mut), maxLines = 1)
        }
    }
    val kebab = @Composable { if (actions.isNotEmpty()) Kebab(title, actions) else Spacer(Modifier.width(8.dp)) }
    if (compact) {
        // .row2 .rail: code and status on one line, the title under them, no age
        Column(Modifier.fillMaxWidth().padding(start = 14.dp, top = 12.dp, end = 6.dp)) {
            Row(Modifier.fillMaxWidth().heightIn(min = 36.dp), verticalAlignment = Alignment.CenterVertically) {
                head(); Spacer(Modifier.weight(1f)); live()
                // "now" is implied by a status word; only an older reading names its age
                if (age.isNotEmpty() && age != "now") { Spacer(Modifier.width(6.dp)); Text(age, style = monoStyle(11.5f, p.mut), maxLines = 1) }
                kebab()
            }
            Text(title, Modifier.semantics { heading() }, style = TextStyle(fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = p.ink), maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    } else Row(Modifier.fillMaxWidth().heightIn(min = 44.dp).padding(start = 14.dp, top = 10.dp, end = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        head(); Spacer(Modifier.width(8.dp))
        Text(title, Modifier.weight(1f).semantics { heading() }, style = TextStyle(fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = p.ink, letterSpacing = (-0.07).sp), maxLines = 1, overflow = TextOverflow.Ellipsis)
        live()
        if (age.isNotEmpty() && age != "now") { Spacer(Modifier.width(8.dp)); Text(age, style = monoStyle(11.5f, p.mut), maxLines = 1) }
        kebab()
    }
}

@Composable
fun CodeChip(code: String, color: Color = LocalPalette.current.accent) {
    Text(code, Modifier.clip(RoundedCornerShape(6.dp)).background(color.copy(alpha = 0.10f)).padding(horizontal = 6.dp, vertical = 2.dp),
        style = monoStyle(10.5f, color, FontWeight.Medium, 0.1f), maxLines = 1, softWrap = false)
}

@Composable
private fun Kebab(title: String, actions: List<PanelAction>) {
    val p = LocalPalette.current
    var open by remember { mutableStateOf(false) }
    Box {
        Box(Modifier.tap(scale = 0.88f) { open = true }.size(44.dp).clip(RoundedCornerShape(12.dp)).semantics { contentDescription = "Options for $title"; role = Role.Button }, contentAlignment = Alignment.Center) {
            Glyph(G.More, p.fnt, 18.dp)
        }
        DropdownMenu(open, { open = false }, offset = DpOffset((-2).dp, 2.dp), shape = RoundedCornerShape(16.dp), containerColor = p.s3.copy(alpha = 0.97f),
            border = androidx.compose.foundation.BorderStroke(1.dp, p.line2), modifier = Modifier.widthIn(min = 200.dp)) {
            actions.forEachIndexed { i, a ->
                if (a.danger && i > 0) Box(Modifier.padding(vertical = 4.dp).fillMaxWidth().height(1.dp).background(p.line))
                DropdownMenuItem(text = { Text(a.label, style = TextStyle(fontSize = 14.sp, color = if (a.danger) Warn else p.ink)) },
                    leadingIcon = { Glyph(a.glyph, if (a.danger) Warn else p.mut, 18.dp) }, onClick = { open = false; a.run() },
                    modifier = Modifier.heightIn(min = 40.dp), contentPadding = PaddingValues(horizontal = 12.dp))
            }
        }
    }
}

// ---------- .sech: SITUATION 3 —————— ----------
@Composable
fun SectionHead(text: String, count: String? = null, modifier: Modifier = Modifier) {
    val p = LocalPalette.current
    Row(modifier.fillMaxWidth().padding(start = 4.dp, end = 4.dp, top = 22.dp, bottom = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(text.uppercase(), style = monoStyle(11f, p.mut, FontWeight.Medium, 0.14f), maxLines = 1)
        if (count != null) { Spacer(Modifier.width(10.dp)); Text(count, style = monoStyle(11f, p.accent, FontWeight.Medium, 0.14f)) }
        Spacer(Modifier.width(10.dp))
        Box(Modifier.weight(1f).height(1.dp).background(Brush.horizontalGradient(listOf(p.line2, Color.Transparent))))
    }
}

// ---------- .pill ----------
@Composable
fun Chip(text: String, color: Color, modifier: Modifier = Modifier) {
    val p = LocalPalette.current
    Row(modifier.height(28.dp).clip(RoundedCornerShape(50)).background(color.copy(alpha = 0.10f)).border(1.dp, color.copy(alpha = 0.36f), RoundedCornerShape(50)).padding(horizontal = 10.dp),
        verticalAlignment = Alignment.CenterVertically) {
        LiveDot(color, glow = true); Spacer(Modifier.width(6.dp))
        Text(text, style = monoStyle(12f, p.ink), maxLines = 1)
    }
}

// ---------- .tag / .tag.hot ----------
@Composable
fun Tag(text: String, hot: Boolean = false) {
    val p = LocalPalette.current
    val c = if (hot) Sun else p.mut
    Text(text, Modifier.clip(RoundedCornerShape(8.dp)).border(1.dp, if (hot) Sun.copy(alpha = 0.45f) else p.line2, RoundedCornerShape(8.dp)).padding(horizontal = 8.dp, vertical = 3.dp),
        style = monoStyle(11f, c), maxLines = 1)
}

// ---------- .bar: a 6 dp meter, acc2 into acc ----------
@Composable
fun Meter(frac: Float, modifier: Modifier = Modifier, color: Color? = null) {
    val p = LocalPalette.current
    val a = remember { Animatable(0f) }
    LaunchedEffect(frac) { delay(300); a.animateTo(frac.coerceIn(0f, 1f), tween(1200, easing = FastOutSlowInEasing)) }
    Box(modifier.fillMaxWidth().height(6.dp).clip(RoundedCornerShape(3.dp)).background(p.line)) {
        Box(Modifier.fillMaxWidth(a.value).fillMaxHeight().clip(RoundedCornerShape(3.dp))
            .background(if (color != null) Brush.horizontalGradient(listOf(color, color)) else Brush.horizontalGradient(listOf(p.acc2, p.accent))))
    }
}

// ---------- .rd: the readout box under a chart ----------
@Composable
fun ReadoutBox(modifier: Modifier = Modifier, content: @Composable RowScope.() -> Unit) {
    val p = LocalPalette.current
    Row(modifier.fillMaxWidth().padding(top = 10.dp).clip(RoundedCornerShape(12.dp)).background(p.s2).border(1.dp, p.line2, RoundedCornerShape(12.dp)).padding(horizontal = 12.dp, vertical = 10.dp),
        horizontalArrangement = Arrangement.spacedBy(14.dp), verticalAlignment = Alignment.Bottom, content = content)
}

// ---------- .rfoot: a dashed rule, two mono notes ----------
@Composable
fun PanelFoot(left: String, right: String = "", modifier: Modifier = Modifier) {
    val p = LocalPalette.current
    Column(modifier.fillMaxWidth().padding(top = 10.dp)) {
        Canvas(Modifier.fillMaxWidth().height(1.dp)) { drawLine(p.line2, Offset(0f, 0f), Offset(size.width, 0f), 1.dp.toPx(), pathEffect = androidx.compose.ui.graphics.PathEffect.dashPathEffect(floatArrayOf(4.dp.toPx(), 3.dp.toPx()))) }
        Row(Modifier.fillMaxWidth().padding(top = 10.dp)) {
            Text(left, Modifier.weight(1f), style = monoStyle(11.5f, p.fnt), maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (right.isNotEmpty()) Text(right, style = monoStyle(11.5f, p.fnt), maxLines = 1)
        }
    }
}

// ---------- .ib: the 44 dp square buttons in the bar ----------
@Composable
fun IconBtn(g: G, label: String, badge: Int = 0, icon: (@Composable () -> Unit)? = null, onClick: () -> Unit) {
    val p = LocalPalette.current
    Box(Modifier.tap(scale = 0.9f, onClick = onClick).size(44.dp).clip(RoundedCornerShape(14.dp)).background(p.s2.copy(alpha = 0.8f)).border(1.dp, p.line, RoundedCornerShape(14.dp))
        .semantics { contentDescription = if (badge > 0) "$label, $badge new" else label; role = Role.Button }, contentAlignment = Alignment.Center) {
        if (icon != null) icon() else Glyph(g, p.mut, 20.dp)
        val b by animateFloatAsState(if (badge > 0) 1f else 0f, spring(0.5f, Spring.StiffnessMedium), label = "badge")
        if (b > 0.01f) Text(if (badge > 9) "9+" else "$badge",
            Modifier.align(Alignment.TopEnd).offset((-5).dp, 5.dp).graphicsLayer { scaleX = b; scaleY = b }.border(2.dp, p.bg, RoundedCornerShape(10.dp)).padding(1.dp)
                .clip(RoundedCornerShape(8.dp)).background(Warn).heightIn(min = 16.dp).widthIn(min = 16.dp).padding(horizontal = 4.dp),
            style = monoStyle(10f, Color.White, FontWeight.SemiBold), textAlign = TextAlign.Center)
    }
}

// ---------- .btn: p (accent), s (raised), g (ghost), d (danger) ----------
enum class BtnKind { P, S, G, D }
@Composable
fun Btn(text: String, kind: BtnKind = BtnKind.S, modifier: Modifier = Modifier, glyph: G? = null, enabled: Boolean = true, onClick: () -> Unit) {
    val p = LocalPalette.current
    val shape = RoundedCornerShape(16.dp)
    val (bg, fg, edge) = when (kind) {
        BtnKind.P -> Triple(p.accent, p.accInk, Color.Transparent)
        BtnKind.S -> Triple(p.s3, p.ink, p.line2)
        BtnKind.G -> Triple(Color.Transparent, p.mut, Color.Transparent)
        BtnKind.D -> Triple(Warn.copy(alpha = 0.14f), Warn, Warn.copy(alpha = 0.4f))
    }
    Row(modifier.tap(enabled, scale = 0.96f, onClick = onClick).heightIn(min = 50.dp).graphicsLayer { alpha = if (enabled) 1f else 0.4f }
        .then(if (kind == BtnKind.P) Modifier.drawBehind { drawRoundRect(Brush.radialGradient(listOf(p.accent.copy(alpha = 0.35f), Color.Transparent), center, size.maxDimension * 0.7f), cornerRadius = CornerRadius(16.dp.toPx())) } else Modifier)
        .clip(shape).background(bg).border(1.dp, edge, shape).padding(horizontal = 18.dp),
        horizontalArrangement = Arrangement.Center, verticalAlignment = Alignment.CenterVertically) {
        if (glyph != null) { Glyph(glyph, fg, 18.dp); Spacer(Modifier.width(8.dp)) }
        Text(text, style = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.SemiBold, color = fg), maxLines = 1)
    }
}

// ---------- .sw: the switch ----------
@Composable
fun Switch(on: Boolean, label: String, onChange: (Boolean) -> Unit) {
    val p = LocalPalette.current
    val x by animateFloatAsState(if (on) 1f else 0f, spring(0.55f, Spring.StiffnessMedium), label = "sw")
    val track by animateColorAsState(if (on) lerp(p.s3, p.accent, 0.3f) else p.s3, tween(300), label = "swt")
    val edge by animateColorAsState(if (on) p.accent.copy(alpha = 0.6f) else p.line2, tween(300), label = "swe")
    Box(Modifier.tap(kind = TICK, scale = 0.94f, role = Role.Switch) { onChange(!on) }.minimumInteractiveComponentSize().size(50.dp, 30.dp).clip(RoundedCornerShape(15.dp)).background(track).border(1.dp, edge, RoundedCornerShape(15.dp))
        .semantics { role = Role.Switch; contentDescription = label; toggleableState = androidx.compose.ui.state.ToggleableState(on) }) {
        Box(Modifier.offset(3.dp + 20.dp * x, 3.dp).size(22.dp).drawBehind {
            if (x > 0.5f) drawCircle(Brush.radialGradient(listOf(p.accent.copy(alpha = 0.5f), Color.Transparent), center, size.minDimension), size.minDimension)
        }.clip(CircleShape).background(lerp(p.mut, p.accent, x)))
    }
}

// ---------- .set: a row of settings with a switch ----------
@Composable
fun SetRow(title: String, sub: String, on: Boolean, first: Boolean = false, undo: Boolean = true, onChange: (Boolean) -> Unit) {
    val p = LocalPalette.current
    Column {
        if (!first) Box(Modifier.fillMaxWidth().height(1.dp).background(p.line))
        Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(title, style = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.Medium, color = p.ink))
                Text(sub, style = TextStyle(fontSize = 12.5.sp, lineHeight = 17.sp, color = p.mut))
            }
            Spacer(Modifier.width(12.dp))
            // every switch can be flipped back from the undo bar (Undo.kt); undo = false when the caller offers its own
            Switch(on, title) { v -> onChange(v); if (undo) Undo.offer(Undo.switched(title, v)) { onChange(!v) } }
        }
    }
}

// ---------- .seg: three-way segmented control with a sliding knob ----------
@Composable
fun Seg(options: List<String>, selected: Int, modifier: Modifier = Modifier, onPick: (Int) -> Unit) {
    val p = LocalPalette.current
    val x by animateFloatAsState(selected.toFloat(), spring(0.8f, Spring.StiffnessMediumLow), label = "seg")
    Box(modifier.fillMaxWidth().padding(top = 4.dp, bottom = 14.dp).clip(RoundedCornerShape(16.dp)).background(p.s1).border(1.dp, p.line, RoundedCornerShape(16.dp)).padding(4.dp)) {
        androidx.compose.foundation.layout.BoxWithConstraints(Modifier.fillMaxWidth().height(44.dp)) {
            val w = maxWidth / options.size
            Box(Modifier.offset(w * x).width(w).fillMaxHeight().clip(RoundedCornerShape(12.dp)).background(p.s3).border(1.dp, p.line2, RoundedCornerShape(12.dp)))
            Row(Modifier.fillMaxSize()) {
                options.forEachIndexed { i, o ->
                    val ink by animateColorAsState(if (i == selected) p.ink else p.mut, tween(250), label = "segi")
                    Box(Modifier.weight(1f).fillMaxHeight().tap(kind = TICK, scale = 0.96f, role = Role.Tab) { onPick(i) }.semantics { role = Role.Tab; this.selected = i == selected }, contentAlignment = Alignment.Center) {
                        Text(o, style = TextStyle(fontSize = 14.sp, fontWeight = FontWeight.Medium, color = ink))
                    }
                }
            }
        }
    }
}

// ---------- .ntabs: scrolling text tabs with a sliding underline ----------
@Composable
fun UnderlineTabs(options: List<String>, selected: Int, modifier: Modifier = Modifier, onPick: (Int) -> Unit) {
    val p = LocalPalette.current
    val spots = remember { mutableStateMapOf<Int, androidx.compose.ui.geometry.Rect>() }
    val l = remember { Animatable(0f) }; val r = remember { Animatable(0f) }
    var placed by remember { mutableStateOf(false) }
    val scroll = rememberScrollState()
    LaunchedEffect(spots[selected]) {
        val to = spots[selected] ?: return@LaunchedEffect
        if (!placed) { l.snapTo(to.left); r.snapTo(to.right); placed = true }
        else kotlinx.coroutines.coroutineScope {
            launch { l.animateTo(to.left, spring(0.85f, Spring.StiffnessMediumLow)) }
            launch { r.animateTo(to.right, spring(0.85f, Spring.StiffnessMediumLow)) }
        }
        // keep the picked tab in view
        scroll.animateScrollTo((to.left - 40f).toInt().coerceAtLeast(0))
    }
    Box(modifier.fillMaxWidth().drawBehind { drawLine(p.line, Offset(0f, size.height - 0.5f), Offset(size.width, size.height - 0.5f), 1.dp.toPx()) }) {
        Row(Modifier.horizontalScroll(scroll).padding(horizontal = 14.dp).drawBehind {
            if (r.value > l.value) drawRoundRect(p.ink, Offset(l.value, size.height - 2.dp.toPx()), Size(r.value - l.value, 2.dp.toPx()), CornerRadius(1.dp.toPx()))
        }, horizontalArrangement = Arrangement.spacedBy(2.dp)) {
            options.forEachIndexed { i, o ->
                val ink by animateColorAsState(if (i == selected) p.ink else p.mut, tween(200), label = "nt")
                Box(Modifier.onGloballyPositioned { spots[i] = it.boundsInParent() }.tap(kind = TICK, scale = 0.95f, role = Role.Tab) { onPick(i) }.heightIn(min = 44.dp).padding(horizontal = 12.dp)
                    .semantics { role = Role.Tab; this.selected = i == selected }, contentAlignment = Alignment.Center) {
                    Text(o, style = TextStyle(fontSize = 14.sp, fontWeight = FontWeight.Medium, color = ink), maxLines = 1)
                }
            }
        }
    }
}

// ---------- .brief: tonight's brief, a soft accent card with a light sweep ----------
@Composable
fun BriefCard(label: String, text: String, modifier: Modifier = Modifier, onClick: (() -> Unit)? = null) {
    val p = LocalPalette.current
    val t = rememberInfiniteTransition(label = "sweep")
    val sw by t.animateFloat(-1f, 1f, infiniteRepeatable(androidx.compose.animation.core.keyframes { durationMillis = 5000; -1f at 0; 1f at 2000; 1f at 5000 }, initialStartOffset = androidx.compose.animation.core.StartOffset(1200)), label = "sw")
    val shape = RoundedCornerShape(18.dp)
    Column(modifier.fillMaxWidth().padding(top = 14.dp).clip(shape)
        .background(Brush.linearGradient(listOf(lerp(p.s1, p.accent, 0.12f), p.s1), Offset(0f, 0f), Offset(900f, 500f)))
        .border(1.dp, p.accent.copy(alpha = 0.3f), shape)
        .drawWithContent {
            drawContent()
            val cx = size.width * (0.5f + sw)
            drawRect(Brush.linearGradient(listOf(Color.Transparent, p.accent.copy(alpha = 0.18f), Color.Transparent), Offset(cx - size.width * 0.25f, 0f), Offset(cx + size.width * 0.25f, size.height * 0.4f)))
        }
        .then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier)
        .padding(horizontal = 16.dp, vertical = 14.dp)) {
        Text(label.uppercase(), style = monoStyle(11f, p.accent, track = 0.12f))
        Spacer(Modifier.height(4.dp))
        Text(text, style = TextStyle(fontSize = 15.sp, lineHeight = 21.75.sp, color = p.ink))
    }
}

// ---------- .qb: quick action tiles ----------
@Composable
fun QuickAction(g: G, text: String, modifier: Modifier = Modifier, onClick: () -> Unit) {
    val p = LocalPalette.current
    Column(modifier.fillMaxHeight().tap(scale = 0.96f, onClick = onClick).heightIn(min = 76.dp).clip(RoundedCornerShape(16.dp)).background(p.s1).border(1.dp, p.line, RoundedCornerShape(16.dp)).padding(12.dp)
        .semantics { role = Role.Button }, verticalArrangement = Arrangement.SpaceBetween) {
        Glyph(g, p.accent, 18.dp)
        Spacer(Modifier.height(10.dp))
        Text(text, style = TextStyle(fontSize = 14.sp, fontWeight = FontWeight.Medium, lineHeight = 17.5.sp, color = p.ink))
    }
}

// ============================== shell ==============================

// ---------- .appbar: menu, the mark with JARVIS and the link line, notifications ----------
@Composable
fun AppBar(state: AppState, sub: String?, badge: Int, onMenu: () -> Unit, onBell: () -> Unit, onLink: () -> Unit = {}, modifier: Modifier = Modifier, onSearch: (() -> Unit)? = null) {
    val p = LocalPalette.current
    Row(modifier.fillMaxWidth().background(Brush.verticalGradient(0f to p.bg, 0.9f to p.bg, 1f to p.bg.copy(alpha = 0f)))
        .statusBarsPadding().padding(start = 14.dp, end = 14.dp, top = 8.dp, bottom = 18.dp), verticalAlignment = Alignment.CenterVertically) {
        IconBtn(G.Menu, "Open menu", onClick = onMenu)
        Row(Modifier.weight(1f), horizontalArrangement = Arrangement.Center, verticalAlignment = Alignment.CenterVertically) {
            Orb(36.dp, Modifier.anchor("core"), mood = state.mood, level = { if (state.listening) state.voice.level else state.voice.outLevel() })
            Spacer(Modifier.width(10.dp))
            // the mark and the link line open the Connection sheet (Connection.kt): what's reachable, and what still works
            Column(Modifier.tap(scale = 0.96f, onClick = onLink).semantics(mergeDescendants = true) { contentDescription = "Connection: " + when { state.checking -> "checking"; state.linked == true -> "linked"; state.linked == false -> whyShort(state.why); else -> "linking" } }) {
                Text("JARVIS", style = monoStyle(14f, p.ink, FontWeight.Medium, 0.32f), maxLines = 1)
                Row(verticalAlignment = Alignment.CenterVertically) {
                    val c = when { state.checking -> Sun; state.linked == true -> Good; state.linked == false -> Warn; else -> Sun }
                    LiveDot(c, glow = true); Spacer(Modifier.width(6.dp))
                    val base = when { state.checking -> "Checking link…"; state.linked == true -> "Linked · private"; state.linked == false -> whyShort(state.why); else -> "Linking…" }
                    AnimatedContent(if (state.linked == false || state.checking) base else sub ?: base, transitionSpec = { fadeIn(tween(200, 180)) togetherWith fadeOut(tween(180)) }, label = "lk") { s ->
                        Text(s, style = monoStyle(12f, p.mut), maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
            }
        }
        // one search across the app (SearchScreen)
        if (onSearch != null) { IconBtn(G.Search, "Search", onClick = onSearch); Spacer(Modifier.width(8.dp)) }
        // the bell swings when a new notification arrives; the count stays on IconBtn's own badge
        IconBtn(G.Bell, "Notifications", badge, icon = { BellSwing(badge, p.mut, 20.dp, showBadge = false) }, onClick = onBell)
    }
}

// ---------- .strip: what Jarvis is doing, under the bar ----------
@Composable
fun TopStrip(line: Pair<String, String>?, onTap: (() -> Unit)?, modifier: Modifier = Modifier) {
    val p = LocalPalette.current
    AnimatedVisibility(line != null, modifier, enter = fadeIn(tween(300)) + slideInVertically(spring(0.8f, Spring.StiffnessMediumLow)) { -it / 3 },
        exit = fadeOut(tween(250)) + slideOutVertically(tween(300)) { -it / 3 }) {
        var last by remember { mutableStateOf(line ?: ("" to "")) }
        if (line != null) last = line
        val pulse by rememberInfiniteTransition(label = "pd").animateFloat(0.35f, 1f, infiniteRepeatable(tween(900), RepeatMode.Reverse), label = "pa")
        Row(Modifier.then(if (onTap != null) Modifier.tap(kind = null, scale = 0.97f, onClick = onTap) else Modifier).fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(p.s2)
            .border(1.dp, p.accent.copy(alpha = 0.4f), RoundedCornerShape(14.dp)).padding(horizontal = 14.dp, vertical = 10.dp)
            .semantics(mergeDescendants = true) { }, verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(7.dp).graphicsLayer { alpha = pulse; scaleX = 0.8f + 0.3f * pulse; scaleY = 0.8f + 0.3f * pulse }.clip(CircleShape).background(p.accent))
            Spacer(Modifier.width(10.dp))
            AnimatedContent(last, transitionSpec = { (fadeIn(tween(200)) + slideInVertically { it / 2 }) togetherWith (fadeOut(tween(150)) + slideOutVertically { -it / 2 }) }, label = "strip") { (title, detail) ->
                Text(androidx.compose.ui.text.buildAnnotatedString {
                    pushStyle(androidx.compose.ui.text.SpanStyle(color = p.ink, fontWeight = FontWeight.SemiBold)); append(title); pop()
                    if (detail.isNotEmpty()) { append(" · "); append(detail) }
                }, style = monoStyle(13f, lerp(p.ink, p.accent, 0.7f)), maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}

// ---------- .dock: four tiles and the mic ----------
@Composable
fun Dock(tab: Tab, unread: Set<Tab>, listening: Boolean, onPick: (Tab) -> Unit, onMic: () -> Unit, modifier: Modifier = Modifier, level: () -> Float = { 0.6f }) {
    val p = LocalPalette.current
    Box(modifier.fillMaxWidth()) {
        // .dock::before: the view fades into the void above and around the dock
        Box(Modifier.matchParentSize().padding(top = 0.dp).drawBehind {
            val top = -40.dp.toPx()
            drawRect(Brush.verticalGradient(listOf(Color.Transparent, p.bg), top, top + 44.dp.toPx()), Offset(0f, top), Size(size.width, size.height - top))
        })
        Row(Modifier.navigationBarsPadding().padding(start = 12.dp, end = 12.dp, bottom = 12.dp).fillMaxWidth().height(72.dp)
            .drawBehind { drawRoundRect(Color.Black.copy(alpha = 0.5f), Offset(0f, 20.dp.toPx()), Size(size.width, size.height), CornerRadius(26.dp.toPx())) }
            .clip(RoundedCornerShape(26.dp)).background(p.bg.copy(alpha = 0.92f)).border(1.dp, p.line2, RoundedCornerShape(26.dp))
            .drawWithContent { drawContent(); drawLine(Color.White.copy(alpha = 0.05f), Offset(26.dp.toPx(), 1f), Offset(size.width - 26.dp.toPx(), 1f), 1f) }
            .padding(horizontal = 8.dp), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
            DockTab(Tab.Home, G.Home, tab, Tab.Home in unread, onPick)
            DockTab(Tab.Chat, G.Chat, tab, Tab.Chat in unread, onPick)
            Box(Modifier.width(62.dp), contentAlignment = Alignment.Center) { MicButton(listening, onMic, level) }
            DockTab(Tab.Do, G.Ops, tab, Tab.Do in unread, onPick)
            DockTab(Tab.You, G.You, tab, Tab.You in unread, onPick)
        }
    }
}

@Composable
private fun RowScope.DockTab(t: Tab, g: G, tab: Tab, dot: Boolean, onPick: (Tab) -> Unit) {
    val p = LocalPalette.current
    val on = t == tab
    val bg by animateColorAsState(if (on) lerp(p.s2, p.accent, 0.15f) else p.s2, tween(300), label = "tb")
    val edge by animateColorAsState(if (on) p.accent.copy(alpha = 0.45f) else p.line, tween(300), label = "te")
    val ink by animateColorAsState(if (on) p.ink else p.mut, tween(250), label = "ti")
    val ic by animateColorAsState(if (on) p.accent else p.mut, tween(250), label = "tc")
    val shape = RoundedCornerShape(16.dp)
    Box(Modifier.weight(1f).tap(kind = null, scale = 0.95f, role = Role.Tab) { onPick(t) }.height(54.dp).clip(shape).background(bg).border(1.dp, edge, shape)
        .drawWithContent { drawContent(); drawLine(Color.White.copy(alpha = 0.04f), Offset(16.dp.toPx(), 1f), Offset(size.width - 16.dp.toPx(), 1f), 1f) }
        .semantics { role = Role.Tab; selected = on; contentDescription = t.title + if (dot) ", new" else "" }, contentAlignment = Alignment.Center) {
        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Glyph(g, ic, 20.dp)
            Text(t.title, style = TextStyle(fontSize = 11.sp, fontWeight = FontWeight.Medium, letterSpacing = 0.11.sp, color = ink), maxLines = 1)
        }
        val d by animateFloatAsState(if (dot) 1f else 0f, spring(0.5f, Spring.StiffnessMedium), label = "dot")
        if (d > 0.01f) Box(Modifier.align(Alignment.TopCenter).offset(x = 11.5.dp, y = 9.dp).size(7.dp).graphicsLayer { scaleX = d; scaleY = d }
            .drawBehind { drawCircle(Brush.radialGradient(listOf(p.accent.copy(alpha = 0.6f), Color.Transparent), center, size.minDimension * 1.4f), size.minDimension * 1.4f) }.clip(CircleShape).background(p.accent))
    }
}

@Composable
private fun MicButton(listening: Boolean, onMic: () -> Unit, level: () -> Float = { 0.6f }) {
    val p = LocalPalette.current
    Box(Modifier.tap(kind = CONFIRM, scale = 0.9f, onClick = onMic).size(64.dp).semantics { contentDescription = if (listening) "Stop listening" else "Talk to Jarvis"; role = Role.Button }
        .drawBehind {
            // 0 0 0 4px acc 12% ring, and a soft drop glow under it
            drawCircle(Brush.radialGradient(listOf(p.accent.copy(alpha = 0.45f), Color.Transparent), center + Offset(0f, 8.dp.toPx()), 34.dp.toPx()), 34.dp.toPx(), center + Offset(0f, 8.dp.toPx()))
            drawCircle(p.accent.copy(alpha = 0.12f), 32.dp.toPx())
            drawCircle(Brush.radialGradient(0f to lerp(p.accent, Color.White, 0.5f), 0.55f to p.accent, 1f to lerp(p.accent, Color.Black, 0.45f),
                center = Offset(center.x, center.y - 28.dp.toPx() * 0.3f), radius = 28.dp.toPx() * 1.25f), 28.dp.toPx())
        }, contentAlignment = Alignment.Center) {
        // the mic turns into a live level meter while listening (tapping it still stops)
        MicLive(listening, if (listening) level() else 0f, p.accInk, 26.dp)
    }
}

// ---------- .scrim + .drawer ----------
@Composable
fun Scrim(visible: Boolean, onClose: () -> Unit) {
    AnimatedVisibility(visible, enter = fadeIn(tween(350)), exit = fadeOut(tween(350))) {
        Box(Modifier.fillMaxSize().background(Color(0x8C020408)).clickable(remember { MutableInteractionSource() }, null, onClick = onClose))
    }
}

data class DrawerItem(val glyph: G, val title: String, val key: String, val on: Boolean = false, val run: () -> Unit)

@Composable
fun Drawer(visible: Boolean, state: AppState, sections: List<Pair<String, List<DrawerItem>>>, foot: Pair<String, String>, modifier: Modifier = Modifier) {
    val p = LocalPalette.current
    AnimatedVisibility(visible, modifier, enter = slideInHorizontally(tween(500, easing = androidx.compose.animation.core.CubicBezierEasing(0.2f, 0.9f, 0.1f, 1f))) { -it },
        exit = slideOutHorizontally(tween(420, easing = androidx.compose.animation.core.CubicBezierEasing(0.4f, 0f, 0.2f, 1f))) { -it }) {
        val shape = RoundedCornerShape(topEnd = 28.dp, bottomEnd = 28.dp)
        Column(Modifier.fillMaxHeight().fillMaxWidth(0.84f).clip(shape).background(Brush.verticalGradient(listOf(p.s2, p.bg))).border(1.dp, p.line2, shape)
            .clickable(remember { MutableInteractionSource() }, null) {}
            .statusBarsPadding().navigationBarsPadding().padding(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 12.dp)) {
            var k = 0
            Row(Modifier.fillMaxWidth().slideIn(k++).padding(start = 6.dp, end = 6.dp, top = 6.dp, bottom = 14.dp), verticalAlignment = Alignment.CenterVertically) {
                Orb(44.dp, mood = state.mood)
                Spacer(Modifier.width(12.dp))
                Column {
                    Text("JARVIS", style = monoStyle(14f, p.ink, FontWeight.Medium, 0.32f))
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        LiveDot(if (state.linked == false) Warn else Good, glow = true); Spacer(Modifier.width(6.dp))
                        Text(if (state.linked == false) whyShort(state.why) else "Linked · private", style = monoStyle(12f, p.mut))
                    }
                }
            }
            Box(Modifier.fillMaxWidth().height(1.dp).background(p.line))
            Spacer(Modifier.height(8.dp))
            Column(Modifier.weight(1f).verticalScroll(rememberScrollState())) {
                sections.forEach { (head, items) ->
                    Text(head.uppercase(), Modifier.slideIn(k++).padding(start = 10.dp, end = 10.dp, top = 10.dp, bottom = 2.dp), style = monoStyle(10.5f, p.fnt, FontWeight.Medium, 0.14f))
                    items.forEach { it -> DrawerRow(it, Modifier.slideIn(k++)) }
                }
            }
            Box(Modifier.fillMaxWidth().height(1.dp).background(p.line))
            Row(Modifier.fillMaxWidth().padding(start = 10.dp, end = 10.dp, top = 14.dp)) {
                Text(foot.first, Modifier.weight(1f), style = monoStyle(11.5f, p.mut))
                Text(foot.second, style = monoStyle(11.5f, p.mut))
            }
        }
    }
}

@Composable
private fun DrawerRow(it: DrawerItem, modifier: Modifier) {
    val p = LocalPalette.current
    Row(modifier.tap(scale = 0.97f, onClick = it.run).fillMaxWidth().heightIn(min = 44.dp).clip(RoundedCornerShape(14.dp))
        .background(if (it.on) p.accent.copy(alpha = 0.12f) else Color.Transparent).padding(horizontal = 10.dp)
        .semantics { role = Role.Button; selected = it.on }, verticalAlignment = Alignment.CenterVertically) {
        Glyph(it.glyph, if (it.on) p.accent else p.mut, 18.dp)
        Spacer(Modifier.width(12.dp))
        Text(it.title, Modifier.weight(1f), style = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.Medium, color = p.ink))
        Text(it.key, Modifier.border(1.dp, p.line, RoundedCornerShape(6.dp)).padding(horizontal = 6.dp, vertical = 2.dp), style = monoStyle(10.5f, p.fnt))
    }
}

// the drawer's rows arrive one after another (slidein, 35 ms apart)
private fun Modifier.slideIn(i: Int): Modifier = composed {
    val a = remember { Animatable(0f) }
    LaunchedEffect(Unit) { delay(80L + 35L * i); a.animateTo(1f, tween(500, easing = androidx.compose.animation.core.CubicBezierEasing(0.16f, 1f, 0.3f, 1f))) }
    graphicsLayer { alpha = a.value; translationX = (1f - a.value) * -24.dp.toPx() }
}

// ---------- .nc: the notification centre, dropping from the top ----------
// [snooze] and [mute]: a notification Jarvis sent (Bell.kt) can come back later, or its kind can be muted ([mute] is that kind in words)
data class Note(val id: String, val tone: Color, val glyph: G, val title: String, val body: String, val time: String, val key: String?, val dismissible: Boolean = true,
    val snooze: Boolean = false, val mute: String? = null)

@Composable
fun NotificationCenter(visible: Boolean, notes: List<Note>, onOpen: (Note) -> Unit, onDismiss: (Note) -> Unit, onClear: () -> Unit, onClose: () -> Unit, modifier: Modifier = Modifier,
    onSnooze: (Note, SnoozeFor) -> Unit = { _, _ -> }, onMute: (Note) -> Unit = {}, muted: List<Pair<String, String>> = emptyList(), onUnmute: (String) -> Unit = {}) {
    val p = LocalPalette.current
    AnimatedVisibility(visible, modifier, enter = slideInVertically(tween(500, easing = androidx.compose.animation.core.CubicBezierEasing(0.2f, 0.9f, 0.1f, 1f))) { -it },
        exit = slideOutVertically(tween(420)) { -it }) {
        val shape = RoundedCornerShape(bottomStart = 30.dp, bottomEnd = 30.dp)
        androidx.compose.foundation.layout.BoxWithConstraints {
            Column(Modifier.fillMaxWidth().heightIn(max = maxHeight * 0.78f).clip(shape).background(Brush.verticalGradient(listOf(p.s2, p.s1))).border(1.dp, p.line2, shape)
                .clickable(remember { MutableInteractionSource() }, null) {}
                .statusBarsPadding().padding(start = 14.dp, end = 14.dp, top = 12.dp, bottom = 14.dp)) {
                Row(Modifier.fillMaxWidth().padding(start = 4.dp, end = 4.dp, top = 4.dp, bottom = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text("Notifications", Modifier.weight(1f), style = TextStyle(fontSize = 22.sp, fontWeight = FontWeight.SemiBold, letterSpacing = (-0.44).sp, color = p.ink))
                    if (notes.any { it.dismissible }) Btn("Clear all", BtnKind.G, Modifier.heightIn(max = 44.dp), onClick = onClear)
                }
                Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (notes.isEmpty()) Text("All caught up.", Modifier.fillMaxWidth().padding(20.dp), style = TextStyle(fontSize = 15.sp, color = p.mut, textAlign = TextAlign.Center))
                    notes.forEachIndexed { i, n -> androidx.compose.runtime.key(n.id) { NoteRow(n, i, { onOpen(n) }, { onDismiss(n) }, { f -> onSnooze(n, f) }, { onMute(n) }) } }
                    if (muted.isNotEmpty()) MutedList(muted, onUnmute)
                }
                Box(Modifier.tap(scale = 0.9f, onClick = onClose).align(Alignment.CenterHorizontally).padding(top = 2.dp).size(120.dp, 44.dp).semantics { contentDescription = "Close notifications"; role = Role.Button },
                    contentAlignment = Alignment.BottomCenter) { Box(Modifier.size(40.dp, 5.dp).clip(RoundedCornerShape(3.dp)).background(p.line2)) }
            }
        }
    }
}

@Composable
private fun NoteRow(n: Note, i: Int, onOpen: () -> Unit, onDismiss: () -> Unit, onSnooze: (SnoozeFor) -> Unit = {}, onMute: () -> Unit = {}) {
    val p = LocalPalette.current
    val a = remember { Animatable(0f) }
    LaunchedEffect(Unit) { delay(120L + 45L * i.coerceAtMost(8)); a.animateTo(1f, tween(500, easing = androidx.compose.animation.core.CubicBezierEasing(0.16f, 1f, 0.3f, 1f))) }
    Row(Modifier.graphicsLayer { alpha = a.value; translationY = (1f - a.value) * 18.dp.toPx() }
        .then(if (n.key != null) Modifier.tap(scale = 0.98f, onClick = onOpen) else Modifier)
        .fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(p.s1).border(1.dp, p.line, RoundedCornerShape(16.dp)).padding(12.dp)) {
        Box(Modifier.size(36.dp).clip(RoundedCornerShape(11.dp)).background(n.tone.copy(alpha = 0.14f)), contentAlignment = Alignment.Center) { Glyph(n.glyph, n.tone, 18.dp) }
        Spacer(Modifier.width(10.dp))
        Column(Modifier.weight(1f)) {
            // the time sits beside the title, so the card has no empty line under the close button
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(n.title, Modifier.weight(1f, fill = false), style = TextStyle(fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = p.ink))
                Text(" · ${n.time}", style = monoStyle(11.5f, p.mut), maxLines = 1)
            }
            if (n.body.isNotEmpty()) Text(n.body, Modifier.padding(top = 2.dp), style = TextStyle(fontSize = 13.sp, lineHeight = 18.sp, color = p.mut), maxLines = 3, overflow = TextOverflow.Ellipsis)
            if (n.snooze || n.mute != null) NoteActions(n, onSnooze, onMute)
        }
        Spacer(Modifier.width(10.dp))
        Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(4.dp)) {
            if (n.dismissible) Box(Modifier.offset(10.dp, (-10).dp).tap(scale = 0.88f, onClick = onDismiss).size(44.dp).clip(RoundedCornerShape(12.dp)).semantics { contentDescription = "Dismiss ${n.title}"; role = Role.Button },
                contentAlignment = Alignment.Center) { Glyph(G.X, p.mut, 16.dp) }
            else Text("ACTIVE", Modifier.padding(top = 2.dp, bottom = 8.dp).clip(RoundedCornerShape(6.dp)).background(n.tone.copy(alpha = 0.14f)).padding(horizontal = 6.dp, vertical = 2.dp), style = monoStyle(10.5f, n.tone, FontWeight.Medium, 0.1f))
        }
    }
}

// Snooze and "don't tell me this again" under a notification Jarvis sent. Snooze opens its three times in place of the two.
@Composable
private fun NoteActions(n: Note, onSnooze: (SnoozeFor) -> Unit, onMute: () -> Unit) {
    val p = LocalPalette.current
    var picking by remember(n.id) { mutableStateOf(false) }
    @Composable fun act(label: String, color: Color, desc: String, onClick: () -> Unit) =
        Text(label, Modifier.tap(scale = 0.94f, onClick = onClick).minimumInteractiveComponentSize().semantics { contentDescription = desc }
            .clip(RoundedCornerShape(10.dp)).background(color.copy(alpha = 0.1f)).padding(horizontal = 10.dp, vertical = 5.dp),
            style = TextStyle(fontSize = 12.5f.sp, fontWeight = FontWeight.Medium, color = color), maxLines = 1)
    Row(Modifier.padding(top = 2.dp).horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
        if (picking) {
            SnoozeFor.values().forEach { f -> act(f.label, p.accent, "Snooze ${n.title} for ${f.label}") { picking = false; onSnooze(f) } }
            act("Cancel", p.mut, "Don't snooze") { picking = false }
        } else {
            if (n.snooze) act("Snooze", p.accent, "Snooze ${n.title}") { picking = true }
            if (n.mute != null) act("Don't tell me this again", p.mut, "Stop: ${n.mute}", onMute)
        }
    }
}

// What was muted from the bell, each with a way to turn it back on.
@Composable
private fun MutedList(muted: List<Pair<String, String>>, onUnmute: (String) -> Unit) {
    val p = LocalPalette.current
    Column(Modifier.fillMaxWidth().padding(top = 10.dp, start = 4.dp, end = 4.dp)) {
        Text("MUTED", Modifier.padding(bottom = 4.dp).semantics { heading() }, style = monoStyle(11f, p.mut, FontWeight.Medium, 0.12f))
        muted.forEach { (key, label) ->
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(label, Modifier.weight(1f), style = TextStyle(fontSize = 13.sp, color = p.ink), maxLines = 2, overflow = TextOverflow.Ellipsis)
                Text("Turn back on", Modifier.tap(scale = 0.94f) { onUnmute(key) }.minimumInteractiveComponentSize().semantics { contentDescription = "Turn back on: $label" }
                    .padding(horizontal = 8.dp, vertical = 4.dp), style = TextStyle(fontSize = 12.5f.sp, fontWeight = FontWeight.Medium, color = p.accent))
            }
        }
    }
}

// ---------- .voice: the listening screen ----------
@Composable
fun VoiceOverlay(state: AppState, onCancel: () -> Unit, onSend: () -> Unit) {
    val p = LocalPalette.current
    AnimatedVisibility(state.listening, enter = fadeIn(tween(400)), exit = fadeOut(tween(400))) {
        Box(Modifier.fillMaxSize().background(Brush.radialGradient(0f to lerp(p.bg, p.accent, 0.22f), 1f to p.bg, center = Offset.Unspecified, radius = 1100f)).background(p.bg.copy(alpha = 0f))
            .clickable(remember { MutableInteractionSource() }, null) {}.semantics { contentDescription = "Listening" }, contentAlignment = Alignment.Center) {
            Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(24.dp)) {
                Box(Modifier.size(240.dp).tap(kind = CONFIRM, scale = 0.96f, onClick = onSend), contentAlignment = Alignment.Center) {
                    val t = rememberInfiniteTransition(label = "rip")
                    for (k in 0 until 3) {
                        val ph by t.animateFloat(0f, 1f, infiniteRepeatable(tween(2400, easing = androidx.compose.animation.core.CubicBezierEasing(0.16f, 1f, 0.3f, 1f)), initialStartOffset = androidx.compose.animation.core.StartOffset(800 * k)), label = "r$k")
                        Box(Modifier.size(220.dp).graphicsLayer { val s = 0.7f + 0.9f * ph; scaleX = s; scaleY = s; alpha = 1f - ph }.border(1.dp, p.accent.copy(alpha = 0.5f), CircleShape))
                    }
                    Orb(220.dp, mood = Mood.Listen, level = { state.voice.level })
                }
                Text("LISTENING", style = monoStyle(12f, p.accent, track = 0.2f))
                Wave(state)
                Text("Speak now. I'll send it when you pause,\nor tap the circle to send it now.", Modifier.padding(horizontal = 30.dp).heightIn(min = 62.dp),
                    style = TextStyle(fontSize = 20.sp, lineHeight = 28.sp, letterSpacing = (-0.2).sp, color = p.ink, textAlign = TextAlign.Center))
                Btn("Cancel", BtnKind.S, onClick = onCancel)
            }
        }
    }
}

@Composable
private fun Wave(state: AppState) {
    val p = LocalPalette.current
    val n = 28
    val hs = remember { androidx.compose.runtime.mutableStateListOf(*Array(n) { 6f }) }
    LaunchedEffect(Unit) {
        while (true) {
            val lv = state.voice.level
            for (i in 0 until n) { val env = 1f - kotlin.math.abs(i - n / 2f) / (n / 2f) * 0.6f; hs[i] = 6f + 42f * lv * env * (0.45f + 0.55f * kotlin.random.Random.nextFloat()) }
            delay(120)
        }
    }
    Row(Modifier.height(48.dp), horizontalArrangement = Arrangement.spacedBy(3.dp), verticalAlignment = Alignment.CenterVertically) {
        for (i in 0 until n) {
            val h by animateFloatAsState(hs[i], tween(120), label = "w$i")
            Box(Modifier.width(3.dp).height(h.dp).clip(RoundedCornerShape(2.dp)).background(p.accent))
        }
    }
}

/** .toast: a short line above the dock saying how an action went; it leaves on its own after a few seconds. */
@Composable
fun Toast(msg: Pair<String, Long>?, modifier: Modifier = Modifier) {
    val p = LocalPalette.current
    var shown by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(msg) { if (msg != null && System.currentTimeMillis() - msg.second < 4000) { shown = msg.first; delay(3200); shown = null } }
    AnimatedVisibility(shown != null, modifier, enter = slideInVertically(tween(320)) { it / 2 } + fadeIn(tween(240)), exit = fadeOut(tween(260))) {
        var last by remember { mutableStateOf("") }
        shown?.let { last = it }
        Row(Modifier.clip(RoundedCornerShape(16.dp)).background(p.s3).border(1.dp, p.line2, RoundedCornerShape(16.dp)).padding(horizontal = 16.dp, vertical = 12.dp)
            .semantics { liveRegion = androidx.compose.ui.semantics.LiveRegionMode.Polite }, verticalAlignment = Alignment.CenterVertically) {
            Glyph(if (last.contains("didn't")) G.Alert else G.Check, if (last.contains("didn't")) Warn else Good, 16.dp)
            Spacer(Modifier.width(10.dp))
            Text(last, style = TextStyle(fontSize = 14.sp, color = p.ink))
        }
    }
}
