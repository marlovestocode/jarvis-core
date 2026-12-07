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
        enableEdgeToEdge()
        setContent {
            val scope = rememberCoroutineScope()
            val state = remember { AppState(applicationContext, scope).also { it.authorize = ::authorize } }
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

    // the fingerprint or PIN prompt; the Keystore lets the signature be used only after it succeeds
    private suspend fun authorize(sig: Signature, title: String): Signature? = suspendCancellableCoroutine { cont ->
        val prompt = BiometricPrompt(this, ContextCompat.getMainExecutor(this), object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) { if (cont.isActive) cont.resume(result.cryptoObject?.signature) }
            override fun onAuthenticationError(code: Int, msg: CharSequence) { if (cont.isActive) cont.resume(null) }
        })
        val info = BiometricPrompt.PromptInfo.Builder().setTitle(title).setSubtitle("Jarvis on ${android.os.Build.MODEL}")
            .setAllowedAuthenticators(BIOMETRIC_STRONG or DEVICE_CREDENTIAL).setConfirmationRequired(false).build()
        prompt.authenticate(info, BiometricPrompt.CryptoObject(sig))
        cont.invokeOnCancellation { prompt.cancelAuthentication() }
    }
}

enum class Tab(val title: String) { Home("Home"), Chat("Chat"), Do("Do"), You("You") }

