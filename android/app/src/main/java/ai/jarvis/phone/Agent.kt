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
 *
 * Borrowing the phone (2026-12-08): a running task can ask this phone for one thing (a texted code, a photo, where it is, or his OK)
 * and waits ("awaiting_phone") until he answers on the request card (TaskPhone.kt). Nothing is read in the background: he sees what
 * goes, and it goes only after his fingerprint (/api/task/answer). Decline (/api/task/decline) needs no fingerprint: it never sends.
 */
data class AgentStep(val id: String, val label: String, val tool: String, val status: String, val acts: Boolean, val asked: Boolean, val result: String, val ok: Boolean?)

/** What a waiting phone_ask step asks this phone for. [why] is the model's words: shown as a quote only, never as a button. */
data class AgentRequest(val step: String, val kind: String, val why: String, val from: String?, val of: String?, val expires: Long) {
    companion object {
        val KINDS = setOf("code", "photo", "location", "ok")
        private val STEP = Regex("^s[0-9]{1,2}$")
        fun parse(j: JSONObject?): AgentRequest? {
            if (j == null) return null
            val step = j.optString("step")
            val kind = j.optString("kind")
            if (!STEP.matches(step) || kind !in KINDS) return null
            fun opt(k: String, n: Int) = if (j.isNull(k)) null else j.optString(k).replace(Regex("\\s+"), " ").trim().take(n).ifEmpty { null }
            return AgentRequest(step, kind, opt("why", 160) ?: "", if (kind == "code") opt("from", 40) else null, if (kind == "photo") opt("of", 60) else null, j.optLong("expires"))
        }
    }
}

data class AgentTask(
    val id: String, val title: String, val status: String, val hold: Boolean, val steps: List<AgentStep>,
    /** what the owner can approve now: "plan" (a held plan), "step" (a waiting question), "resume" (paused or interrupted), "phone" (a request for this phone), or null */
    val needs: String?, val question: String?, val updated: Long,
    /** what the phone is asked for, while needs is "phone" */
    val request: AgentRequest? = null,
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
            val request = if (needs == "phone") AgentRequest.parse(j.optJSONObject("request")) else null
            return AgentTask(id, j.optString("title").ifBlank { "Task" }.take(120), j.optString("status"), j.optBoolean("hold"), steps,
                if (needs == "phone" && request == null) null else needs,
                j.optString("question").takeIf { needs == "step" && it.isNotBlank() }?.take(300), j.optLong("updated"), request)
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
    val NEEDS = setOf("plan", "step", "resume", "phone")
    /** Quick starts on the empty screen: fixed words, sent only when tapped. */
    val EXAMPLES = listOf("Plan my Saturday", "Find a cheap flight Friday", "Get groceries sorted for the week")

    /** The step's own label, else its tool in plain words ("web_search" → "Searching the web"). */
    fun label(label: String, tool: String): String = label.replace(Regex("\\s+"), " ").trim().take(80).ifEmpty { plainStep(tool) }

    /** The status as the owner reads it. */
    fun statusWord(status: String, hold: Boolean): String = when (status) {
        "planned" -> if (hold) "Waiting for your OK" else "Starting"
        "running" -> "Working"
        "awaiting_confirm" -> "Needs your OK"
        "awaiting_phone" -> "Needs your phone"
        "paused" -> "Paused"
        "interrupted" -> "Interrupted"
        "done" -> "Done"
        "failed" -> "Failed"
        "cancelled" -> "Cancelled"
        else -> status.replaceFirstChar { it.uppercase() }
    }

    /** The one task the screen leads with: one waiting on this phone, else the newest that still needs something, else the newest. */
    fun lead(tasks: List<AgentSummary>): AgentSummary? =
        tasks.firstOrNull { it.status == "awaiting_phone" } ?: tasks.firstOrNull { it.status !in setOf("done", "cancelled", "failed") } ?: tasks.firstOrNull()

    /** How often to look again: quickly while it works, never once it is settled. */
    fun pollMs(t: AgentTask?): Long? = when {
        t == null -> null
        t.status == "running" -> 2000L
        t.status == "planned" && !t.hold -> 2000L
        t.status == "awaiting_confirm" -> 5000L   // a question times out on the PC after a minute: show that it lapsed
        t.status == "awaiting_phone" -> 15000L    // a request expires on the PC (a code after 10 minutes): show that it lapsed
        else -> null
    }

    // ---- borrowing the phone: the request card's own words and the exact text the fingerprint signs ----

    /** The card's headline, in the app's own words. */
    fun askWords(r: AgentRequest): String = when (r.kind) {
        "code" -> if (r.from != null) "The code texted to you by ${r.from}" else "The code texted to you"
        "photo" -> if (r.of != null) "A photo of ${r.of}" else "A photo"
        "location" -> "Where you are right now"
        else -> "Your OK for the next step"
    }

    /** What the send button says. */
    fun sendWord(kind: String): String = when (kind) { "code" -> "Send code"; "photo" -> "Send photo"; "location" -> "Send location"; else -> "Approve" }

    /** The step after the asking one: what an OK lets run next ("" when it was the last). */
    fun nextLabel(t: AgentTask, step: String): String {
        val i = t.steps.indexOfFirst { it.id == step }
        return if (i < 0) "" else t.steps.getOrNull(i + 1)?.label.orEmpty()
    }

    /** "8 min left", "40 s left", or "Expired"; whole minutes only when motion is reduced (the line then changes rarely). */
    fun leftWords(ms: Long, motion: Boolean = true): String = when {
        ms <= 0 -> "Expired"
        ms < 60_000 && motion -> "${ms / 1000} s left"
        ms < 60_000 -> "Under a minute left"
        else -> "${(ms + 59_999) / 60_000} min left"
    }

    /** A coordinate as it is sent and signed: 6 decimals, a dot, never "-0.000000" (the PC formats it with toFixed(6)). */
    fun coord(v: Double): String {
        val s = String.format(java.util.Locale.US, "%.6f", v)
        return if (s.toDouble() == 0.0) "0.000000" else s
    }

    fun sha256Hex(b: ByteArray): String = java.security.MessageDigest.getInstance("SHA-256").digest(b).joinToString("") { "%02x".format(it.toInt() and 0xff) }

    /**
     * The action the fingerprint signs for an answer, as the PC builds it (server.js answerTask):
     * task:<id>:<step>:phone:<first 16 hex of sha256(kind + x)>, x = the code, the photo's sha256 hex, "<lat>,<lon>" (coord), or "" for ok.
     * The app checks the PC asked for exactly this before it signs, so the fingerprint only ever covers what the card shows.
     */
    fun phoneAction(id: String, step: String, kind: String, x: String): String =
        "task:$id:$step:phone:" + sha256Hex((kind + x).toByteArray(Charsets.UTF_8)).take(16)

    /** The sender for the SMS consent prompt: only a phone number narrows it (a name like "BANK" would never match, so: any sender). */
    fun senderNumber(from: String?): String? = from?.filterNot { it == ' ' || it == '-' }?.takeIf { Regex("^\\+?[0-9]{3,15}$").matches(it) }

    /** The background check (AlertWatch): notify when more tasks wait on the phone than last time, unless the app is in front. */
    fun phoneAlert(asks: Int, lastAsks: Int, foreground: Boolean): Boolean = asks > lastAsks && !foreground
}

