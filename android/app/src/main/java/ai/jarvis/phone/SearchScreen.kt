package ai.jarvis.phone

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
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
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

// The search sheet (Search.kt has the rules): one box, results grouped by what they are, a filter row to narrow to one
// kind, and each result opens where it lives. Opened from the bar's search button and the drawer.

private val ROW = RoundedCornerShape(18.dp)
/** How many of each kind "All" shows before "See all". */
private const val FEW = 4

@Composable
fun SearchScreen(state: AppState, onClose: () -> Unit, onGo: (String) -> Unit) {
    val p = LocalPalette.current
    val haptic = rememberHaptics()
    val ctx = LocalContext.current
    val clip = LocalClipboardManager.current
    val keys = LocalSoftwareKeyboardController.current
    var q by rememberSaveable { mutableStateOf("") }
    var only by rememberSaveable { mutableStateOf<Finder.Kind?>(null) }
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { runCatching { focus.requestFocus() } }
    BackHandler { onClose() }

    val log = state.chatHistory.log
    val knows = state.knows
    val reminders = remember { Reminders.all(ctx) }
    val go = remember(q, state.resident) { Finder.spots(Finder.SCREENS, q, state.resident) }
    val sets = remember(q, state.resident) { Finder.spots(Finder.SETTINGS, q, state.resident) }
    val rems = remember(q, reminders) { Finder.reminders(reminders, q) }
    val mem = remember(q, knows) { Finder.memory(knows, q) }
    val chats = remember(q, log) { if (state.chatHistory.ready) ChatLogs.search(log, q) else emptyList() }
    val counts = mapOf(Finder.Kind.Go to go.size, Finder.Kind.Chat to chats.size, Finder.Kind.Reminder to rems.size, Finder.Kind.Memory to mem.size, Finder.Kind.Setting to sets.size)
    val searching = Finder.terms(q).isNotEmpty()
    val open = { place: String -> haptic(TAP); state.recentSearches = Finder.recent(state.recentSearches, q); keys?.hide(); onGo(place) }
    fun <T> pick(kind: Finder.Kind, list: List<T>) = when (only) { null -> list.take(FEW); kind -> list; else -> emptyList() }

    Column(Modifier.fillMaxSize().background(p.bg).statusBarsPadding().imePadding()) {
        Row(Modifier.padding(start = 14.dp, end = 14.dp, top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            IconBtn(G.Back, "Close search") { haptic(TICK); onClose() }
            Spacer(Modifier.width(10.dp))
            val shape = RoundedCornerShape(16.dp)
            Row(Modifier.weight(1f).clip(shape).background(p.s2).border(1.dp, if (q.isNotEmpty()) p.accent.copy(alpha = 0.55f) else p.line2, shape)
                .padding(start = 14.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                Glyph(G.Search, p.mut, 18.dp)
                Spacer(Modifier.width(10.dp))
                Box(Modifier.weight(1f).heightIn(min = 48.dp), contentAlignment = Alignment.CenterStart) {
                    if (q.isEmpty()) Text("Search Jarvis", style = TextStyle(fontSize = 15.sp, color = p.fnt))
                    BasicTextField(q, { q = it.take(100) }, singleLine = true, textStyle = TextStyle(fontSize = 15.sp, color = p.ink), cursorBrush = SolidColor(p.accent),
                        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                        keyboardActions = KeyboardActions(onSearch = { keys?.hide(); state.recentSearches = Finder.recent(state.recentSearches, q) }),
                        modifier = Modifier.fillMaxWidth().focusRequester(focus).semantics { contentDescription = "Search chats, reminders, memory and settings" })
                }
                if (q.isNotEmpty()) Box(Modifier.tap(kind = TICK) { q = ""; runCatching { focus.requestFocus() } }.size(44.dp).semantics { contentDescription = "Clear search" }, contentAlignment = Alignment.Center) { Glyph(G.X, p.mut, 16.dp) }
            }
        }
        // the filter row: All, then each kind with how many it found
        Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 14.dp, vertical = 10.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Chip("All", null, only == null) { only = null }
            Finder.Kind.entries.filter { !(it == Finder.Kind.Memory && state.resident) && it != Finder.Kind.Go }.forEach { k ->
                Chip(k.label, if (searching) counts[k] else null, only == k) { only = if (only == k) null else k }
            }
        }
        LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(start = 14.dp, end = 14.dp, top = 2.dp, bottom = 32.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (!searching) {
                if (state.recentSearches.isNotEmpty()) {
                    item(key = "recentL") { Head("Recent", null) }
                    items(state.recentSearches, key = { "r$it" }) { s -> Plain(G.History, s, null) { haptic(TICK); q = s } }
                }
                item(key = "hint") {
                    Quiet(if (state.resident) "Find your chats, reminders and settings from one box."
                        else "Find your chats, reminders, what Jarvis knows and settings from one box. Everything is searched on this phone.")
                }
                return@LazyColumn
            }
            val total = counts.filterKeys { only == null || it == only }.values.sum()
            if (total == 0 && !(only in listOf(null, Finder.Kind.Memory) && knows == null && !state.resident)) {
                item(key = "none") { Quiet("Nothing matches “${q.trim()}”${only?.let { " in ${it.label.lowercase()}" } ?: ""}.") }
            }
            if (only == null && go.isNotEmpty()) {
                item(key = "goL") { Head(Finder.Kind.Go.label, null) }
                items(go.take(3), key = { "g" + it.place }) { s -> Plain(G.Chev, s.title, s.sub) { open(s.place) } }
            }
            val ch = pick(Finder.Kind.Chat, chats)
            if (ch.isNotEmpty()) {
                item(key = "chatL") { Head(Finder.Kind.Chat.label, chats.size.let { if (it >= 60) "60+" else "$it" }, more = only == null && chats.size > FEW) { only = Finder.Kind.Chat } }
                items(ch, key = { h -> h.pin?.key?.let { "p$it" } ?: "c${h.convo?.id}:${h.line}" }) { h ->
                    ChatHit(h, q) {
                        val place = Finder.chatPlace(h, log)
                        if (place != null) open(place) else { clip.setText(AnnotatedString(h.text)); haptic(CONFIRM); state.toast("That chat is gone. The answer is copied.") }
                    }
                }
            } else if (only == Finder.Kind.Chat && !state.chatHistory.ready) {
                item(key = "chatOff") { Quiet(if (state.chatHistory.enabled) "Your chats open with your fingerprint. Lock Jarvis and unlock it again to search them." else "Chat history is off, so there are no saved chats to search. Turn it on in You → Privacy.") }
            }
            val rm = pick(Finder.Kind.Reminder, rems)
            if (rm.isNotEmpty()) {
                item(key = "remL") { Head(Finder.Kind.Reminder.label, "${rems.size}", more = only == null && rems.size > FEW) { only = Finder.Kind.Reminder } }
                items(rm, key = { "m${it.id}" }) { r -> Plain(G.Clock, r.title, r.on.words.replaceFirstChar { it.uppercase() }, q) { open("reminders") } }
            }
            if (!state.resident && (only == null || only == Finder.Kind.Memory)) {
                val mm = pick(Finder.Kind.Memory, mem)
                if (knows == null) {
                    item(key = "memLock") {
                        Column {
                            Head(Finder.Kind.Memory.label, null)
                            Plain(G.Lock, if (state.knowsBusy) "Opening…" else "Search what Jarvis knows too", state.knowsNote ?: "Opens with your fingerprint, for a few minutes") {
                                haptic(TAP); keys?.hide(); state.openKnows(show = false)
                            }
                        }
                    }
                } else if (mm.isNotEmpty()) {
                    item(key = "memL") { Head(Finder.Kind.Memory.label, "${mem.size}", more = only == null && mem.size > FEW) { only = Finder.Kind.Memory } }
                    items(mm, key = { "k${it.id}" }) { k -> Plain(G.Spark, k.text, if (k.always) "Always in mind" else "When it fits", q) { open("knows") } }
                }
            }
            val st = pick(Finder.Kind.Setting, sets)
            if (st.isNotEmpty()) {
                item(key = "setL") { Head(Finder.Kind.Setting.label, "${sets.size}", more = only == null && sets.size > FEW) { only = Finder.Kind.Setting } }
                items(st, key = { "s" + it.place + it.title }) { s -> Plain(G.Sliders, s.title, settingWhere(s), q) { open(s.place) } }
            }
        }
    }
}

/** "Look and feel · Appearance": the settings group, then the panel or what the row belongs to. */
private fun settingWhere(s: Finder.Spot): String {
    val group = SettingsMap.groupOf(s.place.substringAfter(':'))?.title
    return listOfNotNull(group, s.sub.takeIf { it != group }).joinToString(" · ")
}

@Composable
private fun Chip(text: String, count: Int?, on: Boolean, onClick: () -> Unit) {
    val p = LocalPalette.current
    val shape = RoundedCornerShape(50)
    Row(Modifier.tap(kind = TICK, scale = 0.94f, role = Role.Tab, onClick = onClick).semantics { selected = on }.heightIn(min = 36.dp).clip(shape)
        .background(if (on) p.accent.copy(alpha = 0.16f) else p.s1).border(1.dp, if (on) p.accent.copy(alpha = 0.6f) else p.line, shape).padding(horizontal = 14.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Text(text, style = TextStyle(fontSize = 13.5.sp, fontWeight = FontWeight.Medium, color = if (on) p.ink else p.mut))
        if (count != null) Text(" $count", style = monoStyle(12f, if (count > 0) p.accent else p.fnt))
    }
}

@Composable
private fun Head(s: String, count: String?, more: Boolean = false, onMore: () -> Unit = {}) {
    val p = LocalPalette.current
    Row(Modifier.fillMaxWidth().padding(start = 4.dp, top = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(s.uppercase() + (count?.let { " · $it" } ?: ""), Modifier.weight(1f).semantics { heading() }, style = monoStyle(11f, p.fnt, FontWeight.Medium, 0.14f))
        if (more) Text("See all", Modifier.tap(kind = TICK, onClick = onMore).heightIn(min = 32.dp).padding(horizontal = 6.dp, vertical = 6.dp), style = TextStyle(fontSize = 13.sp, fontWeight = FontWeight.Medium, color = p.accent))
    }
}

@Composable
private fun Quiet(s: String) {
    val p = LocalPalette.current
    Text(s, Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 24.dp), style = TextStyle(fontSize = 14.sp, lineHeight = 20.sp, color = p.mut), textAlign = TextAlign.Center)
}

/** The query's words in the accent colour. */
@Composable
private fun lit(s: String, q: String?): AnnotatedString {
    val p = LocalPalette.current
    return buildAnnotatedString {
        append(s)
        if (q != null) ChatLogs.marks(s, q).forEach { r -> addStyle(SpanStyle(color = p.accent, fontWeight = FontWeight.SemiBold), r.first, r.last + 1) }
    }
}

@Composable
private fun Plain(g: G, title: String, sub: String?, q: String? = null, onClick: () -> Unit) {
    val p = LocalPalette.current
    Row(Modifier.fillMaxWidth().tap(scale = 0.98f, onClick = onClick).clip(ROW).background(p.s1).border(1.dp, p.line, ROW).heightIn(min = 52.dp)
        .padding(horizontal = 16.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        Glyph(g, p.mut, 17.dp)
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text(lit(title, q), style = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.Medium, color = p.ink), maxLines = 2, overflow = TextOverflow.Ellipsis)
            if (!sub.isNullOrBlank()) Text(sub, Modifier.padding(top = 2.dp), style = TextStyle(fontSize = 12.5.sp, color = p.mut), maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

@Composable
private fun ChatHit(h: Hit, q: String, onClick: () -> Unit) {
    val p = LocalPalette.current
    val mine = h.convo?.lines?.getOrNull(h.line)?.mine == true
    Column(Modifier.fillMaxWidth().tap(scale = 0.98f, onClick = onClick).clip(ROW).background(p.s1).border(1.dp, if (h.pin != null) p.accent.copy(alpha = 0.3f) else p.line, ROW)
        .padding(horizontal = 16.dp, vertical = 12.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Glyph(if (h.pin != null) G.Pin else G.Chat, if (h.pin != null) p.accent else p.mut, 13.dp)
            Spacer(Modifier.width(6.dp))
            Text(buildAnnotatedString {
                append(if (h.pin != null) "Pinned" else if (mine) "You" else "Jarvis")
                append(" · ")
                append(h.convo?.title ?: h.pin?.question?.let(ChatLogs::oneLine).orEmpty())
            }, Modifier.weight(1f), style = TextStyle(fontSize = 12.5.sp, color = p.fnt), maxLines = 1, overflow = TextOverflow.Ellipsis)
            Spacer(Modifier.width(8.dp))
            Text(ChatLogs.dayLabel(h.at, System.currentTimeMillis()), style = monoStyle(11f, p.fnt))
        }
        Text(lit(ChatLogs.snippet(h.text, q), q), Modifier.padding(top = 5.dp), style = TextStyle(fontSize = 14.sp, lineHeight = 20.sp, color = p.ink), maxLines = 3, overflow = TextOverflow.Ellipsis)
    }
}
