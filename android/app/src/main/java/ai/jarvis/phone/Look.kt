package ai.jarvis.phone

import ai.jarvis.phone.LookActivity.Stage as S
import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.view.WindowManager
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.core.CameraSelector
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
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
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlin.coroutines.resume

/**
 * Look: talk to Jarvis through the live camera (owner's pick, 2026-12-08: "Jarvis sees what you see").
 *
 * Point the phone and ask out loud: "what's wrong with this?", "how do I fix it?". Nothing streams. When you finish a
 * question, the frame on screen at that moment freezes and goes to the PC with the question (POST /api/photo, the same
 * look as a photo question); the answer shows in a caption, is read aloud unless the phone is on silent, and any places
 * Jarvis points at are drawn over the frozen frame (LookLabels.kt). Then the mic opens once more for a follow-up, which
 * takes a fresh frame. "Live" goes back to the moving view. Both lines and the frame also go into the chat.
 *
 * Your words are heard on the phone (Android's own on-device speech recognizer where the phone has one), so only the
 * text and one JPEG go to the PC. The camera and mic are open only while this screen is in front.
 */
class LookActivity : FragmentActivity() {
    enum class Stage { Opening, Unlocking, Live, Listening, Looking, Answer }

    internal val state by lazy { Jarvis.state(applicationContext) }
    private val auth: Authorize = { sig, title -> fingerprint(sig, title) }

    var stage by mutableStateOf(Stage.Opening); private set
    var problem by mutableStateOf<String?>(null); private set
    /** The frame Jarvis looked at, held still under the answer and its labels. Null: the live view shows. */
    var frozen by mutableStateOf<ImageBitmap?>(null); private set
    var answer by mutableStateOf<LookReply?>(null); private set
    var asked by mutableStateOf(""); private set
    var camOk by mutableStateOf(false); private set
    var micOk by mutableStateOf(false); private set

    internal var preview: PreviewView? = null
    internal var hear: Hear? = null; private set
    private var turn: Job? = null
    private var lastQ: String? = null
    private var lastA: String? = null

