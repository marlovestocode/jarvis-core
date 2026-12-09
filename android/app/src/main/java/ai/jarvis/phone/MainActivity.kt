package ai.jarvis.phone
import androidx.compose.animation.core.animateFloat
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.SideEffect

import android.os.Bundle
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_STRONG
import androidx.biometric.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import androidx.biometric.BiometricPrompt
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.slideOutVertically
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.layout.boundsInParent
import androidx.compose.ui.layout.onGloballyPositioned
import kotlinx.coroutines.launch
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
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
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.suspendCancellableCoroutine
import java.security.Signature
import kotlin.coroutines.resume

class MainActivity : FragmentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (savedInstanceState == null) WidgetNav.take(this, intent)
        // alerts while the app is closed, the long-press shortcuts (weather, grocery add, briefing), the back-tap watch
        // (Gestures.kt, if on) and arrivals at saved places (Places.kt): system calls, so off the main thread and out of the first frame's way. Reminders.arm: the home
        // proximity alert, which Android drops on a restart
        Jarvis.scope.launch(kotlinx.coroutines.Dispatchers.IO) { AlertWatch.schedule(applicationContext); QuickActions.publish(applicationContext); Reminders.arm(applicationContext); TimerRing.arm(applicationContext, Timers.all(applicationContext)); GestureService.sync(applicationContext); PlaceWatch.sync(applicationContext) }
        enableEdgeToEdge()
        setContent {
            val state = remember { app.also { it.authorize = auth } }
            val owner = LocalLifecycleOwner.current
            DisposableEffect(owner) {
                val obs = LifecycleEventObserver { _, e -> if (e == Lifecycle.Event.ON_STOP) state.onBackground() else if (e == Lifecycle.Event.ON_START) state.onForeground() }
                owner.lifecycle.addObserver(obs)
                onDispose { owner.lifecycle.removeObserver(obs) }
            }
            // any network coming up (Wi-Fi, mobile data, the Tailscale tunnel itself) is a reason to try the PC again now
            DisposableEffect(Unit) {
                val cm = getSystemService(android.net.ConnectivityManager::class.java)
                val cb = object : android.net.ConnectivityManager.NetworkCallback() {
                    override fun onAvailable(network: android.net.Network) = state.onNetwork()
                }
                val req = android.net.NetworkRequest.Builder().addCapability(android.net.NetworkCapabilities.NET_CAPABILITY_INTERNET)
                    .removeCapability(android.net.NetworkCapabilities.NET_CAPABILITY_NOT_VPN).build()
                cm.registerNetworkCallback(req, cb)
                onDispose { runCatching { cm.unregisterNetworkCallback(cb) } }
            }
            JarvisTheme(state) {
                val field = remember { Field() }
                LaunchedEffect(state.phase) { if (state.phase == Phase.Ready) field.open() }
                Backdrop(field) {
                    // unlocking zooms through: the lock screen grows and fades as the app settles in from slightly small;
                    // locking runs the other way. Springs, so an interrupted change never snaps.
                    AnimatedContent(state.phase, transitionSpec = {
                        val forward = targetState == Phase.Ready
                        (fadeIn(tween(380, delayMillis = 60)) + scaleIn(spring(0.86f, Spring.StiffnessLow), initialScale = if (forward) 0.92f else 1.06f)) togetherWith
                            (fadeOut(tween(240)) + scaleOut(spring(1f, Spring.StiffnessLow), targetScale = if (forward) 1.10f else 0.94f))
                    }, label = "phase") { ph ->
                        when (ph) {
                            Phase.Pair -> PairScreen(state, ::authorize)
                            Phase.Locked -> LockScreen(state, ::authorize)
                            Phase.Paused -> PausedScreen(state)
                            Phase.Ready -> Shell(state)
                        }
                    }
                }
            }
        }
    }

    // a widget tap while the app is already open (singleTask): go where it asked
    override fun onNewIntent(intent: android.content.Intent) {
        super.onNewIntent(intent)
        WidgetNav.take(this, intent)
    }

    // the fingerprint or PIN prompt (Jarvis.kt); whichever Jarvis screen is in front owns it
    // The prompt is what a cold start is waiting for, so its showing is the "fully drawn" mark ("Fully drawn" in logcat, and
    // what `adb shell am start -W` and startup profiling measure against). Only the first call counts.
    private suspend fun authorize(sig: Signature, title: String): Signature? { reportFullyDrawn(); return fingerprint(sig, title) }
    private val auth: Authorize = { sig, title -> authorize(sig, title) }
    private val app by lazy { Jarvis.state(applicationContext) }

    override fun onResume() { super.onResume(); app.authorize = auth; Flip.hold(this, "app") }
    override fun onPause() { Flip.release("app"); super.onPause() }

    override fun onDestroy() {
        if (app.authorize === auth) app.authorize = null
        // leaving the app (Back, or swiped away) locks it, as before; the hands-free line then asks for a fingerprint first
        if (isFinishing) app.lock()
        super.onDestroy()
    }
}

