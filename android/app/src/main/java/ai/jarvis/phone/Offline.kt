package ai.jarvis.phone

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.ColorMatrix
import androidx.compose.ui.graphics.Paint
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

/**
 * One "PC offline" state for the whole app. The PC is offline when the last call to it found nothing there (AppState.linked
 * == false). Every screen then says so the same way: the strip under the bar (or at the top of an open page) names when the PC
 * last answered and how many chat messages are waiting, and the data panels go grey, since they show the last reading.
 */

/** True while the screen shows last-known data from a PC that is offline: Panel bodies and Detail pages turn grey. */
val LocalStale = compositionLocalOf { false }

// lazy: a top-level Paint would load android.graphics with this file, which the JVM unit tests of the helpers below cannot
private val GREY by lazy { Paint().apply { colorFilter = ColorFilter.colorMatrix(ColorMatrix().apply { setToSaturation(0.12f) }) } }

/** Last-known data: drained of colour and dimmed a little, still easy to read. */
fun Modifier.stale(on: Boolean): Modifier = if (!on) this else this
    .graphicsLayer { alpha = 0.72f }
    .drawWithContent { drawIntoCanvas { c -> c.saveLayer(Rect(Offset.Zero, size), GREY); drawContent(); c.restore() } }

/** "last seen 12m ago", "last seen 3h ago", or "not reached yet" when the PC has never answered on this phone. */
fun lastSeenText(seenAt: Long, now: Long): String {
    if (seenAt <= 0L) return "not reached yet"
    val m = ((now - seenAt).coerceAtLeast(0L) / 60_000L).toInt()
    return when { m < 1 -> "last seen just now"; m < 60 -> "last seen ${m}m ago"; m < 2880 -> "last seen ${m / 60}h ago"; else -> "last seen ${m / 1440}d ago" }
}

/** The offline strip's words: ("PC offline", "last seen 12m ago · 2 messages waiting"). */
fun offlineLine(seenAt: Long, now: Long, waiting: Int, why: LinkWhy = LinkWhy.Unknown): Pair<String, String> {
    val parts = listOf(lastSeenText(seenAt, now)) + if (waiting > 0) listOf("$waiting message${if (waiting == 1) "" else "s"} waiting") else emptyList()
    return whyShort(why) to parts.joinToString(" · ")
}

/** How long a typed message waits for the PC before it is no longer sent by itself (it stays in the chat to resend by hand). */
const val QUEUE_TTL_MS = 12 * 60 * 60_000L

/** The queued messages to send now, oldest first; anything older than QUEUE_TTL_MS is left for the user to resend. */
fun dueQueued(chat: List<Msg>, now: Long): List<Msg> = chat.filter { it.queued && now - it.at <= QUEUE_TTL_MS }

/** The strip itself: the Warn colour the app already uses for an unreachable PC, with Retry. Under the app bar on the tabs, and at the top of an open page. */
@Composable
fun OfflineBar(state: AppState, visible: Boolean, modifier: Modifier = Modifier, onOpen: (() -> Unit)? = null) {
    val p = LocalPalette.current
    val now = rememberNow()
    AnimatedVisibility(visible, modifier, enter = fadeIn(tween(300)) + slideInVertically(spring(0.8f, Spring.StiffnessMediumLow)) { -it / 3 },
        exit = fadeOut(tween(250)) + slideOutVertically(tween(300)) { -it / 3 }) {
        val (title, detail) = offlineLine(state.seenAt, now, state.chat.count { it.queued }, state.why)
        Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(p.s2).border(1.dp, Warn.copy(alpha = 0.5f), RoundedCornerShape(14.dp))
            .padding(start = 14.dp, end = 4.dp).heightIn(min = 44.dp)
            .semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite }, verticalAlignment = Alignment.CenterVertically) {
            // the words open the Connection sheet: why it's offline, and what still works meanwhile
            Row(Modifier.weight(1f).then(if (onOpen != null) Modifier.tap(scale = 0.98f, onClick = onOpen).semantics(mergeDescendants = true) { contentDescription = "$title, $detail. Show connection details" } else Modifier),
                verticalAlignment = Alignment.CenterVertically) {
            LiveDot(Warn, 7.dp, glow = true)
            Spacer(Modifier.width(10.dp))
            Column(Modifier.weight(1f).padding(vertical = 6.dp)) {
                Text(title, style = monoStyle(13f, p.ink, FontWeight.SemiBold), maxLines = 1)
                Text(detail, style = monoStyle(11.5f, p.mut), maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            }
            Box(Modifier.tap(scale = 0.92f) { state.retryNow() }.size(44.dp).clip(RoundedCornerShape(12.dp))
                .semantics { contentDescription = "Try reaching the PC again"; role = Role.Button }, contentAlignment = Alignment.Center) {
                Glyph(G.Refresh, p.mut, 18.dp)
            }
        }
    }
}
