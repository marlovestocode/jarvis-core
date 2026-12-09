package ai.jarvis.phone

import ai.jarvis.phone.QuickVoiceActivity.Stage as S
import android.app.KeyguardManager
import android.app.PendingIntent
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.Bundle
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.view.Gravity
import android.view.WindowManager
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlin.math.PI
import kotlin.math.exp
import kotlin.math.sin

/**
 * Hands-free (owner's choice, 2026-12-08: quick summon with follow-ups). The side key (with Jarvis as the phone's digital
 * assistant app), the quick-settings tile or the "Listen" shortcut opens no app screen: only a thin line of light along the
 * bottom of whatever is showing, which you can keep using. The line moves with your voice, sweeps while Jarvis thinks and
 * moves with his. It sends when you pause, shows the answer in a small caption (read aloud unless the phone is on silent),
 * then stays faintly lit a few seconds for a follow-up. Nothing said: nothing is sent and the line just goes.
 * The mic is only ever open while the line is showing; there is no always-on listening.
 */
class QuickVoiceActivity : FragmentActivity() {
    /** Screen: the screen was read (ScreenRead.kt) and the line offers what to do with it. Asking: a question about it, by voice. */
    enum class Stage { Opening, Unlocking, Listening, FollowUp, Thinking, Speaking, Shown, Screen, Asking, Closing }

    companion object {
        /** The summon's id when the assistant session is reading the screen for this line (ScreenRead.kt). */
        const val SCREEN = "screen"
    }

    private val state by lazy { Jarvis.state(applicationContext) }
    private val auth: Authorize = { sig, title -> fingerprint(sig, title) }
    private var stage by mutableStateOf(Stage.Opening)
    private var problem by mutableStateOf<String?>(null)
    private var session: Job? = null
    private var closing = false
    private var focus: AudioFocusRequest? = null
    // screen reading: what was on screen (memory only, dropped on close), whether Jarvis has answered about it, and Ask's words
    private var screenId = -1L
    private var screen by mutableStateOf<Screen?>(null)
    private var answered by mutableStateOf(false)
    private var copied by mutableStateOf(false)
    private var asked by mutableStateOf("")
    private var askLevel = 0f
    private var canAsk = false
    private var rec: SpeechRecognizer? = null
    private var idleJob: Job? = null
    private var afterMic: () -> Unit = ::begin
    // face down (Gestures.kt): the line goes, mid-question or mid-answer
    private val faceDown: () -> Unit = { close() }

    private val askMic = registerForActivityResult(ActivityResultContracts.RequestPermission()) { ok ->
        if (ok) afterMic() else fail("Jarvis needs the microphone for this. You can allow it in the app's settings.")
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // a strip along the bottom, not a screen: touches above it go to the app underneath
        window.setLayout(WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.WRAP_CONTENT)
        window.setGravity(Gravity.BOTTOM)
        window.addFlags(WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL)
        window.setDimAmount(0f)
        setShowWhenLocked(true)
        screenId = intent.getLongExtra(SCREEN, -1L)
        // Ask uses the phone's own on-device speech-to-text, because the question has to travel with the screen's text
        canAsk = Build.VERSION.SDK_INT >= 31 && SpeechRecognizer.isOnDeviceRecognitionAvailable(this)
        Flip.onFaceDown.add(faceDown); Flip.hold(this, "quick")
        onBackPressedDispatcher.addCallback(this, object : androidx.activity.OnBackPressedCallback(true) { override fun handleOnBackPressed() = close() })
        setContent {
            JarvisTheme(state) {
                QuickLine(state, stage, problem, screen, answered, copied, asked, canAsk, { askLevel },
                    onAsk = ::askScreen, onCopy = ::copyReply, onOpen = ::openChat, onTapLine = ::tapLine, onClose = ::close)
            }
        }
        // from the lock screen, the phone is unlocked first; Jarvis's own fingerprint check comes after
        val km = getSystemService(KeyguardManager::class.java)
        if (km.isKeyguardLocked) km.requestDismissKeyguard(this, object : KeyguardManager.KeyguardDismissCallback() {
            override fun onDismissSucceeded() = start()
            override fun onDismissCancelled() = finishNow()
            override fun onDismissError() = finishNow()
        }) else start()
    }

    override fun onResume() { super.onResume(); state.authorize = auth }

