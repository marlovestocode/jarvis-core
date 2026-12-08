package ai.jarvis.phone

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.net.ConnectException
import java.net.NoRouteToHostException
import java.net.SocketTimeoutException
import java.net.UnknownHostException

/**
 * Connection status you can trust (builds on Offline.kt). "PC offline" alone doesn't say whose fault it is, so the app works out
 * which link in the chain broke: this phone's internet, Tailscale on this phone, the PC itself, or Jarvis on the PC. A single
 * failed call no longer flips the app offline either: AppState.lost() checks the PC once more before it says so.
 */
enum class LinkWhy { None, NoInternet, NoTailscale, PcAsleep, JarvisDown, Unknown }

/** What this phone's own networks say right now: any internet that works, and whether a VPN (Tailscale on Android) is up. */
data class PhoneNet(val internet: Boolean, val tunnel: Boolean)

fun phoneNet(ctx: Context): PhoneNet = runCatching {
    val cm = ctx.getSystemService(ConnectivityManager::class.java)
    @Suppress("DEPRECATION") val caps = cm.allNetworks.mapNotNull { cm.getNetworkCapabilities(it) }
    PhoneNet(
        internet = caps.any { it.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) && it.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) },
        tunnel = caps.any { it.hasTransport(NetworkCapabilities.TRANSPORT_VPN) },
    )
}.getOrDefault(PhoneNet(internet = true, tunnel = true))   // can't tell: blame nothing on the phone

/** Which link broke, from the failed call and the phone's networks. The phone's own state wins, since it is known for sure. */
fun whyOffline(e: Throwable?, net: PhoneNet): LinkWhy = when {
    !net.internet -> LinkWhy.NoInternet
    !net.tunnel -> LinkWhy.NoTailscale
    e is ApiError && e.status in 502..504 -> LinkWhy.JarvisDown   // tailscale serve answered for the PC, Jarvis behind it didn't
    e is UnknownHostException -> LinkWhy.NoTailscale               // the ts.net name only resolves inside the tailnet
    e is SocketTimeoutException || e is ConnectException || e is NoRouteToHostException -> LinkWhy.PcAsleep
    else -> LinkWhy.Unknown
}

/** The headline and what to do about it. */
fun whyWords(why: LinkWhy): Pair<String, String> = when (why) {
    LinkWhy.None -> "Linked · private" to "Your PC is answering over Tailscale."
    LinkWhy.NoInternet -> "No internet on this phone" to "Turn on Wi-Fi or mobile data. Jarvis tries again by itself once it's back."
    LinkWhy.NoTailscale -> "Tailscale is off on this phone" to "Open Tailscale and connect. Jarvis tries again as soon as the tunnel is up."
    LinkWhy.PcAsleep -> "Your PC isn't answering" to "It may be off, asleep, or signed out of Tailscale. Wake it and Jarvis reconnects by itself."
    LinkWhy.JarvisDown -> "PC is on, Jarvis isn't running" to "The PC answered but Jarvis didn't. Restart Jarvis on the PC."
    LinkWhy.Unknown -> "PC offline" to "Jarvis couldn't reach your PC. It keeps trying in the background."
}

/** The short title for the offline strip. */
fun whyShort(why: LinkWhy): String = when (why) {
    LinkWhy.NoInternet -> "No internet"
    LinkWhy.NoTailscale -> "Tailscale is off"
    LinkWhy.PcAsleep -> "PC not answering"
    LinkWhy.JarvisDown -> "Jarvis isn't running"
    else -> "PC offline"
}

enum class LinkMark { Ok, Bad, Unknown }

/** The four links between this phone and Jarvis, each working, broken or not checked (past the first broken one). */
fun linkChecks(linked: Boolean?, why: LinkWhy): List<Pair<String, LinkMark>> {
    val names = listOf("Phone internet", "Tailscale on this phone", "PC reachable", "Jarvis answering")
    if (linked == true) return names.map { it to LinkMark.Ok }
    if (linked == null) return names.map { it to LinkMark.Unknown }
    val broken = when (why) {
        LinkWhy.NoInternet -> 0
        LinkWhy.NoTailscale -> 1
        LinkWhy.PcAsleep, LinkWhy.Unknown, LinkWhy.None -> 2
        LinkWhy.JarvisDown -> 3
    }
    return names.mapIndexed { i, n ->
        n to when {
            i < broken -> LinkMark.Ok
            i == broken -> LinkMark.Bad
            else -> LinkMark.Unknown   // past the break nothing can be checked
        }
    }
}

