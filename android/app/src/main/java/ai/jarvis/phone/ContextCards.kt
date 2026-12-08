package ai.jarvis.phone

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import androidx.compose.animation.AnimatedVisibility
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
import androidx.compose.runtime.LaunchedEffect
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
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import org.json.JSONObject

// ============================== context cards ==============================
// When the phone is at one of your places (Places.kt), Home shows a card for that place: the grocery list at the store, the
// drive home at work, the PC and tonight at home, how long you've been at the gym, plus any note you left for the place.
// Built only from what the app already has (the lists, /api/weather, the PC tile, the trip), so it never says more than
// the screens do. With location allowed all the time, arriving somewhere with "heads-up" on also posts a quiet notification.

/** What a card can draw from. grocery and leave come from the live session, or the unlock snapshot when the app is closed. */
data class HereInputs(
    val grocery: WidgetSnapshot.Grocery? = null,
    /** "68°, clear" */
    val wxNow: String? = null,
    /** nextChange(): "rain likely around 5 PM" */
    val wxNext: String? = null,
    /** "CPU 12% · RAM 40%" */
    val pc: String? = null,
    val leave: WidgetSnapshot.Leave? = null,
    val now: Long, val since: Long, val hour: Int,
)

data class HereLine(val kind: Kind, val label: String, val text: String, val sub: String = "") {
    enum class Kind { Note, List, Weather, Pc, Leave, Time }
}

/** open: a WidgetNav place for the main button. ask: what the Ask button sends to Jarvis. */
data class HereCard(val title: String, val lines: List<HereLine>, val open: String, val openLabel: String, val ask: String)

object ContextCards {
    /** "12 min", "1 h 5 min" */
    fun elapsed(ms: Long): String {
        val m = (ms / 60_000).coerceAtLeast(0)
        return if (m < 60) "$m min" else "${m / 60} h" + if (m % 60 > 0) " ${m % 60} min" else ""
    }

    /** "milk, eggs, bread and 4 more" */
    fun preview(items: List<String>, count: Int, show: Int = 4): String {
        val head = items.take(show)
        val more = count - head.size
        return head.joinToString(", ") + if (more > 0) " and $more more" else ""
    }

    private fun weather(label: String, inp: HereInputs) = inp.wxNow?.let { HereLine(HereLine.Kind.Weather, label, it, inp.wxNext?.replaceFirstChar { c -> c.uppercase() }.orEmpty()) }

    /** A leave-by time in the next three hours. */
    private fun leave(label: String, inp: HereInputs, clock: (Long) -> String) = inp.leave?.takeIf { it.leaveAt - inp.now in -10 * 60_000L..3 * 3_600_000L }?.let { l ->
        HereLine(HereLine.Kind.Leave, label, "Leave by ${clock(l.leaveAt)}" + (l.where.takeIf { it.isNotBlank() }?.let { " for $it" } ?: ""),
            listOfNotNull(l.travelMin?.let { "$it min drive" }, l.delayMin.takeIf { it >= 5 }?.let { "+$it min traffic" }).joinToString(" · "))
    }

