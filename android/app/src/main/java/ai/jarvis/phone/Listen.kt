package ai.jarvis.phone

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioTrack
import android.net.ConnectivityManager
import android.net.wifi.WifiManager
import android.os.PowerManager
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import org.json.JSONObject
import java.io.DataInputStream
import java.net.HttpURLConnection
import java.net.URL

// Listening to the PC on the phone (PC side src/core/phone/listen.js): the PC's own sound, streamed over the tailnet and played here like
// a music app's, in the background, on headphones or in the car. The music still plays on the PC; the phone is about a second behind.
// Starting needs the unlocked app (a 12-hour ticket from /api/music/listen/start); after that the stream reconnects on its own, from the
// lock screen too. MusicService hosts the player (a media foreground service, so Android keeps it playing with the screen off).
object Listen {
    enum class Quality(val key: String, val label: String) { Auto("auto", "Auto"), High("high", "High"), Saver("saver", "Data saver") }
    enum class Phase { Off, Connecting, Playing }

    /** What the player is doing, for the page and the notification. */
    var phase by mutableStateOf(Phase.Off)
        internal set
    /** Why it stopped or is retrying, in words; "" when fine. */
    var why by mutableStateOf("")
        internal set
    /** True while you want to listen (the player keeps reconnecting until this goes false). */
    val on get() = phase != Phase.Off

    @Volatile internal var ticket: String? = null
    @Volatile internal var ticketUntil = 0L
    fun hasTicket() = ticket != null && System.currentTimeMillis() < ticketUntil
    fun forget() { ticket = null; ticketUntil = 0 }

    private const val PREFS = "jarvis.music"
    fun quality(ctx: Context) = Quality.entries.firstOrNull { it.key == ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("quality", null) } ?: Quality.Auto
    fun setQuality(ctx: Context, q: Quality) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("quality", q.key).apply()

    /** What to ask the PC for: Auto is full quality on Wi-Fi or Ethernet, the data saver on mobile data and other metered networks. */
    fun wire(q: Quality, metered: Boolean) = when (q) { Quality.High -> "high"; Quality.Saver -> "saver"; Quality.Auto -> if (metered) "saver" else "high" }

    // ---------- IMA ADPCM, the same tables and steps as listen.js ----------
    private val STEP = intArrayOf(7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209,
        230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327,
        3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767)
    private val INDEX = intArrayOf(-1, -1, -1, -1, 2, 4, 6, 8)

    /** One stereo block (two 4-byte channel heads, then a byte per frame: left low nibble, right high) into [out] as interleaved samples. */
    fun decodeBlock(b: ByteArray, len: Int, out: ShortArray): Int {
        val pred = IntArray(2); val idx = IntArray(2)
        for (c in 0..1) { pred[c] = ((b[c * 4].toInt() and 0xFF) or (b[c * 4 + 1].toInt() shl 8)).toShort().toInt(); idx[c] = (b[c * 4 + 2].toInt() and 0xFF).coerceIn(0, 88) }
        val frames = len - 8
        for (i in 0 until frames) {
            val byte = b[8 + i].toInt() and 0xFF
            for (c in 0..1) {
                val code = if (c == 0) byte and 15 else byte shr 4
                val step = STEP[idx[c]]
                var vp = step shr 3
                if (code and 4 != 0) vp += step
                if (code and 2 != 0) vp += step shr 1
                if (code and 1 != 0) vp += step shr 2
                pred[c] = (if (code and 8 != 0) pred[c] - vp else pred[c] + vp).coerceIn(-32768, 32767)
                idx[c] = (idx[c] + INDEX[code and 7]).coerceIn(0, 88)
                out[i * 2 + c] = pred[c].toShort()
            }
        }
        return frames * 2
    }

    /** The stream's 16-byte head: (codec, rate, frames per block), or null when it is not one. */
    fun head(h: ByteArray): Triple<Int, Int, Int>? {
        if (h.size < 16 || String(h, 0, 4, Charsets.ISO_8859_1) != "JVA1" || h[5].toInt() != 2) return null
        fun u32(at: Int) = (h[at].toInt() and 0xFF) or ((h[at + 1].toInt() and 0xFF) shl 8) or ((h[at + 2].toInt() and 0xFF) shl 16) or ((h[at + 3].toInt() and 0xFF) shl 24)
        val codec = h[4].toInt(); val rate = u32(8); val block = u32(12)
        if (codec !in 0..1 || rate !in 8000..192000 || (codec == 1 && block !in 64..8192)) return null
        return Triple(codec, rate, block)
    }

    /** Waits before trying again: 1, 2, 4, 8 then 15 s. */
    fun backoff(fails: Int): Long = minOf(15_000L, 1000L shl (fails - 1).coerceIn(0, 4))

    class Ended(msg: String) : Exception(msg)

    /**
     * The player: one thread that connects, plays, and reconnects until stop(). Audio focus: a call or another app's sound mutes it,
     * and it comes back when they end; another music app taking over stops listening. Headphones unplugged stop it too, like a music app.
     */
    class Player(private val ctx: Context, private val onChange: () -> Unit) {
        @Volatile private var running = false
        @Volatile private var ducked = false
        private var thread: Thread? = null
        @Volatile private var conn: HttpURLConnection? = null
        private val am = ctx.getSystemService(AudioManager::class.java)
        private val attrs = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build()
        private val focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN).setAudioAttributes(attrs).setWillPauseWhenDucked(false)
            .setOnAudioFocusChangeListener { f ->
                when (f) {
                    AudioManager.AUDIOFOCUS_LOSS -> stop("Another app started playing.")
                    AudioManager.AUDIOFOCUS_LOSS_TRANSIENT, AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK -> ducked = true
                    AudioManager.AUDIOFOCUS_GAIN -> ducked = false
                }
            }.build()
        private var wake: PowerManager.WakeLock? = null
        private var wifi: WifiManager.WifiLock? = null