    private val askPerms = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        camOk = has(Manifest.permission.CAMERA); micOk = has(Manifest.permission.RECORD_AUDIO)
        if (camOk) gate() else problem = "Jarvis needs the camera for this. You can allow it in the app's settings."
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        setContent { JarvisTheme(state) { LookScreen(this) } }
        camOk = has(Manifest.permission.CAMERA); micOk = has(Manifest.permission.RECORD_AUDIO)
        if (!camOk || !micOk) askPerms.launch(arrayOf(Manifest.permission.CAMERA, Manifest.permission.RECORD_AUDIO)) else gate()
    }

    override fun onResume() { super.onResume(); state.authorize = auth }

    // out of view (screen off, another app): the mic closes, he stops talking, and the idle clock starts as for the app
    override fun onStop() {
        super.onStop()
        if (isChangingConfigurations || stage == Stage.Unlocking || stage == Stage.Opening) return
        turn?.cancel(); turn = null
        hear?.cancel()
        state.hush()
        state.onBackground()
        if (stage == Stage.Listening) stage = if (answer != null) Stage.Answer else Stage.Live
    }

    override fun onRestart() {
        super.onRestart()
        if (stage != Stage.Opening && stage != Stage.Unlocking) gate()
    }

    override fun onDestroy() {
        if (state.authorize === auth) state.authorize = null
        hear?.destroy(); hear = null
        super.onDestroy()
    }

    private fun has(p: String) = ContextCompat.checkSelfPermission(this, p) == PackageManager.PERMISSION_GRANTED

    /** Jarvis's own lock first, as everywhere else; then the camera comes up and the mic opens. */
    private fun gate() {
        lifecycleScope.launch {
            problem = null
            state.checkIdle()
            when (state.phase) {
                Phase.Pair -> { problem = "Open Jarvis to pair this phone first."; return@launch }
                Phase.Paused -> { problem = state.error ?: "Jarvis is paused on your PC."; return@launch }
                Phase.Locked -> {
                    stage = Stage.Unlocking
                    state.unlock(auth)
                    if (state.phase != Phase.Ready) { stage = Stage.Opening; problem = state.error ?: "Jarvis is still locked."; return@launch }
                }
                Phase.Ready -> {}
            }
            state.onForeground()
            val first = stage == Stage.Opening || stage == Stage.Unlocking
            if (first) stage = Stage.Live
            if (first && micOk) { delay(450); ask(null) }   // the camera has come up: point, then talk
        }
    }

    fun close() {
        turn?.cancel()
        hear?.cancel()
        state.hush()
        finish()
    }

    /** Back to the moving view; the answer stays in the caption, the labels go with the frame they were on. */
    fun goLive() { frozen = null }

    /** The big button: ask (listening), send now (while listening), or stop him talking. */
    fun mainButton() {
        when {
            stage == Stage.Listening -> hear?.stop()
            state.voice.talking || state.speakingId != null -> state.hush()
            stage == Stage.Looking || stage == Stage.Unlocking || stage == Stage.Opening -> {}
            !micOk -> ask("What is this?")
            else -> ask(null)
        }
    }

    /** A suggestion tapped: asked as if said. */
    fun askWords(q: String) {
        if (stage == Stage.Looking) return
        turn?.cancel(); turn = null
        hear?.cancel()
        state.hush()
        ask(q)
    }

    /**
     * One question, then follow-ups while you keep talking. typed: words from a suggestion; null: listen first.
     * A follow-up you don't say (the recognizer hears nothing) just leaves the answer up.
     */
    private fun ask(typed: String?) {
        if (turn?.isActive == true || state.thinking) return
        turn = lifecycleScope.launch {
            var words = typed
            while (isActive) {
                state.hush()
                val q = words ?: listen() ?: break
                words = null
                val r = look(q) ?: break
                if (r.failed) break
                if (speakAloud(this@LookActivity, state)) { state.say(r.text, r.id); state.awaitSpeech() }
                if (!micOk || !state.followUp) break
                delay(250)   // his voice has fully stopped before the mic opens again
            }
            if (stage == Stage.Listening) stage = if (answer != null) Stage.Answer else Stage.Live
        }
    }

    private suspend fun listen(): String? {
        val h = hear ?: Hear(this).also { hear = it }
        if (!h.available) { problem = "This phone has no speech recognizer. Tap a question instead."; micOk = false; return null }
        stage = Stage.Listening
        Feel.cue(Cue.Listen)
        val got = h.listen().trim()
        if (got.isEmpty()) return null
        Feel.cue(Cue.Heard)
        return got
    }

    /** Freezes the frame on screen, sends it with the question, and shows what comes back. */
    private suspend fun look(q: String): LookReply? {
        val bmp: Bitmap = preview?.bitmap ?: run { problem = "The camera isn't ready yet."; stage = Stage.Live; return null }
        problem = null
        asked = q
        frozen = bmp.asImageBitmap()
        answer = null
        stage = Stage.Looking
        val (jpeg, thumb) = withContext(Dispatchers.Default) { bitmapJpeg(bmp) to thumbOf(bmp) }
        if (jpeg == null) { problem = "That frame could not be sent."; frozen = null; stage = Stage.Live; return null }
        val r = state.lookAsk(jpeg, thumb, q, LookLabels.prompt(q, lastQ, lastA))
        if (r == null) { frozen = null; stage = Stage.Live; return null }
        answer = r
        stage = Stage.Answer
        if (!r.failed) { lastQ = q; lastA = r.text }
        return r
    }

    private fun thumbOf(bmp: Bitmap, px: Int = 480): ImageBitmap {
        val s = minOf(1f, px.toFloat() / maxOf(bmp.width, bmp.height).coerceAtLeast(1))
        return (if (s < 1f) Bitmap.createScaledBitmap(bmp, (bmp.width * s).toInt().coerceAtLeast(1), (bmp.height * s).toInt().coerceAtLeast(1), true) else bmp).asImageBitmap()
    }

    companion object {
        fun open(ctx: Context) = ctx.startActivity(Intent(ctx, LookActivity::class.java))
    }
}

