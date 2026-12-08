package ai.jarvis.phone

import android.content.Context
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

// ============================== Home that adapts to the moment ==============================
// Home picks one of four views from what the phone already knows (the hour, the next leave-by, whether the PC is live and
// busy, whether you're at your saved Home place), and only reorders and adds to the same screen, so nothing goes missing:
//   Morning      5-10 am, or before noon with a leave-by in the next 3 h: the drive card leads the hero.
//   At your desk PC live and busy, and you're not away from Home: the PC panel moves above the weather.
//   Winding down 9 pm-5 am: a "tomorrow" card leads, lists come before headlines, and headlines fold away.
//   Daytime      anything else: Home as it was.
// The tag next to the greeting names the view; tapping it pins another one until the automatic choice next changes.

enum class Moment(val key: String, val label: String, val glyph: G) {
    Morning("morning", "Morning", G.Sun), Desk("desk", "At your desk", G.Cpu), Day("day", "Daytime", G.Home), WindDown("night", "Winding down", G.Moon);
    companion object { fun of(k: String?) = entries.firstOrNull { it.key == k } }
}

/** What the choice reads. atHome is null when no Home place is saved (so "away" is never assumed). */
data class MomentSignals(val hour: Int, val now: Long, val leaveAt: Long?, val pcLive: Boolean, val pcActive: Boolean, val atHome: Boolean?, val resident: Boolean)

/** One line of the drive or wind-down cards. open: a WidgetNav place or "weather"; else the row asks Jarvis. */
/** sky: a condition for the weather icon on weather rows. */
data class MomentLine(val kind: Kind, val label: String, val text: String, val sub: String = "", val ask: String, val open: String? = null, val sky: String = "") {
    enum class Kind { Leave, Traffic, Rain, Tonight, Tomorrow, First, Reminders, Pc }
}

object Moments {
    /** Average CPU over the last few readings that counts as "someone is using it". An idle Windows desktop sits well under this. */
    const val ACTIVE_CPU = 12
    const val LEAVE_AHEAD_MS = 3 * 3_600_000L
    const val LEAVE_GRACE_MS = 10 * 60_000L

    fun pick(s: MomentSignals): Moment {
        val leaving = s.leaveAt != null && s.leaveAt - s.now in -LEAVE_GRACE_MS..LEAVE_AHEAD_MS
        return when {
            s.hour >= 21 || s.hour < 5 -> Moment.WindDown
            s.hour < 10 || (s.hour < 12 && leaving) -> Moment.Morning
            !s.resident && s.pcLive && s.pcActive && s.atHome != false -> Moment.Desk
            else -> Moment.Day
        }
    }

    /** Busy enough to say you're at it: the last four CPU readings average past ACTIVE_CPU, or one is over its limit. */
    fun active(cpu: List<Int>, hot: Boolean): Boolean = hot || cpu.takeLast(4).let { it.size >= 2 && it.average() >= ACTIVE_CPU }

    /** A pin is "moment@auto": it holds only while the automatic choice is still the one it was made over. */
    fun pinned(pin: String?, auto: Moment): Moment? {
        val m = Moment.of(pin?.substringBefore('@')) ?: return null
        return m.takeIf { pin?.substringAfter('@', "") == auto.key }
    }
    fun pin(m: Moment, auto: Moment) = "${m.key}@${auto.key}"

    /** Home's blocks in order for a view. Same blocks every time, only the order moves. */
    enum class Block { Weather, PcAlerts, News, Lists }
    fun situation(m: Moment) = if (m == Moment.Desk) listOf(Block.PcAlerts, Block.Weather) else listOf(Block.Weather, Block.PcAlerts)
    fun feeds(m: Moment) = if (m == Moment.WindDown) listOf(Block.Lists, Block.News) else listOf(Block.News, Block.Lists)

