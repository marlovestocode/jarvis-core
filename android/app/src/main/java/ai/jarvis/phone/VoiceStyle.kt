package ai.jarvis.phone

import android.content.Context
import android.media.AudioAttributes
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.util.Locale
import kotlin.coroutines.resume

// Voice settings (You > Voice, owner OK 2026-12-08): who reads replies aloud, how fast, and how long an answer Jarvis gives.
// Jarvis's own voice is Kokoro on the PC (/api/speak, with the speed as `rate`); the phone's voice is Android's text-to-speech,
// which works with the PC asleep and is what a reply falls back to when the PC voice can't be reached.

/** How long an answer Jarvis gives. Sent with each question as `length` (null: nothing is sent and he answers as usual). */
enum class AnswerLength(val key: String, val label: String, val wire: String?) {
    Short("short", "Short", "short"), Normal("normal", "Normal", null), Detailed("detailed", "Detailed", "detailed");
    companion object { fun of(key: String?): AnswerLength = values().firstOrNull { it.key == key } ?: Normal }
}

/** Whose voice reads replies aloud. */
enum class VoiceSource(val key: String, val label: String) {
    Jarvis("jarvis", "Jarvis"), Phone("phone", "This phone");
    companion object { fun of(key: String?): VoiceSource = values().firstOrNull { it.key == key } ?: Jarvis }
}

object SpeechRate {
    /** The slider's stops: 1 is Jarvis's own pace. The PC takes 0.7 to 1.6 (server.js rateOf). */
    val STEPS = listOf(0.8f, 0.9f, 1f, 1.1f, 1.25f, 1.4f)
    fun snap(v: Float): Float = STEPS.minByOrNull { kotlin.math.abs(it - v) } ?: 1f
    fun label(v: Float): String = snap(v).let { r -> if (r == 1f) "Normal" else "${"%.2f".format(Locale.US, r).trimEnd('0').trimEnd('.')}×" }
}

/** One installed phone voice as the picker shows it. */
data class PhoneVoiceOption(val name: String, val label: String)

/** A phone voice as Android describes it, without the Android type, so the picker's rules run in plain JVM tests. */
data class PhoneVoiceRaw(val name: String, val locale: Locale, val quality: Int, val network: Boolean, val installed: Boolean)

/**
 * English voices that are on the phone, American first, then by accent; within an accent the best quality first. Named by accent and a
 * number ("American 2"), since engine names like en-us-x-iol-local mean nothing to a person. A voice that needs the internet says so.
 */
fun phoneVoiceOptions(voices: List<PhoneVoiceRaw>): List<PhoneVoiceOption> {
    val accents = listOf("US" to "American", "GB" to "British", "AU" to "Australian", "IN" to "Indian", "CA" to "Canadian", "IE" to "Irish", "ZA" to "South African", "NZ" to "New Zealand")
    fun accent(l: Locale) = accents.firstOrNull { it.first == l.country }?.second ?: "English"
    fun rank(l: Locale) = accents.indexOfFirst { it.first == l.country }.let { if (it < 0) accents.size else it }
    return voices.filter { it.locale.language == "en" && it.installed }
        .sortedWith(compareBy<PhoneVoiceRaw>({ rank(it.locale) }, { it.network }, { -it.quality }, { it.name }))
        .groupBy { accent(it.locale) }
        .flatMap { (name, vs) -> vs.mapIndexed { i, v -> PhoneVoiceOption(v.name, "$name ${i + 1}" + if (v.network) " · online" else "") } }
}

/**
 * Android's text-to-speech, started on first use. speak() returns when the words have been read (or false when the phone has no
 * voice to read them with); cancelling the caller stops it at once.
 */
class PhoneSpeech(ctx: Context) {
    private val app = ctx.applicationContext
    private var tts: TextToSpeech? = null
    private var ready: CompletableDeferred<Boolean>? = null
    @Volatile var speaking = false
        private set

    private suspend fun engine(): TextToSpeech? {
        val r = ready ?: withContext(Dispatchers.Main) {
            ready ?: CompletableDeferred<Boolean>().also { d -> ready = d; tts = TextToSpeech(app) { status -> d.complete(status == TextToSpeech.SUCCESS) } }
        }
        val ok = withTimeoutOrNull(5000) { r.await() } == true
        if (!ok && r.isCompleted) { ready = null; tts?.shutdown(); tts = null }   // a failed start can be tried again later
        return if (ok) tts else null
    }

    suspend fun voices(): List<PhoneVoiceOption> {
        val t = engine() ?: return emptyList()
        val raw = runCatching { t.voices.orEmpty() }.getOrDefault(emptySet()).map {
            PhoneVoiceRaw(it.name, it.locale, it.quality, it.isNetworkConnectionRequired, TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED !in it.features.orEmpty())
        }
        return phoneVoiceOptions(raw)
    }

    suspend fun speak(text: String, rate: Float, voiceName: String?): Boolean {
        val t = engine() ?: return false
        return withContext(Dispatchers.Main) {
            t.setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
            val v = voiceName?.let { n -> runCatching { t.voices?.firstOrNull { it.name == n } }.getOrNull() }
            if (v != null) t.voice = v else t.language = Locale.US
            t.setSpeechRate(rate)
            val id = "jarvis-${System.nanoTime()}"
            suspendCancellableCoroutine { cont ->
                t.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                    override fun onStart(u: String?) { if (u == id) speaking = true }
                    override fun onDone(u: String?) { if (u == id) { speaking = false; if (cont.isActive) cont.resume(true) } }
                    @Deprecated("Deprecated in Java") override fun onError(u: String?) { if (u == id) { speaking = false; if (cont.isActive) cont.resume(false) } }
                    override fun onStop(u: String?, interrupted: Boolean) { if (u == id) { speaking = false; if (cont.isActive) cont.resume(false) } }
                })
                cont.invokeOnCancellation { t.stop(); speaking = false }
                if (t.speak(text.take(TextToSpeech.getMaxSpeechInputLength()), TextToSpeech.QUEUE_FLUSH, null, id) != TextToSpeech.SUCCESS && cont.isActive) cont.resume(false)
            }
        }
    }

    fun stop() { tts?.stop(); speaking = false }
}
