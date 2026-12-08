package ai.jarvis.phone

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

// ============================== the morning briefing ==============================
// One card at the top of Home before noon: the day's weather, what's next on the calendar, two headlines and what Jarvis
// flagged while the app was closed. Built only from what the app already reads (/api/weather, /api/trip, the news tile
// and the inbox), so it never says more than the screens below it. Dismissed for the day with the ×; after noon the
// plain one-line brief comes back.

/** One line of the briefing. kind picks the icon; ask is what a tap sends to Jarvis. */
data class BriefLine(val kind: Kind, val label: String, val lines: List<String>, val ask: String) {
    enum class Kind { Weather, Calendar, News, Flagged }
}

/** The morning card runs from 5 am to noon. */
fun briefingHours(hour: Int) = hour in 5..11

/** How far back "overnight" reaches: anything that arrived in the last 12 hours. */
const val FLAG_WINDOW_MS = 12 * 3_600_000L

/** The note keys that count as something Jarvis flagged (a storm alert, a PC spike), not routine changes like "warmer now". */
fun isFlag(n: Notice) = n.key == "pcspike" || n.key == "alerts" || (n.key == "weather" && n.title == "Weather alert")

/**
 * The briefing's lines, most useful first. Each part is left out when the app has nothing real for it: no invented
 * calendar, no "nothing flagged" before the PC has answered. clock formats a time ("9:30 am"); passed in so tests are
 * independent of the phone's zone.
 */
fun dailyBriefing(
    w: Weather?, trip: TripInfo?, news: List<Story>, flags: List<Notice>, notices: List<Msg>, linked: Boolean?, now: Long,
    clock: (Long) -> String, comfortShift: Int? = null,
): List<BriefLine> = buildList {
    if (w != null) {
        val a = w.alerts.firstOrNull()
        val head = listOfNotNull(
            w.temp?.let { "$it° and ${w.cond.lowercase().ifBlank { "steady" }}" },
            w.today?.high?.let { "high $it°" },
        ).joinToString(", ").replaceFirstChar { it.uppercase() }
        val wet = w.hours.drop(1).take(12).firstOrNull { (it.rain ?: 0) >= 30 }
        val next = when {
            a != null -> a.event + (a.ends.takeIf { it.isNotBlank() }?.let { " until ${untilText(it)}" } ?: "")
            wet != null -> "Rain likely around ${hourName(wet.time)} (${wet.rain}%)"
            w.hours.size > 1 -> "No rain expected"
            else -> null
        }
        // Jarvis's comfort estimate ("hoodie weather by 6 pm"), tuned to the person's shift (Comfort.kt)
        val feel = comfortShift?.let { Comfort.forecast(w, it)?.headline }
        if (head.isNotBlank() || next != null) add(BriefLine(BriefLine.Kind.Weather, "Weather", listOfNotNull(head.ifBlank { null }, next, feel), "How does the weather look today?"))
    }
    // the calendar: the PC's next event with a place (/api/trip commute), and a planned drive that leaves today
    val cal = buildList {
        trip?.commute?.takeIf { (it.start ?: 0L) > now }?.let { c ->
            add("${c.where.ifBlank { "Next event" }} at ${clock(c.start!!)}")
            c.leaveAt?.takeIf { it > now }?.let { add("Leave by ${clock(it)}" + (if (c.delayMin > 0) " · ${c.delayMin} min of traffic" else "") + (c.travelMin?.let { m -> " · $m min drive" } ?: "")) }
        }
        trip?.plan?.takeIf { (it.leaveAt ?: 0L) > now && it.leaveAt!! - now < 18 * 3_600_000L }?.let { p -> add("Trip to ${p.dest}, leave by ${clock(p.leaveAt!!)}") }
    }
    if (cal.isNotEmpty()) add(BriefLine(BriefLine.Kind.Calendar, "Calendar", cal.take(3), "What's on my calendar today?"))
    if (news.isNotEmpty()) add(BriefLine(BriefLine.Kind.News, "Headlines", news.take(2).map { it.title }, "Give me the top headlines"))
    // flagged: storm alerts and PC spikes from the notes, and anything Jarvis sent to the phone, from the last 12 hours
    val flagged = (flags.filter { isFlag(it) && now - it.at < FLAG_WINDOW_MS }.map { it.at to "${it.title}: ${it.detail}".trimEnd(':', ' ') } +
        notices.filter { it.notice && !it.mine && now - it.at < FLAG_WINDOW_MS }.map { it.at to plain(it.text).lineSequence().firstOrNull { l -> l.isNotBlank() }.orEmpty().trim() })
        .filter { it.second.isNotBlank() }.sortedByDescending { it.first }
    when {
        flagged.isNotEmpty() -> add(BriefLine(BriefLine.Kind.Flagged, "Flagged overnight · ${flagged.size}", flagged.take(3).map { (at, s) -> "${clock(at)} · $s" }, "What did you flag overnight?"))
        linked == true -> add(BriefLine(BriefLine.Kind.Flagged, "Flagged overnight", listOf("Nothing. A quiet night."), "Anything I should know about from last night?"))
    }
}

