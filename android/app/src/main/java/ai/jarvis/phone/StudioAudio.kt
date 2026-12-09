package ai.jarvis.phone

import android.annotation.SuppressLint
import android.content.ContentValues
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioTimestamp
import android.media.AudioTrack
import android.media.MediaRecorder
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.provider.MediaStore
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import kotlin.math.abs
import kotlin.math.max

/**
 * The studio's live side (Studio*.kt): owns the open project, runs the engine into a low-latency float AudioTrack on an
 * urgent-audio thread, records the mic (or a USB interface) into a track in time with what you heard, samples sounds onto
 * pads, and saves and exports. Everything stays on the phone; nothing here talks to the PC.
 *
 * Recording lines up by timestamps, not guesses: the AudioRecord timestamp says when each captured frame entered the mic,
 * the AudioTrack timestamp says which rendered frame was leaving the speaker at that moment, and the engine maps that
 * rendered frame to the song position. What's left (converter delay the timestamps can't see) is the Latency nudge.
 */
object Studio {
    var song by mutableStateOf(Song()); private set
    /** Bumped on every edit and every pattern change from the audio thread, so screens recompose. */
    var tick by mutableIntStateOf(0); private set
    var playing by mutableStateOf(false); private set
    var recording by mutableIntStateOf(-1); private set        // track being recorded, -1 none
    var sampling by mutableIntStateOf(-1); private set         // pad being sampled, -1 none
    var inLevel by mutableFloatStateOf(0f); private set
    var counting by mutableStateOf(false); private set
    var exportProgress by mutableFloatStateOf(-1f); private set
    var inputName by mutableStateOf("Phone mic"); private set
    @Volatile var engine = StudioEngine(song); private set

    private val main = Handler(Looper.getMainLooper())
    private var app: Context? = null
    private var out: AudioTrack? = null
    @Volatile private var running = false
    private var thread: Thread? = null
    // the AudioTrack's last timestamp: rendered frame [playFrame] was heard at [playNanos]
    @Volatile private var playFrame = -1L
    @Volatile private var playNanos = 0L
    private var focus: AudioFocusRequest? = null
    private val savedAudio = HashMap<Int, FloatArray?>()
    private val savedPads = HashMap<Int, FloatArray?>()

    // ---------- the open project ----------
    fun open(ctx: Context, s: Song) {
        save()
        stop()
        song = s
        engine = StudioEngine(s).also { it.onPattern = { main.post { tick++ ; scheduleSave() } } }
        savedAudio.clear(); savedPads.clear()
        for (t in 0 until AUDIO_TRACKS) savedAudio[t] = s.audio[t]
        for (p in 0 until PADS) savedPads[p] = s.padSample[p]
        app = ctx.applicationContext
        StudioStore.setLast(ctx, s.id)
        tick++
    }

    /** Opens the last project, or a fresh one, the first time the studio is shown. */
    fun ensure(ctx: Context) {
        if (app != null) return
        app = ctx.applicationContext
        val last = StudioStore.last(ctx)?.let { StudioStore.load(ctx, it) } ?: Song("Untitled 1")
        open(ctx, last)
    }

    fun edit(f: Song.() -> Unit) { song.f(); song.touch(); tick++; scheduleSave() }
    fun bump() { tick++; scheduleSave() }

    private val saver = Runnable { save() }
    private fun scheduleSave() { main.removeCallbacks(saver); main.postDelayed(saver, 1500) }
    fun save() {
        val c = app ?: return
        main.removeCallbacks(saver)
        if (song.empty() && !StudioStore.exists(c, song.id)) return
        StudioStore.save(c, song, (0 until AUDIO_TRACKS).filter { savedAudio[it] !== song.audio[it] }, (0 until PADS).filter { savedPads[it] !== song.padSample[it] })
        for (t in 0 until AUDIO_TRACKS) savedAudio[t] = song.audio[t]
        for (p in 0 until PADS) savedPads[p] = song.padSample[p]
    }

