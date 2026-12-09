package ai.jarvis.phone

import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.roundToLong

// A studio project (Studio*.kt): one loop of 1-16 bars that everything plays over. Drums are a step pattern, bass and keys
// are notes on a piano roll, and eight audio tracks hold what you recorded. Plain Kotlin; the audio itself is stored
// beside the JSON by StudioStore, never inside it.

const val STEPS_PER_BAR = 16
const val MAX_BARS = 16
const val AUDIO_TRACKS = 8
const val PADS = 8

/** Mixer channels in order: drums, bass, keys, then the eight audio tracks. */
const val CH_DRUMS = 0
const val CH_BASS = 1
const val CH_KEYS = 2
const val CH_AUDIO = 3
const val CHANNELS = CH_AUDIO + AUDIO_TRACKS

data class StudioNote(val step: Int, val len: Int, val pitch: Int, val vel: Float = 0.8f)

data class ChannelSet(
    val name: String, val volume: Float = 0f, val pan: Float = 0f, val mute: Boolean = false, val solo: Boolean = false,
    val eq: EqSet = EqSet(), val comp: CompSet = CompSet(), val reverb: Float = 0f, val delay: Float = 0f,
)

class Song(var name: String = "Untitled") {
    var id: String = System.currentTimeMillis().toString(36)
    var bpm = 92f
    /** 0.5 = straight, 0.66 = triplet feel, 0.75 = hard shuffle (the MPC's numbers, as a fraction). */
    var swing = 0.5f
    var bars = 4
    var key = 9          // A
    var minor = true
    var kit = Kit.Studio
    /** Drum steps: velocity 0..1 per pad per step; 0 is off. Always MAX_BARS long, so changing the length keeps steps. */
    val drums = Array(PADS) { FloatArray(MAX_BARS * STEPS_PER_BAR) }
    val padLevel = FloatArray(PADS) { 1f }
    val padTune = IntArray(PADS)
    /** A pad's own sampled sound (from the mic), in place of the kit's; null uses the kit. */
    val padSample = arrayOfNulls<FloatArray>(PADS)
    @Volatile var bass: List<StudioNote> = emptyList()
    @Volatile var keys: List<StudioNote> = emptyList()
    var bassPatch = Patch.BASS.name
    var keysPatch = Patch.KEYS.name
    /** Recorded audio per track, mono, indexed from the top of bar 1 in frames. */
    val audio = arrayOfNulls<FloatArray>(AUDIO_TRACKS)
    val channels = Array(CHANNELS) { ChannelSet(defaultName(it), reverb = if (it == CH_KEYS) 0.18f else 0f) }
    var reverbSize = 0.6f
    var delayBeats = 0.75f
    var masterGain = 0f
    var masterEq = EqSet()
    var glue = true
    var metronome = true
    var countIn = true
    /** Bumped on every edit, so the engine knows to rebuild its event list. */
    @Volatile var version = 0L
    fun touch() { version++ }

    fun stepFrames(sr: Int = STUDIO_RATE): Double = sr * 60.0 / bpm / 4.0
    fun loopSteps() = bars * STEPS_PER_BAR
    fun loopFrames(sr: Int = STUDIO_RATE): Long = (loopSteps() * stepFrames(sr)).roundToLong()
    /** Where step [s] starts, with swing pushing every second 16th late. */
    fun stepAt(s: Int, sr: Int = STUDIO_RATE): Long {
        val f = stepFrames(sr)
        val base = s * f
        return (if (s % 2 == 1) base + (swing - 0.5) * 2 * f else base).roundToLong()
    }
    fun scale(): IntArray = if (minor) intArrayOf(0, 2, 3, 5, 7, 8, 10) else intArrayOf(0, 2, 4, 5, 7, 9, 11)
    fun inKey(pitch: Int) = ((pitch - key) % 12 + 12) % 12 in scale()
    fun keyName() = listOf("C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B")[key] + if (minor) " minor" else " major"
    fun notes(ch: Int) = if (ch == CH_BASS) bass else keys
    fun setNotes(ch: Int, n: List<StudioNote>) { if (ch == CH_BASS) bass = n else keys = n; touch() }
    fun patch(ch: Int) = Patch.named(if (ch == CH_BASS) bassPatch else keysPatch)
    fun hasAudio(t: Int) = audio[t] != null
    fun anySolo() = channels.any { it.solo }
    fun audible(ch: Int): Boolean { val c = channels[ch]; return !c.mute && (!anySolo() || c.solo) }
    fun set(ch: Int, f: (ChannelSet) -> ChannelSet) { channels[ch] = f(channels[ch]); touch() }
    fun empty() = drums.all { r -> r.all { it == 0f } } && bass.isEmpty() && keys.isEmpty() && audio.all { it == null }

