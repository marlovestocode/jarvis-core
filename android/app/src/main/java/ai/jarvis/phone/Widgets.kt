package ai.jarvis.phone

import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.ColorFilter
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.Image
import androidx.glance.ImageProvider
import androidx.glance.LocalContext
import androidx.glance.LocalSize
import androidx.glance.action.ActionParameters
import androidx.glance.action.actionParametersOf
import androidx.glance.action.actionStartActivity
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetReceiver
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
import androidx.glance.layout.ContentScale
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

// The home-screen widgets (owner OK 2026-12-06; v2 design artifact F221nc9n33rXsfVqAx4kQj). Each one leads with a sentence that says
// what matters (WidgetWords), then the numbers behind it, laid out for its real size (SizeMode.Exact). Weather, alerts, PC and news
// come from the widget key's read (WidgetFeed); grocery and leave-by from the snapshot saved while the app was unlocked
// (WidgetSnapshot). They take the app's look (Jarvis Disc gold, or the chosen accent). Tapping opens the app, still behind its lock.

/** The app's look, from the same settings the app saves (State.saveLook). */
data class WidgetLook(val accent: Color, val soft: Color, val disc: Boolean) {
    val bg get() = if (disc) R.drawable.widget_bg_disc else R.drawable.widget_bg
    val chip get() = if (disc) Color(0xFF221A10) else Color(0xFF1C1926)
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

private val SectionKey = ActionParameters.Key<String>("section")
/** A news section chip: that section shows in place. */
class NewsSection : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        context.getSharedPreferences("jarvis.widget", Context.MODE_PRIVATE).edit().putString("newsSection", parameters[SectionKey] ?: "").apply()
        NewsWidget().updateAll(context)
    }
}

suspend fun updateAllWidgets(ctx: Context) {
    WeatherWidget().updateAll(ctx); AlertWidget().updateAll(ctx); PcWidget().updateAll(ctx)
    NewsWidget().updateAll(ctx); AskWidget().updateAll(ctx); GlanceWidget().updateAll(ctx)
    GroceryWidget().updateAll(ctx); LeaveWidget().updateAll(ctx)
    QuickAddWidget().updateAll(ctx); TalkWidget().updateAll(ctx); ReceiptWidget().updateAll(ctx)
    ActionsWidget().updateAll(ctx); TripWidget().updateAll(ctx); StockWidget().updateAll(ctx)
}

private val openApp = actionStartActivity<MainActivity>()
/** Opens the app at a place (WidgetNav): "weather", "news:Tech", "list+:Groceries", "voice"... with this install's token. */
@Composable
private fun openTab(tab: String) = actionStartActivity<MainActivity>(actionParametersOf(
    ActionParameters.Key<String>(WidgetNav.OPEN) to tab, ActionParameters.Key<String>(WidgetNav.TOKEN) to WidgetNav.token(LocalContext.current)))

/** The card every widget sits on: solid, rounded, hairline edge; [art] (the weather's sky) fills it behind the content. */
@Composable
private fun Card(look: WidgetLook, alert: Boolean = false, tab: String? = null, art: android.graphics.Bitmap? = null, content: @Composable () -> Unit) {
    val base = GlanceModifier.fillMaxSize().cornerRadius(22.dp).background(ImageProvider(if (alert) R.drawable.widget_bg_alert else look.bg))
        .clickable(tab?.let { openTab(it) } ?: openApp)
    if (art == null) Box(base.padding(horizontal = 14.dp, vertical = 12.dp)) { content() }
    else Box(base) {
        Image(ImageProvider(art), null, GlanceModifier.fillMaxSize(), contentScale = ContentScale.Crop)
        Box(GlanceModifier.fillMaxSize().padding(horizontal = 14.dp, vertical = 12.dp)) { content() }
    }
}

/** A weather icon (WxIcons, a still frame) for a kind of sky. */
@Composable
private fun Wx(sky: Sky, day: Boolean, size: Dp) {
    val d = density(LocalContext.current)
    Image(ImageProvider(WidgetArt.icon(sky, day, px(size, d), d)), sky.label(day), GlanceModifier.size(size))
}

/** "J  WEATHER · HOME ............ 7:40 ↻" */
@Composable
private fun Label(look: WidgetLook, text: String, right: String = "", refresh: Boolean = true, rightColor: Color = Muted) {
    Row(GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Image(ImageProvider(R.drawable.ic_mono), "Jarvis", GlanceModifier.size(16.dp), colorFilter = ColorFilter.tint(cp(look.accent)))
        Spacer(GlanceModifier.width(5.dp))
        Text(text.uppercase(), style = ts(9.5.sp, Muted, FontWeight.Medium, mono = true), maxLines = 1, modifier = GlanceModifier.defaultWeight())
        if (right.isNotEmpty()) Text(right, style = ts(10.sp, rightColor, mono = true), maxLines = 1)
        if (refresh) Text("  ↻", style = ts(12.sp, look.accent), modifier = GlanceModifier.clickable(actionRunCallback<RefreshWidgets>()))
    }
}

@Composable
private fun Empty(look: WidgetLook, what: String, text: String = "Open Jarvis once to link this widget, and keep the PC on Tailscale.") {
    Card(look) {
        Column {
            Label(look, what)
            Spacer(GlanceModifier.height(8.dp))
            Text(text, style = ts(13.sp, Muted), maxLines = 3)
        }
    }
}

@Composable
private fun Chart(bitmap: android.graphics.Bitmap, w: Dp, h: Dp, what: String) {
    Image(ImageProvider(bitmap), what, GlanceModifier.width(w).height(h), contentScale = ContentScale.FillBounds)
}

@Composable
private fun Chip(look: WidgetLook, label: String, value: String, sub: String, modifier: GlanceModifier) {
    Column(modifier.cornerRadius(12.dp).background(cp(look.chip)).padding(horizontal = 8.dp, vertical = 5.dp)) {
        Text(label, style = ts(8.5.sp, Muted, FontWeight.Medium, mono = true), maxLines = 1)
        Text(value, style = ts(13.sp, Ink, FontWeight.Medium), maxLines = 1)
        if (sub.isNotEmpty()) Text(sub, style = ts(9.5.sp, Muted, mono = true), maxLines = 1)
    }
}

