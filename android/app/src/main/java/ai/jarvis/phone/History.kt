package ai.jarvis.phone

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.border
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
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

// Chat history (owner's ask, 2026-12-08): pinned answers first, then past chats by day; a search across both; a chat opened
// read-only with Continue, Pin and Delete. Everything here comes from this phone's encrypted file (ChatVault), never the PC.

private val DAY_TIME = java.text.DateFormat.getTimeInstance(java.text.DateFormat.SHORT)

@Composable
fun HistoryScreen(state: AppState, top: Int, bottom: Int) {
    var open by rememberSaveable { mutableStateOf<String?>(null) }
    var jump by remember { mutableStateOf(-1) }
    BackHandler(open != null) { open = null }
    // a chat picked in the search sheet: open it at the line that matched
    LaunchedEffect(SearchNav.chat) { SearchNav.chat?.let { (id, line) -> jump = line; open = id; SearchNav.chat = null } }
    AnimatedContent(open, transitionSpec = { fadeIn(tween(220)) togetherWith fadeOut(tween(160)) }, label = "hist") { id ->
        val c = id?.let { i -> state.chatHistory.log.convos.firstOrNull { it.id == i } }
        if (c != null) Transcript(state, c, jump, top, bottom, onBack = { open = null })
        else HistoryList(state, top, bottom, onOpen = { cid, line -> jump = line; open = cid })
    }
}

@Composable
private fun HistoryList(state: AppState, top: Int, bottom: Int, onOpen: (String, Int) -> Unit) {
    val p = LocalPalette.current
    val haptic = rememberHaptics()
    val clip = LocalClipboardManager.current
    var q by rememberSaveable { mutableStateOf("") }
    var wipe by remember { mutableStateOf(false) }
    val log = state.chatHistory.log
    val now = rememberNow()
    val hits = remember(q, log) { ChatLogs.search(log, q) }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(start = 14.dp, end = 14.dp, top = top.dp, bottom = bottom.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        item(key = "head") {
            Row(verticalAlignment = Alignment.CenterVertically) {
                IconBtn(G.Back, "Back to chat") { haptic(TICK); state.historyOpen = false }
                Spacer(Modifier.width(12.dp))
                Text("Chat history", Modifier.weight(1f), style = TextStyle(fontSize = 20.sp, fontWeight = FontWeight.SemiBold, letterSpacing = (-0.2).sp, color = p.ink))
                CodeChip("HIST")
            }
        }
        if (!state.chatHistory.ready) {
            item(key = "closed") {
                Panel("HST-00", "History is closed", status = if (state.chatHistory.enabled) "Locked" else "Off", statusColor = Sun) {
                    Text(if (state.chatHistory.enabled) "Your saved chats open with your fingerprint. Lock Jarvis and unlock it again to read them."
                        else "Chat history is off. Turn it on in You → Privacy to keep chats and pin answers on this phone.",
                        style = TextStyle(fontSize = 14.sp, lineHeight = 20.sp, color = p.mut))
                }
            }
            return@LazyColumn
        }
        item(key = "search") { SearchBox(q) { q = it } }
        if (q.isNotBlank()) {
            if (hits.isEmpty()) item(key = "none") { Quiet("Nothing in your chats matches “${q.trim()}”.") }
            else item(key = "count") { Label("${hits.size}${if (hits.size >= 60) "+" else ""} found") }
            items(hits, key = { h -> h.pin?.key?.let { "p$it" } ?: "${h.convo?.id}:${h.line}" }) { h ->
                HitRow(h, q, now) {
                    haptic(TAP)
                    val pin = h.pin
                    if (pin != null) state.chatHistory.log.convos.firstOrNull { it.id == pin.convo }?.let { c -> onOpen(c.id, c.lines.indexOfFirst { it.at == pin.at && it.text == pin.answer }) }
                        ?: run { clip.setText(AnnotatedString(pin.answer)); state.toast("That chat is gone. The answer is copied.") }
                    else h.convo?.let { onOpen(it.id, h.line) }
                }
            }
            return@LazyColumn
        }
        if (log.convos.isEmpty() && log.pins.isEmpty()) {
            item(key = "empty") { Quiet("No saved chats yet. Ask Jarvis something and it shows up here. Tap Pin under an answer to keep it at the top.") }
            return@LazyColumn
        }
        if (log.pins.isNotEmpty()) {
            item(key = "pinsLabel") { Label("Pinned") }
            items(log.pins, key = { "pin" + it.key }) { pin ->
                PinCard(pin, onCopy = { clip.setText(AnnotatedString(pin.answer)); haptic(CONFIRM); state.toast("Copied") },
                    onUnpin = { haptic(TAP); val before = log; state.chatHistory.unpin(pin.key); Undo.offer("Answer unpinned") { state.chatHistory.restore(before) } },
                    onAsk = pin.question.takeIf { it.isNotBlank() }?.let { qq -> { haptic(TAP); state.historyOpen = false; state.send(qq) } })
            }
        }
        log.convos.groupBy { ChatLogs.dayLabel(it.updated, now) }.forEach { (day, cs) ->
            item(key = "day$day") { Label(day) }
            items(cs, key = { "c" + it.id }) { c -> ConvoRow(c) { haptic(TAP); onOpen(c.id, -1) } }
        }
        item(key = "wipe") {
            Column(Modifier.padding(top = 12.dp)) {
                Btn(if (wipe) "Tap again to delete every chat" else "Delete all chats", BtnKind.D, Modifier.fillMaxWidth(), glyph = G.Trash) {
                    if (wipe) {
                        haptic(REJECT); val before = log; state.chatHistory.deleteAll(); state.newChat(); wipe = false
                        Undo.offer("Deleted every saved chat") { state.chatHistory.restore(before) }
                    } else { wipe = true }
                }
                Text(if (wipe) "Pinned answers go too. You get a few seconds to undo it." else "Saved only on this phone, encrypted, and opened with your fingerprint.",
                    Modifier.padding(top = 8.dp, start = 4.dp), style = TextStyle(fontSize = 12.5.sp, color = p.fnt))
            }
        }
    }
}

