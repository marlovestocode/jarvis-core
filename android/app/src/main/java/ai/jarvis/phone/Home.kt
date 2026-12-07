package ai.jarvis.phone
import kotlinx.coroutines.launch
import androidx.compose.animation.togetherWith
import androidx.compose.ui.draw.clip
import androidx.compose.foundation.border
import androidx.compose.foundation.background

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

val TILE_NAMES = mapOf("pc" to "PC health", "alerts" to "Storm alerts", "news" to "Headlines", "lists" to "Lists")
val TILE_ICONS = mapOf("pc" to Ic.Cpu, "alerts" to Ic.Alert, "news" to Ic.News, "lists" to Ic.List)

@Composable
fun rememberNow(): Long {
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(Unit) { while (true) { delay(1000L - System.currentTimeMillis() % 1000L); now = System.currentTimeMillis() } }
    return now
}

@OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)
@Composable
fun HomeScreen(state: AppState, list: LazyListState, top: Int, bottom: Int, open: (String) -> Unit, ask: (String) -> Unit) {
    val now = rememberNow()
    val born = remember { System.currentTimeMillis() }
    val p = LocalPalette.current
    val scope = androidx.compose.runtime.rememberCoroutineScope()
    var refreshing by remember { androidx.compose.runtime.mutableStateOf(false) }
    val pull = androidx.compose.material3.pulltorefresh.rememberPullToRefreshState()
    // pull down to refresh every card at once; each card says what changed as its answer arrives
    androidx.compose.material3.pulltorefresh.PullToRefreshBox(refreshing, onRefresh = {
        refreshing = true; state.refresh(); scope.launch { kotlinx.coroutines.delay(1200); refreshing = false }
    }, state = pull, indicator = {
        androidx.compose.material3.pulltorefresh.PullToRefreshDefaults.Indicator(pull, refreshing, Modifier.align(Alignment.TopCenter).padding(top = top.dp), containerColor = p.bar, color = p.accentSoft)
    }) {
    LazyColumn(Modifier.fillMaxSize(), state = list, contentPadding = PaddingValues(start = 18.dp, end = 18.dp, top = top.dp, bottom = bottom.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
        item { Box(Modifier.rise(0, born)) { Hero(state, now) { open("weather@hero") } } }
        item {
            Row(Modifier.rise(1, born), horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                WeatherTile(state.weather, state.tags["weather"], Modifier.weight(1f)) { open("weather") }
                if (!state.resident) PcTile(state.tiles["pc"], state.tags["pc"], Modifier.weight(1f)) { open("pc") }
            }
        }
        item { Box(Modifier.rise(2, born)) { TextTile("alerts", state.tiles["alerts"], state.tags["alerts"], tint = if (state.weather?.alerts?.isNotEmpty() == true) Warn else null) { open("alerts") } } }
        item { Box(Modifier.rise(3, born)) { AskTile("How does my day look?") { ask(it) } } }
        item { Box(Modifier.rise(4, born)) { TextTile("news", state.tiles["news"], state.tags["news"], lines = 6) { open("news") } } }
        item { Box(Modifier.rise(5, born)) { TextTile("lists", state.tiles["lists"], state.tags["lists"], lines = 5) { open("lists") } } }
        item { Spacer(Modifier.height(8.dp)) }
    }
    }
}

@Composable
private fun Hero(state: AppState, now: Long, onWeather: () -> Unit) {
    val p = LocalPalette.current
    val d = Date(now)
    val h = SimpleDateFormat("H", Locale.getDefault()).format(d).toInt()
    Column {
        Label(when { h < 5 -> "Late night"; h < 12 -> "Good morning"; h < 18 -> "Good afternoon"; else -> "Good evening" }, color = p.accentSoft)
        Spacer(Modifier.height(10.dp))
        Glass(Modifier.expand("weather@hero").fillMaxWidth(), onClick = onWeather, pad = 22.dp, radius = 30.dp) {
            Row(verticalAlignment = Alignment.Bottom) {
                Column(Modifier.weight(1f)) {
                    Row(verticalAlignment = Alignment.Bottom) {
                        Text(SimpleDateFormat("h:mm", Locale.getDefault()).format(d), style = MaterialTheme.typography.displayLarge, maxLines = 1)
                        Text(SimpleDateFormat(" a", Locale.getDefault()).format(d).lowercase(), style = MaterialTheme.typography.titleMedium.copy(color = Muted, fontWeight = FontWeight.Normal), modifier = Modifier.padding(bottom = 12.dp))
                    }
                    Text(SimpleDateFormat("EEEE, MMMM d", Locale.getDefault()).format(d), style = MaterialTheme.typography.bodyMedium)
                }
                state.weather?.let { w ->
                    Column(horizontalAlignment = Alignment.End) {
                        Text("${w.temp ?: "–"}°", style = MaterialTheme.typography.displayMedium.copy(color = Sun))
                        Text(w.cond.replaceFirstChar { it.uppercase() }, style = MaterialTheme.typography.bodyMedium, maxLines = 1)
                    }
                }
            }
            Spacer(Modifier.height(18.dp))
            HudLine()
            Spacer(Modifier.height(14.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                val alerts = state.weather?.alerts.orEmpty()
                if (state.weather != null) Pill(if (alerts.isEmpty()) "No alerts" else alerts.first().event, if (alerts.isEmpty()) Good else Warn)
                state.weather?.let { w -> sunNext(w, h * 60 + SimpleDateFormat("m", Locale.getDefault()).format(d).toInt())?.let { Pill(it, Sun) } }
                Pill(when (state.linked) { true -> "Linked"; false -> "PC unreachable"; null -> "Linking…" }, if (state.linked == false) Warn else p.accent)
            }
        }
    }
}

@Composable
private fun TileHead(icon: Ic, name: String, at: Long?, color: Color = Muted, tag: Pair<String, Long>? = null) {
    val p = LocalPalette.current
    val now = rememberNow()
    // what just changed shows as a lit tag for a few seconds, then the card goes back to how old its data is
    val fresh = tag != null && now - tag.second < 5000
    Row(verticalAlignment = Alignment.CenterVertically) {
        Icon(icon, color, 16.dp)
        Spacer(Modifier.width(8.dp))
        // the name keeps its full width; the tag or age gets what is left (a half-width card cut "WEATHER" to "WETH")
        Label(name, color = color)
        Spacer(Modifier.width(6.dp))
        androidx.compose.animation.AnimatedContent(fresh, Modifier.weight(1f), contentAlignment = Alignment.CenterEnd, transitionSpec = { androidx.compose.animation.fadeIn(androidx.compose.animation.core.tween(250)) togetherWith androidx.compose.animation.fadeOut(androidx.compose.animation.core.tween(200)) }, label = "tag") { lit ->
            if (lit && tag != null) Text(tag.first, Modifier.clip(androidx.compose.foundation.shape.RoundedCornerShape(50)).background(p.accent.copy(alpha = 0.16f))
                .border(0.6.dp, p.accent.copy(alpha = 0.5f), androidx.compose.foundation.shape.RoundedCornerShape(50)).padding(horizontal = 8.dp, vertical = 2.dp),
                style = MaterialTheme.typography.labelSmall.copy(color = p.accentSoft, letterSpacing = 0.6.sp), maxLines = 1, overflow = TextOverflow.Ellipsis)
            else if (at != null) Text(ago(at), style = MaterialTheme.typography.labelSmall.copy(color = Faint), maxLines = 1)
        }
    }
}

@Composable
private fun WeatherTile(w: Weather?, tag: Pair<String, Long>?, modifier: Modifier, onClick: () -> Unit) {
    Glass(modifier.anchor("weather").expand("weather").height(176.dp), onClick = onClick, tint = Sun, lit = tag) {
        TileHead(Ic.Cloud, "Weather", w?.at, Sun.copy(alpha = 0.9f), tag)
        Spacer(Modifier.height(10.dp))
        if (w == null) { Text("Loading…", style = MaterialTheme.typography.bodyMedium); return@Glass }
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("${w.temp ?: "–"}°", style = MaterialTheme.typography.displayMedium.copy(fontSize = 34.sp), maxLines = 1)
            Spacer(Modifier.width(8.dp))
            Column {
                Text(w.cond.replaceFirstChar { it.uppercase() }, style = MaterialTheme.typography.bodyMedium.copy(fontSize = 12.sp, color = Ink), maxLines = 1, overflow = TextOverflow.Ellipsis)
                // high over low in short form: "H 74° L 60°" did not fit beside the temperature at large text sizes
                w.today?.let { Text("${it.high ?: "–"}° / ${it.low ?: "–"}°", style = MaterialTheme.typography.labelMedium.copy(fontSize = 11.sp, color = Muted), maxLines = 1, softWrap = false) }
            }
        }
        Spacer(Modifier.height(4.dp))
        Facets(w)
        Spacer(Modifier.height(4.dp))
        // the strip takes whatever height is left, so its hour names are never cut off at the bottom
        HourStrip(w.hours.take(8), Modifier.weight(1f))
    }
}

// One line at a time from glanceFacets, rolling up every few seconds, so the card says more without growing.
// New weather (or new lines from the PC) starts again at the first, most useful line.
@Composable
private fun Facets(w: Weather) {
    val now = rememberNow()
    val d = Date(now)
    val hm = SimpleDateFormat("H", Locale.getDefault()).format(d).toInt() * 60 + SimpleDateFormat("m", Locale.getDefault()).format(d).toInt()
    val lines = remember(w, hm / 10) { glanceFacets(w, hm) }
    var i by remember(w) { androidx.compose.runtime.mutableIntStateOf(0) }
    LaunchedEffect(w, lines.size) { i = 0; while (lines.size > 1) { delay(3800); i = (i + 1) % lines.size } }
    val line = lines.getOrNull(i % lines.size.coerceAtLeast(1)) ?: return
    Row(verticalAlignment = Alignment.CenterVertically) {
        // which line of how many, as a column of small ticks
        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            lines.indices.take(6).forEach { k -> Box(Modifier.width(2.dp).height(3.dp).clip(androidx.compose.foundation.shape.RoundedCornerShape(1.dp)).background(if (k == i % lines.size) Sun else Faint.copy(alpha = 0.4f))) }
        }
        Spacer(Modifier.width(6.dp))
        androidx.compose.animation.AnimatedContent(line, transitionSpec = {
            (androidx.compose.animation.slideInVertically(androidx.compose.animation.core.tween(320)) { it / 2 } + androidx.compose.animation.fadeIn(androidx.compose.animation.core.tween(320))) togetherWith
                (androidx.compose.animation.slideOutVertically(androidx.compose.animation.core.tween(240)) { -it / 2 } + androidx.compose.animation.fadeOut(androidx.compose.animation.core.tween(200)))
        }, label = "facet") { s ->
            Text(s, style = MaterialTheme.typography.bodyMedium.copy(fontSize = 12.sp, lineHeight = 15.sp, color = Sun.copy(alpha = 0.92f)), maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
    }
}

// The next hours at a glance: rain chance as bars, temperature as a line over them, with the first and last hour named.
@Composable
private fun HourStrip(hours: List<Hour>, modifier: Modifier) {
    if (hours.size < 2) return
    val temps = hours.map { it.temp }
    val known = temps.filterNotNull()
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.Bottom) {
    Canvas(Modifier.fillMaxWidth().weight(1f, fill = false).height(30.dp)) {
        val n = hours.size; val step = size.width / n; val bw = (step * 0.42f).coerceAtMost(7.dp.toPx())
        hours.forEachIndexed { k, h ->
            val r = (h.rain ?: 0).coerceIn(0, 100)
            val bh = (size.height * 0.55f) * r / 100f
            val x = step * (k + 0.5f)
            drawRoundRect(Faint.copy(alpha = 0.18f), Offset(x - bw / 2, size.height * 0.45f), androidx.compose.ui.geometry.Size(bw, size.height * 0.55f), androidx.compose.ui.geometry.CornerRadius(2.dp.toPx()))
            if (r > 0) drawRoundRect(Rain.copy(alpha = 0.45f + 0.5f * r / 100f), Offset(x - bw / 2, size.height - bh), androidx.compose.ui.geometry.Size(bw, bh), androidx.compose.ui.geometry.CornerRadius(2.dp.toPx()))
        }
        if (known.size >= 2) {
            val lo = known.min().toFloat(); val hi = known.max().toFloat().coerceAtLeast(lo + 1)
            val path = Path(); var started = false
            temps.forEachIndexed { k, t ->
                if (t == null) return@forEachIndexed
                val x = step * (k + 0.5f); val y = 3.dp.toPx() + (size.height * 0.4f) * (1 - (t - lo) / (hi - lo))
                if (!started) { path.moveTo(x, y); started = true; drawCircle(Sun, 2.5.dp.toPx(), Offset(x, y)) } else path.lineTo(x, y)
            }
            drawPath(path, Brush.horizontalGradient(listOf(Sun, Sun.copy(alpha = 0.35f))), style = Stroke(1.8.dp.toPx(), cap = StrokeCap.Round))
        }
    }
    Row(Modifier.fillMaxWidth()) {
        Text("Now", style = MaterialTheme.typography.labelSmall.copy(fontSize = 9.sp, color = Faint), maxLines = 1)
        Spacer(Modifier.weight(1f))
        Text(hourName(hours.last().time), style = MaterialTheme.typography.labelSmall.copy(fontSize = 9.sp, color = Faint), maxLines = 1)
    }
    }
}

@Composable
fun Spark(values: List<Int>, color: Color, modifier: Modifier) {
    if (values.size < 2) return
    Canvas(modifier) {
        val lo = values.min().toFloat(); val hi = values.max().toFloat().coerceAtLeast(lo + 1)
        val path = Path()
        values.forEachIndexed { i, v ->
            val x = size.width * i / (values.size - 1); val y = size.height * (1 - (v - lo) / (hi - lo))
            if (i == 0) path.moveTo(x, y) else path.lineTo(x, y)
        }
        drawPath(path, Brush.horizontalGradient(listOf(color.copy(alpha = 0.2f), color)), style = Stroke(2.dp.toPx(), cap = StrokeCap.Round))
        drawCircle(color, 3.dp.toPx(), Offset(0f, size.height * (1 - (values[0] - lo) / (hi - lo))))
    }
}

@Composable
private fun PcTile(t: Tile?, tag: Pair<String, Long>?, modifier: Modifier, onClick: () -> Unit) {
    val p = LocalPalette.current
    Glass(modifier.anchor("pc").expand("pc").height(176.dp), onClick = onClick, lit = tag) {
        TileHead(Ic.Cpu, "PC health", t?.at, tag = tag)
        Spacer(Modifier.weight(1f))
        val m = t?.let { meters(it.text) }.orEmpty()
        if (m.isEmpty()) Text(if (t == null) "Loading…" else t.text, style = MaterialTheme.typography.bodyMedium, maxLines = 4)
        else {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceEvenly) { m.take(2).forEach { (k, v) -> Ring(k, v, 54.dp, if (v > 85) Warn else p.accent) } }
            Spacer(Modifier.height(8.dp))
            val high = m.filter { it.second > 85 }.map { it.first }
            val gpu = m.firstOrNull { it.first == "GPU" }?.second
            Text(if (high.isEmpty()) "All normal" + (gpu?.let { " · GPU $it%" } ?: "") else "${high.joinToString(" and ")} high · " + m.first { it.first == high.first() }.second + "%",
                style = MaterialTheme.typography.bodyMedium.copy(fontSize = 12.sp, color = if (high.isEmpty()) Good else Warn), maxLines = 1, modifier = Modifier.fillMaxWidth(), textAlign = androidx.compose.ui.text.style.TextAlign.Center)
        }
        Spacer(Modifier.weight(1f))
    }
}

