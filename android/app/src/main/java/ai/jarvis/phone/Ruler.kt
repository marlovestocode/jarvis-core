package ai.jarvis.phone

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.util.DisplayMetrics
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat

/**
 * Ruler (owner's pick, 2026-12-11): the screen as a true-size ruler. Hold the phone against the thing, zero at the
 * screen's bottom edge, and drag the line to its far end. Longer than the screen: Mark and slide adds what's shown so
 * far, then he slides the phone up so its bottom edge sits where the line was. No camera, nothing leaves the phone.
 *
 * Size comes from the screen's own pixel density (DisplayMetrics.ydpi); Check with a card lets him nudge it until a
 * drawn card matches a real one, kept in prefs as a scale (RulerMath.CAL_KEY).
 */
class RulerActivity : ComponentActivity() {
    internal val state by lazy { Jarvis.state(applicationContext) }

    /** Pixels per inch along the screen's height, after his card check. */
    var ppi by mutableFloatStateOf(400f); private set
    var scale by mutableFloatStateOf(1f); private set
    /** The line, in pixels up from the screen's bottom edge. */
    var line by mutableFloatStateOf(0f)
    /** What earlier slides added, in metres. */
    var carried by mutableFloatStateOf(0f); private set
    var slides by mutableStateOf(0); private set
    var checking by mutableStateOf(false); private set

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        // the ruler runs to the very bottom edge, so the bars go away (a swipe brings them back for a moment)
        WindowInsetsControllerCompat(window, window.decorView).apply {
            hide(WindowInsetsCompat.Type.systemBars())
            systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        }
        window.attributes = window.attributes.apply { layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS }
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        val dm: DisplayMetrics = resources.displayMetrics
        scale = getSharedPreferences(RulerMath.PREFS, Context.MODE_PRIVATE).getFloat(RulerMath.CAL_KEY, 1f)
        ppi = RulerMath.ppi(dm.ydpi, dm.densityDpi.toFloat(), scale)
        setContent { JarvisTheme(state) { RulerScreen(this) } }
    }

    fun meters(): Float = carried + RulerMath.toMeters(line, ppi)

    /** Keep what's shown, and start the next stretch from the bottom edge again. */
    fun markAndSlide() {
        if (line <= 0f) return
        carried += RulerMath.toMeters(line, ppi); slides++; line = 0f
        Feel.cue(Cue.Check)
    }

    fun reset() { carried = 0f; slides = 0; line = 0f }

    fun toggleCheck() { checking = !checking }

    /** The card check's nudge: a small step bigger or smaller, saved for next time. */
    fun nudge(up: Boolean) {
        scale = RulerMath.nudge(scale, up)
        val dm = resources.displayMetrics
        ppi = RulerMath.ppi(dm.ydpi, dm.densityDpi.toFloat(), scale)
        getSharedPreferences(RulerMath.PREFS, Context.MODE_PRIVATE).edit().putFloat(RulerMath.CAL_KEY, scale).apply()
    }

    companion object {
        fun open(ctx: Context) = ctx.startActivity(Intent(ctx, RulerActivity::class.java))
    }
}

