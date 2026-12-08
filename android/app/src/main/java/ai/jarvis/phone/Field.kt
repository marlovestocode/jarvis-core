package ai.jarvis.phone

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.unit.dp
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.exp
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin

/**
 * The living field: the dots of the J mark laid across the whole app as one wave surface. Everything that happens pokes
 * it (a touch, a scroll, a tab change, a card refreshing, Jarvis thinking, listening or talking) and the waves spread,
 * cross and fade by one rule, so every effect is part of the same motion. The simulation runs on the frame clock; the
 * canvas only reads the result, so nothing recomposes per frame.
 */
class Field {
    var mood = Mood.Idle
    var level: () -> Float = { 0f }
    /** Where things sit on screen, in root pixels: "core" (the mark in the top bar), cards by their key. */
    val anchors = HashMap<String, Rect>()

    private val pending = ArrayList<FloatArray>()
    /** True when system animations are off: the field holds still, and pokes and the unlock reveal do nothing. */
    internal var still = false
    fun poke(x: Float, y: Float, amp: Float, rad: Float = 1.6f) { if (!still) synchronized(pending) { pending.add(floatArrayOf(x, y, amp, rad)) } }
    /** A card's data changed: a pulse from its middle. */
    fun pulse(key: String) { anchors[key]?.let { poke(it.center.x, it.center.y, 1.6f, 2.2f) } }
    /** A tool step or a reply: a pulse from the mark. */
    fun pulseCore(amp: Float = 1.5f) { anchors["core"]?.let { poke(it.center.x, it.center.y, amp, 2f) } }
    fun scrolled(dy: Float) { scrollV += dy }
    fun sweep(dir: Int) { sweepDir = dir; sweepX = if (dir > 0) 0f else w }
    /** Unlock: the field spreads out from the mark while one big wave rolls out with it. */
    fun open() { if (still) return; reveal = 0f; revealing = true; pulseCore(2.6f) }

    internal var w = 0f; internal var h = 0f; internal var sp = 1f
    internal var cols = 0; internal var rows = 0
    internal var u = FloatArray(0); private var p = FloatArray(0); private var n = FloatArray(0)
    // drawing scratch, sized with the grid so a frame allocates nothing
    internal var e = FloatArray(0); internal var px = FloatArray(0); internal var py = FloatArray(0); internal var lines = FloatArray(0)
    internal val buf = Array(6) { FloatArray(0) }; internal val cnt = IntArray(6)
    internal var sinC = FloatArray(0); internal var cosC = FloatArray(0); internal var sinR = FloatArray(0); internal var cosR = FloatArray(0)
    private var scrollV = 0f; private var sweepDir = 0; private var sweepX = 0f
    internal var reveal = 1f; private var revealing = false
    internal var think = 0f; internal var voice = 0f
    private var nextDrop = 0f; private var lastThink = 0f
    internal val frame = mutableIntStateOf(0)

    internal fun resize(width: Float, height: Float, spacing: Float) {
        if (width == w && height == h) return
        w = width; h = height; sp = spacing
        cols = ceil(w / sp).toInt() + 3; rows = ceil(h / (sp * 0.9f)).toInt() + 3
        val k = cols * rows
        u = FloatArray(k); p = FloatArray(k); n = FloatArray(k); e = FloatArray(k); px = FloatArray(k); py = FloatArray(k); lines = FloatArray(k * 8)
        for (b in 0 until 6) buf[b] = FloatArray(k * 2)
        sinC = FloatArray(cols); cosC = FloatArray(cols); sinR = FloatArray(rows); cosR = FloatArray(rows)
        for (r in 0 until rows) { val a = y(r) / h * 9f; sinR[r] = sin(a); cosR[r] = kotlin.math.cos(a) }
    }
    internal fun x(c: Int, r: Int) = (c - 1) * sp + if (r % 2 == 1) sp / 2 else 0f
    internal fun y(r: Int) = (r - 1) * sp * 0.9f

    private fun inject(x: Float, y: Float, amp: Float, rad: Float) {
        val c0 = (x / sp).roundToInt() + 1; val r0 = (y / (sp * 0.9f)).roundToInt() + 1; val R = ceil(rad * 2).toInt()
        for (r in r0 - R..r0 + R) for (c in c0 - R..c0 + R) {
            if (c < 1 || r < 1 || c >= cols - 1 || r >= rows - 1) continue
            val d = hypot((c - c0).toFloat(), (r - r0).toFloat()); if (d > R) continue
            u[r * cols + c] += amp * exp(-(d * d) / (rad * rad))
        }
    }