private fun stamp(f: WidgetFeed.Feed) = (if (f.fresh) "" else "as of ") + WidgetFeed.clock(f.at).lowercase().replace(" ", "")
private fun density(ctx: Context) = ctx.resources.displayMetrics.density
private fun px(dp: Dp, d: Float) = (dp.value * d).toInt()
private const val PAD = 28   // the card's horizontal padding, both sides, in dp

private fun icon(kind: String) = when (kind) {
    "rain" -> R.drawable.widget_ic_rain; "wind" -> R.drawable.widget_ic_wind; "temp" -> R.drawable.widget_ic_temp
    "air" -> R.drawable.widget_ic_air; "alert" -> R.drawable.widget_ic_alert; else -> R.drawable.widget_ic_sun
}
private fun iconColor(kind: String, look: WidgetLook) = when (kind) { "rain" -> WidgetArt.Rain; "alert" -> Warn; "sun" -> Sun; else -> look.accent }

// ---------- weather ----------

class WeatherWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Exact
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val f = WidgetFeed.get(context); val look = WidgetLook.of(context)
        provideContent { if (f?.temp == null) Empty(look, "Weather") else WeatherBody(look, f) }
    }
}

@Composable
private fun WeatherBody(look: WidgetLook, f: WidgetFeed.Feed) {
    val s = LocalSize.current; val d = density(LocalContext.current)
    val cw = s.width - PAD.dp
    val sky = WidgetArt.sky(f.sky, f.isDay, px(s.width, d), px(s.height, d), d, f.wind)
    Card(look, alert = false, tab = "weather", art = sky) {
        Column(GlanceModifier.fillMaxSize()) {
            when {
                s.width < 220.dp -> {
                    Label(look, "Weather", stamp(f), refresh = false)
                    Row(GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.Bottom) {
                        Text("${f.temp}°", style = ts(40.sp))
                        Column(GlanceModifier.defaultWeight().padding(start = 6.dp, bottom = 4.dp)) {
                            f.feels?.let { Text("feels $it°", style = ts(10.5.sp, Muted, mono = true)) }
                            Text("H${f.high ?: "–"} L${f.low ?: "–"}", style = ts(10.5.sp, Muted, mono = true))
                        }
                        if (s.width >= 150.dp) Wx(f.sky, f.isDay, 36.dp)
                    }
                    Text(WidgetWords.weatherShort(f), style = ts(12.sp, look.soft), maxLines = 3)
                    Spacer(GlanceModifier.defaultWeight())
                    if (s.height >= 150.dp) Chart(WidgetArt.hours(f.hours.take(8), px(cw, d), px(26.dp, d), d, look.accent, labels = false), cw, 26.dp, "Next hours")
                }
                s.height < 230.dp -> {
                    Label(look, "Weather · ${f.place.ifBlank { "home" }}", "updated ${stamp(f)}")
                    Row(GlanceModifier.fillMaxWidth().padding(top = 4.dp)) {
                        Column(GlanceModifier.width(118.dp)) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text("${f.temp}°", style = ts(46.sp))
                                Spacer(GlanceModifier.width(4.dp))
                                Wx(f.sky, f.isDay, 34.dp)
                            }
                            Text(f.cond, style = ts(12.5.sp), maxLines = 1)
                            Text(listOfNotNull(f.feels?.let { "feels $it°" }, "H${f.high ?: "–"} L${f.low ?: "–"}").joinToString(" · "), style = ts(10.sp, Muted, mono = true), maxLines = 2)
                        }
                        Column(GlanceModifier.defaultWeight()) {
                            WidgetWords.weatherFacts(f, if (s.height >= 190.dp) 4 else 3).forEach { fact ->
                                Row(GlanceModifier.fillMaxWidth().padding(bottom = 4.dp)) {
                                    Image(ImageProvider(icon(fact.kind)), null, GlanceModifier.size(13.dp).padding(top = 1.dp), colorFilter = ColorFilter.tint(cp(iconColor(fact.kind, look))))
                                    Text(" " + fact.text, style = ts(11.5.sp, Ink), maxLines = 2)
                                }
                            }
                        }
                    }
                    Spacer(GlanceModifier.defaultWeight())
                    Chart(WidgetArt.hours(f.hours, px(cw, d), px(28.dp, d), d, look.accent, labels = false), cw, 28.dp, "Next 12 hours")
                }
                else -> WeatherTall(look, f, cw, d, s.height)
            }
        }
    }
}