/** The day the briefing was put away ("2026-12-08"), kept on the phone so it stays away until tomorrow. */
private const val DISMISS_KEY = "briefingDismissed"
private fun today() = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date())

/**
 * Home's morning card. Shows before noon until put away for the day, and any time the briefing shortcut or tile asks for it
 * (WidgetNav.briefing); returns false (and draws nothing) otherwise, so the caller can show the one-line brief instead.
 */
@Composable
fun MorningBriefing(state: AppState, now: Long, open: (String) -> Unit, ask: (String) -> Unit): Boolean {
    val ctx = LocalContext.current
    val prefs = remember { ctx.getSharedPreferences("jarvis", android.content.Context.MODE_PRIVATE) }
    val day = today()
    var hidden by remember(day) { mutableStateOf(prefs.getString(DISMISS_KEY, null) == day) }
    val hour = java.util.Calendar.getInstance().apply { timeInMillis = now }.get(java.util.Calendar.HOUR_OF_DAY)
    val asked = WidgetNav.briefing
    if ((!briefingHours(hour) || hidden) && !asked) return false
    val fmt = remember { SimpleDateFormat("h:mm a", Locale.getDefault()) }
    val lines = dailyBriefing(state.weather, state.trip, state.tiles["news"]?.text?.let(::stories).orEmpty(), state.notes, state.chat, state.linked,
        now, { fmt.format(Date(it)).lowercase() }, comfortShift = state.comfortShift)
    var going by remember(day) { mutableStateOf(false) }
    AnimatedVisibility(!going, exit = shrinkVertically() + fadeOut()) {
        BriefingCard(lines, state.weather, if (briefingHours(hour)) "MORNING BRIEFING" else "TODAY'S BRIEFING", onLine = { l -> if (l.kind == BriefLine.Kind.Weather) open("weather") else ask(l.ask) },
            onDismiss = { going = true; if (briefingHours(hour)) prefs.edit().putString(DISMISS_KEY, day).apply() })
    }
    // once the card has folded away, the one-line brief takes its place on the next frame
    // (opened from the shortcut or tile after noon, putting it away just closes it; before noon it stays away for the day)
    if (going) androidx.compose.runtime.LaunchedEffect(Unit) { kotlinx.coroutines.delay(420); if (briefingHours(hour)) hidden = true; WidgetNav.briefing = false; going = false }
    return true
}

