package ai.jarvis.phone

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.math.roundToInt
import kotlin.math.sin

// Charts in the Living Instrument style: hairline grids, smooth curves that never overshoot the data (monotone cubic),
// soft gradient areas, a live end point, and a finger scrub that reads out the exact value. Each chart draws itself in
// once on first show. They take plain numbers so any screen can use them; onPick reports the scrubbed index (or -1) so
// the caller can tick a haptic or show more detail.
//   LineChart     one or more series (CPU, RAM, GPU history; a stock line) with a shared scrub readout
//   TempRainChart the next hours: temperature curve coloured warm to cool over rain-chance bars
//   ArcGauge      a 270° dial with lit ticks and a glowing tip (CPU, RAM, battery, air quality)
//   DayRange      a day's low-to-high bar on the week's scale, coloured by temperature, with a "now" dot and an optional normal band
// Colour rules: green never appears (it only ever means OK); RAM is blue (RamSeries); hot or alerting values use Warn.

data class ChartSeries(val name: String, val values: List<Float>, val color: Color, val fill: Boolean = false)

// ---------- smoothing ----------

/** Fritsch–Carlson tangents: a cubic through these points never rises above or dips below its neighbours. */
fun monotoneTangents(xs: FloatArray, ys: FloatArray): FloatArray {
    val n = ys.size
    if (n < 2) return FloatArray(n)
    val d = FloatArray(n - 1) { (ys[it + 1] - ys[it]) / (xs[it + 1] - xs[it]).let { dx -> if (dx == 0f) 1e-6f else dx } }
    val m = FloatArray(n)
    m[0] = d[0]; m[n - 1] = d[n - 2]
    for (i in 1 until n - 1) m[i] = if (d[i - 1] * d[i] <= 0f) 0f else (d[i - 1] + d[i]) / 2f
    for (i in 0 until n - 1) {
        if (d[i] == 0f) { m[i] = 0f; m[i + 1] = 0f; continue }
        val a = m[i] / d[i]; val b = m[i + 1] / d[i]
        val s = a * a + b * b
        if (s > 9f) { val tau = 3f / kotlin.math.sqrt(s); m[i] = tau * a * d[i]; m[i + 1] = tau * b * d[i] }
    }
    return m
}

/** A smooth path through [pts] (x ascending). */
fun smoothPath(pts: List<Offset>, into: Path = Path()): Path {
    if (pts.isEmpty()) return into
    into.moveTo(pts[0].x, pts[0].y)
    if (pts.size == 1) return into
    val m = monotoneTangents(FloatArray(pts.size) { pts[it].x }, FloatArray(pts.size) { pts[it].y })
    for (i in 0 until pts.size - 1) {
        val dx = (pts[i + 1].x - pts[i].x) / 3f
        into.cubicTo(pts[i].x + dx, pts[i].y + m[i] * dx, pts[i + 1].x - dx, pts[i + 1].y - m[i + 1] * dx, pts[i + 1].x, pts[i + 1].y)
    }
    return into
}

// ---------- shared pieces ----------

@Composable
private fun rememberReveal(key: Any?, animate: Boolean): Float {
    val a = remember(key) { Animatable(if (animate) 0f else 1f) }
    LaunchedEffect(key, animate) { if (animate) a.animateTo(1f, tween(1000, easing = FastOutSlowInEasing)) }
    return a.value
}

private fun Modifier.scrub(n: Int, onSel: (Int) -> Unit): Modifier = pointerInput(n) {
    fun idx(x: Float) = if (n <= 1) 0 else (x / size.width * (n - 1)).roundToInt().coerceIn(0, n - 1)
    detectHorizontalDragGestures(onDragStart = { onSel(idx(it.x)) }, onDragEnd = { onSel(-1) }, onDragCancel = { onSel(-1) }) { c, _ -> onSel(idx(c.position.x)) }
}.pointerInput(n) {
    fun idx(x: Float) = if (n <= 1) 0 else (x / size.width * (n - 1)).roundToInt().coerceIn(0, n - 1)
    detectTapGestures { onSel(idx(it.x)) }
}

