package ai.jarvis.phone

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

val TILE_NAMES = mapOf("pc" to "Workshop PC", "alerts" to "Alerts", "news" to "Headlines", "lists" to "Lists")
val TILE_ICONS = mapOf("pc" to Ic.Cpu, "alerts" to Ic.Alert, "news" to Ic.News, "lists" to Ic.List)
val RainBlue = Color(0xFF5AA8FF)

@Composable
fun rememberNow(): Long {
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(Unit) { while (true) { delay(1000L - System.currentTimeMillis() % 1000L); now = System.currentTimeMillis() } }
    return now
}

private fun hmOf(now: Long): Int { val c = java.util.Calendar.getInstance().apply { timeInMillis = now }; return c.get(java.util.Calendar.HOUR_OF_DAY) * 60 + c.get(java.util.Calendar.MINUTE) }

/**
 * Home, in the design's order: the hero (greeting, clock, the brief, three status chips), Situation (weather, PC, alerts),
 * Feeds (headlines, lists) and four quick actions. Every panel says how fresh it is and has a menu (refresh, ask, open).
 */
@OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)
@Composable
fun HomeScreen(state: AppState, list: LazyListState, top: Int, bottom: Int, open: (String) -> Unit, ask: (String) -> Unit, go: (Tab) -> Unit, onSection: (String?) -> Unit) {
    val now = rememberNow()
    val born = remember { System.currentTimeMillis() }
    val p = LocalPalette.current
    val scope = androidx.compose.runtime.rememberCoroutineScope()
    var refreshing by remember { mutableStateOf(false) }
    val scanning = remember { mutableStateMapOf<String, Boolean>() }
    val names = mapOf("weather" to "Weather", "pc" to "PC", "alerts" to "Alerts", "news" to "Headlines", "lists" to "Lists")
    val refresh = { k: String ->
        scanning[k] = true
        val job = state.refreshOne(k, names[k] ?: "Panel")
        scope.launch { job.join(); scanning.remove(k) }
    }
    val acts = { k: String, name: String -> listOf(
        PanelAction("Refresh", G.Refresh) { refresh(k) },
        PanelAction("Ask about this", G.Spark) { ask("Tell me about my ${name.lowercase()}") },
        PanelAction("Open details", G.Chev) { open(k) },
    ) }
    // the bar's second line names the section in view once the hero has scrolled away
    val section by remember { derivedStateOf { val i = list.firstVisibleItemIndex; when { i == 0 -> null; i <= 3 -> "Home · Situation"; i <= 6 -> "Home · Feeds"; else -> "Home · Quick actions" } } }
    LaunchedEffect(section) { onSection(section) }
    // the briefing shortcut or tile: the card is in the hero, so bring the top into view
    LaunchedEffect(WidgetNav.briefing) { if (WidgetNav.briefing) list.animateScrollToItem(0) }
    // which view of Home fits right now (Moment.kt): it only reorders the blocks and adds a card to the hero
    val moment = rememberMoment(state, now)
    // the StockMan widget: its card sits right after the Situation blocks (hero, head, the blocks, then it)
    LaunchedEffect(WidgetNav.stock) { if (WidgetNav.stock) { list.animateScrollToItem(2 + Moments.situation(moment.shown).size); WidgetNav.stock = false } }
    var newsShown by remember(moment.shown) { mutableStateOf(false) }
    val pull = androidx.compose.material3.pulltorefresh.rememberPullToRefreshState()
    androidx.compose.material3.pulltorefresh.PullToRefreshBox(refreshing, onRefresh = {
        refreshing = true; listOf("weather", "pc", "alerts", "news", "lists").forEach { scanning[it] = true }
        val job = state.refreshAll("Home")
        scope.launch { job.join(); refreshing = false; scanning.clear() }
    }, state = pull, indicator = {
        androidx.compose.material3.pulltorefresh.PullToRefreshDefaults.Indicator(pull, refreshing, Modifier.align(Alignment.TopCenter).padding(top = top.dp), containerColor = p.s2, color = p.accent)
    }) {
        LazyColumn(Modifier.fillMaxSize(), state = list, contentPadding = PaddingValues(start = 14.dp, end = 14.dp, top = top.dp, bottom = bottom.dp)) {
            // after a crash or freeze, the one-tap report card sits under the hero (same item, so the section indexes hold)
            // and Now playing on the PC (MusicScreen.kt), owner only, only while the PC has a song
            item { Column(Modifier.rise(0, born)) { Hero(state, now, moment, open, ask); CrashCard(state, Modifier.padding(top = 12.dp)); if (!state.resident) MusicStrip(Modifier.padding(top = 12.dp)) } }
            item { Box(Modifier.rise(1, born)) { SectionHead("Situation", if (state.resident) "2" else "3") } }
            // the same blocks in every view, in the order the moment wants (keyed, so a change of view slides them)
            Moments.situation(moment.shown).forEachIndexed { i, b ->
                item(key = b.name) { Box(Modifier.animateItem().rise(2 + i, born)) { when (b) {
                    Moments.Block.Weather -> Box(Modifier.padding(bottom = 12.dp)) { WeatherPanel(state, now, scanning["weather"] == true, acts("weather", "weather"), open) }
                    else -> Row(Modifier.fillMaxWidth().height(IntrinsicSize.Max).padding(bottom = 12.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        if (!state.resident) PcPanel(state, scanning["pc"] == true, acts("pc", "PC"), Modifier.weight(1f).fillMaxHeight()) { open("pc") }
                        AlertsPanel(state, scanning["alerts"] == true, acts("alerts", "storm alerts"), Modifier.weight(1f).fillMaxHeight()) { open("alerts") }
                    }
                } } }
            }
            // StockMan at a glance (owner only, StockCard.kt): hidden on a resident's phone and when the PC has no StockMan
            if (!state.resident && state.stockThere) item(key = "stock") { Box(Modifier.animateItem().rise(4, born).padding(bottom = 12.dp)) {
                StockPanel(state, listOf(PanelAction("Refresh", G.Refresh) { state.loadStock(fresh = true) }, PanelAction("Ask about this", G.Spark) { ask("How is StockMan doing?") }))
            } }
            item { Box(Modifier.rise(4, born)) { SectionHead("Feeds", "2", Modifier.padding(top = 0.dp)) } }
            Moments.feeds(moment.shown).forEachIndexed { i, b ->
                item(key = b.name) { Box(Modifier.animateItem().rise(5 + i, born).padding(bottom = 12.dp)) { when (b) {
                    Moments.Block.News -> if (moment.shown == Moment.WindDown && !newsShown) FoldedNews(state.tiles["news"]?.text?.let(::stories).orEmpty().size) { newsShown = true }
                        else NewsPanel(state, scanning["news"] == true, acts("news", "headlines"), open, ask)
                    else -> ListsPanel(state, scanning["lists"] == true, acts("lists", "lists")) { open("lists") }
                } } }
            }
            item { Box(Modifier.rise(7, born)) { SectionHead("Quick actions") } }
            item { Box(Modifier.rise(8, born)) { QuickActions(state, moment.shown, ask, go) } }
        }
    }
}

// ---------- the hero: .hero ----------
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Hero(state: AppState, now: Long, moment: MomentNow, open: (String) -> Unit, ask: (String) -> Unit) {
    val p = LocalPalette.current
    val d = Date(now)
    val h = SimpleDateFormat("H", Locale.getDefault()).format(d).toInt()
    val w = state.weather
    Column(Modifier.fillMaxWidth().padding(start = 4.dp, end = 4.dp, top = 6.dp, bottom = 4.dp)) {
        // the greeting, and beside it the view Home is in (tap to pick another)
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text(when { h < 5 -> "Up late"; h < 12 -> "Good morning"; h < 18 -> "Good afternoon"; else -> "Good evening" }, Modifier.weight(1f), style = TextStyle(fontSize = 15.sp, color = p.mut))
            MomentTag(moment)
        }
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.Bottom) {
            Column(Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.Bottom) {
                    Text(SimpleDateFormat("h:mm", Locale.getDefault()).format(d), Modifier.alignByBaseline(),
                        style = TextStyle(fontSize = 76.sp, lineHeight = 72.sp, fontWeight = FontWeight.ExtraLight, letterSpacing = (-3.8).sp, color = p.ink, fontFeatureSettings = "tnum"), maxLines = 1, softWrap = false)
                    Spacer(Modifier.width(8.dp))
                    Text(SimpleDateFormat("a", Locale.getDefault()).format(d).uppercase(), Modifier.alignByBaseline(), style = monoStyle(15f, p.mut, FontWeight.Medium), maxLines = 1, softWrap = false)
                }
                Text(SimpleDateFormat("EEEE, MMMM d", Locale.getDefault()).format(d), style = TextStyle(fontSize = 15.sp, color = p.mut))
            }
            if (w != null) Column(Modifier.tap(scale = 0.95f) { open("weather@hero") }.expand("weather@hero").padding(start = 8.dp, bottom = 2.dp).semantics { contentDescription = "Weather ${w.temp}°, ${w.cond}. Open forecast"; role = Role.Button }, horizontalAlignment = Alignment.End) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    WxIcon(skyOf(w.cond), w.isDay, 30.dp, animate = rememberMotionOn())
                    Spacer(Modifier.width(6.dp))
                    Text("${w.temp ?: "–"}°", style = TextStyle(fontSize = 30.sp, fontWeight = FontWeight.Light, color = Sun))
                }
                // condition and the next sunrise/sunset on their own lines, so the clock never gets squeezed
                Text(w.cond.replaceFirstChar { it.uppercase() }, style = TextStyle(fontSize = 13.sp, color = p.mut), maxLines = 1, softWrap = false)
                sunNext(w, hmOf(now))?.let { Text(it, style = TextStyle(fontSize = 13.sp, color = p.mut), maxLines = 1, softWrap = false) }
            }
        }
        // the morning view leads with the drive: leave-by with a countdown, traffic, and rain in the hour you leave
        if (moment.shown == Moment.Morning) {
            val drive = remember(moment.leave, w, now / 60_000) { Moments.drive(moment.leave, w, now, WidgetFeed::clock) { SimpleDateFormat("yyyy-MM-dd'T'HH", Locale.US).format(Date(it)) } }
            if (drive != null) MomentCard(if (moment.leave?.trip == true) "Your trip" else "Your drive", G.Car, drive, moment.leave?.leaveAt, now, open, ask)
        }
        // winding down: tomorrow first, in place of the one-line brief (which comes back if there's nothing to say)
        val wind = if (moment.shown == Moment.WindDown) windDownLines(state, now, h) else emptyList()
        // before noon the full morning briefing (Briefing.kt); otherwise, or once it's put away, the one-line brief
        if (wind.isNotEmpty()) MomentCard(if (h < 5) "Winding down · later today" else "Winding down · tomorrow", G.Moon, wind, null, now, open, ask)
        else if (!MorningBriefing(state, now, open, ask)) BriefCard(when { h < 5 || h >= 17 -> "Tonight's brief"; h < 12 -> "This morning's brief"; else -> "This afternoon's brief" }, brief(state, h), onClick = { ask("How does my day look?") })
        // where you are (ContextCards.kt): the card for the saved place the phone is at
        HereCardView(state, now, ask)
        if (w?.alerts.orEmpty().isNotEmpty() || state.linked == false || w?.let { nextChange(it) }?.startsWith("rain") == false) FlowRow(Modifier.padding(top = 12.dp), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            val alerts = w?.alerts.orEmpty()
            // chips are for exceptions the panels below can't show at a glance: an active alert, a PC that can't be reached
            if (alerts.isNotEmpty()) Chip(alerts.first().event, Warn)
            if (state.linked == false) Chip("PC offline", Warn)
            // the third chip is what changes next, never a fact the panels below already show
            w?.let { nextChange(it) }?.takeIf { !it.startsWith("rain") || w.alerts.isNotEmpty() }?.let { Chip(it.replaceFirstChar { c -> c.uppercase() }, Sun) }
        }
    }
}