    fun build(place: Place, inp: HereInputs, clock: (Long) -> String): HereCard {
        val note = place.note.trim().takeIf { it.isNotEmpty() }?.let { HereLine(HereLine.Kind.Note, "Your note", it) }
        val here = inp.now - inp.since
        return when (place.kind) {
            PlaceKind.Store -> {
                val g = inp.grocery
                val list = when {
                    g == null -> HereLine(HereLine.Kind.List, "Grocery list", "Open your list to see it here")
                    g.count == 0 || g.items.isEmpty() -> HereLine(HereLine.Kind.List, g.list, "Nothing on it right now")
                    else -> HereLine(HereLine.Kind.List, "${g.count} on ${g.list}", preview(g.items, g.count), g.total?.let { "About $" + String.format(java.util.Locale.US, "%.2f", it) }.orEmpty())
                }
                HereCard("At ${place.name}", listOfNotNull(note, list), g?.let { "list:${it.list}" } ?: "do", "Open list", "What do I usually buy that's not on my list?")
            }
            PlaceKind.Home -> HereCard(if (here < 2 * 3_600_000L) "Welcome home" else "Home",
                listOfNotNull(note, leave("Heading out", inp, clock), weather(if (inp.hour >= 17 || inp.hour < 5) "Tonight" else "Outside", inp),
                    inp.pc?.let { HereLine(HereLine.Kind.Pc, "Your PC", it) }),
                if (inp.pc != null) "pc" else "weather", if (inp.pc != null) "PC health" else "Forecast", "Anything I should know now that I'm home?")
            PlaceKind.Work -> {
                val l = leave("Drive", inp, clock)
                HereCard("At ${place.name}", listOfNotNull(note, l, weather("Heading home", inp)), if (l != null) "do" else "weather", if (l != null) "Drive" else "Forecast", "How's my drive home looking?")
            }
            PlaceKind.Gym -> HereCard("At the gym", listOfNotNull(note, HereLine(HereLine.Kind.Time, "Here for", elapsed(here), "Since ${clock(inp.since)}"), weather("When you leave", inp)),
                "weather", "Forecast", "Give me a quick workout for today")
            PlaceKind.Other -> HereCard("At ${place.name}", listOfNotNull(note, weather("Outside", inp)), "weather", "Forecast", "Anything I should know around here?")
        }
    }
}

// ---------- the quiet heads-up on arrival ----------
object ContextNotify : PlaceListener {
    private const val CHANNEL = "here"
    private const val ID = 4120

    override fun onPlace(ctx: Context, place: Place, entered: Boolean) {
        val nm = ctx.getSystemService(NotificationManager::class.java)
        if (!entered) { nm.cancel(ID); return }   // leaving takes it away
        if (!place.notify || !LeaveAlarm.allowed(ctx) || Bell.isMuted(ctx, "place:${place.id}")) return
        val snap = runCatching { WidgetSnapshot.load(ctx) }.getOrNull()
        val w = ctx.getSharedPreferences("jarvis", Context.MODE_PRIVATE).getString("weather", null)?.let { runCatching { Weather.parse(JSONObject(it)) }.getOrNull() }
        val now = System.currentTimeMillis()
        val card = ContextCards.build(place, HereInputs(snap?.grocery, w?.let { "${it.temp ?: "–"}°, ${it.cond}" }, w?.let(::nextChange), null, snap?.leave,
            now, now, java.util.Calendar.getInstance().get(java.util.Calendar.HOUR_OF_DAY))) { WidgetFeed.clock(it) }
        // only a heads-up with something in it: your note or the list. Weather alone isn't worth one, and leave-by, traffic
        // and rain are the nudges' own notifications (claude/phone-nudges), so they stay on the in-app card only.
        val worth = card.lines.filter { it.kind == HereLine.Kind.Note || it.kind == HereLine.Kind.List }
        if (worth.isEmpty()) return
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "Where you are", NotificationManager.IMPORTANCE_LOW).apply {
            description = "A card for the place you just arrived at, like your list at the store"
        })
        val open = PendingIntent.getActivity(ctx, 42, Intent(ctx, MainActivity::class.java).putExtra(WidgetNav.OPEN, card.open).putExtra(WidgetNav.TOKEN, WidgetNav.token(ctx))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        fun base() = Notification.Builder(ctx, CHANNEL).setSmallIcon(R.drawable.ic_mono).setCategory(Notification.CATEGORY_REMINDER)
            .setShowWhen(true).setContentIntent(open).setAutoCancel(true)
        // the lock screen's public version names neither the place nor the list
        val public = base().setContentTitle("Jarvis").setContentText("A card for where you are").build()
        val first = worth.first()
        val b = base().setContentTitle(card.title).setContentText(first.text)
            .setStyle(Notification.BigTextStyle().bigText(worth.joinToString("\n") { "${it.label}: ${it.text}" + (it.sub.takeIf { s -> s.isNotBlank() }?.let { s -> " ($s)" } ?: "") }))
            .setVisibility(Notification.VISIBILITY_PRIVATE).setPublicVersion(public).setTimeoutAfter(3 * 3_600_000L)
        val sent = Sent("place:${place.id}:$now", BellSource.Place, card.title, worth.joinToString(" · ") { "${it.label}: ${it.text}" }, now, card.open,
            "place:${place.id}", "Arrival cards at ${place.name}", ID)
        nm.notify(ID, Bell.actions(ctx, b, sent).build())
        Bell.record(ctx, sent)
    }
}

