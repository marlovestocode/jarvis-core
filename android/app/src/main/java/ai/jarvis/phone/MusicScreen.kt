package ai.jarvis.phone

import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.scale
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.Fill
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

// The PC's music, phone first (PcMusic.kt): the cover big, the controls under your thumb, the lyrics following the song (tap a line
// to jump there), what's up next, and the two switches for the lock screen. Over everything, like the recap, from the drawer, Home's
// Now playing strip or the music notification.
object MusicNav { var open by mutableStateOf(false) }

/** Line glyphs this page needs that the design set (G) has no use for elsewhere. fill: a solid shape. */
private enum class MG(val d: String, val fill: Boolean = false) {
    Play("M7 4.5v15l12.5-7.5z", true),
    Pause("M6 4h4v16H6zM14 4h4v16h-4z", true),
    Next("M5 4.5l10 7.5-10 7.5zM19 5v14"),
    Prev("M19 19.5 9 12l10-7.5zM5 19V5"),
    Heart("M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7z"),
    HeartF("M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7z", true),
    Repeat("m17 2 4 4-4 4M3 11v-1a4 4 0 0 1 4-4h14M7 22l-4-4 4-4M21 13v1a4 4 0 0 1-4 4H3"),
    RepeatOne("m17 2 4 4-4 4M3 11v-1a4 4 0 0 1 4-4h14M7 22l-4-4 4-4M21 13v1a4 4 0 0 1-4 4H3M11 10h1v4"),
    Shuffle("m18 14 4 4-4 4M18 2l4 4-4 4M2 18h1.97a4 4 0 0 0 3.3-1.7l5.45-8.6a4 4 0 0 1 3.3-1.7H22M2 6h1.97a4 4 0 0 1 3.6 2.2M22 18h-6.04a4 4 0 0 1-3.3-1.8l-.36-.45"),
    Note("M9 18V5l12-2v13M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM21 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0z"),
    Vol("M11 5 6 9H2v6h4l5 4V5zM15.54 8.46a5 5 0 0 1 0 7.07M19.07 4.93a10 10 0 0 1 0 14.14"),
    Muted("M11 5 6 9H2v6h4l5 4V5zM22 9l-6 6M16 9l6 6"),
    Phones("M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 18 0v7a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3"),
}

@Composable
private fun MGlyph(g: MG, color: Color, size: Dp = 22.dp, modifier: Modifier = Modifier) {
    val path = remember(g) { PathParser().parsePathString(g.d).toPath() }
    Canvas(modifier.size(size)) {
        val u = this.size.minDimension / 24f
        scale(u, u, pivot = Offset.Zero) { drawPath(path, color, style = if (g.fill) Fill else Stroke(1.8f, cap = StrokeCap.Round, join = StrokeJoin.Round)) }
    }
}

/** A round control: a glyph in a 48 dp target (the play button is bigger and lit). */
@Composable
private fun Ctl(g: MG, label: String, modifier: Modifier = Modifier, size: Dp = 48.dp, glyph: Dp = 24.dp, tint: Color = LocalPalette.current.ink, fill: Color = Color.Transparent,
                state: String? = null, enabled: Boolean = true, onClick: () -> Unit) {
    Box(modifier.tap(enabled = enabled, scale = 0.88f) { onClick() }.size(size).clip(CircleShape).background(fill)
        .semantics { contentDescription = label; role = Role.Button; if (state != null) stateDescription = state },
        contentAlignment = Alignment.Center) {
        MGlyph(g, if (enabled) tint else tint.copy(alpha = 0.35f), glyph)
    }
}

