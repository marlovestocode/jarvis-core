package ai.jarvis.phone

import androidx.compose.material3.minimumInteractiveComponentSize
import android.graphics.BitmapFactory
import android.util.LruCache
import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import kotlin.math.floor

// The radar card on the Weather page and the full-screen map it opens. The data and drawing are in RadarArt.kt; the endpoints
// (POST /api/radar, POST /api/map { layer: 'radar', ..., t }) are described there. Nothing here talks to anything but the PC.

private const val CARD_Z = 7.2f          // about 250 miles across on the card
private val US_MIDDLE = 39.0 to -97.0

/** What the card knows: still asking, radar on, the PC is too old for radar, the PC said no radar here, or the PC is away. */
private enum class RadarStatus { Loading, On, NeedsPc, NoCoverage, Away }

private class RadarTiles(val scope: CoroutineScope, val state: AppState) {
    val cache = LruCache<String, ImageBitmap>(320)
    val inflight = HashSet<String>()
    val missing = HashSet<String>()
    val gate = Semaphore(6)
    @Volatile var pauseUntil = 0L
    var version by mutableIntStateOf(0)
    var refused by mutableStateOf(false)     // the PC answered 400 to a radar tile: it has no radar layer yet

    fun road(z: Int, x: Int, y: Int) = get("road/$z/$x/$y") { state.mapTile("road", z, x, y) }
    fun radar(t: Long): (Int, Int, Int) -> ImageBitmap? = { z, x, y -> if (refused) null else get("r$t/$z/$x/$y") { state.radarTile(t, z, x, y) } }
    fun settled(t: Long, z: Int, x: Int, y: Int) = "r$t/$z/$x/$y".let { cache.get(it) != null || it in missing } || refused

    private fun get(key: String, fetch: suspend () -> ByteArray): ImageBitmap? {
        cache.get(key)?.let { return it }
        if (key in inflight || key in missing || System.currentTimeMillis() < pauseUntil) return null
        inflight.add(key)
        scope.launch {
            val got = gate.withPermit { runCatching { fetch() } }
            val status = (got.exceptionOrNull() as? ApiError)?.status
            // the PC said slow down: wait and ask again later, never mark the tile missing
            if (status == 429) { pauseUntil = System.currentTimeMillis() + 10_000; inflight.remove(key); return@launch }
            if (status == 400 && key.startsWith("r")) refused = true
            val bmp = got.getOrNull()?.let { b -> withContext(Dispatchers.Default) { BitmapFactory.decodeByteArray(b, 0, b.size)?.asImageBitmap() } }
            inflight.remove(key)
            if (bmp != null) cache.put(key, bmp) else missing.add(key)
            version++
        }
        return null
    }
}

/** The playback: playing or held on a frame the owner picked; sec is the playback clock. */
private class RadarPlayer {
    var playing by mutableStateOf(true)
    var held by mutableIntStateOf(-1)    // -1: the newest
    var sec by mutableFloatStateOf(0f)
    var shown by mutableIntStateOf(-1)   // the frame the map drew last, and its blend toward the next
    var mix by mutableFloatStateOf(0f)
}

