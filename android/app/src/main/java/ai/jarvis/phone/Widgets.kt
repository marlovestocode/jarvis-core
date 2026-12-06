package ai.jarvis.phone

import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.ColorFilter
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.Image
import androidx.glance.ImageProvider
import androidx.glance.LocalSize
import androidx.glance.action.ActionParameters
import androidx.glance.action.actionParametersOf
import androidx.glance.action.actionStartActivity
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.LinearProgressIndicator
import androidx.glance.appwidget.SizeMode
import androidx.glance.appwidget.action.ActionCallback
import androidx.glance.appwidget.action.actionRunCallback
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.provideContent
import androidx.glance.appwidget.updateAll
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.size
import androidx.glance.layout.width
import androidx.glance.text.FontFamily
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import androidx.glance.unit.ColorProvider

// The home-screen widgets (owner OK 2026-12-06; design preview artifact UqHKsGbKsWXWuiAH5idhCY). They read the app's look from its
// settings (Jarvis Disc gold, or the chosen accent) and their data from WidgetFeed: weather, alerts, PC health and headlines only.
// Tapping opens the app (still behind its fingerprint lock); the refresh mark reads the PC again.

/** The app's look, from the same settings the app saves (State.saveLook). */
data class WidgetLook(val accent: Color, val soft: Color, val disc: Boolean) {
    val bg get() = if (disc) R.drawable.widget_bg_disc else R.drawable.widget_bg
    companion object {
        fun of(ctx: Context): WidgetLook {
            val p = ctx.getSharedPreferences("jarvis", Context.MODE_PRIVATE)
            if (p.getBoolean("disc", false)) return WidgetLook(DiscGold, DiscSoft, true)
            val hue = p.getFloat("hue", 268f)
            return WidgetLook(Color.hsl(hue, 0.92f, 0.70f), Color.hsl(hue, 0.9f, 0.86f), false)
        }
    }
}

private fun cp(c: Color) = ColorProvider(c)
private fun ts(size: TextUnit, color: Color = Ink, weight: FontWeight = FontWeight.Normal, mono: Boolean = false) =
    TextStyle(color = cp(color), fontSize = size, fontWeight = weight, fontFamily = if (mono) FontFamily.Monospace else null)

class RefreshWidgets : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        WidgetFeed.get(context, force = true)
        updateAllWidgets(context)
    }
}

suspend fun updateAllWidgets(ctx: Context) {
    WeatherWidget().updateAll(ctx); AlertWidget().updateAll(ctx); PcWidget().updateAll(ctx)
    NewsWidget().updateAll(ctx); AskWidget().updateAll(ctx); GlanceWidget().updateAll(ctx)
    GroceryWidget().updateAll(ctx); LeaveWidget().updateAll(ctx)
}

private val openApp = actionStartActivity<MainActivity>()
private fun openTab(tab: String) = actionStartActivity<MainActivity>(actionParametersOf(ActionParameters.Key<String>("jarvis.open") to tab))

/** The card every widget sits on: solid, rounded, hairline edge. */
@Composable
private fun Card(look: WidgetLook, alert: Boolean = false, tab: String? = null, content: @Composable () -> Unit) {
    Box(
        GlanceModifier.fillMaxSize().cornerRadius(22.dp).background(ImageProvider(if (alert) R.drawable.widget_bg_alert else look.bg))
            .clickable(tab?.let { openTab(it) } ?: openApp).padding(horizontal = 14.dp, vertical = 12.dp),
    ) { content() }
}

/** "J  WEATHER · HOME ............ 7:40 ↻" */
@Composable
private fun Label(look: WidgetLook, text: String, right: String = "", refresh: Boolean = true) {
    Row(GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Image(ImageProvider(R.drawable.ic_mono), "Jarvis", GlanceModifier.size(16.dp), colorFilter = ColorFilter.tint(cp(look.accent)))
        Spacer(GlanceModifier.width(5.dp))
        Text(text.uppercase(), style = ts(9.5.sp, Muted, FontWeight.Medium, mono = true), maxLines = 1, modifier = GlanceModifier.defaultWeight())
        if (right.isNotEmpty()) Text(right, style = ts(10.sp, Muted, mono = true), maxLines = 1)
        if (refresh) Text("  ↻", style = ts(12.sp, look.accent), modifier = GlanceModifier.clickable(actionRunCallback<RefreshWidgets>()))
    }
}

