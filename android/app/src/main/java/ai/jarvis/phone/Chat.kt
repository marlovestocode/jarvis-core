package ai.jarvis.phone

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.spring
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.layout.offset
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.MaterialTheme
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
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.scale
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

private val SUGGEST = listOf("How does my day look?", "Will it rain this week?", "How is my PC doing?", "Any reminders today?")

@OptIn(ExperimentalFoundationApi::class)
@Composable
fun ChatScreen(state: AppState, top: Int, bottom: Int) {
    val p = LocalPalette.current
    val list = rememberLazyListState()
    val clip = LocalClipboardManager.current
    val haptic = rememberHaptics()
    val openedAt = remember { state.chat.lastOrNull()?.id ?: -1L }
    // TalkBack hears the reply when it lands (unless Jarvis is already reading it aloud): the list scrolls, but nothing
    // else tells a screen reader that a new message arrived.
    val view = androidx.compose.ui.platform.LocalView.current
    var wasThinking by remember { mutableStateOf(state.thinking) }
    LaunchedEffect(state.thinking) {
        if (wasThinking && !state.thinking && !state.readAloud) state.chat.lastOrNull()?.takeIf { !it.mine }?.let { @Suppress("DEPRECATION") view.announceForAccessibility("Jarvis: ${it.text}") }
        wasThinking = state.thinking
    }
    LaunchedEffect(state.chat.size, state.thinking, state.listening) { val n = list.layoutInfo.totalItemsCount; if (n > 0) list.animateScrollToItem(n - 1) }
    Column(Modifier.fillMaxSize()) {
        LazyColumn(Modifier.weight(1f).fillMaxWidth(), state = list, contentPadding = PaddingValues(start = 14.dp, end = 14.dp, top = top.dp, bottom = 20.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            // past chats and a clean page; New chat only once there is something to clear
            if (state.chatHistory.enabled) item(key = "tools") {
                Row(Modifier.fillMaxWidth().offset(x = 6.dp), horizontalArrangement = Arrangement.End) {
                    Act(G.History, "History") { haptic(TAP); state.historyOpen = true }
                    if (state.chat.any { it.mine }) Act(G.Plus, "New chat", enabled = !state.thinking) { haptic(TAP); state.newChat() }
                }
            }
            if (state.chat.isEmpty()) item {
                Column(Modifier.fillMaxWidth().padding(top = 40.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                    Orb(96.dp)
                    Spacer(Modifier.height(18.dp))
                    Text("Ask Jarvis anything", style = MaterialTheme.typography.titleLarge.copy(color = p.ink))
                    Spacer(Modifier.height(6.dp))
                    Text("From your phone, Jarvis can look things up and read your PC, but never changes anything on it.", style = MaterialTheme.typography.bodyMedium.copy(fontSize = 13.sp, color = p.mut), textAlign = androidx.compose.ui.text.style.TextAlign.Center)
                }
            }
            // the PC repeats a warning while it lasts; show it once per half hour, not once per check
            val shown = state.chat.filterIndexed { i, m -> !m.notice || state.chat.subList(0, i).none { o -> o.notice && o.text == m.text && m.at - o.at < 30 * 60_000 } }
            items(shown, key = { it.id }) { m ->
                // AnimatedVisibility(true) never plays its enter, so new bubbles used to pop in. Start them hidden; the
                // ones already there when the screen opened stay still. No placement animation: a reply typed out
                // grows every frame, and a lagging item below it used to slide over it.
                val seen = remember { m.id <= openedAt }
                val vis = remember { androidx.compose.animation.core.MutableTransitionState(seen).apply { targetState = true } }
                AnimatedVisibility(vis, Modifier.animateItem(fadeInSpec = null, placementSpec = null, fadeOutSpec = null), enter = if (m.mine) fadeIn(androidx.compose.animation.core.tween(260)) + slideInVertically(spring(0.8f, Spring.StiffnessMediumLow)) { it / 4 } +
                    androidx.compose.animation.scaleIn(spring(0.8f, Spring.StiffnessMediumLow), initialScale = 0.95f, transformOrigin = androidx.compose.ui.graphics.TransformOrigin(1f, 0f))
                    else fadeIn(androidx.compose.animation.core.tween(320))) {
                    val copy = { clip.setText(AnnotatedString(m.text)); haptic(CONFIRM) }
                    if (m.mine) Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.End) {
                        MineBubble(m.text, m.photo, Modifier.combinedClickable(remember { androidx.compose.foundation.interaction.MutableInteractionSource() }, null, onClick = {}, onLongClickLabel = "Copy", onLongClick = copy), waiting = m.queued)
                        // typed while the PC was offline: it goes by itself when the PC is back (Offline.kt), or can be taken back
                        if (m.queued) Row(Modifier.padding(top = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                            LiveDot(Sun, 6.dp); Spacer(Modifier.width(6.dp))
                            Text("Waiting for your PC · sends when it's back", style = monoStyle(11.5f, p.mut))
                            Act(G.X, "Cancel") { haptic(TAP); state.unqueue(m.id) }
                        }
                    }
                    else ReplyCard(state, m, onCopy = copy, onRetry = state.chat.takeWhile { it.id != m.id }.lastOrNull { it.mine && it.text != "…" }?.let { q ->
                        // a photo question asks again with the same picture while it is still in memory
                        if (q.photo != null) { if (state.canRetryPhoto(q.id)) ({ state.retryPhoto(q.id); Unit }) else null }
                        else ({ state.send(q.text) })
                    })
                }
            }
            if (state.listening) item(key = "listening") {
                Box(Modifier.fillMaxWidth().animateItem(fadeInSpec = androidx.compose.animation.core.tween(200), placementSpec = null, fadeOutSpec = null), contentAlignment = Alignment.CenterEnd) {
                    Row(Modifier.clip(MINE).border(0.8.dp, p.accent.copy(alpha = 0.55f), MINE).background(p.accent.copy(alpha = 0.10f)).padding(start = 6.dp, end = 16.dp, top = 6.dp, bottom = 6.dp),
                        verticalAlignment = Alignment.CenterVertically) {
                        // fixed size: the mark swells inside its box with the voice level instead of resizing the row each frame
                        Orb(40.dp, mood = Mood.Listen, level = { state.voice.level })
                        Spacer(Modifier.width(8.dp))
                        Text("Listening… let go to send", style = MaterialTheme.typography.labelMedium.copy(color = p.accentSoft))
                    }
                }
            }
            if (state.thinking) item(key = "thinking") {
                // leaves at once (no fade-out): a fading thinking card used to sit over the reply that replaced it
                Card(Modifier.animateItem(fadeInSpec = androidx.compose.animation.core.tween(220), placementSpec = null, fadeOutSpec = null), tint = p.accent, header = {
                    Orb(20.dp, mood = Mood.Think)
                    Spacer(Modifier.width(8.dp))
                    Text("JARVIS", style = monoStyle(11f, p.accent, FontWeight.Medium, 0.14f))
                }) {
                    // each tool step slides up over the last one instead of the text swapping in place
                    // clipped to its own line, so a step sliding in or out never draws outside it
                    androidx.compose.animation.AnimatedContent(modifier = Modifier.fillMaxWidth().clipToBounds(), targetState = state.step.ifEmpty { "Thinking" }.let { if (it.endsWith("…")) it else "$it…" }, contentAlignment = Alignment.CenterStart, transitionSpec = {
                        (fadeIn(androidx.compose.animation.core.tween(220)) + slideInVertically { it / 2 }) togetherWith (fadeOut(androidx.compose.animation.core.tween(160)) + androidx.compose.animation.slideOutVertically { -it / 2 })
                    }, label = "step") { s ->
                        Text(s, style = monoStyle(13f, p.mut), maxLines = 1, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis)
                    }
                    Spacer(Modifier.height(12.dp))
                    ScanLine()
                }
            }
        }
        Composer(state, bottom)
    }
}

@Composable
private fun Composer(state: AppState, bottom: Int) {
    val p = LocalPalette.current
    var text by remember { mutableStateOf("") }
    var focused by remember { mutableStateOf(false) }
    LaunchedEffect(state.draft) { state.draft?.let { text = it; state.draft = null } }
    val haptic = rememberHaptics()
    // a photo to ask about: the JPEG for the PC and a small copy for the box and the bubble (memory only)
    var photo by remember { mutableStateOf<Pair<String, ImageBitmap?>?>(null) }
    var tray by remember { mutableStateOf(false) }
    var opening by remember { mutableStateOf(false) }
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    fun take(uri: Uri, temp: File?) {
        opening = true
        scope.launch {
            val got = withContext(Dispatchers.Default) { runCatching { photoJpeg(ctx, uri)?.let { it to photoThumb(ctx, uri) } }.getOrNull() }
            temp?.delete()   // the camera's file never stays on the phone
            opening = false
            if (got == null) state.note = "That photo could not be opened." else photo = got
        }
    }
    // asks for camera access first when it isn't held (opening without it crashed: CameraGate)
    val camera = rememberCamera("chat-photo.jpg", onShot = { uri, f -> take(uri, f) }, onFail = { state.note = it })
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri -> if (uri != null) take(uri, null) }
    val snap = { tray = false; haptic(TAP); camera() }
    val pick = { tray = false; haptic(TAP); picker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }
    val send = {
        val ph = photo
        if (!state.thinking && (ph != null || text.isNotBlank())) {
            if (ph != null) { state.askPhoto(ph.first, ph.second, text); photo = null } else state.send(text)
            text = ""
        }
    }
    // .composer: suggestions over the box, on a fade so messages dissolve under it instead of colliding with it
    Column(Modifier.fillMaxWidth().background(Brush.verticalGradient(0f to Color.Transparent, 0.18f to p.bg, 1f to p.bg)).padding(bottom = bottom.dp, top = 28.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)) {
        // the photo button's two ways in, where the suggestions sit
        androidx.compose.animation.AnimatedVisibility(tray && !state.thinking) {
            Column(Modifier.fillMaxWidth().padding(horizontal = 14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                // Look (Look.kt): point the camera and talk, instead of one photo
                PhotoWay(G.Scan, "Talk through the live camera", Modifier.fillMaxWidth()) { tray = false; haptic(TAP); LookActivity.open(ctx) }
                // Measure (Measure.kt): the length of something, end to end, all on the phone
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    PhotoWay(G.Ruler, "Measure with camera", Modifier.weight(1f)) { tray = false; haptic(TAP); MeasureActivity.open(ctx) }
                    // Ruler (Ruler.kt): the screen as a true-size ruler, no camera
                    PhotoWay(G.Ruler, "On-screen ruler", Modifier.weight(1f)) { tray = false; haptic(TAP); RulerActivity.open(ctx) }
                }
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    PhotoWay(G.Camera, "Take a photo", Modifier.weight(1f), snap)
                    PhotoWay(G.Image, "Choose a photo", Modifier.weight(1f), pick)
                }
            }
        }
        photo?.let { ph ->
            Row(Modifier.padding(horizontal = 14.dp).fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Box {
                    ph.second?.let { Image(it, "The photo to ask about", Modifier.size(64.dp).clip(RoundedCornerShape(12.dp)).border(1.dp, p.accent.copy(alpha = 0.45f), RoundedCornerShape(12.dp)), contentScale = ContentScale.Crop) }
                        ?: Box(Modifier.size(64.dp).clip(RoundedCornerShape(12.dp)).background(p.s2))
                }
                Spacer(Modifier.width(12.dp))
                Text(if (text.isBlank()) "Ask about it, or just send and Jarvis says what it sees." else "Jarvis will look at the photo and answer.",
                    Modifier.weight(1f), style = androidx.compose.ui.text.TextStyle(fontSize = 13.sp, lineHeight = 18.sp, color = p.mut))
                Box(Modifier.tap(kind = null, scale = 0.88f) { haptic(TICK); photo = null }.size(44.dp).semantics { contentDescription = "Remove the photo" }, contentAlignment = Alignment.Center) {
                    Glyph(G.X, p.mut, 16.dp)
                }
            }
        }
        androidx.compose.animation.AnimatedVisibility(text.isEmpty() && !state.thinking && !tray && photo == null) {
            Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 14.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                for (s in SUGGEST) Box(Modifier.tap(scale = 0.95f) { state.send(s) }.heightIn(min = 44.dp).clip(RoundedCornerShape(12.dp)).background(p.s1).border(1.dp, p.line2, RoundedCornerShape(12.dp)).padding(horizontal = 14.dp),
                    contentAlignment = Alignment.Center) { Text(s, style = androidx.compose.ui.text.TextStyle(fontSize = 13.5.sp, color = p.ink), maxLines = 1) }
            }
        }
        Row(Modifier.padding(horizontal = 14.dp).fillMaxWidth().clip(RoundedCornerShape(20.dp)).background(p.s2).border(1.dp, if (focused) p.accent.copy(alpha = 0.55f) else p.line2, RoundedCornerShape(20.dp))
            .padding(start = 4.dp, end = 6.dp, top = 6.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            val canPhoto = !state.thinking && !opening
            Box(Modifier.tap(enabled = canPhoto, kind = null, scale = 0.88f) { haptic(TAP); tray = !tray }.size(44.dp).graphicsLayer { alpha = if (canPhoto) 1f else 0.4f }
                .semantics { contentDescription = if (photo != null) "Change the photo" else "Ask about a photo" }, contentAlignment = Alignment.Center) {
                Glyph(G.Camera, if (tray || photo != null) p.accent else p.mut, 20.dp)
            }
            Spacer(Modifier.width(4.dp))
            Box(Modifier.weight(1f).heightIn(min = 40.dp), contentAlignment = Alignment.CenterStart) {
                if (text.isEmpty()) Text(if (opening) "Opening the photo…" else if (photo != null) "Ask about this photo" else "Message Jarvis", style = androidx.compose.ui.text.TextStyle(fontSize = 16.sp, color = p.fnt))
                BasicTextField(text, { text = it.take(2000) }, textStyle = androidx.compose.ui.text.TextStyle(fontSize = 16.sp, lineHeight = 22.sp, color = p.ink), cursorBrush = SolidColor(p.accent), maxLines = 6,
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Send), keyboardActions = KeyboardActions(onSend = { send() }),
                    modifier = Modifier.fillMaxWidth().onFocusChanged { focused = it.isFocused }.padding(vertical = 9.dp))
            }
            Spacer(Modifier.size(8.dp))
            val ready = (text.isNotBlank() || photo != null) && !state.thinking && !opening
            Box(Modifier.tap(enabled = ready, kind = null, scale = 0.88f) { send() }.size(44.dp).graphicsLayer { alpha = if (ready) 1f else 0.35f }.clip(RoundedCornerShape(14.dp)).background(p.accent)
                .semantics { contentDescription = "Send" }, contentAlignment = Alignment.Center) {
                Glyph(G.Up, p.accInk, 20.dp, stroke = 2.2f)
            }
        }
    }
}