@Composable
fun RadarCard(state: AppState) {
    val scope = rememberCoroutineScope()
    val tiles = remember { RadarTiles(scope, state) }
    val player = remember { RadarPlayer() }
    var info by remember { mutableStateOf<RadarInfo?>(null) }
    var status by remember { mutableStateOf(RadarStatus.Loading) }
    var open by remember { mutableStateOf(false) }
    // the radar refreshes every 5 minutes while the page is open (a new frame comes every few minutes)
    LaunchedEffect(Unit) {
        while (true) {
            runCatching { state.radar() }.onSuccess { j ->
                val r = RadarInfo.parse(j)
                if (r != null) info = r
                status = when { r == null -> if (info != null) RadarStatus.On else RadarStatus.Away; r.times.isEmpty() -> RadarStatus.NoCoverage; else -> RadarStatus.On }
            }.onFailure { e -> status = when { (e as? ApiError)?.status == 404 -> RadarStatus.NeedsPc; info != null -> RadarStatus.On; else -> RadarStatus.Away } }
            delay(5 * 60_000L)
        }
    }
    // the playback clock lives here, once, so the card and the full-screen map stay on the same frame
    val motion = rememberMotionOn()
    LaunchedEffect(motion) { if (!motion) player.playing = false }   // with animations off the card holds the newest frame
    LaunchedEffect(player.playing, motion) {
        if (!player.playing || !motion) return@LaunchedEffect
        val base = player.sec; val start = withFrameNanos { it }
        while (true) withFrameNanos { player.sec = base + (it - start) / 1e9f }
    }
    val st = if (tiles.refused) RadarStatus.NeedsPc else status
    val home = info?.home ?: state.home
    val p = LocalPalette.current
    val now = rememberNow()

    Glass(Modifier.fillMaxWidth(), pad = 0.dp) {
        val times = if (st == RadarStatus.On) info?.times.orEmpty() else emptyList()
        val i = player.shown.takeIf { it in times.indices } ?: times.lastIndex
        Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 14.dp, bottom = 10.dp), verticalAlignment = Alignment.CenterVertically) {
            Label("Radar", Modifier.weight(1f))
            times.getOrNull(i)?.let { t -> Text(clockOf(t) + "  ·  " + RadarMath.ago(t, now), style = monoStyle(11f, if (i == times.lastIndex) p.ink else Sun)) }
        }
        Box(Modifier.fillMaxWidth().height(240.dp).clipToBounds()
            .clickable(remember { MutableInteractionSource() }, null) { open = true }
            .semantics { contentDescription = "Radar map. Tap to open it full screen." }) {
            RadarMap(tiles, player, info?.takeIf { st == RadarStatus.On }, home, interactive = false, startZ = CARD_Z)
            Glyph(G.Scan, Color.White.copy(alpha = 0.75f), 18.dp, Modifier.align(Alignment.TopEnd).padding(10.dp))
        }
        Column(Modifier.padding(horizontal = 16.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            if (times.size > 1) RadarControls(player, times, tiles)
            val line = when (st) {
                RadarStatus.Loading -> "Asking your PC for the radar…"
                RadarStatus.NeedsPc -> "The radar frames need the Jarvis update on your PC. The map is ready for them."
                RadarStatus.NoCoverage -> "Radar covers the US only."
                RadarStatus.Away -> "Your PC isn't answering, so there is no radar right now."
                RadarStatus.On -> RadarMath.headline(info?.cells.orEmpty(), home) ?: if (info?.cells.isNullOrEmpty()) "No storms near you." else "No storms headed your way."
            }
            Text(line, style = MaterialTheme.typography.bodyMedium.copy(fontSize = 14.sp, color = if (st == RadarStatus.On && ("here in" in line || "over you" in line)) Sun else p.ink))
            if (st == RadarStatus.On) RadarLegend(info?.source ?: "")
        }
    }
    if (open) RadarFull(tiles, player, info?.takeIf { st == RadarStatus.On }, home, st) { open = false }
}

/** The frame on show and the blend toward the next. */
private fun frameOf(player: RadarPlayer, n: Int): Pair<Int, Float> = when {
    n == 0 -> 0 to 0f
    !player.playing -> (if (player.held in 0 until n) player.held else n - 1) to 0f
    else -> RadarMath.play(n, player.sec.toDouble())
}

private val CLOCK = java.text.SimpleDateFormat("h:mm a", java.util.Locale.US)
private fun clockOf(t: Long) = CLOCK.format(java.util.Date(t))

/**
 * The map itself. interactive: drag and pinch (the full-screen view); the card's map stays put. Plays only frames whose tiles
 * have all come in, so the loop never flashes an empty frame.
 */