@Composable
private fun Empty(look: WidgetLook, what: String) {
    Card(look) {
        Column {
            Label(look, what)
            Spacer(GlanceModifier.height(8.dp))
            Text("Open Jarvis once to link this widget, and keep the PC on Tailscale.", style = ts(13.sp, Muted), maxLines = 3)
        }
    }
}

private fun stamp(f: WidgetFeed.Feed) = (if (f.fresh) "" else "as of ") + WidgetFeed.clock(f.at).lowercase().replace(" ", "")

// ---------- weather: small = readout, medium = + what changed, large = + hourly strip ----------

private val SMALL = DpSize(110.dp, 110.dp)
private val WIDE = DpSize(250.dp, 110.dp)
private val TALL = DpSize(250.dp, 200.dp)
private val STRIP = DpSize(250.dp, 50.dp)

class WeatherWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Responsive(setOf(SMALL, WIDE, TALL))
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val f = WidgetFeed.get(context); val look = WidgetLook.of(context)
        provideContent { if (f?.temp == null) Empty(look, "Weather") else WeatherBody(look, f) }
    }
}

@Composable
private fun WeatherBody(look: WidgetLook, f: WidgetFeed.Feed) {
    val s = LocalSize.current
    Card(look, tab = "weather") {
        Column(GlanceModifier.fillMaxSize()) {
            Label(look, if (s.width < 200.dp) "Weather" else "Weather · ${f.place.ifBlank { "home" }}", if (s.width < 200.dp) "" else stamp(f))
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("${f.temp}°", style = ts(if (s.width < 200.dp) 38.sp else 44.sp, Ink, FontWeight.Normal))
                if (s.width >= 200.dp) Column(GlanceModifier.padding(start = 10.dp)) {
                    Text(f.cond, style = ts(14.sp), maxLines = 1)
                    Text(listOfNotNull(f.high?.let { "H $it°" }, f.low?.let { "L $it°" }, f.wind?.let { "wind $it mph" }).joinToString("  "), style = ts(11.sp, Muted, mono = true), maxLines = 1)
                }
            }
            if (s.width < 200.dp) Text(f.cond, style = ts(12.sp, Muted), maxLines = 2)
            else Text(f.insight(), style = ts(12.5.sp, look.soft), maxLines = 2)
            if (s.height >= 190.dp && f.hours.isNotEmpty()) {
                Spacer(GlanceModifier.defaultWeight())
                HourStrip(look, f.hours)
            }
        }
    }
}

@Composable
private fun HourStrip(look: WidgetLook, hours: List<WidgetFeed.Hour>) {
    Row(GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.Bottom) {
        hours.take(8).forEach { h ->
            Column(GlanceModifier.defaultWeight(), horizontalAlignment = Alignment.CenterHorizontally) {
                Text(h.label, style = ts(10.sp, Muted, mono = true))
                Text(h.temp?.let { "$it°" } ?: "–", style = ts(12.sp, Ink, FontWeight.Medium))
                Box(GlanceModifier.height(22.dp), contentAlignment = Alignment.BottomCenter) {
                    Box(GlanceModifier.width(6.dp).height(((h.rain ?: 0) * 0.22f).coerceAtLeast(2f).dp).cornerRadius(3.dp).background(cp(look.accent.copy(alpha = if ((h.rain ?: 0) > 0) 0.9f else 0.25f)))) {}
                }
            }
        }
    }
}

// ---------- storm alert: a strip, red while the NWS has one for home ----------

class AlertWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Responsive(setOf(STRIP, WIDE))
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val f = WidgetFeed.get(context); val look = WidgetLook.of(context)
        provideContent { if (f == null) Empty(look, "Alerts") else AlertBody(look, f) }
    }
}