@Composable
fun MusicScreen(state: AppState, onClose: () -> Unit) {
    val p = LocalPalette.current
    val ctx = LocalContext.current
    val haptic = rememberHaptics()
    val motion = rememberMotionOn()
    BackHandler { onClose() }
    DisposableEffect(Unit) { MusicLink.hold(ctx, "page"); onDispose { MusicLink.release("page") } }
    val n = MusicLink.now
    val t = n?.track
    val problem = MusicLink.problem
    var lockScreen by remember { mutableStateOf(PcMusic.lockScreen(ctx)) }
    var volumeKeys by remember { mutableStateOf(PcMusic.volumeKeys(ctx)) }
    // music on the PC: its controls go on the lock screen too (Android lets the app start that only while it is in front)
    LaunchedEffect(n?.playing, lockScreen) { if (n?.playing == true && lockScreen) MusicService.start(ctx) }
    // the clock the bar and the lyrics follow: four times a second while it plays
    var clock by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(n?.playing) { while (n?.playing == true) { clock = System.currentTimeMillis(); delay(250) } ; clock = System.currentTimeMillis() }
    val pos = n?.positionAt(clock)
    var art by remember { mutableStateOf<android.graphics.Bitmap?>(null) }
    LaunchedEffect(t?.art) { art = null; art = PcMusic.art(t?.art) }
    var lyrics by remember { mutableStateOf<PcMusic.Lyrics?>(null) }
    var lyricsFailed by remember { mutableStateOf(false) }
    LaunchedEffect(t?.id) {
        lyrics = null; lyricsFailed = false
        if (t == null) return@LaunchedEffect
        delay(300)   // a fast skip through songs asks for the one it lands on
        runCatching { PcMusic.lyrics(ctx) }.onSuccess { lyrics = it }.onFailure { lyricsFailed = true }
    }
    val say = { msg: String -> state.toast(msg) }
    val scope = androidx.compose.runtime.rememberCoroutineScope()
    var quality by remember { mutableStateOf(Listen.quality(ctx)) }
    var starting by remember { mutableStateOf(false) }
    // listen here: a ticket from this unlocked session, then the player in the music service (it keeps playing after the app locks)
    val listen = {
        haptic(TAP)
        if (Listen.on) MusicService.stopListening(ctx)
        else if (!starting) {
            starting = true
            scope.launch {
                runCatching { state.listenTicket() }
                    .onSuccess { j -> Listen.ticket = j.getString("ticket"); Listen.ticketUntil = j.optLong("until"); MusicService.listen(ctx) }
                    .onFailure { e -> say(if (e is ApiError && e.status == 503) e.message ?: "Your PC can't share its sound right now." else "Couldn't reach your PC to start listening.") }
                starting = false
            }
        }
    }
    val send = { action: String, value: Any? -> haptic(TAP); MusicLink.send(ctx, action, value, say) }

    Box(Modifier.fillMaxSize().background(p.bg)) {
        LazyColumn(Modifier.fillMaxSize().statusBarsPadding(), contentPadding = PaddingValues(start = 14.dp, end = 14.dp, top = 12.dp, bottom = 40.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)) {
            item(key = "head") {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    IconBtn(G.Back, "Close music") { haptic(TICK); onClose() }
                    Spacer(Modifier.width(12.dp))
                    Column(Modifier.weight(1f)) {
                        Text("PC music", Modifier.semantics { heading() }, style = TextStyle(fontSize = 20.sp, fontWeight = FontWeight.SemiBold, letterSpacing = (-0.2).sp, color = p.ink))
                        Text(when { problem == "not-here" -> "not on this phone"; problem == "offline" -> "can't reach your PC"; n == null -> "checking your PC"; else -> "${n.from} · on your PC" },
                            style = monoStyle(11.5f, if (problem == "offline") Sun else p.fnt))
                    }
                    CodeChip("MUSIC")
                }
            }

            if (problem == "not-here") {
                item(key = "nothere") { Panel("MUS-00", "Not on this phone") { Text("Your PC's music is only on the owner's phone.", style = TextStyle(fontSize = 14.sp, lineHeight = 20.sp, color = p.mut)) } }
                return@LazyColumn
            }

            item(key = "cover") {
                val playing = n?.playing == true
                val s by animateFloatAsState(if (playing || !motion) 1f else 0.92f, spring(0.75f, 300f), label = "cover")
                Box(Modifier.fillMaxWidth().padding(top = 6.dp), contentAlignment = Alignment.Center) {
                    Box(Modifier.fillMaxWidth(0.86f).aspectRatio(1f).scale(s)
                        .drawBehind {
                            // a soft glow of the accent under the cover while it plays
                            if (playing) drawCircle(Brush.radialGradient(listOf(p.accent.copy(alpha = 0.22f * p.glow), Color.Transparent), center, size.maxDimension * 0.75f), size.maxDimension * 0.75f)
                        }
                        .clip(RoundedCornerShape(28.dp)).background(Brush.linearGradient(listOf(p.s3, p.s1))).border(1.dp, p.line2, RoundedCornerShape(28.dp))
                        .clearAndSetSemantics { contentDescription = t?.let { "Cover of ${it.title}" } ?: "No cover" },
                        contentAlignment = Alignment.Center) {
                        val b = art
                        if (b != null) Image(b.asImageBitmap(), null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
                        else MGlyph(MG.Note, p.accent.copy(alpha = 0.7f), 72.dp)
                    }
                }
            }

            item(key = "title") {
                Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f).semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite }) {
                        Text(t?.title ?: if (n == null) "…" else "Nothing playing", style = TextStyle(fontSize = 22.sp, fontWeight = FontWeight.SemiBold, color = p.ink, letterSpacing = (-0.3).sp),
                            maxLines = 2, overflow = TextOverflow.Ellipsis)
                        val by = listOfNotNull(t?.artist?.ifBlank { null }, t?.album?.ifBlank { null }).joinToString(" · ")
                        Text(if (t != null) by.ifBlank { n?.from ?: "" } else if (n == null) "" else "Start something on your PC, or ask Jarvis to play a song.",
                            Modifier.padding(top = 3.dp), style = TextStyle(fontSize = 15.sp, lineHeight = 20.sp, color = p.mut), maxLines = 2, overflow = TextOverflow.Ellipsis)
                    }
                    val liked = n?.liked == true
                    if (n?.canLike == true) Ctl(if (liked) MG.HeartF else MG.Heart, if (liked) "Unlike" else "Like", tint = if (liked) p.accent else p.mut, state = if (liked) "Liked" else null) {
                        send("like", if (liked) "INDIFFERENT" else "LIKE")
                    }
                }
            }

            if (t != null) item(key = "seek") {
                var dragging by remember { mutableStateOf<Float?>(null) }
                val dur = t.duration
                Column(Modifier.fillMaxWidth().padding(horizontal = 4.dp)) {
                    val f = if (dur != null && dur > 0) ((pos ?: 0.0) / dur).toFloat().coerceIn(0f, 1f) else 0f
                    Slider(dragging ?: f, onValueChange = { dragging = it }, enabled = n?.canSeek == true && dur != null,
                        onValueChangeFinished = { val d = dragging; dragging = null; if (d != null && dur != null) send("seek", (d * dur).toDouble()) },
                        colors = SliderDefaults.colors(thumbColor = p.accent, activeTrackColor = p.accent, inactiveTrackColor = p.line2, disabledThumbColor = p.mut, disabledActiveTrackColor = p.mut, disabledInactiveTrackColor = p.line),
                        modifier = Modifier.semantics { contentDescription = "Position in the song"; stateDescription = "${PcMusic.clock(pos)} of ${PcMusic.clock(dur)}" })
                    Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp)) {
                        Text(PcMusic.clock(dragging?.let { d -> dur?.let { d * it } } ?: pos), style = monoStyle(11.5f, p.mut))
                        Spacer(Modifier.weight(1f))
                        Text(if (dur != null && pos != null) "-" + PcMusic.clock((dur - pos).coerceAtLeast(0.0)) else PcMusic.clock(dur), style = monoStyle(11.5f, p.mut))
                    }
                }
            }

            item(key = "controls") {
                val has = t != null
                Row(Modifier.fillMaxWidth().padding(vertical = 2.dp), horizontalArrangement = Arrangement.SpaceEvenly, verticalAlignment = Alignment.CenterVertically) {
                    val rep = n?.repeat
                    Ctl(if (rep == "track") MG.RepeatOne else MG.Repeat, "Repeat", tint = if (rep == "list" || rep == "track") p.accent else p.mut, enabled = n?.canRepeat == true,
                        state = when (rep) { "list" -> "Repeating the queue"; "track" -> "Repeating this song"; else -> "Off" }) { send("repeat", PcMusic.nextRepeat(rep)) }
                    Ctl(MG.Prev, "Previous", enabled = has) { send("prev", null) }
                    Ctl(if (n?.playing == true) MG.Pause else MG.Play, if (n?.playing == true) "Pause" else "Play", size = 76.dp, glyph = 30.dp, tint = p.accInk, fill = p.accent, enabled = has) { send("toggle", null) }
                    Ctl(MG.Next, "Next", enabled = has) { send("next", null) }
                    Ctl(MG.Shuffle, "Shuffle the queue", tint = p.mut, enabled = n?.canShuffle == true) { send("shuffle", null); say("Shuffled the queue") }
                }
            }

            val vol = n?.volume?.toFloat()
            if (vol != null) item(key = "volume") {
                var drag by remember { mutableStateOf<Float?>(null) }
                val muted = n?.muted == true
                Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                    Ctl(if (muted) MG.Muted else MG.Vol, if (muted) "Unmute the PC" else "Mute the PC", size = 44.dp, glyph = 20.dp, tint = if (muted) Sun else p.mut) { send("mute", !muted) }
                    Slider(drag ?: vol, onValueChange = { drag = it }, onValueChangeFinished = { drag?.let { send("volume", it.toDouble()) }; drag = null },
                        colors = SliderDefaults.colors(thumbColor = p.ink, activeTrackColor = p.acc2, inactiveTrackColor = p.line2),
                        modifier = Modifier.weight(1f).semantics { contentDescription = "PC volume"; stateDescription = "${((drag ?: vol) * 100).toInt()} percent" })
                    Text("${((drag ?: vol) * 100).toInt()}", Modifier.width(36.dp), style = monoStyle(12f, p.mut), textAlign = TextAlign.End)
                }
            }

            item(key = "listen") {
                val ph = Listen.phase
                Glass(Modifier.fillMaxWidth(), onClick = listen, tint = if (ph == Listen.Phase.Playing) p.accent else null, radius = 18.dp, pad = 14.dp) {
                    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.semantics(mergeDescendants = true) {
                        contentDescription = if (Listen.on) "Stop listening on this phone" else "Listen on this phone"; role = Role.Button
                        stateDescription = when (ph) { Listen.Phase.Playing -> "Playing here"; Listen.Phase.Connecting -> "Connecting"; else -> "Off" }
                    }) {
                        Box(Modifier.size(44.dp).clip(CircleShape).background(if (Listen.on) p.accent else p.s3), contentAlignment = Alignment.Center) {
                            MGlyph(MG.Phones, if (Listen.on) p.accInk else p.accent, 22.dp)
                        }
                        Spacer(Modifier.width(12.dp))
                        Column(Modifier.weight(1f)) {
                            Text(when (ph) { Listen.Phase.Playing -> "Playing on this phone"; Listen.Phase.Connecting -> "Connecting to your PC…"; else -> if (starting) "Starting…" else "Listen on this phone" },
                                style = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.Medium, color = p.ink))
                            Text(when {
                                ph == Listen.Phase.Playing -> "A moment behind your PC (a few seconds on mobile data). Tap to stop; the PC keeps playing."
                                Listen.why.isNotBlank() -> Listen.why
                                else -> "Hear what your PC plays, on headphones or anywhere, with the app closed."
                            }, style = TextStyle(fontSize = 12.5.sp, lineHeight = 17.sp, color = if (!Listen.on && Listen.why.isNotBlank()) Sun else p.mut))
                        }
                    }
                }
            }

            if (t != null) item(key = "lyrics") {
                Panel("MUS-01", "Lyrics", status = when { lyrics?.lines?.isNotEmpty() == true -> "Synced"; lyrics == null && !lyricsFailed -> "Finding"; else -> "" }, statusColor = p.accent) {
                    val l = lyrics
                    when {
                        l == null && !lyricsFailed -> Text("Looking them up…", style = TextStyle(fontSize = 14.sp, color = p.mut))
                        l == null || !l.ok -> Text(when (l?.reason) { "instrumental" -> "It's an instrumental."; "not-found" -> "No lyrics found for this one."; else -> "Lyrics aren't available right now." },
                            style = TextStyle(fontSize = 14.sp, color = p.mut))
                        l.lines.isNotEmpty() -> SyncedLyrics(l.lines, ((pos ?: 0.0) * 1000).toLong(), motion, canSeek = n?.canSeek == true) { ms -> send("seek", ms / 1000.0) }
                        else -> Text(l.plain, Modifier.heightIn(max = 420.dp).padding(bottom = 4.dp), style = TextStyle(fontSize = 15.sp, lineHeight = 23.sp, color = p.ink))
                    }
                    Text("From LRCLIB", Modifier.padding(top = 10.dp), style = monoStyle(10.5f, p.fnt))
                }
            }

            if (n != null && n.next.isNotEmpty()) item(key = "next") {
                Panel("MUS-02", "Up next") {
                    n.next.take(4).forEachIndexed { i, x ->
                        if (i > 0) Box(Modifier.fillMaxWidth().height(1.dp).background(p.line))
                        Row(Modifier.fillMaxWidth().padding(vertical = 10.dp).semantics(mergeDescendants = true) {}, verticalAlignment = Alignment.CenterVertically) {
                            Text("${i + 1}", Modifier.width(28.dp), style = monoStyle(13f, p.fnt))
                            Column(Modifier.weight(1f)) {
                                Text(x.title, style = TextStyle(fontSize = 14.5.sp, color = p.ink), maxLines = 1, overflow = TextOverflow.Ellipsis)
                                if (x.artist.isNotBlank()) Text(x.artist, style = TextStyle(fontSize = 12.5.sp, color = p.mut), maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                        }
                    }
                }
            }

            item(key = "phone") {
                Panel("MUS-03", "On this phone") {
                    SetRow("Lock screen controls", "Play, pause, skip and the cover on the lock screen and in the Now Bar while your PC plays music.", lockScreen, first = true) {
                        lockScreen = it; PcMusic.setLockScreen(ctx, it)
                        if (!it) MusicService.stop(ctx) else if (MusicLink.now?.playing == true) MusicService.start(ctx)
                    }
                    SetRow("Volume keys change the PC", "While the PC's music is on the lock screen and you're not listening here, the phone's volume keys turn the PC up and down.", volumeKeys) {
                        volumeKeys = it; PcMusic.setVolumeKeys(ctx, it)
                    }
                    Box(Modifier.fillMaxWidth().height(1.dp).background(p.line))
                    Text("Listening quality", Modifier.padding(top = 12.dp), style = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.Medium, color = p.ink))
                    Text("Auto streams full quality on Wi-Fi and the data saver on mobile data: about a fifteenth of the data, and it lowers quality on a weak signal instead of cutting out. Applies the next time it connects.",
                        style = TextStyle(fontSize = 12.5.sp, lineHeight = 17.sp, color = p.mut))
                    Seg(Listen.Quality.entries.map { it.label }, Listen.Quality.entries.indexOf(quality), Modifier.padding(top = 8.dp)) { i ->
                        quality = Listen.Quality.entries[i]; Listen.setQuality(ctx, quality)
                    }
                }
            }

            item(key = "foot") {
                Text("The music plays on your PC. Listening here streams the PC's sound over your private link, so PC sounds like Jarvis's voice come through too.",
                    Modifier.fillMaxWidth().padding(horizontal = 8.dp).navigationBarsPadding(), style = TextStyle(fontSize = 12.5.sp, lineHeight = 17.sp, color = p.fnt), textAlign = TextAlign.Center)
            }
        }
    }
}

