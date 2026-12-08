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
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.graphicsLayer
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
internal val Rain = Color(0xFF5AA8FF)

/**
 * The Weather page. The top paints at once from /api/weather (state.weather); the cards below come from /api/weather/detail,
 * which is slower, so it loads when the page opens and skeletons stand in until it answers. With the PC off, both show the last
 * known answer, greyed and labelled by age.
 */
@Composable
fun WeatherScreen(state: AppState) {
    androidx.compose.runtime.LaunchedEffect(Unit) { state.loadWeatherDetail() }
    val ctx = androidx.compose.ui.platform.LocalContext.current
    var allowed by remember { mutableStateOf(LeaveAlarm.allowed(ctx)) }
    val ask = androidx.activity.compose.rememberLauncherForActivityResult(androidx.activity.result.contract.ActivityResultContracts.RequestPermission()) { allowed = it }
    WeatherPage(state.weather, state.weatherDetail, state.detailLoading, state.detailFailed || state.linked == false, rememberNow(), allowed) {
        ask.launch(android.Manifest.permission.POST_NOTIFICATIONS)
    }
}

/** The page itself, from plain data (the previews and fixture checks call this). offline: the PC did not answer this time. */
@Composable
fun WeatherPage(w: Weather?, d: WeatherDetail?, loading: Boolean, offline: Boolean, now: Long, notificationsAllowed: Boolean = true, askNotifications: () -> Unit = {}) {
    if (w == null && d == null) {
        Text(if (offline) "Your PC isn't answering, and there is no saved weather yet." else "Loading the weather…", style = MaterialTheme.typography.bodyMedium)
        return
    }
    Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
        if (offline) Text("Your PC isn't answering. Showing the last known weather.", Modifier.padding(horizontal = 4.dp), style = monoStyle(12f, Sun))
        if (w != null) WeatherTop(w, now)
        // the detail: as it arrives, skeletons until then; any block may be missing, and then its card is not there
        if (d == null && loading) { WxSkeleton("Next 6 hours"); WxSkeleton("How good is this forecast?") }
        d?.threat?.let { ThreatLine(it, now) }
        d?.rain?.let { RainCard(it, now) }
        d?.outlook?.let { OutlookCard(it, now) }
        if (w != null) WeatherMiddle(w, d?.normal, now)
        if (d != null) {
            QualityCard(d.confidence, d.trackRecord, d.changes, now, w?.unitT ?: "°F", w?.unitW ?: "mph")
            OfficialCard(d.official, d.discussion, now)
            d.sky?.let { SkyCard(it, now) }
            d.alertsOn?.let { SmartAlertsCard(it, notificationsAllowed, askNotifications) }
        }
        val nws = (w?.alerts?.isNotEmpty() == true) || d?.official != null || d?.discussion != null || d?.outlook?.worthShowing == true
        Text("Weather data by Open-Meteo.com (CC BY 4.0)" + (if (nws) " · NWS / NOAA SPC" else ""), style = MaterialTheme.typography.labelSmall.copy(letterSpacing = 0.5.sp, color = Faint), modifier = Modifier.padding(horizontal = 4.dp))
    }
}

