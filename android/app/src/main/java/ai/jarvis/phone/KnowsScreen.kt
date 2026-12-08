package ai.jarvis.phone

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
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
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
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
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

// "Jarvis knows" (owner's ask, 2026-12-08): everything Jarvis has learned about you, from the PC's memory. Opens with a fresh
// fingerprint, shows nothing on a resident's phone, and is kept in memory only (Knows.kt, AppState.openKnows). Each thing can be
// fixed, moved between "always in mind" and "when it fits", or forgotten; guesses from past chats wait at the top to be kept or dropped.

private val ROW = RoundedCornerShape(18.dp)

@Composable
fun KnowsScreen(state: AppState, top: Int, bottom: Int) {
    val p = LocalPalette.current
    val haptic = rememberHaptics()
    var q by rememberSaveable { mutableStateOf("") }
    var openId by rememberSaveable { mutableStateOf<Long?>(null) }
    BackHandler(openId != null) { openId = null }
    val k = state.knows
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(start = 14.dp, end = 14.dp, top = top.dp, bottom = bottom.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        item(key = "head") {
            Column {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    IconBtn(G.Back, "Back to You") { haptic(TICK); state.knowsOpen = false }
                    Spacer(Modifier.width(12.dp))
                    Column(Modifier.weight(1f)) {
                        Text("Jarvis knows", style = TextStyle(fontSize = 20.sp, fontWeight = FontWeight.SemiBold, letterSpacing = (-0.2).sp, color = p.ink))
                        Text(if (k != null) Knows.summary(k) else "What he's learned about you", style = monoStyle(11.5f, p.fnt))
                    }
                    if (k != null) IconBtn(G.Refresh, "Refresh") { haptic(TICK); state.refreshKnows() }
                    else CodeChip("MEM")
                }
                state.knowsNote?.let { n ->
                    Text(n, Modifier.padding(top = 10.dp, start = 4.dp).semantics { contentDescription = n }, style = TextStyle(fontSize = 13.5.sp, lineHeight = 19.sp, color = p.accentSoft))
                }
            }
        }
        if (state.resident) {
            item(key = "resident") { Quiet("This is only on the owner's phone.") }
            return@LazyColumn
        }
        if (k == null) {
            item(key = "closed") {
                Panel("MEM-00", "Opens with your fingerprint", status = if (state.knowsBusy) "Waiting" else "Locked", statusColor = Sun) {
                    Text("See everything Jarvis has learned about you, fix what's wrong, and delete anything you don't want him to keep. It stays open for 10 minutes and closes when Jarvis locks.",
                        style = TextStyle(fontSize = 14.sp, lineHeight = 20.sp, color = p.mut))
                    Btn(if (state.knowsBusy) "Waiting for your fingerprint…" else "Open with fingerprint", BtnKind.P, Modifier.fillMaxWidth().padding(top = 14.dp), glyph = G.Lock, enabled = !state.knowsBusy) {
                        haptic(TAP); state.openKnows()
                    }
                }
            }
            return@LazyColumn
        }
        item(key = "teach") { TeachBox(state) }
        if (k.pending.isNotEmpty()) {
            item(key = "pendLabel") { Label("Check these · guessed from your chats") }
            items(k.pending, key = { "g" + it.id }) { g -> GuessCard(state, g) }
        }
        if (k.items.size > 6) item(key = "search") { Search(q) { q = it } }
        if (q.isNotBlank()) {
            val hits = k.search(q)
            if (hits.isEmpty()) item(key = "none") { Quiet("Nothing he knows matches “${q.trim()}”.") }
            items(hits, key = { "h" + it.id }) { f -> KnownRow(state, f, openId == f.id) { openId = if (openId == f.id) null else f.id } }
            return@LazyColumn
        }
        if (k.items.isEmpty() && k.pending.isEmpty()) {
            item(key = "empty") { Quiet("He doesn't know anything about you yet. Tell him something above, or say “remember that…” in a chat.") }
        }
        if (k.always.isNotEmpty()) {
            item(key = "alwaysLabel") { Label("Always in mind · ${k.always.size}") }
            items(k.always, key = { "a" + it.id }) { f -> KnownRow(state, f, openId == f.id) { openId = if (openId == f.id) null else f.id } }
        }
        if (k.sometimes.isNotEmpty()) {
            item(key = "someLabel") { Label("When it comes up · ${k.sometimes.size}") }
            items(k.sometimes, key = { "s" + it.id }) { f -> KnownRow(state, f, openId == f.id) { openId = if (openId == f.id) null else f.id } }
        }
        item(key = "foot") {
            Text("Always in mind: he uses it in every answer. When it comes up: he recalls it when it fits. To wipe everything at once, use Settings → Memory on the PC.",
                Modifier.padding(top = 12.dp, start = 4.dp, end = 4.dp), style = TextStyle(fontSize = 12.5.sp, lineHeight = 17.sp, color = p.fnt))
        }
    }
}