@Composable
private fun windDownLines(state: AppState, now: Long, h: Int): List<MomentLine> {
    val ctx = androidx.compose.ui.platform.LocalContext.current
    val rems = remember(now / 60_000) { runCatching { Reminders.all(ctx) }.getOrDefault(emptyList()).filter { it.on == Reminders.On.Leave }.map { it.title } }
    val pc = if (state.resident) null else pcNow(state, now).takeIf { it.live }
    return Moments.windDown(state.weather, state.trip, rems, pc?.hot.orEmpty(), now, h, WidgetFeed::clock)
}

// the brief: one or two plain sentences from what is on this screen, never invented
private fun brief(state: AppState, h: Int): String {
    val w = state.weather
    val parts = mutableListOf<String>()
    if (w != null) {
        val a = w.alerts.firstOrNull()
        val tonight = h >= 17 || h < 5
        parts += when {
            a != null -> "${a.event} is in effect" + (a.ends.takeIf { it.isNotBlank() }?.let { " until ${untilText(it)}" } ?: "") + "."
            // rain coming leads; otherwise the night or the day in a sentence (the chip below carries the next change)
            else -> nextChange(w)?.takeIf { it.startsWith("rain") }?.let { "${it.replaceFirstChar { c -> c.uppercase() }}." }
                ?: if (tonight) w.hours.take(12).filter { it.temp != null }.minByOrNull { it.temp!! }?.let { c -> "A quiet night, down to ${c.temp}° by ${hourName(c.time)}." } ?: ""
                   else w.today?.high?.let { "A quiet day, up to $it°." } ?: ""
        }
    }
    if (!state.resident) {
        val pc = pcNow(state, System.currentTimeMillis())
        parts += when {
            state.linked == false -> "Your PC is offline, so these are its last readings."
            !pc.live -> ""   // an old reading is not news
            pc.hot.isNotEmpty() -> "Your PC is working hard: " + pc.hot.joinToString(" and ") { "${it.first} ${it.second}%" } + "."
            else -> ""     // a healthy PC needs no sentence
        }
    }
    val g = WidgetSnapshot.groceryList(state.lists.map { it.name })?.let { n -> state.lists.firstOrNull { it.name == n } }
    if (g != null && g.count > 0) parts += "${g.count} thing${if (g.count == 1) " is" else "s are"} on your ${g.name} list."
    return parts.filter { it.isNotBlank() }.joinToString(" ").ifBlank { if (h < 12) "Getting this morning's picture from your PC…" else "Getting the latest from your PC…" }
}

