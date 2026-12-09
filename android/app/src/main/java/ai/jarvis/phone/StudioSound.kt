package ai.jarvis.phone

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt
import kotlin.random.Random

// The studio's instruments (Studio*.kt): a drum kit synthesised on the phone (no sample packs, nothing to license or download)
// and a polyphonic subtractive synth. Plain Kotlin, so tests can render them.

/** The eight pads of the kit, in pad order. A pad can also hold a sound you sampled with the mic. */
enum class Pad(val label: String, val short: String) {
    Kick("Kick", "KICK"), Snare("Snare", "SNR"), Clap("Clap", "CLAP"), HatClosed("Closed hat", "HAT"),
    HatOpen("Open hat", "OHAT"), Tom("Tom", "TOM"), Rim("Rim", "RIM"), Bass808("808", "808"),
}

/** Kit flavours: the same eight voices, tuned and shaped differently. */
enum class Kit(val label: String) { Studio("Studio"), Trap("Trap"), BoomBap("Boom bap"), House("House") }

object DrumSynth {
    /** Renders one hit of [pad] at full velocity, mono, at [sr]. Deterministic (seeded noise) so renders match. */
    fun render(pad: Pad, kit: Kit, sr: Int = STUDIO_RATE): FloatArray {
        val rnd = Random(pad.ordinal * 31 + kit.ordinal)
        fun noise() = rnd.nextFloat() * 2f - 1f
        val trap = kit == Kit.Trap; val boom = kit == Kit.BoomBap; val house = kit == Kit.House
        val out: FloatArray
        when (pad) {
            Pad.Kick -> {
                val len = (sr * (if (trap) 0.55f else 0.42f)).toInt(); out = FloatArray(len)
                val f0 = if (house) 150f else 180f; val f1 = if (boom) 52f else 46f
                var ph = 0.0
                for (i in 0 until len) {
                    val t = i.toFloat() / sr
                    val f = f1 + (f0 - f1) * exp(-t * 32f)
                    ph += 2 * PI * f / sr
                    val body = sin(ph).toFloat() * exp(-t * (if (trap) 6f else 9f))
                    val click = if (t < 0.004f) noise() * (1f - t / 0.004f) * 0.5f else 0f
                    out[i] = drive(body + click, if (boom) 0.35f else 0.15f)
                }
            }
            Pad.Snare -> {
                val len = (sr * 0.32f).toInt(); out = FloatArray(len)
                val hp = Biquad().highpass(if (trap) 2200f else 1400f, 0.7f, sr); val bp = Biquad().bandpass(5200f, 0.8f, sr)
                for (i in 0 until len) {
                    val t = i.toFloat() / sr
                    val tone = (sin(2 * PI * 185.0 * t) + 0.5 * sin(2 * PI * 330.0 * t)).toFloat() * exp(-t * 28f) * 0.55f
                    val n = noise(); val ns = (hp.process(n) + bp.process(n) * 0.5f) * exp(-t * (if (boom) 13f else 18f))
                    out[i] = drive(tone + ns * 0.9f, if (boom) 0.4f else 0.1f)
                }
            }
            Pad.Clap -> {
                val len = (sr * 0.38f).toInt(); out = FloatArray(len)
                val bp = Biquad().bandpass(1300f, 1.1f, sr)
                val bursts = floatArrayOf(0f, 0.011f, 0.022f, 0.031f)
                for (i in 0 until len) {
                    val t = i.toFloat() / sr
                    var e = 0f
                    for ((k, b) in bursts.withIndex()) if (t >= b) e = max(e, exp(-(t - b) * (if (k == bursts.lastIndex) 16f else 180f)))
                    out[i] = bp.process(noise()) * e * 2.2f
                }
            }
            Pad.HatClosed, Pad.HatOpen -> {
                val open = pad == Pad.HatOpen
                val len = (sr * (if (open) 0.55f else 0.09f)).toInt(); out = FloatArray(len)
                // six square partials at the classic inharmonic ratios, then a high-pass
                val fr = floatArrayOf(205.3f, 304.4f, 369.6f, 522.7f, 540f, 800f)
                val hp = Biquad().highpass(7000f, 0.8f, sr); val hp2 = Biquad().highpass(7000f, 0.8f, sr)
                for (i in 0 until len) {
                    val t = i.toFloat() / sr
                    var m = 0f
                    for (f in fr) m += if (((t * f * 1.7f) % 1f) < 0.5f) 1f else -1f
                    val x = hp2.process(hp.process(m / 6f + noise() * 0.25f))
                    out[i] = x * exp(-t * (if (open) 7f else 55f)) * 1.6f
                }
            }
            Pad.Tom -> {
                val len = (sr * 0.45f).toInt(); out = FloatArray(len); var ph = 0.0
                for (i in 0 until len) {
                    val t = i.toFloat() / sr
                    ph += 2 * PI * (110f + 70f * exp(-t * 18f)) / sr
                    out[i] = sin(ph).toFloat() * exp(-t * 8f) * 0.9f + noise() * exp(-t * 60f) * 0.1f
                }
            }
            Pad.Rim -> {
                val len = (sr * 0.07f).toInt(); out = FloatArray(len)
                val bp = Biquad().bandpass(1700f, 6f, sr)
                for (i in 0 until len) {
                    val t = i.toFloat() / sr
                    out[i] = (bp.process(if (i < 40) noise() else 0f) * 5f + sin(2 * PI * 820.0 * t).toFloat() * 0.4f) * exp(-t * 70f)
                }
            }
            Pad.Bass808 -> {
                val len = (sr * (if (trap) 1.6f else 1.0f)).toInt(); out = FloatArray(len); var ph = 0.0
                for (i in 0 until len) {
                    val t = i.toFloat() / sr
                    ph += 2 * PI * (STUDIO_808_HZ + 40f * exp(-t * 40f)) / sr
                    out[i] = drive(sin(ph).toFloat() * exp(-t * (if (trap) 1.6f else 3f)), 0.45f)
                }
            }
        }
        normalize(out, 0.89f)
        // 1.5 ms fade at the end so a cut-off tail never clicks
        val f = min(out.size, sr * 3 / 2000)
        for (i in 0 until f) out[out.size - 1 - i] *= i.toFloat() / f
        return out
    }