/**
 * Speech to text on the phone. Prefers the on-device recognizer (Android 12+, when the phone has one), so the audio
 * never leaves the phone; falls back to the phone's default recognizer when the on-device one can't do the language.
 * Ends by itself when you stop talking; a few seconds of nothing gives back "".
 */
internal class Hear(private val ctx: Context) {
    private var onDevice = Build.VERSION.SDK_INT >= 31 && SpeechRecognizer.isOnDeviceRecognitionAvailable(ctx)
    private var sr: SpeechRecognizer? = null
    private val main = Handler(Looper.getMainLooper())
    var partial by mutableStateOf(""); private set
    var level by mutableFloatStateOf(0f); private set
    val available: Boolean get() = onDevice || SpeechRecognizer.isRecognitionAvailable(ctx)

    private sealed interface Got { data class Words(val text: String) : Got; data class Failed(val code: Int) : Got }

    suspend fun listen(): String {
        partial = ""
        val first = once()
        // on-device can't do this language (12, 13) or its service went away (11): the default recognizer, once
        if (first is Got.Failed && onDevice && first.code in setOf(11, 12, 13)) {
            onDevice = false
            sr?.destroy(); sr = null
            return (once() as? Got.Words)?.text.orEmpty()
        }
        return (first as? Got.Words)?.text.orEmpty()
    }

    private fun recognizer(): SpeechRecognizer = sr ?: (
        if (onDevice && Build.VERSION.SDK_INT >= 31) SpeechRecognizer.createOnDeviceSpeechRecognizer(ctx) else SpeechRecognizer.createSpeechRecognizer(ctx)
    ).also { sr = it }

    private suspend fun once(): Got = suspendCancellableCoroutine { cont ->
        val r = recognizer()
        fun done(g: Got) { level = 0f; if (cont.isActive) cont.resume(g) }
        r.setRecognitionListener(object : RecognitionListener {
            override fun onReadyForSpeech(params: Bundle?) {}
            override fun onBeginningOfSpeech() {}
            override fun onRmsChanged(rmsdB: Float) { level = ((rmsdB + 2f) / 12f).coerceIn(0f, 1f) }
            override fun onBufferReceived(buffer: ByteArray?) {}
            override fun onEndOfSpeech() { level = 0f }
            override fun onError(error: Int) = done(if (error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) Got.Words("") else Got.Failed(error))
            override fun onResults(results: Bundle?) = done(Got.Words(results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty().ifEmpty { partial }))
            override fun onPartialResults(partialResults: Bundle?) {
                partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.takeIf { it.isNotBlank() }?.let { partial = it }
            }
            override fun onEvent(eventType: Int, params: Bundle?) {}
        })
        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
            .putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
            .putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
        r.startListening(intent)
        cont.invokeOnCancellation { main.post { runCatching { r.cancel() }; level = 0f } }
    }

    /** Finish now and send what was heard. */
    fun stop() { runCatching { sr?.stopListening() } }
    /** Throw away what is being heard. */
    fun cancel() { runCatching { sr?.cancel() }; level = 0f }
    fun destroy() { runCatching { sr?.destroy() }; sr = null }
}

private val LOOK_SUGGEST = listOf("What is this?", "What's wrong with it?", "How do I fix it?", "Read this to me")