@Composable
private fun SearchBox(q: String, onChange: (String) -> Unit) {
    val p = LocalPalette.current
    val shape = RoundedCornerShape(16.dp)
    Row(Modifier.fillMaxWidth().clip(shape).background(p.s2).border(1.dp, if (q.isNotEmpty()) p.accent.copy(alpha = 0.55f) else p.line2, shape)
        .padding(start = 14.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        Glyph(G.Search, p.mut, 18.dp)
        Spacer(Modifier.width(10.dp))
        Box(Modifier.weight(1f).heightIn(min = 48.dp), contentAlignment = Alignment.CenterStart) {
            if (q.isEmpty()) Text("Search your chats", style = TextStyle(fontSize = 15.sp, color = p.fnt))
            BasicTextField(q, { onChange(it.take(100)) }, singleLine = true, textStyle = TextStyle(fontSize = 15.sp, color = p.ink), cursorBrush = SolidColor(p.accent),
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search), modifier = Modifier.fillMaxWidth())
        }
        if (q.isNotEmpty()) Box(Modifier.tap(kind = TICK) { onChange("") }.size(44.dp), contentAlignment = Alignment.Center) { Glyph(G.X, p.mut, 16.dp) }
    }
}

@Composable
private fun Label(s: String) {
    val p = LocalPalette.current
    Text(s.uppercase(), Modifier.padding(start = 4.dp, top = 8.dp), style = monoStyle(11f, p.fnt, FontWeight.Medium, 0.14f))
}

@Composable
private fun Quiet(s: String) {
    val p = LocalPalette.current
    Text(s, Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 24.dp), style = TextStyle(fontSize = 14.sp, lineHeight = 20.sp, color = p.mut), textAlign = androidx.compose.ui.text.style.TextAlign.Center)
}

private val ROW = RoundedCornerShape(18.dp)

