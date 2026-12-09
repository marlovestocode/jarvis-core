package ai.jarvis.phone

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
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
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay

private fun glyphOf(k: Timers.Kind) = when (k) { Timers.Kind.Timer -> G.Clock; Timers.Kind.Alarm -> G.Bell; Timers.Kind.Reminder -> G.Check }

/** Ops → Reminders, top: the timers, alarms and clock-time reminders shared with the PC, quick timers, and what Android must allow. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun TimersPane(state: AppState) {
    val ctx = LocalContext.current
    val p = LocalPalette.current
    val haptic = rememberHaptics()
    var list by remember { mutableStateOf(Timers.all(ctx)) }
    var synced by remember { mutableLongStateOf(Timers.syncedAt(ctx)) }
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    var notify by remember { mutableStateOf(LeaveAlarm.allowed(ctx)) }
    var exact by remember { mutableStateOf(TimerRing.exactAllowed(ctx)) }
    var full by remember { mutableStateOf(TimerRing.fullScreenAllowed(ctx)) }
    DisposableEffect(Unit) {
        val l: () -> Unit = { list = Timers.all(ctx); synced = Timers.syncedAt(ctx) }
        Timers.listeners += l
        TimerSync.soon(ctx)   // opening the list brings in what was set on the PC
        onDispose { Timers.listeners -= l }
    }
    // the countdowns tick each second; what Android allows is looked at again (the person may have come back from Settings)
    LaunchedEffect(Unit) { while (true) { delay(1000); now = System.currentTimeMillis(); if (now % 5000 < 1000) { exact = TimerRing.exactAllowed(ctx); full = TimerRing.fullScreenAllowed(ctx); notify = LeaveAlarm.allowed(ctx) } } }
    val askNotify = androidx.activity.compose.rememberLauncherForActivityResult(androidx.activity.result.contract.ActivityResultContracts.RequestPermission()) { notify = it }
    val start = { ms: Long, label: String ->
        val t = Timers.add(ctx, Timers.Parsed(Timers.Kind.Timer, label, System.currentTimeMillis() + ms))
        haptic(CONFIRM)
        state.note = Timers.reply(t, t.created)
        if (!notify && Build.VERSION.SDK_INT >= 33) askNotify.launch(android.Manifest.permission.POST_NOTIFICATIONS)
    }

    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        // ---- a new one ----
        var text by rememberSaveable { mutableStateOf("") }
        Glass(Modifier.fillMaxWidth()) {
            Label("Timers and alarms", color = Faint)
            Spacer(Modifier.height(10.dp))
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                listOf(1, 3, 5, 10, 15, 30).forEach { m ->
                    Row(Modifier.tap(kind = null) { start(m * 60_000L, "") }.minimumInteractiveComponentSize()
                        .semantics { contentDescription = "Start a $m minute timer" }
                        .clip(RoundedCornerShape(14.dp)).background(p.s3).border(1.dp, p.line2, RoundedCornerShape(14.dp)).padding(horizontal = 14.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically) {
                        Text("$m min", style = TextStyle(fontSize = 14.sp, fontWeight = FontWeight.Medium, color = p.ink))
                    }
                }
            }
            Spacer(Modifier.height(12.dp))
            val add = {
                val words = text.trim()
                // "10" alone is a 10 minute timer; "25 min pizza" a named one; the rest as said to Jarvis ("alarm 7 am", "remind me at 5 to…")
                val bare = Regex("""^(\d{1,3})(?:\s*(?:m|min|mins|minutes?))?(?:\s+(.{1,40}))?$""", RegexOption.IGNORE_CASE).find(words)
                if (bare != null && bare.groupValues[1].toInt() in 1..999) { start(bare.groupValues[1].toLong() * 60_000L, bare.groupValues[2].trim()); text = "" }
                else {
                    val r = Timers.fromChat(ctx, words) ?: Timers.fromChat(ctx, "set a timer for $words")
                    if (r != null) { haptic(CONFIRM); state.note = r; text = "" }
                    else { haptic(REJECT); state.note = "Try \"10 min pizza\", \"alarm 7 am\" or \"remind me at 5 to call Mom\"." }
                }
            }
            Field(text, { text = it }, "10 min pizza · alarm 7 am · remind me at 5 to…", MaterialTheme.typography.bodyLarge,
                keyboard = KeyboardOptions(imeAction = ImeAction.Done), onDone = { if (text.isNotBlank()) add() })
            Spacer(Modifier.height(10.dp))
            Btn("Add", BtnKind.P, Modifier.fillMaxWidth(), glyph = G.Plus, enabled = text.isNotBlank()) { add() }
            Spacer(Modifier.height(8.dp))
            Text("One list with your PC: set one here or say it to Jarvis at the desk, and it's on both. It rings on the phone when you're away from the PC, even with the PC off; at the PC, Jarvis says it there and the phone stays quiet.",
                style = TextStyle(fontSize = 12.5.sp, lineHeight = 17.sp, color = p.mut))
        }

        // ---- what is set ----
        val live = list.filter { it.due > now - Timers.LATE_MS }
        if (live.isNotEmpty()) Glass(Modifier.fillMaxWidth()) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Label("Set", color = Faint, modifier = Modifier.weight(1f))
                Text(if (synced == 0L) "Not synced with the PC yet" else "Synced with the PC ${agoShort(now - synced)}", style = TextStyle(fontSize = 12.sp, color = p.mut))
            }
            Spacer(Modifier.height(4.dp))
            live.forEachIndexed { i, t ->
                if (i > 0) Box(Modifier.fillMaxWidth().height(1.dp).background(p.line))
                val left = t.due - now
                val sub = when {
                    t.kind == Timers.Kind.Timer && left > 0 -> "${Timers.countdown(left)} left · done ${Timers.sayTime(t.due, now)}"
                    left <= 0 -> "Going off"
                    t.repeat != null -> "Next ${Timers.sayTime(t.due, now)} · ${Timers.sayRepeat(t.repeat)}"
                    else -> Timers.sayTime(t.due, now).replaceFirstChar { it.uppercase() }
                }
                Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(vertical = 6.dp).semantics(mergeDescendants = true) {}, verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(36.dp).clip(RoundedCornerShape(12.dp)).background(p.accent.copy(alpha = 0.12f)), contentAlignment = Alignment.Center) { Glyph(glyphOf(t.kind), p.accent, 17.dp) }
                    Spacer(Modifier.width(12.dp))
                    Column(Modifier.weight(1f)) {
                        Text(t.title, style = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.Medium, color = p.ink), maxLines = 2)
                        Text(sub, style = TextStyle(fontSize = 12.5.sp, color = p.mut))
                    }
                    Box(Modifier.tap(kind = null) { haptic(TAP); Timers.cancel(ctx, t.id); Undo.offer("${t.kind.word} cancelled") { Timers.restore(ctx, t) } }
                        .minimumInteractiveComponentSize().semantics { contentDescription = "Cancel ${t.title}" }, contentAlignment = Alignment.Center) { Glyph(G.Trash, p.mut, 18.dp) }
                }
            }
        }

        // ---- what Android must allow for it to ring like a clock ----
        if (!notify || !exact || !full) Glass(Modifier.fillMaxWidth()) {
            Label("To ring like the Clock app", color = Faint)
            Spacer(Modifier.height(8.dp))
            if (!notify) Pill("Allow notifications  ›", p.accentSoft, Modifier.tap { if (Build.VERSION.SDK_INT >= 33) askNotify.launch(android.Manifest.permission.POST_NOTIFICATIONS) }.minimumInteractiveComponentSize())
            if (!exact && Build.VERSION.SDK_INT >= 31) Pill("Allow alarms on time  ›", p.accentSoft, Modifier.tap {
                runCatching { ctx.startActivity(Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, Uri.parse("package:${ctx.packageName}")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
            }.minimumInteractiveComponentSize())
            if (!full && Build.VERSION.SDK_INT >= 34) Pill("Allow the full-screen alarm  ›", p.accentSoft, Modifier.tap {
                runCatching { ctx.startActivity(Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, Uri.parse("package:${ctx.packageName}")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
            }.minimumInteractiveComponentSize())
            Text("Without these, a timer can ring a few minutes late or only as a notification.", Modifier.padding(top = 6.dp), style = TextStyle(fontSize = 12.5.sp, color = p.mut))
        }
    }
}

private fun agoShort(ms: Long): String = when {
    ms < 60_000L -> "just now"
    ms < 3_600_000L -> "${ms / 60_000L} min ago"
    ms < 86_400_000L -> "${ms / 3_600_000L} h ago"
    else -> "${ms / 86_400_000L} d ago"
}