@Composable
private fun LookScreen(look: LookActivity) {
    val p = LocalPalette.current
    val ready = look.stage != S.Opening && look.stage != S.Unlocking
    Box(Modifier.fillMaxSize().background(Color.Black)) {
        if (look.camOk && ready) CameraView { look.preview = it }

        look.frozen?.let { f ->
            Image(f, "The frame Jarvis looked at", Modifier.fillMaxSize(), contentScale = ContentScale.FillBounds)
            val labels = look.answer?.labels.orEmpty()
            if (labels.isNotEmpty()) LabelLayer(labels)
            if (look.stage == S.Looking) Scan()
        }
        if (look.frozen == null && ready) Corners()

        // top: close, the name, and the way back to the moving view
        Row(Modifier.fillMaxWidth().statusBarsPadding().padding(horizontal = 12.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.tap(scale = 0.88f, onClick = look::close).size(48.dp).clip(CircleShape).background(Color.Black.copy(alpha = 0.45f))
                .semantics { contentDescription = "Close the camera" }, contentAlignment = Alignment.Center) { Glyph(G.X, Color.White, 16.dp) }
            Spacer(Modifier.width(12.dp))
            Text("LOOK", style = monoStyle(12f, Color.White.copy(alpha = 0.85f), track = 0.24f))
            Spacer(Modifier.weight(1f))
            AnimatedVisibility(look.frozen != null && look.stage != S.Looking, enter = fadeIn(), exit = fadeOut()) {
                Row(Modifier.tap(scale = 0.94f, onClick = look::goLive).height(40.dp).clip(RoundedCornerShape(20.dp)).background(Color.Black.copy(alpha = 0.55f))
                    .border(1.dp, p.accent.copy(alpha = 0.5f), RoundedCornerShape(20.dp)).padding(horizontal = 14.dp)
                    .semantics { contentDescription = "Back to the live view" }, verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(8.dp).clip(CircleShape).background(Color(0xFFFF5A5A)))
                    Spacer(Modifier.width(8.dp))
                    Text("Live", style = TextStyle(fontSize = 14.sp, color = Color.White))
                }
            }
        }

        // bottom: the caption, suggestions, and the button
        Column(Modifier.align(Alignment.BottomCenter).fillMaxWidth()
            .background(Brush.verticalGradient(0f to Color.Transparent, 0.35f to Color.Black.copy(alpha = 0.55f), 1f to Color.Black.copy(alpha = 0.8f)))
            .navigationBarsPadding().padding(top = 40.dp, bottom = 16.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Caption(look)
            AnimatedVisibility(ready && look.stage != S.Listening && look.stage != S.Looking, enter = fadeIn(), exit = fadeOut()) {
                Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 14.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    for (s in LOOK_SUGGEST) Box(Modifier.tap(scale = 0.95f) { look.askWords(s) }.heightIn(min = 44.dp).clip(RoundedCornerShape(12.dp))
                        .background(Color.Black.copy(alpha = 0.5f)).border(1.dp, Color.White.copy(alpha = 0.22f), RoundedCornerShape(12.dp)).padding(horizontal = 14.dp),
                        contentAlignment = Alignment.Center) { Text(s, style = TextStyle(fontSize = 13.5.sp, color = Color.White), maxLines = 1) }
                }
            }
            MicButton(look)
        }
    }
}

@Composable
private fun Caption(look: LookActivity) {
    val p = LocalPalette.current
    val state = look.state
    val label = when {
        look.problem != null -> "JARVIS"
        look.stage == S.Unlocking -> "LOCKED"
        look.stage == S.Listening -> "LISTENING"
        look.stage == S.Looking -> state.step.ifEmpty { "Looking" }.uppercase()
        else -> "JARVIS"
    }
    val body = look.problem ?: when (look.stage) {
        S.Opening -> ""
        S.Unlocking -> "Touch the sensor to unlock Jarvis."
        S.Listening -> look.hear?.partial?.ifBlank { null } ?: if (look.answer != null) "Ask a follow-up…" else "Point at it and ask…"
        S.Looking -> look.asked
        S.Answer -> look.answer?.text.orEmpty()
        S.Live -> look.answer?.text ?: if (look.micOk) "Tap the button and ask about what you see." else "Tap a question, or the button to ask what this is."
    }
    val heardStyle = look.stage == S.Looking || (look.stage == S.Listening && look.hear?.partial.isNullOrBlank().not())
    if (body.isBlank()) return
    Column(Modifier.padding(horizontal = 14.dp).fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(p.s2.copy(alpha = 0.92f))
        .border(1.dp, p.line2, RoundedCornerShape(18.dp)).semantics { liveRegion = LiveRegionMode.Polite; contentDescription = "$label. $body" }
        .padding(horizontal = 16.dp, vertical = 12.dp)) {
        Text(label, style = monoStyle(10.5f, p.accent, track = 0.18f), maxLines = 1)
        Text(body, Modifier.padding(top = 4.dp).heightIn(max = 190.dp).verticalScroll(rememberScrollState()),
            style = TextStyle(fontSize = 15.5.sp, lineHeight = 22.sp, color = if (heardStyle) p.mut else p.ink, fontStyle = if (heardStyle) FontStyle.Italic else FontStyle.Normal))
    }
}

