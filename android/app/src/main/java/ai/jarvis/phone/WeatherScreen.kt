package ai.jarvis.phone
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.border

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectDragGesturesAfterLongPress
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.time.LocalDate
import java.time.format.TextStyle
import java.util.Locale

private val Cold = Color(0xFF6BB8FF)
internal val Rain = Color(0xFF5B8CFF)

@Composable
fun WeatherScreen(w: Weather?) {
    if (w == null) { Text("Loading the weather…", style = MaterialTheme.typography.bodyMedium); return }
    Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
        // header
        Column(Modifier.fillMaxWidth().padding(vertical = 8.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            Label(w.place)
            Text("${w.temp ?: "–"}°", style = MaterialTheme.typography.displayLarge.copy(fontSize = 96.sp))
            Text(w.cond.replaceFirstChar { it.uppercase() }, style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.Normal))
            w.today?.let { Text("H ${it.high ?: "–"}°   L ${it.low ?: "–"}°", style = MaterialTheme.typography.labelMedium.copy(fontSize = 14.sp, color = Muted)) }
            val notes = insights(w)
            if (notes.isNotEmpty()) {
                Spacer(Modifier.height(14.dp))
                Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    notes.forEachIndexed { i, s -> Pill(s, if (i == 0 && w.alerts.isNotEmpty()) Warn else Sun) }
                }
            }
        }
        // alerts first, in full: they matter most
        for (a in w.alerts) AlertCard(a)
        // hourly
        if (w.hours.size > 1) Glass(Modifier.fillMaxWidth()) {
            Label("Next ${w.hours.size} hours")
            Spacer(Modifier.height(12.dp))
            Hourly(w.hours)
        }
        // the week
        if (w.days.isNotEmpty()) Glass(Modifier.fillMaxWidth()) {
            Label("${w.days.size}-day forecast")
            Spacer(Modifier.height(6.dp))
            val lo = w.days.mapNotNull { it.low }.minOrNull() ?: 0
            val hi = w.days.mapNotNull { it.high }.maxOrNull() ?: 1
            var openDay by remember { mutableStateOf<Int?>(null) }
            w.days.forEachIndexed { i, d ->
                if (i > 0) Box(Modifier.fillMaxWidth().height(0.6.dp).background(Hairline))
                DayRow(d, i, lo, hi, if (i == 0) w.temp else null, open = openDay == i, unitW = w.unitW) { openDay = if (openDay == i) null else i }
            }
        }
        // the details, as readouts
        Glass(Modifier.fillMaxWidth()) {
            Label("Now")
            Spacer(Modifier.height(14.dp))
            val cells = buildList {
                add("Feels like" to "${w.feels ?: "–"}°")
                add("Humidity" to "${w.humidity ?: "–"}%")
                add("Wind" to "${w.windDir} ${w.wind ?: "–"} ${w.unitW}")
                if (w.gusts != null) add("Gusts" to "${w.gusts} ${w.unitW}")
                w.today?.uv?.let { add("UV index" to "%.0f".format(it)) }
                w.today?.rain?.let { add("Rain today" to "$it%") }
                w.aqi?.let { add("Air quality" to "$it ${w.aqiCat}") }
                w.today?.sunrise?.takeIf { it.isNotEmpty() }?.let { add("Sunrise" to clock(it)) }
                w.today?.sunset?.takeIf { it.isNotEmpty() }?.let { add("Sunset" to clock(it)) }
            }
            cells.chunked(2).forEachIndexed { i, row ->
                if (i > 0) Spacer(Modifier.height(16.dp))
                Row { row.forEach { (k, v) -> Readout(k, v, Modifier.weight(1f)) }; if (row.size == 1) Spacer(Modifier.weight(1f)) }
            }
        }
        Text("Open-Meteo and the National Weather Service · updated ${ago(w.at)}${if (ago(w.at) == "now") "" else " ago"}", style = MaterialTheme.typography.labelSmall.copy(letterSpacing = 0.5.sp, color = Faint), modifier = Modifier.padding(horizontal = 4.dp))
    }
}

