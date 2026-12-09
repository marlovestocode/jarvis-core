package ai.jarvis.phone

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch

private fun glyphOf(on: Reminders.On) = when (on) {
    Reminders.On.Home -> G.Home
    Reminders.On.Leave -> G.Car
    Reminders.On.Dry -> G.Sun
    Reminders.On.Rain -> G.Drop
}

/** Ops → Reminders: the smart reminders on this phone, a quick way to add one, and home. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun RemindersPane(state: AppState) {
    val ctx = LocalContext.current
    val p = LocalPalette.current
    val haptic = rememberHaptics()
    val scope = rememberCoroutineScope()
    var list by remember { mutableStateOf(Reminders.all(ctx)) }
    var home by remember { mutableStateOf(Reminders.home(ctx)) }
    var canPlace by remember { mutableStateOf(Reminders.canPlace(ctx)) }
    var canLocate by remember { mutableStateOf(Reminders.canLocate(ctx)) }
    var notify by remember { mutableStateOf(LeaveAlarm.allowed(ctx)) }
    var finding by remember { mutableStateOf(false) }
    DisposableEffect(Unit) {
        val l: () -> Unit = { list = Reminders.all(ctx); home = Reminders.home(ctx) }
        Reminders.listeners += l
        onDispose { Reminders.listeners -= l }
    }
    val setHome = {
        finding = true
        scope.launch {
            val ok = Reminders.setHomeHere(ctx)
            finding = false
            if (ok) haptic(CONFIRM) else haptic(REJECT)
            state.note = if (ok) "Home is set to where you are now. It stays on this phone." else "Couldn't find where the phone is. Try again with location on."
        }
        Unit
    }
    val askFine = androidx.activity.compose.rememberLauncherForActivityResult(androidx.activity.result.contract.ActivityResultContracts.RequestMultiplePermissions()) { r ->
        canLocate = Reminders.canLocate(ctx)
        if (r.values.any { it }) setHome()
    }
    val askAlways = androidx.activity.compose.rememberLauncherForActivityResult(androidx.activity.result.contract.ActivityResultContracts.RequestPermission()) {
        canPlace = Reminders.canPlace(ctx); Reminders.arm(ctx)
    }
    val askNotify = androidx.activity.compose.rememberLauncherForActivityResult(androidx.activity.result.contract.ActivityResultContracts.RequestPermission()) { notify = it }

    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        // ---- a new one ----
        var text by rememberSaveable { mutableStateOf("") }
        var on by rememberSaveable { mutableStateOf(Reminders.On.Home) }
        Glass(Modifier.fillMaxWidth()) {
            Label("New reminder", color = Faint)
            Spacer(Modifier.height(10.dp))
            val add = {
                val r = Reminders.add(ctx, Reminders.Parsed(text.trim().replaceFirstChar { it.uppercase() }, on))
                haptic(CONFIRM)
                state.note = Reminders.reply(r, home != null, canPlace, null)
                text = ""
                if (r.on.place) scope.launch { Reminders.checkPlace(ctx) }   // learn in or out now, so the first change counts
            }
            Field(text, { text = it }, "Remind me to…", MaterialTheme.typography.bodyLarge, keyboard = KeyboardOptions(imeAction = ImeAction.Done), onDone = { if (text.isNotBlank()) add() })
            Spacer(Modifier.height(10.dp))
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Reminders.On.entries.forEach { o ->
                    val sel = o == on
                    Row(Modifier.tap(kind = TICK, scale = 0.95f, role = Role.RadioButton) { on = o }.minimumInteractiveComponentSize()
                        .semantics { contentDescription = o.words + if (sel) ", selected" else "" }
                        .clip(RoundedCornerShape(14.dp)).background(if (sel) p.accent.copy(alpha = 0.16f) else p.s3)
                        .border(1.dp, if (sel) p.accent.copy(alpha = 0.6f) else p.line2, RoundedCornerShape(14.dp)).padding(horizontal = 12.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically) {
                        Glyph(glyphOf(o), if (sel) p.accent else p.mut, 15.dp)
                        Spacer(Modifier.width(6.dp))
                        Text(o.label, style = TextStyle(fontSize = 13.5.sp, fontWeight = FontWeight.Medium, color = if (sel) p.ink else p.mut))
                    }
                }
            }
            Spacer(Modifier.height(12.dp))
            Btn("Add reminder", BtnKind.P, Modifier.fillMaxWidth(), glyph = G.Plus, enabled = text.isNotBlank()) { add() }
            Spacer(Modifier.height(8.dp))
            Text("Or just say it: \"remind me to take the trash out when I get home\", \"let me know when it stops raining\".",
                style = TextStyle(fontSize = 12.5.sp, lineHeight = 17.sp, color = p.mut))
        }

        // ---- what is waiting ----
        if (list.isNotEmpty()) Glass(Modifier.fillMaxWidth()) {
            Label("Waiting", color = Faint)
            Spacer(Modifier.height(4.dp))
            list.sortedBy { it.on.ordinal }.forEachIndexed { i, r ->
                if (i > 0) Box(Modifier.fillMaxWidth().height(1.dp).background(p.line))
                Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(36.dp).clip(RoundedCornerShape(12.dp)).background(p.accent.copy(alpha = 0.12f)), contentAlignment = Alignment.Center) { Glyph(glyphOf(r.on), p.accent, 17.dp) }
                    Spacer(Modifier.width(12.dp))
                    Column(Modifier.weight(1f)) {
                        Text(r.title, style = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.Medium, color = p.ink), maxLines = 2)
                        Text(r.on.words.replaceFirstChar { it.uppercase() }, style = TextStyle(fontSize = 12.5.sp, color = p.mut))
                    }
                    Box(Modifier.tap(kind = null) { haptic(TAP); Reminders.remove(ctx, r.id); Undo.offer("Reminder deleted") { Reminders.restore(ctx, r) } }.minimumInteractiveComponentSize().semantics { contentDescription = "Delete reminder: ${r.title}" },
                        contentAlignment = Alignment.Center) { Glyph(G.Trash, p.mut, 18.dp) }
                }
            }
        }

        // ---- home and what Android must allow ----
        Glass(Modifier.fillMaxWidth()) {
            Label("Home", color = Faint)
            Spacer(Modifier.height(6.dp))
            Text(if (home != null) "Set on this phone. \"When I get home\" and \"when I leave\" use it; it never goes to the PC."
                else "Not set. Stand at home and tap Set home here, so \"when I get home\" knows where that is. It stays on this phone.",
                style = MaterialTheme.typography.bodyMedium)
            Spacer(Modifier.height(10.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
                Btn(if (finding) "Finding you…" else if (home != null) "Move home here" else "Set home here", if (home != null) BtnKind.S else BtnKind.P, glyph = G.Pin, enabled = !finding) {
                    if (canLocate) setHome() else askFine.launch(arrayOf(android.Manifest.permission.ACCESS_FINE_LOCATION, android.Manifest.permission.ACCESS_COARSE_LOCATION))
                }
                if (home != null) Btn("Forget", BtnKind.G) { haptic(TAP); val was = home; Reminders.clearHome(ctx); was?.let { h -> Undo.offer("Home forgotten") { Reminders.putHome(ctx, h) } } }
            }
            val needs = list.any { it.on.place } || home != null
            if (needs && canLocate && !canPlace) {
                Spacer(Modifier.height(10.dp))
                Pill("Allow location all the time  ›", p.accentSoft, Modifier.tap { askAlways.launch(android.Manifest.permission.ACCESS_BACKGROUND_LOCATION) }.minimumInteractiveComponentSize())
                Text("Needed so \"when I get home\" works with Jarvis closed.", Modifier.padding(top = 4.dp), style = TextStyle(fontSize = 12.5.sp, color = p.mut))
            }
            if (!notify && list.isNotEmpty()) {
                Spacer(Modifier.height(10.dp))
                Pill("Allow notifications  ›", p.accentSoft, Modifier.tap { askNotify.launch(android.Manifest.permission.POST_NOTIFICATIONS) }.minimumInteractiveComponentSize())
            }
            Spacer(Modifier.height(8.dp))
            Text("Rain reminders use the home weather and are checked about every 15 minutes.", style = TextStyle(fontSize = 12.5.sp, lineHeight = 17.sp, color = p.mut))
        }
    }
}