    internal fun tick(t: Float, dt: Float) {
        if (cols == 0) return
        val m = mood
        think += ((if (m == Mood.Think) 1f else 0f) - think) * 0.06f
        voice += ((if (m == Mood.Listen || m == Mood.Talk) level().coerceIn(0f, 1f) else 0f) - voice) * 0.3f
        if (revealing) { reveal = min(1f, reveal + dt / 1.4f); if (reveal >= 1f) revealing = false }
        // the sources, all feeding the same surface
        if (t > nextDrop) { inject(sp * 3 + rnd(t) * (w - sp * 6), h * 0.15f + rnd(t * 1.7f) * h * 0.7f, 0.45f, 1.4f); nextDrop = t + 4.5f + 3f * rnd(t * 3.1f) }
        if (m == Mood.Think && t - lastThink > 1.7f) { pulseCore(); lastThink = t }
        val core = anchors["core"]
        if (m == Mood.Talk && core != null) inject(core.center.x, core.center.y, voice * 0.25f, 1.6f)
        if (m == Mood.Listen) { val cx = w - sp * 5; val cy = h * 0.78f; var a = 0f; while (a < 6.28f) { inject(cx + kotlin.math.cos(a + t) * sp * 5, cy + sin(a + t) * sp * 5, -voice * 0.08f, 1.2f); a += 0.5f } }
        if (abs(scrollV) > 0.5f) { val ey = if (scrollV > 0) h * 0.86f else h * 0.14f; var x = sp; while (x < w) { inject(x, ey, (scrollV * 0.004f).coerceIn(-0.4f, 0.4f), 1.2f); x += sp * 2 }; scrollV *= 0.6f }
        if (sweepDir != 0) { var y = h * 0.12f; while (y < h * 0.88f) { inject(sweepX, y, 0.4f, 1.4f); y += sp * 1.8f }; sweepX += sweepDir * sp * 1.7f; if (sweepX < -sp || sweepX > w + sp) sweepDir = 0 }
        synchronized(pending) { for (q in pending) inject(q[0], q[1], q[2], q[3]); pending.clear() }
        repeat(2) {
            for (r in 1 until rows - 1) for (c in 1 until cols - 1) {
                val i = r * cols + c
                val lap = u[i - 1] + u[i + 1] + u[i - cols] + u[i + cols] - 4 * u[i]
                n[i] = (2 * u[i] - p[i] + 0.3f * lap) * 0.95f
            }
            val o = p; p = u; u = n; n = o
        }
        frame.intValue++
    }
    private fun rnd(s: Float): Float { val v = sin(s * 12.9898f + 78.233f) * 43758.547f; return v - kotlin.math.floor(v) }
}

val LocalField = staticCompositionLocalOf { Field() }

/** Registers where this element sits, so the field can pulse from it. */
fun Modifier.anchor(key: String): Modifier = composed {
    val f = LocalField.current
    onGloballyPositioned { f.anchors[key] = it.boundsInRoot() }
}