    // the side key or the tile again while the line is up: send now if listening, otherwise put it away
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (state.listening) state.stopTalking() else close()
    }

    // gone from view (screen off, another app opened over it): the mic closes and nothing more is said
    override fun onStop() {
        super.onStop()
        // (not while the fingerprint or PIN screen is up for the unlock: that covers it on purpose)
        if (session != null && stage != Stage.Unlocking && !isChangingConfigurations) close()
    }

    override fun onDestroy() {
        if (state.authorize === auth) state.authorize = null
        Flip.onFaceDown.remove(faceDown); Flip.release("quick")
        releaseFocus()
        super.onDestroy()
    }

    private fun start() = if (screenId >= 0) beginScreen() else withMic(::begin)

    private fun withMic(then: () -> Unit) {
        val mic = ContextCompat.checkSelfPermission(this, android.Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
        if (mic) then() else { afterMic = then; askMic.launch(android.Manifest.permission.RECORD_AUDIO) }
    }

    /** Paired and unlocked, asking for the fingerprint if needed; false (with the reason shown) when not. */
    private suspend fun ready(): Boolean {
        state.checkIdle()
        when (state.phase) {
            Phase.Pair -> { fail("Open Jarvis to pair this phone first."); return false }
            Phase.Paused -> { fail(state.error ?: "Jarvis is paused on your PC."); return false }
            Phase.Locked -> {
                stage = Stage.Unlocking
                state.unlock(auth)
                if (state.phase != Phase.Ready) { fail(state.error ?: "Jarvis is still locked."); return false }
            }
            Phase.Ready -> {}
        }
        return true
    }

    /**
     * Summoned as the assistant over an app: wait for what the session read off the screen, then offer what to do with it.
     * Nothing readable (the lock screen, an app that blocks it, or reading turned off): the line just listens, as before.
     */
    private fun beginScreen() {
        if (session != null) return
        session = lifecycleScope.launch {
            if (!ready()) return@launch
            val s = ScreenGrab.await(screenId)
            if (s == null || s.empty) { screenId = -1; session = null; withMic(::begin); return@launch }
            screen = s
            stage = Stage.Screen
            idle()
        }
    }

    private fun askScreen(kind: ScreenAsk) {
        if (screen == null || state.thinking || stage == Stage.Asking) return
        idleJob?.cancel()
        copied = false
        if (kind == ScreenAsk.Ask) withMic(::listenOnDevice) else sendScreen(kind, "")
    }

    private fun sendScreen(kind: ScreenAsk, question: String) {
        val s = screen ?: return
        lifecycleScope.launch {
            stage = Stage.Thinking
            // a drafted reply is for reading and pasting, not for hearing
            val turn = state.askScreen(s, kind, question, speak = { !closing && kind != ScreenAsk.Reply && aloud() })
            if (turn == null) { stage = Stage.Screen; idle(); return@launch }
            turn.join()
            if (closing) return@launch
            answered = true
            if (state.voice.talking || state.speakingId != null) { stage = Stage.Speaking; state.awaitSpeech() }
            if (!closing) { stage = Stage.Screen; idle() }
        }
    }

    /** Ask: the question is heard on the phone (it has to go with the screen's text), then sent like the other picks. */
    private fun listenOnDevice() {
        if (Build.VERSION.SDK_INT < 31 || closing) return
        rec?.destroy()
        asked = ""; askLevel = 0f
        stage = Stage.Asking
        Feel.cue(Cue.Listen)
        rec = SpeechRecognizer.createOnDeviceSpeechRecognizer(this).apply {
            setRecognitionListener(object : RecognitionListener {
                override fun onReadyForSpeech(params: Bundle?) {}
                override fun onBeginningOfSpeech() {}
                override fun onRmsChanged(rmsdB: Float) { askLevel = ((rmsdB + 2f) / 12f).coerceIn(0f, 1f) }
                override fun onBufferReceived(buffer: ByteArray?) {}
                override fun onEndOfSpeech() { askLevel = 0f }
                override fun onPartialResults(partialResults: Bundle?) { heard(partialResults)?.let { asked = it } }
                override fun onEvent(eventType: Int, params: Bundle?) {}
                override fun onResults(results: Bundle?) {
                    val q = heard(results) ?: asked
                    stopAsking()
                    if (q.isBlank()) { stage = Stage.Screen; idle() } else { asked = q; sendScreen(ScreenAsk.Ask, q) }
                }
                override fun onError(error: Int) { stopAsking(); stage = Stage.Screen; idle() }
            })
            startListening(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true))
        }
    }
    private fun heard(b: Bundle?) = b?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.takeIf { it.isNotBlank() }
    private fun stopAsking() { rec?.destroy(); rec = null; askLevel = 0f }

    private fun copyReply() {
        val text = state.lastReply.ifBlank { return }
        getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("Jarvis", text))
        copied = true
        Feel.cue(Cue.Check)
        idle()
    }

    /** The screen line goes by itself after a minute with nothing picked. */
    private fun idle() {
        idleJob?.cancel()
        idleJob = lifecycleScope.launch { delay(60_000); close() }
    }

    private fun begin() {
        if (session != null) return
        session = lifecycleScope.launch {
            if (!ready()) return@launch
            duck()
            var follow = false
            while (!closing) {
                stage = if (follow) Stage.FollowUp else Stage.Listening
                val turn = state.startTalking(quick = true, speak = { !closing && !Gestures.muted && aloud() }) ?: break   // plays the listen cue
                // a follow-up gets a shorter wait: the line stays lit about 5 s, then goes
                val call = WidgetNav.listenUntilDone(state, Endpoint(waitMs = if (follow) 5000 else 6000))
                if (call == Endpoint.Call.Drop) { state.cancelTalking(); turn.join(); break }
                state.stopTalking()
                stage = Stage.Thinking
                turn.join()
                if (state.lastHeard.isBlank() && state.lastReply.isBlank()) break   // Whisper heard nothing: no turn, no caption
                if (state.voice.talking || state.speakingId != null) {
                    stage = Stage.Speaking
                    state.awaitSpeech()
                } else {
                    // on silent: the answer is read, not heard. The reply cue's haptics say it is there; it stays long enough to read.
                    stage = Stage.Shown
                    delay((1800L + 45L * state.lastReply.length).coerceAtMost(9000L))
                }
                if (!state.followUp) { delay(2500); break }
                follow = true
                delay(250)   // his voice has fully stopped before the mic opens again
            }
            close()
        }
    }

    private fun aloud(): Boolean = speakAloud(this, state)

    // music or a video underneath goes quieter while the line is up, and comes back after
    private fun duck() {
        val am = getSystemService(AudioManager::class.java)
        focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
            .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
            .build().also { am.requestAudioFocus(it) }
    }
    private fun releaseFocus() { focus?.let { getSystemService(AudioManager::class.java).abandonAudioFocusRequest(it) }; focus = null }

    private fun tapLine() { if (stage == Stage.Asking) rec?.stopListening() else if (state.listening) state.stopTalking() else if (stage == Stage.Speaking) state.hush() }

    private fun fail(why: String) {
        problem = why
        lifecycleScope.launch { delay(3500); close() }
    }

    /** Opens the chat in the app, where this conversation already is. */
    private fun openChat() {
        startActivity(Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            .putExtra(WidgetNav.OPEN, "chat").putExtra(WidgetNav.TOKEN, WidgetNav.token(this)))
        close()
    }

    private fun close() {
        if (closing) return
        closing = true
        if (state.listening) state.cancelTalking()
        stopAsking()
        idleJob?.cancel()
        screen = null   // what was read off the screen goes with the line
        state.hush()
        releaseFocus()
        state.onBackground()   // the idle clock starts now, as when the app goes to the background
        stage = Stage.Closing
        lifecycleScope.launch { delay(320); finishNow() }
    }

    private fun finishNow() {
        if (!isFinishing) finish()
        @Suppress("DEPRECATION") overridePendingTransition(0, android.R.anim.fade_out)
    }
}

