package ai.jarvis.phone

import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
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
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import org.json.JSONObject

/**
 * Agent mode: "plan my Saturday" or "find a cheap flight Friday" becomes a checklist Jarvis works through on the PC (src/core/tasks).
 * A plan made from the phone is held: nothing runs until the owner taps Approve here. A plan with a step that changes something
 * (adds to a list, sets a reminder) also asks for the fingerprint over those exact steps, and a question a running task asks (a step
 * that needs a yes) is answered here only with the fingerprint too. Stopping (pause, cancel) never acts, so it needs neither.
 * The PC side is the phone server's /api/tasks, /api/task, /api/task/plan, /api/task/approve, /api/task/pause, /api/task/cancel.
 */
data class AgentStep(val id: String, val label: String, val tool: String, val status: String, val acts: Boolean, val asked: Boolean, val result: String, val ok: Boolean?)

data class AgentTask(
    val id: String, val title: String, val status: String, val hold: Boolean, val steps: List<AgentStep>,
    /** what the owner can approve now: "plan" (a held plan), "step" (a waiting question), "resume" (paused or interrupted), or null */
    val needs: String?, val question: String?, val updated: Long,
) {
    val done get() = steps.count { it.status == "done" || it.status == "skipped" }
    val acting get() = steps.any { it.acts && it.status != "done" && it.status != "skipped" }
    val live get() = status == "running" || status == "planned" && !hold
    companion object {
        fun parse(j: JSONObject?): AgentTask? {
            if (j == null) return null
            val id = j.optString("id")
            if (!Agent.ID.matches(id)) return null
            val a = j.optJSONArray("steps")
            val steps = (0 until (a?.length() ?: 0)).mapNotNull { i -> a?.optJSONObject(i) }.map { s ->
                val tool = s.optString("tool")
                AgentStep(s.optString("id"), Agent.label(s.optString("label"), tool), tool, s.optString("status", "pending"), s.optBoolean("acts", true),
                    s.optBoolean("asked"), s.optString("result").take(400), if (s.has("ok") && !s.isNull("ok")) s.optBoolean("ok") else null)
            }
            val needs = j.optString("needs").takeIf { it in Agent.NEEDS }
            return AgentTask(id, j.optString("title").ifBlank { "Task" }.take(120), j.optString("status"), j.optBoolean("hold"), steps, needs,
                j.optString("question").takeIf { needs == "step" && it.isNotBlank() }?.take(300), j.optLong("updated"))
        }
    }
}

data class AgentSummary(val id: String, val title: String, val status: String, val hold: Boolean, val done: Int, val total: Int, val updated: Long) {
    companion object {
        fun parse(j: JSONObject): List<AgentSummary> {
            val a = j.optJSONArray("tasks") ?: return emptyList()
            return (0 until a.length()).mapNotNull { a.optJSONObject(it) }.mapNotNull { t ->
                val id = t.optString("id")
                if (!Agent.ID.matches(id)) null
                else AgentSummary(id, t.optString("title").ifBlank { "Task" }.take(120), t.optString("status"), t.optBoolean("hold"), t.optInt("done"), t.optInt("total"), t.optLong("updated"))
            }
        }
    }
}

object Agent {
    val ID = Regex("^[a-z0-9]{4,24}$")
    val NEEDS = setOf("plan", "step", "resume")
    /** Quick starts on the empty screen: fixed words, sent only when tapped. */
    val EXAMPLES = listOf("Plan my Saturday", "Find a cheap flight Friday", "Get groceries sorted for the week")

    /** The step's own label, else its tool in plain words ("web_search" → "Searching the web"). */
    fun label(label: String, tool: String): String = label.replace(Regex("\\s+"), " ").trim().take(80).ifEmpty { plainStep(tool) }

    /** The status as the owner reads it. */
    fun statusWord(status: String, hold: Boolean): String = when (status) {
        "planned" -> if (hold) "Waiting for your OK" else "Starting"
        "running" -> "Working"
        "awaiting_confirm" -> "Needs your OK"
        "paused" -> "Paused"
        "interrupted" -> "Interrupted"
        "done" -> "Done"
        "failed" -> "Failed"
        "cancelled" -> "Cancelled"
        else -> status.replaceFirstChar { it.uppercase() }
    }

    /** The one task the screen leads with: the newest that still needs something, else the newest. */
    fun lead(tasks: List<AgentSummary>): AgentSummary? =
        tasks.firstOrNull { it.status !in setOf("done", "cancelled", "failed") } ?: tasks.firstOrNull()

    /** How often to look again: quickly while it works, never once it is settled. */
    fun pollMs(t: AgentTask?): Long? = when {
        t == null -> null
        t.status == "running" -> 2000L
        t.status == "planned" && !t.hold -> 2000L
        t.status == "awaiting_confirm" -> 5000L   // a question times out on the PC after a minute: show that it lapsed
        else -> null
    }
}