// ---------- the card on Home ----------
private fun hereKey(p: Place, since: Long) = "${p.id}@$since"

/** Home's card for where you are. Draws nothing when no place is saved, you're at none of them, or you put it away for this visit. */
@Composable
fun HereCardView(state: AppState, now: Long, ask: (String) -> Unit) {
    val ctx = LocalContext.current
    val v = Places.version
    val places = remember(v) { Places.all(ctx) }
    if (places.isEmpty()) return
    // while Home is open, check where the phone is every two minutes (the background watch covers the rest)
    LaunchedEffect(places.isNotEmpty()) { while (true) { PlaceWatch.fixNow(ctx)?.let { Places.feed(ctx, it) }; delay(120_000) } }
    val (place, since) = remember(v) { Places.here(ctx) } ?: return
    val prefs = remember { ctx.getSharedPreferences("jarvis.places", Context.MODE_PRIVATE) }
    var hidden by remember(place.id, since) { mutableStateOf(prefs.getString("hidden", null) == hereKey(place, since)) }
    if (hidden) return
    // at the store, read the list now if it isn't loaded yet
    val gName = WidgetSnapshot.groceryList(state.lists.map { it.name })
    LaunchedEffect(place.id, gName) { if (place.kind == PlaceKind.Store && gName != null && state.listItems[gName] == null) state.openList(gName) }
    val snap = remember(v, place.id) { runCatching { WidgetSnapshot.load(ctx) }.getOrNull() }
    val grocery = gName?.let { n -> state.listItems[n]?.let { WidgetSnapshot.Grocery(n, it, it.size, state.priced[n]?.total?.takeIf { t -> t > 0 }) } } ?: snap?.grocery
    val c = state.trip?.commute; val tp = state.trip?.plan
    val leave = when {
        tp?.leaveAt != null && tp.leaveAt > now -> WidgetSnapshot.Leave(tp.dest, tp.leaveAt, tp.travelMin, tp.delayMin, true)
        c?.leaveAt != null && c.leaveAt > now -> WidgetSnapshot.Leave(c.where, c.leaveAt, c.travelMin, c.delayMin, false)
        else -> snap?.leave
    }
    val w = state.weather
    val pc = if (state.resident) null else pcNow(state, now).takeIf { it.m.isNotEmpty() && it.live }?.m?.take(2)?.joinToString(" · ") { (k, n) -> "$k $n%" }
    val hour = java.util.Calendar.getInstance().apply { timeInMillis = now }.get(java.util.Calendar.HOUR_OF_DAY)
    val card = ContextCards.build(place, HereInputs(grocery, w?.let { "${it.temp ?: "–"}°, ${it.cond}" }, w?.let(::nextChange), pc, leave, now, since, hour)) { WidgetFeed.clock(it) }
    var going by remember(place.id, since) { mutableStateOf(false) }
    AnimatedVisibility(!going, exit = shrinkVertically() + fadeOut()) {
        HereCardBody(place, card, w,
            onOpen = { WidgetNav.pending = card.open },
            onAsk = { ask(card.ask) },
            onDismiss = { going = true; prefs.edit().putString("hidden", hereKey(place, since)).apply() })
    }
    if (going) LaunchedEffect(Unit) { delay(420); hidden = true }
}