/** Spoken unless the phone is on silent or vibrate with nothing private to play through (headphones, earbuds, the car). Hands-free and the live camera. */
fun speakAloud(ctx: android.content.Context, state: AppState): Boolean {
    if (!state.quietOnSilent) return true
    val am = ctx.getSystemService(AudioManager::class.java)
    val private = setOf(AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_WIRED_HEADPHONES, AudioDeviceInfo.TYPE_BLUETOOTH_A2DP,
        AudioDeviceInfo.TYPE_BLUETOOTH_SCO, AudioDeviceInfo.TYPE_USB_HEADSET, AudioDeviceInfo.TYPE_BLE_HEADSET)
    return am.ringerMode == AudioManager.RINGER_MODE_NORMAL || am.getDevices(AudioManager.GET_DEVICES_OUTPUTS).any { it.type in private }
}

/** The line and its caption. */
@Composable
private fun QuickLine(
    state: AppState, stage: QuickVoiceActivity.Stage, problem: String?,
    screen: Screen?, answered: Boolean, copied: Boolean, asked: String, canAsk: Boolean, askLevel: () -> Float,
    onAsk: (ScreenAsk) -> Unit, onCopy: () -> Unit, onOpen: () -> Unit, onTapLine: () -> Unit, onClose: () -> Unit,
) {
    val p = LocalPalette.current
    val shown = stage != S.Closing
    val from = screen?.app?.takeIf { it.isNotBlank() }
    // what the caption says: the problem, else his answer, else your words while he thinks, else what is happening
    val label = when {
        problem != null -> "JARVIS"
        stage == S.Unlocking -> "LOCKED"
        stage == S.Thinking -> state.step.ifEmpty { "Thinking" }.uppercase()
        stage == S.FollowUp -> "STILL LISTENING"
        stage == S.Listening || stage == S.Opening -> "LISTENING"
        stage == S.Asking -> "ASK ABOUT THE SCREEN"
        stage == S.Screen && !answered -> if (from != null) "ON SCREEN · ${from.uppercase()}" else "ON SCREEN"
        else -> "JARVIS"
    }
    val body = problem ?: when (stage) {
        S.Unlocking -> "Touch the sensor to unlock Jarvis."
        S.Thinking -> state.lastHeard.ifBlank { "…" }
        S.Speaking, S.Shown, S.FollowUp -> state.lastReply
        S.Asking -> asked.ifBlank { "Listening…" }
        S.Screen -> if (answered) state.lastReply else screenNote(screen)
        else -> ""
    }
    val heardStyle = (stage == S.Thinking || stage == S.Asking) && problem == null
    val picks = stage == S.Screen && problem == null && screen != null
    Column(Modifier.fillMaxWidth()) {
        AnimatedVisibility(shown && (body.isNotBlank() || stage == S.Thinking), enter = fadeIn(tween(260)) + slideInVertically(tween(320)) { it / 3 }, exit = fadeOut(tween(240))) {
            Row(Modifier.padding(horizontal = 14.dp).fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(p.s2.copy(alpha = 0.94f))
                .border(1.dp, p.line2, RoundedCornerShape(18.dp)).tap(scale = 0.98f, onClick = onOpen)
                .semantics { liveRegion = LiveRegionMode.Polite; contentDescription = "$label. $body. Tap to open the chat." }
                .padding(start = 14.dp, top = 10.dp, bottom = 12.dp, end = 4.dp)) {
                Column(Modifier.weight(1f)) {
                    Text(label, style = monoStyle(10.5f, p.accent, track = 0.18f), maxLines = 1)
                    if (body.isNotBlank()) Text(body, Modifier.padding(top = 3.dp), maxLines = if (screen != null) 10 else 4, overflow = TextOverflow.Ellipsis,
                        style = TextStyle(fontSize = 15.sp, lineHeight = 21.sp, color = if (heardStyle) p.mut else p.ink, fontStyle = if (heardStyle) FontStyle.Italic else FontStyle.Normal))
                    // what to do with the screen; after an answer, Copy first (a drafted reply is for pasting)
                    if (picks) Row(Modifier.padding(top = 8.dp).horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        if (answered && state.lastReply.isNotBlank()) PickChip(if (copied) "Copied" else "Copy", strong = true, onClick = onCopy)
                        for (k in ScreenAsk.entries) if (k != ScreenAsk.Ask || canAsk) PickChip(k.chip, strong = !answered && k == ScreenAsk.Summary) { onAsk(k) }
                    }
                }
                Box(Modifier.tap(scale = 0.88f, onClick = onClose).size(48.dp).semantics { contentDescription = "Close"; role = Role.Button }, contentAlignment = Alignment.Center) { Glyph(G.X, p.mut, 14.dp) }
            }
        }
        Spacer(Modifier.height(6.dp))
        Glow(state, stage, askLevel, p.accent, p.accentSoft, Modifier.fillMaxWidth().height(40.dp).tap(scale = 1f, onClick = onTapLine)
            .semantics { contentDescription = if (stage == S.Listening || stage == S.FollowUp || stage == S.Asking) "Listening. Tap to send now." else label; role = Role.Button })
    }
}