private fun statusColor(status: String, accent: Color) = when (status) {
    "done" -> Good
    "failed", "cancelled" -> Warn
    "awaiting_confirm", "planned", "paused", "interrupted" -> Sun
    else -> accent
}

/** The Agent pane on the Ops tab. */
@Composable
fun AgentPane(state: AppState) {
    val p = LocalPalette.current
    var text by rememberSaveable { mutableStateOf("") }
    LaunchedEffect(Unit) { state.loadTasks(open = true) }
    // look again while the open task works; a settled one is left alone
    val open = state.agentTask
    LaunchedEffect(open?.id, open?.status, open?.done) {
        val ms = Agent.pollMs(open) ?: return@LaunchedEffect
        delay(ms); state.openTask(open!!.id, quiet = true)
    }
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Glass(Modifier.fillMaxWidth().animateContentSize()) {
            Label("Agent mode")
            Spacer(Modifier.height(6.dp))
            Text("Give Jarvis a job with a few steps. He plans it as a checklist, and nothing runs until you approve it.", style = MaterialTheme.typography.bodyMedium)
            Spacer(Modifier.height(12.dp))
            val go = { if (text.isNotBlank() && !state.agentPlanning) { Feel.cue(Cue.Send); state.planTask(text.trim()); text = "" } }
            Field(text, { text = it.take(1500) }, "What should I work on?", MaterialTheme.typography.bodyLarge,
                keyboard = KeyboardOptions(imeAction = ImeAction.Go), onDone = go)
            Spacer(Modifier.height(10.dp))
            if (state.agentPlanning) Row(verticalAlignment = Alignment.CenterVertically) {
                LiveDot(p.accent, glow = true); Spacer(Modifier.width(8.dp))
                Text("Planning it… ${state.step.takeIf { it.isNotEmpty() }?.let(::plainStep) ?: ""}".trim(), style = MaterialTheme.typography.bodyMedium.copy(color = Muted))
            } else Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                Btn("Plan it", BtnKind.P, glyph = G.Spark, enabled = text.isNotBlank() && state.phase == Phase.Ready) { go() }
            }
            if (text.isEmpty() && !state.agentPlanning && state.agentTasks.isEmpty()) {
                Spacer(Modifier.height(10.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    for (e in Agent.EXAMPLES.take(2)) Chip(e, p.accent) { text = e }
                }
            }
            // Jarvis answered straight away (one lookup was enough) or could not plan it: his words, under the box
            state.agentReply?.let { r -> Spacer(Modifier.height(10.dp)); Text(r, style = MaterialTheme.typography.bodyMedium, maxLines = 8, overflow = TextOverflow.Ellipsis) }
        }
        open?.let { TaskCard(state, it) }
        val others = state.agentTasks.filter { it.id != open?.id }
        if (others.isNotEmpty()) Glass(Modifier.fillMaxWidth()) {
            Label("Recent tasks")
            Spacer(Modifier.height(4.dp))
            for (t in others.take(8)) Row(Modifier.tap { state.openTask(t.id) }.fillMaxWidth().heightIn(min = 48.dp).padding(vertical = 6.dp)
                .semantics(mergeDescendants = true) { contentDescription = "${t.title}, ${Agent.statusWord(t.status, t.hold)}, ${t.done} of ${t.total} steps" },
                verticalAlignment = Alignment.CenterVertically) {
                Dot(statusColor(t.status, p.accent)); Spacer(Modifier.width(10.dp))
                Text(t.title, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium.copy(color = Ink), maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text("${t.done}/${t.total} · ${Agent.statusWord(t.status, t.hold)}", style = monoStyle(11.5f, Faint))
            }
        }
    }
}

