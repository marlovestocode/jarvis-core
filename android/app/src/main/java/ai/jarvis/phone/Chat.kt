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

private val SUGGEST = listOf("How does my day look?", "Will it rain this week?", "How is my PC doing?", "Any reminders today?")

@OptIn(ExperimentalFoundationApi::class)
@Composable
fun ChatScreen(state: AppState, top: Int, bottom: Int) {
    val p = LocalPalette.current
    val list = rememberLazyListState()
    val clip = LocalClipboardManager.current
    val haptic = rememberHaptics()
    val openedAt = remember { state.chat.lastOrNull()?.id ?: -1L }
    LaunchedEffect(state.chat.size, state.thinking, state.listening) { val n = list.layoutInfo.totalItemsCount; if (n > 0) list.animateScrollToItem(n - 1) }
    Column(Modifier.fillMaxSize()) {
        LazyColumn(Modifier.weight(1f).fillMaxWidth(), state = list, contentPadding = PaddingValues(start = 18.dp, end = 18.dp, top = top.dp, bottom = 20.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
            if (state.chat.isEmpty()) item {
                Column(Modifier.fillMaxWidth().padding(top = 40.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                    Orb(96.dp)
                    Spacer(Modifier.height(18.dp))
                    Text("Ask Jarvis anything", style = MaterialTheme.typography.titleLarge)
                    Spacer(Modifier.height(6.dp))
                    Text("Read-only from the phone: it looks things up, it doesn't change anything.", style = MaterialTheme.typography.bodyMedium.copy(fontSize = 13.sp))
                    Spacer(Modifier.height(24.dp))
                    for (s in SUGGEST) {
                        Glass(Modifier.fillMaxWidth().padding(vertical = 5.dp), onClick = { state.send(s) }, radius = 18.dp, pad = 14.dp) {
                            Text(s, style = MaterialTheme.typography.bodyLarge.copy(fontSize = 15.sp))
                        }
                    }
                }
            }
            items(state.chat, key = { it.id }) { m ->
                // AnimatedVisibility(true) never plays its enter, so new bubbles used to pop in. Start them hidden; the
                // ones already there when the screen opened stay still. No placement animation: a reply typed out
                // grows every frame, and a lagging item below it used to slide over it.
                val seen = remember { m.id <= openedAt }
                val vis = remember { androidx.compose.animation.core.MutableTransitionState(seen).apply { targetState = true } }
                AnimatedVisibility(vis, Modifier.animateItem(fadeInSpec = null, placementSpec = null, fadeOutSpec = null), enter = if (m.mine) fadeIn(androidx.compose.animation.core.tween(260)) + slideInVertically(spring(0.8f, Spring.StiffnessMediumLow)) { it / 4 } +
                    androidx.compose.animation.scaleIn(spring(0.8f, Spring.StiffnessMediumLow), initialScale = 0.95f, transformOrigin = androidx.compose.ui.graphics.TransformOrigin(1f, 0f))
                    else fadeIn(androidx.compose.animation.core.tween(320))) {
                    val copy = { clip.setText(AnnotatedString(m.text)); haptic(CONFIRM) }
                    if (m.mine) MineBubble(m.text, Modifier.combinedClickable(remember { androidx.compose.foundation.interaction.MutableInteractionSource() }, null, onClick = {}, onLongClick = copy))
                    else ReplyCard(state, m, onCopy = copy)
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
                    Orb(22.dp, mood = Mood.Think)
                    Spacer(Modifier.width(8.dp))
                    Label("Jarvis", color = p.accentSoft)
                }) {
                    // each tool step slides up over the last one instead of the text swapping in place
                    // clipped to its own line, so a step sliding in or out never draws outside it
                    androidx.compose.animation.AnimatedContent(modifier = Modifier.fillMaxWidth().clipToBounds(), targetState = state.step.ifEmpty { "Thinking" }.let { if (it.endsWith("…")) it else "$it…" }, contentAlignment = Alignment.CenterStart, transitionSpec = {
                        (fadeIn(androidx.compose.animation.core.tween(220)) + slideInVertically { it / 2 }) togetherWith (fadeOut(androidx.compose.animation.core.tween(160)) + androidx.compose.animation.slideOutVertically { -it / 2 })
                    }, label = "step") { s ->
                        Text(s, style = MaterialTheme.typography.labelMedium.copy(color = p.accentSoft, fontSize = 13.sp), maxLines = 1, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis)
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
    val haptic = rememberHaptics()
    var text by remember { mutableStateOf("") }
    LaunchedEffect(state.draft) { state.draft?.let { text = it; state.draft = null } }
    val send = { if (text.isNotBlank() && !state.thinking) { haptic(TAP); state.send(text); text = "" } }
    // the composer sits on a fade, so messages scrolling under it dissolve instead of colliding with the field
    Row(Modifier.fillMaxWidth().background(Brush.verticalGradient(0f to Color.Transparent, 0.35f to p.bg.copy(alpha = 0.85f), 1f to p.bg.copy(alpha = 0.95f))).padding(start = 14.dp, end = 14.dp, bottom = bottom.dp, top = 14.dp), verticalAlignment = Alignment.Bottom) {
        Box(Modifier.weight(1f).heightIn(min = 48.dp).clip(RoundedCornerShape(24.dp)).background(p.bar).border(0.8.dp, if (text.isNotEmpty()) p.accent.copy(alpha = 0.55f) else p.edge.copy(alpha = 0.16f), RoundedCornerShape(24.dp)).padding(horizontal = 18.dp, vertical = 13.dp)) {
            if (text.isEmpty()) Text("Message Jarvis", style = MaterialTheme.typography.bodyLarge.copy(color = Faint))
            BasicTextField(text, { text = it.take(2000) }, textStyle = MaterialTheme.typography.bodyLarge, cursorBrush = SolidColor(p.accent), maxLines = 6,
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Send), keyboardActions = KeyboardActions(onSend = { send() }), modifier = Modifier.fillMaxWidth())
        }
        Spacer(Modifier.size(8.dp))
        val ready = text.isNotBlank() && !state.thinking
        if (text.isBlank()) MicButton(state) else
        Box(Modifier.tap(enabled = ready, kind = null) { send() }.size(48.dp).clip(CircleShape).background(if (ready) androidx.compose.ui.graphics.lerp(p.accent, Color.Black, 0.3f) else p.bar), contentAlignment = Alignment.Center) {
            Icon(Ic.Send, if (ready) Color.White else Muted, 20.dp)
        }
    }
}

// hold to talk: press and hold, speak, let go to send. Asks for the microphone the first time.
@Composable
private fun MicButton(state: AppState) {
    val p = LocalPalette.current
    val haptic = rememberHaptics()
    val ctx = androidx.compose.ui.platform.LocalContext.current
    val ask = androidx.activity.compose.rememberLauncherForActivityResult(androidx.activity.result.contract.ActivityResultContracts.RequestPermission()) { }
    val scale by androidx.compose.animation.core.animateFloatAsState(if (state.listening) 1.25f + 0.25f * state.voice.level else 1f, androidx.compose.animation.core.spring(0.5f, 500f), label = "mic")
    Box(Modifier.size(48.dp).scale(scale).clip(CircleShape).background(if (state.listening) androidx.compose.ui.graphics.lerp(p.accent, Color.Black, 0.3f) else p.bar).border(0.8.dp, p.edge.copy(alpha = 0.16f), CircleShape)
        .pointerInput(Unit) {
            detectTapGestures(onPress = {
                if (androidx.core.content.ContextCompat.checkSelfPermission(ctx, android.Manifest.permission.RECORD_AUDIO) != android.content.pm.PackageManager.PERMISSION_GRANTED) { ask.launch(android.Manifest.permission.RECORD_AUDIO); return@detectTapGestures }
                if (state.thinking) return@detectTapGestures
                haptic(CONFIRM); state.startTalking()
                tryAwaitRelease()
                state.stopTalking(); haptic(TAP)
            })
        }, contentAlignment = Alignment.Center) {
        Icon(Ic.Mic, if (state.listening) Color.White else Muted, 20.dp)
    }
}

// ---------- the conversation's pieces ----------
// Your messages: accent bubbles on the right with the tail at the bottom right. Jarvis: frosted cards on the left
// with a header (his mark, name, time) and a footer of actions, the tail at the top left by his mark.
private val MINE = RoundedCornerShape(22.dp, 22.dp, 6.dp, 22.dp)
private val HIS = RoundedCornerShape(6.dp, 22.dp, 22.dp, 22.dp)
private val TIME = java.text.DateFormat.getTimeInstance(java.text.DateFormat.SHORT)

@Composable
private fun MineBubble(text: String, modifier: Modifier) {
    val p = LocalPalette.current
    Box(Modifier.fillMaxWidth().padding(start = 48.dp), contentAlignment = Alignment.CenterEnd) {
        Text(text, modifier.clip(MINE)
            .background(Brush.verticalGradient(listOf(androidx.compose.ui.graphics.lerp(p.accent, Color.Black, 0.46f), androidx.compose.ui.graphics.lerp(p.accent, Color.Black, 0.58f))))
            .border(0.8.dp, Brush.verticalGradient(listOf(p.accentSoft.copy(alpha = 0.45f), p.accent.copy(alpha = 0.12f))), MINE)
            .padding(horizontal = 16.dp, vertical = 11.dp),
            style = MaterialTheme.typography.bodyLarge.copy(color = Color.White))
    }
}

@Composable
private fun Card(modifier: Modifier = Modifier, tint: Color, header: @Composable androidx.compose.foundation.layout.RowScope.() -> Unit, body: @Composable androidx.compose.foundation.layout.ColumnScope.() -> Unit) {
    Column(modifier.fillMaxWidth().padding(end = 22.dp)) {
        Row(Modifier.padding(start = 2.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically, content = header)
        Column(Modifier.fillMaxWidth().clip(HIS)
            .background(Brush.verticalGradient(listOf(androidx.compose.ui.graphics.lerp(LocalPalette.current.bar, tint, 0.07f).copy(alpha = 0.97f), androidx.compose.ui.graphics.lerp(LocalPalette.current.bg, LocalPalette.current.bar, 0.6f).copy(alpha = 0.97f))))
            .border(0.7.dp, Brush.verticalGradient(listOf(LocalPalette.current.edge.copy(alpha = 0.26f), LocalPalette.current.edge.copy(alpha = 0.06f))), HIS)
            .padding(horizontal = 16.dp, vertical = 14.dp), content = body)
    }
}

@Composable
private fun ReplyCard(state: AppState, m: Msg, onCopy: () -> Unit) {
    val p = LocalPalette.current
    val haptic = rememberHaptics()
    val tint = if (m.notice) Sun else p.accent
    Card(tint = tint, header = {
        if (m.notice) Box(Modifier.size(22.dp), contentAlignment = Alignment.Center) { Dot(Sun, 8.dp) } else MarkGlyph(22.dp)
        Spacer(Modifier.width(8.dp))
        Label(if (m.notice) "For you" else "Jarvis", color = if (m.notice) Sun else p.accentSoft)
        Spacer(Modifier.width(8.dp))
        Label(TIME.format(java.util.Date(m.at)), color = Faint)
    }) {
        Rich(m.text)
        m.ask?.let { q ->
            Spacer(Modifier.height(12.dp))
            Chip(m.askLabel ?: "Try again", Ic.Spark, lit = true) { haptic(TAP); state.draft = null; state.send(q) }
        }
        if (!m.notice) {
            Spacer(Modifier.height(12.dp))
            Box(Modifier.fillMaxWidth().height(0.6.dp).background(Hairline))
            Spacer(Modifier.height(10.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                val on = state.speakingId == m.id && state.voice.talking
                Chip(if (on) "Stop" else "Listen", if (on) Ic.Close else Ic.Spark, lit = on) { haptic(TAP); if (on) state.hush() else state.say(m.text, m.id) }
                Chip("Copy", Ic.List) { onCopy() }
            }
        }
    }
}

@Composable
private fun Chip(text: String, icon: Ic, lit: Boolean = false, onClick: () -> Unit) {
    val p = LocalPalette.current
    val shape = RoundedCornerShape(50)
    Row(Modifier.tap(kind = null, scale = 0.92f, onClick = onClick).heightIn(min = 36.dp).clip(shape).background(if (lit) p.accent.copy(alpha = 0.22f) else Color.White.copy(alpha = 0.05f))
        .border(0.6.dp, if (lit) p.accent.copy(alpha = 0.6f) else Hairline, shape).padding(horizontal = 12.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Icon(icon, if (lit) p.accentSoft else Muted, 14.dp)
        Spacer(Modifier.width(6.dp))
        Text(text, style = MaterialTheme.typography.labelMedium.copy(color = if (lit) Ink else Muted))
    }
}

// a thin HUD line with a light running along it while Jarvis works
@Composable
private fun ScanLine() {
    val p = LocalPalette.current
    val t = androidx.compose.animation.core.rememberInfiniteTransition(label = "scan")
    val x by t.animateFloat(-0.3f, 1.3f, androidx.compose.animation.core.infiniteRepeatable(androidx.compose.animation.core.tween(1400, easing = androidx.compose.animation.core.FastOutSlowInEasing)), label = "x")
    androidx.compose.foundation.Canvas(Modifier.fillMaxWidth().height(4.dp).clip(RoundedCornerShape(50)).background(Color.Black.copy(alpha = 0.35f)).border(0.5.dp, Color.White.copy(alpha = 0.08f), RoundedCornerShape(50))) {
        val w = size.width * 0.3f
        drawRect(Brush.horizontalGradient(listOf(Color.Transparent, p.accentSoft, Color.Transparent), startX = size.width * x - w / 2, endX = size.width * x + w / 2),
            topLeft = androidx.compose.ui.geometry.Offset(size.width * x - w / 2, 0f), size = androidx.compose.ui.geometry.Size(w, size.height))
    }
}