    // ---------- audio out ----------
    /** Starts the audio thread (the studio screen is showing). Silent until something plays, but ready with no start-up lag. */
    fun startAudio(ctx: Context) {
        if (running) return
        val am = ctx.getSystemService(AudioManager::class.java)
        val burst = am.getProperty(AudioManager.PROPERTY_OUTPUT_FRAMES_PER_BUFFER)?.toIntOrNull()?.takeIf { it in 32..4096 } ?: 192
        val min = AudioTrack.getMinBufferSize(STUDIO_RATE, AudioFormat.CHANNEL_OUT_STEREO, AudioFormat.ENCODING_PCM_FLOAT)
        val t = runCatching {
            AudioTrack.Builder()
                .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build())
                .setAudioFormat(AudioFormat.Builder().setSampleRate(STUDIO_RATE).setEncoding(AudioFormat.ENCODING_PCM_FLOAT).setChannelMask(AudioFormat.CHANNEL_OUT_STEREO).build())
                .setPerformanceMode(AudioTrack.PERFORMANCE_MODE_LOW_LATENCY)
                .setTransferMode(AudioTrack.MODE_STREAM)
                .setBufferSizeInBytes(max(min, burst * 4 * 8))
                .build()
        }.getOrNull() ?: return
        // as small a buffer as plays without glitches: two bursts, grown if it underruns
        runCatching { t.setBufferSizeInFrames(burst * 2) }
        out = t
        running = true
        playFrame = -1L
        t.play()
        thread = Thread({ loop(t, burst) }, "studio-audio").apply { start() }
    }

    private fun loop(t: AudioTrack, burst: Int) {
        Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_AUDIO)
        val l = FloatArray(burst); val r = FloatArray(burst); val inter = FloatArray(burst * 2)
        val ts = AudioTimestamp()
        var underruns = t.underrunCount
        var n = 0
        while (running) {
            val e = engine
            e.outLatency = (t.bufferSizeInFrames + burst).coerceAtLeast(0)
            e.render(l, r, burst)
            for (i in 0 until burst) { inter[2 * i] = l[i]; inter[2 * i + 1] = r[i] }
            val w = t.write(inter, 0, inter.size, AudioTrack.WRITE_BLOCKING)
            if (w < 0) break
            if (++n % 16 == 0) {
                if (t.getTimestamp(ts)) { playFrame = ts.framePosition; playNanos = ts.nanoTime }
                // glitches: give the buffer one more burst, up to 8
                val u = t.underrunCount
                if (u > underruns && t.bufferSizeInFrames < burst * 8) runCatching { t.setBufferSizeInFrames(t.bufferSizeInFrames + burst) }
                underruns = u
            }
        }
    }

    fun stopAudio() {
        running = false
        thread?.join(500); thread = null
        out?.let { runCatching { it.pause(); it.flush(); it.release() } }
        out = null
    }

    /** The rendered frame leaving the speaker at [nanos] (System.nanoTime), from the last output timestamp. */
    private fun renderedAt(nanos: Long): Long {
        val f = playFrame
        if (f < 0) return engine.rendered - (out?.bufferSizeInFrames ?: 0)   // no timestamp yet: assume the buffer's worth
        return f + (nanos - playNanos) * STUDIO_RATE / 1_000_000_000L
    }

    // ---------- transport ----------
    fun play(ctx: Context) {
        startAudio(ctx)
        focus(ctx)
        engine.play(fromStart = false)
        playing = true
    }
    fun stop() {
        if (recording >= 0) recordStop = true
        engine.stop()
        playing = false; counting = false
    }
    fun toTop() { engine.seek(0); tick++ }

    private fun focus(ctx: Context) {
        val am = ctx.getSystemService(AudioManager::class.java)
        val f = focus ?: AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
            .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build())
            .setOnAudioFocusChangeListener { if (it == AudioManager.AUDIOFOCUS_LOSS || it == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) main.post { stop() } }
            .build().also { focus = it }
        am.requestAudioFocus(f)
    }

    // ---------- recording ----------
    @Volatile private var recordStop = false

    private fun input(ctx: Context): Pair<Int, AudioDeviceInfo?> {
        val am = ctx.getSystemService(AudioManager::class.java)
        // an interface or headset mic when one is plugged in; the unprocessed source when the phone has it (no AGC, no noise gate)
        val ext = am.getDevices(AudioManager.GET_DEVICES_INPUTS).firstOrNull { it.type in setOf(AudioDeviceInfo.TYPE_USB_DEVICE, AudioDeviceInfo.TYPE_USB_HEADSET, AudioDeviceInfo.TYPE_WIRED_HEADSET) }
        val raw = am.getProperty(AudioManager.PROPERTY_SUPPORT_AUDIO_SOURCE_UNPROCESSED) == "true"
        main.post { inputName = ext?.productName?.toString()?.takeIf { it.isNotBlank() } ?: if (ext != null) "Headset mic" else "Phone mic" }
        return (if (raw) MediaRecorder.AudioSource.UNPROCESSED else MediaRecorder.AudioSource.VOICE_PERFORMANCE) to ext
    }

    @SuppressLint("MissingPermission")   // the screen asks for RECORD_AUDIO before it calls this
    private fun recorder(ctx: Context): AudioRecord? {
        val (src, dev) = input(ctx)
        val min = AudioRecord.getMinBufferSize(STUDIO_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_FLOAT)
        if (min <= 0) return null
        val rec = runCatching {
            AudioRecord.Builder().setAudioSource(src)
                .setAudioFormat(AudioFormat.Builder().setSampleRate(STUDIO_RATE).setEncoding(AudioFormat.ENCODING_PCM_FLOAT).setChannelMask(AudioFormat.CHANNEL_IN_MONO).build())
                .setBufferSizeInBytes(min * 4).build()
        }.getOrNull()?.takeIf { it.state == AudioRecord.STATE_INITIALIZED } ?: return null
        if (dev != null) rec.setPreferredDevice(dev)
        return rec
    }

    /** Records one pass of the loop onto [track], from where the song is (or from the top after a bar's count-in). False if the mic wouldn't open. */
    fun record(ctx: Context, track: Int, nudgeMs: Int): Boolean {
        if (recording >= 0 || sampling >= 0) return true
        val rec = recorder(ctx) ?: return false
        startAudio(ctx); focus(ctx)
        val e = engine
        if (!e.playing) e.play(fromStart = true, withCountIn = song.countIn)
        playing = true; counting = song.countIn && e.countInLeft > 0
        recording = track; recordStop = false
        val loop = song.loopFrames().toInt()
        val take = FloatArray(loop)
        Thread({
            Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_AUDIO)
            val buf = FloatArray(512)
            val ts = AudioTimestamp()
            var captured = 0L       // frames read since start
            var got = 0             // frames placed in the take
            var at = -1L            // song frame of the next placed frame
            val nudge = nudgeMs * STUDIO_RATE / 1000
            rec.startRecording()
            val t0 = System.nanoTime()
            while (!recordStop && got < loop) {
                val n = rec.read(buf, 0, buf.size, AudioRecord.READ_BLOCKING)
                if (n <= 0) break
                // when the first frame of this block entered the mic
                val nanos = if (rec.getTimestamp(ts, AudioTimestamp.TIMEBASE_MONOTONIC) == AudioRecord.SUCCESS) ts.nanoTime + (captured - ts.framePosition) * 1_000_000_000L / STUDIO_RATE
                    else t0 + captured * 1_000_000_000L / STUDIO_RATE
                captured += n
                var lvl = 0f
                for (i in 0 until n) lvl = max(lvl, abs(buf[i]))
                inLevel = lvl
                if (at < 0) {
                    val sf = e.songFrameAt(renderedAt(nanos))
                    if (sf < 0) continue                      // still counting in
                    main.post { counting = false }
                    at = floorMod(sf - nudge, loop.toLong())
                }
                for (i in 0 until n) { if (got >= loop) break; take[at.toInt()] = buf[i]; at = (at + 1) % loop; got++ }
            }
            runCatching { rec.stop() }; rec.release()
            inLevel = 0f
            main.post {
                recording = -1; counting = false
                if (got > STUDIO_RATE / 4) {
                    val before = song.audio[track]
                    song.audio[track] = take; song.touch(); tick++; scheduleSave()
                    val name = song.channels[CH_AUDIO + track].name
                    Undo.offer("Recorded $name") { song.audio[track] = before; song.touch(); tick++; scheduleSave() }
                }
            }
        }, "studio-rec").start()
        return true
    }
    fun stopRecording() { recordStop = true }

    /** Records up to two seconds from the mic onto [pad], trimmed and levelled. False if the mic wouldn't open. */
    fun sample(ctx: Context, pad: Int): Boolean {
        if (recording >= 0 || sampling >= 0) return true
        val rec = recorder(ctx) ?: return false
        sampling = pad; recordStop = false
        Thread({
            val all = FloatArray(STUDIO_RATE * 2); var n = 0
            rec.startRecording()
            val buf = FloatArray(512)
            while (!recordStop && n < all.size) {
                val k = rec.read(buf, 0, minOf(buf.size, all.size - n), AudioRecord.READ_BLOCKING)
                if (k <= 0) break
                System.arraycopy(buf, 0, all, n, k); n += k
                var lvl = 0f; for (i in 0 until k) lvl = max(lvl, abs(buf[i])); inLevel = lvl
            }
            runCatching { rec.stop() }; rec.release(); inLevel = 0f
            val cut = trimSample(all.copyOf(n))
            main.post {
                sampling = -1
                if (cut != null) {
                    val before = song.padSample[pad]
                    song.padSample[pad] = cut; song.touch(); tick++; scheduleSave()
                    Undo.offer("Sampled onto ${Pad.entries[pad].label}") { song.padSample[pad] = before; song.touch(); tick++; scheduleSave() }
                }
            }
        }, "studio-sample").start()
        return true
    }
    fun stopSampling() { recordStop = true }

    /** Cuts the silence before and after a sampled sound, levels it to the kit's peak, and fades the ends. Null if it was all silence. */
    fun trimSample(a: FloatArray): FloatArray? {
        val gate = dbToGain(-42f)
        val first = a.indexOfFirst { abs(it) > gate }; val last = a.indexOfLast { abs(it) > gate }
        if (first < 0 || last - first < STUDIO_RATE / 50) return null
        val from = max(0, first - STUDIO_RATE / 1000)
        val out = a.copyOfRange(from, minOf(a.size, last + STUDIO_RATE / 50))
        DrumSynth.normalize(out, 0.89f)
        val f = minOf(out.size / 4, STUDIO_RATE * 5 / 1000)
        for (i in 0 until f) out[out.size - 1 - i] *= i.toFloat() / f
        return out
    }

    // ---------- export ----------
    /** Renders the mix (and each channel as a stem if asked) to 24-bit WAVs in Music/Jarvis Studio. Returns the mix's Uri. */
    suspend fun export(ctx: Context, passes: Int, stems: Boolean): Uri? = withContext(Dispatchers.Default) {
        val s = song
        save()
        val name = s.name.ifBlank { "Untitled" }.replace(Regex("[^A-Za-z0-9 _-]"), "").trim().ifBlank { "Untitled" }
        val stamp = java.text.SimpleDateFormat("yyyy-MM-dd HHmm", java.util.Locale.US).format(java.util.Date())
        val chans = if (stems) (0 until CHANNELS).filter { c -> channelHasSound(s, c) } else emptyList()
        val jobs = 1 + chans.size
        var done = 0
        val prog = { f: Float -> exportProgress = (done + f) / jobs }
        withContext(Dispatchers.Main) { exportProgress = 0f }
        try {
            val (l, r) = StudioEngine(s, live = false).bounce(passes, progress = prog)
            val mix = write(ctx, "$name $stamp.wav", "", Wav.pcm24(l, r))
            done++
            for (c in chans) {
                val e = StudioEngine(s, live = false).apply { onlyChannel = c }
                val (sl, sr) = e.bounce(passes, progress = prog)
                write(ctx, "$name - ${s.channels[c].name}.wav", "$name $stamp stems/", Wav.pcm24(sl, sr))
                done++
            }
            mix
        } finally { withContext(Dispatchers.Main) { exportProgress = -1f } }
    }

    fun channelHasSound(s: Song, c: Int): Boolean = when (c) {
        CH_DRUMS -> s.drums.any { r -> (0 until s.loopSteps()).any { r[it] > 0f } }
        CH_BASS -> s.bass.isNotEmpty()
        CH_KEYS -> s.keys.isNotEmpty()
        else -> s.hasAudio(c - CH_AUDIO)
    }

    private fun write(ctx: Context, file: String, sub: String, bytes: ByteArray): Uri? {
        val v = ContentValues().apply {
            put(MediaStore.Audio.Media.DISPLAY_NAME, file)
            put(MediaStore.Audio.Media.MIME_TYPE, "audio/wav")
            put(MediaStore.Audio.Media.RELATIVE_PATH, "Music/Jarvis Studio/$sub")
            put(MediaStore.Audio.Media.IS_PENDING, 1)
        }
        val cr = ctx.contentResolver
        val uri = cr.insert(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, v) ?: return null
        cr.openOutputStream(uri)?.use { it.write(bytes) }
        cr.update(uri, ContentValues().apply { put(MediaStore.Audio.Media.IS_PENDING, 0) }, null, null)
        return uri
    }
}