@Composable
private fun WeatherTop(w: Weather, now: Long) {
    Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
        // header
        Column(Modifier.fillMaxWidth().padding(vertical = 8.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            Label(w.place)
            Text("${w.temp ?: "–"}°", style = MaterialTheme.typography.displayLarge.copy(fontSize = 96.sp))
            Text(w.cond.replaceFirstChar { it.uppercase() }, style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.Normal))
            val night = tonightLow(w, java.util.Calendar.getInstance().get(java.util.Calendar.HOUR_OF_DAY))
            Text(listOfNotNull(w.feels?.takeIf { it != w.temp }?.let { "Feels $it°" }, if (night != null) (if (outlook(w) == null) "Tonight $night°" else null) else w.today?.let { "H ${it.high ?: "–"}°  L ${it.low ?: "–"}°" }).joinToString("  ·  "),
                style = MaterialTheme.typography.labelMedium.copy(fontSize = 14.sp, color = Muted))
            val now2 = listOfNotNull(w.wind?.let { "Wind ${w.windDir} $it ${w.unitW}".replace("  ", " ") + ((w.gusts ?: 0).takeIf { g -> g > it }?.let { g -> ", gusts $g" } ?: "") },
                w.aqi?.let { "AQI $it" + (if (w.aqiCat.isNotBlank()) " ${w.aqiCat.lowercase()}" else "") })
            if (now2.isNotEmpty()) Text(now2.joinToString("  ·  "), style = MaterialTheme.typography.labelMedium.copy(fontSize = 13.sp, color = Muted))
            // the page's header has this data's age; say so here only once it is past its limit
            if (now - w.at > WxLimits.FORECAST) Text(WxWords.ageLine(WxMeta(w.at, "Open-Meteo", false), WxLimits.FORECAST, now), Modifier.padding(top = 4.dp), style = monoStyle(10.5f, Sun))
            outlook(w)?.let { s ->
                Spacer(Modifier.height(12.dp))
                Text(s, Modifier.padding(horizontal = 24.dp), style = MaterialTheme.typography.bodyLarge.copy(fontSize = 15.sp, lineHeight = 21.sp, color = LocalPalette.current.ink, textAlign = androidx.compose.ui.text.style.TextAlign.Center))
            }
            val notes = insights(w)
            if (notes.isNotEmpty()) {
                Spacer(Modifier.height(14.dp))
                Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    notes.forEachIndexed { i, s -> Pill(s, if (i == 0 && w.alerts.isNotEmpty()) Warn else Sun) }
                }
            }
        }
        // alerts first: they matter most (tap one for the full NWS text)
        AlertBanners(w, now)
    }
}

@Composable
private fun WeatherMiddle(w: Weather, normals: Normals?, now: Long) {
    Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
        // hourly
        if (w.hours.size > 1) Glass(Modifier.fillMaxWidth()) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Label("Next ${w.hours.size} hours", Modifier.weight(1f))
                Text("Tap or slide to focus", style = MaterialTheme.typography.labelSmall.copy(color = Faint, fontSize = 11.sp))
            }
            Spacer(Modifier.height(12.dp))
            Hourly(w.hours, w.temp)
        }
        // the week
        // in the evening today is spent: the week starts tomorrow, whose low is tonight's low (as in the header)
        val evening = java.util.Calendar.getInstance().get(java.util.Calendar.HOUR_OF_DAY) >= 17
        val week = if (evening && w.days.size > 1) w.days.drop(1) else w.days
        val first = if (week === w.days) 0 else 1
        if (week.isNotEmpty()) Glass(Modifier.fillMaxWidth()) {
            Label(if (first == 0) "${week.size}-day forecast" else "The next ${week.size} days")
            if (normals != null && normals.days.isNotEmpty()) Text("Shaded band: normal for the date", style = monoStyle(10.5f, Faint))
            Spacer(Modifier.height(6.dp))
            val norms = week.map { normals?.on(it.date) }
            val lo = (week.mapNotNull { it.low } + norms.mapNotNull { it?.normalLow }).minOrNull() ?: 0
            val hi = (week.mapNotNull { it.high } + norms.mapNotNull { it?.normalHigh }).maxOrNull() ?: 1
            var openDay by remember { mutableStateOf<Int?>(null) }
            week.forEachIndexed { j, d ->
                val i = j + first
                if (j > 0) Box(Modifier.fillMaxWidth().height(0.6.dp).background(Hairline))
                DayRow(d, i, lo, hi, if (i == 0) w.temp else null, open = openDay == i, unitW = w.unitW, norm = norms[j]) { openDay = if (openDay == i) null else i }
            }
        }
        // the details, as readouts
        Glass(Modifier.fillMaxWidth()) {
            Label("Conditions")
            Spacer(Modifier.height(14.dp))
            val cells = buildList {
                add("Humidity" to "${w.humidity ?: "–"}%")
                add("Wind" to "${w.windDir} ${w.wind ?: "–"} ${w.unitW}")
                if (w.gusts != null) add("Gusts" to "${w.gusts} ${w.unitW}")
                // after 5 pm today's sun and rain are spent: show tomorrow's
                val late = java.util.Calendar.getInstance().get(java.util.Calendar.HOUR_OF_DAY) >= 17 && w.days.size > 1
                val day = if (late) w.days[1] else w.today
                val when_ = if (late) "tomorrow" else "today"
                day?.uv?.let { add((if (late) "UV peak tomorrow" else "UV index") to "%.0f".format(it) + " · " + when { it < 3 -> "low"; it < 6 -> "moderate"; it < 8 -> "high"; else -> "very high" }) }
                day?.rain?.let { add("Rain $when_" to "$it%") }
                w.aqi?.let { add("Air quality" to "$it · ${w.aqiCat}") }
                day?.takeIf { it.sunrise.isNotEmpty() && it.sunset.isNotEmpty() }?.let { add("Daylight $when_" to "${clock(it.sunrise)} – ${clock(it.sunset)}") }
            }
            cells.chunked(2).forEachIndexed { i, row ->
                if (i > 0) Spacer(Modifier.height(16.dp))
                Row { row.forEach { (k, v) -> Readout(k, v, Modifier.weight(1f)) }; if (row.size == 1) Spacer(Modifier.weight(1f)) }
            }
        }
        // the header above the page keeps the one ticking age for this data (Detail); the foot names the sources
        Text("From Open-Meteo and the National Weather Service" + (normals?.let { " · normals: ${it.meta.source}" } ?: ""), style = MaterialTheme.typography.labelSmall.copy(letterSpacing = 0.5.sp, color = Faint), modifier = Modifier.padding(horizontal = 4.dp))
    }
}