/** Lyrics that follow the song: the line being sung is bright and kept near the middle; tap a line to jump the song there. */
@Composable
private fun SyncedLyrics(lines: List<PcMusic.Line>, ms: Long, motion: Boolean, canSeek: Boolean, onSeek: (Long) -> Unit) {
    val p = LocalPalette.current
    val list = rememberLazyListState()
    val cur = PcMusic.lineAt(lines, ms + 200)   // a fifth of a second early: the line lights as it starts, not after
    // you scrolled the lyrics yourself: they stay where you put them for a few seconds
    var touchedAt by remember { mutableLongStateOf(0L) }
    LaunchedEffect(list.isScrollInProgress) { if (list.isScrollInProgress) touchedAt = System.currentTimeMillis() }
    LaunchedEffect(cur) {
        if (cur < 0 || System.currentTimeMillis() - touchedAt < 4000 || list.isScrollInProgress) return@LaunchedEffect
        val to = (cur - 2).coerceAtLeast(0)
        if (motion) list.animateScrollToItem(to) else list.scrollToItem(to)
    }
    LazyColumn(Modifier.fillMaxWidth().height(320.dp), state = list, contentPadding = PaddingValues(vertical = 8.dp)) {
        itemsIndexed(lines, key = { i, l -> "$i@${l.t}" }) { i, l ->
            val on = i == cur
            val a by animateFloatAsState(if (on) 1f else if (i < cur) 0.45f else 0.7f, tween(if (motion) 300 else 0), label = "line")
            val text = l.text.ifBlank { "♪" }
            Text(text, Modifier.fillMaxWidth().then(if (canSeek) Modifier.tap(scale = 0.97f) { onSeek(l.t) } else Modifier).padding(vertical = 7.dp)
                .semantics { if (canSeek) contentDescription = "$text. Tap to play from here"; if (on) stateDescription = "Now" },
                style = TextStyle(fontSize = if (on) 21.sp else 18.sp, lineHeight = if (on) 27.sp else 24.sp, fontWeight = if (on) FontWeight.SemiBold else FontWeight.Normal,
                    color = (if (on) p.ink else p.mut).copy(alpha = a)))
        }
    }
}

