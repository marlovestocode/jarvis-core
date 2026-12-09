package ai.jarvis.phone

import android.app.assist.AssistStructure
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.service.voice.VoiceInteractionService
import android.service.voice.VoiceInteractionSession
import android.service.voice.VoiceInteractionSessionService
import android.speech.RecognitionListener
import android.speech.RecognitionService
import android.speech.SpeechRecognizer
import android.text.InputType
import android.util.Base64
import android.view.View
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import kotlinx.coroutines.delay
import kotlinx.coroutines.withTimeoutOrNull
import java.io.ByteArrayOutputStream

/*
 * Screen reading (owner's pick, 2026-12-08: "summon Jarvis over any app and he reads what's on screen").
 *
 * With Jarvis set as the phone's digital assistant app, holding the side key opens the hands-free line (QuickVoice.kt) as
 * before, and Android hands Jarvis what was on screen at that moment: the text of the app underneath, and a screenshot.
 * That is the assistant API, not an accessibility service: nothing is read until you summon him, and only once per summon.
 * The line then offers Summarize, Draft a reply, Find dates and Ask. Nothing goes to the PC until you pick one; close the
 * line and what was read is dropped. It is never written to disk.
 *
 * Android leaves out password fields, and apps that block screenshots (banking, FLAG_SECURE) send nothing at all. Jarvis's
 * own screens are skipped. Android's own switches (Settings > Apps > Default apps > Digital assistant app > "Use text from
 * screen" and "Use screenshot") turn either part off; with both off the side key just listens, as it did before.
 */

/** What was on screen at one summon: the app's name, its text, and the screenshot. Memory only. */
class Screen(val app: String, val text: String, val shot: Bitmap?) {
    val empty get() = text.isBlank() && shot == null
    /** Read the screenshot instead of the text: the screen is mostly a picture. */
    val useShot get() = shot != null && screenIsThin(text)
    val words get() = text.split(Regex("\\s+")).count { it.isNotBlank() }

    /** The screenshot as a JPEG for /api/photo, like a photo (Photo.kt). Run off the main thread. */
    fun jpeg(): String? = shot?.let { jpegFor(scaled(it, 1600)) }
    fun thumb(): ImageBitmap? = shot?.let { scaled(it, 480).asImageBitmap() }
}

/** The hand-off from the assistant session (which reads the screen) to the line (which shows it). One at a time. */
object ScreenGrab {
    private var latest: Pair<Long, Screen>? = null
    @Synchronized fun post(id: Long, s: Screen) { latest = id to s }
    @Synchronized private fun take(id: Long): Screen? = latest?.takeIf { it.first == id }?.second?.also { latest = null }
    /** The screen read for summon [id], once the session has it; null if it doesn't arrive in time. */
    suspend fun await(id: Long, ms: Long = 2500): Screen? = withTimeoutOrNull(ms) {
        var s = take(id)
        while (s == null) { delay(40); s = take(id) }
        s
    }
}

/** Makes Jarvis selectable as the digital assistant app. The phone keeps it bound; it does nothing until the side key. */
class JarvisAssistService : VoiceInteractionService()

class JarvisSessionService : VoiceInteractionSessionService() {
    override fun onNewSession(args: Bundle?): VoiceInteractionSession = JarvisSession(this)
}

/**
 * One summon. It has no window of its own: it opens the line at once, gathers what Android hands over (the text of each
 * app window on screen, then the screenshot), passes it to the line, and goes.
 */
private class JarvisSession(ctx: Context) : VoiceInteractionSession(ctx) {
    private val id = System.nanoTime()
    private val lines = mutableListOf<String>()
    private var app = ""
    private var shot: Bitmap? = null
    private var textIn = false
    private var shotIn = false
    private var posted = false
    private val main = Handler(Looper.getMainLooper())

    override fun onPrepareShow(args: Bundle?, showFlags: Int) {
        super.onPrepareShow(args, showFlags)
        setUiEnabled(false)   // the line is the only thing that shows
    }

    override fun onShow(args: Bundle?, showFlags: Int) {
        super.onShow(args, showFlags)
        val reading = showFlags and SHOW_WITH_ASSIST != 0
        if (!reading) textIn = true
        if (showFlags and SHOW_WITH_SCREENSHOT == 0) shotIn = true
        val line = Intent(context, QuickVoiceActivity::class.java)
        if (reading) line.putExtra(QuickVoiceActivity.SCREEN, id)
        runCatching { startAssistantActivity(line) }
        if (!reading) { posted = true; finishSoon(); return }
        maybePost()
        main.postDelayed({ post() }, 2000)   // whatever arrived by then
    }

    override fun onHandleAssist(state: AssistState) {
        state.assistStructure?.let { read(it) }
        if (state.index >= state.count - 1) { textIn = true; maybePost() }
    }

    override fun onHandleScreenshot(screenshot: Bitmap?) {
        // the system's copy may be a hardware bitmap; a plain copy can be scaled and compressed later
        shot = screenshot?.let { runCatching { it.copy(Bitmap.Config.ARGB_8888, false) }.getOrNull() }
        shotIn = true
        maybePost()
    }

    private fun read(s: AssistStructure) {
        val pkg = s.activityComponent?.packageName.orEmpty()
        if (pkg == context.packageName) return   // Jarvis's own line or app
        if (app.isEmpty()) app = labelOf(context, pkg)
        for (i in 0 until s.windowNodeCount) walk(s.getWindowNodeAt(i).rootViewNode)
    }