@Composable
private fun MicButton(look: LookActivity) {
    val p = LocalPalette.current
    val state = look.state
    val listening = look.stage == S.Listening
    val talking = state.voice.talking || state.speakingId != null
    val busy = look.stage == S.Looking || look.stage == S.Unlocking || look.stage == S.Opening
    val lvl = look.hear?.level ?: 0f
    val what = when {
        listening -> "Listening. Tap to send now."
        talking -> "Stop talking"
        !look.micOk -> "Ask what this is"
        else -> "Ask about what you see"
    }
    Box(Modifier.size(96.dp), contentAlignment = Alignment.Center) {
        // a ring that breathes with your voice while listening
        Canvas(Modifier.fillMaxSize()) {
            if (listening) {
                val r = size.minDimension / 2f
                drawCircle(p.accent.copy(alpha = 0.18f + 0.25f * lvl), radius = r * (0.78f + 0.22f * lvl))
            }
        }
        Box(Modifier.tap(enabled = !busy, scale = 0.9f, onClick = look::mainButton).size(72.dp).graphicsLayer { alpha = if (busy) 0.5f else 1f }
            .clip(CircleShape).background(if (listening) p.accent else p.s2.copy(alpha = 0.9f)).border(2.dp, p.accent.copy(alpha = 0.8f), CircleShape)
            .semantics { contentDescription = what }, contentAlignment = Alignment.Center) {
            when {
                talking -> Box(Modifier.size(18.dp).clip(RoundedCornerShape(4.dp)).background(p.accent))
                !look.micOk -> Glyph(G.Scan, p.accent, 26.dp)
                else -> Glyph(G.Mic, if (listening) p.accInk else p.accent, 28.dp, stroke = 2f)
            }
        }
    }
}

/** The back camera, filling the screen as the frame that gets sent (PreviewView.bitmap is exactly what shows). */
@Composable
private fun CameraView(onView: (PreviewView?) -> Unit) {
    val owner = androidx.lifecycle.compose.LocalLifecycleOwner.current
    AndroidView(factory = { c ->
        PreviewView(c).apply {
            // a TextureView, so the frame on screen can be read back as is
            implementationMode = PreviewView.ImplementationMode.COMPATIBLE
            scaleType = PreviewView.ScaleType.FILL_CENTER
            bindCamera(c, owner, this)
            onView(this)
        }
    }, modifier = Modifier.fillMaxSize(), onRelease = { onView(null) })
}

private fun bindCamera(ctx: Context, owner: LifecycleOwner, view: PreviewView) {
    val future = ProcessCameraProvider.getInstance(ctx)
    future.addListener({
        runCatching {
            val provider = future.get()
            val preview = Preview.Builder().build().also { it.setSurfaceProvider(view.surfaceProvider) }
            provider.unbindAll()
            provider.bindToLifecycle(owner, CameraSelector.DEFAULT_BACK_CAMERA, preview)
        }
    }, ContextCompat.getMainExecutor(ctx))
}