/** Before anything is picked: how much was read, and that none of it has gone anywhere. */
private fun screenNote(s: Screen?): String = when {
    s == null -> ""
    s.useShot -> "I can see the screen. Nothing goes to your PC until you pick."
    else -> "I can read about ${s.words} words here. Nothing goes to your PC until you pick."
}

@Composable
private fun PickChip(text: String, strong: Boolean = false, onClick: () -> Unit) {
    val p = LocalPalette.current
    Box(Modifier.tap(scale = 0.94f, onClick = onClick).minimumInteractiveComponentSize(), contentAlignment = Alignment.Center) {
        Text(text, Modifier.clip(RoundedCornerShape(50)).background(if (strong) p.accent.copy(alpha = 0.16f) else Color.Transparent)
            .border(1.dp, if (strong) p.accent.copy(alpha = 0.6f) else p.line2, RoundedCornerShape(50)).padding(horizontal = 12.dp, vertical = 6.dp),
            style = TextStyle(fontSize = 13.5.sp, color = if (strong) p.accent else p.ink), maxLines = 1)
    }
}

/**
 * A line of light that is alive: still and faint while it waits, a wave that rises with your voice, a bright spot sweeping
 * while he thinks, and his own voice moving it while he talks. It fades on the way out.
 */
@Composable
private fun Glow(state: AppState, stage: QuickVoiceActivity.Stage, askLevel: () -> Float, accent: Color, soft: Color, modifier: Modifier) {
    val t by rememberInfiniteTransition(label = "glow").animateFloat(0f, 1f, infiniteRepeatable(tween(2600, easing = LinearEasing)), label = "t")
    var lv by remember { mutableFloatStateOf(0f) }
    var fade by remember { mutableFloatStateOf(0f) }
    LaunchedEffect(Unit) {
        while (true) {
            withFrameNanos { }
            val target = when (stage) { S.Listening, S.FollowUp -> state.voice.level; S.Asking -> askLevel(); S.Speaking -> state.voice.outLevel(); else -> 0f }
            lv += (target - lv) * 0.22f
            fade += ((if (stage == S.Closing) 0f else 1f) - fade) * 0.16f
        }
    }
    Canvas(modifier) {
        val w = size.width
        val y = size.height - 8.dp.toPx()
        val breathe = 0.5f + 0.5f * sin(2f * PI.toFloat() * t)
        val base = fade * when (stage) {
            S.FollowUp, S.Screen -> 0.30f + 0.20f * breathe
            S.Opening, S.Unlocking -> 0.35f + 0.25f * breathe
            S.Thinking -> 0.65f
            else -> 0.85f
        }
        // where the light gathers: the middle, or sweeping side to side while he thinks
        val cx = if (stage == S.Thinking) w * (0.5f + 0.42f * sin(2f * PI.toFloat() * t)) else w / 2f
        val spread = w * (0.22f + 0.55f * lv + if (stage == S.Speaking || stage == S.Shown) 0.18f else 0f)
        // the haze above the line grows with the voice
        val halo = 6.dp.toPx() + 26.dp.toPx() * lv
        drawRect(Brush.verticalGradient(listOf(Color.Transparent, accent.copy(alpha = base * (0.10f + 0.32f * lv))), startY = y - halo, endY = y + 2.dp.toPx()),
            topLeft = Offset(0f, y - halo), size = Size(w, halo + 2.dp.toPx()))
        // the line itself, a wave whose height follows the voice, strongest where the light gathers
        val amp = 9.dp.toPx() * lv
        val path = Path()
        val steps = 64
        for (i in 0..steps) {
            val x = w * i / steps
            val d = (x - cx) / maxOf(spread, 1f)
            val env = exp(-d * d * 2f)
            val yy = y - amp * env * sin(x / w * 18f + t * 2f * PI.toFloat() * 3f)
            if (i == 0) path.moveTo(x, yy) else path.lineTo(x, yy)
        }
        val brush = Brush.horizontalGradient(
            0f to Color.Transparent, 0.5f to soft.copy(alpha = base), 1f to Color.Transparent,
            startX = cx - spread, endX = cx + spread,
        )
        drawPath(path, brush, style = Stroke(width = 2.dp.toPx() + 2.5.dp.toPx() * lv, cap = StrokeCap.Round))
        drawPath(path, Brush.horizontalGradient(0f to Color.Transparent, 0.5f to accent.copy(alpha = base * 0.5f), 1f to Color.Transparent, startX = cx - spread * 1.6f, endX = cx + spread * 1.6f),
            style = Stroke(width = 7.dp.toPx() + 8.dp.toPx() * lv, cap = StrokeCap.Round))
    }
}

/** The quick-settings tile: one tap and the line is up. From the lock screen, the phone is unlocked first. */
class JarvisTileService : TileService() {
    override fun onStartListening() {
        qsTile?.apply { state = Tile.STATE_INACTIVE; label = "Jarvis"; if (Build.VERSION.SDK_INT >= 29) subtitle = "Listen"; updateTile() }
    }

    override fun onClick() {
        if (isLocked) unlockAndRun { open() } else open()
    }

    private fun open() {
        val i = Intent(this, QuickVoiceActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        if (Build.VERSION.SDK_INT >= 34) startActivityAndCollapse(PendingIntent.getActivity(this, 0, i, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
        else @Suppress("DEPRECATION", "StartActivityAndCollapseDeprecated") startActivityAndCollapse(i)
    }
}