@Composable
private fun androidx.glance.layout.ColumnScope.WeatherTall(look: WidgetLook, f: WidgetFeed.Feed, cw: Dp, d: Float, h: Dp) {
    val today = f.days.firstOrNull()
    Label(look, "Weather · ${f.place.ifBlank { "home" }}", "updated ${stamp(f)}")
    Row(GlanceModifier.fillMaxWidth().padding(top = 2.dp), verticalAlignment = Alignment.CenterVertically) {
        Wx(f.sky, f.isDay, 48.dp)
        Spacer(GlanceModifier.width(6.dp))
        Text("${f.temp}°", style = ts(52.sp))
        Column(GlanceModifier.padding(start = 10.dp)) {
            Text(f.cond + (WidgetWords.rain(f.hours)?.let { if (it.start > 0) ", rain coming" else ", raining" } ?: ""), style = ts(14.sp), maxLines = 1)
            Text(listOfNotNull(f.feels?.let { "feels $it°" }, "H${f.high ?: "–"} L${f.low ?: "–"}",
                today?.sunrise?.takeIf { it.isNotBlank() }?.let { "${WidgetFeed.clock24(it).lowercase().replace(" ", "")}–${WidgetFeed.clock24(today.sunset).lowercase().replace(" ", "")}" }).joinToString(" · "),
                style = ts(10.sp, Muted, mono = true), maxLines = 1)
        }
    }
    Text(WidgetWords.weatherStory(f), style = ts(12.5.sp, look.soft), maxLines = if (h >= 400.dp) 5 else 4, modifier = GlanceModifier.padding(top = 4.dp))
    Row(GlanceModifier.fillMaxWidth().padding(top = 7.dp)) {
        Chip(look, "WIND", "${f.wind ?: "–"} ${f.windDir}".trim(), f.gusts?.let { "gusts $it" } ?: "", GlanceModifier.defaultWeight())
        Spacer(GlanceModifier.width(6.dp))
        Chip(look, "HUMIDITY", f.humidity?.let { "$it%" } ?: "–", f.feels?.let { "feels $it°" } ?: "", GlanceModifier.defaultWeight())
        Spacer(GlanceModifier.width(6.dp))
        Chip(look, "AIR · UV", f.aqi?.let { "${f.aqiCat.substringBefore(' ').ifBlank { "AQI" }} $it" } ?: "–", today?.uv?.let { "UV ${Math.round(it)}" } ?: "", GlanceModifier.defaultWeight())
    }
    val chartH = if (h >= 400.dp) 84.dp else 62.dp
    Spacer(GlanceModifier.height(6.dp))
    Chart(WidgetArt.hours(f.hours, px(cw, d), px(chartH, d), d, look.accent, labels = true), cw, chartH, "Next 12 hours, temperature and rain")
    Spacer(GlanceModifier.defaultWeight())
    Row(GlanceModifier.fillMaxWidth()) {
        f.days.take(3).forEachIndexed { i, day ->
            if (i > 0) Spacer(GlanceModifier.width(6.dp))
            Column(GlanceModifier.defaultWeight().cornerRadius(12.dp).background(cp(look.chip)).padding(horizontal = 8.dp, vertical = 5.dp)) {
                Row(GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(day.label, style = ts(10.sp, Muted), maxLines = 1, modifier = GlanceModifier.defaultWeight())
                    Wx(skyOf(day.cond), true, 18.dp)
                }
                Text("${day.high ?: "–"}° / ${day.low ?: "–"}°", style = ts(12.5.sp, Ink, FontWeight.Medium), maxLines = 1)
                Text(if ((day.rain ?: 0) >= 20) "${day.rain}% rain" else day.cond.lowercase().ifBlank { "dry" }, style = ts(10.sp, if ((day.rain ?: 0) >= 20) WidgetArt.Rain else Muted), maxLines = 1)
            }
        }
    }
}

// ---------- storm alert ----------

class AlertWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Exact
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val f = WidgetFeed.get(context); val look = WidgetLook.of(context)
        provideContent { if (f == null) Empty(look, "Alerts") else AlertBody(look, f) }
    }
}

@Composable
private fun AlertBody(look: WidgetLook, f: WidgetFeed.Feed) {
    val a = f.alerts.firstOrNull()
    val s = LocalSize.current
    Card(look, alert = a != null, tab = "weather") {
        Row(GlanceModifier.fillMaxSize(), verticalAlignment = Alignment.CenterVertically) {
            if (a != null) Image(ImageProvider(R.drawable.widget_ic_alert), null, GlanceModifier.size(20.dp), colorFilter = ColorFilter.tint(cp(Warn)))
            else if (f.temp != null) Wx(f.sky, f.isDay, 26.dp)
            else Image(ImageProvider(R.drawable.widget_ic_sun), null, GlanceModifier.size(20.dp), colorFilter = ColorFilter.tint(cp(Good)))
            Spacer(GlanceModifier.width(10.dp))
            Column(GlanceModifier.defaultWeight()) {
                Text(a?.first ?: "No alerts at home", style = ts(14.sp, Ink, FontWeight.Medium), maxLines = 1)
                val more = if (f.alerts.size > 1) " · +${f.alerts.size - 1} more" else ""
                val line = if (a != null) (a.second.takeIf { it.isNotBlank() }?.let { "Until ${WidgetFeed.clockOf(it) ?: it}" } ?: "In effect") + more
                    else (WidgetWords.rainLine(f, short = true) ?: WidgetWords.windLine(f) ?: "Quiet weather") + " · checked ${stamp(f)}"
                Text(line, style = ts(11.5.sp, Muted), maxLines = if (s.height >= 100.dp) 2 else 1)
            }
            Text("↻", style = ts(13.sp, look.accent), modifier = GlanceModifier.clickable(actionRunCallback<RefreshWidgets>()))
        }
    }
}

// ---------- PC health ----------

class PcWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Exact
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val f = WidgetFeed.get(context); val look = WidgetLook.of(context)
        provideContent { if (f == null) Empty(look, "PC") else PcBody(look, f) }
    }
}