/** "answered in 140 ms" / "slow link · answered in 3.4 s". */
fun rttText(ms: Long): String = when {
    ms < 1000 -> "answered in $ms ms"
    else -> (if (ms >= SLOW_MS) "slow link · " else "") + "answered in ${"%.1f".format(java.util.Locale.US, ms / 1000.0)} s"
}
const val SLOW_MS = 2500L

/** "checked just now" / "checked 3m ago" / "not checked yet". */
fun checkedText(at: Long, now: Long): String {
    if (at <= 0L) return "not checked yet"
    val s = ((now - at).coerceAtLeast(0L) / 1000L)
    return when { s < 10 -> "checked just now"; s < 60 -> "checked ${s}s ago"; s < 3600 -> "checked ${s / 60}m ago"; else -> "checked ${s / 3600}h ago" }
}

/** What keeps working on the phone alone, and what waits for the PC. A resident's phone has no PC panel or agent mode. */
fun stillWorks(resident: Boolean): List<String> = listOf(
    "Last readings for weather, news and alerts (greyed, with their age)",
    "Chat history and pins, kept on this phone",
    "Typing to Jarvis: messages wait and send when the PC is back (up to 12 h)",
    "Place reminders and arrival cards",
    "Widgets, with their last readings",
    "Themes, haptics and every setting",
) + if (resident) emptyList() else listOf("The PC's last load reading")

fun needsPc(resident: Boolean): List<String> = listOfNotNull(
    "New answers in chat and voice",
    "Fresh weather, radar and headlines",
    "Lists and groceries",
    "Photo questions and Look",
    if (resident) null else "Live PC load",
    if (resident) null else "Agent mode and Jarvis knows",
)