    /** The two quick questions that lead the quick actions: (glyph, words). */
    fun quick(m: Moment, resident: Boolean): List<Pair<G, String>> = when (m) {
        Moment.Morning -> listOf(G.Car to "How's my drive looking?", G.Spark to "How does my day look?")
        Moment.Desk -> if (resident) quick(Moment.Day, true) else listOf(G.Cpu to "What's my PC busy with?", G.Spark to "How does my day look?")
        Moment.WindDown -> listOf(G.Moon to "What's on tomorrow?", G.Drop to "Will it rain tomorrow?")
        Moment.Day -> listOf(G.Spark to "How does my day look?", G.Drop to "Will it rain this week?")
    }

    /**
     * The morning drive card: leave-by, the drive and its traffic, and rain in the hour you leave. Null with no leave-by in the
     * next three hours. hourKey turns a time into the forecast's "2026-12-08T08" so the rain hour matches in any zone.
     */
    fun drive(leave: WidgetSnapshot.Leave?, w: Weather?, now: Long, clock: (Long) -> String, hourKey: (Long) -> String): List<MomentLine>? {
        val l = leave?.takeIf { it.leaveAt - now in -LEAVE_GRACE_MS..LEAVE_AHEAD_MS } ?: return null
        val ask = "How's my drive" + (l.where.takeIf { it.isNotBlank() }?.let { " to $it" } ?: "") + " looking?"
        return buildList {
            add(MomentLine(MomentLine.Kind.Leave, if (l.trip) "Trip" else "Leave by", "Leave by ${clock(l.leaveAt)}" + (l.where.takeIf { it.isNotBlank() }?.let { " for $it" } ?: ""),
                l.travelMin?.let { "$it min drive" }.orEmpty(), ask, "do"))
            if (l.delayMin >= 5) add(MomentLine(MomentLine.Kind.Traffic, "Traffic", "+${l.delayMin} min on the way", "Already counted in the leave-by time", "Is there a faster way?", "do"))
            val key = hourKey(l.leaveAt)
            w?.hours?.firstOrNull { it.time.startsWith(key) }?.takeIf { (it.rain ?: 0) >= 30 }?.let { h ->
                add(MomentLine(MomentLine.Kind.Rain, "When you leave", "${h.rain}% chance of rain", listOfNotNull(h.temp?.let { "$it°" }, h.cond.lowercase().ifBlank { null }).joinToString(", "),
                    "Will it be raining when I leave?", "weather", h.cond.ifBlank { "rain" }))
            }
        }
    }

    /**
     * The wind-down card, most useful first: tonight, tomorrow's weather, the first thing on tomorrow, reminders waiting for
     * when you head out, and a PC still working hard. Each part only from what the app has; empty when it has nothing.
     */
    fun windDown(
        w: Weather?, trip: TripInfo?, leaveReminders: List<String>, pcHot: List<Pair<String, Int>>, now: Long, hour: Int, clock: (Long) -> String,
    ): List<MomentLine> = buildList {
        if (w != null) {
            tonightLow(w, hour)?.let { low ->
                val cold = w.hours.take(12).filter { it.temp == low }.firstOrNull()
                val wet = w.hours.take(10).firstOrNull { (it.rain ?: 0) >= 30 }
                add(MomentLine(MomentLine.Kind.Tonight, "Tonight", "Down to $low°" + (cold?.let { " by ${hourName(it.time)}" } ?: ""),
                    wet?.let { "Rain likely around ${hourName(it.time)} (${it.rain}%)" } ?: "Dry overnight", "How cold will it get tonight?", "weather", cold?.cond ?: w.cond))
            }
            // after midnight "tomorrow" is the day that has already started
            val d = w.days.getOrNull(if (hour < 5) 0 else 1)
            if (d != null && (d.high != null || d.cond.isNotBlank())) add(MomentLine(MomentLine.Kind.Tomorrow, if (hour < 5) "Later today" else "Tomorrow",
                listOfNotNull(d.high?.let { "High $it°" }, d.cond.lowercase().ifBlank { null }).joinToString(", ").replaceFirstChar { it.uppercase() },
                if ((d.rain ?: 0) >= 30) "${d.rain}% chance of rain" else "No rain expected", "What's the weather tomorrow?", "weather", d.cond))
        }
        val c = trip?.commute?.takeIf { (it.start ?: 0L) > now && it.start!! - now < 18 * 3_600_000L }
        val p = trip?.plan?.takeIf { (it.leaveAt ?: 0L) > now && it.leaveAt!! - now < 18 * 3_600_000L }
        when {
            c != null -> add(MomentLine(MomentLine.Kind.First, "First thing", "${c.where.ifBlank { "Next event" }} at ${clock(c.start!!)}",
                listOfNotNull(c.leaveAt?.let { "Leave by ${clock(it)}" }, c.travelMin?.let { "$it min drive" }).joinToString(" · "), "What's on tomorrow?", "do"))
            p != null -> add(MomentLine(MomentLine.Kind.First, "First thing", "Trip to ${p.dest}", "Leave by ${clock(p.leaveAt!!)}", "How's my trip looking?", "do"))
        }
        if (leaveReminders.isNotEmpty()) add(MomentLine(MomentLine.Kind.Reminders, "When you head out", leaveReminders.first(),
            if (leaveReminders.size > 1) "and ${leaveReminders.size - 1} more" else "", "What are my reminders?", "reminders"))
        if (pcHot.isNotEmpty()) add(MomentLine(MomentLine.Kind.Pc, "Your PC", "Still working hard: " + pcHot.joinToString(" and ") { "${it.first} ${it.second}%" },
            "", "What's my PC busy with?", "pc"))
    }