    fun toJson(): JSONObject = JSONObject().apply {
        put("v", 1); put("id", id); put("name", name); put("bpm", bpm.toDouble()); put("swing", swing.toDouble()); put("bars", bars)
        put("key", key); put("minor", minor); put("kit", kit.name)
        put("drums", JSONArray().apply { for (r in drums) put(JSONArray().apply { for (s in r.indices) if (r[s] > 0f) put(JSONArray().put(s).put(r[s].toDouble())) }) })
        put("padLevel", JSONArray().apply { padLevel.forEach { put(it.toDouble()) } })
        put("padTune", JSONArray().apply { padTune.forEach { put(it) } })
        put("bass", notesJson(bass)); put("keys", notesJson(keys))
        put("bassPatch", bassPatch); put("keysPatch", keysPatch)
        put("channels", JSONArray().apply { channels.forEach { put(chJson(it)) } })
        put("reverbSize", reverbSize.toDouble()); put("delayBeats", delayBeats.toDouble()); put("masterGain", masterGain.toDouble()); put("masterEq", eqJson(masterEq)); put("glue", glue)
        put("metronome", metronome); put("countIn", countIn)
    }

    companion object {
        fun defaultName(ch: Int) = when (ch) { CH_DRUMS -> "Drums"; CH_BASS -> "Bass"; CH_KEYS -> "Keys"; else -> "Track ${ch - CH_AUDIO + 1}" }

        private fun notesJson(n: List<StudioNote>) = JSONArray().apply { n.forEach { put(JSONArray().put(it.step).put(it.len).put(it.pitch).put(it.vel.toDouble())) } }
        private fun chJson(c: ChannelSet) = JSONObject().apply {
            put("name", c.name); put("vol", c.volume.toDouble()); put("pan", c.pan.toDouble()); put("mute", c.mute); put("solo", c.solo)
            put("eq", eqJson(c.eq))
            put("comp", JSONArray().put(c.comp.on).put(c.comp.threshold.toDouble()).put(c.comp.ratio.toDouble()).put(c.comp.attackMs.toDouble()).put(c.comp.releaseMs.toDouble()).put(c.comp.makeup.toDouble()))
            put("rev", c.reverb.toDouble()); put("dly", c.delay.toDouble())
        }
        private fun f(a: JSONArray, i: Int, d: Float) = a.optDouble(i, d.toDouble()).toFloat()
        private fun eqJson(e: EqSet) = JSONArray().apply { e.bands.forEach { b -> put(JSONArray().put(b.on).put(b.type.name).put(b.hz.toDouble()).put(b.db.toDouble()).put(b.q.toDouble()).put(b.slope)) } }
        private fun eqOf(a: JSONArray?): EqSet {
            if (a == null || a.length() == 0 || a.optJSONArray(0) == null) return EqSet()
            return EqSet((0 until a.length()).map { i ->
                val b = a.getJSONArray(i)
                EqBand(b.optBoolean(0, true), runCatching { BandType.valueOf(b.optString(1)) }.getOrDefault(BandType.Bell),
                    f(b, 2, 1000f).coerceIn(20f, 20_000f), f(b, 3, 0f).coerceIn(-24f, 24f), f(b, 4, 1f).coerceIn(0.1f, 18f), b.optInt(5, 24).let { if (it in setOf(12, 24, 48)) it else 24 })
            })
        }

        fun fromJson(o: JSONObject): Song = Song(o.optString("name", "Untitled")).apply {
            id = o.optString("id", id)
            bpm = o.optDouble("bpm", 92.0).toFloat().coerceIn(40f, 240f)
            swing = o.optDouble("swing", 0.5).toFloat().coerceIn(0.5f, 0.75f)
            bars = o.optInt("bars", 4).coerceIn(1, MAX_BARS)
            key = o.optInt("key", 9).coerceIn(0, 11); minor = o.optBoolean("minor", true)
            kit = runCatching { Kit.valueOf(o.optString("kit")) }.getOrDefault(Kit.Studio)
            o.optJSONArray("drums")?.let { d ->
                for (p in 0 until minOf(PADS, d.length())) { val r = d.getJSONArray(p); for (k in 0 until r.length()) { val e = r.getJSONArray(k); val s = e.getInt(0); if (s in 0 until MAX_BARS * STEPS_PER_BAR) drums[p][s] = e.getDouble(1).toFloat().coerceIn(0f, 1f) } }
            }
            o.optJSONArray("padLevel")?.let { a -> for (i in 0 until minOf(PADS, a.length())) padLevel[i] = f(a, i, 1f).coerceIn(0f, 2f) }
            o.optJSONArray("padTune")?.let { a -> for (i in 0 until minOf(PADS, a.length())) padTune[i] = a.optInt(i).coerceIn(-24, 24) }
            fun notes(k: String) = o.optJSONArray(k)?.let { a -> (0 until a.length()).map { a.getJSONArray(it) }.map { StudioNote(it.getInt(0), it.getInt(1).coerceAtLeast(1), it.getInt(2).coerceIn(0, 127), f(it, 3, 0.8f)) } }.orEmpty()
            bass = notes("bass"); keys = notes("keys")
            bassPatch = o.optString("bassPatch", bassPatch); keysPatch = o.optString("keysPatch", keysPatch)
            o.optJSONArray("channels")?.let { a ->
                for (i in 0 until minOf(CHANNELS, a.length())) {
                    val c = a.getJSONObject(i); val cp = c.optJSONArray("comp") ?: JSONArray()
                    channels[i] = ChannelSet(c.optString("name", defaultName(i)), c.optDouble("vol", 0.0).toFloat(), c.optDouble("pan", 0.0).toFloat(), c.optBoolean("mute"), c.optBoolean("solo"),
                        eqOf(c.optJSONArray("eq")),
                        CompSet(cp.optBoolean(0), f(cp, 1, -18f), f(cp, 2, 4f), f(cp, 3, 10f), f(cp, 4, 120f), f(cp, 5, 0f)),
                        c.optDouble("rev", 0.0).toFloat(), c.optDouble("dly", 0.0).toFloat())
                }
            }
            reverbSize = o.optDouble("reverbSize", 0.6).toFloat(); delayBeats = o.optDouble("delayBeats", 0.75).toFloat()
            masterGain = o.optDouble("masterGain", 0.0).toFloat(); masterEq = eqOf(o.optJSONArray("masterEq")); glue = o.optBoolean("glue", true)
            metronome = o.optBoolean("metronome", true); countIn = o.optBoolean("countIn", true)
        }
    }
}