@Composable
private fun PcBody(look: WidgetLook, f: WidgetFeed.Feed) {
    val s = LocalSize.current; val d = density(LocalContext.current)
    val up = f.fresh && f.pcUp
    val p = f.pc
    val words = WidgetWords.pcLine(f)
    Card(look, tab = "pc") {
        Column(GlanceModifier.fillMaxSize()) {
            Row(GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Box(GlanceModifier.size(8.dp).cornerRadius(4.dp).background(cp(if (!up) Warn else if (words.startsWith("All")) Good else Sun))) {}
                Spacer(GlanceModifier.width(6.dp))
                Text(if (s.width < 220.dp) "PC" else "PC HEALTH", style = ts(9.5.sp, Muted, FontWeight.Medium, mono = true), modifier = GlanceModifier.defaultWeight())
                if (up && p != null && p.uptime > 0) Text("up ${WidgetWords.duration(p.uptime)}", style = ts(10.sp, Muted, mono = true))
                Text("  ↻", style = ts(12.sp, look.accent), modifier = GlanceModifier.clickable(actionRunCallback<RefreshWidgets>()))
            }
            val hasNums = p != null && (p.cpuLoad != null || p.gpuLoad != null)
            if (s.width < 220.dp) {
                Text(words, style = ts(12.sp, look.soft), maxLines = 3, modifier = GlanceModifier.padding(top = 4.dp))
                Spacer(GlanceModifier.defaultWeight())
                if (hasNums) { val cw = s.width - PAD.dp; Chart(WidgetArt.gauges(p!!, px(cw, d), px(70.dp, d), d, look.accent), cw, 70.dp, pcDesc(p)) }
            } else {
                Row(GlanceModifier.fillMaxWidth().padding(top = 6.dp)) {
                    if (hasNums) { Chart(WidgetArt.gauges(p!!, px(180.dp, d), px(76.dp, d), d, look.accent), 180.dp, 76.dp, pcDesc(p)); Spacer(GlanceModifier.width(10.dp)) }
                    Column(GlanceModifier.defaultWeight()) {
                        Text(words, style = ts(12.5.sp, look.soft), maxLines = 3)
                        if (p != null) {
                            p.diskPct?.let { Text("Drive ${p.diskMount.ifBlank { "C" }}: $it% full", style = ts(11.sp, if (it >= 90) Warn else Muted), maxLines = 1) }
                            if (p.rx != null) Text("Net ↓ ${WidgetWords.rate(p.rx)} ↑ ${WidgetWords.rate(p.tx)}", style = ts(11.sp, Muted), maxLines = 1)
                            if (p.jarvisUp > 0) Text("Jarvis up ${WidgetWords.duration(p.jarvisUp)}", style = ts(11.sp, Muted), maxLines = 1)
                        }
                    }
                }
            }
        }
    }
}

private fun pcDesc(p: WidgetFeed.Pc) = listOf("CPU" to p.cpuLoad, "GPU" to p.gpuLoad, "memory" to p.ram)
    .joinToString(", ") { (n, v) -> "$n ${v?.let { "$it%" } ?: "unknown"}" }

// ---------- StockMan at a glance (owner only) ----------
// The paper account's last close, today against SPY, and whether paper orders are on. Nothing changes from here: the kill switch is the
// card's button inside the app, behind the fingerprint. A resident's phone gets no StockMan numbers, so her widget only says so.

class StockWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Exact
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val f = WidgetFeed.get(context); val look = WidgetLook.of(context)
        provideContent {
            when {
                f == null -> Empty(look, "StockMan")
                f.stock == null -> Empty(look, "StockMan", "StockMan isn't on this phone.")
                else -> StockBody(look, f.stock, f.fresh)
            }
        }
    }
}

@Composable
private fun StockBody(look: WidgetLook, s: WidgetFeed.Stock, fresh: Boolean) {
    val sz = LocalSize.current
    val killed = s.mode == "killed"
    val dot = when { !fresh || s.status == "off" -> Muted; killed || s.status == "attention" -> Warn; s.mode == "dry" -> Sun; else -> Good }
    val word = when { killed -> "Paused"; s.status == "off" -> "Off"; s.status == "attention" -> "Check"; s.mode == "dry" -> "Dry run"; else -> "OK" }
    Card(look, alert = killed, tab = "stock") {
        Column(GlanceModifier.fillMaxSize()) {
            Row(GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Box(GlanceModifier.size(8.dp).cornerRadius(4.dp).background(cp(dot))) {}
                Spacer(GlanceModifier.width(6.dp))
                Text(if (sz.width < 220.dp) "STOCKMAN" else "STOCKMAN · PAPER", style = ts(9.5.sp, Muted, FontWeight.Medium, mono = true), modifier = GlanceModifier.defaultWeight())
                Text(word, style = ts(10.sp, dot, FontWeight.Medium, mono = true))
                Text("  ↻", style = ts(12.sp, look.accent), modifier = GlanceModifier.clickable(actionRunCallback<RefreshWidgets>()))
            }
            Text(StockGlance.money(s.equity), style = ts(if (sz.width < 220.dp) 22.sp else 26.sp, Ink, FontWeight.Medium), maxLines = 1, modifier = GlanceModifier.padding(top = 6.dp))
            s.dayPct?.let { d ->
                Text("Today ${StockGlance.pct(d)} · SPY ${StockGlance.pct(s.daySpy)}", style = ts(11.5.sp, if (d >= (s.daySpy ?: 0.0)) Good else Sun, mono = true), maxLines = 1)
            }
            Spacer(GlanceModifier.defaultWeight())
            Text(when (s.mode) { "killed" -> "Kill switch on"; "dry" -> "Dry run"; "live" -> "Paper orders on"; else -> "Sandbox off" } +
                (if (s.mode != null) " · ${s.positions} held" else "") + (if (s.issues > 0 && !killed) " · ${s.issues} to check" else ""),
                style = ts(11.sp, if (killed) Warn else look.soft), maxLines = 2)
            Text(if (s.open) "Market open" else "Market closed", style = ts(10.sp, Muted), maxLines = 1)
        }
    }
}

// ---------- news ----------

class NewsWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Exact
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val f = WidgetFeed.get(context); val look = WidgetLook.of(context)
        val pick = context.getSharedPreferences("jarvis.widget", Context.MODE_PRIVATE).getString("newsSection", "").orEmpty()
        provideContent {
            when {
                f == null -> Empty(look, "News")
                f.stories.isEmpty() -> Empty(look, "News", "No headlines from the PC yet.")
                else -> NewsBody(look, f, pick)
            }
        }
    }
}

@Composable
private fun StoryRow(look: WidgetLook, st: WidgetFeed.Story, outlets: Int, lines: Int, size: TextUnit = 12.5.sp) {
    Column(GlanceModifier.fillMaxWidth().padding(top = 5.dp)) {
        Text((if (st.new) "● " else "") + st.title, style = ts(size, if (st.new) look.soft else Ink), maxLines = lines)
        Text(listOf(st.source, st.age, if (outlets >= 2) "$outlets outlets" else "").filter { it.isNotBlank() }.joinToString(" · "), style = ts(10.sp, Muted), maxLines = 1)
    }
}