@Composable
private fun AlertBody(look: WidgetLook, f: WidgetFeed.Feed) {
    val a = f.alerts.firstOrNull()
    Card(look, alert = a != null, tab = "weather") {
        Row(GlanceModifier.fillMaxSize(), verticalAlignment = Alignment.CenterVertically) {
            Box(GlanceModifier.size(10.dp).cornerRadius(5.dp).background(cp(if (a != null) Warn else Good))) {}
            Spacer(GlanceModifier.width(10.dp))
            Column(GlanceModifier.defaultWeight()) {
                Text(a?.first ?: "No alerts at home", style = ts(14.sp, Ink, FontWeight.Medium), maxLines = 1)
                val more = if (f.alerts.size > 1) " · +${f.alerts.size - 1} more" else ""
                Text(if (a != null) (a.second.takeIf { it.isNotBlank() }?.let { "Until ${WidgetFeed.clockOf(it) ?: it}" } ?: "In effect") + more else "Checked ${stamp(f)}", style = ts(11.5.sp, Muted), maxLines = 1)
            }
            Text("↻", style = ts(13.sp, look.accent), modifier = GlanceModifier.clickable(actionRunCallback<RefreshWidgets>()))
        }
    }
}

// ---------- PC health: up dot, CPU and GPU bars, RAM ----------

class PcWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Responsive(setOf(SMALL, WIDE))
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val f = WidgetFeed.get(context); val look = WidgetLook.of(context)
        provideContent { if (f == null) Empty(look, "PC") else PcBody(look, f) }
    }
}

private fun heat(t: Int?) = when { t == null -> Muted; t >= 85 -> Warn; t >= 75 -> Sun; else -> Good }

@Composable
private fun PcBody(look: WidgetLook, f: WidgetFeed.Feed) {
    val up = f.fresh && f.pcUp
    Card(look, tab = "pc") {
        Column(GlanceModifier.fillMaxSize()) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(GlanceModifier.size(8.dp).cornerRadius(4.dp).background(cp(if (up) Good else Warn))) {}
                Spacer(GlanceModifier.width(6.dp))
                Text(if (up) "PC" else "PC AWAY", style = ts(9.5.sp, Muted, FontWeight.Medium, mono = true), modifier = GlanceModifier.defaultWeight())
                Text("↻", style = ts(12.sp, look.accent), modifier = GlanceModifier.clickable(actionRunCallback<RefreshWidgets>()))
            }
            val pc = f.pc
            if (pc == null || (pc.cpuLoad == null && pc.gpuLoad == null)) {
                Spacer(GlanceModifier.height(8.dp))
                Text(if (up) "Jarvis is up. Sysmon has no numbers yet." else "Jarvis isn't answering. Last seen ${WidgetFeed.clock(f.at)}.", style = ts(12.5.sp, Muted), maxLines = 3)
            } else {
                Meter(look, "CPU", pc.cpuLoad, pc.cpuTemp)
                Meter(look, "GPU", pc.gpuLoad, pc.gpuTemp)
                Spacer(GlanceModifier.defaultWeight())
                Text(listOfNotNull(pc.ram?.let { "RAM $it%" }, if (up) null else "as of ${WidgetFeed.clock(f.at)}").joinToString(" · "), style = ts(11.sp, Muted), maxLines = 1)
            }
        }
    }
}

@Composable
private fun Meter(look: WidgetLook, name: String, load: Int?, temp: Int?) {
    Column(GlanceModifier.fillMaxWidth().padding(top = 6.dp)) {
        Row(GlanceModifier.fillMaxWidth()) {
            Text(name, style = ts(12.sp, Ink, mono = true), modifier = GlanceModifier.defaultWeight())
            Text(listOfNotNull(load?.let { "$it%" }, temp?.let { "$it°C" }).joinToString("  "), style = ts(12.sp, heat(temp), mono = true))
        }
        LinearProgressIndicator(((load ?: 0) / 100f).coerceIn(0f, 1f), GlanceModifier.fillMaxWidth().height(5.dp).padding(top = 3.dp), color = cp(look.accent), backgroundColor = cp(Color(0x14FFFFFF)))
    }
}