    /** The next leave-by from the live trip, else the commute, else the unlock snapshot (same order as the place card). */
    fun nextLeave(trip: TripInfo?, snap: WidgetSnapshot.Leave?, now: Long): WidgetSnapshot.Leave? {
        val c = trip?.commute; val tp = trip?.plan
        return when {
            tp?.leaveAt != null && tp.leaveAt > now - LEAVE_GRACE_MS -> WidgetSnapshot.Leave(tp.dest, tp.leaveAt, tp.travelMin, tp.delayMin, true)
            c?.leaveAt != null && c.leaveAt > now - LEAVE_GRACE_MS -> WidgetSnapshot.Leave(c.where, c.leaveAt, c.travelMin, c.delayMin, false)
            else -> snap
        }
    }
}

// ---------- reading the moment on Home ----------
private const val PIN_KEY = "homeMomentPin"

/** The view Home shows now, and the automatic one (so the tag can offer to go back to it). */
data class MomentNow(val shown: Moment, val auto: Moment, val signals: MomentSignals, val leave: WidgetSnapshot.Leave?, val pin: (Moment?) -> Unit)

@Composable
fun rememberMoment(state: AppState, now: Long): MomentNow {
    val ctx = LocalContext.current
    val prefs = remember { ctx.getSharedPreferences("jarvis", Context.MODE_PRIVATE) }
    val v = Places.version
    // at Home: only answered when a Home place is saved; read once a minute, not every second
    val minute = now / 60_000
    val atHome = remember(v, minute) { val all = Places.all(ctx); if (all.none { it.kind == PlaceKind.Home }) null else Places.here(ctx)?.first?.kind == PlaceKind.Home }
    val snap = remember(v, minute / 5) { runCatching { WidgetSnapshot.load(ctx)?.leave }.getOrNull() }
    val leave = Moments.nextLeave(state.trip, snap, now)
    val pc = pcNow(state, now)
    val hour = java.util.Calendar.getInstance().apply { timeInMillis = now }.get(java.util.Calendar.HOUR_OF_DAY)
    val s = MomentSignals(hour, now, leave?.leaveAt, pc.live, Moments.active(state.pcHistory.mapNotNull { it.cpu }, pc.hot.isNotEmpty()), atHome, state.resident)
    val auto = Moments.pick(s)
    var pin by remember { mutableStateOf(prefs.getString(PIN_KEY, null)) }
    val shown = Moments.pinned(pin, auto) ?: auto
    return MomentNow(shown, auto, s, leave) { m ->
        pin = m?.let { Moments.pin(it, auto) }
        prefs.edit().apply { if (pin == null) remove(PIN_KEY) else putString(PIN_KEY, pin) }.apply()
    }
}