    fun normalize(a: FloatArray, to: Float) {
        var m = 0f
        for (x in a) m = max(m, abs(x))
        if (m > 0f) { val g = to / m; for (i in a.indices) a[i] *= g }
    }
}

/** The 808's root: A1. Pitched 808 notes on a pad are relative to this. */
const val STUDIO_808_HZ = 55f

fun midiHz(note: Int): Float = 440f * 2f.pow((note - 69) / 12f)
private val NOTE_NAMES = listOf("C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B")
fun noteName(n: Int): String = NOTE_NAMES[((n % 12) + 12) % 12] + (n / 12 - 1)

/** A one-shot sample playing back: a drum hit or a sampled pad. Pitch by linear-interpolated resampling. */
class SampleVoice(val data: FloatArray, val gain: Float, val rate: Float, val pad: Int) {
    var pos = 0.0; private set
    private var fadeLeft = -1   // samples left of a choke's fade, -1 while not choked
    /** A choke (an open hat closed by the closed hat): a 3 ms fade instead of a cut, so it never clicks. */
    fun choke() { if (fadeLeft < 0) fadeLeft = CHOKE }
    /** Adds into [out]; returns false once finished. */
    fun render(out: FloatArray, from: Int, to: Int): Boolean {
        for (i in from until to) {
            val k = pos.toInt()
            if (k >= data.size - 1 || fadeLeft == 0) return false
            val fr = (pos - k).toFloat()
            var g = gain
            if (fadeLeft > 0) { g *= fadeLeft.toFloat() / CHOKE; fadeLeft-- }
            out[i] += (data[k] + (data[k + 1] - data[k]) * fr) * g
            pos += rate
        }
        return true
    }
    companion object { private const val CHOKE = STUDIO_RATE * 3 / 1000 }
}