        val alive get() = running

        fun start() {
            if (running) return
            if (am?.requestAudioFocus(focus) != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) { set(Phase.Off, "The phone is busy with a call."); return }
            running = true
            wake = ctx.getSystemService(PowerManager::class.java)?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "jarvis:listen")?.apply { setReferenceCounted(false); acquire(12 * 3600_000L) }
            @Suppress("DEPRECATION")
            wifi = ctx.applicationContext.getSystemService(WifiManager::class.java)?.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "jarvis:listen")?.apply { setReferenceCounted(false); acquire() }
            set(Phase.Connecting, "")
            thread = Thread({ loop() }, "jarvis-listen").apply { isDaemon = true; start() }
        }

        /** Stops listening; [reason] is shown on the page ("" for a stop you asked for). */
        fun stop(reason: String = "") {
            if (!running && wake == null) return
            running = false
            runCatching { conn?.disconnect() }
            thread?.interrupt(); thread = null
            am?.abandonAudioFocusRequest(focus)
            runCatching { wake?.release() }; runCatching { wifi?.release() }
            wake = null; wifi = null
            set(Phase.Off, reason)
        }

        private fun set(p: Phase, w: String) { android.os.Handler(android.os.Looper.getMainLooper()).post { phase = p; why = w; onChange() } }

        private fun loop() {
            var fails = 0
            while (running) {
                try {
                    play()
                    fails = 0
                } catch (e: Ended) {
                    android.os.Handler(android.os.Looper.getMainLooper()).post { stop(e.message ?: "") }
                    return
                } catch (e: Exception) {
                    if (!running) return
                    fails++
                    set(Phase.Connecting, "Reconnecting to your PC…")
                    try { Thread.sleep(backoff(fails)) } catch (_: InterruptedException) { return }
                }
            }
        }

        private fun play() {
            val app = ctx.getSharedPreferences("jarvis", Context.MODE_PRIVATE)
            val host = app.getString("host", null) ?: BuildConfig.JARVIS_HOST
            val t = ticket?.takeIf { hasTicket() } ?: throw Ended("Open Jarvis to listen again.")
            val metered = ctx.getSystemService(ConnectivityManager::class.java)?.isActiveNetworkMetered ?: true
            val c = URL("https://$host/api/music/listen").openConnection() as HttpURLConnection
            conn = c
            c.requestMethod = "POST"; c.connectTimeout = 10_000; c.readTimeout = 15_000; c.instanceFollowRedirects = false; c.doOutput = true
            c.setRequestProperty("Origin", "https://$host"); c.setRequestProperty("Authorization", "Bearer $t"); c.setRequestProperty("Content-Type", "application/json")
            c.outputStream.use { it.write(JSONObject().put("quality", wire(quality(ctx), metered)).toString().toByteArray()) }
            when (c.responseCode) {
                200 -> {}
                401 -> { forget(); throw Ended("Open Jarvis to listen again.") }
                403 -> throw Ended("Listening is only on the owner's phone.")
                503 -> throw Ended(runCatching { JSONObject(c.errorStream.bufferedReader().readText()).optString("error") }.getOrNull()?.ifBlank { null } ?: "Your PC can't share its sound right now.")
                else -> throw java.io.IOException("HTTP ${c.responseCode}")
            }
            val input = DataInputStream(c.inputStream.buffered(64 * 1024))
            val h = ByteArray(16); input.readFully(h)
            val (codec, rate, block) = head(h) ?: throw java.io.IOException("not an audio stream")
            val bytesPerSec = rate * 4
            val track = AudioTrack.Builder().setAudioAttributes(attrs)
                .setAudioFormat(AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT).setSampleRate(rate).setChannelMask(AudioFormat.CHANNEL_OUT_STEREO).build())
                .setBufferSizeInBytes(maxOf(AudioTrack.getMinBufferSize(rate, AudioFormat.CHANNEL_OUT_STEREO, AudioFormat.ENCODING_PCM_16BIT), bytesPerSec))
                .setTransferMode(AudioTrack.MODE_STREAM).build()
            try {
                val raw = ByteArray(if (codec == 1) 8 + block else 4096)
                val pcm = ShortArray(if (codec == 1) block * 2 else 2048)
                var buffered = 0L; var started = false; var mutedNow = false
                while (running) {
                    val n: Int
                    if (codec == 1) { input.readFully(raw, 0, 8 + block); n = decodeBlock(raw, 8 + block, pcm) }
                    else { input.readFully(raw, 0, 4096); for (i in 0 until 2048) pcm[i] = ((raw[i * 2].toInt() and 0xFF) or (raw[i * 2 + 1].toInt() shl 8)).toShort(); n = 2048 }
                    if (ducked != mutedNow) { mutedNow = ducked; track.setVolume(if (mutedNow) 0f else 1f) }
                    track.write(pcm, 0, n)
                    buffered += n * 2
                    // a short head start (0.4 s) so the network's small hiccups never reach your ears
                    if (!started && buffered >= bytesPerSec * 2 / 5) { track.play(); started = true; set(Phase.Playing, "") }
                }
            } finally {
                runCatching { track.pause(); track.flush(); track.release() }
                runCatching { c.disconnect() }
            }
        }
    }
}
