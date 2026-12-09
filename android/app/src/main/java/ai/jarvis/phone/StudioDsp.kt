package ai.jarvis.phone

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.log10
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt
import kotlin.math.tanh

// The studio's signal processing (Studio*.kt): filters, EQ, compressor, delay, reverb and the master limiter. Plain Kotlin,
// no Android, so the unit tests run it on the JVM, and the same code renders live and for export (bit for bit).

const val STUDIO_RATE = 48_000

fun dbToGain(db: Float): Float = if (db <= -60f) 0f else 10f.pow(db / 20f)
fun gainToDb(g: Float): Float = if (g <= 0.000_001f) -120f else 20f * log10(g)

/** Constant-power pan, -1 (left) .. 1 (right): the centre is -3 dB on each side, so a sound keeps its loudness as it moves. */
fun panL(pan: Float): Float = cos((pan.coerceIn(-1f, 1f) + 1f) * (PI / 4).toFloat())
fun panR(pan: Float): Float = sin((pan.coerceIn(-1f, 1f) + 1f) * (PI / 4).toFloat())

/** One RBJ-cookbook biquad (transposed direct form II, double state so low shelves stay quiet). */
class Biquad {
    private var b0 = 1.0; private var b1 = 0.0; private var b2 = 0.0; private var a1 = 0.0; private var a2 = 0.0
    private var z1 = 0.0; private var z2 = 0.0

    fun process(x: Float): Float {
        val y = b0 * x + z1
        z1 = b1 * x - a1 * y + z2
        z2 = b2 * x - a2 * y
        return y.toFloat()
    }
    fun reset() { z1 = 0.0; z2 = 0.0 }

    private fun set(nb0: Double, nb1: Double, nb2: Double, na0: Double, na1: Double, na2: Double) {
        b0 = nb0 / na0; b1 = nb1 / na0; b2 = nb2 / na0; a1 = na1 / na0; a2 = na2 / na0
    }
    private fun w0(f: Float, sr: Int) = 2.0 * PI * f.coerceIn(10f, sr * 0.49f) / sr

    fun lowpass(f: Float, q: Float, sr: Int = STUDIO_RATE) = apply {
        val w = w0(f, sr); val al = sin(w) / (2 * q); val c = cos(w)
        set((1 - c) / 2, 1 - c, (1 - c) / 2, 1 + al, -2 * c, 1 - al)
    }
    fun highpass(f: Float, q: Float, sr: Int = STUDIO_RATE) = apply {
        val w = w0(f, sr); val al = sin(w) / (2 * q); val c = cos(w)
        set((1 + c) / 2, -(1 + c), (1 + c) / 2, 1 + al, -2 * c, 1 - al)
    }
    fun bandpass(f: Float, q: Float, sr: Int = STUDIO_RATE) = apply {
        val w = w0(f, sr); val al = sin(w) / (2 * q); val c = cos(w)
        set(al, 0.0, -al, 1 + al, -2 * c, 1 - al)
    }
    fun peak(f: Float, q: Float, db: Float, sr: Int = STUDIO_RATE) = apply {
        val a = 10.0.pow(db / 40.0); val w = w0(f, sr); val al = sin(w) / (2 * q); val c = cos(w)
        set(1 + al * a, -2 * c, 1 - al * a, 1 + al / a, -2 * c, 1 - al / a)
    }
    fun lowShelf(f: Float, db: Float, sr: Int = STUDIO_RATE) = apply {
        val a = 10.0.pow(db / 40.0); val w = w0(f, sr); val c = cos(w); val s = sin(w)
        val al = s / 2 * sqrt(2.0); val k = 2 * sqrt(a) * al
        set(a * ((a + 1) - (a - 1) * c + k), 2 * a * ((a - 1) - (a + 1) * c), a * ((a + 1) - (a - 1) * c - k),
            (a + 1) + (a - 1) * c + k, -2 * ((a - 1) + (a + 1) * c), (a + 1) + (a - 1) * c - k)
    }
    fun highShelf(f: Float, db: Float, sr: Int = STUDIO_RATE) = apply {
        val a = 10.0.pow(db / 40.0); val w = w0(f, sr); val c = cos(w); val s = sin(w)
        val al = s / 2 * sqrt(2.0); val k = 2 * sqrt(a) * al
        set(a * ((a + 1) + (a - 1) * c + k), -2 * a * ((a - 1) + (a + 1) * c), a * ((a + 1) + (a - 1) * c - k),
            (a + 1) - (a - 1) * c + k, 2 * ((a - 1) - (a + 1) * c), (a + 1) - (a - 1) * c - k)
    }
}