private fun DrawScope.grid(top: Float, bottom: Float, color: Color, rows: Int = 3) {
    val dash = PathEffect.dashPathEffect(floatArrayOf(2.dp.toPx(), 4.dp.toPx()))
    for (r in 0..rows) {
        val y = top + (bottom - top) * r / rows
        drawLine(color, Offset(0f, y), Offset(size.width, y), 1f, pathEffect = if (r == rows) null else dash)
    }
}

/** A rounded readout bubble centred over x, kept inside the chart. */
private fun DrawScope.bubble(tm: TextMeasurer, text: String, x: Float, y: Float, ink: Color, bg: Color, edge: Color) {
    val lay = tm.measure(text, TextStyle(fontFamily = Mono, fontSize = 11.sp, color = ink))
    val pw = 8.dp.toPx(); val ph = 4.dp.toPx()
    val w = lay.size.width + pw * 2; val h = lay.size.height + ph * 2
    val left = (x - w / 2).coerceIn(0f, size.width - w)
    drawRoundRect(bg, Offset(left, y), Size(w, h), CornerRadius(h / 2))
    drawRoundRect(edge, Offset(left, y), Size(w, h), CornerRadius(h / 2), style = Stroke(1f))
    drawText(lay, topLeft = Offset(left + pw, y + ph))
}

private fun DrawScope.glowDot(c: Offset, color: Color, r: Float, ring: Color) {
    drawCircle(Brush.radialGradient(listOf(color.copy(alpha = 0.45f), Color.Transparent), c, r * 4), r * 4, c)
    drawCircle(ring, r + 2.dp.toPx(), c)
    drawCircle(color, r, c)
}

// ---------- LineChart ----------

@Composable
fun LineChart(values: List<Float>, modifier: Modifier = Modifier, color: Color = LocalPalette.current.accent, labels: List<String>? = null,
              format: (Float) -> String = { "${it.roundToInt()}" }, live: Boolean = true, onPick: (Int) -> Unit = {}, animate: Boolean = true) =
    LineChart(listOf(ChartSeries("", values, color, fill = true)), modifier, labels, format, live = live, onPick = onPick, animate = animate)

@Composable
fun LineChart(series: List<ChartSeries>, modifier: Modifier = Modifier, labels: List<String>? = null, format: (Float) -> String = { "${it.roundToInt()}" },
              min: Float? = null, max: Float? = null, live: Boolean = true, onPick: (Int) -> Unit = {}, animate: Boolean = true) {
    val p = LocalPalette.current
    val n = series.maxOfOrNull { it.values.size } ?: 0
    if (n < 2) return
    val tm = rememberTextMeasurer()
    var sel by remember(n) { mutableIntStateOf(-1) }
    val reveal = rememberReveal(series.size to n, animate)
    val clock = rememberClock(live && animate)
    val lo = min ?: series.minOf { s -> s.values.minOrNull() ?: 0f }
    val hi = max ?: series.maxOf { s -> s.values.maxOrNull() ?: 1f }
    val span = (hi - lo).takeIf { it > 0f } ?: 1f
    val desc = series.joinToString("; ") { s -> "${s.name} now ${s.values.lastOrNull()?.let(format) ?: "–"}" }
    Canvas(modifier.semantics { contentDescription = desc }.scrub(n) { if (it != sel) { sel = it; onPick(it) } }) {
        val top = 26.dp.toPx(); val bottom = size.height - 2.dp.toPx()
        grid(top, bottom, p.line)
        fun pt(i: Int, v: Float) = Offset(size.width * i / (n - 1), bottom - (v - lo) / span * (bottom - top))
        clipRect(right = size.width * reveal) {
            series.forEach { s ->
                val pts = s.values.mapIndexed { i, v -> pt(i, v) }
                val line = smoothPath(pts)
                if (s.fill) {
                    val area = Path().apply { addPath(line); lineTo(pts.last().x, size.height); lineTo(pts.first().x, size.height); close() }
                    drawPath(area, Brush.verticalGradient(listOf(s.color.copy(alpha = 0.26f), s.color.copy(alpha = 0.0f)), top, size.height))
                }
                drawPath(line, s.color.copy(alpha = 0.16f), style = Stroke(6.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round))
                drawPath(line, s.color, style = Stroke(1.8.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round))
            }
        }
        if (reveal > 0.98f && sel < 0) series.forEach { s ->
            val e = pt(s.values.size - 1, s.values.last())
            if (live) { val q = (clock.value % 1.8f) / 1.8f; drawCircle(s.color.copy(alpha = 0.5f * (1f - q)), (3f + 9f * q) * density, e, style = Stroke(1.2f * density)) }
            glowDot(e, s.color, 3.dp.toPx(), p.s1)
        }
        if (sel >= 0) {
            val x = size.width * sel / (n - 1)
            drawLine(p.line2, Offset(x, top - 4.dp.toPx()), Offset(x, size.height), 1.dp.toPx())
            series.forEach { s -> s.values.getOrNull(sel)?.let { glowDot(pt(sel, it), s.color, 3.5f.dp.toPx(), p.s1) } }
            val head = labels?.getOrNull(sel)
            val text = listOfNotNull(head) + series.mapNotNull { s -> s.values.getOrNull(sel)?.let { (if (s.name.isBlank()) "" else s.name + " ") + format(it) } }
            bubble(tm, text.joinToString("  "), x, 0f, p.ink, p.s3, p.line2)
        }
    }
}

