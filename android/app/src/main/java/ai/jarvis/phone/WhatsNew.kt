package ai.jarvis.phone

import android.content.Context
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * One card of the what's-new tour. [since] is the tour release that added it; [show] is a WidgetNav place ("weather",
 * "agent", "settings:HND-05") the Show me button goes to.
 */
data class TourPage(val since: Int, val glyph: G, val title: String, val body: String, val show: String?, val ownerOnly: Boolean = false)

/**
 * The what's-new tour: a few cards shown once, the first time the app is unlocked after an update that added pages.
 * Bump [RELEASE] and add pages with that `since` for the next batch; only pages newer than what this phone saw are shown.
 * A fresh install skips it (nothing is "new" to someone who never had the old app). You → Help replays the latest batch.
 */
object WhatsNew {
    const val RELEASE = 1
    private const val KEY = "whatsNewSeen"
    /** At most this many cards at once, so a phone that missed several releases still gets a short tour. */
    const val MAX = 8

    val PAGES = listOf(
        TourPage(1, G.Sliders, "Settings, sorted",
            "You is now in five groups: look and feel, voice and controls, heads-ups, privacy, and this phone. The chips on top jump straight to one.",
            "settings:APR-02"),
        TourPage(1, G.Home, "Home fits the moment",
            "Your drive in the morning, the PC at your desk, a wind-down at night. The bell keeps every alert with snooze and mute, and the link sheet says why the PC is offline.",
            null),
        TourPage(1, G.Mic, "Call him without opening the app",
            "Hold the side key, use the quick-settings tile, or long-press the icon. A line of light listens, stays lit for a follow-up, and the side key can read what's on screen.",
            "settings:HND-05"),
        TourPage(1, G.Cloud, "A full Weather page",
            "Live radar, how it will feel through the day, rain in the next six hours, and smart weather alerts you turn on and off right there.",
            "weather"),
        TourPage(1, G.Bell, "He speaks up when it helps",
            "Leave early for traffic, rain when you head out, reminders for getting home or when the rain stops, and a heads-up when you reach a saved place. A few a day at most.",
            "settings:NDG-07"),
        TourPage(1, G.Check, "Look and agent mode",
            "Point the camera and talk about what he sees. Or hand him a task with several steps in Ops → Agent; nothing runs until you tap Approve and touch the sensor.",
            "agent", ownerOnly = true),
        TourPage(1, G.Spark, "Make it yours",
            "New accents, true black, night dim at sunset, his voice, speed and answer length, haptics and sounds, flip to mute, and a back double-tap.",
            "settings:APR-02"),
        TourPage(1, G.Lock, "Your data stays yours",
            "Jarvis knows shows what he's learned and lets you fix it. Chat history is encrypted on this phone, and error reports go to your PC only when you tap Send.",
            "settings:PRV-04"),
    )

    /** The cards to show: newer than [seen], or the latest release's when replaying. A fresh install sees none. */
    fun pending(seen: Int?, fresh: Boolean, resident: Boolean, replay: Boolean = false): List<TourPage> {
        val from = when {
            replay -> PAGES.maxOfOrNull { it.since } ?: return emptyList()
            seen == null && fresh -> return emptyList()
            else -> (seen ?: 0) + 1
        }
        return PAGES.filter { it.since >= from && !(resident && it.ownerOnly) }.sortedByDescending { it.since }.take(MAX)
    }

    /** Set by You → Help to show the tour again. */
    var replay by mutableStateOf(false)

    fun seen(ctx: Context): Int? = ctx.getSharedPreferences("jarvis", Context.MODE_PRIVATE).let { if (it.contains(KEY)) it.getInt(KEY, 0) else null }
    fun markSeen(ctx: Context) = ctx.getSharedPreferences("jarvis", Context.MODE_PRIVATE).edit().putInt(KEY, RELEASE).apply()

    /** Installed and never updated: firstInstallTime equals lastUpdateTime. */
    fun freshInstall(ctx: Context): Boolean = runCatching {
        val i = ctx.packageManager.getPackageInfo(ctx.packageName, 0); i.firstInstallTime == i.lastUpdateTime
    }.getOrDefault(false)
}

/**
 * The tour over the app. Checks once per unlock (Shell only exists once unlocked), waits a moment so a widget or a side-key
 * summon goes first, and stays away while he is listening. Show me goes to that card's place and ends the tour.
 */