// ---------- news: list with section and "new" marks; small = the top story ----------

class NewsWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Responsive(setOf(SMALL, WIDE, TALL, DpSize(250.dp, 300.dp)))
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val f = WidgetFeed.get(context); val look = WidgetLook.of(context)
        provideContent {
            when {
                f == null -> Empty(look, "News")
                f.stories.isEmpty() -> Card(look, tab = "news") { Column { Label(look, "News", stamp(f)); Spacer(GlanceModifier.height(8.dp)); Text("No headlines from the PC yet.", style = ts(13.sp, Muted), maxLines = 2) } }
                else -> NewsBody(look, f)
            }
        }
    }
}

@Composable
private fun NewsBody(look: WidgetLook, f: WidgetFeed.Feed) {
    val s = LocalSize.current
    Card(look, tab = "news") {
        Column(GlanceModifier.fillMaxSize()) {
            Label(look, if (s.width < 200.dp) "News" else "News · ${f.section}", if (f.newCount > 0) "${f.newCount} new" else stamp(f))
            if (s.width < 200.dp || s.height < 150.dp) {
                val top = f.stories.first()
                Spacer(GlanceModifier.height(6.dp))
                Text(top.title, style = ts(14.sp, Ink, FontWeight.Medium), maxLines = if (s.width < 200.dp) 4 else 2)
                Text(listOf(top.source, top.age).filter { it.isNotBlank() }.joinToString(" · "), style = ts(11.sp, Muted), maxLines = 1)
            } else {
                val n = ((s.height.value - 40) / 46).toInt().coerceIn(2, 8)
                f.stories.take(n).forEach { st ->
                    Column(GlanceModifier.fillMaxWidth().padding(top = 6.dp)) {
                        Text((if (st.new) "● " else "") + st.title, style = ts(13.sp, if (st.new) look.soft else Ink), maxLines = 2)
                        Text(listOf(st.source, st.age).filter { it.isNotBlank() }.joinToString(" · "), style = ts(10.5.sp, Muted), maxLines = 1)
                    }
                }
            }
        }
    }
}

// ---------- Ask Jarvis: the mark, a prompt, and the mic ----------

class AskWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Responsive(setOf(DpSize(60.dp, 60.dp), STRIP))
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val look = WidgetLook.of(context)
        provideContent { AskBody(look) }
    }
}

@Composable
private fun AskBody(look: WidgetLook) {
    val s = LocalSize.current
    Box(GlanceModifier.fillMaxSize().cornerRadius(999.dp).background(ImageProvider(look.bg)).clickable(openTab("chat")).padding(6.dp), contentAlignment = Alignment.Center) {
        if (s.width < 120.dp) Image(ImageProvider(R.drawable.ic_mono), "Ask Jarvis", GlanceModifier.size(44.dp), colorFilter = ColorFilter.tint(cp(look.accent)))
        else Row(GlanceModifier.fillMaxSize(), verticalAlignment = Alignment.CenterVertically) {
            Image(ImageProvider(R.drawable.ic_mono), "Jarvis", GlanceModifier.size(40.dp), colorFilter = ColorFilter.tint(cp(look.accent)))
            Column(GlanceModifier.defaultWeight().padding(start = 8.dp)) {
                Text("Ask Jarvis", style = ts(14.sp, Ink, FontWeight.Medium))
                Text("Tap to type · mic to talk", style = ts(11.sp, Muted), maxLines = 1)
            }
            Box(GlanceModifier.size(40.dp).cornerRadius(20.dp).background(cp(look.accent)).clickable(openTab("voice")), contentAlignment = Alignment.Center) {
                Image(ImageProvider(R.drawable.widget_mic), "Talk to Jarvis", GlanceModifier.size(20.dp), colorFilter = ColorFilter.tint(cp(Color(0xFF120D06))))
            }
        }
    }
}