/** WAV files out: 24-bit PCM with TPDF dither (what a mastering engineer expects), or 32-bit float for audio kept in a project. */
object Wav {
    fun pcm24(l: FloatArray, r: FloatArray, sr: Int = STUDIO_RATE, seed: Int = 1): ByteArray {
        val n = minOf(l.size, r.size)
        val data = n * 2 * 3
        val b = java.nio.ByteBuffer.allocate(44 + data).order(java.nio.ByteOrder.LITTLE_ENDIAN)
        header(b, data, sr, 2, 24, 1)
        val rnd = kotlin.random.Random(seed)
        val lsb = 1.0 / 8_388_608.0
        for (i in 0 until n) for (x in floatArrayOf(l[i], r[i])) {
            val d = (rnd.nextDouble() - rnd.nextDouble()) * lsb
            val v = ((x + d).coerceIn(-1.0, 1.0) * 8_388_607.0).let { Math.round(it) }.toInt()
            b.put((v and 0xFF).toByte()); b.put((v shr 8 and 0xFF).toByte()); b.put((v shr 16 and 0xFF).toByte())
        }
        return b.array()
    }
    fun float32(m: FloatArray, sr: Int = STUDIO_RATE): ByteArray {
        val b = java.nio.ByteBuffer.allocate(44 + m.size * 4).order(java.nio.ByteOrder.LITTLE_ENDIAN)
        header(b, m.size * 4, sr, 1, 32, 3)
        for (x in m) b.putFloat(x)
        return b.array()
    }
    /** Reads back a mono float WAV written by [float32]; null if it isn't one. */
    fun readFloat32(bytes: ByteArray): FloatArray? {
        if (bytes.size < 44 || String(bytes, 0, 4) != "RIFF" || String(bytes, 8, 4) != "WAVE") return null
        val b = java.nio.ByteBuffer.wrap(bytes).order(java.nio.ByteOrder.LITTLE_ENDIAN)
        if (b.getShort(20).toInt() != 3 || b.getShort(22).toInt() != 1 || b.getShort(34).toInt() != 32) return null
        val n = minOf(b.getInt(40), bytes.size - 44) / 4
        b.position(44)
        return FloatArray(n) { b.getFloat() }
    }
    private fun header(b: java.nio.ByteBuffer, data: Int, sr: Int, ch: Int, bits: Int, fmt: Int) {
        b.put("RIFF".toByteArray()); b.putInt(36 + data); b.put("WAVE".toByteArray())
        b.put("fmt ".toByteArray()); b.putInt(16); b.putShort(fmt.toShort()); b.putShort(ch.toShort()); b.putInt(sr)
        b.putInt(sr * ch * bits / 8); b.putShort((ch * bits / 8).toShort()); b.putShort(bits.toShort())
        b.put("data".toByteArray()); b.putInt(data)
    }
}