@Composable
fun WhatsNewTour(state: AppState, go: (String) -> Unit) {
    val ctx = LocalContext.current
    var pages by remember { mutableStateOf<List<TourPage>>(emptyList()) }
    LaunchedEffect(Unit) {
        delay(900)
        if (state.listening || state.voice.talking) return@LaunchedEffect
        val seen = WhatsNew.seen(ctx)
        val fresh = WhatsNew.freshInstall(ctx)
        pages = WhatsNew.pending(seen, fresh, state.resident)
        // nothing to show for this phone (a fresh install, or a family phone with only owner cards): don't ask again
        if (pages.isEmpty() && (seen ?: 0) < WhatsNew.RELEASE) WhatsNew.markSeen(ctx)
    }
    LaunchedEffect(WhatsNew.replay) {
        if (WhatsNew.replay) { WhatsNew.replay = false; pages = WhatsNew.pending(null, false, state.resident, replay = true) }
    }
    val close = { WhatsNew.markSeen(ctx); pages = emptyList() }
    Box(Modifier.fillMaxSize()) {
        AnimatedVisibility(pages.isNotEmpty(), enter = fadeIn(tween(300)), exit = fadeOut(tween(250))) {
            Box(Modifier.fillMaxSize().background(Color(0xB3020408)).clickable(remember { MutableInteractionSource() }, null) { })
        }
        AnimatedVisibility(pages.isNotEmpty(), Modifier.align(Alignment.BottomCenter), enter = fadeIn(tween(300)) + slideInVertically(tween(420)) { it / 6 },
            exit = fadeOut(tween(220)) + slideOutVertically(tween(260)) { it / 6 }) {
            val shown = remember(pages) { pages }
            if (shown.isNotEmpty()) TourCard(shown, onDone = close, onShow = { place -> close(); go(place) })
        }
    }
}

@Composable
private fun TourCard(pages: List<TourPage>, onDone: () -> Unit, onShow: (String) -> Unit) {
    val p = LocalPalette.current
    val haptic = rememberHaptics()
    val motion = rememberMotionOn()
    val pager = rememberPagerState { pages.size }
    val scope = rememberCoroutineScope()
    val shape = RoundedCornerShape(26.dp)
    val last = pager.currentPage == pages.lastIndex
    androidx.activity.compose.BackHandler { onDone() }
    Column(Modifier.navigationBarsPadding().padding(start = 14.dp, end = 14.dp, bottom = 16.dp).fillMaxWidth().clip(shape)
        .background(Brush.verticalGradient(listOf(p.s3, p.s1))).border(1.dp, p.line2, shape).padding(top = 8.dp, bottom = 18.dp)
        .semantics { paneTitle = "What's new" }) {
        Row(Modifier.fillMaxWidth().padding(start = 20.dp, end = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            CodeChip("NEW")
            Spacer(Modifier.width(8.dp))
            Text("What's new", Modifier.weight(1f).semantics { heading() }, style = monoStyle(12f, p.mut, FontWeight.Medium, 0.1f))
            Box(Modifier.tap(kind = TICK) { onDone() }.heightIn(min = 48.dp).padding(horizontal = 14.dp), contentAlignment = Alignment.Center) {
                Text("Skip", style = TextStyle(fontSize = 14.sp, fontWeight = FontWeight.Medium, color = p.mut))
            }
        }
        HorizontalPager(pager, Modifier.fillMaxWidth(), beyondViewportPageCount = 1, userScrollEnabled = true) { i ->
            val pg = pages[i]
            Column(Modifier.fillMaxWidth().padding(horizontal = 22.dp).semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite }) {
                Box(Modifier.padding(top = 6.dp).size(64.dp), contentAlignment = Alignment.Center) {
                    Canvas(Modifier.size(64.dp)) { drawCircle(Brush.radialGradient(listOf(p.accent.copy(alpha = if (motion) 0.35f else 0.25f), Color.Transparent))) }
                    Box(Modifier.size(44.dp).clip(RoundedCornerShape(50)).background(p.accent.copy(alpha = 0.14f)).border(1.dp, p.accent.copy(alpha = 0.5f), RoundedCornerShape(50)),
                        contentAlignment = Alignment.Center) { Glyph(pg.glyph, p.accent, 22.dp) }
                }
                Text(pg.title, Modifier.padding(top = 12.dp), style = TextStyle(fontSize = 20.sp, fontWeight = FontWeight.SemiBold, color = p.ink, letterSpacing = (-0.2).sp))
                // a fixed height so the buttons don't jump from card to card
                Text(pg.body, Modifier.padding(top = 6.dp).heightIn(min = 88.dp), style = TextStyle(fontSize = 14.5.sp, lineHeight = 21.sp, color = p.mut))
            }
        }
        Row(Modifier.fillMaxWidth().padding(top = 8.dp, bottom = 12.dp).semantics { contentDescription = "Card ${pager.currentPage + 1} of ${pages.size}" },
            horizontalArrangement = Arrangement.Center) {
            pages.indices.forEach { i ->
                val on = i == pager.currentPage
                Box(Modifier.padding(horizontal = 3.dp).height(6.dp).width(if (on) 18.dp else 6.dp).clip(RoundedCornerShape(3.dp)).background(if (on) p.accent else p.line2))
            }
        }
        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            val place = pages[pager.currentPage].show
            if (place != null) Btn("Show me", BtnKind.S, Modifier.weight(1f)) { haptic(TAP); onShow(place) }
            Btn(if (last) "Done" else "Next", BtnKind.P, Modifier.weight(1f)) {
                haptic(if (last) CONFIRM else TICK)
                if (last) onDone() else scope.launch { if (motion) pager.animateScrollToPage(pager.currentPage + 1) else pager.scrollToPage(pager.currentPage + 1) }
            }
        }
    }
}