@Composable
private fun RadarMap(tiles: RadarTiles, player: RadarPlayer, info: RadarInfo?, home: Pair<Double, Double>?, interactive: Boolean, startZ: Float, recenter: Int = 0) {
    val k = LocalDensity.current.density / 1.6f
    val accent = LocalPalette.current.accent
    val motion = rememberMotionOn()
    var size by remember { mutableStateOf(IntSize(1, 1)) }
    val centre = home ?: US_MIDDLE
    val z0 = if (home == null) 3.6f else startZ
    var view by remember { mutableStateOf<RadarView?>(null) }
    LaunchedEffect(size, centre, recenter) { if (size.width > 1) view = RadarView(centre.first, centre.second, z0, size.width.toFloat(), size.height.toFloat(), k) }

    val pulse = if (motion) rememberInfiniteTransition(label = "radar").animateFloat(0f, 1f, infiniteRepeatable(tween(2600, easing = LinearEasing), RepeatMode.Restart), label = "pulse").value else 0f

    val v = view
    val times = info?.times.orEmpty()
    val radarZ = v?.let { floor(it.z).toInt().coerceIn(2, info?.zMax ?: 10) } ?: 2
    // ask for every frame's tiles over this view, newest first, so the loop fills in from the present backwards
    LaunchedEffect(v?.lat, v?.lon, radarZ, times) {
        if (v == null) return@LaunchedEffect
        delay(120)   // a pan settles first
        for (t in times.reversed()) for ((_, x, y) in v.tiles(radarZ)) tiles.radar(t)(radarZ, x, y)
    }
    @Suppress("UNUSED_EXPRESSION") tiles.version
    val ready = times.indices.filter { j -> v != null && v.tiles(radarZ).all { (_, x, y) -> tiles.settled(times[j], radarZ, x, y) } }
    val playable = ready.ifEmpty { listOfNotNull(times.lastIndex.takeIf { it >= 0 }) }
    val (pi, f) = frameOf(player, playable.size)
    val a = if (player.playing) playable.getOrNull(pi) else (if (player.held in times.indices) player.held else times.lastIndex)
    val b = if (player.playing && f > 0f) playable.getOrNull(pi + 1) else null
    SideEffect { player.shown = a ?: -1; player.mix = if (b != null) f else 0f }

    Canvas(Modifier.fillMaxSize().clipToBounds().background(Color(0xFF070B12)).onSizeChanged { size = it }
        .then(if (interactive) Modifier.pointerInput(Unit) {
            detectTransformGestures { _, pan, zoom, _ -> view = view?.panned(pan.x, pan.y, zoom) }
        } else Modifier)) {
        val vv = view ?: return@Canvas
        val roadZ = floor(vv.z).toInt().coerceIn(2, 17)
        radarScene(vv, roadZ, radarZ, tiles::road, a?.let { tiles.radar(times[it]) }, b?.let { tiles.radar(times[it]) }, f,
            info?.cells.orEmpty(), home, pulse, accent, tracks = a == times.lastIndex)
    }
}

/** Play or hold, and the frame strip to scrub through the last hour. */
@Composable
private fun RadarControls(player: RadarPlayer, times: List<Long>, tiles: RadarTiles) {
    val p = LocalPalette.current
    val haptic = rememberHaptics()
    val n = times.size
    val i = player.shown.takeIf { it in 0 until n } ?: (n - 1); val f = player.mix
    Row(verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.tap { if (player.playing) { player.held = i; player.playing = false } else { player.held = -1; player.playing = true } }
            .size(34.dp).clip(CircleShape).background(p.accent.copy(alpha = 0.14f)).border(1.dp, p.accent.copy(alpha = 0.35f), CircleShape)
            .semantics { contentDescription = if (player.playing) "Pause the radar loop" else "Play the radar loop" },
            contentAlignment = Alignment.Center) {
            if (player.playing) Canvas(Modifier.size(12.dp)) {
                val w = size.width * 0.3f
                drawRect(p.accent, topLeft = androidx.compose.ui.geometry.Offset(size.width * 0.12f, 0f), size = androidx.compose.ui.geometry.Size(w, size.height))
                drawRect(p.accent, topLeft = androidx.compose.ui.geometry.Offset(size.width * 0.58f, 0f), size = androidx.compose.ui.geometry.Size(w, size.height))
            } else Glyph(G.Play, p.accent, 14.dp)
        }
        Spacer(Modifier.width(12.dp))
        var last by remember { mutableIntStateOf(-1) }
        fun pick(x: Float, width: Int) {
            val j = (x / width * n).toInt().coerceIn(0, n - 1)
            player.playing = false; player.held = j
            if (j != last) { haptic(TICK); last = j }
        }
        Canvas(Modifier.weight(1f).height(22.dp)
            .pointerInput(n) { detectTapGestures { pick(it.x, size.width) } }
            .pointerInput(n) { detectHorizontalDragGestures { ch, _ -> pick(ch.position.x, size.width) } }
            .semantics { contentDescription = "Radar frames, the last hour. Slide to look back." }) {
            @Suppress("UNUSED_EXPRESSION") tiles.version
            radarStrip(n, i, f, { true }, p.accent, Faint)
        }
    }
}