@Composable
private fun NewsBody(look: WidgetLook, f: WidgetFeed.Feed, pick: String) {
    val s = LocalSize.current
    val all = f.sections.flatMap { it.stories }.distinctBy { it.title }
    val outlets = WidgetWords.outlets(all)
    val sec = f.sections.firstOrNull { it.name == pick } ?: f.sections.first()
    val newLabel = if (f.newCount > 0) "${f.newCount} new" else stamp(f)
    Card(look, tab = "news:" + (f.sections.firstOrNull { it.name == pick } ?: f.sections.first()).name) {
        Column(GlanceModifier.fillMaxSize()) {
            when {
                s.width < 220.dp -> {
                    Label(look, "News", newLabel, refresh = false, rightColor = if (f.newCount > 0) look.accent else Muted)
                    val n = ((s.height.value - 28) / 44).toInt().coerceIn(1, 8)
                    sec.stories.take(n).forEach { StoryRow(look, it, outlets[it.title] ?: 1, 2, 12.sp) }
                }
                s.height < 230.dp -> {
                    Label(look, "News · ${sec.name}", newLabel, rightColor = if (f.newCount > 0) look.accent else Muted)
                    val top = sec.stories.first()
                    Text(top.title, style = ts(14.sp, Ink, FontWeight.Medium), maxLines = 2, modifier = GlanceModifier.padding(top = 5.dp))
                    Text(listOf(top.summary.take(110), top.source + " · " + top.age).filter { it.isNotBlank() }.joinToString("  "), style = ts(11.sp, Muted), maxLines = 1)
                    val n = ((s.height.value - 100) / 36).toInt().coerceIn(1, 6)
                    sec.stories.drop(1).take(n).forEach { StoryRow(look, it, outlets[it.title] ?: 1, 1) }
                }
                else -> {
                    Label(look, "News brief", stamp(f))
                    Text(WidgetWords.newsBrief(f), style = ts(12.5.sp, look.soft), maxLines = 3, modifier = GlanceModifier.padding(top = 4.dp))
                    Row(GlanceModifier.fillMaxWidth().padding(top = 6.dp)) {
                        f.sections.take(if (s.width >= 300.dp) 5 else 4).forEach { x ->
                            val on = x.name == sec.name
                            Text("${x.name} ${x.stories.count { it.new }.takeIf { it > 0 } ?: x.stories.size}", style = ts(10.sp, if (on) Color(0xFF120D06) else Muted, FontWeight.Medium, mono = true), maxLines = 1,
                                modifier = GlanceModifier.cornerRadius(10.dp).background(cp(if (on) look.accent else look.chip)).padding(horizontal = 7.dp, vertical = 3.dp)
                                    .clickable(actionRunCallback<NewsSection>(actionParametersOf(SectionKey to x.name))))
                            Spacer(GlanceModifier.width(4.dp))
                        }
                    }
                    val top = sec.stories.first()
                    Text(top.title, style = ts(15.sp, Ink, FontWeight.Medium), maxLines = 2, modifier = GlanceModifier.padding(top = 7.dp))
                    if (top.summary.isNotBlank()) Text(top.summary, style = ts(11.5.sp, Muted), maxLines = 2)
                    Text(listOf(top.source, top.age, (outlets[top.title] ?: 1).takeIf { it >= 2 }?.let { "$it outlets" } ?: "").filter { it.isNotBlank() }.joinToString(" · "), style = ts(10.sp, look.accent), maxLines = 1)
                    val n = ((s.height.value - 200) / 38).toInt().coerceIn(1, 10)
                    sec.stories.drop(1).take(n).forEach { StoryRow(look, it, outlets[it.title] ?: 1, if (s.height >= 420.dp) 2 else 1) }
                }
            }
        }
    }
}

// ---------- Ask Jarvis ----------

class AskWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Exact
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
        else AskBar(look)
    }
}

@Composable
private fun AskBar(look: WidgetLook) {
    Row(GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Image(ImageProvider(R.drawable.ic_mono), "Jarvis", GlanceModifier.size(36.dp), colorFilter = ColorFilter.tint(cp(look.accent)))
        Column(GlanceModifier.defaultWeight().padding(start = 8.dp).clickable(openTab("chat"))) {
            Text("Ask Jarvis", style = ts(14.sp, Ink, FontWeight.Medium))
            Text("Tap to type · mic to talk", style = ts(11.sp, Muted), maxLines = 1)
        }
        Box(GlanceModifier.size(38.dp).cornerRadius(19.dp).background(cp(look.accent)).clickable(openTab("voice")), contentAlignment = Alignment.Center) {
            Image(ImageProvider(R.drawable.widget_mic), "Talk to Jarvis", GlanceModifier.size(18.dp), colorFilter = ColorFilter.tint(cp(Color(0xFF120D06))))
        }
    }
}

// ---------- Jarvis briefing: the day in one card ----------

class GlanceWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Exact
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val f = WidgetFeed.get(context); val snap = WidgetSnapshot.load(context); val look = WidgetLook.of(context)
        provideContent { if (f == null && snap == null) Empty(look, "Jarvis") else BriefBody(look, f, snap) }
    }
}

@Composable
private fun BriefRow(look: WidgetLook, tag: String, text: String, color: Color = Ink, tagColor: Color = Muted, tab: String? = null, sky: Pair<Sky, Boolean>? = null) {
    Row(GlanceModifier.fillMaxWidth().padding(top = 5.dp).let { if (tab != null) it.clickable(openTab(tab)) else it }, verticalAlignment = Alignment.CenterVertically) {
        Text(tag, style = ts(8.5.sp, tagColor, FontWeight.Medium, mono = true), maxLines = 1,
            modifier = GlanceModifier.width(62.dp).cornerRadius(9.dp).background(cp(look.chip)).padding(horizontal = 6.dp, vertical = 2.dp))
        if (sky != null) { Spacer(GlanceModifier.width(6.dp)); Wx(sky.first, sky.second, 16.dp) }
        Text(if (sky != null) " $text" else "  $text", style = ts(12.sp, color), maxLines = 1, modifier = GlanceModifier.defaultWeight())
    }
}

