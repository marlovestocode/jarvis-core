package ai.jarvis.phone
import androidx.compose.foundation.layout.heightIn
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.ui.unit.sp
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.foundation.lazy.itemsIndexed

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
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
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

private val CLOCK = SimpleDateFormat("h:mm a", Locale.US)
private fun clock(t: Long?) = if (t == null) "—" else CLOCK.format(Date(t))
private fun mins(m: Int?) = when { m == null -> "—"; m < 60 -> "$m min"; else -> "${m / 60} h ${m % 60} min" }

/** The things the phone can do on the PC: routines, lists and the trip. */
@Composable
fun DoScreen(state: AppState, top: Int, bottom: Int, ask: (String) -> Unit = {}) {
    LaunchedEffect(Unit) { state.loadActions() }
    LaunchedEffect(state.note) { if (state.note != null) { delay(4500); state.note = null } }
    // a widget tap that named a list: bring its card into view (the card opens itself, Grocery.kt)
    val listState = androidx.compose.foundation.lazy.rememberLazyListState()
    // .seg: Routines, Agent, Lists, Reminders, Trip (a family phone has no routines or agent)
    val panes = if (state.resident) listOf("Lists", "Reminders", "Trip") else listOf("Routines", "Agent", "Lists", "Reminders", "Trip")
    var pane by androidx.compose.runtime.saveable.rememberSaveable { androidx.compose.runtime.mutableStateOf("Routines".takeIf { !state.resident } ?: "Lists") }
    LaunchedEffect(WidgetNav.list, state.lists.size) {
        if (WidgetNav.list != null || WidgetNav.listMode.isNotEmpty()) pane = "Lists"
        val i = state.lists.indexOfFirst { it.name == WidgetNav.list }
        if (i < 0) return@LaunchedEffect
        runCatching { listState.animateScrollToItem(2 + i) }
    }
    LaunchedEffect(WidgetNav.agent) { if (WidgetNav.agent && !state.resident) { WidgetNav.agent = false; pane = "Agent"; runCatching { listState.animateScrollToItem(0) } } }
    LaunchedEffect(WidgetNav.timers) { if (WidgetNav.timers) { WidgetNav.timers = false; pane = "Reminders"; runCatching { listState.animateScrollToItem(0) } } }
    LaunchedEffect(WidgetNav.reminders) { if (WidgetNav.reminders) { WidgetNav.reminders = false; pane = "Reminders"; runCatching { listState.animateScrollToItem(0) } } }
    LaunchedEffect(WidgetNav.routine) { if (WidgetNav.routine != null) { pane = "Routines"; runCatching { listState.animateScrollToItem(0) } } }
    Box(Modifier.fillMaxSize()) {
        LazyColumn(Modifier.fillMaxSize(), state = listState, contentPadding = PaddingValues(start = 14.dp, end = 14.dp, top = top.dp, bottom = bottom.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            item(key = "seg") { Seg(panes, panes.indexOf(pane).coerceAtLeast(0)) { pane = panes[it] } }
            if (pane == "Routines") {
            // a widget's routine button: ask here, so nothing runs from the home screen without a look
            WidgetNav.routine?.let { name -> state.routines.firstOrNull { it.name == name } }?.let { r ->
                item(key = "ask") {
                    Glass(Modifier.fillMaxWidth()) {
                        Text("Run ${r.name}?", style = MaterialTheme.typography.titleMedium)
                        Spacer(Modifier.height(4.dp))
                        Text(r.text.substringAfter(": ", r.text), style = MaterialTheme.typography.bodyMedium, maxLines = 3)
                        Spacer(Modifier.height(12.dp))
                        Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
                            Pill("▶  Run", LocalPalette.current.accent, Modifier.tap(enabled = state.acting == null) { WidgetNav.routine = null; state.runRoutine(r.name) }.minimumInteractiveComponentSize())
                            Text("Not now", Modifier.tap { WidgetNav.routine = null }.padding(horizontal = 10.dp, vertical = 8.dp), style = MaterialTheme.typography.labelLarge.copy(color = Muted))
                        }
                    }
                }
            }
            if (state.routines.isEmpty()) item { Glass(Modifier.fillMaxWidth()) {
                Text("No routines yet. A routine runs several things with one tap, for example \"good night: night light on, volume 20\".", style = MaterialTheme.typography.bodyMedium)
                Btn("Ask Jarvis to make one", BtnKind.P, Modifier.padding(top = 12.dp), glyph = G.Spark) { ask("Help me make a routine") }
            } }
            itemsIndexed(state.routines, key = { _, r -> "r:" + r.name }) { i, r -> RoutineCard(state, r, i) }
            }
            if (pane == "Lists") {
            items(state.lists, key = { "l:" + it.name }) { GroceryListCard(state, it) }
            item { NewList(state) }
            }
            if (pane == "Agent") item(key = "agent") { AgentPane(state) }
            // timers, alarms and clock-time reminders (synced with the PC) first, then the smart ones (home, rain) kept on the phone
            if (pane == "Reminders") item(key = "timers") { TimersPane(state) }
            if (pane == "Reminders") item(key = "reminders") { RemindersPane(state) }
            if (pane == "Trip") item { TripCard(state) }
        }
        AnimatedVisibility(state.note != null, Modifier.align(Alignment.BottomCenter).padding(bottom = (bottom + 6).dp), enter = fadeIn() + expandVertically(), exit = fadeOut() + shrinkVertically()) {
            Text(state.note ?: "", Modifier.padding(horizontal = 24.dp).clip(RoundedCornerShape(18.dp)).background(Color(0xF0181622)).border(0.6.dp, Hairline, RoundedCornerShape(18.dp)).padding(horizontal = 16.dp, vertical = 12.dp),
                style = MaterialTheme.typography.bodyMedium.copy(color = Ink))
        }
    }
}

