package ai.jarvis.phone

import android.content.Context
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import org.json.JSONObject

/**
 * No screen shows a bare "Loading…" (owner's ask, 2026-12-08). Two halves:
 *  - SnapStore keeps the last answer for each panel on the phone, so a panel opens with what it showed last time (greyed while
 *    the PC is offline, with its age on the panel) and the fresh answer replaces it quietly.
 *  - When there is nothing saved yet, a skeleton in the shape of what is coming holds the space, so nothing jumps when it lands.
 */

/** How long a saved answer may be shown. Older ones are dropped rather than passed off as current. */
object SnapAge {
    const val DAY = 24 * 3600_000L
    const val WEEK = 7 * DAY
}

/** The saved form of one answer: { at, v }. Pure, so the JVM tests can check it. */
object Snap {
    fun wrap(v: JSONObject, at: Long): String = JSONObject().put("at", at).put("v", v).toString()
    /** The answer and when it was saved; null when missing, unreadable, older than maxAge, or from the future (a changed clock). */
    fun unwrap(raw: String?, now: Long, maxAge: Long): Pair<JSONObject, Long>? {
        if (raw.isNullOrEmpty()) return null
        val o = runCatching { JSONObject(raw) }.getOrNull() ?: return null
        val at = o.optLong("at", 0L)
        val v = o.optJSONObject("v") ?: return null
        if (at <= 0L || now - at > maxAge || at - now > 5 * 60_000L) return null
        return v to at
    }
}

/** The saved answers, in their own private file (never backed up: see no_backup.xml), wiped when the phone is unpaired. */
class SnapStore(ctx: Context) {
    private val prefs = ctx.getSharedPreferences("jarvis-snaps", Context.MODE_PRIVATE)
    fun put(key: String, v: JSONObject, now: Long = System.currentTimeMillis()) { prefs.edit().putString(key, Snap.wrap(v, now)).apply() }
    fun get(key: String, maxAge: Long, now: Long = System.currentTimeMillis()): Pair<JSONObject, Long>? {
        val r = Snap.unwrap(prefs.getString(key, null), now, maxAge)
        if (r == null && prefs.contains(key)) prefs.edit().remove(key).apply()   // expired or broken: gone for good
        return r
    }
    /** Every saved key that starts with prefix, the prefix taken off ("list:Groceries" -> "Groceries"). */
    fun keys(prefix: String): List<String> = prefs.all.keys.filter { it.startsWith(prefix) }.map { it.removePrefix(prefix) }
    fun remove(key: String) { prefs.edit().remove(key).apply() }
    fun clear() { prefs.edit().clear().apply() }
}

// ---------- skeletons ----------

/** The skeleton's soft pulse; held still when the owner turned animations off. */
@Composable
private fun skelAlpha(): Float {
    if (!rememberMotionOn()) return 0.09f
    val a by rememberInfiniteTransition(label = "skel").animateFloat(0.05f, 0.12f, infiniteRepeatable(tween(900), RepeatMode.Reverse), label = "a")
    return a
}

/** One grey bar the size of a line of text. */
@Composable
fun SkelBar(fraction: Float, height: Dp = 12.dp, modifier: Modifier = Modifier, alpha: Float = skelAlpha()) {
    val p = LocalPalette.current
    Box(modifier.fillMaxWidth(fraction).height(height).clip(RoundedCornerShape(4.dp)).background(p.ink.copy(alpha = alpha)))
}

/** Lines of text still on their way. Read out once as "what is loading", not as empty boxes. */
@Composable
fun SkelLines(what: String, widths: List<Float> = listOf(0.85f, 0.6f, 0.7f), height: Dp = 12.dp, modifier: Modifier = Modifier) {
    val a = skelAlpha()
    Column(modifier.fillMaxWidth().semantics(mergeDescendants = true) { contentDescription = "Loading $what" }) {
        widths.forEach { f -> SkelBar(f, height, Modifier.padding(vertical = 5.dp), a) }
    }
}

/** Rows of a list (an icon, a name, a count on the right), as the Lists panel and a grocery list draw them. */
@Composable
fun SkelRows(what: String, rows: Int = 3, modifier: Modifier = Modifier) {
    val p = LocalPalette.current
    val a = skelAlpha()
    Column(modifier.fillMaxWidth().semantics(mergeDescendants = true) { contentDescription = "Loading $what" }) {
        repeat(rows) { i ->
            if (i > 0) Box(Modifier.fillMaxWidth().height(1.dp).background(p.line))
            Row(Modifier.fillMaxWidth().padding(vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(16.dp).clip(RoundedCornerShape(4.dp)).background(p.ink.copy(alpha = a)))
                Spacer(Modifier.width(10.dp))
                Box(Modifier.weight(1f)) { SkelBar(listOf(0.55f, 0.4f, 0.65f)[i % 3], 13.dp, alpha = a) }
                Spacer(Modifier.width(24.dp))
                Box(Modifier.width(44.dp)) { SkelBar(1f, 11.dp, alpha = a) }
            }
        }
    }
}

/** Headlines on their way: a short source line over one or two title lines, per story. */
@Composable
fun SkelStories(what: String, stories: Int = 3, modifier: Modifier = Modifier) {
    val p = LocalPalette.current
    val a = skelAlpha()
    Column(modifier.fillMaxWidth().semantics(mergeDescendants = true) { contentDescription = "Loading $what" }) {
        repeat(stories) { i ->
            if (i > 0) Box(Modifier.fillMaxWidth().height(1.dp).background(p.line))
            Column(Modifier.fillMaxWidth().padding(vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(7.dp)) {
                SkelBar(0.3f, 9.dp, alpha = a)
                SkelBar(if (i == 0) 0.95f else 0.9f, if (i == 0) 16.dp else 13.dp, alpha = a)
                SkelBar(listOf(0.6f, 0.45f, 0.7f)[i % 3], if (i == 0) 16.dp else 13.dp, alpha = a)
            }
        }
    }
}

/** Round gauges still on their way (the PC panel's CPU and RAM). */
@Composable
fun SkelGauges(what: String, count: Int = 2, size: Dp = 72.dp, modifier: Modifier = Modifier) {
    val p = LocalPalette.current
    val a = skelAlpha()
    Row(modifier.fillMaxWidth().semantics(mergeDescendants = true) { contentDescription = "Loading $what" }, horizontalArrangement = Arrangement.SpaceEvenly) {
        repeat(count) {
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Box(Modifier.size(size).clip(CircleShape).background(p.ink.copy(alpha = a)))
                Spacer(Modifier.height(6.dp))
                Box(Modifier.width(size * 0.5f)) { SkelBar(1f, 9.dp, alpha = a) }
            }
        }
    }
}

/** The weather's big reading on its way: a large temperature, two lines beside it, a round icon on the right. */
@Composable
fun SkelReading(what: String, modifier: Modifier = Modifier) {
    val p = LocalPalette.current
    val a = skelAlpha()
    Row(modifier.fillMaxWidth().semantics(mergeDescendants = true) { contentDescription = "Loading $what" }, verticalAlignment = Alignment.Bottom) {
        Box(Modifier.width(64.dp).height(40.dp).clip(RoundedCornerShape(8.dp)).background(p.ink.copy(alpha = a)))
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f).padding(bottom = 2.dp), verticalArrangement = Arrangement.spacedBy(7.dp)) {
            SkelBar(0.7f, 12.dp, alpha = a)
            SkelBar(0.5f, 11.dp, alpha = a)
        }
        Box(Modifier.size(48.dp).clip(CircleShape).background(p.ink.copy(alpha = a)))
    }
}