@Composable
private fun TeachBox(state: AppState) {
    val p = LocalPalette.current
    val haptic = rememberHaptics()
    var t by rememberSaveable { mutableStateOf("") }
    val shape = RoundedCornerShape(16.dp)
    val send = { if (t.isNotBlank() && !state.knowsBusy) { haptic(CONFIRM); state.teach(t); t = "" } }
    Row(Modifier.fillMaxWidth().clip(shape).background(p.s2).border(1.dp, if (t.isNotEmpty()) p.accent.copy(alpha = 0.55f) else p.line2, shape)
        .padding(start = 14.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        Glyph(G.Spark, p.mut, 18.dp)
        Spacer(Modifier.width(10.dp))
        Box(Modifier.weight(1f).heightIn(min = 52.dp).padding(vertical = 8.dp), contentAlignment = Alignment.CenterStart) {
            if (t.isEmpty()) Text("Tell him something about you", style = TextStyle(fontSize = 15.sp, color = p.fnt))
            BasicTextField(t, { t = it.take(Knows.MAX_LEN) }, textStyle = TextStyle(fontSize = 15.sp, lineHeight = 21.sp, color = p.ink), cursorBrush = SolidColor(p.accent),
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Done), keyboardActions = KeyboardActions(onDone = { send() }),
                modifier = Modifier.fillMaxWidth().semantics { contentDescription = "Tell Jarvis something about you" })
        }
        Box(Modifier.tap(enabled = t.isNotBlank() && !state.knowsBusy, kind = null) { send() }.size(48.dp).semantics { contentDescription = "Save" }, contentAlignment = Alignment.Center) {
            Glyph(G.Plus, if (t.isNotBlank()) p.accent else p.fnt, 20.dp)
        }
    }
}

@Composable
private fun GuessCard(state: AppState, g: Known) {
    val p = LocalPalette.current
    val haptic = rememberHaptics()
    var fixing by remember(g.id) { mutableStateOf(false) }
    var t by remember(g.id) { mutableStateOf(g.text) }
    Column(Modifier.fillMaxWidth().clip(ROW).background(lerp(p.s1, Sun, 0.05f)).border(1.dp, Sun.copy(alpha = 0.35f), ROW).padding(start = 16.dp, end = 16.dp, top = 14.dp, bottom = 6.dp)) {
        if (fixing) EditField(t, "Fix this guess") { t = it } else Text(g.text, style = TextStyle(fontSize = 15.sp, lineHeight = 21.sp, color = p.ink))
        Text("A guess from a past chat. Keep it?", Modifier.padding(top = 4.dp), style = TextStyle(fontSize = 12.5.sp, color = p.mut))
        Row(Modifier.offset(x = (-10).dp).padding(top = 2.dp)) {
            if (fixing) {
                Act(G.Check, "Keep as fixed", enabled = !state.knowsBusy && t.isNotBlank()) { haptic(CONFIRM); state.keepGuess(g, t); fixing = false }
                Act(G.X, "Cancel") { haptic(TICK); t = g.text; fixing = false }
            } else {
                Act(G.Check, "Keep", enabled = !state.knowsBusy) { haptic(CONFIRM); state.keepGuess(g) }
                Act(G.Sliders, "Fix", enabled = !state.knowsBusy) { haptic(TICK); fixing = true }
                Act(G.X, "Drop", enabled = !state.knowsBusy) { haptic(REJECT); state.dropGuess(g) }
            }
        }
    }
}