@Composable
private fun ConvoRow(c: Convo, onClick: () -> Unit) {
    val p = LocalPalette.current
    Row(Modifier.fillMaxWidth().tap(scale = 0.98f, onClick = onClick).clip(ROW).background(p.s1).border(1.dp, p.line, ROW).padding(horizontal = 16.dp, vertical = 14.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(c.title, style = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.SemiBold, color = p.ink), maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (c.lastReply.isNotEmpty()) Text(c.lastReply, Modifier.padding(top = 3.dp), style = TextStyle(fontSize = 13.sp, lineHeight = 18.sp, color = p.mut), maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
        Spacer(Modifier.width(12.dp))
        Column(horizontalAlignment = Alignment.End) {
            Text(DAY_TIME.format(java.util.Date(c.updated)), style = monoStyle(11f, p.fnt))
            Text("${c.lines.count { it.mine }} asked", Modifier.padding(top = 3.dp), style = monoStyle(11f, p.fnt))
        }
    }
}

@Composable
private fun PinCard(pin: Pin, onCopy: () -> Unit, onUnpin: () -> Unit, onAsk: (() -> Unit)?) {
    val p = LocalPalette.current
    var full by remember { mutableStateOf(false) }
    Column(Modifier.fillMaxWidth().clip(ROW).background(lerp(p.s1, p.accent, 0.06f)).border(1.dp, p.accent.copy(alpha = 0.30f), ROW)
        .tap(kind = TICK, scale = 0.99f) { full = !full }.padding(start = 16.dp, end = 16.dp, top = 14.dp, bottom = 6.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Glyph(G.Pin, p.accent, 14.dp)
            Spacer(Modifier.width(8.dp))
            Text(pin.question.ifBlank { "Pinned answer" }.let(ChatLogs::oneLine), Modifier.weight(1f), style = TextStyle(fontSize = 13.sp, color = p.mut), maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(ChatLogs.dayLabel(pin.at, System.currentTimeMillis()), style = monoStyle(11f, p.fnt))
        }
        Spacer(Modifier.height(8.dp))
        if (full) Rich(pin.answer) else Text(pin.answer.let(ChatLogs::oneLine), style = TextStyle(fontSize = 14.5.sp, lineHeight = 21.sp, color = p.ink), maxLines = 4, overflow = TextOverflow.Ellipsis)
        Row(Modifier.offset(x = (-10).dp).padding(top = 4.dp)) {
            Act(G.Copy, "Copy") { onCopy() }
            if (onAsk != null) Act(G.Refresh, "Ask again") { onAsk() }
            Act(G.X, "Unpin") { onUnpin() }
        }
    }
}

@Composable
private fun HitRow(h: Hit, q: String, now: Long, onClick: () -> Unit) {
    val p = LocalPalette.current
    val snip = ChatLogs.snippet(h.text, q)
    val text = buildAnnotatedString {
        append(snip)
        ChatLogs.marks(snip, q).forEach { r -> addStyle(SpanStyle(color = p.accent, fontWeight = FontWeight.SemiBold), r.first, r.last + 1) }
    }
    val mine = h.convo?.lines?.getOrNull(h.line)?.mine == true
    Column(Modifier.fillMaxWidth().tap(scale = 0.98f, onClick = onClick).clip(ROW).background(p.s1).border(1.dp, if (h.pin != null) p.accent.copy(alpha = 0.3f) else p.line, ROW)
        .padding(horizontal = 16.dp, vertical = 12.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            if (h.pin != null) { Glyph(G.Pin, p.accent, 13.dp); Spacer(Modifier.width(6.dp)) }
            Text(buildAnnotatedString {
                withStyle(SpanStyle(color = if (mine) p.accentSoft else p.mut)) { append(if (h.pin != null) "Pinned" else if (mine) "You" else "Jarvis") }
                append(" · ")
                append(h.convo?.title ?: h.pin?.question?.let(ChatLogs::oneLine).orEmpty())
            }, Modifier.weight(1f), style = TextStyle(fontSize = 12.5.sp, color = p.fnt), maxLines = 1, overflow = TextOverflow.Ellipsis)
            Spacer(Modifier.width(8.dp))
            Text(ChatLogs.dayLabel(h.at, now), style = monoStyle(11f, p.fnt))
        }
        Text(text, Modifier.padding(top = 5.dp), style = TextStyle(fontSize = 14.sp, lineHeight = 20.sp, color = p.ink), maxLines = 3, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
private fun Transcript(state: AppState, c: Convo, jump: Int, top: Int, bottom: Int, onBack: () -> Unit) {
    val p = LocalPalette.current
    val haptic = rememberHaptics()
    val clip = LocalClipboardManager.current
    val list = rememberLazyListState()
    LaunchedEffect(c.id) { if (jump >= 0) list.scrollToItem(jump + 1) }
    LazyColumn(Modifier.fillMaxSize(), state = list, contentPadding = PaddingValues(start = 14.dp, end = 14.dp, top = top.dp, bottom = bottom.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item(key = "head") {
            Column {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    IconBtn(G.Back, "Back to history") { haptic(TICK); onBack() }
                    Spacer(Modifier.width(12.dp))
                    Column(Modifier.weight(1f)) {
                        Text(c.title, style = TextStyle(fontSize = 17.sp, fontWeight = FontWeight.SemiBold, color = p.ink), maxLines = 2, overflow = TextOverflow.Ellipsis)
                        Text("${ChatLogs.dayLabel(c.started, System.currentTimeMillis())} · ${DAY_TIME.format(java.util.Date(c.started))}", style = monoStyle(11f, p.fnt))
                    }
                }
                Row(Modifier.padding(top = 12.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Btn("Continue this chat", BtnKind.P, Modifier.weight(1f), glyph = G.Chat, enabled = !state.thinking) { haptic(CONFIRM); state.continueChat(c.id) }
                    // one tap: the undo bar brings it back
                    Btn("Delete", BtnKind.D, glyph = G.Trash) {
                        haptic(REJECT); val before = state.chatHistory.log; state.deleteChat(c.id); onBack()
                        Undo.offer("Chat deleted") { state.chatHistory.restore(before) }
                    }
                }
            }
        }
        items(c.lines.size, key = { i -> "l$i" }) { i ->
            val l = c.lines[i]
            if (l.mine) Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.CenterEnd) {
                Text(l.text, Modifier.widthIn(max = 320.dp).clip(RoundedCornerShape(20.dp, 20.dp, 6.dp, 20.dp)).background(lerp(p.s2, p.accent, 0.16f))
                    .border(1.dp, p.accent.copy(alpha = if (i == jump) 0.8f else 0.34f), RoundedCornerShape(20.dp, 20.dp, 6.dp, 20.dp)).padding(horizontal = 16.dp, vertical = 12.dp),
                    style = TextStyle(fontSize = 15.sp, lineHeight = 22.sp, color = p.ink))
            } else Column {
                val shape = RoundedCornerShape(6.dp, 20.dp, 20.dp, 20.dp)
                Row(Modifier.padding(start = 4.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(if (l.notice) "FOR YOU" else "JARVIS", style = monoStyle(11f, if (l.notice) Sun else p.accent, FontWeight.Medium, 0.14f))
                    Spacer(Modifier.width(8.dp))
                    Text(DAY_TIME.format(java.util.Date(l.at)), style = monoStyle(11f, p.fnt))
                }
                Column(Modifier.fillMaxWidth().clip(shape).background(p.s1).border(1.dp, if (i == jump) p.accent.copy(alpha = 0.6f) else p.line, shape).padding(horizontal = 16.dp, vertical = 14.dp)) { Rich(l.text) }
                if (!l.notice) Row(Modifier.padding(top = 6.dp).offset(x = (-6).dp)) {
                    Act(G.Copy, "Copy") { clip.setText(AnnotatedString(l.text)); haptic(CONFIRM) }
                    val pinned = state.chatHistory.pinned(ChatLogs.pinKey(l.at, l.text))
                    Act(G.Pin, if (pinned) "Pinned" else "Pin", lit = pinned) {
                        haptic(CONFIRM); state.togglePin(l.at, l.text, c.lines.subList(0, i).lastOrNull { it.mine }?.text.orEmpty(), c.id)
                    }
                }
            }
        }
    }
}