private fun clock(hhmm: String): String {
    val (h, m) = hhmm.split(":").map { it.toIntOrNull() ?: 0 }.let { (it.getOrElse(0) { 0 }) to (it.getOrElse(1) { 0 }) }
    return "${if (h % 12 == 0) 12 else h % 12}:${"%02d".format(m)} ${if (h < 12) "am" else "pm"}"
}

// temperature as a line with a soft fill, rain chance as bars, labels above and below; scrolls sideways
@Composable
private fun Hourly(hours: List<Hour>, nowTemp: Int?) {
    val p = LocalPalette.current
    val haptic = rememberHaptics()
    var sel by remember { mutableStateOf(0) }
    val at by androidx.compose.animation.core.animateFloatAsState(sel.toFloat(), androidx.compose.animation.core.spring(0.82f, androidx.compose.animation.core.Spring.StiffnessMediumLow), label = "sel")
    // the first point is "now", so it shows the same temperature as the big number above
    val temps = hours.mapIndexed { i, h -> if (i == 0 && nowTemp != null) nowTemp else h.temp ?: 0 }
    val iLo = temps.indices.minByOrNull { temps[it] } ?: 0; val iHi = temps.indices.maxByOrNull { temps[it] } ?: 0
    val lo = temps.min(); val hi = maxOf(temps.max(), lo + 1)
    val step = 52.dp
    val scroll = rememberScrollState()
    Box(Modifier.horizontalScroll(scroll).drawWithContent {
        drawContent()
        // a soft edge on whichever side has more hours, so it reads as scrollable
        val e = 28.dp.toPx(); val x0 = scroll.value.toFloat(); val x1 = x0 + (size.width - scroll.maxValue)
        if (scroll.value < scroll.maxValue) drawRect(Brush.horizontalGradient(listOf(Color.Transparent, p.s1), x1 - e, x1), Offset(x1 - e, 0f), Size(e, size.height))
        if (scroll.value > 0) drawRect(Brush.horizontalGradient(listOf(p.s1, Color.Transparent), x0, x0 + e), Offset(x0, 0f), Size(e, size.height))
    }) {
        // tap an hour, or hold and slide along the chart to scrub through them
        Canvas(Modifier.width(step * hours.size).height(150.dp)
            .semantics { contentDescription = hours.mapIndexed { i, h -> (if (i == 0) "Now" else hourName(h.time)) + " ${temps[i]}°" + ((h.rain ?: 0).takeIf { it >= 20 }?.let { ", $it% rain" } ?: "") }.joinToString("; ") }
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
                // the coldest and warmest hours are marked, so the shape of the day reads at a glance
                if ((i == iLo || i == iHi) && iLo != iHi && i != sel) { paint.textSize = 9.sp.toPx(); paint.isFakeBoldText = true; paint.color = (if (i == iLo) 0xFF7FB8FF else 0xFFF0B45A).toInt()
                    drawContext.canvas.nativeCanvas.drawText(if (i == iLo) "LOW" else "HIGH", x, y(t) - 25.dp.toPx(), paint); paint.isFakeBoldText = false }
                // midnight starts a new day: a hairline and the day's name
                if (i > 0 && h.time.substringAfter('T').startsWith("00")) {
                    drawLine(Color.White.copy(alpha = 0.10f), Offset(sx * i, top - 10.dp.toPx()), Offset(sx * i, size.height - 30.dp.toPx()), 1.dp.toPx())
                    paint.textSize = 9.5.sp.toPx(); paint.color = 0xFF9A96AA.toInt(); paint.textAlign = android.graphics.Paint.Align.LEFT
                    drawContext.canvas.nativeCanvas.drawText(runCatching { LocalDate.parse(h.time.substringBefore('T')).dayOfWeek.getDisplayName(TextStyle.SHORT, Locale.getDefault()).uppercase() }.getOrDefault(""), sx * i + 4.dp.toPx(), 10.dp.toPx(), paint)
                    paint.textAlign = android.graphics.Paint.Align.CENTER
                }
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
    // the focused hour, large, with what it means: only once the user picks an hour (now is already the big number above)
    androidx.compose.animation.AnimatedVisibility(sel != 0) { Column { Spacer(Modifier.height(12.dp))
    Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(p.accent.copy(alpha = 0.10f)).padding(horizontal = 16.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Label(if (sel == 0) "Now" else hourName(h.time) + dayOf(h.time, hours[0].time), color = p.accentSoft)
            Text(h.cond.replaceFirstChar { it.uppercase() }, style = MaterialTheme.typography.titleMedium, maxLines = 1)
            val r = h.rain ?: 0
            val d = temps[sel] - temps[0]
            Text(listOfNotNull(when { r >= 60 -> "Rain likely, $r%"; r >= 30 -> "Rain possible, $r%"; r > 0 -> "$r% chance of rain"; else -> "No rain" },
                    if (sel == 0) null else when { d < 0 -> "${-d}° colder than now"; d > 0 -> "$d° warmer than now"; else -> "same as now" }).joinToString(" · "),
                style = MaterialTheme.typography.bodyMedium.copy(fontSize = 13.sp, color = if (r >= 30) Color(0xFF9DBBFF) else Muted))
        }
        androidx.compose.animation.AnimatedContent(temps[sel], transitionSpec = { (fadeIn() + androidx.compose.animation.slideInVertically { it / 3 }) togetherWith (fadeOut() + androidx.compose.animation.slideOutVertically { -it / 3 }) }, label = "t") { t ->
            Text("${t ?: "–"}°", style = MaterialTheme.typography.displayMedium.copy(fontSize = 40.sp))
        }
    } } }
}

private fun hourLabel(t: String): String {
    val h = t.substringAfter('T').take(2).toIntOrNull() ?: return t.takeLast(5)
    return "${if (h % 12 == 0) 12 else h % 12}${if (h < 12) "a" else "p"}"
}

// one day: name, rain chance, low, a range bar placed in the week's span (Apple Weather's idea), high
@Composable
private fun DayRow(d: Day, i: Int, lo: Int, hi: Int, now: Int?, open: Boolean, unitW: String, norm: NormalDay? = null, onClick: () -> Unit) {
    val name = if (i == 0) "Today" else runCatching { LocalDate.parse(d.date).dayOfWeek.getDisplayName(TextStyle.SHORT, Locale.getDefault()) }.getOrDefault(d.date)
    val haptic = rememberHaptics()
    val p = LocalPalette.current
    val lit by androidx.compose.animation.core.animateFloatAsState(if (open) 1f else 0f, androidx.compose.animation.core.tween(260), label = "day")
    Column(Modifier.tap(kind = null, scale = 0.98f) { haptic(TICK); onClick() }.fillMaxWidth().clip(RoundedCornerShape(16.dp))
        .background(p.accent.copy(alpha = 0.10f * lit)).border((1f * lit).dp, p.accentSoft.copy(alpha = 0.35f * lit), RoundedCornerShape(16.dp)).padding(horizontal = (8 * lit).dp)) {
    Row(Modifier.fillMaxWidth().padding(vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(name, style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Medium), modifier = Modifier.width(62.dp))
        Box(Modifier.width(48.dp), contentAlignment = Alignment.CenterStart) {
            if ((d.rain ?: 0) >= 20) Column(horizontalAlignment = Alignment.CenterHorizontally) { Glyph(G.Drop, Rain, 16.dp); Text("${d.rain}%", style = MaterialTheme.typography.labelSmall.copy(color = Color(0xFF7FA6FF), fontSize = 10.5.sp)) }
            else Glyph(condGlyph(d.cond), if (condGlyph(d.cond) == G.Sun) Sun else Muted, 18.dp)
        }
        Text("${d.low ?: "–"}°", style = MaterialTheme.typography.titleMedium.copy(color = Muted, fontWeight = FontWeight.Normal), modifier = Modifier.width(40.dp))
        Canvas(Modifier.weight(1f).height(14.dp)) {
            val bh = 6.dp.toPx(); val y0 = (size.height - bh) / 2
            val span = (hi - lo).coerceAtLeast(1).toFloat()
            // the normal range for the date behind the bar (ERA5 1991-2020), so "5° below normal" shows at a glance
            if (norm?.normalLow != null && norm.normalHigh != null) {
                val na = size.width * (norm.normalLow - lo) / span; val nb = size.width * (norm.normalHigh - lo) / span
                drawRoundRect(Color.White.copy(alpha = 0.13f), Offset(na, 0f), Size((nb - na).coerceAtLeast(2f), size.height), androidx.compose.ui.geometry.CornerRadius(3.dp.toPx()))
            }
            drawRoundRect(Color.White.copy(alpha = 0.08f), Offset(0f, y0), Size(size.width, bh), androidx.compose.ui.geometry.CornerRadius(bh / 2))
            val a = size.width * ((d.low ?: lo) - lo) / span; val b = size.width * ((d.high ?: hi) - lo) / span
            drawRoundRect(Brush.horizontalGradient(listOf(Cold, Sun), a, b), Offset(a, y0), Size((b - a).coerceAtLeast(bh), bh), androidx.compose.ui.geometry.CornerRadius(bh / 2))
            if (now != null) drawCircle(Color.White, bh * 0.9f, Offset(size.width * (now - lo) / span, size.height / 2))
        }
        Text("${d.high ?: "–"}°", style = MaterialTheme.typography.titleMedium, modifier = Modifier.width(44.dp).padding(start = 10.dp))
        Glyph(G.Chev, Faint, 14.dp, Modifier.graphicsLayer { rotationZ = 90f * lit })
    }
    AnimatedVisibility(open, enter = expandVertically() + fadeIn(), exit = shrinkVertically() + fadeOut()) {
        Column(Modifier.padding(bottom = 14.dp)) {
            Text(d.cond.replaceFirstChar { it.uppercase() }, style = MaterialTheme.typography.titleMedium)
            Text("High ${d.high ?: "–"}°, low ${d.low ?: "–"}°" + ((d.rain ?: 0).let { if (it >= 20) ", $it% chance of rain" else ", dry" }) + (d.windMax?.let { ", wind up to $it $unitW" } ?: "") + ".",
                style = MaterialTheme.typography.bodyMedium.copy(fontSize = 13.5.sp))
            WxWords.normalText(norm)?.let { Text(it, style = monoStyle(11.5f, Muted)) }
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

private fun condGlyph(c: String): G { val l = c.lowercase(); return when {
    "rain" in l || "shower" in l || "drizzle" in l || "storm" in l || "snow" in l -> G.Drop
    "clear" in l || "sun" in l -> G.Sun; "wind" in l -> G.Wind; else -> G.Cloud } }

/** " · Tue" when the hour falls on a later day than the first one. */
private fun dayOf(t: String, first: String): String {
    val d = t.substringBefore('T'); if (d == first.substringBefore('T')) return ""
    return runCatching { " · " + LocalDate.parse(d).dayOfWeek.getDisplayName(TextStyle.SHORT, Locale.getDefault()) }.getOrDefault("")
}

/** The next day in one sentence: how far it cools, when it warms back up, and rain if any. */
fun outlook(w: Weather): String? {
    val hs = w.hours.take(24).filter { it.temp != null }
    if (hs.size < 4) return null
    val now = w.temp ?: hs[0].temp!!
    val lo = hs.minBy { it.temp!! }; val hi = hs.drop(hs.indexOf(lo)).maxBy { it.temp!! }
    val parts = mutableListOf<String>()
    if (lo.temp!! < now - 1) parts += "Cooling to ${lo.temp}° by ${hourName(lo.time)}"
    if (hi.temp!! > lo.temp + 3 && hs.indexOf(hi) > hs.indexOf(lo)) parts += (if (parts.isEmpty()) "Warming" else "then warming") + " to ${hi.temp}° by ${hourName(hi.time)}"
    val wet = hs.drop(1).firstOrNull { (it.rain ?: 0) >= 30 }
    val s = parts.joinToString(", ")
    return when {
        wet != null -> (if (s.isEmpty()) "" else "$s. ") + "Rain likely around ${hourName(wet.time)} (${wet.rain}%)."
        s.isEmpty() -> null
        else -> "$s."
    }
}

