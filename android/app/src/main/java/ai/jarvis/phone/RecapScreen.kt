package ai.jarvis.phone

import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

// The weekly recap page (Recap.kt): over everything, like the trip globe, from the drawer or the Sunday notification.

@Composable
fun RecapScreen(state: AppState, onClose: () -> Unit) {
    val p = LocalPalette.current
    val ctx = LocalContext.current
    val haptic = rememberHaptics()
    BackHandler { onClose() }
    // the PC's task list, for agent tasks: a read, no fingerprint (the owner's phone only)
    LaunchedEffect(Unit) { if (!state.resident) state.loadTasks() }
    var weekly by remember { mutableStateOf(Recap.weekly(ctx)) }
    val hist = state.chatHistory
    val minute = rememberNow() / 60_000L
    val w = remember(hist.log, hist.ready, state.agentTasks.toList(), minute) {
        Recap.build(if (hist.enabled && hist.ready) hist.log.convos else null, Recap.did(ctx), if (state.resident) emptyList() else state.agentTasks.toList(), System.currentTimeMillis())
    }
    val handled = remember(w) { Recap.handled(w) }

    Box(Modifier.fillMaxSize().background(p.bg)) {
        LazyColumn(Modifier.fillMaxSize().statusBarsPadding(), contentPadding = PaddingValues(start = 14.dp, end = 14.dp, top = 12.dp, bottom = 40.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)) {
            item(key = "head") {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    IconBtn(G.Back, "Close the recap") { haptic(TICK); onClose() }
                    Spacer(Modifier.width(12.dp))
                    Column(Modifier.weight(1f)) {
                        Text("Your week", style = TextStyle(fontSize = 20.sp, fontWeight = FontWeight.SemiBold, letterSpacing = (-0.2).sp, color = p.ink))
                        Text(Recap.span(w) + " · counted on this phone", style = monoStyle(11.5f, p.fnt))
                    }
                    CodeChip("WEEK")
                }
            }

            item(key = "asked") {
                Panel("WK-01", "What you asked", status = if (w.history) "" else if (!hist.enabled) "History off" else "Locked", statusColor = Sun) {
                    if (!w.history) {
                        Text(if (!hist.enabled) "Chat history is off, so there's nothing to count your questions from. Turn it on in You → Privacy and next week's recap will have them."
                            else "Your chats open after the fingerprint. Lock and unlock Jarvis to count them.",
                            style = TextStyle(fontSize = 14.sp, lineHeight = 20.sp, color = p.mut))
                        return@Panel
                    }
                    Row(verticalAlignment = Alignment.Bottom, modifier = Modifier.semantics(mergeDescendants = true) {}) {
                        Text("${w.asked}", style = TextStyle(fontSize = 44.sp, fontWeight = FontWeight.Light, color = p.ink, letterSpacing = (-1).sp))
                        Spacer(Modifier.width(10.dp))
                        Text((if (w.asked == 1) "question" else "questions") + (if (w.chats > 0) " in ${w.chats} ${if (w.chats == 1) "chat" else "chats"}" else ""),
                            Modifier.padding(bottom = 9.dp), style = TextStyle(fontSize = 15.sp, color = p.mut))
                    }
                    Recap.change(w)?.let { Text(it, style = monoStyle(12f, p.accentSoft)) }
                    if (w.asked > 0) {
                        DayBars(w.days, w.dayNames, Modifier.padding(top = 16.dp))
                        Recap.rhythm(w)?.let { Text(it, Modifier.padding(top = 12.dp), style = TextStyle(fontSize = 14.sp, color = p.ink)) }
                    } else {
                        Text("Nothing asked in the last seven days. Ask him anything from the Chat tab or the side key.", Modifier.padding(top = 6.dp),
                            style = TextStyle(fontSize = 14.sp, lineHeight = 20.sp, color = p.mut))
                    }
                }
            }

            if (w.topics.isNotEmpty()) item(key = "topics") {
                Panel("WK-02", "What it was about") {
                    val most = w.topics.first().second.coerceAtLeast(1)
                    w.topics.take(5).forEachIndexed { i, (t, n) -> Meter(t.label, n, n.toFloat() / most, if (i == 0) p.accent else p.acc2, Modifier.padding(top = if (i == 0) 2.dp else 12.dp)) }
                    val other = w.asked - w.topics.sumOf { it.second }
                    if (other > 0) Text("$other more on other things", Modifier.padding(top = 12.dp), style = monoStyle(11.5f, p.fnt))
                }
            }

            item(key = "handled") {
                Panel("WK-03", "What Jarvis handled") {
                    if (handled.isEmpty()) {
                        Text("Nothing he did on his own this week. Reminders, heads-ups and agent tasks show up here as they happen.",
                            style = TextStyle(fontSize = 14.sp, lineHeight = 20.sp, color = p.mut))
                    }
                    handled.forEachIndexed { i, (what, n) ->
                        if (i > 0) Box(Modifier.fillMaxWidth().height(1.dp).background(p.line))
                        Row(Modifier.fillMaxWidth().padding(vertical = 11.dp).clearAndSetSemantics { contentDescription = "$n $what" }, verticalAlignment = Alignment.CenterVertically) {
                            Text("$n", Modifier.width(44.dp), style = monoStyle(18f, p.accent, FontWeight.Medium))
                            Text(what, Modifier.weight(1f), style = TextStyle(fontSize = 14.5.sp, lineHeight = 19.sp, color = p.ink))
                        }
                    }
                }
            }

            item(key = "notice") {
                Panel("WK-04", "Sunday recap") {
                    SetRow("Remind me on Sunday evening", "A quiet notification between 6 and 10 PM with the week's counts. No words from your chats.", weekly, first = true) {
                        weekly = it; Recap.setWeekly(ctx, it)
                    }
                }
            }

            item(key = "foot") {
                Text("Counted only on this phone from your chat history, the reminders and heads-ups Jarvis sent, and your PC's agent tasks. Nothing new is sent anywhere.",
                    Modifier.fillMaxWidth().padding(horizontal = 8.dp).navigationBarsPadding(), style = TextStyle(fontSize = 12.5.sp, lineHeight = 17.sp, color = p.fnt), textAlign = TextAlign.Center)
            }
        }
    }
}