private fun clock(hhmm: String): String {
    val (h, m) = hhmm.split(":").map { it.toIntOrNull() ?: 0 }.let { (it.getOrElse(0) { 0 }) to (it.getOrElse(1) { 0 }) }
    return "${if (h % 12 == 0) 12 else h % 12}:${"%02d".format(m)} ${if (h < 12) "am" else "pm"}"
}

@Composable
private fun AlertCard(a: Alert) {
    Glass(Modifier.fillMaxWidth(), tint = Warn) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(Ic.Alert, Warn, 18.dp)
            Spacer(Modifier.width(10.dp))
            Text(a.event, style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f))
            Label(a.severity, color = Warn)
        }
        if (a.headline.isNotEmpty()) { Spacer(Modifier.height(8.dp)); Text(a.headline, style = MaterialTheme.typography.bodyMedium) }
        if (a.description.isNotEmpty()) { Spacer(Modifier.height(10.dp)); Text(a.description.replace(Regex("""\s*\n\s*(?!\n)"""), " ").replace(Regex("""\* """), "\n• ").trim(), style = MaterialTheme.typography.bodyLarge.copy(fontSize = 14.5.sp, lineHeight = 21.sp)) }
        if (a.instruction.isNotEmpty()) { Spacer(Modifier.height(10.dp)); Label("What to do", color = Warn); Spacer(Modifier.height(4.dp)); Text(a.instruction.replace(Regex("""\s*\n\s*"""), " ").trim(), style = MaterialTheme.typography.bodyLarge.copy(fontSize = 14.5.sp, lineHeight = 21.sp)) }
    }
}