// ---------- WX-01 ----------
@Composable
private fun WeatherPanel(state: AppState, now: Long, scanning: Boolean, actions: List<PanelAction>, open: (String) -> Unit) {
    val p = LocalPalette.current
    val w = state.weather
    val stale = w != null && now - w.at > 45 * 60_000
    Panel("WX-01", "Weather", Modifier.anchor("weather").expand("weather"), status = if (w == null) "Loading" else if (stale) "Not updated" else if (now - w.at < 2 * 60_000) "Live" else "", statusColor = if (stale || w == null) Sun else Good,
        age = w?.takeIf { now - it.at >= 2 * 60_000 }?.let { ago(it.at) } ?: "", onClick = { open("weather") }, actions = actions, lit = state.tags["weather"], scanning = scanning) {
        if (w == null) { SkelReading("the weather"); return@Panel }
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.Bottom) {
            Text("${w.temp ?: "–"}°", style = TextStyle(fontSize = 40.sp, lineHeight = 40.sp, fontWeight = FontWeight.Light, letterSpacing = (-1.6).sp, color = p.ink))
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f).padding(bottom = 2.dp)) {
                Text(w.cond.replaceFirstChar { it.uppercase() } + (w.feels?.takeIf { it != w.temp }?.let { ", feels $it°" } ?: ""), style = TextStyle(fontSize = 13.sp, color = p.ink), maxLines = 1, overflow = TextOverflow.Ellipsis)
                val night = tonightLow(w, java.util.Calendar.getInstance().get(java.util.Calendar.HOUR_OF_DAY))
                w.today?.let { Text(if (night != null) "Tonight ${night}° · tomorrow ${w.days.getOrNull(1)?.high ?: "–"}°" else "H ${it.high ?: "–"}° · L ${it.low ?: "–"}°", style = monoStyle(13f, p.mut)) }
            }
            WxIcon(skyOf(w.cond), w.isDay, 48.dp, animate = rememberMotionOn())
        }
        Facet(w, now)
        HourBars(w.hours.take(8).mapIndexed { i, h -> if (i == 0 && w.temp != null) h.copy(temp = w.temp) else h })
    }
}

