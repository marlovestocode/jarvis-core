package ai.jarvis.phone

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

private fun kindName(k: String) = when (k) { "crash" -> "Crash"; "anr" -> "Froze"; "native" -> "Native crash"; else -> "Error" }

private fun whenOf(t: Long): String {
    val d = Date(t)
    val today = SimpleDateFormat("yyyyMMdd", Locale.US).format(Date()) == SimpleDateFormat("yyyyMMdd", Locale.US).format(d)
    return SimpleDateFormat(if (today) "h:mm a" else "MMM d, h:mm a", Locale.getDefault()).format(d)
}

/** You → Error log: what is kept, one tap to send it to the PC, and exactly what would be sent. */
@Composable
fun ErrorLogPanel(state: AppState, modifier: Modifier) {
    val p = LocalPalette.current
    val haptic = rememberHaptics()
    @Suppress("UNUSED_VARIABLE") val v = ErrorLog.version   // redraw when the log changes
    val all = remember(v) { ErrorLog.entries() }
    val unsent = all.count { !it.sent }
    var peek by remember { mutableStateOf(false) }
    var clearAsk by remember { mutableStateOf(false) }
    Panel("LOG-07", "Error log", modifier, status = when { unsent > 0 -> "$unsent to send"; all.isEmpty() -> "Clean"; else -> "All sent" },
        statusColor = if (unsent > 0) Warn else Good) {
        Text("Crashes, freezes and errors are kept on this phone only. Nothing leaves it until you tap Send, and then only to your PC. Keys, addresses, numbers and quoted text are taken out first; chats, lists and places are never in it.",
            style = TextStyle(fontSize = 12.5.sp, lineHeight = 17.sp, color = p.mut))
        if (all.isNotEmpty()) Column(Modifier.padding(top = 10.dp)) {
            all.takeLast(5).asReversed().forEachIndexed { i, e ->
                if (i > 0) Box(Modifier.fillMaxWidth().height(1.dp).background(p.line))
                Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(vertical = 6.dp)
                    .semantics(mergeDescendants = true) { contentDescription = "${kindName(e.kind)} ${whenOf(e.t)}, ${e.type.substringAfterLast('.')} at ${e.where}${if (e.sent) ", sent" else ""}" },
                    verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.width(8.dp).height(8.dp).clip(RoundedCornerShape(4.dp)).background(if (e.sent) p.mut else if (e.kind == "error") Sun else Warn))
                    Spacer(Modifier.width(10.dp))
                    Column(Modifier.weight(1f)) {
                        Text("${kindName(e.kind)} · ${e.type.substringAfterLast('.')}${if (e.count > 1) " ×${e.count}" else ""}",
                            style = TextStyle(fontSize = 14.sp, fontWeight = FontWeight.Medium, color = p.ink), maxLines = 1)
                        Text(e.where, style = monoStyle(11.5f, p.mut), maxLines = 1)
                    }
                    Text(if (e.sent) "Sent" else whenOf(e.t), style = monoStyle(11.5f, p.mut))
                }
            }
            if (all.size > 5) Text("and ${all.size - 5} older", style = TextStyle(fontSize = 12.sp, color = p.mut))
        }
        state.errNote?.let { Text(it, Modifier.padding(top = 8.dp), style = TextStyle(fontSize = 13.sp, color = p.ink)) }
        Column(Modifier.padding(top = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Btn(if (state.errSending) "Sending…" else "Send to PC", BtnKind.P, Modifier.fillMaxWidth(), glyph = G.Up, enabled = unsent > 0 && !state.errSending) {
                haptic(CONFIRM); state.sendErrors()
            }
            if (all.isNotEmpty()) Btn(if (peek) "Hide what's sent" else "Show what's sent", BtnKind.S, Modifier.fillMaxWidth(), glyph = G.Search) { haptic(TAP); peek = !peek }
            if (peek) {
                val text = remember(v) { ErrorLog.payload().toString(2).let { if (it.length > 6000) it.take(6000) + "\n…" else it } }
                Box(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(p.s1).border(1.dp, p.line, RoundedCornerShape(12.dp))
                    .horizontalScroll(rememberScrollState()).padding(10.dp)) {
                    Text(text, style = monoStyle(10.5f, p.mut))
                }
            }
            if (all.isNotEmpty()) Btn(if (clearAsk) "Tap again to clear the log" else "Clear the log", BtnKind.D, Modifier.fillMaxWidth(), glyph = G.Trash) {
                if (clearAsk) { haptic(REJECT); ErrorLog.clear(); state.errNote = null; clearAsk = false; peek = false } else clearAsk = true
            }
        }
    }
}

/** Home, after Jarvis crashed or froze: one tap sends the report to the PC, or put it away. Shows once per problem. */
@Composable
fun CrashCard(state: AppState, modifier: Modifier = Modifier) {
    val p = LocalPalette.current
    val haptic = rememberHaptics()
    @Suppress("UNUSED_VARIABLE") val v = ErrorLog.version
    val e = remember(v) { ErrorLog.pendingCrash() } ?: return
    Panel("ERR", if (e.kind == "anr") "Jarvis froze" else "Jarvis closed unexpectedly", modifier.padding(bottom = 12.dp), status = whenOf(e.t), statusColor = Warn) {
        Text("A report is saved on this phone. Send it to your PC so it can be fixed? Keys, addresses and personal text are taken out.",
            style = TextStyle(fontSize = 13.sp, lineHeight = 18.sp, color = p.mut))
        state.errNote?.let { Text(it, Modifier.padding(top = 6.dp), style = TextStyle(fontSize = 13.sp, color = p.ink)) }
        Row(Modifier.padding(top = 12.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Btn(if (state.errSending) "Sending…" else "Send to PC", BtnKind.P, Modifier.weight(1f), glyph = G.Up, enabled = !state.errSending) { haptic(CONFIRM); state.sendErrors() }
            Btn("Not now", BtnKind.S, Modifier.weight(1f)) { haptic(TAP); ErrorLog.dismiss() }
        }
    }
}