enum class Tab(val title: String) { Home("Home"), Chat("Chat"), Do("Ops"), You("You") }

// a Notice from the PC, dressed for the notification centre: its card's glyph and tone
/** A notification Jarvis sent (Bell.kt), as a row in the bell: tap opens where it pointed, with snooze and mute. */
private fun noteOf(s: Sent): Note {
    val (g, c) = when (s.source) {
        BellSource.Weather -> G.Cloud to Sun; BellSource.Nws -> G.Alert to Warn; BellSource.Nudge -> G.Spark to Color(0xFF4FE0FF)
        BellSource.Reminder -> G.Clock to Good; BellSource.Place -> G.Pin to Color(0xFF7C9CFF)
    }
    return Note("b" + s.id, c, g, s.title, s.text, ago(s.shownAt).let { if (it == "now") "now" else "$it ago" }, s.open?.let { "bell:$it" },
        snooze = true, mute = s.muteLabel.ifBlank { null }?.takeIf { s.mute != null })
}

private fun noteOf(n: Notice): Note {
    val (g, c) = when (n.key) { "weather" -> G.Cloud to Sun; "pc" -> G.Cpu to Color(0xFF4FE0FF); "news" -> G.News to Color(0xFF7C9CFF); "alerts" -> G.Alert to Warn; "lists" -> G.List to Good; else -> G.Spark to Muted }
    return Note("n${n.at}${n.key}", c, g, n.title, n.detail, ago(n.at).let { if (it == "now") "now" else "$it ago" }, n.key)
}