/** The colour scale and where the radar comes from. */
@Composable
private fun RadarLegend(source: String) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text("Light", style = monoStyle(10f, Faint))
        Box(Modifier.padding(horizontal = 8.dp).weight(1f).height(5.dp).clip(RoundedCornerShape(3.dp)).background(Brush.horizontalGradient(RadarScale)))
        Text("Severe", style = monoStyle(10f, Faint))
    }
    Text("Dashed lines: where each storm is headed in the next hour, a dot every 15 min" + (if (source.isNotBlank()) " · $source" else ""),
        style = monoStyle(10f, Faint))
}

/** The full-screen radar: drag and pinch, back or the X to close. */
@Composable
private fun RadarFull(tiles: RadarTiles, player: RadarPlayer, info: RadarInfo?, home: Pair<Double, Double>?, st: RadarStatus, onClose: () -> Unit) {
    val p = LocalPalette.current
    var recenter by remember { mutableIntStateOf(0) }
    val now = rememberNow()
    Dialog(onDismissRequest = onClose, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        BackHandler { onClose() }
        Box(Modifier.fillMaxSize().background(Color(0xFF070B12))) {
            RadarMap(tiles, player, info, home, interactive = true, startZ = CARD_Z + 0.6f, recenter = recenter)
            // top: close, title and time, recenter
            Row(Modifier.fillMaxWidth().background(Brush.verticalGradient(listOf(Color(0xE6070B12), Color.Transparent))).statusBarsPadding().padding(12.dp),
                verticalAlignment = Alignment.CenterVertically) {
                RoundIcon(G.X, "Close the radar") { onClose() }
                Column(Modifier.weight(1f).padding(horizontal = 12.dp)) {
                    Label("Live radar", color = p.ink)
                    val times = info?.times.orEmpty()
                    times.getOrNull(player.shown)?.let { Text(clockOf(it) + "  ·  " + RadarMath.ago(it, now), style = monoStyle(11f, Muted)) }
                }
                if (home != null) RoundIcon(G.Home, "Back to home") { recenter++ }
            }
            // bottom: the loop controls, the storm line, the scale
            Column(Modifier.align(Alignment.BottomCenter).fillMaxWidth().background(Brush.verticalGradient(listOf(Color.Transparent, Color(0xF0070B12))))
                .navigationBarsPadding().padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                val times = info?.times.orEmpty()
                if (times.size > 1) RadarControls(player, times, tiles)
                val line = if (st == RadarStatus.On) RadarMath.headline(info?.cells.orEmpty(), home) else if (st == RadarStatus.NeedsPc) "The radar frames need the Jarvis update on your PC." else null
                line?.let { Text(it, style = MaterialTheme.typography.bodyMedium.copy(fontSize = 14.sp, color = p.ink)) }
                if (st == RadarStatus.On) RadarLegend(info?.source ?: "")
            }
        }
    }
}

@Composable
private fun RoundIcon(g: G, label: String, onClick: () -> Unit) {
    Box(Modifier.tap(onClick = onClick).minimumInteractiveComponentSize().size(40.dp).clip(CircleShape).background(Color(0xCC0F1824)).border(1.dp, Hairline, CircleShape)
        .semantics { contentDescription = label }, contentAlignment = Alignment.Center) { Glyph(g, Ink, 18.dp) }
}