// ---------- the backdrop: dark ground, one warm pool at the mark, and the field ----------
@Composable
fun Backdrop(field: Field? = null, content: @Composable BoxScope.() -> Unit) {
    val p = LocalPalette.current
    val f = field ?: remember { Field() }
    val density = LocalDensity.current
    val motion = rememberMotionOn()
    f.still = !motion
    LaunchedEffect(f, motion) {
        val t0 = withFrameNanos { it }; var last = t0
        if (!motion) { f.frame.intValue++; return@LaunchedEffect }
        // the field runs at 60 Hz whatever the screen's rate: half the work on a 120 Hz phone, and the UI keeps its full rate
        while (true) withFrameNanos { now -> if (now - last >= 15_500_000L) { f.tick((now - t0) / 1e9f, ((now - last) / 1e9f).coerceAtMost(0.05f)); last = now } }
    }
    val paints = remember { Array(6) { android.graphics.Paint().apply { isAntiAlias = true; strokeCap = android.graphics.Paint.Cap.ROUND } } }
    val linePaint = remember { android.graphics.Paint().apply { isAntiAlias = true } }
    CompositionLocalProvider(LocalField provides f) {
        Box(Modifier.fillMaxSize().background(p.bg)
            .onSizeChanged { f.resize(it.width.toFloat(), it.height.toFloat(), with(density) { 18.dp.toPx() }) }
            // touches ripple the field; the event is only watched, never taken, so every button still gets it
            .pointerInput(f) {
                awaitPointerEventScope {
                    var lastX = 0f; var lastY = 0f
                    while (true) {
                        val e = awaitPointerEvent(PointerEventPass.Initial)
                        for (ch in e.changes) {
                            val pos = ch.position
                            if (ch.pressed && !ch.previousPressed) { f.poke(pos.x, pos.y, 1.1f, 1.6f); lastX = pos.x; lastY = pos.y }
                            else if (ch.pressed) { val d = hypot(pos.x - lastX, pos.y - lastY); if (d > f.sp * 0.7f) { f.poke(pos.x, pos.y, 0.2f + 0.35f * min(1f, d / (f.sp * 2)), 1.3f); lastX = pos.x; lastY = pos.y } }
                        }
                    }
                }
            }) {
            // its own layer: redrawing the field never redraws the cards above it
            Canvas(Modifier.fillMaxSize().graphicsLayer()) {
                f.frame.intValue   // read: redraw each simulated frame
                if (f.cols == 0) return@Canvas
                val core = f.anchors["core"]?.center ?: Offset(size.width * 0.12f, size.height * 0.06f)
                val g = p.glow.coerceIn(0.2f, 1f)
                drawCircle(Brush.radialGradient(listOf(p.accent.copy(alpha = (0.09f + 0.06f * f.think + 0.05f * f.voice) * g), p.accent.copy(alpha = 0f)), core, size.width * 1.3f), size.width * 1.3f, core)
                val buf = f.buf; val cnt = f.cnt; val lines = f.lines; val e = f.e; val px = f.px; val py = f.py
                for (b in 0 until 6) cnt[b] = 0
                var nl = 0
                val t = f.frame.intValue / 60f
                val u = f.u; val cols = f.cols
                // the idle drift sin(a·x − b·y + ωt), split into per-column and per-row parts so each dot costs two multiplies
                val sc = f.sinC; val cc = f.cosC; val sr = f.sinR; val cr = f.cosR
                for (c in 0 until cols) { val a = f.x(c, 0) / size.width * 7f + t * 0.45f; sc[c] = sin(a); cc[c] = kotlin.math.cos(a) }
                val far = f.think > 0.01f || f.reveal < 1f
                for (r in 1 until f.rows - 1) for (c in 1 until cols - 1) {
                    val i = r * cols + c
                    val gx = u[i + 1] - u[i - 1]; val gy = u[i + cols] - u[i - cols]
                    val x = f.x(c, r) + gx * f.sp * 0.08f; val y = f.y(r) + gy * f.sp * 0.08f
                    // the mark's own idle drift, scaled up to the whole screen
                    var s = 0.5f + 0.5f * (sc[c] * cr[r] - cc[c] * sr[r])
                    var v = 0.10f + 0.14f * s * s
                    if (far) {
                        val dc = hypot(x - core.x, y - core.y)
                        // thinking: light travels inward along the field to the mark
                        if (f.think > 0.01f) { s = max(0f, sin(dc / f.sp * 0.6f + t * 4.2f)); s *= s; s *= s; s *= s; v += f.think * 0.25f * s * max(0f, 1f - dc / (size.width * 1.8f)) }
                        v *= ((f.reveal * size.height * 1.2f - dc) / (f.sp * 8)).coerceIn(0f, 1f)
                    }
                    v += min(0.7f, abs(u[i]) * 0.8f)
                    e[i] = v * g; px[i] = x; py[i] = y
                    val b = when { v < 0.12f -> 0; v < 0.2f -> 1; v < 0.32f -> 2; v < 0.5f -> 3; v < 0.75f -> 4; else -> 5 }
                    val k = cnt[b]; buf[b][k * 2] = x; buf[b][k * 2 + 1] = y; cnt[b] = k + 1
                }
                // constellations: excited neighbours join up
                for (r in 1 until f.rows - 2) for (c in 1 until cols - 2) {
                    val i = r * cols + c; if (e[i] < 0.45f) continue
                    for (j in intArrayOf(i + 1, i + cols)) if (e[j] >= 0.45f && nl + 4 <= lines.size) { lines[nl++] = px[i]; lines[nl++] = py[i]; lines[nl++] = px[j]; lines[nl++] = py[j] }
                }
                val dp = density.density
                drawIntoCanvas { cv ->
                    val nc = cv.nativeCanvas
                    if (nl > 0) { linePaint.color = p.accentSoft.copy(alpha = 0.28f * g).toArgb(); linePaint.strokeWidth = 0.7f * dp; nc.drawLines(lines, 0, nl, linePaint) }
                    for (b in 0 until 6) {
                        if (cnt[b] == 0) continue
                        val hot = b / 5f
                        val col = if (hot < 0.5f) lerp(p.accent, p.accentSoft, hot * 2) else lerp(p.accentSoft, Color.White, (hot - 0.5f) * 1.2f)
                        paints[b].color = col.copy(alpha = (0.10f + 0.17f * b) * g).toArgb()
                        paints[b].strokeWidth = (1.6f + 0.6f * b) * dp
                        nc.drawPoints(buf[b], 0, cnt[b] * 2, paints[b])
                    }
                }
            }
            content()
        }
    }
}