@Composable
private fun TripCard(state: AppState) {
    val t = state.trip
    var open by rememberSaveable { mutableStateOf(false) }
    Glass(Modifier.fillMaxWidth().animateContentSize(), onClick = { open = !open }) {
        Label("Trip")
        Spacer(Modifier.height(8.dp))
        val plan = t?.plan
        when {
            !state.tripLoaded -> Text("Checking…", style = MaterialTheme.typography.bodyMedium)
            plan != null -> {
                Text(plan.dest, style = MaterialTheme.typography.headlineMedium)
                Spacer(Modifier.height(12.dp))
                Row(Modifier.fillMaxWidth()) {
                    Readout("Leave", clock(plan.leaveAt), Modifier.weight(1f))
                    Readout("Arrive", clock(plan.arriveAt), Modifier.weight(1f))
                    Readout("Drive", mins(plan.travelMin), Modifier.weight(1f))
                }
                CountdownLine(plan.leaveAt)
                Spacer(Modifier.height(10.dp))
                Pill("Open on the globe  ›", LocalPalette.current.accent, Modifier.tap { GlobeNav.open = true })
                if (plan.delayMin >= 5) { Spacer(Modifier.height(8.dp)); Pill("+${plan.delayMin} min traffic", Warn) }
                plan.advice?.let { Spacer(Modifier.height(10.dp)); Text(it, style = MaterialTheme.typography.bodyMedium) }
                AnimatedVisibility(open) {
                    Column(Modifier.padding(top = 14.dp)) {
                        HudLine()
                        for (st in plan.stops) {
                            Row(Modifier.fillMaxWidth().padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                                Dot(LocalPalette.current.accent)
                                Spacer(Modifier.width(10.dp))
                                Column(Modifier.weight(1f)) {
                                    Text(st.name, style = MaterialTheme.typography.bodyLarge)
                                    Text(st.kinds.joinToString(" + "), style = MaterialTheme.typography.labelMedium)
                                }
                                Text(clock(st.at), style = MaterialTheme.typography.labelMedium.copy(fontFamily = Mono))
                            }
                        }
                        for (w in plan.warnings) Text("⚠ $w", Modifier.padding(vertical = 4.dp), style = MaterialTheme.typography.bodyMedium.copy(color = Warn))
                        Spacer(Modifier.height(8.dp))
                        Text(plan.text, style = MaterialTheme.typography.bodyMedium)
                    }
                }
            }
            else -> Text("No trip planned. Ask Jarvis to plan one, like \"plan a trip to the lake Saturday morning\".", style = MaterialTheme.typography.bodyMedium)
        }
        t?.commute?.let { c ->
            Spacer(Modifier.height(14.dp)); HudLine(); Spacer(Modifier.height(12.dp))
            Label("Next on your calendar", color = Faint)
            Spacer(Modifier.height(6.dp))
            Text(c.where, style = MaterialTheme.typography.titleMedium, maxLines = 2)
            Spacer(Modifier.height(8.dp))
            Row(Modifier.fillMaxWidth()) {
                Readout("Leave by", clock(c.leaveAt), Modifier.weight(1f))
                Readout("Starts", clock(c.start), Modifier.weight(1f))
                Readout("Drive", mins(c.travelMin), Modifier.weight(1f))
            }
            CountdownLine(c.leaveAt)
        }
        // the lock-screen countdown (LeaveAlarm) needs Android's notification permission: ask here, where a leave-by time shows
        val ctx = androidx.compose.ui.platform.LocalContext.current
        var allowed by androidx.compose.runtime.remember { mutableStateOf(LeaveAlarm.allowed(ctx)) }
        val ask = androidx.activity.compose.rememberLauncherForActivityResult(androidx.activity.result.contract.ActivityResultContracts.RequestPermission()) { ok ->
            allowed = ok; if (ok) LeaveAlarm.show(ctx)
        }
        if (!allowed && (plan?.leaveAt != null || t?.commute?.leaveAt != null)) {
            Spacer(Modifier.height(10.dp))
            Pill("Count down on the lock screen  ›", LocalPalette.current.accentSoft, Modifier.tap { ask.launch(android.Manifest.permission.POST_NOTIFICATIONS) })
        }
    }
}