enum class Wave { Saw, Square, Triangle, Sine }

/** A synth sound: two oscillators and a sub, a resonant low-pass with its own envelope, and an amp envelope. */
data class Patch(
    val name: String,
    val wave1: Wave = Wave.Saw, val wave2: Wave = Wave.Saw, val detune: Float = 0.08f, val mix2: Float = 0.5f, val sub: Float = 0f,
    val cutoff: Float = 0.55f, val reso: Float = 0.2f, val envAmt: Float = 0.3f,
    val attack: Float = 0.005f, val decay: Float = 0.3f, val sustain: Float = 0.7f, val release: Float = 0.25f,
    val fAttack: Float = 0.005f, val fDecay: Float = 0.25f, val fSustain: Float = 0.2f, val drive: Float = 0f, val octave: Int = 0,
) {
    companion object {
        val BASS = Patch("Sub bass", Wave.Saw, Wave.Square, 0.03f, 0.4f, 0.8f, 0.28f, 0.25f, 0.35f, 0.003f, 0.25f, 0.8f, 0.08f, 0.002f, 0.18f, 0.1f, 0.25f, -1)
        val KEYS = Patch("Warm keys", Wave.Triangle, Wave.Saw, 0.06f, 0.35f, 0f, 0.45f, 0.1f, 0.35f, 0.004f, 0.9f, 0.35f, 0.35f, 0.003f, 0.6f, 0.15f)
        val PAD = Patch("Wide pad", Wave.Saw, Wave.Saw, 0.14f, 0.5f, 0.1f, 0.4f, 0.15f, 0.15f, 0.45f, 0.8f, 0.85f, 0.9f, 0.6f, 1.2f, 0.5f)
        val PLUCK = Patch("Pluck", Wave.Saw, Wave.Square, 0.05f, 0.4f, 0f, 0.25f, 0.3f, 0.7f, 0.002f, 0.28f, 0f, 0.2f, 0.001f, 0.18f, 0f)
        val LEAD = Patch("Lead", Wave.Square, Wave.Saw, 0.1f, 0.5f, 0f, 0.62f, 0.35f, 0.25f, 0.01f, 0.2f, 0.85f, 0.2f, 0.01f, 0.3f, 0.4f, 0.2f)
        val ALL = listOf(BASS, KEYS, PAD, PLUCK, LEAD)
        fun named(n: String) = ALL.firstOrNull { it.name == n } ?: KEYS
    }
}

/** ADSR in seconds; [level] after each [next]. Linear attack, exponential-ish decay and release. */
class Env(private val sr: Int = STUDIO_RATE) {
    private var stage = 0  // 0 off, 1 attack, 2 decay, 3 sustain, 4 release
    var level = 0f; private set
    private var a = 0f; private var d = 0f; private var s = 0f; private var r = 0f
    fun on(attack: Float, decay: Float, sustain: Float, release: Float) {
        a = 1f / max(1f, attack * sr); d = 1f - exp(-1f / max(1f, decay * sr / 4f)); s = sustain; r = 1f - exp(-1f / max(1f, release * sr / 4f)); stage = 1
    }
    fun off() { if (stage != 0) stage = 4 }
    val active get() = stage != 0
    fun next(): Float {
        when (stage) {
            1 -> { level += a; if (level >= 1f) { level = 1f; stage = 2 } }
            2 -> { level += (s - level) * d; if (abs(level - s) < 0.0005f) { level = s; stage = 3 } }
            4 -> { level -= level * r; if (level < 0.0002f) { level = 0f; stage = 0 } }
        }
        return level
    }
}