@Composable
private fun TaskCard(state: AppState, t: AgentTask) {
    val p = LocalPalette.current
    val c = statusColor(t.status, p.accent)
    val busy = state.agentActing
    Glass(Modifier.fillMaxWidth().animateContentSize(), tint = c) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(t.title, Modifier.weight(1f).semantics { heading() }, style = MaterialTheme.typography.titleMedium, maxLines = 2, overflow = TextOverflow.Ellipsis)
            Spacer(Modifier.width(8.dp))
            Pill(Agent.statusWord(t.status, t.hold), c)
        }
        Spacer(Modifier.height(10.dp))
        // progress: one segment per step, lit as it is done
        Row(Modifier.fillMaxWidth().semantics { contentDescription = "${t.done} of ${t.steps.size} steps done" }, horizontalArrangement = Arrangement.spacedBy(3.dp)) {
            for (s in t.steps) Box(Modifier.weight(1f).height(4.dp).clip(RoundedCornerShape(2.dp)).background(when (s.status) {
                "done", "skipped" -> Good; "failed" -> Warn; "running" -> p.accent; else -> Color.White.copy(alpha = 0.1f)
            }))
        }
        Spacer(Modifier.height(8.dp))
        for ((i, s) in t.steps.withIndex()) StepRow(s, i + 1, t.status == "running")
        // what the owner can do now
        val q = t.question
        if (t.needs == "step" && q != null) {
            Spacer(Modifier.height(8.dp))
            Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(Sun.copy(alpha = 0.08f)).border(0.6.dp, Sun.copy(alpha = 0.5f), RoundedCornerShape(14.dp)).padding(12.dp)) {
                Label("Jarvis needs your OK", color = Sun)
                Spacer(Modifier.height(4.dp))
                Text(q, style = MaterialTheme.typography.bodyMedium.copy(color = Ink))
                Spacer(Modifier.height(4.dp))
                Text("Asks for your fingerprint. The question lapses on the PC after a minute; then tap Resume and he asks again.", style = MaterialTheme.typography.bodySmall.copy(color = Faint))
            }
        }
        if (t.needs == "plan" && t.acting) {
            Spacer(Modifier.height(8.dp))
            Text("Some steps change things (marked). Approving asks for your fingerprint.", style = MaterialTheme.typography.bodySmall.copy(color = Faint))
        }
        state.agentNote?.let { Spacer(Modifier.height(8.dp)); Text(it, style = MaterialTheme.typography.bodySmall.copy(color = Muted)) }
        Spacer(Modifier.height(12.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            when (t.needs) {
                "plan" -> Btn("Approve and run", BtnKind.P, glyph = G.Check, enabled = busy == null) { state.approveTask(t.id) }
                "step" -> Btn("Approve", BtnKind.P, glyph = G.Check, enabled = busy == null) { state.approveTask(t.id) }
                "resume" -> Btn("Resume", BtnKind.P, enabled = busy == null) { state.approveTask(t.id) }
            }
            if (t.status == "running") Btn("Pause", BtnKind.S, enabled = busy == null) { state.stopTask(t.id, cancel = false) }
            if (t.status !in setOf("done", "cancelled", "failed")) Btn(if (t.needs == "plan") "Not now" else "Cancel", BtnKind.G, enabled = busy == null) { state.stopTask(t.id, cancel = true) }
            if (t.status == "failed" || t.status == "done" || t.status == "cancelled") Btn("Refresh", BtnKind.G, glyph = G.Refresh, enabled = busy == null) { state.openTask(t.id) }
        }
    }
}

@Composable
private fun StepRow(s: AgentStep, n: Int, taskRunning: Boolean) {
    val p = LocalPalette.current
    var more by rememberSaveable(s.id) { mutableStateOf(false) }
    val (mark, c) = when (s.status) {
        "done", "skipped" -> G.Check to Good
        "failed" -> G.X to Warn
        "running" -> null to p.accent
        else -> null to Faint
    }
    val word = when (s.status) { "done" -> "done"; "skipped" -> "skipped"; "failed" -> "failed"; "running" -> "working on it"; else -> if (s.asked) "waiting for your OK" else "to do" }
    Row(Modifier.fillMaxWidth().then(if (s.result.isNotEmpty()) Modifier.tap(kind = TICK, scale = 0.98f) { more = !more } else Modifier).heightIn(min = 44.dp).padding(vertical = 6.dp)
        .semantics(mergeDescendants = true) { contentDescription = "Step $n, ${s.label}, $word${if (s.acts) ", changes something" else ""}" },
        verticalAlignment = Alignment.Top) {
        Box(Modifier.padding(top = 2.dp).size(20.dp).clip(CircleShape).border(1.dp, c.copy(alpha = 0.7f), CircleShape).background(c.copy(alpha = if (mark != null) 0.15f else 0f)), contentAlignment = Alignment.Center) {
            if (mark != null) Glyph(mark, c, 12.dp)
            else if (s.status == "running" && taskRunning) LiveDot(c, glow = true)
            else Text("$n", style = monoStyle(10.5f, c))
        }
        Spacer(Modifier.width(10.dp))
        Column(Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(s.label, Modifier.weight(1f, fill = false), style = MaterialTheme.typography.bodyMedium.copy(color = if (s.status == "pending") Muted else Ink), maxLines = 2, overflow = TextOverflow.Ellipsis)
                if (s.acts && s.status != "done") { Spacer(Modifier.width(6.dp)); Pill("changes", Sun) }
            }
            if (s.result.isNotEmpty()) Text(s.result, style = MaterialTheme.typography.bodySmall.copy(color = if (s.ok == false) Warn else Faint), maxLines = if (more) 12 else 2, overflow = TextOverflow.Ellipsis)
        }
    }
}