/** Seven bars, one per day, today last; the busiest is lit. Grows in once (still when motion is off). */
@Composable
private fun DayBars(days: List<Int>, names: List<String>, modifier: Modifier = Modifier) {
    val p = LocalPalette.current
    val motion = rememberMotionOn()
    val grow = remember { Animatable(if (motion) 0f else 1f) }
    LaunchedEffect(Unit) { if (motion) grow.animateTo(1f, tween(700)) }
    val most = (days.maxOrNull() ?: 0).coerceAtLeast(1)
    val said = days.indices.joinToString(", ") { "${names[it]} ${days[it]}" }
    Row(modifier.fillMaxWidth().height(110.dp).clearAndSetSemantics { contentDescription = "Questions per day: $said" }, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        days.forEachIndexed { i, n ->
            Column(Modifier.weight(1f).fillMaxHeight(), horizontalAlignment = Alignment.CenterHorizontally) {
                Spacer(Modifier.weight(1f))
                if (n > 0) Text("$n", style = monoStyle(10.5f, p.mut))
                val f = (n.toFloat() / most).coerceAtLeast(if (n > 0) 0.06f else 0f) * grow.value
                Box(Modifier.padding(top = 4.dp).fillMaxWidth().height((68 * f).dp.coerceAtLeast(2.dp))
                    .clip(RoundedCornerShape(6.dp)).background(if (n == most && n > 0) p.accent else if (n > 0) p.acc2.copy(alpha = 0.55f) else p.line2))
                Text(names[i], Modifier.padding(top = 6.dp), style = monoStyle(10.5f, if (i == days.lastIndex) p.ink else p.fnt))
            }
        }
    }
}

/** A topic: its name and count over a thin bar. */
@Composable
private fun Meter(label: String, n: Int, f: Float, color: androidx.compose.ui.graphics.Color, modifier: Modifier = Modifier) {
    val p = LocalPalette.current
    Column(modifier.fillMaxWidth().clearAndSetSemantics { contentDescription = "$label, $n" }) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(label, Modifier.weight(1f), style = TextStyle(fontSize = 14.5.sp, color = p.ink))
            Text("$n", style = monoStyle(12.5f, p.mut))
        }
        Box(Modifier.padding(top = 6.dp).fillMaxWidth().height(6.dp).clip(RoundedCornerShape(3.dp)).background(p.s3)) {
            Box(Modifier.fillMaxWidth(f.coerceIn(0.03f, 1f)).height(6.dp).clip(RoundedCornerShape(3.dp)).background(color))
        }
    }
}