/** A channel's EQ settings: a low cut, then low shelf, a sweepable mid bell and a high shelf. */
data class EqSet(val lowCut: Boolean = false, val low: Float = 0f, val mid: Float = 0f, val midHz: Float = 1000f, val high: Float = 0f)

/** Stereo 4-stage EQ. Coefficients are worked out again only when the settings change. */
class Eq(private val sr: Int = STUDIO_RATE) {
    private val cut = Array(2) { Biquad() }; private val lo = Array(2) { Biquad() }; private val mi = Array(2) { Biquad() }; private val hi = Array(2) { Biquad() }
    private var last: EqSet? = null
    fun update(s: EqSet) {
        if (s == last) return
        last = s
        for (c in 0..1) { cut[c].highpass(90f, 0.707f, sr); lo[c].lowShelf(110f, s.low, sr); mi[c].peak(s.midHz, 0.9f, s.mid, sr); hi[c].highShelf(9000f, s.high, sr) }
    }
    fun flat(s: EqSet) = !s.lowCut && s.low == 0f && s.mid == 0f && s.high == 0f
    fun process(l: FloatArray, r: FloatArray, from: Int, to: Int) {
        val s = last ?: return
        if (flat(s)) return
        for (i in from until to) {
            var a = l[i]; var b = r[i]
            if (s.lowCut) { a = cut[0].process(a); b = cut[1].process(b) }
            if (s.low != 0f) { a = lo[0].process(a); b = lo[1].process(b) }
            if (s.mid != 0f) { a = mi[0].process(a); b = mi[1].process(b) }
            if (s.high != 0f) { a = hi[0].process(a); b = hi[1].process(b) }
            l[i] = a; r[i] = b
        }
    }
}

data class CompSet(val on: Boolean = false, val threshold: Float = -18f, val ratio: Float = 4f, val attackMs: Float = 10f, val releaseMs: Float = 120f, val makeup: Float = 0f)

/**
 * A feed-forward stereo compressor: linked peak detector on the louder side, 6 dB soft knee, attack/release smoothing on the
 * gain in dB (so it doesn't pump on its own), and make-up gain. [reduction] is the last gain reduction in dB, for the meter.
 */
class Compressor(private val sr: Int = STUDIO_RATE) {
    private var env = 0f
    var reduction = 0f; private set
    fun process(s: CompSet, l: FloatArray, r: FloatArray, from: Int, to: Int) {
        if (!s.on) { reduction = 0f; env = 0f; return }
        val att = exp(-1f / (max(0.1f, s.attackMs) * 0.001f * sr))
        val rel = exp(-1f / (max(1f, s.releaseMs) * 0.001f * sr))
        val knee = 6f
        val mk = dbToGain(s.makeup)
        var most = 0f
        for (i in from until to) {
            val x = gainToDb(max(abs(l[i]), abs(r[i])))
            val over = x - s.threshold
            val gr = when {
                over <= -knee / 2 -> 0f
                over >= knee / 2 -> over * (1f - 1f / s.ratio)
                else -> (1f - 1f / s.ratio) * (over + knee / 2) * (over + knee / 2) / (2 * knee)
            }
            env = if (gr > env) att * env + (1 - att) * gr else rel * env + (1 - rel) * gr
            val g = dbToGain(-env) * mk
            l[i] *= g; r[i] *= g
            if (env > most) most = env
        }
        reduction = most
    }
}

/** Tempo-synced stereo ping-pong delay with a darkening filter in the loop, as a send effect (100% wet). */
class Delay(private val sr: Int = STUDIO_RATE) {
    private val max = sr * 2
    private val bl = FloatArray(max); private val br = FloatArray(max)
    private var w = 0
    private val tone = Array(2) { Biquad().lowpass(5000f, 0.707f, sr) }
    var feedback = 0.38f
    fun process(beats: Float, bpm: Float, inL: FloatArray, inR: FloatArray, outL: FloatArray, outR: FloatArray, from: Int, to: Int) {
        val d = (beats * 60f / bpm * sr).toInt().coerceIn(1, max - 1)
        for (i in from until to) {
            val rd = (w - d + max) % max
            val yl = bl[rd]; val yr = br[rd]
            // ping-pong: the left echo feeds the right line and back, the dry input enters mono on the left
            bl[w] = tone[0].process((inL[i] + inR[i]) * 0.5f + yr * feedback)
            br[w] = tone[1].process(yl * feedback)
            outL[i] += yl; outR[i] += yr
            w = (w + 1) % max
        }
    }
    fun clear() { bl.fill(0f); br.fill(0f) }
}