    private fun walk(n: AssistStructure.ViewNode) {
        if (n.visibility != View.VISIBLE) return
        if (!secret(n)) n.text?.toString()?.let { lines += it }
        for (i in 0 until n.childCount) walk(n.getChildAt(i))
    }

    private fun maybePost() { if (textIn && shotIn) post() }

    private fun post() {
        if (posted) return
        posted = true
        ScreenGrab.post(id, Screen(app, tidyScreen(lines), shot))
        lines.clear(); shot = null
        finishSoon()
    }

    private fun finishSoon() { main.post { runCatching { finish() } } }

    override fun onDestroy() { main.removeCallbacksAndMessages(null); super.onDestroy() }
}

/** A password box: Android already blanks most of them, this catches the rest. */
private fun secret(n: AssistStructure.ViewNode): Boolean {
    val t = n.inputType
    val cls = t and InputType.TYPE_MASK_CLASS
    val v = t and InputType.TYPE_MASK_VARIATION
    if (cls == InputType.TYPE_CLASS_TEXT && v in setOf(InputType.TYPE_TEXT_VARIATION_PASSWORD, InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD, InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD)) return true
    if (cls == InputType.TYPE_CLASS_NUMBER && v == InputType.TYPE_NUMBER_VARIATION_PASSWORD) return true
    return n.autofillHints?.any { it.contains("password", ignoreCase = true) } == true
}

private fun labelOf(ctx: Context, pkg: String): String = runCatching {
    val pm = ctx.packageManager
    pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0)).toString()
}.getOrDefault("")

private fun scaled(b: Bitmap, max: Int): Bitmap {
    val s = minOf(1f, max.toFloat() / maxOf(b.width, b.height))
    return if (s < 1f) Bitmap.createScaledBitmap(b, (b.width * s).toInt().coerceAtLeast(1), (b.height * s).toInt().coerceAtLeast(1), true) else b
}

/** A bitmap → base64 JPEG under the PC's 1.5 MB photo limit, or null. */
fun jpegFor(bmp: Bitmap): String? {
    var q = 85
    var bytes: ByteArray
    do {
        val out = ByteArrayOutputStream()
        bmp.compress(Bitmap.CompressFormat.JPEG, q, out)
        bytes = out.toByteArray(); q -= 10
    } while (bytes.size > 1_400_000 && q >= 35)
    return if (bytes.size > 1_500_000) null else Base64.encodeToString(bytes, Base64.NO_WRAP)
}

/**
 * Choosing an assistant app also makes its speech recognizer the phone's default one, which other apps use for voice
 * typing. Jarvis has no recognizer of its own (his ears are Whisper on the PC), so this one passes each request straight
 * on to the recognizer that was there before: Google's, else whichever other one is installed.
 */
class JarvisRecognizer : RecognitionService() {
    private var inner: SpeechRecognizer? = null

    override fun onStartListening(intent: Intent, cb: Callback) {
        inner?.destroy(); inner = null
        val to = otherRecognizer(this) ?: run { runCatching { cb.error(SpeechRecognizer.ERROR_CLIENT) }; return }
        inner = SpeechRecognizer.createSpeechRecognizer(this, to).apply {
            setRecognitionListener(object : RecognitionListener {
                override fun onReadyForSpeech(params: Bundle?) { runCatching { cb.readyForSpeech(params ?: Bundle()) } }
                override fun onBeginningOfSpeech() { runCatching { cb.beginningOfSpeech() } }
                override fun onRmsChanged(rmsdB: Float) { runCatching { cb.rmsChanged(rmsdB) } }
                override fun onBufferReceived(buffer: ByteArray?) { buffer?.let { b -> runCatching { cb.bufferReceived(b) } } }
                override fun onEndOfSpeech() { runCatching { cb.endOfSpeech() } }
                override fun onError(error: Int) { runCatching { cb.error(error) } }
                override fun onResults(results: Bundle?) { runCatching { cb.results(results ?: Bundle()) } }
                override fun onPartialResults(partialResults: Bundle?) { runCatching { cb.partialResults(partialResults ?: Bundle()) } }
                override fun onEvent(eventType: Int, params: Bundle?) {}
            })
            startListening(intent)
        }
    }

    override fun onStopListening(cb: Callback) { inner?.stopListening() }
    override fun onCancel(cb: Callback) { inner?.cancel() }
    override fun onDestroy() { inner?.destroy(); inner = null; super.onDestroy() }
}

/** The best recognizer that isn't Jarvis's: Google's first, then Samsung's, then any. */
private fun otherRecognizer(ctx: Context): ComponentName? {
    val found = ctx.packageManager.queryIntentServices(Intent(RecognitionService.SERVICE_INTERFACE), PackageManager.MATCH_ALL)
        .mapNotNull { it.serviceInfo }.filter { it.packageName != ctx.packageName }
    val pick = found.firstOrNull { it.packageName == "com.google.android.googlequicksearchbox" }
        ?: found.firstOrNull { it.packageName.startsWith("com.google.") }
        ?: found.firstOrNull { it.packageName.startsWith("com.samsung.") }
        ?: found.firstOrNull()
    return pick?.let { ComponentName(it.packageName, it.name) }
}