// the card: the BriefCard look (accent wash, a slow light sweep) with a row per part of the day
@Composable
private fun BriefingCard(lines: List<BriefLine>, w: Weather?, title: String, onLine: (BriefLine) -> Unit, onDismiss: () -> Unit) {
    val p = LocalPalette.current
    val motion = rememberMotionOn()
    val t = rememberInfiniteTransition(label = "brief-sweep")
    val sw by t.animateFloat(-1f, 1f, infiniteRepeatable(androidx.compose.animation.core.keyframes { durationMillis = 7000; -1f at 0; 1f at 2400; 1f at 7000 }, initialStartOffset = androidx.compose.animation.core.StartOffset(900)), label = "sw")
    val shape = RoundedCornerShape(18.dp)
    val born = remember { System.currentTimeMillis() }
    Column(Modifier.fillMaxWidth().padding(top = 14.dp).clip(shape)
        .background(Brush.linearGradient(listOf(lerp(p.s1, p.accent, 0.14f), p.s1), Offset(0f, 0f), Offset(900f, 700f)))
        .border(1.dp, p.accent.copy(alpha = 0.3f), shape)
        .drawWithContent {
            drawContent()
            if (motion) { val cx = size.width * (0.5f + sw); drawRect(Brush.linearGradient(listOf(Color.Transparent, p.accent.copy(alpha = 0.14f), Color.Transparent), Offset(cx - size.width * 0.25f, 0f), Offset(cx + size.width * 0.25f, size.height * 0.3f))) }
        }
        .padding(start = 16.dp, end = 6.dp, top = 6.dp, bottom = 8.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text(title, Modifier.weight(1f), style = monoStyle(11f, p.accent, track = 0.12f))
            // put away for today: a 48 dp target around a small ×
            Box(Modifier.size(48.dp).tap(scale = 0.85f, onClick = onDismiss).semantics { contentDescription = "Put the briefing away for today"; role = Role.Button }, contentAlignment = Alignment.Center) {
                Glyph(G.X, p.mut, 16.dp)
            }
        }
        if (lines.isEmpty()) {
            Text("Getting this morning's picture from your PC…", Modifier.padding(end = 10.dp, bottom = 8.dp), style = TextStyle(fontSize = 15.sp, color = p.mut))
            return@Column
        }
        lines.forEachIndexed { i, l ->
            if (i > 0) Box(Modifier.padding(end = 10.dp).fillMaxWidth().height(1.dp).background(p.line))
            Row(Modifier.rise(i + 1, born).fillMaxWidth().tap(scale = 0.98f) { onLine(l) }.padding(top = 10.dp, bottom = 10.dp, end = 10.dp)
                .semantics { contentDescription = "${l.label}: ${l.lines.joinToString(". ")}. " + if (l.kind == BriefLine.Kind.Weather) "Open the forecast" else "Ask Jarvis"; role = Role.Button },
                verticalAlignment = Alignment.Top) {
                Box(Modifier.size(28.dp), contentAlignment = Alignment.Center) {
                    when (l.kind) {
                        BriefLine.Kind.Weather -> if (w != null) WxIcon(skyOf(w.cond), w.isDay, 26.dp, animate = motion) else Glyph(G.Sun, Sun, 18.dp)
                        BriefLine.Kind.Calendar -> Glyph(G.Clock, p.accent, 18.dp)
                        BriefLine.Kind.News -> Glyph(G.News, p.accent, 18.dp)
                        BriefLine.Kind.Flagged -> { val calm = l.lines.firstOrNull()?.startsWith("Nothing") == true; Glyph(if (calm) G.Check else G.Alert, if (calm) Good else Warn, 18.dp) }
                    }
                }
                Spacer(Modifier.width(12.dp))
                Column(Modifier.weight(1f)) {
                    Text(l.label.uppercase(), style = monoStyle(10.5f, lerp(p.mut, p.accent, 0.5f), track = 0.08f), maxLines = 1)
                    l.lines.forEachIndexed { k, s ->
                        Text(s, Modifier.padding(top = if (k == 0) 3.dp else 2.dp), style = TextStyle(fontSize = if (k == 0) 15.sp else 13.5.sp, lineHeight = if (k == 0) 20.sp else 18.sp, color = if (k == 0) p.ink else p.mut),
                            maxLines = 2, overflow = TextOverflow.Ellipsis)
                    }
                }
            }
        }
    }
}