@OptIn(androidx.compose.animation.ExperimentalSharedTransitionApi::class)
@Composable
fun Shell(state: AppState) {
    var tab by rememberSaveable { mutableStateOf(Tab.Home) }
    var overlay by rememberSaveable { mutableStateOf<String?>(null) }   // the key of the card that is open, e.g. "pc" or "weather@hero"
    val haptic = rememberHaptics()
    val density = LocalDensity.current
    val topInset = with(density) { WindowInsets.statusBars.getTop(this).toDp().value.toInt() }
    val bottomInset = with(density) { WindowInsets.navigationBars.getBottom(this).toDp().value.toInt() }
    val homeList = rememberLazyListState()
    BackHandler(overlay != null || tab != Tab.Home) { if (overlay != null) overlay = null else tab = Tab.Home }
    val ask = { q: String -> overlay = null; tab = Tab.Chat; state.send(q) }
    // a widget tap: open the screen it named (WidgetNav). Shell only exists once unlocked, so this waits for the fingerprint.
    val navScope = rememberCoroutineScope()
    val navCtx = androidx.compose.ui.platform.LocalContext.current
    LaunchedEffect(WidgetNav.pending) {
        val place = WidgetNav.pending ?: return@LaunchedEffect
        WidgetNav.pending = null
        GlobeNav.open = false
        val (where, arg) = WidgetNav.split(place)
        when (where) {
            "weather", "alerts" -> { tab = Tab.Home; overlay = where }
            "pc" -> { tab = Tab.Home; overlay = if (state.resident) null else "pc" }
            "news" -> { tab = Tab.Home; WidgetNav.newsSection = arg.ifBlank { null }; overlay = "news" }
            "do" -> { overlay = null; tab = Tab.Do }
            "list", "list+", "receipt" -> { overlay = null; tab = Tab.Do; WidgetNav.listMode = when (where) { "list+" -> "add"; "receipt" -> if (state.resident) "" else "scan"; else -> "" }; WidgetNav.list = arg.ifBlank { null } }
            "routine" -> { overlay = null; tab = Tab.Do; if (!state.resident) WidgetNav.routine = arg.ifBlank { null } }
            "globe" -> { overlay = null; tab = Tab.Do; GlobeNav.open = true }
            "chat" -> { overlay = null; tab = Tab.Chat }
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
    LaunchedEffect(state.chat.size) { if (state.chat.lastOrNull()?.mine == false) { field.pulseCore(2.4f); haptic(TICK) } }
    LaunchedEffect(Unit) {
        var seen = System.currentTimeMillis()
        snapshotFlow { state.tags.toMap() }.collect { m -> m.forEach { (k, v) -> if (v.second > seen) field.pulse(k) }; seen = System.currentTimeMillis() }
    }
    val scrollLink = remember(field) { object : androidx.compose.ui.input.nestedscroll.NestedScrollConnection {
        override fun onPostScroll(consumed: androidx.compose.ui.geometry.Offset, available: androidx.compose.ui.geometry.Offset, source: androidx.compose.ui.input.nestedscroll.NestedScrollSource): androidx.compose.ui.geometry.Offset { field.scrolled(-consumed.y); return androidx.compose.ui.geometry.Offset.Zero }
    } }

    androidx.compose.animation.SharedTransitionLayout {
        androidx.compose.runtime.CompositionLocalProvider(LocalShared provides this) {
            AnimatedContent(overlay, transitionSpec = { fadeIn(tween(260)) togetherWith fadeOut(tween(200)) }, label = "expand") { open ->
                androidx.compose.runtime.CompositionLocalProvider(LocalAnim provides this) {
                    if (open != null) Detail(state, open, onClose = { haptic(TICK); overlay = null }, ask = ask)
                    else Box(Modifier.fillMaxSize().nestedScroll(scrollLink)) {
                        // tabs slide the way the pill moves, a short distance, so the change reads as direction, not travel
                        AnimatedContent(tab, transitionSpec = {
                            val dir = if (targetState.ordinal > initialState.ordinal) 1 else -1
                            (fadeIn(tween(240, delayMillis = 40)) + slideInHorizontally(spring(Spring.DampingRatioNoBouncy, Spring.StiffnessMediumLow)) { dir * it / 10 }) togetherWith
                                (fadeOut(tween(140)) + slideOutHorizontally(spring(Spring.DampingRatioNoBouncy, Spring.StiffnessMediumLow)) { -dir * it / 14 })
                        }, label = "tab") { t ->
                            when (t) {
                                Tab.Home -> HomeScreen(state, homeList, topInset + 68, bottomInset + 96, open = { haptic(TAP); overlay = it }, ask = ask)
                                Tab.Chat -> Box(Modifier.imePadding()) { ChatScreen(state, topInset + 68, bottomInset + 86) }
                                Tab.Do -> DoScreen(state, topInset + 68, bottomInset + 96)
                                Tab.You -> SettingsScreen(state, topInset + 68, bottomInset + 96)
                            }
                        }
                        TopBar(state, Modifier.align(Alignment.TopCenter))
                        // cards dissolve before they reach the tab bar and the phone's own nav buttons, instead of running under both
                        if (tab != Tab.Chat) Box(Modifier.align(Alignment.BottomCenter).fillMaxWidth().height((bottomInset + 92).dp)
                            .background(Brush.verticalGradient(0f to Color.Transparent, 0.45f to LocalPalette.current.bg.copy(alpha = 0.82f), 1f to LocalPalette.current.bg.copy(alpha = 0.97f))))
                        StatusStrip(state, tab, onOpen = { k -> haptic(TAP); overlay = k }, modifier = Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(start = 18.dp, end = 18.dp, bottom = 78.dp))
                        TabBar(tab, Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(bottom = 10.dp)) { haptic(TICK); field.sweep(if (it.ordinal > tab.ordinal) 1 else -1); tab = it }
                    }
                }
            }
        }
    }
    // the trip globe sits over everything: opened from the trip card, or when Jarvis has just planned a drive
    androidx.compose.animation.AnimatedVisibility(GlobeNav.open, enter = fadeIn(tween(350)), exit = fadeOut(tween(250))) {
        TripGlobeScreen(state, onClose = { GlobeNav.open = false })
    }
}

@Composable
private fun TopBar(state: AppState, modifier: Modifier) {
    // a solid bar with a short fade below it: messages scroll under the fade, never under the title or the clock
    Column(modifier.fillMaxWidth()) {
    Row(Modifier.fillMaxWidth().background(LocalPalette.current.bg.copy(alpha = 0.88f)).statusBarsPadding().padding(horizontal = 20.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        Orb(36.dp, Modifier.anchor("core"), mood = state.mood, level = { if (state.listening) state.voice.level else state.voice.outLevel() })
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text("JARVIS", style = MaterialTheme.typography.titleMedium.copy(fontFamily = Mono, letterSpacing = 3.sp, fontWeight = FontWeight.Medium))
            Row(verticalAlignment = Alignment.CenterVertically) {
                Dot(if (state.linked == false) Warn else Good, 6.dp)
                Spacer(Modifier.width(6.dp))
                Text(if (state.linked == false) "PC unreachable" else "Linked · private", style = MaterialTheme.typography.labelMedium.copy(fontSize = 11.sp))
            }
        }
        Box(Modifier.tap(kind = CONFIRM) { state.lock() }.size(40.dp).clip(CircleShape).background(Color.White.copy(alpha = 0.06f)), contentAlignment = Alignment.Center) { Icon(Ic.Lock, Muted, 18.dp) }
    }
    Box(Modifier.fillMaxWidth().height(8.dp).background(Brush.verticalGradient(listOf(LocalPalette.current.bg.copy(alpha = 0.88f), LocalPalette.current.bg.copy(alpha = 0f)))))
    }
}

// What Jarvis is doing, or what just changed, in plain words. It shows while he works, listens or speaks, and for a
// few seconds after something updates; otherwise it stays out of the way.
@Composable
private fun StatusStrip(state: AppState, tab: Tab, onOpen: (String) -> Unit, modifier: Modifier) {
    val p = LocalPalette.current
    val now = rememberNow()
    val n = state.notice
    val line: Pair<String, String>? = when {
        state.listening -> "Listening" to "let go to send"
        state.voice.talking -> "Speaking" to "tap Stop on the reply to end"
        state.thinking -> "Working" to state.step.ifEmpty { "thinking it over" }
        n != null && now - n.at < 4500 -> n.title to n.detail
        else -> null
    }
    // the chat shows its own thinking card; the strip would say it twice
    val show = line != null && !(tab == Tab.Chat && (state.thinking || state.listening))
    androidx.compose.animation.AnimatedVisibility(show, modifier, enter = fadeIn(tween(220)) + androidx.compose.animation.slideInVertically(spring(0.85f, Spring.StiffnessMediumLow)) { it / 2 },
        exit = fadeOut(tween(200)) + androidx.compose.animation.slideOutVertically(tween(200)) { it / 2 }) {
        var last by remember { mutableStateOf(line ?: ("" to "")) }
        if (line != null) last = line
        // a "what changed" line opens that card; while Jarvis works it is just a readout
        val key = n?.key?.takeIf { !state.thinking && !state.listening && !state.voice.talking }
        Row(Modifier.then(if (key != null) Modifier.tap(kind = null, scale = 0.97f) { onOpen(key) } else Modifier).fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(p.bar).border(0.8.dp, p.accent.copy(alpha = 0.4f), RoundedCornerShape(18.dp)).padding(horizontal = 14.dp, vertical = 11.dp),
            verticalAlignment = Alignment.CenterVertically) {
            val pulse by androidx.compose.animation.core.rememberInfiniteTransition(label = "dot").animateFloat(0.4f, 1f, androidx.compose.animation.core.infiniteRepeatable(tween(700), androidx.compose.animation.core.RepeatMode.Reverse), label = "a")
            Box(Modifier.size(7.dp).clip(CircleShape).background(p.accentSoft.copy(alpha = if (state.thinking || state.listening || state.voice.talking) pulse else 1f)))
            Spacer(Modifier.width(10.dp))
            AnimatedContent(last, transitionSpec = { (fadeIn(tween(200)) + androidx.compose.animation.slideInVertically { it / 2 }) togetherWith (fadeOut(tween(150)) + androidx.compose.animation.slideOutVertically { -it / 2 }) }, label = "status") { (title, detail) ->
                Text(androidx.compose.ui.text.buildAnnotatedString {
                    pushStyle(androidx.compose.ui.text.SpanStyle(color = Ink, fontWeight = FontWeight.SemiBold)); append(title); pop()
                    if (detail.isNotEmpty()) { append("  ·  "); append(detail) }
                }, style = MaterialTheme.typography.labelMedium.copy(color = p.accentSoft, fontSize = 12.5.sp), maxLines = 1, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis)
            }
        }
    }
}

// One lit pill that glides to the picked tab (it used to jump), stretching a little on the way like a liquid.
@Composable
private fun TabBar(tab: Tab, modifier: Modifier, onPick: (Tab) -> Unit) {
    val p = LocalPalette.current
    val spots = remember { androidx.compose.runtime.mutableStateMapOf<Tab, androidx.compose.ui.geometry.Rect>() }
    val target = spots[tab]
    val edgeL = remember { androidx.compose.animation.core.Animatable(0f) }
    val edgeR = remember { androidx.compose.animation.core.Animatable(0f) }
    var placed by remember { mutableStateOf(false) }
    androidx.compose.runtime.LaunchedEffect(target) {
        val to = target ?: return@LaunchedEffect
        if (!placed) { edgeL.snapTo(to.left); edgeR.snapTo(to.right); placed = true; return@LaunchedEffect }
        // the leading edge is quick and the trailing edge follows, so the pill stretches toward where it is going
        val fast = spring<Float>(0.8f, Spring.StiffnessMedium)
        val slow = spring<Float>(0.85f, Spring.StiffnessMediumLow)
        val goingRight = to.left > edgeL.value
        kotlinx.coroutines.coroutineScope {
            launch { edgeL.animateTo(to.left, if (goingRight) slow else fast) }
            launch { edgeR.animateTo(to.right, if (goingRight) fast else slow) }
        }
    }
    // drawBehind comes after the padding so it draws in the same space the tabs report their bounds in (it used to sit 5 dp off)
    Row(modifier.clip(RoundedCornerShape(30.dp)).background(LocalPalette.current.bar).border(0.6.dp, if (LocalPalette.current.disc) DiscGold.copy(alpha = 0.28f) else Hairline, RoundedCornerShape(30.dp)).padding(5.dp)
        .drawBehind {
            val l = edgeL.value; val r = edgeR.value
            if (target != null && r > l) drawRoundRect(p.accent.copy(alpha = 0.24f), androidx.compose.ui.geometry.Offset(l, target.top), androidx.compose.ui.geometry.Size(r - l, target.height),
                androidx.compose.ui.geometry.CornerRadius(target.height / 2))
        }, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        for (t in Tab.entries) {
            val on = t == tab
            val ink by androidx.compose.animation.animateColorAsState(if (on) Color.White else Muted, tween(220), label = "tabInk")
            Box(Modifier.onGloballyPositioned { spots[t] = it.boundsInParent() }.tap(kind = null, scale = 0.92f) { if (!on) onPick(t) }.clip(RoundedCornerShape(26.dp)).padding(horizontal = 18.dp, vertical = 11.dp)) {
                Text(t.title, style = MaterialTheme.typography.titleMedium.copy(fontSize = 14.sp, color = ink, fontWeight = if (on) FontWeight.SemiBold else FontWeight.Medium))
            }
        }
    }
}