/** Home's Now playing strip: only while the PC has a song; tap opens the Music page, the button plays or pauses. */
@Composable
fun MusicStrip(modifier: Modifier = Modifier) {
    val p = LocalPalette.current
    val ctx = LocalContext.current
    val haptic = rememberHaptics()
    // one look when Home shows; the page and the lock-screen player keep it live after that
    LaunchedEffect(Unit) { val n = MusicLink.peek(ctx); if (n?.playing == true) MusicService.start(ctx) }
    val n = MusicLink.now ?: return
    val t = n.track ?: return
    var art by remember { mutableStateOf<android.graphics.Bitmap?>(null) }
    LaunchedEffect(t.art) { art = PcMusic.art(t.art) }
    val progress = remember { mutableFloatStateOf(0f) }
    LaunchedEffect(n) { while (true) { progress.floatValue = t.duration?.let { d -> ((n.positionAt(System.currentTimeMillis()) ?: 0.0) / d).toFloat().coerceIn(0f, 1f) } ?: 0f; if (!n.playing) break; delay(1000) } }
    Glass(modifier.fillMaxWidth(), onClick = { MusicNav.open = true }, radius = 18.dp, pad = 10.dp) {
        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.semantics(mergeDescendants = true) { contentDescription = "Now playing on your PC: ${t.title}${if (t.artist.isNotBlank()) " by ${t.artist}" else ""}. Open music" }) {
            Box(Modifier.size(44.dp).clip(RoundedCornerShape(10.dp)).background(p.s3), contentAlignment = Alignment.Center) {
                val b = art
                if (b != null) Image(b.asImageBitmap(), null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop) else MGlyph(MG.Note, p.accent, 20.dp)
            }
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) {
                Text(if (Listen.phase == Listen.Phase.Playing) "PLAYING HERE · FROM PC" else if (n.playing) "NOW PLAYING · PC" else "PAUSED · PC", style = monoStyle(10.5f, if (n.playing) p.accent else p.fnt, FontWeight.Medium, 0.08f))
                Text(t.title, style = TextStyle(fontSize = 14.5.sp, fontWeight = FontWeight.Medium, color = p.ink), maxLines = 1, overflow = TextOverflow.Ellipsis)
                if (t.artist.isNotBlank()) Text(t.artist, style = TextStyle(fontSize = 12.5.sp, color = p.mut), maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            Ctl(if (n.playing) MG.Pause else MG.Play, if (n.playing) "Pause" else "Play", size = 44.dp, glyph = 18.dp, tint = p.accInk, fill = p.accent) {
                haptic(TAP); MusicLink.send(ctx, "toggle")
            }
        }
        Box(Modifier.padding(top = 8.dp).fillMaxWidth().height(2.dp).clip(RoundedCornerShape(1.dp)).background(p.line)) {
            Box(Modifier.fillMaxWidth(progress.floatValue).height(2.dp).background(p.accent))
        }
    }
}
