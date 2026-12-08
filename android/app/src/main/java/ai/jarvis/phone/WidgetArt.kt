package ai.jarvis.phone

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Typeface
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.CanvasDrawScope
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import kotlin.math.cos
import kotlin.math.sin

// The widgets' art, drawn as bitmaps (a widget cannot draw by itself): the living sky behind the weather, the weather icons, the
// hours' warm-to-cool temperature curve over rain bars, and the PC's arc gauges. The sky, the icons and the curve are the app's own
// drawing code (Ambient.kt, WxIcons.kt, Charts.kt) run once onto a bitmap, so a widget matches the app. A home-screen widget cannot
// run a frame clock, so each one is a still frame, the same one the app shows with animations off. Sized to the widget's real size
// in pixels so they stay sharp (the sky at half size: it is soft, and a widget's bitmaps share a memory budget).
object WidgetArt {
    val Rain = Color(0xFF6FB7FF)
    private const val MAX_PX = 1400

    private fun bmp(wPx: Int, hPx: Int): Pair<Bitmap, Canvas> {
        val b = Bitmap.createBitmap(wPx.coerceIn(8, MAX_PX), hPx.coerceIn(8, MAX_PX), Bitmap.Config.ARGB_8888)
        return b to Canvas(b)
    }
    private fun paint(c: Color, sizePx: Float = 0f, mono: Boolean = false, bold: Boolean = false) = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = c.toArgb(); textSize = sizePx; textAlign = Paint.Align.CENTER
        typeface = Typeface.create(if (mono) Typeface.MONOSPACE else Typeface.DEFAULT, if (bold) Typeface.BOLD else Typeface.NORMAL)
    }

    /** Runs Compose drawing code (the app's own visuals) onto [b], at density [d]. */
    private fun draw(b: Bitmap, d: Float, block: DrawScope.() -> Unit): Bitmap {
        val canvas = androidx.compose.ui.graphics.Canvas(b.asImageBitmap())
        CanvasDrawScope().draw(Density(d), LayoutDirection.Ltr, canvas, Size(b.width.toFloat(), b.height.toFloat()), block)
        return b
    }

    /** The ambient sky for [sky] (Ambient.drawSky), a still frame at [strength], drawn at half size to sit behind a whole widget. */
    fun sky(sky: Sky, day: Boolean, wPx: Int, hPx: Int, d: Float, wind: Int? = null, strength: Float = 0.85f): Bitmap {
        val (b, _) = bmp(wPx / 2, hPx / 2)
        val tilt = ((wind ?: 6) / 45f).coerceIn(0.04f, 0.42f)
        return draw(b, d / 2) {
            val layer = Paint().apply { alpha = (255 * strength.coerceIn(0f, 1f)).toInt() }
            val nc = drawContext.canvas.nativeCanvas
            val save = nc.saveLayer(0f, 0f, size.width, size.height, layer)
            drawSky(sky, day, SKY_STILL, tilt)
            nc.restoreToCount(save)
        }
    }

    /** A weather icon (WxIcons.drawWxStill), square, [px] on a side. */
    fun icon(sky: Sky, day: Boolean, px: Int, d: Float): Bitmap {
        val (b, _) = bmp(px, px)
        return draw(b, d) { drawWxStill(sky, day, ICON_STILL) }
    }

    /** The frames the app shows with animations off (Ambient's and WxIcon's still). */
    private const val SKY_STILL = 7.3f
    private const val ICON_STILL = 0.6f

    /**
     * Temperature over rain chance, the app's TempRainChart as a still: a smooth curve coloured warm at the top of the range and
     * cool at the bottom, a soft fill under it, and a rain bar per hour (strong from 30%). With [labels]: the high and the low
     * marked on the curve and the hours along the bottom.
     */
    fun hours(hours: List<WidgetFeed.Hour>, wPx: Int, hPx: Int, d: Float, accent: Color, labels: Boolean): Bitmap {
        val (b, _) = bmp(wPx, hPx)
        if (hours.isEmpty()) return b
        return draw(b, d) {
            val w = size.width; val h = size.height; val n = hours.size
            val labH = if (labels) 13 * d else 0f
            val top = if (labels) 15 * d else 3 * d
            val curveBot = if (labels) h * 0.58f else h * 0.62f
            val barTop = if (labels) h * 0.64f else h * 0.5f; val barBot = h - labH - (if (labels) 2 * d else 0f)
            val step = w / n
            fun x(i: Int) = step * (i + 0.5f)
            hours.forEachIndexed { i, hr ->
                val r = hr.rain ?: 0
                val bh = ((barBot - barTop) * r / 100f).coerceAtLeast(1.5f * d)
                val bw = step * 0.42f
                drawRoundRect(Brush.verticalGradient(listOf(Vis.Rain.copy(alpha = if (r >= 30) 0.9f else 0.35f), Vis.Rain.copy(alpha = 0.08f)), barBot - bh, barBot),
                    Offset(x(i) - bw / 2, barBot - bh), Size(bw, bh), CornerRadius(2.5f * d))
            }
            val temps = hours.map { it.temp }
            val known = temps.filterNotNull()
            if (known.size >= 2) {
                val lo = known.min() - 1f; val hi = known.max() + 1f
                fun y(t: Int) = curveBot - (t - lo) / (hi - lo) * (curveBot - top)
                val pts = temps.mapIndexedNotNull { i, t -> t?.let { Offset(x(i), y(it)) } }
                val warmCool = Brush.verticalGradient(listOf(Vis.Sun, Vis.SunCore, Vis.Cold), top, curveBot)
                val line = smoothPath(pts)
                val area = androidx.compose.ui.graphics.Path().apply { addPath(line); lineTo(pts.last().x, curveBot + 4 * d); lineTo(pts.first().x, curveBot + 4 * d); close() }
                drawPath(area, Brush.verticalGradient(listOf(Vis.Sun.copy(alpha = 0.16f), Color.Transparent), top, curveBot + 4 * d))
                drawPath(line, warmCool, alpha = 0.25f, style = Stroke(5 * d, cap = StrokeCap.Round))
                drawPath(line, warmCool, style = Stroke(2 * d, cap = StrokeCap.Round, join = StrokeJoin.Round))
                if (labels) {
                    val nc = drawContext.canvas.nativeCanvas
                    val tp = paint(Ink, 10.5f * d, bold = true)
                    val iHi = temps.indexOfFirst { it == known.max() }; val iLo = temps.indexOfLast { it == known.min() }
                    for ((i, up) in listOf(iHi to true, iLo to false).distinctBy { it.first }) {
                        val c = Offset(x(i), y(temps[i]!!))
                        drawCircle((if (up) Vis.Sun else Vis.Cold).copy(alpha = 0.35f), 5 * d, c)
                        drawCircle(if (up) Vis.Sun else Vis.Cold, 2.4f * d, c)
                        val tx = c.x.coerceIn(tp.measureText("${temps[i]}°") / 2, w - tp.measureText("${temps[i]}°") / 2)
                        nc.drawText("${temps[i]}°", tx, if (up) c.y - 6 * d else c.y + 6 * d + tp.textSize * 0.8f, tp)
                    }
                }
            }
            if (labels) {
                val nc = drawContext.canvas.nativeCanvas
                val hp = paint(Muted, 9 * d, mono = true)
                val every = if (n > 8) 2 else 1
                hours.forEachIndexed { i, hr -> if (i % every == 0) nc.drawText(hr.label, x(i), h - 2 * d, hp) }
            }
        }
    }

    /**
     * CPU, GPU and RAM as the app's arc gauges (Charts.ArcGauge, still): a 270° dial with lit ticks up to the value, a sweep that
     * brightens toward a glowing tip, the load inside and the name (with its heat) under. Hot (83° and up) turns a dial Warn.
     */
    fun gauges(p: WidgetFeed.Pc, wPx: Int, hPx: Int, d: Float, accent: Color): Bitmap {
        val (b, _) = bmp(wPx, hPx)
        val items = listOf(
            Gauge("CPU", p.cpuLoad, p.cpuTemp, accent), Gauge("GPU", p.gpuLoad, p.gpuTemp, GpuSeries), Gauge("RAM", p.ram, null, RamSeries),
        )
        return draw(b, d) {
            val cw = size.width / 3f
            val labH = 12 * d
            val side = minOf(cw - 4 * d, size.height - labH)
            val nc = drawContext.canvas.nativeCanvas
            val lab = paint(Muted, 9 * d, mono = true)
            items.forEachIndexed { i, g ->
                val c = Offset(cw * i + cw / 2, side / 2)
                val hot = (g.heat ?: 0) >= 83
                arcGauge(c, side, (g.load ?: 0) / 100f, if (hot) Warn else g.color)
                val v = paint(Ink, (side * 0.22f).coerceAtMost(15 * d))
                nc.drawText(g.load?.let { "$it%" } ?: "–", c.x, c.y + v.textSize * 0.36f, v)
                lab.color = (if (hot) Warn else Muted).toArgb()
                nc.drawText(listOfNotNull(g.name, g.heat?.let { "$it°" }).joinToString(" "), c.x, side + labH - 2 * d, lab)
            }
        }
    }

    private data class Gauge(val name: String, val load: Int?, val heat: Int?, val color: Color)

    private fun DrawScope.arcGauge(center: Offset, side: Float, frac: Float, c: Color) {
        val f = frac.coerceIn(0f, 1f)
        val sw = side * 0.07f
        val r = side / 2 - sw * 1.9f
        val tl = Offset(center.x - r, center.y - r); val box = Size(r * 2, r * 2)
        val ticks = 40
        for (k in 0..ticks) {
            val a = Math.toRadians(135.0 + 270.0 * k / ticks).toFloat()
            val on = k.toFloat() / ticks <= f && f > 0f
            val r0 = r + sw * 1.05f; val r1 = r + sw * (if (k % 5 == 0) 1.85f else 1.5f)
            drawLine(if (on) c.copy(alpha = 0.85f) else Color.White.copy(alpha = 0.14f), Offset(center.x + r0 * cos(a), center.y + r0 * sin(a)),
                Offset(center.x + r1 * cos(a), center.y + r1 * sin(a)), sw * 0.22f, StrokeCap.Round)
        }
        drawArc(Color.White.copy(alpha = 0.08f), 135f, 270f, false, tl, box, style = Stroke(sw, cap = StrokeCap.Round))
        if (f > 0.002f) {
            val s = 270f * f
            val sweep = Brush.sweepGradient(0f to c.copy(alpha = 0.2f), s / 360f to c, 1f to c.copy(alpha = 0.2f), center = center)
            rotate(135f, center) { drawArc(sweep, 0f, s, false, tl, box, style = Stroke(sw, cap = StrokeCap.Round)) }
            val ta = Math.toRadians(135.0 + 270.0 * f).toFloat()
            val tip = Offset(center.x + r * cos(ta), center.y + r * sin(ta))
            drawCircle(Brush.radialGradient(listOf(c.copy(alpha = 0.55f), Color.Transparent), tip, sw * 2.6f), sw * 2.6f, tip)
            drawCircle(Color.White.copy(alpha = 0.9f), sw * 0.32f, tip)
        }
    }
}