/** Each place Jarvis pointed at: a ring on the spot and its name in a pill just above (below, near the top edge). */
@Composable
private fun LabelLayer(labels: List<LookLabel>) {
    val p = LocalPalette.current
    val tm = rememberTextMeasurer()
    val appear = remember(labels) { Animatable(0f) }
    LaunchedEffect(labels) { appear.animateTo(1f, tween(420)) }
    Canvas(Modifier.fillMaxSize().semantics { contentDescription = "Jarvis marked: " + labels.joinToString(", ") { it.name } }) {
        val a = appear.value
        val gap = 30.dp.toPx()
        val ring = 18.dp.toPx()
        val edge = 8.dp.toPx()
        for (l in labels) {
            val c = Offset(l.x * size.width, l.y * size.height)
            drawCircle(p.accent.copy(alpha = 0.22f * a), radius = (ring + 8.dp.toPx()) * (0.6f + 0.4f * a), center = c)
            drawCircle(p.accent.copy(alpha = a), radius = ring, center = c, style = Stroke(2.dp.toPx()))
            drawCircle(p.accent.copy(alpha = a), radius = 4.dp.toPx(), center = c)
            val t = tm.measure(l.name, TextStyle(fontSize = 14.sp, color = p.ink, fontWeight = FontWeight.Medium), maxLines = 1)
            val padH = 10.dp.toPx(); val padV = 6.dp.toPx()
            val w = t.size.width + 2 * padH; val h = t.size.height + 2 * padV
            val above = c.y - gap - h > edge * 6
            val left = (c.x - w / 2).coerceIn(edge, maxOf(edge, size.width - w - edge))
            val top = if (above) c.y - gap - h else c.y + gap
            drawLine(p.accent.copy(alpha = 0.8f * a), Offset(c.x, if (above) c.y - ring else c.y + ring),
                Offset(c.x.coerceIn(left + h / 2, maxOf(left + h / 2, left + w - h / 2)), if (above) top + h else top), strokeWidth = 1.5.dp.toPx())
            drawRoundRect(p.s1.copy(alpha = 0.88f * a), Offset(left, top), Size(w, h), CornerRadius(h / 2))
            drawRoundRect(p.accent.copy(alpha = 0.7f * a), Offset(left, top), Size(w, h), CornerRadius(h / 2), style = Stroke(1.dp.toPx()))
            drawText(t, topLeft = Offset(left + padH, top + padV), alpha = a)
        }
    }
}

/** While he looks: a soft line sweeping down the frozen frame (still, when animations are off on the phone). */
@Composable
private fun Scan() {
    val p = LocalPalette.current
    val ctx = androidx.compose.ui.platform.LocalContext.current
    val motion = remember { Settings.Global.getFloat(ctx.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) > 0f }
    val y = if (motion) rememberInfiniteTransition(label = "scan").animateFloat(0f, 1f, infiniteRepeatable(tween(1600, easing = LinearEasing), RepeatMode.Reverse), label = "y").value else 0.5f
    Canvas(Modifier.fillMaxSize()) {
        drawRect(Color.Black.copy(alpha = 0.18f))
        val cy = y * size.height
        val band = 90.dp.toPx()
        drawRect(Brush.verticalGradient(listOf(Color.Transparent, p.accent.copy(alpha = 0.22f), Color.Transparent), startY = cy - band, endY = cy + band),
            Offset(0f, cy - band), Size(size.width, band * 2))
        drawLine(p.accent.copy(alpha = 0.9f), Offset(0f, cy), Offset(size.width, cy), strokeWidth = 1.5.dp.toPx())
    }
}

/** Corner brackets on the live view: where the frame is. */
@Composable
private fun Corners() {
    Canvas(Modifier.fillMaxSize().padding(horizontal = 28.dp, vertical = 120.dp)) {
        val l = 26.dp.toPx(); val sw = 2.dp.toPx(); val c = Color.White.copy(alpha = 0.55f)
        val w = size.width; val h = size.height
        drawLine(c, Offset(0f, 0f), Offset(l, 0f), sw); drawLine(c, Offset(0f, 0f), Offset(0f, l), sw)
        drawLine(c, Offset(w, 0f), Offset(w - l, 0f), sw); drawLine(c, Offset(w, 0f), Offset(w, l), sw)
        drawLine(c, Offset(0f, h), Offset(l, h), sw); drawLine(c, Offset(0f, h), Offset(0f, h - l), sw)
        drawLine(c, Offset(w, h), Offset(w - l, h), sw); drawLine(c, Offset(w, h), Offset(w, h - l), sw)
    }
}
