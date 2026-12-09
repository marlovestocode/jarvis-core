package ai.jarvis.phone

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaPlayer
import android.media.MediaRecorder
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.isActive
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.io.File
import kotlin.coroutines.coroutineContext

// Hold to talk: 16 kHz mono 16-bit PCM, what the PC's Whisper takes (/api/voice), at most 30 s. The audio stays in memory and goes
// only to the PC. Replies read aloud come back as WAV in Jarvis's own voice (/api/speak) and play from a temp file that is deleted after.
class Voice(private val ctx: Context) {
    @Volatile private var recording = false
    var level by androidx.compose.runtime.mutableFloatStateOf(0f)   // 0..1, for the orb
        private set
    private var player: MediaPlayer? = null

    @SuppressLint("MissingPermission")   // asked before recording starts (Chat.kt)
    suspend fun record(): ByteArray = withContext(Dispatchers.IO) {
        val rate = 16000
        val min = AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val rec = AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, maxOf(min, rate))
        val out = ByteArrayOutputStream()
        val buf = ShortArray(800)   // 50 ms a read, so the level (and the hands-free endpoint) moves in 50 ms steps
        val bytes = ByteArray(1600)
        recording = true
        rec.startRecording()
        try {
            while (recording && coroutineContext.isActive && out.size() < rate * 2 * 30) {
                val n = rec.read(buf, 0, buf.size)
                if (n <= 0) continue
                var peak = 0
                for (i in 0 until n) { val v = buf[i].toInt(); bytes[i * 2] = (v and 0xff).toByte(); bytes[i * 2 + 1] = (v shr 8 and 0xff).toByte(); peak = maxOf(peak, kotlin.math.abs(v)) }
                level = (peak / 12000f).coerceIn(0f, 1f)
                out.write(bytes, 0, n * 2)
            }
        } finally { rec.stop(); rec.release(); recording = false; level = 0f }
        out.toByteArray()
    }

    fun stop() { recording = false }

    suspend fun play(wav: ByteArray) = withContext(Dispatchers.Main) {
        stopPlaying()
        val f = File.createTempFile("jarvis-say", ".wav", ctx.cacheDir)
        withContext(Dispatchers.IO) { f.writeBytes(wav); env = envelope(wav) }
        player = MediaPlayer().apply {
            setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
            setDataSource(f.absolutePath)
            setOnCompletionListener { it.release(); if (player === it) { player = null; talking = false }; f.delete() }
            prepare(); start()
        }
        talking = true
    }

    /**
     * Plays parts of one reply back to back as they arrive, so the first sentence starts while the rest is still being
     * voiced on the PC. Cancelling the caller stops playback at once.
     */
    suspend fun playAll(parts: kotlinx.coroutines.channels.ReceiveChannel<ByteArray>) {
        try { for (wav in parts) { talking = true; playOne(wav) } } finally { withContext(kotlinx.coroutines.NonCancellable + Dispatchers.Main) { stopPlaying() } }
    }

    private suspend fun playOne(wav: ByteArray) {
        val f = File.createTempFile("jarvis-say", ".wav", ctx.cacheDir)
        withContext(Dispatchers.IO) { f.writeBytes(wav); env = envelope(wav) }
        withContext(Dispatchers.Main) {
            kotlinx.coroutines.suspendCancellableCoroutine<Unit> { cont ->
                val mp = MediaPlayer().apply {
                    setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
                    setDataSource(f.absolutePath)
                    setOnCompletionListener { it.release(); if (player === it) player = null; f.delete(); if (cont.isActive) cont.resume(Unit) {} }
                    setOnErrorListener { it, _, _ -> it.release(); if (player === it) player = null; f.delete(); if (cont.isActive) cont.resume(Unit) {}; true }
                    prepare(); start()
                }
                player = mp
                cont.invokeOnCancellation { f.delete() }
            }
        }
    }

    fun stopPlaying() { player?.let { runCatching { it.stop(); it.release() } }; player = null; phone.stop(); talking = false }

    /** The phone's own text-to-speech (VoiceStyle.kt), for the "This phone" voice and when the PC can't voice a reply. */
    val phone = PhoneSpeech(ctx)
    /** Reads the words in the phone's voice; returns when done. Cancelling the caller stops it. */
    suspend fun speakOnPhone(text: String, rate: Float, voiceName: String?) {
        if (text.isBlank()) return
        talking = true
        try { phone.speak(text, rate, voiceName) } finally { talking = false }
    }
    val speaking get() = player?.isPlaying == true

    /** True while a reply is being read aloud; the mark switches to its talking state. */
    var talking by androidx.compose.runtime.mutableStateOf(false)
        private set
    @Volatile private var env = FloatArray(0)
    /** How loud the reply is right now (0..1), from the clip's own envelope at the playback position. Main thread. */
    fun outLevel(): Float {
        // the phone's voice has no clip to measure: a gentle pulse while it reads
        if (player == null && phone.speaking) return 0.35f + 0.25f * kotlin.math.sin(System.nanoTime() / 9e7).toFloat().let { it * it }
        val p = player ?: return 0f
        val ms = runCatching { p.currentPosition }.getOrDefault(0)
        return env.getOrElse(ms / ENV_MS) { 0f }
    }
}

const val ENV_MS = 40

/** Loudness per 40 ms of a 16-bit PCM WAV, scaled so the loudest frame is 1. Empty for anything else. */
fun envelope(wav: ByteArray, frameMs: Int = ENV_MS): FloatArray {
    if (wav.size < 44 || String(wav, 0, 4, Charsets.US_ASCII) != "RIFF") return FloatArray(0)
    val b = java.nio.ByteBuffer.wrap(wav).order(java.nio.ByteOrder.LITTLE_ENDIAN)
    var pos = 12; var rate = 0; var channels = 1; var bits = 0; var dataAt = -1; var dataLen = 0
    while (pos + 8 <= wav.size) {
        val id = String(wav, pos, 4, Charsets.US_ASCII); val len = b.getInt(pos + 4)
        if (len < 0) return FloatArray(0)
        if (id == "fmt " && pos + 24 <= wav.size) { channels = b.getShort(pos + 10).toInt(); rate = b.getInt(pos + 12); bits = b.getShort(pos + 22).toInt() }
        else if (id == "data") { dataAt = pos + 8; dataLen = minOf(len, wav.size - dataAt); break }
        pos += 8 + len + (len and 1)
    }
    if (dataAt < 0 || rate <= 0 || bits != 16 || channels < 1) return FloatArray(0)
    val frameBytes = rate * frameMs / 1000 * channels * 2
    if (frameBytes <= 0) return FloatArray(0)
    val out = FloatArray(dataLen / frameBytes) { fr ->
        var sum = 0.0; var n = 0; var i = dataAt + fr * frameBytes
        val end = i + frameBytes
        while (i + 1 < end) { val s = b.getShort(i).toDouble(); sum += s * s; n++; i += 2 }
        kotlin.math.sqrt(sum / maxOf(n, 1)).toFloat()
    }
    val peak = out.maxOrNull() ?: 0f
    if (peak > 0f) for (i in out.indices) out[i] /= peak
    return out
}