// ---------- Jarvis glance: one big card with weather, alert, PC and the top story ----------

class GlanceWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Responsive(setOf(TALL, DpSize(250.dp, 300.dp)))
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val f = WidgetFeed.get(context); val look = WidgetLook.of(context)
        provideContent { if (f == null) Empty(look, "Jarvis") else AllBody(look, f) }
    }
}

@Composable
private fun AllBody(look: WidgetLook, f: WidgetFeed.Feed) {
    val s = LocalSize.current
    Card(look) {
        Column(GlanceModifier.fillMaxSize()) {
            Label(look, "Jarvis", stamp(f))
            Row(verticalAlignment = Alignment.CenterVertically, modifier = GlanceModifier.clickable(openTab("weather"))) {
                Text(f.temp?.let { "$it°" } ?: "–", style = ts(40.sp))
                Column(GlanceModifier.padding(start = 10.dp)) {
                    Text(f.cond, style = ts(14.sp), maxLines = 1)
                    Text(f.insight(), style = ts(12.sp, look.soft), maxLines = 2)
                }
            }
            f.alerts.firstOrNull()?.let { a ->
                Row(GlanceModifier.padding(top = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                    Box(GlanceModifier.size(8.dp).cornerRadius(4.dp).background(cp(Warn))) {}
                    Text("  ${a.first}", style = ts(12.5.sp, Warn, FontWeight.Medium), maxLines = 1)
                }
            }
            f.stories.firstOrNull()?.let { st ->
                Column(GlanceModifier.padding(top = 8.dp).clickable(openTab("news"))) {
                    Text("TOP STORY", style = ts(9.5.sp, Muted, FontWeight.Medium, mono = true))
                    Text(st.title, style = ts(13.sp), maxLines = 2)
                }
            }
            if (s.height >= 280.dp && f.hours.isNotEmpty()) { Spacer(GlanceModifier.height(8.dp)); HourStrip(look, f.hours) }
            Spacer(GlanceModifier.defaultWeight())
            Row(GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Box(GlanceModifier.size(8.dp).cornerRadius(4.dp).background(cp(if (f.fresh && f.pcUp) Good else Warn))) {}
                val pc = f.pc
                Text("  " + if (f.fresh && f.pcUp) listOfNotNull("PC", pc?.cpuTemp?.let { "CPU $it°" }, pc?.gpuTemp?.let { "GPU $it°" }).joinToString(" · ") else "PC away",
                    style = ts(11.sp, Muted, mono = true), modifier = GlanceModifier.defaultWeight().clickable(openTab("pc")))
                Text("Ask ›", style = ts(12.sp, look.accent, FontWeight.Medium), modifier = GlanceModifier.clickable(openTab("chat")))
            }
        }
    }
}

// ---------- personal: grocery list and leave-by, from the snapshot saved while the app was unlocked (WidgetSnapshot) ----------

@Composable
private fun Sealed(look: WidgetLook, what: String, tab: String) {
    Card(look, tab = tab) {
        Column {
            Label(look, what, refresh = false)
            Spacer(GlanceModifier.height(8.dp))
            Text("Open Jarvis to show this. It hides itself 12 hours after you last unlocked.", style = ts(12.5.sp, Muted), maxLines = 3)
        }
    }
}

private fun snapStamp(at: Long) = "as of " + WidgetFeed.clock(at).lowercase().replace(" ", "")
private fun money(v: Double) = "$" + (if (v >= 100) String.format(java.util.Locale.US, "%.0f", v) else String.format(java.util.Locale.US, "%.2f", v))

class GroceryWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Responsive(setOf(SMALL, WIDE, TALL))
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val s = WidgetSnapshot.load(context); val look = WidgetLook.of(context)
        provideContent { val g = s?.grocery; if (s == null || g == null) Sealed(look, "Grocery", "do") else GroceryBody(look, g, s.at) }
    }
}