// temperature as a line with a soft fill, rain chance as bars, labels above and below; scrolls sideways
@Composable
private fun Hourly(hours: List<Hour>) {
    val p = LocalPalette.current
    val haptic = rememberHaptics()
    var sel by remember { mutableStateOf(0) }
    val at by androidx.compose.animation.core.animateFloatAsState(sel.toFloat(), androidx.compose.animation.core.spring(0.82f, androidx.compose.animation.core.Spring.StiffnessMediumLow), label = "sel")
    val temps = hours.map { it.temp ?: 0 }
    val lo = temps.min(); val hi = maxOf(temps.max(), lo + 1)
    val step = 52.dp
    Box(Modifier.horizontalScroll(rememberScrollState())) {
        // tap an hour, or hold and slide along the chart to scrub through them
        Canvas(Modifier.width(step * hours.size).height(150.dp)
            .pointerInput(hours.size) { detectTapGestures { o -> sel = (o.x / step.toPx()).toInt().coerceIn(0, hours.size - 1); haptic(TICK) } }
            .pointerInput(hours.size) { detectDragGesturesAfterLongPress(onDragStart = { o -> sel = (o.x / step.toPx()).toInt().coerceIn(0, hours.size - 1); haptic(TICK) }) { ch, _ ->
                val n = (ch.position.x / step.toPx()).toInt().coerceIn(0, hours.size - 1); if (n != sel) { sel = n; haptic(TICK) } } }) {
            val sx = step.toPx()
            val top = 26.dp.toPx(); val bottom = size.height - 44.dp.toPx()
            fun y(t: Int) = bottom - (bottom - top) * (t - lo) / (hi - lo).toFloat()
            val line = Path(); val fill = Path()
            temps.forEachIndexed { i, t ->
                val x = sx * i + sx / 2
                if (i == 0) { line.moveTo(x, y(t)); fill.moveTo(x, bottom) ; fill.lineTo(x, y(t)) } else { line.lineTo(x, y(t)); fill.lineTo(x, y(t)) }
            }
            fill.lineTo(sx * (temps.size - 1) + sx / 2, bottom); fill.close()
            drawPath(fill, Brush.verticalGradient(listOf(Sun.copy(alpha = 0.22f), Color.Transparent), top, bottom))
            drawPath(line, Brush.horizontalGradient(listOf(Sun, p.accent)), style = Stroke(2.2.dp.toPx(), cap = StrokeCap.Round))
            val paint = android.graphics.Paint().apply { isAntiAlias = true; textAlign = android.graphics.Paint.Align.CENTER; typeface = android.graphics.Typeface.MONOSPACE }
            run {
                val x = sx * at + sx / 2
                val l = Offset(x - sx / 2 + 3.dp.toPx(), 0f); val s = Size(sx - 6.dp.toPx(), size.height); val cr = androidx.compose.ui.geometry.CornerRadius(14.dp.toPx())
                drawRoundRect(Brush.verticalGradient(listOf(p.accent.copy(alpha = 0.22f), p.accent.copy(alpha = 0.06f))), l, s, cr)
                drawRoundRect(p.accentSoft.copy(alpha = 0.45f), l, s, cr, style = Stroke(1.dp.toPx()))
                drawLine(p.accentSoft.copy(alpha = 0.35f), Offset(x, top - 6.dp.toPx()), Offset(x, bottom), 1.dp.toPx())
            }
            hours.forEachIndexed { i, h ->
                val x = sx * i + sx / 2
                val t = temps[i]
                if (i == sel) drawCircle(Sun.copy(alpha = 0.25f), 10.dp.toPx(), Offset(x, y(t)))
                drawCircle(if (i == sel) Color.White else Sun, (if (i == sel) 5f else 2.5f).dp.toPx(), Offset(x, y(t)))
                paint.textSize = (if (i == sel) 14 else 12).sp.toPx(); paint.isFakeBoldText = i == sel; paint.color = if (i == sel) android.graphics.Color.WHITE else 0xCCFFFFFF.toInt()
                drawContext.canvas.nativeCanvas.drawText("$t°", x, y(t) - 9.dp.toPx(), paint)
                val r = h.rain ?: 0
                if (r > 0) {
                    val bh = 14.dp.toPx() * r / 100f
                    drawRoundRect(Rain.copy(alpha = 0.35f + 0.6f * r / 100f), Offset(x - 5.dp.toPx(), size.height - 30.dp.toPx() - bh), Size(10.dp.toPx(), bh), androidx.compose.ui.geometry.CornerRadius(3.dp.toPx()))
                }
                paint.textSize = 10.5.sp.toPx(); paint.color = 0xFF9A96AA.toInt()
                drawContext.canvas.nativeCanvas.drawText(if (i == 0) "Now" else hourLabel(h.time), x, size.height - 14.dp.toPx(), paint)
                if (r >= 20) { paint.color = 0xFF7FA6FF.toInt(); paint.textSize = 9.5.sp.toPx(); drawContext.canvas.nativeCanvas.drawText("$r%", x, size.height - 1.dp.toPx(), paint) }
            }
        }
    }
    val h = hours[sel]
    Spacer(Modifier.height(12.dp))
    // the focused hour, large, with what it means
    Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(p.accent.copy(alpha = 0.10f)).padding(horizontal = 16.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Label(if (sel == 0) "Now" else hourName(h.time), color = p.accentSoft)
            Text(h.cond.replaceFirstChar { it.uppercase() }, style = MaterialTheme.typography.titleMedium, maxLines = 1)
            val r = h.rain ?: 0
            Text(when { r >= 60 -> "Rain likely, $r%"; r >= 30 -> "Rain possible, $r%"; r > 0 -> "Small chance of rain, $r%"; else -> "Dry" },
                style = MaterialTheme.typography.bodyMedium.copy(fontSize = 13.sp, color = if (r >= 30) Color(0xFF9DBBFF) else Muted))
        }
        androidx.compose.animation.AnimatedContent(h.temp, transitionSpec = { (fadeIn() + androidx.compose.animation.slideInVertically { it / 3 }) togetherWith (fadeOut() + androidx.compose.animation.slideOutVertically { -it / 3 }) }, label = "t") { t ->
            Text("${t ?: "–"}°", style = MaterialTheme.typography.displayMedium.copy(fontSize = 40.sp))
        }
    }
}

private fun hourLabel(t: String): String {
    val h = t.substringAfter('T').take(2).toIntOrNull() ?: return t.takeLast(5)
    return "${if (h % 12 == 0) 12 else h % 12}${if (h < 12) "a" else "p"}"
}