fun placeGlyph(k: PlaceKind) = when (k) { PlaceKind.Home -> G.Home; PlaceKind.Work -> G.Clock; PlaceKind.Gym -> G.Ops; PlaceKind.Store -> G.Cart; PlaceKind.Other -> G.Pin }

@Composable
private fun HereCardBody(place: Place, card: HereCard, w: Weather?, onOpen: () -> Unit, onAsk: () -> Unit, onDismiss: () -> Unit) {
    val p = LocalPalette.current
    val motion = rememberMotionOn()
    val shape = RoundedCornerShape(18.dp)
    Column(Modifier.fillMaxWidth().padding(top = 14.dp).clip(shape)
        .background(Brush.linearGradient(listOf(lerp(p.s1, p.accent, 0.10f), p.s1), Offset(0f, 0f), Offset(900f, 700f)))
        .border(1.dp, p.accent.copy(alpha = 0.26f), shape)
        .padding(start = 16.dp, end = 6.dp, top = 6.dp, bottom = 12.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Glyph(placeGlyph(place.kind), p.accent, 16.dp)
            Spacer(Modifier.width(8.dp))
            Text("HERE · ${card.title.uppercase()}", Modifier.weight(1f), style = monoStyle(11f, p.accent, track = 0.12f), maxLines = 1, overflow = TextOverflow.Ellipsis)
            Box(Modifier.size(48.dp).tap(scale = 0.85f, onClick = onDismiss).semantics { contentDescription = "Put this card away until you're here next time"; role = Role.Button }, contentAlignment = Alignment.Center) {
                Glyph(G.X, p.mut, 16.dp)
            }
        }
        card.lines.forEachIndexed { i, l ->
            if (i > 0) Box(Modifier.padding(end = 10.dp).fillMaxWidth().height(1.dp).background(p.line))
            Row(Modifier.fillMaxWidth().padding(top = 10.dp, bottom = 10.dp, end = 10.dp).semantics(mergeDescendants = true) { }, verticalAlignment = Alignment.Top) {
                Box(Modifier.size(28.dp), contentAlignment = Alignment.Center) {
                    when (l.kind) {
                        HereLine.Kind.Weather -> if (w != null) WxIcon(skyOf(w.cond), w.isDay, 26.dp, animate = motion) else Glyph(G.Sun, Sun, 18.dp)
                        HereLine.Kind.Note -> Glyph(G.Pin, Sun, 18.dp)
                        HereLine.Kind.List -> Glyph(G.Cart, p.accent, 18.dp)
                        HereLine.Kind.Pc -> Glyph(G.Cpu, p.accent, 18.dp)
                        HereLine.Kind.Leave -> Glyph(G.Car, p.accent, 18.dp)
                        HereLine.Kind.Time -> Glyph(G.Clock, p.accent, 18.dp)
                    }
                }
                Spacer(Modifier.width(12.dp))
                Column(Modifier.weight(1f)) {
                    Text(l.label.uppercase(), style = monoStyle(10.5f, lerp(p.mut, p.accent, 0.5f), track = 0.08f), maxLines = 1)
                    Text(l.text, Modifier.padding(top = 3.dp), style = TextStyle(fontSize = 15.sp, lineHeight = 20.sp, color = p.ink), maxLines = 3, overflow = TextOverflow.Ellipsis)
                    if (l.sub.isNotBlank()) Text(l.sub, Modifier.padding(top = 2.dp), style = TextStyle(fontSize = 13.5.sp, lineHeight = 18.sp, color = p.mut), maxLines = 2)
                }
            }
        }
        Row(Modifier.fillMaxWidth().padding(top = 4.dp, end = 10.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Btn(card.openLabel, BtnKind.S, Modifier.weight(1f), glyph = G.Chev, onClick = onOpen)
            Btn("Ask Jarvis", BtnKind.G, Modifier.weight(1f), glyph = G.Spark, onClick = onAsk)
        }
    }
}