/** Freeverb (Jezar's public-domain design): 8 damped combs and 4 allpasses per side, the right side spread by 23 samples. */
class Reverb(sr: Int = STUDIO_RATE) {
    private val scale = sr / 44_100f
    private val combL = COMBS.map { Comb((it * scale).toInt()) }; private val combR = COMBS.map { Comb(((it + SPREAD) * scale).toInt()) }
    private val apL = APS.map { Allpass((it * scale).toInt()) }; private val apR = APS.map { Allpass(((it + SPREAD) * scale).toInt()) }
    private val pre = Array(2) { Biquad().highpass(180f, 0.707f, sr) }
    fun set(size: Float, damp: Float) {
        val fb = 0.7f + 0.28f * size.coerceIn(0f, 1f)
        for (c in combL + combR) { c.feedback = fb; c.damp = damp.coerceIn(0f, 1f) * 0.4f }
    }
    fun process(inL: FloatArray, inR: FloatArray, outL: FloatArray, outR: FloatArray, from: Int, to: Int) {
        for (i in from until to) {
            val x = (pre[0].process(inL[i]) + pre[1].process(inR[i])) * 0.015f
            var l = 0f; var r = 0f
            for (c in combL) l += c.process(x)
            for (c in combR) r += c.process(x)
            for (a in apL) l = a.process(l)
            for (a in apR) r = a.process(r)
            outL[i] += l; outR[i] += r
        }
    }
    private class Comb(n: Int) {
        val buf = FloatArray(max(1, n)); var i = 0; var store = 0f; var feedback = 0.84f; var damp = 0.2f
        fun process(x: Float): Float {
            val y = buf[i]
            store = y * (1 - damp) + store * damp
            buf[i] = x + store * feedback
            i = (i + 1) % buf.size
            return y
        }
    }
    private class Allpass(n: Int) {
        val buf = FloatArray(max(1, n)); var i = 0
        fun process(x: Float): Float {
            val b = buf[i]; val y = -x + b
            buf[i] = x + b * 0.5f
            i = (i + 1) % buf.size
            return y
        }
    }
    companion object {
        private val COMBS = listOf(1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617)
        private val APS = listOf(556, 441, 341, 225)
        private const val SPREAD = 23
    }
}

/**
 * The master's last stage: a peak limiter with a 1.5 ms look-ahead. The gain starts coming down as a peak enters the window,
 * so it is under the ceiling (-0.3 dBFS) by the time the peak leaves it; a hard clip at the ceiling catches whatever is left.
 */
class Limiter(sr: Int = STUDIO_RATE) {
    private val look = (0.0015f * sr).toInt().coerceAtLeast(2)
    private val dl = FloatArray(look); private val dr = FloatArray(look); private val want = FloatArray(look) { 1f }
    private var w = 0
    private var gain = 1f
    private val att = 1f - exp(-5f / look)
    private val rel = exp(-1f / (0.08f * sr))
    var reduction = 0f; private set
    var ceiling = dbToGain(-0.3f)
    fun process(l: FloatArray, r: FloatArray, from: Int, to: Int) {
        var most = 1f
        for (i in from until to) {
            val peak = max(abs(l[i]), abs(r[i]))
            want[w] = if (peak > ceiling) ceiling / peak else 1f
            var target = 1f
            for (k in 0 until look) if (want[k] < target) target = want[k]
            gain = if (target < gain) gain + (target - gain) * att else target + (gain - target) * rel
            // out: the sample that entered `look` samples ago (the slot about to be overwritten next)
            val rd = (w + 1) % look
            val ol = dl[rd]; val or = dr[rd]
            dl[w] = l[i]; dr[w] = r[i]
            l[i] = (ol * gain).coerceIn(-ceiling, ceiling); r[i] = (or * gain).coerceIn(-ceiling, ceiling)
            w = rd
            if (gain < most) most = gain
        }
        reduction = -gainToDb(most)
    }
}

/** Gentle analog-style saturation for the drive knobs: tanh, normalised so 0 drive passes the signal through. */
fun drive(x: Float, amount: Float): Float = if (amount <= 0f) x else { val k = 1f + amount * 8f; (tanh(x * k) / tanh(k)) }