@Composable
private fun BriefBody(look: WidgetLook, f: WidgetFeed.Feed?, snap: WidgetSnapshot.Snap?) {
    val s = LocalSize.current
    val hour = java.time.LocalTime.now().hour
    val now = System.currentTimeMillis()
    Card(look) {
        Column(GlanceModifier.fillMaxSize()) {
            Label(look, "Jarvis", f?.let { stamp(it) } ?: "")
            Text(WidgetWords.day(f, snap, hour, now), style = ts(if (s.height >= 300.dp) 17.sp else 15.sp, Ink, FontWeight.Normal), maxLines = if (s.height >= 300.dp) 5 else 3,
                modifier = GlanceModifier.padding(top = 6.dp))
            if (f != null) {
                BriefRow(look, "WEATHER", listOfNotNull("${f.temp ?: "–"}° ${f.cond.lowercase()}", WidgetWords.rainLine(f, short = true)?.trimEnd('.'), f.gusts?.takeIf { it >= 25 }?.let { "gusts $it" }).joinToString(", "), tab = "weather",
                    sky = f.temp?.let { f.sky to f.isDay })
                f.alerts.firstOrNull()?.let { BriefRow(look, "ALERT", it.first + (it.second.takeIf { e -> e.isNotBlank() }?.let { e -> " until ${WidgetFeed.clockOf(e) ?: e}" } ?: ""), Warn, Warn, "weather") }
            }
            if (s.height >= 260.dp) {
                snap?.leave?.takeIf { it.leaveAt > now }?.let { l -> BriefRow(look, "NEXT", "Leave ${WidgetFeed.clock(l.leaveAt)}${if (l.where.isNotBlank()) " for ${l.where}" else ""}${l.travelMin?.let { " · $it min" } ?: ""}", tab = if (l.trip) "globe" else "do") }
                snap?.grocery?.takeIf { it.count > 0 }?.let { g -> BriefRow(look, "LIST", "${g.list} · ${g.count} items${g.total?.let { " · about $" + Math.round(it) } ?: ""}", tab = "list:${g.list}") }
                f?.stories?.firstOrNull()?.let { BriefRow(look, "NEWS", it.title + if (f.newCount > 0) " · ${f.newCount} new" else "", tab = "news") }
                f?.takeIf { it.pc != null || !it.pcUp }?.let { BriefRow(look, "PC", WidgetWords.pcLine(it).trimEnd('.'), if (it.fresh && it.pcUp && WidgetWords.pcLine(it).startsWith("All")) Good else Sun, tab = "pc") }
                if (snap != null) Text("Personal rows as of ${WidgetFeed.clock(snap.at)}", style = ts(9.5.sp, Muted, mono = true), modifier = GlanceModifier.padding(top = 4.dp))
            }
            Spacer(GlanceModifier.defaultWeight())
            if (s.height >= 220.dp) Box(GlanceModifier.fillMaxWidth().cornerRadius(999.dp).background(cp(look.chip)).padding(horizontal = 6.dp, vertical = 4.dp)) { AskBar(look) }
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
    override val sizeMode = SizeMode.Exact
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val s = WidgetSnapshot.load(context); val look = WidgetLook.of(context)
        provideContent { val g = s?.grocery; if (s == null || g == null) Sealed(look, "Grocery", "do") else GroceryBody(look, g, s.at) }
    }
}

@Composable
private fun GroceryBody(look: WidgetLook, g: WidgetSnapshot.Grocery, at: Long) {
    val s = LocalSize.current
    Card(look, tab = "list:${g.list}") {
        Column(GlanceModifier.fillMaxSize()) {
            Label(look, g.list, g.total?.let { "about " + money(it) } ?: "", refresh = false, rightColor = look.accent)
            Text("${g.count} ${if (g.count == 1) "item" else "items"} to get" + (g.total?.let { ", about ${money(it)} all told." } ?: "."), style = ts(12.sp, look.soft), maxLines = 1, modifier = GlanceModifier.padding(top = 3.dp))
            if (g.count == 0) { Spacer(GlanceModifier.height(8.dp)); Text("Nothing on the list.", style = ts(13.sp, Muted)) }
            else {
                val rows = ((s.height.value - 70) / 19).toInt().coerceIn(2, 12)
                val cols = if (s.width >= 220.dp) 2 else 1
                val fit = rows * cols
                val shown = g.items.take(if (g.items.size > fit) fit - 1 else fit)
                Spacer(GlanceModifier.height(4.dp))
                if (cols == 2 && shown.size > 3) {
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
    override val sizeMode = SizeMode.Exact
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
    Card(look, tab = if (l.trip) "globe" else "do") {
        Column(GlanceModifier.fillMaxSize()) {
            if (s.height >= 100.dp) Label(look, if (l.trip) "Trip" else "Next", snapStamp(at), refresh = false)
            Text("Leave by ${WidgetFeed.clock(l.leaveAt)}", style = ts(16.sp, Ink, FontWeight.Medium), maxLines = 1)
            Text(listOfNotNull(l.where.takeIf { it.isNotBlank() }?.let { "for $it" }, l.travelMin?.let { "$it min drive" }, if (l.delayMin > 0) "+${l.delayMin} min traffic" else null).joinToString(" · "), style = ts(11.5.sp, Muted), maxLines = 1)
        }
    }
}

// ---------- quick bars: one tap to the add box, the mic, or the receipt camera ----------
// The list's name comes from the unlock snapshot (home screen only); before there is one they open the Do tab instead.

class QuickAddWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Exact
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val g = WidgetSnapshot.load(context)?.grocery; val look = WidgetLook.of(context)
        provideContent { QuickAddBody(look, g) }
    }
}

@Composable
private fun QuickAddBody(look: WidgetLook, g: WidgetSnapshot.Grocery?) {
    val s = LocalSize.current
    Box(GlanceModifier.fillMaxSize().cornerRadius(999.dp).background(ImageProvider(look.bg)).padding(6.dp), contentAlignment = Alignment.Center) {
        Row(GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Row(GlanceModifier.defaultWeight().cornerRadius(999.dp).background(cp(look.chip)).padding(horizontal = 10.dp, vertical = 8.dp)
                .clickable(openTab(if (g != null) "list+:${g.list}" else "do")), verticalAlignment = Alignment.CenterVertically) {
                Text("＋", style = ts(15.sp, look.accent, FontWeight.Medium))
                Spacer(GlanceModifier.width(8.dp))
                Column(GlanceModifier.defaultWeight()) {
                    Text(if (g != null) "Add to ${g.list}…" else "Add to a list…", style = ts(13.5.sp, Ink), maxLines = 1)
                    if (g != null && s.height >= 64.dp) Text("${g.count} on the list", style = ts(10.sp, Muted, mono = true), maxLines = 1)
                }
            }
            if (s.width >= 200.dp) {
                Spacer(GlanceModifier.width(6.dp))
                Box(GlanceModifier.size(38.dp).cornerRadius(19.dp).background(cp(look.accent)).clickable(openTab("voice")), contentAlignment = Alignment.Center) {
                    Image(ImageProvider(R.drawable.widget_mic), "Talk to Jarvis", GlanceModifier.size(18.dp), colorFilter = ColorFilter.tint(cp(Color(0xFF120D06))))
                }
            }
        }
    }
}

class TalkWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Exact
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val look = WidgetLook.of(context)
        provideContent {
            Box(GlanceModifier.fillMaxSize().cornerRadius(999.dp).background(ImageProvider(look.bg)).clickable(openTab("voice")), contentAlignment = Alignment.Center) {
                Box(GlanceModifier.size(44.dp).cornerRadius(22.dp).background(cp(look.accent)), contentAlignment = Alignment.Center) {
                    Image(ImageProvider(R.drawable.widget_mic), "Talk to Jarvis", GlanceModifier.size(22.dp), colorFilter = ColorFilter.tint(cp(Color(0xFF120D06))))
                }
            }
        }
    }
}

class ReceiptWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Exact
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val g = WidgetSnapshot.load(context)?.grocery; val look = WidgetLook.of(context)
        provideContent {
            Box(GlanceModifier.fillMaxSize().cornerRadius(22.dp).background(ImageProvider(look.bg)).clickable(openTab(if (g != null) "receipt:${g.list}" else "do")).padding(horizontal = 12.dp),
                contentAlignment = Alignment.CenterStart) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Image(ImageProvider(R.drawable.widget_ic_receipt), null, GlanceModifier.size(20.dp), colorFilter = ColorFilter.tint(cp(look.accent)))
                    Spacer(GlanceModifier.width(8.dp))
                    Column {
                        Text("Scan a receipt", style = ts(13.sp, Ink, FontWeight.Medium), maxLines = 1)
                        if (g != null) Text("into ${g.list}", style = ts(10.sp, Muted, mono = true), maxLines = 1)
                    }
                }
            }
        }
    }
}

