package ai.jarvis.phone

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.LinearEasing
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
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.animation.core.Animatable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalAccessibilityManager
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay

// Undo across the app (owner's ask, 2026-12-08): after deleting a chat, unpinning an answer, deleting a reminder,
// dismissing a note or changing a setting, one bar above the dock says what happened with an Undo for a few seconds.
// Only the newest change can be taken back; a new one replaces the bar. Locking the app drops it.

object Undo {
    /** What just happened, in words, and how to put it back. */
    class Offer(val words: String, val back: () -> Unit)

    /** How long the bar stays; TalkBack users get longer (LocalAccessibilityManager). */
    const val SHOW_MS = 6000L

    var current by mutableStateOf<Offer?>(null)
        private set

    /** Shows the bar for this change, replacing any older one (which can no longer be undone). */
    fun offer(words: String, back: () -> Unit) { current = Offer(words, back) }

    /** Undo tapped: puts the change back once, then the bar goes. */
    fun take() { val o = current ?: return; current = null; o.back() }

    /** The bar timed out: this offer goes, unless a newer one already replaced it. */
    fun expire(o: Offer) { if (current === o) current = null }

    fun clear() { current = null }

    /** Undo of a dismissed note or Clear all: the notes back, newest first, none doubled (AppState keeps 30). */
    fun notesBack(now: List<Notice>, gone: List<Notice>): List<Notice> = (now + gone.filter { it !in now }).sortedByDescending { it.at }.take(30)

    /** "Haptics on" / "Haptics off" for a switch. */
    fun switched(what: String, on: Boolean) = "$what ${if (on) "on" else "off"}"
}

/** The undo bar, above the dock on every tab. */
@Composable
fun UndoBar(modifier: Modifier = Modifier) {
    val p = LocalPalette.current
    val haptic = rememberHaptics()
    val motion = rememberMotionOn()
    val a11y = LocalAccessibilityManager.current
    val o = Undo.current
    val showMs = remember(a11y) { a11y?.calculateRecommendedTimeoutMillis(Undo.SHOW_MS, containsIcons = false, containsText = true, containsControls = true) ?: Undo.SHOW_MS }
    val left = remember { Animatable(1f) }
    LaunchedEffect(o) {
        if (o == null) return@LaunchedEffect
        left.snapTo(1f)
        if (motion) left.animateTo(0f, tween(showMs.toInt(), easing = LinearEasing)) else delay(showMs)
        Undo.expire(o)
    }
    var last by remember { mutableStateOf("") }
    o?.let { last = it.words }
    AnimatedVisibility(o != null, modifier, enter = slideInVertically(tween(280)) { it / 2 } + fadeIn(tween(220)), exit = slideOutVertically(tween(220)) { it / 2 } + fadeOut(tween(200))) {
        Column(Modifier.padding(horizontal = 16.dp).fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(p.s3).border(1.dp, p.line2, RoundedCornerShape(16.dp))
            .semantics { liveRegion = LiveRegionMode.Polite }) {
            Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 6.dp, top = 4.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                Glyph(G.Check, Good, 16.dp)
                Spacer(Modifier.width(10.dp))
                Text(last, Modifier.weight(1f), style = TextStyle(fontSize = 14.sp, color = p.ink), maxLines = 2, overflow = TextOverflow.Ellipsis)
                Box(Modifier.tap(kind = null) { haptic(TAP); Undo.take() }.minimumInteractiveComponentSize().semantics { contentDescription = "Undo: $last" }
                    .clip(RoundedCornerShape(12.dp)).padding(horizontal = 12.dp, vertical = 8.dp), contentAlignment = Alignment.Center) {
                    Text("Undo", style = TextStyle(fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = p.accent))
                }
            }
            // how long is left, as a line that runs out (still when animations are off)
            if (motion) Box(Modifier.fillMaxWidth(left.value).height(2.dp).background(p.accent.copy(alpha = 0.5f)))
        }
    }
}
