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
        val buf = ShortArray(1600)
        val bytes = ByteArray(3200)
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
        withContext(Dispatchers.IO) { f.writeBytes(wav) }
        player = MediaPlayer().apply {
            setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
            setDataSource(f.absolutePath)
            setOnCompletionListener { it.release(); if (player === it) player = null; f.delete() }
            prepare(); start()
        }
    }

    fun stopPlaying() { player?.let { runCatching { it.stop(); it.release() } }; player = null }
    val speaking get() = player?.isPlaying == true
}