// ---------- the conversation's pieces ----------
// Your messages: accent bubbles on the right with the tail at the bottom right. Jarvis: frosted cards on the left
// with a header (his mark, name, time) and a footer of actions, the tail at the top left by his mark.
private val MINE = RoundedCornerShape(20.dp, 20.dp, 6.dp, 20.dp)
private val HIS = RoundedCornerShape(6.dp, 20.dp, 20.dp, 20.dp)
private val TIME = java.text.DateFormat.getTimeInstance(java.text.DateFormat.SHORT)

@Composable
private fun MineBubble(text: String, photo: ImageBitmap?, modifier: Modifier, waiting: Boolean = false) {
    val p = LocalPalette.current
    androidx.compose.foundation.layout.BoxWithConstraints(Modifier.fillMaxWidth(), contentAlignment = Alignment.CenterEnd) {
        // a waiting message (typed while the PC was offline) is drawn quieter, with an amber edge, until it is sent
        val bubble = Modifier.widthIn(max = maxWidth * 0.82f).graphicsLayer { alpha = if (waiting) 0.7f else 1f }.clip(MINE).background(androidx.compose.ui.graphics.lerp(p.s2, p.accent, if (waiting) 0.06f else 0.16f))
            .border(1.dp, if (waiting) Sun.copy(alpha = 0.45f) else p.accent.copy(alpha = 0.34f), MINE)
        if (photo == null) Text(text, modifier.then(bubble).padding(horizontal = 16.dp, vertical = 12.dp), style = androidx.compose.ui.text.TextStyle(fontSize = 15.sp, lineHeight = 22.sp, color = p.ink))
        else Column(modifier.then(bubble).padding(6.dp), horizontalAlignment = Alignment.End) {
            // the picture as taken, no taller than it is wide by more than 4:3, in the bubble's own corners
            val ratio = (photo.width.toFloat() / photo.height.coerceAtLeast(1)).coerceIn(0.75f, 2f)
            Image(photo, if (text.isBlank()) "Your photo" else "Your photo: $text", Modifier.width(220.dp).height(220.dp / ratio).clip(RoundedCornerShape(16.dp, 16.dp, if (text.isBlank()) 4.dp else 12.dp, 16.dp)),
                contentScale = ContentScale.Crop)
            if (text.isNotBlank()) Text(text, Modifier.widthIn(max = 220.dp).padding(start = 10.dp, end = 10.dp, top = 8.dp, bottom = 6.dp),
                style = androidx.compose.ui.text.TextStyle(fontSize = 15.sp, lineHeight = 22.sp, color = p.ink))
        }
    }
}