// ---------- TempRainChart ----------

@Composable
fun TempRainChart(temps: List<Int?>, rain: List<Int?>, labels: List<String>, modifier: Modifier = Modifier, onPick: (Int) -> Unit = {}, animate: Boolean = true) {
    val p = LocalPalette.current
    val n = temps.size
    if (n < 2) return
    val tm = rememberTextMeasurer()
    var sel by remember(n) { mutableIntStateOf(-1) }
    val reveal = rememberReveal(n, animate)
    val known = temps.filterNotNull()
    val lo = (known.minOrNull() ?: 0) - 1; val hi = (known.maxOrNull() ?: 1) + 1
    val span = (hi - lo).coerceAtLeast(1).toFloat()
    val desc = "Next $n hours: ${known.minOrNull()}° to ${known.maxOrNull()}°, rain up to ${rain.filterNotNull().maxOrNull() ?: 0}%"
    Canvas(modifier.semantics { contentDescription = desc }.scrub(n) { if (it != sel) { sel = it; onPick(it) } }) {
        val lab = TextStyle(fontFamily = Mono, fontSize = 10.sp, color = p.fnt)
        val labH = 16.dp.toPx()
        val top = 30.dp.toPx(); val curveBot = size.height * 0.62f
        val barTop = size.height * 0.66f; val barBot = size.height - labH
        val step = size.width / n
        fun x(i: Int) = step * (i + 0.5f)
        fun y(t: Int) = curveBot - (t - lo) / span * (curveBot - top)
        // rain: a bar per hour, height = chance; dry hours keep a faint stub so the rhythm of hours still reads
        rain.forEachIndexed { i, r ->
            val f = ((r ?: 0) / 100f) * reveal
            val bh = ((barBot - barTop) * f).coerceAtLeast(2.dp.toPx())
            val dim = if (sel >= 0 && sel != i) 0.35f else 1f
            val w = step * 0.42f
            drawRoundRect(Brush.verticalGradient(listOf(Vis.Rain.copy(alpha = (if ((r ?: 0) >= 30) 0.9f else 0.35f) * dim), Vis.Rain.copy(alpha = 0.08f * dim)), barBot - bh, barBot),
                Offset(x(i) - w / 2, barBot - bh), Size(w, bh), CornerRadius(3.dp.toPx()))
        }
        // temperature: smooth curve, coloured by height (warm at the top of the range, cool at the bottom)
        val pts = temps.mapIndexedNotNull { i, t -> t?.let { Offset(x(i), y(it)) } }
        if (pts.size >= 2) {
            val warmCool = Brush.verticalGradient(listOf(Vis.Sun, Vis.SunCore, Vis.Cold), top, curveBot)
            clipRect(right = size.width * reveal) {
                val line = smoothPath(pts)
                val area = Path().apply { addPath(line); lineTo(pts.last().x, curveBot + 6.dp.toPx()); lineTo(pts.first().x, curveBot + 6.dp.toPx()); close() }
                drawPath(area, Brush.verticalGradient(listOf(Vis.Sun.copy(alpha = 0.16f), Color.Transparent), top, curveBot + 6.dp.toPx()))
                drawPath(line, warmCool, alpha = 0.25f, style = Stroke(6.dp.toPx(), cap = StrokeCap.Round))
                drawPath(line, warmCool, style = Stroke(2.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round))
            }
            // only the high and the low are labelled; the scrub gives the rest
            if (sel < 0 && reveal > 0.98f) {
                val iHi = temps.indexOfFirst { it == known.max() }; val iLo = temps.indexOfLast { it == known.min() }
                for ((i, up) in listOf(iHi to true, iLo to false).distinctBy { it.first }) {
                    val t = temps[i] ?: continue
                    val c = Offset(x(i), y(t))
                    glowDot(c, if (up) Vis.Sun else Vis.Cold, 2.6f.dp.toPx(), p.s1)
                    val lay = tm.measure("$t°", TextStyle(fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = p.ink))
                    val lx = (c.x - lay.size.width / 2).coerceIn(0f, size.width - lay.size.width)
                    drawText(lay, topLeft = Offset(lx, if (up) c.y - lay.size.height - 6.dp.toPx() else c.y + 6.dp.toPx()))
                }
            }
        }
        val every = if (n > 12) 3 else if (n > 6) 2 else 1
        labels.forEachIndexed { i, l ->
            if (i % every != 0) return@forEachIndexed
            val lay = tm.measure(l, if (i == sel) lab.copy(color = p.ink) else lab)
            drawText(lay, topLeft = Offset((x(i) - lay.size.width / 2).coerceIn(0f, size.width - lay.size.width), size.height - lay.size.height))
        }
        if (sel >= 0) {
            drawLine(p.line2, Offset(x(sel), top - 4.dp.toPx()), Offset(x(sel), barBot), 1.dp.toPx())
            temps[sel]?.let { glowDot(Offset(x(sel), y(it)), Vis.SunCore, 3.5f.dp.toPx(), p.s1) }
            val r = rain.getOrNull(sel) ?: 0
            bubble(tm, listOfNotNull(labels.getOrNull(sel), temps[sel]?.let { "$it°" }, if (r > 0) "$r% rain" else "dry").joinToString(" · "), x(sel), 0f, p.ink, p.s3, p.line2)
        }
    }
}

