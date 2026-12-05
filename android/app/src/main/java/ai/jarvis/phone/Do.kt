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
    Box(Modifier.fillMaxSize()) {
        LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(start = 18.dp, end = 18.dp, top = top.dp, bottom = bottom.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            item { TripCard(state) }
            item { Label("Routines", Modifier.padding(start = 4.dp, top = 6.dp)) }
            if (state.routines.isEmpty()) item { Glass(Modifier.fillMaxWidth()) { Text("No routines yet. Make one on the PC, for example \"good night: night light on, volume 20\".", style = MaterialTheme.typography.bodyMedium) } }
            items(state.routines, key = { "r:" + it.name }) { RoutineCard(state, it) }
            item { Label("Lists", Modifier.padding(start = 4.dp, top = 6.dp)) }
            items(state.lists, key = { "l:" + it.name }) { ListCard(state, it) }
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
private fun ListCard(state: AppState, l: ListInfo) {
    val p = LocalPalette.current
    val haptic = rememberHaptics()
    var open by rememberSaveable(l.name) { mutableStateOf(false) }
    var text by rememberSaveable(l.name) { mutableStateOf("") }
    Glass(Modifier.fillMaxWidth().animateContentSize()) {
        Row(Modifier.tap(kind = null, scale = 0.98f) { haptic(TICK); open = !open; if (open) state.openList(l.name) }.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Icon(Ic.List, p.accentSoft, 20.dp)
            Spacer(Modifier.width(12.dp))
            Text(l.name, style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f))
            Text("${l.count}", style = MaterialTheme.typography.titleMedium.copy(fontFamily = Mono, color = Muted))
        }
        AnimatedVisibility(open) {
            Column(Modifier.padding(top = 12.dp)) {
                val items = state.listItems[l.name]
                if (items == null) Text("Loading…", style = MaterialTheme.typography.bodyMedium)
                else if (items.isEmpty()) Text("Empty.", style = MaterialTheme.typography.bodyMedium)
                for (it in items.orEmpty()) {
                    Row(Modifier.tap(kind = null, scale = 0.97f) { haptic(CONFIRM); state.checkItem(l.name, it) }.fillMaxWidth().clip(RoundedCornerShape(12.dp)).padding(vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                        Box(Modifier.size(22.dp).clip(CircleShape).border(1.4.dp, p.accent.copy(alpha = 0.7f), CircleShape))
                        Spacer(Modifier.width(12.dp))
                        Text(it, style = MaterialTheme.typography.bodyLarge)
                    }
                }
                Spacer(Modifier.height(10.dp))
                Field(text, { text = it }, "Add items (commas for several)", MaterialTheme.typography.bodyLarge, keyboard = KeyboardOptions(imeAction = ImeAction.Done),
                    onDone = { if (text.isNotBlank()) { haptic(TAP); state.addItems(l.name, text); text = "" } })
                if (!items.isNullOrEmpty()) {
                    Spacer(Modifier.height(10.dp))
                    Text("Clear list", Modifier.tap(enabled = state.acting == null, kind = null) { haptic(TAP); state.clearList(l.name) }.clip(RoundedCornerShape(50)).padding(horizontal = 6.dp, vertical = 6.dp),
                        style = MaterialTheme.typography.labelMedium.copy(color = Warn))
                }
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