/** Projects on the phone: files/studio/<id>/song.json, plus track_N.wav and pad_N.wav (32-bit float, mono). Never backed up. */
object StudioStore {
    data class Entry(val id: String, val name: String, val bpm: Int, val bars: Int, val modified: Long)

    private fun root(ctx: Context) = File(ctx.filesDir, "studio").apply { mkdirs() }
    private fun dir(ctx: Context, id: String) = File(root(ctx), id.replace(Regex("[^A-Za-z0-9_-]"), "_"))
    fun exists(ctx: Context, id: String) = File(dir(ctx, id), "song.json").exists()

    fun list(ctx: Context): List<Entry> = root(ctx).listFiles().orEmpty().mapNotNull { d ->
        val f = File(d, "song.json").takeIf { it.exists() } ?: return@mapNotNull null
        runCatching { JSONObject(f.readText()) }.getOrNull()?.let { o -> Entry(o.optString("id", d.name), o.optString("name", "Untitled"), o.optDouble("bpm", 92.0).toInt(), o.optInt("bars", 4), f.lastModified()) }
    }.sortedByDescending { it.modified }

    fun save(ctx: Context, s: Song, tracks: List<Int>, pads: List<Int>) {
        val d = dir(ctx, s.id).apply { mkdirs() }
        for (t in tracks) File(d, "track_$t.wav").let { f -> s.audio[t]?.let { f.writeBytes(Wav.float32(it)) } ?: f.delete() }
        for (p in pads) File(d, "pad_$p.wav").let { f -> s.padSample[p]?.let { f.writeBytes(Wav.float32(it)) } ?: f.delete() }
        // the JSON last and by rename, so a crash mid-save never leaves a half-written project
        val tmp = File(d, "song.json.tmp"); tmp.writeText(s.toJson().toString()); tmp.renameTo(File(d, "song.json"))
    }

    fun load(ctx: Context, id: String): Song? {
        val d = dir(ctx, id)
        val s = runCatching { Song.fromJson(JSONObject(File(d, "song.json").readText())) }.getOrNull() ?: return null
        for (t in 0 until AUDIO_TRACKS) File(d, "track_$t.wav").takeIf { it.exists() }?.let { s.audio[t] = Wav.readFloat32(it.readBytes()) }
        for (p in 0 until PADS) File(d, "pad_$p.wav").takeIf { it.exists() }?.let { s.padSample[p] = Wav.readFloat32(it.readBytes()) }
        return s
    }

    fun delete(ctx: Context, id: String) { dir(ctx, id).deleteRecursively() }

    private fun prefs(ctx: Context) = ctx.getSharedPreferences("jarvis.studio", Context.MODE_PRIVATE)
    fun last(ctx: Context): String? = prefs(ctx).getString("last", null)
    fun setLast(ctx: Context, id: String) = prefs(ctx).edit().putString("last", id).apply()
    fun nudge(ctx: Context): Int = prefs(ctx).getInt("nudge", 0)
    fun setNudge(ctx: Context, ms: Int) = prefs(ctx).edit().putInt("nudge", ms).apply()
}