@Composable
private fun GroceryBody(look: WidgetLook, g: WidgetSnapshot.Grocery, at: Long) {
    val s = LocalSize.current
    Card(look, tab = "do") {
        Column(GlanceModifier.fillMaxSize()) {
            Label(look, g.list, g.total?.let { money(it) } ?: "", refresh = false)
            if (g.count == 0) { Spacer(GlanceModifier.height(8.dp)); Text("Nothing on the list.", style = ts(13.sp, Muted)) }
            else {
                val rows = ((s.height.value - 52) / 19).toInt().coerceIn(2, 12)
                val shown = g.items.take(if (g.items.size > rows) rows - 1 else rows)
                Spacer(GlanceModifier.height(4.dp))
                if (s.width >= 200.dp && shown.size > 3) {
                    val half = (shown.size + 1) / 2
                    Row(GlanceModifier.fillMaxWidth()) {
                        Column(GlanceModifier.defaultWeight()) { shown.take(half).forEach { Text("· $it", style = ts(13.sp), maxLines = 1) } }
                        Column(GlanceModifier.defaultWeight()) { shown.drop(half).forEach { Text("· $it", style = ts(13.sp), maxLines = 1) } }
                    }
                } else shown.forEach { Text("· $it", style = ts(13.sp), maxLines = 1) }
                if (g.count > shown.size) Text("+${g.count - shown.size} more", style = ts(12.sp, Muted))
            }
            Spacer(GlanceModifier.defaultWeight())
            Text(snapStamp(at), style = ts(10.sp, Muted, mono = true))
        }
    }
}

class LeaveWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Responsive(setOf(STRIP, WIDE))
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val s = WidgetSnapshot.load(context); val look = WidgetLook.of(context)
        provideContent {
            val l = s?.leave
            when {
                s == null -> Sealed(look, "Leave by", "do")
                l == null || l.leaveAt < System.currentTimeMillis() -> Card(look, tab = "do") { Column { Label(look, "Leave by", snapStamp(s.at), refresh = false); Text("Nothing planned.", style = ts(13.sp, Muted)) } }
                else -> LeaveBody(look, l, s.at)
            }
        }
    }
}

@Composable
private fun LeaveBody(look: WidgetLook, l: WidgetSnapshot.Leave, at: Long) {
    val s = LocalSize.current
    Card(look, tab = "do") {
        Column(GlanceModifier.fillMaxSize()) {
            if (s.height >= 100.dp) Label(look, if (l.trip) "Trip" else "Next", snapStamp(at), refresh = false)
            Text("Leave by ${WidgetFeed.clock(l.leaveAt)}", style = ts(16.sp, Ink, FontWeight.Medium), maxLines = 1)
            Text(listOfNotNull(l.where.takeIf { it.isNotBlank() }?.let { "for $it" }, l.travelMin?.let { "$it min drive" }, if (l.delayMin > 0) "+${l.delayMin} min traffic" else null).joinToString(" · "), style = ts(11.5.sp, Muted), maxLines = 1)
        }
    }
}

class GroceryWidgetReceiver : GlanceAppWidgetReceiver() { override val glanceAppWidget: GlanceAppWidget = GroceryWidget() }
class LeaveWidgetReceiver : GlanceAppWidgetReceiver() { override val glanceAppWidget: GlanceAppWidget = LeaveWidget() }
class WeatherWidgetReceiver : GlanceAppWidgetReceiver() { override val glanceAppWidget: GlanceAppWidget = WeatherWidget() }
class AlertWidgetReceiver : GlanceAppWidgetReceiver() { override val glanceAppWidget: GlanceAppWidget = AlertWidget() }
class PcWidgetReceiver : GlanceAppWidgetReceiver() { override val glanceAppWidget: GlanceAppWidget = PcWidget() }
class NewsWidgetReceiver : GlanceAppWidgetReceiver() { override val glanceAppWidget: GlanceAppWidget = NewsWidget() }
class AskWidgetReceiver : GlanceAppWidgetReceiver() { override val glanceAppWidget: GlanceAppWidget = AskWidget() }
class GlanceWidgetReceiver : GlanceAppWidgetReceiver() { override val glanceAppWidget: GlanceAppWidget = GlanceWidget() }
