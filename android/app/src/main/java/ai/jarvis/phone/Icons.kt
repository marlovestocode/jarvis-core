package ai.jarvis.phone

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

// Thin line icons drawn on a 24-unit grid, in the style of SF Symbols' light weight.
enum class Ic { Lock, Sliders, Send, Back, Chevron, Cloud, Alert, Cpu, News, List, Spark, Sun, Drop, Wind, Close, Mic }

@Composable
fun Icon(ic: Ic, color: Color = Ink, size: Dp = 22.dp, modifier: Modifier = Modifier) {
    Canvas(modifier.size(size)) {
        val u = this.size.minDimension / 24f
        val st = Stroke(1.7f * u, cap = StrokeCap.Round, join = StrokeJoin.Round)
        fun p(vararg pts: Float) = Path().apply { moveTo(pts[0] * u, pts[1] * u); var i = 2; while (i < pts.size) { lineTo(pts[i] * u, pts[i + 1] * u); i += 2 } }
        fun DrawScope.line(vararg pts: Float) = drawPath(p(*pts), color, style = st)
        when (ic) {
            Ic.Lock -> { drawRoundRect(color, Offset(5 * u, 11 * u), Size(14 * u, 10 * u), CornerRadius(2.5f * u), style = st); line(8f, 11f, 8f, 7.5f); drawArc(color, 180f, 180f, false, Offset(8 * u, 3.5f * u), Size(8 * u, 8 * u), style = st); line(16f, 7.5f, 16f, 11f) }
            Ic.Sliders -> { line(4f, 7f, 20f, 7f); line(4f, 17f, 20f, 17f); drawCircle(Color.Black, 2.6f * u, Offset(9 * u, 7 * u)); drawCircle(color, 2.6f * u, Offset(9 * u, 7 * u), style = st); drawCircle(Color.Black, 2.6f * u, Offset(15 * u, 17 * u)); drawCircle(color, 2.6f * u, Offset(15 * u, 17 * u), style = st) }
            Ic.Send -> { line(12f, 20f, 12f, 4.5f); line(6f, 10.5f, 12f, 4.5f, 18f, 10.5f) }
            Ic.Back -> line(15f, 4.5f, 7.5f, 12f, 15f, 19.5f)
            Ic.Chevron -> line(9.5f, 6f, 15.5f, 12f, 9.5f, 18f)
            Ic.Mic -> { drawRoundRect(color, Offset(9 * u, 3 * u), Size(6 * u, 11 * u), CornerRadius(3 * u), style = st); drawArc(color, 0f, 180f, false, Offset(5.5f * u, 6.5f * u), Size(13 * u, 11 * u), style = st); line(12f, 17.5f, 12f, 21f) }
            Ic.Close -> { line(6f, 6f, 18f, 18f); line(18f, 6f, 6f, 18f) }
            Ic.Cloud -> drawPath(Path().apply {
                moveTo(7 * u, 18 * u); lineTo(17 * u, 18 * u)
                cubicTo(21.5f * u, 18 * u, 21.5f * u, 11 * u, 17 * u, 11 * u)
                cubicTo(16 * u, 6 * u, 8.5f * u, 6 * u, 7.5f * u, 11.5f * u)
                cubicTo(3.5f * u, 11.5f * u, 3.5f * u, 18 * u, 7 * u, 18 * u)
            }, color, style = st)
            Ic.Alert -> { line(12f, 3.5f, 21f, 19.5f, 3f, 19.5f, 12f, 3.5f); line(12f, 9.5f, 12f, 13.5f); drawCircle(color, 1.1f * u, Offset(12 * u, 16.6f * u)) }
            Ic.Cpu -> { drawRoundRect(color, Offset(6 * u, 6 * u), Size(12 * u, 12 * u), CornerRadius(2 * u), style = st); for (k in listOf(9f, 12f, 15f)) { line(k, 2.5f, k, 6f); line(k, 18f, k, 21.5f); line(2.5f, k, 6f, k); line(18f, k, 21.5f, k) } }
            Ic.News -> { drawRoundRect(color, Offset(4 * u, 4.5f * u), Size(16 * u, 15 * u), CornerRadius(2 * u), style = st); line(8f, 9f, 16f, 9f); line(8f, 12.5f, 16f, 12.5f); line(8f, 16f, 13f, 16f) }
            Ic.List -> { for (y in listOf(7f, 12f, 17f)) { drawCircle(color, 1.1f * u, Offset(5 * u, y * u)); line(9f, y, 20f, y) } }
            Ic.Spark -> { line(12f, 3f, 12f, 7f); line(12f, 17f, 12f, 21f); line(3f, 12f, 7f, 12f); line(17f, 12f, 21f, 12f); drawCircle(color, 2.6f * u, Offset(12 * u, 12 * u), style = st) }
            Ic.Sun -> { drawCircle(color, 4f * u, Offset(12 * u, 12 * u), style = st); for (a in 0 until 8) { val r = Math.toRadians(a * 45.0); val c = Math.cos(r).toFloat(); val s = Math.sin(r).toFloat(); line(12 + 7 * c, 12 + 7 * s, 12 + 9.5f * c, 12 + 9.5f * s) } }
            Ic.Drop -> drawPath(Path().apply { moveTo(12 * u, 3.5f * u); cubicTo(16 * u, 9 * u, 18.5f * u, 12 * u, 18.5f * u, 15 * u); cubicTo(18.5f * u, 22.5f * u, 5.5f * u, 22.5f * u, 5.5f * u, 15 * u); cubicTo(5.5f * u, 12 * u, 8 * u, 9 * u, 12 * u, 3.5f * u) }, color, style = st)
            Ic.Wind -> { line(3f, 9f, 15f, 9f); drawArc(color, -90f, 180f, false, Offset(13 * u, 5 * u), Size(5 * u, 4 * u), style = st); line(3f, 14f, 18f, 14f); drawArc(color, -90f, 180f, false, Offset(16 * u, 14 * u), Size(5 * u, 5 * u), style = st) }
        }
    }
}