// one day: name, rain chance, low, a range bar placed in the week's span (Apple Weather's idea), high
@Composable
private fun DayRow(d: Day, i: Int, lo: Int, hi: Int, now: Int?, open: Boolean, unitW: String, onClick: () -> Unit) {
    val name = if (i == 0) "Today" else runCatching { LocalDate.parse(d.date).dayOfWeek.getDisplayName(TextStyle.SHORT, Locale.getDefault()) }.getOrDefault(d.date)
    val haptic = rememberHaptics()
    val p = LocalPalette.current
    val lit by androidx.compose.animation.core.animateFloatAsState(if (open) 1f else 0f, androidx.compose.animation.core.tween(260), label = "day")
    Column(Modifier.tap(kind = null, scale = 0.98f) { haptic(TICK); onClick() }.fillMaxWidth().clip(RoundedCornerShape(16.dp))
        .background(p.accent.copy(alpha = 0.10f * lit)).border((1f * lit).dp, p.accentSoft.copy(alpha = 0.35f * lit), RoundedCornerShape(16.dp)).padding(horizontal = (8 * lit).dp)) {
    Row(Modifier.fillMaxWidth().padding(vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(name, style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Medium), modifier = Modifier.width(62.dp))
        Box(Modifier.width(44.dp)) { if ((d.rain ?: 0) >= 20) Text("${d.rain}%", style = MaterialTheme.typography.labelMedium.copy(color = Color(0xFF7FA6FF))) }
        Text("${d.low ?: "–"}°", style = MaterialTheme.typography.titleMedium.copy(color = Muted, fontWeight = FontWeight.Normal), modifier = Modifier.width(40.dp))
        Canvas(Modifier.weight(1f).height(6.dp).clip(RoundedCornerShape(3.dp))) {
            drawRoundRect(Color.White.copy(alpha = 0.08f), cornerRadius = androidx.compose.ui.geometry.CornerRadius(size.height / 2))
            val span = (hi - lo).coerceAtLeast(1).toFloat()
            val a = size.width * ((d.low ?: lo) - lo) / span; val b = size.width * ((d.high ?: hi) - lo) / span
            drawRoundRect(Brush.horizontalGradient(listOf(Cold, Sun), a, b), Offset(a, 0f), Size((b - a).coerceAtLeast(size.height), size.height), androidx.compose.ui.geometry.CornerRadius(size.height / 2))
            if (now != null) drawCircle(Color.White, size.height * 0.9f, Offset(size.width * (now - lo) / span, size.height / 2))
        }
        Text("${d.high ?: "–"}°", style = MaterialTheme.typography.titleMedium, modifier = Modifier.width(44.dp).padding(start = 10.dp))
    }
    AnimatedVisibility(open, enter = expandVertically() + fadeIn(), exit = shrinkVertically() + fadeOut()) {
        Column(Modifier.padding(bottom = 14.dp)) {
            Text(d.cond.replaceFirstChar { it.uppercase() }, style = MaterialTheme.typography.titleMedium)
            Text("High ${d.high ?: "–"}°, low ${d.low ?: "–"}°" + ((d.rain ?: 0).let { if (it >= 20) ", $it% chance of rain" else ", dry" }) + (d.windMax?.let { ", wind up to $it $unitW" } ?: "") + ".",
                style = MaterialTheme.typography.bodyMedium.copy(fontSize = 13.5.sp))
            Spacer(Modifier.height(12.dp))
            Row(Modifier.fillMaxWidth()) {
                Readout("Rain", "${d.rain ?: 0}%", Modifier.weight(1f))
                Readout("Wind", "${d.windMax ?: "–"} $unitW", Modifier.weight(1f))
                Readout("UV", d.uv?.let { "%.0f".format(it) } ?: "–", Modifier.weight(0.7f))
            }
            if (d.sunrise.isNotEmpty()) {
                Spacer(Modifier.height(12.dp))
                Row(Modifier.fillMaxWidth()) { Readout("Sunrise", clock(d.sunrise), Modifier.weight(1f)); Readout("Sunset", clock(d.sunset), Modifier.weight(1.7f)) }
            }
        }
    }
    }
}