/** One synth voice: PolyBLEP oscillators into a Chamberlin-style state-variable low-pass (TPT form, stable at high cutoff). */
class SynthVoice(private val sr: Int = STUDIO_RATE) {
    var note = -1; private set
    var until = Long.MAX_VALUE   // song frame at which the engine releases it
    private var p1 = 0.0; private var p2 = 0.0; private var ps = 0.0
    private var ic1 = 0f; private var ic2 = 0f
    private val amp = Env(sr); private val fil = Env(sr)
    private var vel = 1f
    private lateinit var patch: Patch
    val active get() = amp.active

    fun start(n: Int, velocity: Float, pt: Patch, releaseAt: Long) {
        note = n; vel = velocity; patch = pt; until = releaseAt
        amp.on(pt.attack, pt.decay, pt.sustain, pt.release); fil.on(pt.fAttack, pt.fDecay, pt.fSustain, pt.release)
    }
    fun release() { amp.off(); fil.off() }

    private fun blep(t: Double, dt: Double): Double = when {
        t < dt -> { val x = t / dt; x + x - x * x - 1.0 }
        t > 1.0 - dt -> { val x = (t - 1.0) / dt; x * x + x + x + 1.0 }
        else -> 0.0
    }
    private fun osc(w: Wave, ph: Double, dt: Double): Double = when (w) {
        Wave.Sine -> sin(2 * PI * ph)
        Wave.Saw -> 2 * ph - 1 - blep(ph, dt)
        Wave.Square -> (if (ph < 0.5) 1.0 else -1.0) + blep(ph, dt) - blep((ph + 0.5) % 1.0, dt)
        Wave.Triangle -> 1 - 4 * abs(ph - 0.5)
    }

    fun render(out: FloatArray, from: Int, to: Int) {
        val pt = patch
        val hz = midiHz(note + pt.octave * 12).toDouble()
        val d1 = hz / sr; val d2 = hz * 2.0.pow(pt.detune / 12.0) / sr; val ds = hz / 2 / sr
        val k = 2f - 2f * pt.reso.coerceIn(0f, 0.97f)
        for (i in from until to) {
            val e = amp.next(); if (!amp.active) return
            val fe = fil.next()
            var x = osc(pt.wave1, p1, d1) * (1 - pt.mix2) + osc(pt.wave2, p2, d2) * pt.mix2 + sin(2 * PI * ps) * pt.sub
            p1 = (p1 + d1) % 1.0; p2 = (p2 + d2) % 1.0; ps = (ps + ds) % 1.0
            // cutoff 0..1 maps 40 Hz .. 18 kHz exponentially, the envelope adds up to 5 octaves
            val c = (pt.cutoff + pt.envAmt * fe * 0.5f).coerceIn(0f, 1f)
            val fc = (40.0 * 450.0.pow(c.toDouble())).coerceAtMost(sr * 0.45)
            val g = kotlin.math.tan(PI * fc / sr).toFloat()
            val a1 = 1f / (1f + g * (g + k)); val a2 = g * a1; val a3 = g * a2
            val v0 = x.toFloat()
            val v3 = v0 - ic2
            val v1 = a1 * ic1 + a2 * v3
            val v2 = ic2 + a2 * ic1 + a3 * v3
            ic1 = 2 * v1 - ic1; ic2 = 2 * v2 - ic2
            x = v2.toDouble()
            out[i] += drive(x.toFloat() * 0.5f, pt.drive) * e * vel
        }
    }
}

/** The pitch ratio for a sampled/808 pad played [semis] away from its root. */
fun semisRate(semis: Int): Float = 2f.pow(semis / 12f)

/** RMS of a buffer, for tests and meters. */
fun rms(a: FloatArray, from: Int = 0, to: Int = a.size): Float {
    var s = 0.0
    for (i in from until to) s += a[i].toDouble() * a[i]
    return if (to > from) sqrt(s / (to - from)).toFloat() else 0f
}

internal fun floorMod(a: Long, b: Long): Long = ((a % b) + b) % b