// one of the photo button's two ways in: the camera, or the photo picker
@Composable
private fun PhotoWay(g: G, label: String, modifier: Modifier, onClick: () -> Unit) {
    val p = LocalPalette.current
    Row(modifier.tap(kind = null, scale = 0.95f, onClick = onClick).height(44.dp).clip(RoundedCornerShape(12.dp)).background(p.s1).border(1.dp, p.line2, RoundedCornerShape(12.dp)).padding(horizontal = 14.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.Center) {
        Glyph(g, p.accent, 16.dp)
        Spacer(Modifier.width(8.dp))
        Text(label, style = androidx.compose.ui.text.TextStyle(fontSize = 13.5.sp, color = p.ink), maxLines = 1)
    }
}

@Composable
private fun Card(modifier: Modifier = Modifier, tint: Color, header: @Composable androidx.compose.foundation.layout.RowScope.() -> Unit, body: @Composable androidx.compose.foundation.layout.ColumnScope.() -> Unit) {
    val p = LocalPalette.current
    Column(modifier.fillMaxWidth()) {
        // .rep .who: the mark and JARVIS in mono over the reply
        Row(Modifier.padding(start = 4.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically, content = header)
        Column(Modifier.fillMaxWidth().clip(HIS).background(p.s1).border(1.dp, if (tint == Sun) Sun.copy(alpha = 0.35f) else p.line, HIS)
            .padding(horizontal = 16.dp, vertical = 14.dp), content = body)
    }
}

@Composable
private fun ReplyCard(state: AppState, m: Msg, onCopy: () -> Unit, onRetry: (() -> Unit)?) {
    val p = LocalPalette.current
    val haptic = rememberHaptics()
    Column {
        Card(tint = if (m.notice) Sun else p.accent, header = {
            if (m.notice) Box(Modifier.size(18.dp), contentAlignment = Alignment.Center) { LiveDot(Sun, 7.dp, glow = true) } else MarkGlyph(18.dp)
            Spacer(Modifier.width(8.dp))
            Text(if (m.notice) "FOR YOU" else "JARVIS", style = monoStyle(11f, if (m.notice) Sun else p.accent, FontWeight.Medium, 0.14f))
            Spacer(Modifier.width(8.dp))
            Text(TIME.format(java.util.Date(m.at)), style = monoStyle(11f, p.fnt))
        }) {
            Rich(m.text)
            m.ask?.let { q ->
                Spacer(Modifier.height(12.dp))
                Btn(m.askLabel ?: "Try again", BtnKind.S, glyph = G.Spark) { state.draft = null; state.send(q) }
            }
        }
        SourceCards(m.sources)
        // .acts: under the reply, quiet until pressed
        if (!m.notice) Row(Modifier.padding(top = 8.dp).offset(x = (-6).dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            Act(G.Copy, "Copy") { onCopy() }
            val on = state.speakingId == m.id && state.voice.talking
            Act(if (on) G.X else G.Vol, if (on) "Stop" else "Read aloud", lit = on) { haptic(TAP); if (on) state.hush() else state.say(m.text, m.id) }
            if (state.chatHistory.enabled) {
                val pinned = state.chatHistory.pinned(ChatLogs.pinKey(m.at, m.text))
                Act(G.Pin, if (pinned) "Pinned" else "Pin", lit = pinned) {
                    haptic(CONFIRM); state.togglePin(m.at, m.text, state.chat.takeWhile { it.id != m.id }.lastOrNull { it.mine }?.text.orEmpty())
                }
            }
            if (onRetry != null) Act(G.Refresh, "Retry", enabled = !state.thinking) { onRetry() }
        }
    }
}

@Composable
internal fun Act(g: G, text: String, lit: Boolean = false, enabled: Boolean = true, onClick: () -> Unit) {
    val p = LocalPalette.current
    Row(Modifier.tap(enabled, kind = null, scale = 0.92f, onClick = onClick).heightIn(min = 44.dp).clip(RoundedCornerShape(10.dp)).background(if (lit) p.accent.copy(alpha = 0.14f) else Color.Transparent)
        .graphicsLayer { alpha = if (enabled) 1f else 0.4f }.padding(horizontal = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        Glyph(g, if (lit) p.accent else p.mut, 15.dp)
        Spacer(Modifier.width(6.dp))
        Text(text, style = androidx.compose.ui.text.TextStyle(fontSize = 12.5.sp, color = if (lit) p.ink else p.mut))
    }
}

// a thin HUD line with a light running along it while Jarvis works
@Composable
private fun ScanLine() {
    val p = LocalPalette.current
    val t = androidx.compose.animation.core.rememberInfiniteTransition(label = "scan")
    val x by t.animateFloat(-0.3f, 1.3f, androidx.compose.animation.core.infiniteRepeatable(androidx.compose.animation.core.tween(1400, easing = androidx.compose.animation.core.FastOutSlowInEasing)), label = "x")
    androidx.compose.foundation.Canvas(Modifier.fillMaxWidth().height(2.dp).clip(RoundedCornerShape(50)).background(p.line)) {
        val w = size.width * 0.3f
        drawRect(Brush.horizontalGradient(listOf(Color.Transparent, p.accent, Color.Transparent), startX = size.width * x - w / 2, endX = size.width * x + w / 2),
            topLeft = androidx.compose.ui.geometry.Offset(size.width * x - w / 2, 0f), size = androidx.compose.ui.geometry.Size(w, size.height))
    }
}
