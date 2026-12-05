package ai.jarvis.phone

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
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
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
        enableEdgeToEdge()
        setContent {
            val scope = rememberCoroutineScope()
            val state = remember { AppState(applicationContext, scope) }
            val owner = LocalLifecycleOwner.current
            DisposableEffect(owner) {
                val obs = LifecycleEventObserver { _, e -> if (e == Lifecycle.Event.ON_STOP) state.onBackground() else if (e == Lifecycle.Event.ON_START) state.onForeground() }
                owner.lifecycle.addObserver(obs)
                onDispose { owner.lifecycle.removeObserver(obs) }
            }
            JarvisTheme(state) {
                Backdrop {
                    AnimatedContent(state.phase, transitionSpec = { (fadeIn(tween(420)) + scaleIn(initialScale = 0.96f)) togetherWith (fadeOut(tween(220)) + scaleOut(targetScale = 1.04f)) }, label = "phase") { ph ->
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

enum class Tab(val title: String) { Home("Home"), Chat("Chat"), You("You") }

@Composable
fun Shell(state: AppState) {
    var tab by rememberSaveable { mutableStateOf(Tab.Home) }
    var overlay by rememberSaveable { mutableStateOf<String?>(null) }
    val haptic = rememberHaptics()
    val density = LocalDensity.current
    val topInset = with(density) { WindowInsets.statusBars.getTop(this).toDp().value.toInt() }
    val bottomInset = with(density) { WindowInsets.navigationBars.getBottom(this).toDp().value.toInt() }
    val homeList = rememberLazyListState()
    BackHandler(overlay != null || tab != Tab.Home) { if (overlay != null) overlay = null else tab = Tab.Home }
    val ask = { q: String -> overlay = null; tab = Tab.Chat; state.send(q) }

    Box(Modifier.fillMaxSize()) {
        AnimatedContent(tab, transitionSpec = { (fadeIn(tween(260)) + slideInVertically(spring(Spring.DampingRatioNoBouncy, Spring.StiffnessMediumLow)) { it / 24 }) togetherWith fadeOut(tween(160)) }, label = "tab") { t ->
            when (t) {
                Tab.Home -> HomeScreen(state, homeList, topInset + 68, bottomInset + 96, open = { overlay = it }, ask = ask)
                Tab.Chat -> Box(Modifier.imePadding()) { ChatScreen(state, topInset + 68, bottomInset + 86) }
                Tab.You -> SettingsScreen(state, topInset + 68, bottomInset + 96)
            }
        }
        TopBar(state, Modifier.align(Alignment.TopCenter))
        TabBar(tab, Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(bottom = 10.dp)) { haptic(TICK); tab = it }
        AnimatedVisibility(overlay != null, enter = slideInVertically(spring(Spring.DampingRatioLowBouncy * 1.6f, Spring.StiffnessMediumLow)) { it } + fadeIn(), exit = slideOutVertically(tween(240)) { it } + fadeOut(tween(240))) {
            val kind = overlay
            Detail(state, kind ?: "weather", onClose = { overlay = null }, ask = ask)
        }
    }
}

@Composable
private fun TopBar(state: AppState, modifier: Modifier) {
    Row(modifier.fillMaxWidth().background(Brush.verticalGradient(listOf(Color(0xF205050A), Color(0x0005050A)))).statusBarsPadding().padding(horizontal = 20.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        Orb(36.dp, thinking = state.thinking)
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text("JARVIS", style = MaterialTheme.typography.titleMedium.copy(fontFamily = Mono, letterSpacing = 3.sp, fontWeight = FontWeight.Medium))
            Row(verticalAlignment = Alignment.CenterVertically) {
                Dot(if (state.linked == false) Warn else Good, 6.dp)
                Spacer(Modifier.width(6.dp))
                Text(if (state.linked == false) "PC unreachable" else "Linked · private", style = MaterialTheme.typography.labelMedium.copy(fontSize = 11.sp))
            }
        }
        Box(Modifier.size(40.dp).clip(CircleShape).background(Color.White.copy(alpha = 0.06f)).clickable { state.lock() }, contentAlignment = Alignment.Center) { Icon(Ic.Lock, Muted, 18.dp) }
    }
}

@Composable
private fun TabBar(tab: Tab, modifier: Modifier, onPick: (Tab) -> Unit) {
    val p = LocalPalette.current
    Row(modifier.clip(RoundedCornerShape(30.dp)).background(Color(0xE6121019)).border(0.6.dp, Hairline, RoundedCornerShape(30.dp)).padding(5.dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        for (t in Tab.entries) {
            val on = t == tab
            Box(Modifier.clip(RoundedCornerShape(26.dp)).background(if (on) p.accent.copy(alpha = 0.22f) else Color.Transparent).clickable { onPick(t) }.padding(horizontal = 22.dp, vertical = 11.dp)) {
                Text(t.title, style = MaterialTheme.typography.titleMedium.copy(fontSize = 14.sp, color = if (on) Color.White else Muted, fontWeight = if (on) FontWeight.SemiBold else FontWeight.Medium))
            }
        }
    }
}

// full-screen details: the weather, or one tile's text in full with its source
private val DEEPER = mapOf(
    "weather" to "Give me the detailed forecast for today and tomorrow at home: temperatures, rain chance, wind and anything to plan around.",
    "alerts" to "Explain the active weather alerts for home: what each means, when, and what I should do.",
    "news" to "Brief me on the top stories in more detail, with the source of each.",
    "lists" to "Show me all my lists in full.",
    "pc" to "How is my PC doing right now? Explain the CPU, memory and GPU load and anything unusual.",
)

@Composable
private fun Detail(state: AppState, kind: String, onClose: () -> Unit, ask: (String) -> Unit) {
    Box(Modifier.fillMaxSize().background(LocalPalette.current.bg)) {
        Backdrop {
            Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).statusBarsPadding().navigationBarsPadding().padding(horizontal = 18.dp)) {
                Row(Modifier.fillMaxWidth().padding(vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(40.dp).clip(CircleShape).background(Color.White.copy(alpha = 0.07f)).clickable(onClick = onClose), contentAlignment = Alignment.Center) { Icon(Ic.Back, Ink, 18.dp) }
                    Spacer(Modifier.width(12.dp))
                    Text(if (kind == "weather") "Weather" else TILE_NAMES[kind] ?: kind, style = MaterialTheme.typography.headlineMedium, modifier = Modifier.weight(1f))
                }
                Spacer(Modifier.height(6.dp))
                if (kind == "weather") WeatherScreen(state.weather)
                else {
                    val t = state.tiles[kind]
                    Glass(Modifier.fillMaxWidth(), pad = 20.dp) {
                        if (kind == "pc" && t != null) {
                            val m = meters(t.text)
                            if (m.isNotEmpty()) { Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceEvenly) { m.forEach { (k, v) -> Ring(k, v, 72.dp, if (v > 85) Warn else LocalPalette.current.accent) } }; Spacer(Modifier.height(18.dp)); HudLine(); Spacer(Modifier.height(16.dp)) }
                        }
                        if (t == null) Text("Loading…", style = MaterialTheme.typography.bodyMedium) else Rich(t.text)
                        if (t != null) {
                            Spacer(Modifier.height(16.dp))
                            Text("Updated ${ago(t.at)}${if (ago(t.at) == "now") "" else " ago"}${if (t.source.isNotEmpty()) " · from ${t.source}" else ""}", style = MaterialTheme.typography.labelSmall.copy(letterSpacing = 0.4.sp, color = Faint))
                        }
                    }
                    Spacer(Modifier.height(12.dp))
                    Glass(Modifier.fillMaxWidth(), onClick = { state.refreshTile(kind) }, radius = 18.dp) { Text("Refresh", style = MaterialTheme.typography.titleMedium) }
                }
                Spacer(Modifier.height(12.dp))
                PrimaryButton("Ask Jarvis for more") { ask(DEEPER[kind] ?: "Tell me more.") }
                Spacer(Modifier.height(24.dp))
            }
        }
    }
}