@Composable
private fun TextTile(kind: String, t: Tile?, tag: Pair<String, Long>?, lines: Int = 3, tint: Color? = null, onClick: () -> Unit) {
    Glass(Modifier.anchor(kind).expand(kind).fillMaxWidth(), onClick = onClick, tint = tint, lit = tag) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.weight(1f)) { TileHead(TILE_ICONS[kind] ?: Ic.Spark, TILE_NAMES[kind] ?: kind, t?.at, tint ?: Muted, tag) }
            Spacer(Modifier.width(8.dp))
            Icon(Ic.Chevron, Faint, 14.dp)
        }
        Spacer(Modifier.height(10.dp))
        val top = if (kind == "news") t?.text?.let(::stories).orEmpty().take(3) else emptyList()
        if (top.isNotEmpty()) Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            top.forEach { s ->
                Column {
                    Text(s.source.uppercase() + (if (s.time.isNotBlank()) "  ·  " + s.time else ""), style = MaterialTheme.typography.labelSmall.copy(color = LocalPalette.current.accentSoft.copy(alpha = 0.8f), letterSpacing = 1.sp), maxLines = 1)
                    Text(s.title, style = MaterialTheme.typography.bodyLarge.copy(fontSize = 15.sp, lineHeight = 20.sp, color = Ink), maxLines = 2, overflow = TextOverflow.Ellipsis)
                }
            }
        } else Text(t?.text?.let(::plain) ?: "Loading…", style = MaterialTheme.typography.bodyLarge.copy(fontSize = 15.sp, lineHeight = 21.sp, color = Ink.copy(alpha = 0.88f)), maxLines = lines, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
private fun AskTile(q: String, ask: (String) -> Unit) {
    val p = LocalPalette.current
    Glass(Modifier.fillMaxWidth(), onClick = { ask(q) }, tint = p.accent) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(Ic.Spark, p.accentSoft, 18.dp)
            Spacer(Modifier.width(12.dp))
            Text(q, style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f))
            Icon(Ic.Chevron, p.accentSoft, 16.dp)
        }
    }
}

// tile previews are plain: markdown marks would show as symbols in a clamped preview
fun plain(t: String) = t.replace(Regex("""\*\*|__|`"""), "").replace(Regex("""(?m)^\s*#{1,4}\s+"""), "").replace(Regex("""\[([^\]]+)\]\((https?:[^)]+)\)"""), "$1")