// "leave in 42 min", ticking each minute
@Composable
private fun CountdownLine(at: Long?) {
    if (at == null) return
    var now by androidx.compose.runtime.remember { mutableStateOf(System.currentTimeMillis()) }
    LaunchedEffect(at) { while (true) { now = System.currentTimeMillis(); delay(30000) } }
    val m = ((at - now) / 60000).toInt()
    if (m < -60) return
    Spacer(Modifier.height(10.dp))
    Text(if (m > 0) "Leave in ${mins(m)}" else "Time to go", style = MaterialTheme.typography.titleMedium.copy(color = if (m <= 10) Warn else LocalPalette.current.accentSoft))
}

@Composable
private fun RoutineCard(state: AppState, r: Routine, i: Int) {
    val p = LocalPalette.current
    val haptic = rememberHaptics()
    val busy = state.acting == r.name
    Panel("RTN-%02d".format(i + 1), r.name, Modifier.fillMaxWidth(), status = if (busy) "Running" else "Ready", statusColor = if (busy) p.accent else Good, age = r.lastRunAt?.let { ago(it) } ?: "", scanning = busy) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(44.dp).clip(RoundedCornerShape(14.dp)).background(p.accent.copy(alpha = 0.12f)), contentAlignment = Alignment.Center) { Glyph(if (r.closes) G.Moon else G.Ops, p.accent, 20.dp) }
            Spacer(Modifier.width(12.dp))
            Text(r.text.substringAfter(": ", r.text), Modifier.weight(1f), style = androidx.compose.ui.text.TextStyle(fontSize = 13.sp, lineHeight = 17.5.sp, color = p.mut), maxLines = 3)
            Spacer(Modifier.width(12.dp))
            // .run
            Row(Modifier.tap(enabled = state.acting == null, kind = null) { Feel.cue(Cue.Check); state.runRoutine(r.name) }.heightIn(min = 48.dp).clip(RoundedCornerShape(12.dp))
                .background(p.accent.copy(alpha = 0.14f)).border(1.dp, p.accent.copy(alpha = 0.4f), RoundedCornerShape(12.dp)).padding(horizontal = 14.dp), verticalAlignment = Alignment.CenterVertically) {
                Glyph(if (r.closes) G.Lock else G.Play, p.accent, 14.dp)
                Spacer(Modifier.width(6.dp))
                Text(if (busy) "Running…" else "Run", style = androidx.compose.ui.text.TextStyle(fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold, color = p.ink))
            }
        }
        PanelFoot(if (r.closes) "Closes apps · asks for your fingerprint" else "Runs on your PC right away",
            if (r.lastRunAt != null && !r.undone) "" else "manual")
        if (r.lastRunAt != null && !r.undone) Row(Modifier.padding(top = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            Text("Last run ${ago(r.lastRunAt)} ago", Modifier.weight(1f), style = monoStyle(11.5f, p.fnt))
            Text("Undo", Modifier.tap(enabled = state.acting == null, kind = null) { haptic(TAP); state.undoRoutine(r.name) }.minimumInteractiveComponentSize().clip(RoundedCornerShape(10.dp)).padding(horizontal = 10.dp, vertical = 6.dp),
                style = androidx.compose.ui.text.TextStyle(fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = p.accent))
        }
    }
}

@Composable
private fun NewList(state: AppState) {
    val haptic = rememberHaptics()
    var name by rememberSaveable { mutableStateOf("") }
    var first by rememberSaveable { mutableStateOf("") }
    Glass(Modifier.fillMaxWidth()) {
        Label("New list", color = Faint)
        Spacer(Modifier.height(10.dp))
        Field(name, { name = it }, "Name, like Grocery", MaterialTheme.typography.bodyLarge)
        Spacer(Modifier.height(8.dp))
        Field(first, { first = it }, "First items", MaterialTheme.typography.bodyLarge, keyboard = KeyboardOptions(imeAction = ImeAction.Done),
            onDone = { if (name.isNotBlank() && first.isNotBlank()) { haptic(CONFIRM); state.addItems(name.trim(), first); name = ""; first = "" } })
    }
}
