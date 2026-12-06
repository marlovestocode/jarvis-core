package ai.jarvis.phone

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Typeface
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb

// The widgets' charts, drawn as bitmaps (a widget cannot draw by itself): the hours' temperature line over rain bars, the PC's rings.
// Sized to the widget's real size in pixels so they stay sharp.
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

    /** Temperature line over rain-chance bars; labels: temps above every other point and hours along the bottom. */
    fun hours(hours: List<WidgetFeed.Hour>, wPx: Int, hPx: Int, d: Float, accent: Color, labels: Boolean): Bitmap {
        val (b, c) = bmp(wPx, hPx)
        if (hours.isEmpty()) return b
        val w = b.width.toFloat(); val h = b.height.toFloat()
        val top = if (labels) 14 * d else 3 * d; val bot = if (labels) 13 * d else 2 * d
        val ch = h - top - bot; val bw = w / hours.size
        val bar = paint(Rain.copy(alpha = 0.55f))
        hours.forEachIndexed { i, hr ->
            val r = (hr.rain ?: 0) / 100f
            val bh = maxOf(r * ch, 1.5f * d)
            if (r <= 0f) bar.alpha = 50 else bar.alpha = 150
            c.drawRoundRect(RectF(i * bw + bw * 0.28f, top + ch - bh, i * bw + bw * 0.72f, top + ch), 2 * d, 2 * d, bar)
        }
        val temps = hours.map { it.temp }
        val known = temps.filterNotNull()
        if (known.isNotEmpty()) {
            val mn = known.min() - 2f; val mx = known.max() + 1f
            fun y(t: Int) = top + ch - (t - mn) / (mx - mn) * ch
            val line = paint(accent).apply { style = Paint.Style.STROKE; strokeWidth = 2f * d; strokeJoin = Paint.Join.ROUND; strokeCap = Paint.Cap.ROUND }
            val path = Path(); var started = false
            temps.forEachIndexed { i, t -> if (t != null) { val x = i * bw + bw / 2; if (!started) { path.moveTo(x, y(t)); started = true } else path.lineTo(x, y(t)) } }
            c.drawPath(path, line)
            if (labels) {
                val tp = paint(Ink, 10 * d); val hp = paint(Muted, 9 * d, mono = true)
                val step = if (hours.size > 8) 2 else 1
                temps.forEachIndexed { i, t ->
                    if (i % step != 0) return@forEachIndexed
                    val x = i * bw + bw / 2
                    if (t != null) c.drawText("$t°", x, y(t) - 4 * d, tp)
                    c.drawText(hours[i].label, x, h - 2 * d, hp)
                }
            }
        }
        return b
    }

    /** CPU, GPU and RAM as three rings with the load inside and the name and heat under. */
    fun rings(p: WidgetFeed.Pc, wPx: Int, hPx: Int, d: Float, accent: Color): Bitmap {
        val (b, c) = bmp(wPx, hPx)
        val items = listOf(Triple("CPU", p.cpuLoad, p.cpuTemp?.let { "$it°" }), Triple("GPU", p.gpuLoad, p.gpuTemp?.let { "$it°" }), Triple("RAM", p.ram, null))
        val cw = b.width / 3f
        val r = minOf(cw / 2 - 6 * d, (b.height - 14 * d) / 2 - 4 * d).coerceAtLeast(6 * d)
        val track = paint(Color.White.copy(alpha = 0.08f)).apply { style = Paint.Style.STROKE; strokeWidth = 5 * d }
        val txt = paint(Ink, (r * 0.55f).coerceAtMost(14 * d)); val lab = paint(Muted, 9 * d, mono = true)
        items.forEachIndexed { i, (name, load, heat) ->
            val cx = cw * i + cw / 2; val cy = r + 4 * d
            val box = RectF(cx - r, cy - r, cx + r, cy + r)
            c.drawArc(box, 0f, 360f, false, track)
            val hot = when { heat == null -> false; (heat.trimEnd('°').toIntOrNull() ?: 0) >= 83 -> true; else -> false }
            val arc = paint(if (hot) Warn else accent).apply { style = Paint.Style.STROKE; strokeWidth = 5 * d; strokeCap = Paint.Cap.ROUND }
            if (load != null) c.drawArc(box, -90f, 360f * (load.coerceIn(0, 100) / 100f), false, arc)
            c.drawText(load?.let { "$it%" } ?: "–", cx, cy + txt.textSize * 0.36f, txt)
            c.drawText(listOfNotNull(name, heat).joinToString(" "), cx, cy + r + 13 * d, lab)
        }
        return b
    }
}