// ---------- quick actions: your routines and the shopping list as buttons (home screen only, from the unlock snapshot) ----------
// A tap opens Jarvis on the Do tab and asks "Run it?" there; nothing runs from the home screen by itself.

class ActionsWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Exact
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val s = WidgetSnapshot.load(context); val look = WidgetLook.of(context)
        provideContent { if (s == null) Sealed(look, "Quick actions", "do") else ActionsBody(look, s) }
    }
}

@Composable
private fun ActionButton(look: WidgetLook, icon: String, name: String, hint: String, place: String, modifier: GlanceModifier, showHint: Boolean) {
    Row(modifier.cornerRadius(14.dp).background(cp(look.chip)).padding(horizontal = 8.dp, vertical = 6.dp).clickable(openTab(place)), verticalAlignment = Alignment.CenterVertically) {
        Box(GlanceModifier.size(22.dp).cornerRadius(11.dp).background(cp(look.accent.copy(alpha = 0.22f))), contentAlignment = Alignment.Center) {
            Text(icon, style = ts(10.sp, look.accent, FontWeight.Medium))
        }
        Spacer(GlanceModifier.width(7.dp))
        Column(GlanceModifier.defaultWeight()) {
            Text(name, style = ts(12.sp, Ink, FontWeight.Medium), maxLines = 1)
            if (showHint && hint.isNotBlank()) Text(hint, style = ts(9.5.sp, Muted, mono = true), maxLines = 1)
        }
    }
}

@Composable
private fun ActionsBody(look: WidgetLook, snap: WidgetSnapshot.Snap) {
    val s = LocalSize.current
    val buttons = snap.actions.map { Triple("▶", it, "routine:${it.name}") } +
        listOfNotNull(snap.grocery?.let { Triple("+", WidgetSnapshot.Action("Add to ${it.list}", "${it.count} on the list"), "list+:${it.list}") })
    val cols = if (s.width >= 220.dp) 2 else 1
    val tall = s.height >= 110.dp
    val rowH = if (cols == 2 && tall) 44 else 34
    val rows = ((s.height.value - 30) / (rowH + 5)).toInt().coerceAtLeast(1)
    val shown = buttons.take(rows * cols)
    Card(look, tab = "do") {
        Column(GlanceModifier.fillMaxSize()) {
            Label(look, "Do", refresh = false)
            if (shown.isEmpty()) Text("No routines yet. Make one on the PC.", style = ts(12.sp, Muted), maxLines = 2, modifier = GlanceModifier.padding(top = 6.dp))
            shown.chunked(cols).forEach { line ->
                Spacer(GlanceModifier.height(5.dp))
                Row(GlanceModifier.fillMaxWidth()) {
                    line.forEachIndexed { i, (ic, a, place) ->
                        if (i > 0) Spacer(GlanceModifier.width(6.dp))
                        ActionButton(look, ic, a.name, a.hint, place, GlanceModifier.defaultWeight(), showHint = cols == 2 && tall)
                    }
                    if (line.size < cols) { Spacer(GlanceModifier.width(6.dp)); Spacer(GlanceModifier.defaultWeight()) }
                }
            }
        }
    }
}