@OptIn(androidx.compose.animation.ExperimentalSharedTransitionApi::class)
@Composable
fun Shell(state: AppState) {
    var tab by rememberSaveable { mutableStateOf(Tab.Home) }
    var overlay by rememberSaveable { mutableStateOf<String?>(null) }   // the key of the card that is open, e.g. "pc" or "weather@hero"
    var layer by rememberSaveable { mutableStateOf<String?>(null) }     // "drawer" or "nc"
    var sub by remember { mutableStateOf<String?>(null) }               // the bar's second line follows the section in view
    val unread = remember { androidx.compose.runtime.mutableStateMapOf<Tab, Boolean>() }
    val haptic = rememberHaptics()
    val density = LocalDensity.current
    val topInset = with(density) { WindowInsets.statusBars.getTop(this).toDp().value.toInt() }
    val bottomInset = with(density) { WindowInsets.navigationBars.getBottom(this).toDp().value.toInt() }
    val homeList = rememberLazyListState()
    // Back closes the top thing: listening first (so the mic never stays open behind you), then a sheet, a detail, a tab
    BackHandler(state.listening || layer != null || overlay != null || tab != Tab.Home) { when { state.listening -> state.cancelTalking(); layer != null -> layer = null; overlay != null -> overlay = null; tab == Tab.Chat && state.historyOpen -> state.historyOpen = false; tab == Tab.You && state.knowsOpen -> state.knowsOpen = false; else -> tab = Tab.Home } }
    val ask = { q: String -> layer = null; overlay = null; tab = Tab.Chat; state.send(q) }
    // a widget tap: open the screen it named (WidgetNav). Shell only exists once unlocked, so this waits for the fingerprint.
    val navScope = rememberCoroutineScope()
    val navCtx = androidx.compose.ui.platform.LocalContext.current
    val askMic = androidx.activity.compose.rememberLauncherForActivityResult(androidx.activity.result.contract.ActivityResultContracts.RequestPermission()) { ok ->
        if (ok) { tab = Tab.Chat; WidgetNav.handsFree(state, navScope) }
    }
    val talk = {
        val mic = androidx.core.content.ContextCompat.checkSelfPermission(navCtx, android.Manifest.permission.RECORD_AUDIO) == android.content.pm.PackageManager.PERMISSION_GRANTED
        when {
            state.listening -> state.stopTalking()
            !mic -> askMic.launch(android.Manifest.permission.RECORD_AUDIO)
            else -> { layer = null; overlay = null; tab = Tab.Chat; WidgetNav.handsFree(state, navScope) }
        }
    }
    LaunchedEffect(WidgetNav.pending) {
        val place = WidgetNav.pending ?: return@LaunchedEffect
        WidgetNav.pending = null
        GlobeNav.open = false
        RecapNav.open = false
        MusicNav.open = false
        StudioNav.open = false
        layer = null
        val (where, arg) = WidgetNav.split(place)
        when (where) {
            "weather", "alerts" -> { tab = Tab.Home; overlay = where }
            "pc" -> { tab = Tab.Home; overlay = if (state.resident) null else "pc" }
            "news" -> { tab = Tab.Home; WidgetNav.newsSection = arg.ifBlank { null }; overlay = "news" }
            "do" -> { overlay = null; tab = Tab.Do }
            "list", "list+", "receipt" -> { overlay = null; tab = Tab.Do; WidgetNav.listMode = when (where) { "list+" -> "add"; "receipt" -> if (state.resident) "" else "scan"; else -> "" }; WidgetNav.list = arg.ifBlank { null } }
            "routine" -> { overlay = null; tab = Tab.Do; if (!state.resident) WidgetNav.routine = arg.ifBlank { null } }
            "agent" -> { overlay = null; tab = Tab.Do; if (!state.resident) WidgetNav.agent = true }
            "globe" -> { overlay = null; tab = Tab.Do; GlobeNav.open = true }
            "chat" -> { overlay = null; tab = Tab.Chat }
            "briefing" -> { overlay = null; tab = Tab.Home; WidgetNav.briefing = true }
            "stock" -> { overlay = null; tab = Tab.Home; if (!state.resident) { WidgetNav.stock = true; state.loadStock(fresh = true) } }
            "you" -> { overlay = null; tab = Tab.You }
            // a settings panel by its code (SettingsMap): the tour's Show me, app search
            "settings" -> { overlay = null; GlobeNav.open = false; state.knowsOpen = false; tab = Tab.You; SettingsMap.jump = arg.ifBlank { null } }
            "reminders" -> { overlay = null; tab = Tab.Do; WidgetNav.reminders = true }
            "timers" -> { overlay = null; tab = Tab.Do; WidgetNav.timers = true }
            "recap" -> { overlay = null; RecapNav.open = true }
            // the PC's music (MusicScreen): from its notification, the lock screen or Home's Now playing strip
            "music" -> { overlay = null; if (!state.resident) MusicNav.open = true }
            // the music studio (StudioScreen)
            "studio" -> { overlay = null; StudioNav.open = true }
            // from the search sheet (Search.kt): a saved chat at a line, Jarvis knows, or the sheet itself (settings use "settings")
            "history" -> { overlay = null; tab = Tab.Chat; state.historyOpen = true
                val id = arg.substringBeforeLast(':', arg); if (id.isNotBlank()) SearchNav.chat = id to (arg.substringAfterLast(':', "").toIntOrNull() ?: -1) }
            "knows" -> { overlay = null; tab = Tab.You; if (!state.resident) state.openKnows() }
            "search" -> { SearchNav.open = true }
            "voice" -> {
                overlay = null; tab = Tab.Chat
                val mic = androidx.core.content.ContextCompat.checkSelfPermission(navCtx, android.Manifest.permission.RECORD_AUDIO) == android.content.pm.PackageManager.PERMISSION_GRANTED
                if (mic) WidgetNav.handsFree(state, navScope)
            }
        }
    }
    // the field follows Jarvis: his mood and voice drive it, each tool step and each reply pulse from the mark, and a
    // card whose data changed pulses from where it sits
    val field = LocalField.current
    SideEffect { field.mood = state.mood; field.level = { if (state.listening) state.voice.level else state.voice.outLevel() } }
    LaunchedEffect(state.step) { if (state.thinking && state.step.isNotEmpty()) field.pulseCore() }
    var chatSeen by remember { androidx.compose.runtime.mutableIntStateOf(state.chat.size) }
    LaunchedEffect(state.chat.size) {
        if (state.chat.size > chatSeen && state.chat.lastOrNull()?.mine == false) { field.pulseCore(2.4f); if (tab != Tab.Chat) unread[Tab.Chat] = true }
        chatSeen = state.chat.size
    }
    LaunchedEffect(tab) { unread.remove(tab); sub = null }
    // what Jarvis put in the shade (Bell.kt), read again when a check adds one or the bell opens
    val bellVer = Bell.version
    val sent = remember(bellVer, layer) { BellLog.visible(Bell.log(navCtx), System.currentTimeMillis()) }
    val bellSeen = remember(bellVer, layer) { Bell.seen(navCtx) }
    val mutedKinds = remember(bellVer) { Bell.muted(navCtx).toList() }
    LaunchedEffect(layer) { if (layer == "nc") { state.notesSeen = System.currentTimeMillis(); Bell.markSeen(navCtx); state.weather?.alerts?.forEach { a -> (a.event + a.ends).let { if (it !in state.alertsSeen) state.alertsSeen.add(it) } } } }
    LaunchedEffect(Unit) {
        var seen = System.currentTimeMillis()
        snapshotFlow { state.tags.toMap() }.collect { m -> m.forEach { (k, v) -> if (v.second > seen) field.pulse(k) }; seen = System.currentTimeMillis() }
    }
    val scrollLink = remember(field) { object : androidx.compose.ui.input.nestedscroll.NestedScrollConnection {
        override fun onPostScroll(consumed: androidx.compose.ui.geometry.Offset, available: androidx.compose.ui.geometry.Offset, source: androidx.compose.ui.input.nestedscroll.NestedScrollSource): androidx.compose.ui.geometry.Offset { field.scrolled(-consumed.y); return androidx.compose.ui.geometry.Offset.Zero }
    } }
    // what Jarvis is doing, or what just changed, under the bar (the chat shows its own thinking card)
    val now = rememberNow()
    val n = state.notice
    val line: Pair<String, String>? = when {
        tab == Tab.Chat -> null
        state.voice.talking -> "Speaking" to "tap here to stop"
        state.thinking -> "Working" to state.step.ifEmpty { "thinking it over" }
        n != null && now - n.at < 4500 -> n.title to n.detail
        else -> null
    }
    // the PC is offline: one amber strip on every tab (the chat too) in place of the notice strip; speaking still wins
    val offBar = state.linked == false && !state.voice.talking
    val stale = state.linked == false
    // the strip pushes the screen down while it shows, so it never covers what is under it
    val strip by androidx.compose.animation.core.animateIntAsState(if (offBar) 62 else if (line != null) 54 else 0, tween(320), label = "strip")
    // content runs from under the bar (status bar + 70) to above the dock (12 + 72 + a 38 dp breath)
    val top = topInset + 70 + strip
    val bottom = bottomInset + 122
    val pick = { t: Tab -> if (t != tab) { haptic(TICK); field.sweep(if (t.ordinal > tab.ordinal) 1 else -1); tab = t } }

    Box(Modifier.fillMaxSize()) {
        androidx.compose.animation.SharedTransitionLayout {
            androidx.compose.runtime.CompositionLocalProvider(LocalShared provides this) {
                AnimatedContent(overlay, transitionSpec = { fadeIn(tween(260)) togetherWith fadeOut(tween(200)) }, label = "expand") { open ->
                    androidx.compose.runtime.CompositionLocalProvider(LocalAnim provides this) {
                        if (open != null) androidx.compose.runtime.CompositionLocalProvider(LocalStale provides stale) { Detail(state, open, onClose = { haptic(TICK); overlay = null }, ask = ask) }
                        else Box(Modifier.fillMaxSize().nestedScroll(scrollLink)) {
                            // tabs slide the way you went, a short distance, so the change reads as direction, not travel
                            AnimatedContent(tab, transitionSpec = {
                                val dir = if (targetState.ordinal > initialState.ordinal) 1 else -1
                                (fadeIn(tween(300, delayMillis = 50)) + slideInHorizontally(spring(Spring.DampingRatioNoBouncy, Spring.StiffnessMediumLow)) { dir * it / 8 }) togetherWith
                                    (fadeOut(tween(280)) + slideOutHorizontally(spring(Spring.DampingRatioNoBouncy, Spring.StiffnessMediumLow)) { -dir * it / 8 })
                            }, label = "tab") { t ->
                                // Home and Ops show the PC's last readings: grey while it is offline (LocalStale, Panel)
                                androidx.compose.runtime.CompositionLocalProvider(LocalStale provides (stale && t != Tab.You && t != Tab.Chat)) { when (t) {
                                    Tab.Home -> HomeScreen(state, homeList, top, bottom, open = { haptic(TAP); overlay = it }, ask = ask, go = { pick(it) }, onSection = { sub = it })
                                    Tab.Chat -> Box(Modifier.imePadding()) {
                                        androidx.compose.animation.Crossfade(state.historyOpen, label = "history") { h -> if (h) HistoryScreen(state, top, bottom) else ChatScreen(state, top, bottomInset + 102) }
                                    }
                                    Tab.Do -> DoScreen(state, top, bottom, ask)
                                    Tab.You -> Box(Modifier.imePadding()) {
                                        androidx.compose.animation.Crossfade(state.knowsOpen, label = "knows") { k -> if (k) KnowsScreen(state, top, bottom) else SettingsScreen(state, top, bottom) }
                                    }
                                } }
                            }
                            AppBar(state, sub, badge = state.notes.count { it.at > state.notesSeen } + sent.count { it.shownAt > bellSeen } + (state.weather?.alerts?.count { (it.event + it.ends) !in state.alertsSeen } ?: 0),
                                onMenu = { haptic(TAP); layer = "drawer" }, onBell = { haptic(TAP); layer = "nc" }, onLink = { haptic(TAP); layer = "link" }, modifier = Modifier.align(Alignment.TopCenter),
                                onSearch = { haptic(TAP); SearchNav.open = true })
                            val key = n?.key?.takeIf { !state.thinking && !state.voice.talking && line != null }
                            OfflineBar(state, offBar, Modifier.align(Alignment.TopCenter).statusBarsPadding().padding(start = 16.dp, end = 16.dp, top = 60.dp), onOpen = { haptic(TAP); layer = "link" })
                            if (!offBar) TopStrip(line, if (state.voice.talking) ({ haptic(TAP); state.hush() }) else key?.let { k -> { haptic(TAP); overlay = k } }, Modifier.align(Alignment.TopCenter).statusBarsPadding().padding(start = 16.dp, end = 16.dp, top = 60.dp))
                            Dock(tab, unread.keys, state.listening, onPick = pick, onMic = talk, modifier = Modifier.align(Alignment.BottomCenter), level = { state.voice.level })
                        }
                    }
                }
            }
        }
        // the trip globe sits over everything: opened from the trip card, or when Jarvis has just planned a drive
        androidx.compose.animation.AnimatedVisibility(GlobeNav.open, enter = fadeIn(tween(350)), exit = fadeOut(tween(250))) {
            TripGlobeScreen(state, onClose = { GlobeNav.open = false })
        }
        // the weekly recap (RecapScreen): from the drawer or the Sunday notification
        androidx.compose.animation.AnimatedVisibility(RecapNav.open, enter = fadeIn(tween(300)), exit = fadeOut(tween(220))) {
            RecapScreen(state, onClose = { RecapNav.open = false })
        }
        // the PC's music (MusicScreen): from the drawer, Home's Now playing strip or the music notification
        androidx.compose.animation.AnimatedVisibility(MusicNav.open, enter = fadeIn(tween(300)), exit = fadeOut(tween(220))) {
            MusicScreen(state, onClose = { MusicNav.open = false })
        }
        // the music studio (StudioScreen): from the drawer; its audio runs only while it shows
        androidx.compose.animation.AnimatedVisibility(StudioNav.open, enter = fadeIn(tween(300)), exit = fadeOut(tween(220))) {
            StudioScreen(state, onClose = { StudioNav.open = false })
        }
        // one search across the app: over the tabs and cards, under the drawer, the share sheet and the voice line
        androidx.compose.animation.AnimatedVisibility(SearchNav.open, enter = fadeIn(tween(220)), exit = fadeOut(tween(180))) {
            SearchScreen(state, onClose = { SearchNav.open = false }, onGo = { place -> SearchNav.open = false; WidgetNav.pending = place })
        }
        Scrim(layer != null) { layer = null }
        val go = { t: Tab -> layer = null; overlay = null; pick(t) }
        val see = { k: String -> layer = null; overlay = k }
        val ver = remember { runCatching { navCtx.packageManager.getPackageInfo(navCtx.packageName, 0).versionName }.getOrNull() ?: "" }
        Drawer(layer == "drawer", state, listOf(
            "Navigate" to listOfNotNull(
                DrawerItem(G.Search, "Search", "FIND", SearchNav.open) { layer = null; SearchNav.open = true },
                DrawerItem(G.Home, "Home", "HOME", tab == Tab.Home && overlay == null) { go(Tab.Home) },
                DrawerItem(G.Chat, "Chat", "CHAT", tab == Tab.Chat && overlay == null && !state.historyOpen) { state.historyOpen = false; go(Tab.Chat) },
                DrawerItem(G.History, "Chat history", "HIST", tab == Tab.Chat && overlay == null && state.historyOpen) { state.historyOpen = true; go(Tab.Chat) },
                DrawerItem(G.Clock, "Your week", "WEEK", RecapNav.open) { layer = null; RecapNav.open = true },
                // the PC's music with lock-screen controls and synced lyrics (MusicScreen), owner only
                if (state.resident) null else DrawerItem(G.Play, "PC music", "MUSC", MusicNav.open) { layer = null; MusicNav.open = true },
                DrawerItem(G.Sliders, "Studio", "STU", StudioNav.open) { layer = null; StudioNav.open = true },
                DrawerItem(G.Ops, "Ops", "OPS", tab == Tab.Do && overlay == null) { go(Tab.Do) },
                // agent mode (Agent.kt): the Ops tab's Agent pane, owner only
                if (state.resident) null else DrawerItem(G.Check, "Agent mode", "AGNT") { go(Tab.Do); WidgetNav.agent = true },
                DrawerItem(G.You, "You", "YOU", tab == Tab.You && overlay == null && !state.knowsOpen) { state.knowsOpen = false; go(Tab.You) },
                // what Jarvis has learned about the owner (KnowsScreen): never on a resident's phone
                if (state.resident) null else DrawerItem(G.Spark, "Jarvis knows", "MEM", tab == Tab.You && overlay == null && state.knowsOpen) { go(Tab.You); state.openKnows() },
            ),
            "Systems" to listOfNotNull(
                DrawerItem(G.Cloud, "Weather", "WX", overlay == "weather") { see("weather") },
                if (state.resident) null else DrawerItem(G.Cpu, "Workshop PC", "PC", overlay == "pc") { see("pc") },
                DrawerItem(G.News, "Headlines", "NEWS", overlay == "news") { see("news") },
                DrawerItem(G.Alert, "Alerts", "ALRT", overlay == "alerts") { see("alerts") },
                DrawerItem(G.Globe, "Trip globe", "TRIP") { layer = null; tab = Tab.Do; GlobeNav.open = true },
            ),
            "Session" to listOf(
                DrawerItem(G.Refresh, "Refresh everything", "SYNC") { layer = null; state.refreshAll() },
                DrawerItem(G.Link, "Connection", "LINK", layer == "link") { layer = "link" },
                DrawerItem(G.Lock, "Lock now", "LOCK") { layer = null; Feel.cue(Cue.Lock); state.lock() },
            ),
        ), foot = (if (ver.isNotEmpty()) "v$ver · living instrument" else "living instrument") to "Private link")
        // the bell: what changed while the app was open and what Jarvis sent to the shade, newest first, then live storm alerts.
        // A storm alert that is live shows once, as its live row, which can mute its kind unless it is severe.
        val active = state.weather?.alerts.orEmpty()
        val sentRows = sent.filterNot { s -> s.source == BellSource.Nws && active.any { it.event == s.title } }
        val notes = (state.notes.map { it.at to noteOf(it) } + sentRows.map { it.shownAt to noteOf(it) }).sortedByDescending { it.first }.map { it.second } +
            active.map { a -> Note("a" + a.event + a.ends, Warn, G.Alert, a.event, a.headline.ifBlank { a.description.take(120) }, a.ends.takeIf { it.isNotBlank() }?.let { "ends ${untilText(it)}" } ?: "", "alerts", dismissible = false,
                mute = "${a.event} alerts".takeIf { !(a.severity.equals("Extreme", true) || a.severity.equals("Severe", true)) && !Bell.isMuted(navCtx, Bell.nwsKey(a.event)) }) }
        val bellId = { nt: Note -> nt.id.removePrefix("b") }
        NotificationCenter(layer == "nc", notes, onOpen = { nt -> nt.key?.let { k -> if (k.startsWith("bell:")) { layer = null; WidgetNav.pending = k.removePrefix("bell:") } else see(if (k == "pc" && state.resident) "weather" else k) } },
            onDismiss = { nt ->
                if (nt.id.startsWith("b")) Bell.dismiss(navCtx, bellId(nt))
                else {
                    val gone = state.notes.filter { noteOf(it).id == nt.id }
                    state.notes.removeAll(gone)
                    if (gone.isNotEmpty()) Undo.offer("Dismissed ${gone.first().title}") { Undo.notesBack(state.notes, gone).let { state.notes.clear(); state.notes.addAll(it) } }
                }
            },
            onClear = {
                // the in-app notes come back with Undo; the bell's saved rows are cleared for good, as before
                val gone = state.notes.toList()
                state.notes.clear(); Bell.clear(navCtx)
                if (gone.isNotEmpty()) Undo.offer(if (gone.size == 1) "Cleared 1 note" else "Cleared ${gone.size} notes") { Undo.notesBack(state.notes, gone).let { state.notes.clear(); state.notes.addAll(it) } }
            }, onClose = { layer = null }, modifier = Modifier.align(Alignment.TopCenter),
            onSnooze = { nt, f -> haptic(TAP); Bell.snooze(navCtx, bellId(nt), f); state.toast("Snoozed until ${WidgetFeed.clock(BellLog.until(f, System.currentTimeMillis()))}") },
            onMute = { nt ->
                haptic(TAP)
                val label = if (nt.id.startsWith("a")) nt.mute?.also { Bell.muteKey(navCtx, Bell.nwsKey(nt.title), it) } else Bell.mute(navCtx, bellId(nt))
                if (label != null) state.toast("Muted: $label. Turn it back on under Muted.")
            },
            muted = mutedKinds, onUnmute = { k -> haptic(TAP); Bell.unmute(navCtx, k) })
        ConnectionSheet(layer == "link", state, onClose = { layer = null }, modifier = Modifier.align(Alignment.TopCenter))
        // something shared from another app (Share.kt): its sheet, over everything but the voice overlay
        ShareSheet(state, toChat = { layer = null; overlay = null; GlobeNav.open = false; tab = Tab.Chat }, toList = { l -> WidgetNav.pending = if (l.isEmpty()) "do" else "list:$l" })
        // what's new after an update (WhatsNew.kt): once, over the app but under the voice line
        WhatsNewTour(state, go = { place -> WidgetNav.pending = place })
        VoiceOverlay(state, onCancel = { haptic(REJECT); state.cancelTalking() }, onSend = { state.stopTalking() })
        // the undo bar (Undo.kt) takes the toast's place while it shows, so the two never stack
        if (Undo.current == null) Toast(state.toast, Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(bottom = 104.dp))
        UndoBar(Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(bottom = 104.dp))
    }
}