// .facet: one line at a time, rolling up every few seconds
@Composable
private fun Facet(w: Weather, now: Long) {
    // the rolling line skips what is already on screen: feels-like is in the panel, sunrise is in the hero
    val lines = remember(w, hmOf(now) / 10) { glanceFacets(w, hmOf(now)).filterNot { it.startsWith("Sunrise") || it.startsWith("Sunset") || (it.startsWith("Tomorrow") && tonightLow(w, hmOf(now) / 60) != null) }
        .map { if (it.startsWith("Feels")) it.substringAfter(" · ", "").replaceFirstChar { c -> c.uppercase() } else it }.filter { it.isNotBlank() } }
    var i by remember(w) { mutableIntStateOf(0) }
    // moving text is under the user's control: it rolls only with system animations on, and a tap steps it and stops the roll
    val ctx = androidx.compose.ui.platform.LocalContext.current
    val motion = remember { android.provider.Settings.Global.getFloat(ctx.contentResolver, android.provider.Settings.Global.ANIMATOR_DURATION_SCALE, 1f) > 0f }
    var held by remember { mutableStateOf(false) }
    LaunchedEffect(w, lines.size, held) { if (!held) { i = 0; while (motion && lines.size > 1) { delay(3800); i = (i + 1) % lines.size } } }
    val line = lines.getOrNull(i % lines.size.coerceAtLeast(1)) ?: return
    Row(Modifier.padding(top = 8.dp, bottom = 10.dp).defaultMinSize(minHeight = 44.dp).fillMaxWidth().tap(kind = TICK, scale = 1f) { held = true; i = (i + 1) % lines.size.coerceAtLeast(1) }
        .semantics { contentDescription = "$line. Tap for the next detail" }, verticalAlignment = Alignment.CenterVertically) {
        AnimatedContent(line, transitionSpec = { (slideInVertically(tween(450)) { it } + fadeIn(tween(450))) togetherWith (slideOutVertically(tween(300)) { -it } + fadeOut(tween(250))) }, label = "facet") { s ->
            Row(verticalAlignment = Alignment.CenterVertically) {
                Glyph(facetGlyph(s), Sun, 16.dp)
                Spacer(Modifier.width(8.dp))
                Text(s, style = TextStyle(fontSize = 13.sp, color = Sun), maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}

// .hours: rain by hour as bars; tap one for its numbers (info focus), tap again to let go
@Composable
private fun HourBars(hours: List<Hour>) {
    if (hours.isEmpty()) return
    val p = LocalPalette.current
    var sel by remember(hours) { mutableIntStateOf(-1) }
    val grow = remember { Animatable(if (BarsGrown.done) 1f else 0f) }
    LaunchedEffect(Unit) { if (!BarsGrown.done) { delay(400); grow.animateTo(1f, tween(800, easing = FastOutSlowInEasing)); BarsGrown.done = true } }
    // the temperature of each hour over its bar, so a dry evening still reads at a glance
    Row(Modifier.fillMaxWidth().padding(bottom = 4.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        hours.forEachIndexed { k, h -> Text(h.temp?.let { "$it°" } ?: "", Modifier.weight(1f), style = monoStyle(10.5f, if (sel == k) p.ink else p.mut), textAlign = TextAlign.Center, maxLines = 1) }
    }
    // bar height follows the temperature (so a dry night still has a shape); blue bars are hours with a real chance of rain
    val temps = hours.mapNotNull { it.temp }
    val lo = temps.minOrNull() ?: 0; val span = ((temps.maxOrNull() ?: 0) - lo).coerceAtLeast(1)
    Row(Modifier.fillMaxWidth().height(46.dp), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.Bottom) {
        hours.forEachIndexed { k, h ->
            val r = (h.rain ?: 0).coerceIn(0, 100)
            val tall = h.temp?.let { 0.28f + 0.72f * (it - lo) / span } ?: 0.28f
            val dim by animateFloatAsState(if (sel >= 0 && sel != k) 0.35f else 1f, tween(250), label = "hb")
            Box(Modifier.weight(1f).fillMaxHeight().tap(kind = TICK, scale = 0.94f) { sel = if (sel == k) -1 else k }
                .semantics { contentDescription = "${hourName(h.time)}: ${r}% rain" + (h.temp?.let { ", $it°" } ?: "") }, contentAlignment = Alignment.BottomCenter) {
                Box(Modifier.fillMaxWidth().fillMaxHeight(tall * grow.value.coerceAtLeast(0.01f)).graphicsLayer { alpha = dim }.clip(RoundedCornerShape(4.dp))
                    .background(if (r >= 30) Brush.verticalGradient(listOf(RainBlue, RainBlue.copy(alpha = 0.35f))) else Brush.verticalGradient(listOf(p.accent.copy(alpha = 0.55f), p.accent.copy(alpha = 0.12f)))))
            }
        }
    }
    Row(Modifier.fillMaxWidth().padding(top = 6.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        hours.forEachIndexed { k, h ->
            Text(if (k == 0) "Now" else shortHour(h.time), Modifier.weight(1f), style = monoStyle(10.5f, if (sel == k) p.ink else p.fnt), textAlign = TextAlign.Center, maxLines = 1)
        }
    }
    AnimatedVisibility(sel >= 0, enter = expandVertically() + fadeIn(), exit = shrinkVertically() + fadeOut()) {
        val h = hours.getOrNull(sel.coerceAtLeast(0)) ?: return@AnimatedVisibility
        ReadoutBox {
            val d = (h.temp ?: 0) - (hours[0].temp ?: 0)
            Text(if (sel == 0) "Now" else hourName(h.time), style = monoStyle(12.5f, p.accent))
            h.temp?.let { Text("$it°", style = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.SemiBold, color = p.ink)) }
            Text(listOfNotNull(h.cond.lowercase().ifBlank { null }, if ((h.rain ?: 0) >= 30) "${h.rain}% rain" else "no rain",
                if (sel == 0 || d == 0) null else if (d < 0) "${-d}° colder" else "$d° warmer").joinToString(" · "),
                Modifier.weight(1f), style = TextStyle(fontSize = 13.sp, color = p.mut), maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}
private fun facetGlyph(s: String): G { val l = s.lowercase(); return when {
    "sunrise" in l || "sunset" in l || "uv" in l -> G.Sun; "wind" in l || "gust" in l -> G.Wind
    "rain" in l || "dry" in l || "humid" in l || "storm" in l -> G.Drop; "air" in l -> G.Wind; else -> G.Spark } }
private fun shortHour(t: String): String { val h = t.substringAfter('T').take(2).toIntOrNull() ?: return t; return "${if (h % 12 == 0) 12 else h % 12}${if (h < 12) "a" else "p"}" }

// ---------- SYS-02 ----------
@Composable
private fun PcPanel(state: AppState, scanning: Boolean, actions: List<PanelAction>, modifier: Modifier, onClick: () -> Unit) {
    val p = LocalPalette.current
    val t = state.tiles["pc"]
    val pc = pcNow(state, rememberNow())
    val m = pc.m.toMap()
    Panel("SYS-02", "Workshop PC", modifier.anchor("pc").expand("pc"), compact = true, age = t?.let { ago(it.at) } ?: "", status = when { state.linked == false -> "Offline"; m.isEmpty() -> "…"; !pc.live -> "Last seen"; pc.hot.isNotEmpty() -> "Busy"; else -> "OK" },
        statusColor = when { state.linked == false || pc.live && pc.hot.isNotEmpty() -> Warn; !pc.live -> p.mut; else -> Good }, onClick = onClick, actions = actions, lit = state.tags["pc"], scanning = scanning) {
        if (m.isEmpty()) { if (t == null) SkelGauges("the PC's load") else Text(plain(t.text).take(80), style = TextStyle(fontSize = 13.sp, color = p.mut), maxLines = 4); return@Panel }
        Row(Modifier.fillMaxWidth().graphicsLayer { alpha = if (pc.live) 1f else 0.45f }, horizontalArrangement = Arrangement.SpaceBetween) {
            val cpu = m["CPU"] ?: 0; val ram = m["RAM"] ?: 0
            ArcGauge(cpu / 100f, "$cpu%", "CPU", size = 72.dp, color = p.accent, hot = "CPU" in state.pcHot, animate = rememberMotionOn())
            ArcGauge(ram / 100f, "$ram%", "RAM", size = 72.dp, color = RamSeries, hot = "RAM" in state.pcHot, animate = rememberMotionOn())
        }
        val hist = state.pcHistory.mapNotNull { it.cpu }
        if (hist.size >= 2) AreaSpark(hist.takeLast(30), Modifier.padding(top = 12.dp).fillMaxWidth().height(34.dp))
        else m["GPU"]?.let { Text("GPU $it%", Modifier.padding(top = 12.dp), style = monoStyle(12f, if ("GPU" in state.pcHot) Warn else p.mut)) }
        val rows = statRows(t?.text.orEmpty()).toMap()
        val temp = rows["Cpu"]?.let { Regex("""(\d+)\s*°C""").find(it)?.groupValues?.get(1) }
        Row(Modifier.fillMaxWidth().padding(top = 8.dp)) {
            val gpu = m["GPU"]
            Text(if (hist.size >= 2 && gpu != null) "GPU $gpu%" + (temp?.let { " · CPU $it°C" } ?: "") else temp?.let { "CPU $it°C" } ?: "", Modifier.weight(1f), style = monoStyle(11.5f, if (hist.size >= 2 && "GPU" in state.pcHot) Warn else p.mut), maxLines = 1)

        }
    }
}

// .spark: a CPU line with a soft area under it
@Composable
fun AreaSpark(values: List<Int>, modifier: Modifier) {
    val p = LocalPalette.current
    Canvas(modifier) {
        val lo = values.min().toFloat(); val hi = values.max().toFloat()
        val span = (hi - lo).takeIf { it > 0f } ?: 1f
        val pts = values.mapIndexed { i, v -> Offset(size.width * i / (values.size - 1).coerceAtLeast(1), size.height * (22f - (v - lo) / span * 20f) / 24f) }
        val line = Path().apply { pts.forEachIndexed { i, o -> if (i == 0) moveTo(o.x, o.y) else lineTo(o.x, o.y) } }
        val area = Path().apply { addPath(line); lineTo(size.width, size.height); lineTo(0f, size.height); close() }
        drawPath(area, p.accent.copy(alpha = 0.12f))
        drawPath(line, p.accent, style = Stroke(1.6.dp.toPx(), cap = StrokeCap.Round))
    }
}

// keep the old name for screens that still draw a plain spark line
@Composable
fun Spark(values: List<Int>, color: Color, modifier: Modifier) = AreaSpark(values, modifier)

// ---------- ALR-03 ----------
@Composable
private fun AlertsPanel(state: AppState, scanning: Boolean, actions: List<PanelAction>, modifier: Modifier, onClick: () -> Unit) {
    val p = LocalPalette.current
    val alerts = state.weather?.alerts.orEmpty()
    val on = alerts.isNotEmpty()
    Panel("ALR-03", "Alerts", modifier.anchor("alerts").expand("alerts"), compact = true, status = if (on) "Active" else "Clear", statusColor = if (on) Warn else Good, age = state.weather?.let { ago(it.at) } ?: "",
        onClick = onClick, actions = actions, lit = state.tags["alerts"], scanning = scanning) {
        // clear: a calm check and one line, not a giant zero
        if (on) Text("${alerts.size}", style = TextStyle(fontSize = 34.sp, lineHeight = 34.sp, fontWeight = FontWeight.Light, letterSpacing = (-1.36).sp, color = Warn))
        else DrawIn(G.Check.d, Good, 30.dp, animate = rememberMotionOn())
        Text(if (on) alerts.first().event else "No storm alerts", Modifier.padding(top = 4.dp, bottom = 12.dp), style = TextStyle(fontSize = 13.sp, color = if (on) p.ink else p.mut), maxLines = 2, overflow = TextOverflow.Ellipsis)
        Spacer(Modifier.weight(1f))
        Text(if (on) alerts.first().ends.takeIf { it.isNotBlank() }?.let { "Until ${untilText(it)}" } ?: "In effect" else "Watching ${state.weather?.place?.substringBefore(',')?.ifBlank { null } ?: "your area"}",
            style = monoStyle(13f, p.mut), maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

// ---------- NWS-04 ----------
@Composable
private fun NewsPanel(state: AppState, scanning: Boolean, actions: List<PanelAction>, open: (String) -> Unit, ask: (String) -> Unit) {
    val p = LocalPalette.current
    val t = state.tiles["news"]
    val top = t?.text?.let(::stories).orEmpty()
    Panel("NWS-04", "Headlines", Modifier.anchor("news").expand("news"), status = if (top.isEmpty()) "…" else "", statusColor = p.accent, age = t?.let { ago(it.at) } ?: "",
        onClick = { open("news") }, actions = actions, lit = state.tags["news"], scanning = scanning) {
        if (top.isEmpty()) { if (t == null) SkelStories("headlines") else Text(plain(t.text), style = TextStyle(fontSize = 15.sp, lineHeight = 20.sp, color = p.ink), maxLines = 5, overflow = TextOverflow.Ellipsis) }
        top.take(3).forEachIndexed { i, s ->
            if (i > 0) Box(Modifier.fillMaxWidth().height(1.dp).background(p.line))
            Column(Modifier.fillMaxWidth().tap(scale = 0.98f) { ask("Tell me more about \"${s.title}\" (${s.source})") }.padding(top = if (i == 0) 0.dp else 10.dp, bottom = 10.dp)
                .semantics { contentDescription = "${s.source}: ${s.title}. Ask Jarvis about it"; role = Role.Button }) {
                Text(s.source.uppercase() + relTime(s.time).let { if (it.isNotBlank()) " · $it" else "" }, style = monoStyle(11f, lerp(p.mut, p.accent, 0.7f), track = 0.08f), maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(s.title, Modifier.padding(top = 3.dp), style = TextStyle(fontSize = 15.sp, lineHeight = 20.25.sp, color = p.ink), maxLines = 3, overflow = TextOverflow.Ellipsis)
            }
        }
        PanelFoot("Tap a story to ask Jarvis", "All stories ›")
    }
}

/** "2026-12-08 01:23 UTC" → "2h ago"; anything else as it came. */
fun relTime(t: String): String {
    val m = Regex("""(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})""").find(t) ?: return t
    val at = runCatching { java.time.LocalDateTime.parse("${m.groupValues[1]}T${m.groupValues[2]}").toInstant(java.time.ZoneOffset.UTC).toEpochMilli() }.getOrNull() ?: return t
    val min = ((System.currentTimeMillis() - at) / 60000).coerceAtLeast(0)
    return when { min < 1 -> "just now"; min < 60 -> "${min}m ago"; min < 1440 -> "${min / 60}h ago"; else -> "${min / 1440}d ago" }
}

// ---------- LST-05 ----------
@Composable
private fun ListsPanel(state: AppState, scanning: Boolean, actions: List<PanelAction>, onClick: () -> Unit) {
    val p = LocalPalette.current
    val t = state.tiles["lists"]
    val lines = t?.text?.let(::plain)?.lines()?.map { it.trim().trimStart('-', '•', '*').trim() }?.filter { it.isNotEmpty() }.orEmpty()
    Panel("LST-05", "Lists", Modifier.anchor("lists").expand("lists"), status = if (t == null) "…" else "", statusColor = Good, age = t?.let { ago(it.at) } ?: "",
        onClick = onClick, actions = actions, lit = state.tags["lists"], scanning = scanning) {
        if (state.lists.isNotEmpty()) state.lists.take(4).forEachIndexed { i, l ->
            if (i > 0) Box(Modifier.fillMaxWidth().height(1.dp).background(p.line))
            Row(Modifier.fillMaxWidth().padding(vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                Glyph(if (l.name.contains("grocer", true) || l.name.contains("shop", true)) G.Cart else G.List, p.mut, 16.dp)
                Spacer(Modifier.width(10.dp))
                Text(l.name.replaceFirstChar { it.uppercase() }, Modifier.weight(1f), style = TextStyle(fontSize = 15.sp, color = p.ink), maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text("${l.count} item${if (l.count == 1) "" else "s"}", style = monoStyle(12.5f, p.mut))
            }
        } else if (lines.isEmpty()) { if (t == null) SkelRows("your lists") else Text("Nothing on your lists.", style = TextStyle(fontSize = 14.sp, color = p.mut)); return@Panel }
        else Text(lines.take(3).joinToString(" · "), style = TextStyle(fontSize = 14.sp, lineHeight = 19.sp, color = p.ink), maxLines = 3, overflow = TextOverflow.Ellipsis)
        if (state.lists.size > 4) PanelFoot("+${state.lists.size - 4} more list${if (state.lists.size == 5) "" else "s"}", "Open ›")
    }
}

// ---------- .qa ----------
@Composable
private fun QuickActions(state: AppState, moment: Moment, ask: (String) -> Unit, go: (Tab) -> Unit) {
    val grocery = WidgetSnapshot.groceryList(state.lists.map { it.name })
    val toList = { mode: String -> WidgetNav.listMode = mode; WidgetNav.list = grocery; go(Tab.Do) }
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        // each row is as tall as its tallest card, so labels sit on one baseline
        Row(Modifier.height(androidx.compose.foundation.layout.IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            // the first two questions follow the moment (Moments.quick)
            Moments.quick(moment, state.resident).forEach { (g, q) -> QuickAction(g, q, Modifier.weight(1f)) { ask(q) } }
        }
        Row(Modifier.height(androidx.compose.foundation.layout.IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            QuickAction(G.Cart, "Add to groceries", Modifier.weight(1f)) { toList("add") }
            if (state.resident) QuickAction(G.List, "Open my lists", Modifier.weight(1f)) { WidgetNav.list = null; go(Tab.Do) }
            else QuickAction(G.Scan, "Scan a receipt", Modifier.weight(1f)) { toList("scan") }
        }
    }
}

// tile previews are plain: markdown marks would show as symbols in a clamped preview
fun plain(t: String) = t.replace(Regex("""\*\*|__|`"""), "").replace(Regex("""(?m)^\s*#{1,4}\s+"""), "").replace(Regex("""\[([^\]]+)\]\((https?:[^)]+)\)"""), "$1")

/** One reading of the PC for every place that shows it: the numbers, which are over the limit, and whether it is fresh. */
data class PcNow(val m: List<Pair<String, Int>>, val hot: List<Pair<String, Int>>, val live: Boolean, val age: String)
fun pcNow(state: AppState, now: Long): PcNow {
    val t = state.tiles["pc"]
    val m = t?.let { meters(it.text) }.orEmpty()
    return PcNow(m, m.filter { it.first in state.pcHot }, t != null && state.linked != false && now - t.at < PC_FRESH_MS, t?.let { ago(it.at) } ?: "")
}

/** What changes next in the weather: rain coming, or tomorrow much warmer or cooler. Null when nothing does. */
fun nextChange(w: Weather): String? {
    w.hours.drop(1).firstOrNull { (it.rain ?: 0) >= 30 }?.let { return "rain likely around ${hourName(it.time)}" }
    val t0 = w.days.getOrNull(0)?.high; val t1 = w.days.getOrNull(1)?.high
    if (t0 != null && t1 != null && kotlin.math.abs(t1 - t0) >= 6) return "tomorrow ${kotlin.math.abs(t1 - t0)}° ${if (t1 < t0) "cooler" else "warmer"}"
    return null
}

/** Home's hour bars grow in once per app run, not again every time they scroll back into view. */
object BarsGrown { var done = false }