// ---------- trip countdown (home screen only, from the unlock snapshot) ----------

class TripWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Exact
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val s = WidgetSnapshot.load(context); val look = WidgetLook.of(context)
        provideContent {
            val t = s?.trip?.takeIf { it.leaveAt > System.currentTimeMillis() - 6 * 3600_000L }
            when {
                s == null -> Sealed(look, "Trip", "do")
                t == null -> Card(look, tab = "do") { Column { Label(look, "Trip", snapStamp(s.at), refresh = false); Spacer(GlanceModifier.height(6.dp))
                    Text("No trip planned. Ask Jarvis to plan one, or use the Trips card.", style = ts(12.5.sp, Muted), maxLines = 3) } }
                else -> TripBody(look, t, s.at)
            }
        }
    }
}

@Composable
private fun TripBody(look: WidgetLook, t: WidgetSnapshot.Trip, at: Long) {
    val s = LocalSize.current
    val now = System.currentTimeMillis()
    val days = WidgetWords.daysTo(t.leaveAt, now)
    val left = t.leaveAt - now
    // on the day: hours and minutes to leave; before it: days to go
    val (num, unit) = when {
        left <= 0 -> "Now" to "time to go"
        days == 0L -> (if (left >= 3600_000) "${left / 3600_000}h ${(left % 3600_000) / 60_000}m" else "${left / 60_000}m") to "to leave"
        else -> "$days" to if (days == 1L) "day to go" else "days to go"
    }
    Card(look, tab = "globe") {
        Column(GlanceModifier.fillMaxSize()) {
            Label(look, if (s.width < 220.dp) "Trip" else "Trip · ${t.dest}", if (s.width < 220.dp) "" else snapStamp(at), refresh = false)
            if (s.width < 220.dp) {
                Text(num, style = ts(if (num.length > 4) 26.sp else 38.sp), modifier = GlanceModifier.padding(top = 2.dp))
                Text(if (num == "Now") unit else "$unit · ${t.dest}", style = ts(12.sp, Ink), maxLines = 1)
                Spacer(GlanceModifier.defaultWeight())
                Text(WidgetWords.tripLine(t, now), style = ts(11.sp, look.soft), maxLines = 2)
            } else {
                Row(GlanceModifier.fillMaxWidth().padding(top = 4.dp)) {
                    Column(GlanceModifier.width(104.dp)) {
                        Text(num, style = ts(if (num.length > 4) 28.sp else 44.sp))
                        Text(unit, style = ts(10.5.sp, Muted))
                    }
                    Column(GlanceModifier.defaultWeight()) {
                        Text(WidgetWords.tripLine(t, now), style = ts(12.5.sp, look.soft), maxLines = 3)
                        if (t.note.isNotBlank() && s.height >= 150.dp) Text(t.note, style = ts(11.sp, Muted), maxLines = 2, modifier = GlanceModifier.padding(top = 3.dp))
                    }
                }
                Spacer(GlanceModifier.defaultWeight())
                Row(GlanceModifier.fillMaxWidth()) {
                    Chip(look, "LEAVE", WidgetFeed.clock(t.leaveAt), "", GlanceModifier.defaultWeight())
                    Spacer(GlanceModifier.width(6.dp))
                    Chip(look, "DRIVE", t.travelMin?.let { WidgetWords.driveTime(it) } ?: "–", "", GlanceModifier.defaultWeight())
                    Spacer(GlanceModifier.width(6.dp))
                    Chip(look, "ARRIVE", t.arriveAt?.let { WidgetFeed.clock(it) } ?: "–", "", GlanceModifier.defaultWeight())
                }
            }
        }
    }
}

class ActionsWidgetReceiver : GlanceAppWidgetReceiver() { override val glanceAppWidget: GlanceAppWidget = ActionsWidget() }
class TripWidgetReceiver : GlanceAppWidgetReceiver() { override val glanceAppWidget: GlanceAppWidget = TripWidget() }
class QuickAddWidgetReceiver : GlanceAppWidgetReceiver() { override val glanceAppWidget: GlanceAppWidget = QuickAddWidget() }
class TalkWidgetReceiver : GlanceAppWidgetReceiver() { override val glanceAppWidget: GlanceAppWidget = TalkWidget() }
class ReceiptWidgetReceiver : GlanceAppWidgetReceiver() { override val glanceAppWidget: GlanceAppWidget = ReceiptWidget() }
class GroceryWidgetReceiver : GlanceAppWidgetReceiver() { override val glanceAppWidget: GlanceAppWidget = GroceryWidget() }
class LeaveWidgetReceiver : GlanceAppWidgetReceiver() { override val glanceAppWidget: GlanceAppWidget = LeaveWidget() }
class WeatherWidgetReceiver : GlanceAppWidgetReceiver() { override val glanceAppWidget: GlanceAppWidget = WeatherWidget() }
class AlertWidgetReceiver : GlanceAppWidgetReceiver() { override val glanceAppWidget: GlanceAppWidget = AlertWidget() }
class PcWidgetReceiver : GlanceAppWidgetReceiver() { override val glanceAppWidget: GlanceAppWidget = PcWidget() }
class StockWidgetReceiver : GlanceAppWidgetReceiver() { override val glanceAppWidget: GlanceAppWidget = StockWidget() }
class NewsWidgetReceiver : GlanceAppWidgetReceiver() { override val glanceAppWidget: GlanceAppWidget = NewsWidget() }
class AskWidgetReceiver : GlanceAppWidgetReceiver() { override val glanceAppWidget: GlanceAppWidget = AskWidget() }
class GlanceWidgetReceiver : GlanceAppWidgetReceiver() { override val glanceAppWidget: GlanceAppWidget = GlanceWidget() }