@Composable
private fun RulerScreen(r: RulerActivity) {
    val p = LocalPalette.current
    val tm = rememberTextMeasurer()
    Box(Modifier.fillMaxSize().background(Color.Black)) {
        Canvas(Modifier.fillMaxSize()
            .pointerInput(Unit) { detectTapGestures { o -> if (!r.checking) r.line = (size.height - o.y).coerceAtLeast(0f) } }
            .pointerInput(Unit) { detectDragGestures { change, _ -> if (!r.checking) { change.consume(); r.line = (size.height - change.position.y).coerceIn(0f, size.height.toFloat()) } } }
            .semantics { contentDescription = "Ruler. Drag the line to the far end of the object." }) {
            val h = size.height
            val left = 0f
            // ticks every 1/16 inch on the left, every millimetre on the right; zero at the bottom edge
            val perIn = r.ppi
            var i = 0
            while (true) {
                val y = h - i * perIn / 16f
                if (y < 0f) break
                val len = when { i % 16 == 0 -> 64.dp.toPx(); i % 8 == 0 -> 44.dp.toPx(); i % 4 == 0 -> 30.dp.toPx(); i % 2 == 0 -> 20.dp.toPx(); else -> 12.dp.toPx() }
                drawLine(Color.White.copy(alpha = if (i % 16 == 0) 1f else 0.75f), Offset(left, y), Offset(left + len, y), strokeWidth = if (i % 16 == 0) 2.dp.toPx() else 1.dp.toPx())
                if (i % 16 == 0 && i > 0) {
                    val t = tm.measure("${i / 16}", TextStyle(fontSize = 16.sp, color = Color.White, fontWeight = FontWeight.SemiBold))
                    drawText(t, topLeft = Offset(left + len + 6.dp.toPx(), y - t.size.height / 2f))
                }
                i++
            }
            val perMm = perIn / 25.4f
            var k = 0
            while (true) {
                val y = h - k * perMm
                if (y < 0f) break
                val len = when { k % 10 == 0 -> 40.dp.toPx(); k % 5 == 0 -> 26.dp.toPx(); else -> 14.dp.toPx() }
                drawLine(Color.White.copy(alpha = 0.6f), Offset(size.width - len, y), Offset(size.width, y), strokeWidth = 1.dp.toPx())
                if (k % 10 == 0 && k > 0) {
                    val t = tm.measure("${k / 10}", TextStyle(fontSize = 13.sp, color = Color.White.copy(alpha = 0.8f)))
                    drawText(t, topLeft = Offset(size.width - len - t.size.width - 6.dp.toPx(), y - t.size.height / 2f))
                }
                k++
            }
            // the line
            val ly = h - r.line
            if (r.line > 0f) {
                drawRect(p.accent.copy(alpha = 0.10f), Offset(0f, ly), Size(size.width, r.line))
                drawLine(p.accent, Offset(0f, ly), Offset(size.width, ly), strokeWidth = 2.dp.toPx())
                drawCircle(p.accent, radius = 10.dp.toPx(), center = Offset(size.width / 2f, ly), style = Stroke(2.dp.toPx()))
            }
            // the card check: a true-size card (85.6 x 53.98 mm), standing up, from the bottom edge
            if (r.checking) {
                val cw = 53.98f * perMm; val ch = 85.6f * perMm
                val x0 = size.width / 2f - cw / 2f
                drawRect(Color.White.copy(alpha = 0.08f), Offset(x0, h - ch), Size(cw, ch))
                drawRect(Color.White, Offset(x0, h - ch), Size(cw, ch), style = Stroke(2.dp.toPx()))
            }
        }

        // the reading and the buttons, up top, out of the ruler's way
        Column(Modifier.align(Alignment.TopCenter).fillMaxWidth().padding(top = 36.dp, start = 84.dp, end = 64.dp),
            horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
            val m = r.meters()
            val words = if (r.checking) "Stand a bank or ID card on the bottom edge. Use − and + until the white box matches it exactly."
                else if (m <= 0f) "Rest the phone's bottom edge at the start, then drag the line to the end."
                else MeasureMath.words(m)
            Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(p.s2.copy(alpha = 0.92f)).border(1.dp, p.line2, RoundedCornerShape(16.dp))
                .semantics { liveRegion = LiveRegionMode.Polite; contentDescription = if (m > 0f && !r.checking) "Length ${MeasureMath.spoken(m)}" else words }
                .padding(horizontal = 14.dp, vertical = 10.dp)) {
                Text(if (r.checking) "CHECK WITH A CARD" else if (r.slides > 0) "RULER · ${r.slides} SLIDE${if (r.slides > 1) "S" else ""}" else "RULER", style = monoStyle(10.5f, p.accent, track = 0.18f))
                val big = m > 0f && !r.checking
                Text(words, Modifier.padding(top = 4.dp), style = TextStyle(fontSize = if (big) 24.sp else 14.sp, lineHeight = if (big) 30.sp else 19.sp, color = p.ink,
                    fontWeight = if (big) FontWeight.SemiBold else FontWeight.Normal))
            }
            if (r.checking) Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                RulerPill("−", Modifier.width(64.dp)) { r.nudge(false) }
                RulerPill("+", Modifier.width(64.dp)) { r.nudge(true) }
                RulerPill("Done", Modifier.width(96.dp), r::toggleCheck)
            } else {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    RulerPill("Mark & slide", Modifier.weight(1f), r::markAndSlide)
                    RulerPill("Reset", Modifier.weight(1f), r::reset)
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    RulerPill("Check with a card", Modifier.weight(1f), r::toggleCheck)
                    Box(Modifier.tap(scale = 0.88f, onClick = { r.finish() }).size(44.dp).clip(CircleShape).background(p.s2.copy(alpha = 0.92f))
                        .semantics { contentDescription = "Close the ruler" }, contentAlignment = Alignment.Center) { Glyph(G.X, Color.White, 14.dp) }
                }
            }
        }
    }
}

@Composable
private fun RulerPill(text: String, modifier: Modifier, onClick: () -> Unit) {
    val p = LocalPalette.current
    Box(modifier.tap(scale = 0.95f, onClick = onClick).height(44.dp).clip(RoundedCornerShape(12.dp)).background(p.s2.copy(alpha = 0.92f))
        .border(1.dp, p.line2, RoundedCornerShape(12.dp)).padding(horizontal = 10.dp), contentAlignment = Alignment.Center) {
        Text(text, style = TextStyle(fontSize = 14.sp, color = p.ink), maxLines = 1)
    }
}
