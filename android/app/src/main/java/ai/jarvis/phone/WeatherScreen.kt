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
    // a change's answer stays on the card a few seconds
    androidx.compose.runtime.LaunchedEffect(state.alertNote) { if (state.alertNote != null) { kotlinx.coroutines.delay(5000); state.alertNote = null } }
    WeatherPage(state.weather, state.weatherDetail, state.detailLoading, state.detailFailed || state.linked == false, rememberNow(), allowed,
        radar = { RadarCard(state) },
        askNotifications = { ask.launch(android.Manifest.permission.POST_NOTIFICATIONS) },
        alertPending = state.alertPending, alertNote = state.alertNote,
        // owner only: a resident's phone gets no alertsOn from the PC, and never the switches
        onAlert = if (state.resident) null else state::setAlert,
        comfortShift = state.comfortShift, onComfort = state::saveComfort)
}

/** The page itself, from plain data (the previews and fixture checks call this). offline: the PC did not answer this time. */
@Composable
fun WeatherPage(w: Weather?, d: WeatherDetail?, loading: Boolean, offline: Boolean, now: Long, notificationsAllowed: Boolean = true,
                radar: (@Composable () -> Unit)? = null, askNotifications: () -> Unit = {},
                alertPending: String? = null, alertNote: String? = null, onAlert: ((String, Boolean) -> Unit)? = null,
                comfortShift: Int = 0, onComfort: ((Int) -> Unit)? = null) {
    if (w == null && d == null) {
        if (offline) Text("Your PC is offline, and there is no saved weather yet.", style = MaterialTheme.typography.bodyMedium)
        else Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
            // the page's own shape while the first forecast comes: now, then the cards
            Panel("WX", "Now", Modifier.fillMaxWidth(), status = "Loading", statusColor = Sun) { SkelReading("the weather") }
            WxSkeleton("Next 6 hours"); WxSkeleton("How good is this forecast?")
        }
        return
    }
    Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
        if (offline) Text("Your PC is offline. Showing the last known weather.", Modifier.padding(horizontal = 4.dp), style = monoStyle(12f, Sun))
        if (w != null) WeatherTop(w, now)
        // the detail: as it arrives, skeletons until then; any block may be missing, and then its card is not there
        if (d == null && loading) { WxSkeleton("Next 6 hours"); WxSkeleton("How good is this forecast?") }
        d?.threat?.let { ThreatLine(it, now) }
        d?.rain?.let { RainCard(it, now) }
        // what the next hours will feel like, in clothes: Jarvis's own estimate from the hourly forecast (Comfort.kt)
        if (w != null) ComfortCard(w, comfortShift, now, onComfort)
        // the live radar, right under the rain timing: the two answer the same question
        radar?.invoke()
        d?.outlook?.let { OutlookCard(it, now) }
        if (w != null) WeatherMiddle(w, d?.normal, now)
        if (d != null) {
            QualityCard(d.confidence, d.trackRecord, d.changes, now, w?.unitT ?: "°F", w?.unitW ?: "mph")
            OfficialCard(d.official, d.discussion, now)
            d.sky?.let { SkyCard(it, now) }
            d.alertsOn?.let { SmartAlertsCard(it, notificationsAllowed, askNotifications, alertPending, alertNote, if (offline) null else onAlert) }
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
            Spacer(Modifier.height(8.dp))
            WxIcon(skyOf(w.cond), w.isDay, 64.dp, animate = rememberMotionOn())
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
            // the first point is "now", so it shows the same temperature as the big number above
            val haptic = rememberHaptics()
            TempRainChart(w.hours.mapIndexed { i, h -> if (i == 0 && w.temp != null) w.temp else h.temp }, w.hours.map { it.rain },
                w.hours.mapIndexed { i, h -> if (i == 0) "Now" else hourLabel(h.time) }, Modifier.fillMaxWidth().height(170.dp), onPick = { haptic(TICK) }, animate = rememberMotionOn())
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
            if ((d.rain ?: 0) >= 20) Column(horizontalAlignment = Alignment.CenterHorizontally) { WxIcon(skyOf(d.cond).let { k -> if (k in setOf(Sky.Rain, Sky.Drizzle, Sky.Storm, Sky.Snow)) k else Sky.Rain }, true, 18.dp, animate = rememberMotionOn()); Text("${d.rain}%", style = MaterialTheme.typography.labelSmall.copy(color = Color(0xFF7FA6FF), fontSize = 10.5.sp)) }
            else WxIcon(skyOf(d.cond), true, 22.dp, animate = rememberMotionOn())
        }
        Text("${d.low ?: "–"}°", style = MaterialTheme.typography.titleMedium.copy(color = Muted, fontWeight = FontWeight.Normal), modifier = Modifier.width(40.dp))
        // the day's range on the week's scale, with the normal range for the date (ERA5 1991-2020) as a band behind it
        DayRange(d.low ?: lo, d.high ?: hi, lo, hi, Modifier.weight(1f).height(16.dp), now = now, normalLow = norm?.normalLow, normalHigh = norm?.normalHigh, animate = rememberMotionOn())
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