/** Opened from the link line in the bar, the offline strip, or Connection in the menu. Drops from the top like notifications. */
@Composable
fun ConnectionSheet(visible: Boolean, state: AppState, onClose: () -> Unit, modifier: Modifier = Modifier) {
    val p = LocalPalette.current
    AnimatedVisibility(visible, modifier, enter = slideInVertically(tween(500, easing = androidx.compose.animation.core.CubicBezierEasing(0.2f, 0.9f, 0.1f, 1f))) { -it },
        exit = slideOutVertically(tween(420)) { -it }) {
        val now = rememberNow()
        val shape = RoundedCornerShape(bottomStart = 30.dp, bottomEnd = 30.dp)
        androidx.compose.foundation.layout.BoxWithConstraints {
            Column(Modifier.fillMaxWidth().heightIn(max = maxHeight * 0.86f).clip(shape).background(Brush.verticalGradient(listOf(p.s2, p.s1))).border(1.dp, p.line2, shape)
                .clickable(remember { MutableInteractionSource() }, null) {}
                .statusBarsPadding().padding(start = 14.dp, end = 14.dp, top = 12.dp, bottom = 14.dp)) {
                Text("Connection", Modifier.padding(start = 4.dp, top = 4.dp, bottom = 10.dp).semantics { heading() },
                    style = TextStyle(fontSize = 22.sp, fontWeight = FontWeight.SemiBold, letterSpacing = (-0.44).sp, color = p.ink))
                Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    // the verdict, in words, with what to do
                    val why = if (state.linked == true) LinkWhy.None else state.why
                    val (head, fix) = when {
                        state.checking -> "Checking the link…" to "Asking your PC to answer."
                        state.linked == null -> "Linking…" to "Reaching your PC for the first time since opening."
                        else -> whyWords(why)
                    }
                    val tone = when { state.checking || state.linked == null -> Sun; state.linked == true -> if ((state.rttMs ?: 0L) >= SLOW_MS) Sun else Good; else -> Warn }
                    val facts = buildList {
                        if (state.linked == true) state.rttMs?.let { add(rttText(it)) } else add(lastSeenText(state.seenAt, now))
                        add(checkedText(state.checkedAt, now))
                        val q = state.chat.count { it.queued }; if (q > 0) add("$q message${if (q == 1) "" else "s"} waiting")
                    }
                    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(p.s1).border(1.dp, tone.copy(alpha = 0.45f), RoundedCornerShape(16.dp)).padding(14.dp)
                        .semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite }) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            LiveDot(tone, 8.dp, glow = true); Spacer(Modifier.width(10.dp))
                            Text(head, style = TextStyle(fontSize = 16.sp, fontWeight = FontWeight.SemiBold, color = p.ink))
                        }
                        Text(fix, Modifier.padding(top = 6.dp), style = TextStyle(fontSize = 13.5.sp, lineHeight = 19.sp, color = p.mut))
                        Text(facts.joinToString(" · "), Modifier.padding(top = 8.dp), style = monoStyle(11.5f, p.fnt))
                    }
                    // the chain, link by link
                    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(p.s1).border(1.dp, p.line, RoundedCornerShape(16.dp)).padding(vertical = 4.dp)) {
                        linkChecks(if (state.checking) null else state.linked, why).forEach { (name, m) ->
                            val (g, c, said) = when (m) { LinkMark.Ok -> Triple(G.Check, Good, "working"); LinkMark.Bad -> Triple(G.X, Warn, "not working"); LinkMark.Unknown -> Triple(null, p.fnt, "not checked") }
                            Row(Modifier.fillMaxWidth().heightIn(min = 44.dp).padding(horizontal = 14.dp).semantics(mergeDescendants = true) { contentDescription = "$name: $said" },
                                verticalAlignment = Alignment.CenterVertically) {
                                Box(Modifier.size(22.dp), contentAlignment = Alignment.Center) {
                                    if (g != null) Glyph(g, c, 16.dp) else Box(Modifier.size(8.dp, 2.dp).background(c))
                                }
                                Spacer(Modifier.width(10.dp))
                                Text(name, Modifier.weight(1f), style = TextStyle(fontSize = 14.sp, color = if (m == LinkMark.Unknown) p.mut else p.ink))
                                Text(said, style = monoStyle(11.5f, c))
                            }
                        }
                    }
                    Btn(if (state.checking) "Checking…" else "Check now", BtnKind.P, Modifier.fillMaxWidth(), glyph = G.Refresh, enabled = !state.checking) { state.checkNow() }
                    Lists("WORKS WITHOUT THE PC", stillWorks(state.resident), Good)
                    Lists("WAITS FOR THE PC", needsPc(state.resident), if (state.linked == false) Warn else p.mut)
                }
                Box(Modifier.tap(scale = 0.9f, onClick = onClose).align(Alignment.CenterHorizontally).padding(top = 2.dp).size(120.dp, 44.dp).semantics { contentDescription = "Close connection"; role = Role.Button },
                    contentAlignment = Alignment.BottomCenter) { Box(Modifier.size(40.dp, 5.dp).clip(RoundedCornerShape(3.dp)).background(p.line2)) }
            }
        }
    }
}

@Composable
private fun Lists(title: String, items: List<String>, dot: Color) {
    val p = LocalPalette.current
    Column(Modifier.fillMaxWidth().padding(horizontal = 4.dp)) {
        Text(title, Modifier.padding(top = 4.dp, bottom = 6.dp).semantics { heading() }, style = monoStyle(10.5f, p.fnt, FontWeight.Medium, 0.14f))
        items.forEach { s ->
            Row(Modifier.padding(vertical = 3.dp), verticalAlignment = Alignment.Top) {
                Box(Modifier.padding(top = 7.dp).size(5.dp).clip(RoundedCornerShape(3.dp)).background(dot))
                Spacer(Modifier.width(10.dp))
                Text(s, style = TextStyle(fontSize = 13.5.sp, lineHeight = 19.sp, color = p.ink))
            }
        }
    }
}