/** A verification code in a text he allowed Jarvis to read (the SMS User Consent prompt), picked out on the phone. */
object SmsCode {
    /** [best]: the likeliest code, or null; [others]: the other numbers in the text, offered as chips. */
    data class Guess(val best: String?, val others: List<String>)

    private val RUN = Regex("(?<![0-9-])([0-9]{3})[- ]([0-9]{3})(?![0-9-])|(?<![0-9])[0-9]{4,8}(?![0-9])")
    private val WORD = Regex("(?i)\\b(code|otp|passcode|pin|verification|verify)\\b")
    /** The code as the PC takes it: 3 to 10 letters, digits or dashes. */
    val VALID = Regex("^[A-Za-z0-9-]{3,10}$")

    /** Prefers the 4 to 8 digit run nearest the word "code" (or OTP, PIN...); "123-456" counts as 123456. */
    fun extract(text: String): Guess {
        val runs = RUN.findAll(text).map { m -> m.range.first to m.value.filter { it.isDigit() } }.toList()
        if (runs.isEmpty()) return Guess(null, emptyList())
        val words = WORD.findAll(text).map { it.range.first }.toList()
        val best = if (words.isEmpty()) runs.first() else runs.minByOrNull { (at, _) -> words.minOf { kotlin.math.abs(it - at) } }!!
        return Guess(best.second, runs.map { it.second }.distinct().filter { it != best.second }.take(4))
    }

    /** What he typed, cleaned the way the PC checks it (spaces dropped), or null when it can't be a code. */
    fun typed(s: String): String? = s.filterNot { it.isWhitespace() }.takeIf { VALID.matches(it) }
}

private fun statusColor(status: String, accent: Color) = when (status) {
    "done" -> Good
    "failed", "cancelled" -> Warn
    "awaiting_confirm", "awaiting_phone", "planned", "paused", "interrupted" -> Sun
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
        // a request for this phone leads the card (TaskPhone.kt)
        val req = t.request
        if (t.needs == "phone" && req != null) { PhoneRequestCard(state, t, req); Spacer(Modifier.height(10.dp)) }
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
