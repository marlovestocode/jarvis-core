package ai.jarvis.phone

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.slideInVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import java.security.Signature

typealias Authorize = suspend (Signature, String) -> Signature?

@Composable
fun PrimaryButton(text: String, busy: Boolean = false, enabled: Boolean = true, modifier: Modifier = Modifier, onClick: () -> Unit) {
    val p = LocalPalette.current
    Glass(modifier.fillMaxWidth().height(56.dp), onClick = if (enabled && !busy) onClick else null, tint = p.accent, radius = 18.dp, pad = 0.dp) {
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            Text(if (busy) "One moment…" else text, style = MaterialTheme.typography.titleMedium.copy(color = if (enabled) Color.White else Muted))
        }
    }
}

@Composable
fun Field(value: String, onChange: (String) -> Unit, hint: String, style: TextStyle, modifier: Modifier = Modifier, keyboard: KeyboardOptions = KeyboardOptions.Default, onDone: () -> Unit = {}, inner: Modifier = Modifier) {
    val p = LocalPalette.current
    Box(modifier.fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(Color.White.copy(alpha = 0.05f)).border(0.6.dp, if (value.isNotEmpty()) p.accent.copy(alpha = 0.6f) else Hairline, RoundedCornerShape(18.dp)).padding(horizontal = 18.dp, vertical = 16.dp)) {
        if (value.isEmpty()) Text(hint, style = style.copy(color = Faint))
        BasicTextField(value, onChange, singleLine = true, textStyle = style.copy(color = Ink), cursorBrush = SolidColor(p.accent), keyboardOptions = keyboard,
            keyboardActions = androidx.compose.foundation.text.KeyboardActions(onDone = { onDone() }, onGo = { onDone() }), modifier = inner.fillMaxWidth())
    }
}

@Composable
fun PairScreen(state: AppState, authorize: Authorize) {
    val scope = rememberCoroutineScope()
    val haptic = rememberHaptics()
    var host by remember { mutableStateOf(state.host) }
    var code by remember { mutableStateOf("") }
    val go = { scope.launch { state.pair(host, code, authorize); haptic(if (state.error == null) CONFIRM else REJECT) }; Unit }
    Column(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding().imePadding().verticalScroll(rememberScrollState()).padding(horizontal = 24.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Spacer(Modifier.height(48.dp))
        Orb(132.dp)
        Spacer(Modifier.height(28.dp))
        Text("Pair with Jarvis", style = MaterialTheme.typography.headlineMedium)
        Spacer(Modifier.height(8.dp))
        Text("On the PC open Settings → Phone and press New pair code. It lasts five minutes.", style = MaterialTheme.typography.bodyMedium, textAlign = TextAlign.Center)
        Spacer(Modifier.height(32.dp))
        Label("PC", Modifier.fillMaxWidth())
        Spacer(Modifier.height(8.dp))
        Field(host, { host = it }, "your-pc.tailnet.ts.net", MaterialTheme.typography.labelMedium.copy(fontSize = 14.sp), keyboard = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Next))
        Spacer(Modifier.height(18.dp))
        Label("Pair code", Modifier.fillMaxWidth())
        Spacer(Modifier.height(8.dp))
        Field(code, { v -> code = v.uppercase().filter { it.isLetterOrDigit() }.take(8); haptic(TICK) }, "8 characters",
            TextStyle(fontFamily = Mono, fontSize = 26.sp, fontWeight = FontWeight.Medium, letterSpacing = 6.sp),
            keyboard = KeyboardOptions(capitalization = KeyboardCapitalization.Characters, autoCorrectEnabled = false, keyboardType = KeyboardType.Ascii, imeAction = ImeAction.Go), onDone = go)
        Text("${code.length} / 8", Modifier.fillMaxWidth().padding(top = 6.dp), style = MaterialTheme.typography.labelMedium, textAlign = TextAlign.End)
        Spacer(Modifier.height(20.dp))
        ErrorLine(state.error)
        PrimaryButton("Pair this phone", busy = state.working, enabled = code.length == 8 && host.isNotBlank(), onClick = go)
        Spacer(Modifier.height(16.dp))
        Text("Your fingerprint or PIN protects a key that never leaves this phone.", style = MaterialTheme.typography.bodyMedium.copy(fontSize = 12.sp), textAlign = TextAlign.Center)
        Spacer(Modifier.height(32.dp))
    }
}

@Composable
fun ErrorLine(error: String?) {
    AnimatedVisibility(error != null, enter = fadeIn() + slideInVertically { -it / 2 }) {
        Text(error ?: "", Modifier.fillMaxWidth().padding(bottom = 14.dp), style = MaterialTheme.typography.bodyMedium.copy(color = Warn), textAlign = TextAlign.Center)
    }
}

@Composable
fun LockScreen(state: AppState, authorize: Authorize) {
    val scope = rememberCoroutineScope()
    val haptic = rememberHaptics()
    val go = { scope.launch { state.unlock(authorize); if (state.phase == Phase.Ready) haptic(CONFIRM) }; Unit }
    LaunchedEffect(state.unlockNudge) { go() }   // the prompt comes up by itself on opening, and again once a down PC is back
    Column(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding().padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
        Spacer(Modifier.weight(1f))
        Orb(180.dp, mood = if (state.working) Mood.Think else Mood.Idle)
        Spacer(Modifier.height(32.dp))
        Text("J A R V I S", style = MaterialTheme.typography.titleLarge.copy(fontFamily = Mono, fontWeight = FontWeight.Light, letterSpacing = 4.sp))
        Spacer(Modifier.height(8.dp))
        // the lock swings open as the app zooms in on unlock (this screen stays composed while it fades out)
        Row(verticalAlignment = Alignment.CenterVertically) {
            LockMorph(state.phase == Phase.Ready, LocalPalette.current.mut, 16.dp)
            Spacer(Modifier.width(6.dp))
            Text(state.host, style = MaterialTheme.typography.labelMedium)
        }
        Spacer(Modifier.weight(1f))
        ErrorLine(state.error)
        PrimaryButton("Unlock", busy = state.working, onClick = go)
        Spacer(Modifier.height(12.dp))
    }
}

@Composable
fun PausedScreen(state: AppState) {
    Column(Modifier.fillMaxSize().statusBarsPadding().padding(28.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
        Orb(120.dp)
        Spacer(Modifier.height(24.dp))
        Text("Phone access is paused", style = MaterialTheme.typography.titleLarge)
        Spacer(Modifier.height(10.dp))
        Text(state.error ?: "Resume it on the PC (Settings → Phone).", style = MaterialTheme.typography.bodyMedium, textAlign = TextAlign.Center)
        Spacer(Modifier.height(24.dp))
        PrimaryButton("Try again") { state.error = null; state.phase = Phase.Locked }
    }
}