@Composable
private fun KnownRow(state: AppState, f: Known, open: Boolean, onToggle: () -> Unit) {
    val p = LocalPalette.current
    val haptic = rememberHaptics()
    var editing by remember(f.id) { mutableStateOf(false) }
    var t by remember(f.id, f.text) { mutableStateOf(f.text) }
    var del by remember(f.id) { mutableStateOf(false) }
    Column(Modifier.fillMaxWidth().clip(ROW).background(p.s1).border(1.dp, if (open) p.accent.copy(alpha = 0.4f) else p.line, ROW)) {
        Row(Modifier.fillMaxWidth().tap(kind = TICK, scale = 0.99f) { onToggle(); if (open) { editing = false; del = false } }
            .semantics { stateDescription = if (open) "Open" else "Closed" }.padding(horizontal = 16.dp, vertical = 14.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(f.text, Modifier.weight(1f), style = TextStyle(fontSize = 15.sp, lineHeight = 21.sp, color = p.ink))
            Spacer(Modifier.width(10.dp))
            Glyph(if (open) G.X else G.Chev, p.fnt, 16.dp)
        }
        AnimatedVisibility(open) {
            Column(Modifier.padding(start = 16.dp, end = 16.dp, bottom = 8.dp)) {
                if (editing) {
                    EditField(t, "Fix what Jarvis knows") { t = it }
                    Row(Modifier.padding(top = 10.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Btn("Save", BtnKind.P, Modifier.weight(1f), glyph = G.Check, enabled = !state.knowsBusy && t.isNotBlank() && t.trim() != f.text) { haptic(CONFIRM); state.editKnown(f, t); editing = false }
                        Btn("Cancel", BtnKind.G) { haptic(TICK); t = f.text; editing = false }
                    }
                } else {
                    Text((if (f.from == "chat") "Learned from a chat" else "You told him") + if (f.created > 0) " · " + ChatLogs.dayLabel(f.created, System.currentTimeMillis()) else "",
                        style = monoStyle(11f, p.fnt))
                    SetRow("Always in mind", if (f.always) "He uses this in every answer." else "He recalls this when it fits.", f.always, first = true) { on -> haptic(TICK); state.setAlways(f, on) }
                    Row(Modifier.padding(top = 4.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Btn("Fix", BtnKind.S, Modifier.weight(1f), glyph = G.Sliders, enabled = !state.knowsBusy) { haptic(TICK); editing = true; del = false }
                        Btn(if (del) "Tap again to forget" else "Forget", BtnKind.D, Modifier.weight(1f), glyph = G.Trash, enabled = !state.knowsBusy) {
                            if (del) { haptic(REJECT); state.forgetKnown(f); del = false } else del = true
                        }
                    }
                    if (del) Text("He won't know this anymore. This can't be undone.", Modifier.padding(top = 8.dp, start = 4.dp), style = TextStyle(fontSize = 12.5.sp, color = p.mut))
                }
            }
        }
    }
}

@Composable
private fun EditField(value: String, label: String, onChange: (String) -> Unit) {
    val p = LocalPalette.current
    val shape = RoundedCornerShape(14.dp)
    BasicTextField(value, { onChange(it.take(Knows.MAX_LEN)) }, textStyle = TextStyle(fontSize = 15.sp, lineHeight = 21.sp, color = p.ink), cursorBrush = SolidColor(p.accent),
        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
        modifier = Modifier.fillMaxWidth().clip(shape).background(p.s2).border(1.dp, p.accent.copy(alpha = 0.5f), shape).padding(horizontal = 12.dp, vertical = 12.dp)
            .semantics { contentDescription = label })
}

@Composable
private fun Search(q: String, onChange: (String) -> Unit) {
    val p = LocalPalette.current
    val shape = RoundedCornerShape(16.dp)
    Row(Modifier.fillMaxWidth().clip(shape).background(p.s2).border(1.dp, if (q.isNotEmpty()) p.accent.copy(alpha = 0.55f) else p.line2, shape)
        .padding(start = 14.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        Glyph(G.Search, p.mut, 18.dp)
        Spacer(Modifier.width(10.dp))
        Box(Modifier.weight(1f).heightIn(min = 48.dp), contentAlignment = Alignment.CenterStart) {
            if (q.isEmpty()) Text("Search what he knows", style = TextStyle(fontSize = 15.sp, color = p.fnt))
            BasicTextField(q, { onChange(it.take(100)) }, singleLine = true, textStyle = TextStyle(fontSize = 15.sp, color = p.ink), cursorBrush = SolidColor(p.accent),
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search), modifier = Modifier.fillMaxWidth().semantics { contentDescription = "Search what Jarvis knows" })
        }
        if (q.isNotEmpty()) Box(Modifier.tap(kind = TICK) { onChange("") }.size(44.dp).semantics { contentDescription = "Clear search" }, contentAlignment = Alignment.Center) { Glyph(G.X, p.mut, 16.dp) }
    }
}

@Composable
private fun Act(g: G, label: String, enabled: Boolean = true, onClick: () -> Unit) {
    val p = LocalPalette.current
    Row(Modifier.tap(enabled, kind = null, scale = 0.94f, onClick = onClick).heightIn(min = 44.dp).padding(horizontal = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        Glyph(g, if (enabled) p.mut else p.fnt, 15.dp)
        Spacer(Modifier.width(6.dp))
        Text(label, style = TextStyle(fontSize = 13.5.sp, fontWeight = FontWeight.Medium, color = if (enabled) p.mut else p.fnt))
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
    Text(s, Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 24.dp), style = TextStyle(fontSize = 14.sp, lineHeight = 20.sp, color = p.mut), textAlign = TextAlign.Center)
}