// ---------- ArcGauge ----------

@Composable
fun ArcGauge(frac: Float, value: String, label: String, modifier: Modifier = Modifier, size: Dp = 96.dp, color: Color = LocalPalette.current.accent, hot: Boolean = false, animate: Boolean = true) {
    val p = LocalPalette.current
    val target = frac.coerceIn(0f, 1f)
    val f by animateFloatAsState(target, if (animate) spring(dampingRatio = 0.7f, stiffness = Spring.StiffnessVeryLow) else tween(0), label = "gauge")
    val c = if (hot) Warn else color
    val clock = rememberClock(hot && animate)
    Box(modifier.size(size).semantics { contentDescription = "$label $value" }, contentAlignment = Alignment.Center) {
        Canvas(Modifier.fillMaxSize()) {
            val sw = this.size.minDimension * 0.07f
            val r = this.size.minDimension / 2 - sw * 1.9f
            val tl = Offset(center.x - r, center.y - r); val box = Size(r * 2, r * 2)
            // ticks around the outside: lit up to the value
            val ticks = 40
            for (k in 0..ticks) {
                val a = Math.toRadians((135.0 + 270.0 * k / ticks)).toFloat()
                val on = k.toFloat() / ticks <= f
                val r0 = r + sw * 1.05f; val r1 = r + sw * (if (k % 5 == 0) 1.85f else 1.5f)
                drawLine(if (on) c.copy(alpha = 0.85f) else p.line2, Offset(center.x + r0 * kotlin.math.cos(a), center.y + r0 * sin(a)),
                    Offset(center.x + r1 * kotlin.math.cos(a), center.y + r1 * sin(a)), sw * 0.22f, StrokeCap.Round)
            }
            drawArc(p.line, 135f, 270f, false, tl, box, style = Stroke(sw, cap = StrokeCap.Round))
            if (f > 0.002f) {
                // drawn in a frame turned so the arc starts at 0°, where the sweep gradient starts: dim at the start, bright at the tip
                val s = 270f * f
                val sweep = Brush.sweepGradient(0f to c.copy(alpha = 0.2f), s / 360f to c, 1f to c.copy(alpha = 0.2f), center = center)
                rotate(135f, center) { drawArc(sweep, 0f, s, false, tl, box, style = Stroke(sw, cap = StrokeCap.Round)) }
                val ta = Math.toRadians(135.0 + 270.0 * f).toFloat()
                val tip = Offset(center.x + r * kotlin.math.cos(ta), center.y + r * sin(ta))
                val beat = if (hot) 0.6f + 0.4f * sin(clock.value * 5f) else 1f
                drawCircle(Brush.radialGradient(listOf(c.copy(alpha = 0.55f * beat), Color.Transparent), tip, sw * 2.6f), sw * 2.6f, tip)
                drawCircle(Color.White.copy(alpha = 0.9f), sw * 0.32f, tip)
            }
        }
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Text(value, style = TextStyle(fontSize = (size.value * 0.2f).sp, fontWeight = FontWeight.Light, color = p.ink, letterSpacing = (-0.5).sp))
            Text(label, style = TextStyle(fontFamily = Mono, fontSize = (size.value * 0.095f).coerceAtLeast(9f).sp, color = if (hot) Warn else p.mut, letterSpacing = 1.2.sp))
        }
    }
}

