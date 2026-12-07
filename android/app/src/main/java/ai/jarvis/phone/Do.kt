package ai.jarvis.phone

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
fun DoScreen(state: AppState, top: Int, bottom: Int) {
    LaunchedEffect(Unit) { state.loadActions() }
    LaunchedEffect(state.note) { if (state.note != null) { delay(4500); state.note = null } }
    // a widget tap that named a list: bring its card into view (the card opens itself, Grocery.kt)
    val listState = androidx.compose.foundation.lazy.rememberLazyListState()
    LaunchedEffect(WidgetNav.list, state.lists.size) {
        val i = state.lists.indexOfFirst { it.name == WidgetNav.list }
        if (i < 0) return@LaunchedEffect
        val ask = if (WidgetNav.routine?.let { n -> state.routines.any { it.name == n } } == true) 1 else 0
        val before = ask + 1 + (if (state.resident) 0 else 1 + (if (state.routines.isEmpty()) 1 else state.routines.size)) + 1
        runCatching { listState.animateScrollToItem(before + i) }
    }
    LaunchedEffect(WidgetNav.routine) { if (WidgetNav.routine != null) runCatching { listState.animateScrollToItem(0) } }
    Box(Modifier.fillMaxSize()) {
        LazyColumn(Modifier.fillMaxSize(), state = listState, contentPadding = PaddingValues(start = 18.dp, end = 18.dp, top = top.dp, bottom = bottom.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            // a widget's routine button: ask here, so nothing runs from the home screen without a look
            WidgetNav.routine?.let { name -> state.routines.firstOrNull { it.name == name } }?.let { r ->
                item(key = "ask") {
                    Glass(Modifier.fillMaxWidth()) {
                        Text("Run ${r.name}?", style = MaterialTheme.typography.titleMedium)
                        Spacer(Modifier.height(4.dp))
                        Text(r.text.substringAfter(": ", r.text), style = MaterialTheme.typography.bodyMedium, maxLines = 3)
                        Spacer(Modifier.height(12.dp))
                        Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
                            Pill("▶  Run", LocalPalette.current.accent, Modifier.tap(enabled = state.acting == null) { WidgetNav.routine = null; state.runRoutine(r.name) })
                            Text("Not now", Modifier.tap { WidgetNav.routine = null }.padding(horizontal = 10.dp, vertical = 8.dp), style = MaterialTheme.typography.labelLarge.copy(color = Muted))
                        }
                    }
                }
            }
            item { TripCard(state) }
            if (!state.resident) item { Label("Routines", Modifier.padding(start = 4.dp, top = 6.dp)) }
            if (!state.resident && state.routines.isEmpty()) item { Glass(Modifier.fillMaxWidth()) { Text("No routines yet. Make one on the PC, for example \"good night: night light on, volume 20\".", style = MaterialTheme.typography.bodyMedium) } }
            items(state.routines, key = { "r:" + it.name }) { RoutineCard(state, it) }
            item { Label("Lists", Modifier.padding(start = 4.dp, top = 6.dp)) }
            items(state.lists, key = { "l:" + it.name }) { GroceryListCard(state, it) }
            item { NewList(state) }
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
private fun RoutineCard(state: AppState, r: Routine) {
    val p = LocalPalette.current
    val haptic = rememberHaptics()
    val busy = state.acting == r.name
    Glass(Modifier.fillMaxWidth()) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(r.name, style = MaterialTheme.typography.titleMedium)
                Spacer(Modifier.height(4.dp))
                Text(r.text.substringAfter(": ", r.text), style = MaterialTheme.typography.bodyMedium, maxLines = 3)
                if (r.closes) { Spacer(Modifier.height(6.dp)); Text("Closes apps · asks for your fingerprint", style = MaterialTheme.typography.labelMedium.copy(color = Faint)) }
            }
            Spacer(Modifier.width(12.dp))
            Box(Modifier.tap(enabled = state.acting == null, kind = null) { haptic(CONFIRM); state.runRoutine(r.name) }.size(52.dp).clip(CircleShape).background(if (busy) p.accent.copy(alpha = 0.4f) else p.accent), contentAlignment = Alignment.Center) {
                Text(if (busy) "…" else "▶", style = MaterialTheme.typography.titleMedium.copy(color = Color.White))
            }
        }
        if (r.lastRunAt != null && !r.undone) {
            Spacer(Modifier.height(10.dp))
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("Last run ${ago(r.lastRunAt)}", style = MaterialTheme.typography.labelMedium, modifier = Modifier.weight(1f))
                Text("Undo", Modifier.tap(enabled = state.acting == null, kind = null) { haptic(TAP); state.undoRoutine(r.name) }.clip(RoundedCornerShape(50)).padding(horizontal = 10.dp, vertical = 4.dp),
                    style = MaterialTheme.typography.labelMedium.copy(color = p.accentSoft))
            }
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