// ---------- the tag beside the greeting: names the view, and lets you pick another ----------
@Composable
fun MomentTag(m: MomentNow) {
    val p = LocalPalette.current
    var open by remember { mutableStateOf(false) }
    val pinned = m.shown != m.auto
    Box {
        Row(Modifier.defaultMinSize(minHeight = 48.dp).tap(scale = 0.94f) { open = true }
            .semantics { contentDescription = "Home view: ${m.shown.label}" + (if (pinned) ", picked by you" else ", picked for this time of day") + ". Change"; role = Role.Button },
            verticalAlignment = Alignment.CenterVertically) {
            Row(Modifier.height(28.dp).clip(RoundedCornerShape(50)).background(p.accent.copy(alpha = 0.10f)).border(1.dp, p.accent.copy(alpha = 0.32f), RoundedCornerShape(50))
                .padding(horizontal = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                Glyph(m.shown.glyph, p.accent, 14.dp)
                Spacer(Modifier.width(6.dp))
                Text(m.shown.label + if (pinned) " · pinned" else "", style = monoStyle(11.5f, p.ink), maxLines = 1)
            }
        }
        DropdownMenu(open, { open = false }, offset = DpOffset(0.dp, 2.dp), shape = RoundedCornerShape(16.dp), containerColor = p.s3.copy(alpha = 0.97f),
            border = androidx.compose.foundation.BorderStroke(1.dp, p.line2), modifier = Modifier.widthIn(min = 220.dp)) {
            Text("HOME VIEW", Modifier.padding(start = 14.dp, top = 6.dp, bottom = 4.dp), style = monoStyle(10.5f, p.mut, track = 0.12f))
            Moment.entries.forEach { e ->
                val on = e == m.shown
                DropdownMenuItem(text = { Text(e.label + if (e == m.auto) " (now)" else "", style = TextStyle(fontSize = 14.sp, color = p.ink, fontWeight = if (on) FontWeight.SemiBold else FontWeight.Normal)) },
                    leadingIcon = { Glyph(e.glyph, if (on) p.accent else p.mut, 18.dp) }, trailingIcon = { if (on) Glyph(G.Check, p.accent, 16.dp) },
                    onClick = { open = false; m.pin(if (e == m.auto) null else e) },
                    modifier = Modifier.heightIn(min = 44.dp).semantics { role = Role.RadioButton }, contentPadding = PaddingValues(horizontal = 12.dp))
            }
            Text("Home changes on its own with the time and where you are. A pick holds until then.", Modifier.padding(start = 14.dp, end = 14.dp, top = 4.dp, bottom = 8.dp).widthIn(max = 240.dp),
                style = TextStyle(fontSize = 12.5.sp, lineHeight = 16.sp, color = p.mut))
        }
    }
}

// ---------- the drive and wind-down cards (the place card's look: accent wash, a row per line) ----------
@Composable
fun MomentCard(title: String, glyph: G, lines: List<MomentLine>, countdownTo: Long? = null, now: Long, open: (String) -> Unit, ask: (String) -> Unit) {
    if (lines.isEmpty()) return
    val p = LocalPalette.current
    val motion = rememberMotionOn()
    val shape = RoundedCornerShape(18.dp)
    Column(Modifier.fillMaxWidth().padding(top = 14.dp).clip(shape)
        .background(Brush.linearGradient(listOf(lerp(p.s1, p.accent, 0.12f), p.s1), Offset(0f, 0f), Offset(900f, 700f)))
        .border(1.dp, p.accent.copy(alpha = 0.28f), shape)
        .padding(start = 16.dp, end = 16.dp, top = 14.dp, bottom = 6.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Glyph(glyph, p.accent, 16.dp)
            Spacer(Modifier.width(8.dp))
            Text(title.uppercase(), Modifier.weight(1f), style = monoStyle(11f, p.accent, track = 0.12f), maxLines = 1, overflow = TextOverflow.Ellipsis)
            countdownTo?.let { at ->
                val min = ((at - now) / 60_000).toInt()
                Text(when { min > 0 -> "in ${ContextCards.elapsed(min * 60_000L)}"; min == 0 -> "now"; else -> "${-min} min late" }, style = monoStyle(12f, if (min <= 10) Sun else p.ink, FontWeight.Medium), maxLines = 1)
            }
        }
        lines.forEachIndexed { i, l ->
            if (i > 0) Box(Modifier.fillMaxWidth().height(1.dp).background(p.line))
            Row(Modifier.fillMaxWidth().tap(scale = 0.98f) { when (val o = l.open) { "weather", "pc" -> open(o); null -> ask(l.ask); else -> WidgetNav.pending = o } }
                .padding(top = 10.dp, bottom = 10.dp)
                .semantics(mergeDescendants = true) { contentDescription = "${l.label}: ${l.text}. ${l.sub}"; role = Role.Button }, verticalAlignment = Alignment.Top) {
                Box(Modifier.size(28.dp), contentAlignment = Alignment.Center) {
                    when (l.kind) {
                        MomentLine.Kind.Rain, MomentLine.Kind.Tomorrow, MomentLine.Kind.Tonight -> WxIcon(skyOf(l.sky), l.kind != MomentLine.Kind.Tonight, 26.dp, animate = motion)
                        MomentLine.Kind.Leave -> Glyph(G.Car, p.accent, 18.dp)
                        MomentLine.Kind.Traffic -> Glyph(G.Clock, Sun, 18.dp)
                        MomentLine.Kind.First -> Glyph(G.Clock, p.accent, 18.dp)
                        MomentLine.Kind.Reminders -> Glyph(G.Bell, p.accent, 18.dp)
                        MomentLine.Kind.Pc -> Glyph(G.Cpu, Warn, 18.dp)
                    }
                }
                Spacer(Modifier.width(12.dp))
                Column(Modifier.weight(1f)) {
                    Text(l.label.uppercase(), style = monoStyle(10.5f, lerp(p.mut, p.accent, 0.5f), track = 0.08f), maxLines = 1)
                    Text(l.text, Modifier.padding(top = 3.dp), style = TextStyle(fontSize = 15.sp, lineHeight = 20.sp, color = p.ink), maxLines = 2, overflow = TextOverflow.Ellipsis)
                    if (l.sub.isNotBlank()) Text(l.sub, Modifier.padding(top = 2.dp), style = TextStyle(fontSize = 13.5.sp, lineHeight = 18.sp, color = p.mut), maxLines = 2)
                }
                Glyph(G.Chev, p.fnt, 16.dp, Modifier.padding(top = 6.dp))
            }
        }
    }
}

/** Winding down: headlines fold to one line that says they'll keep; a tap brings them back for tonight. */
@Composable
fun FoldedNews(count: Int, onShow: () -> Unit) {
    val p = LocalPalette.current
    Row(Modifier.fillMaxWidth().defaultMinSize(minHeight = 56.dp).clip(RoundedCornerShape(16.dp)).background(p.s1).border(1.dp, p.line, RoundedCornerShape(16.dp))
        .tap(scale = 0.98f, onClick = onShow).padding(horizontal = 14.dp).semantics { contentDescription = "Headlines are folded away for the night. Show them"; role = Role.Button },
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Glyph(G.News, p.mut, 16.dp)
        Text("Headlines can wait for morning" + if (count > 0) " · $count new" else "", Modifier.weight(1f), style = TextStyle(fontSize = 14.sp, color = p.mut), maxLines = 1, overflow = TextOverflow.Ellipsis)
        Text("Show", style = monoStyle(12f, p.accent, FontWeight.Medium))
    }
}