// ---------- DayRange ----------

/** A day's low..high on the week's [min]..[max] scale. The fill is the slice of a cool-to-warm ramp that the day covers. */
@Composable
fun DayRange(low: Int, high: Int, min: Int, max: Int, modifier: Modifier = Modifier, now: Int? = null, normalLow: Int? = null, normalHigh: Int? = null, animate: Boolean = true) {
    val p = LocalPalette.current
    val span = (max - min).coerceAtLeast(1).toFloat()
    val reveal = rememberReveal(Triple(low, high, min), animate)
    Canvas(modifier.semantics { contentDescription = "Low $low°, high $high°" }) {
        val h = 6.dp.toPx(); val y = center.y - h / 2
        drawRoundRect(p.line, Offset(0f, y), Size(size.width, h), CornerRadius(h / 2))
        // the normal range for the date, as a taller faint band behind the day, so an unusual day stands out
        if (normalLow != null && normalHigh != null) {
            val nl = ((normalLow - min) / span * size.width).coerceIn(0f, size.width); val nh = ((normalHigh - min) / span * size.width).coerceIn(0f, size.width)
            val bh = h * 2.4f
            drawRoundRect(p.line2, Offset(nl, center.y - bh / 2), Size((nh - nl).coerceAtLeast(1f), bh), CornerRadius(bh / 2))
        }
        val a = (low - min) / span * size.width; val b = (high - min) / span * size.width
        val mid = (a + b) / 2; val half = (b - a) / 2 * reveal
        val ramp = Brush.horizontalGradient(listOf(Vis.Cold, Vis.SunCore, Vis.Sun), 0f, size.width)
        drawRoundRect(ramp, Offset(mid - half, y), Size(half * 2, h), CornerRadius(h / 2))
        now?.let { t ->
            val x = ((t - min) / span * size.width).coerceIn(h / 2, size.width - h / 2)
            drawCircle(p.s1, h * 0.95f, Offset(x, center.y)); drawCircle(p.ink, h * 0.6f, Offset(x, center.y))
        }
    }
}

