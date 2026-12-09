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
    /** Takes [o]'s coefficients and keeps this filter's state. */
    fun coefficientsOf(o: Biquad) { b0 = o.b0; b1 = o.b1; b2 = o.b2; a1 = o.a1; a2 = o.a2 }

    /** This filter's gain in dB at [f] Hz, from its coefficients (|H(e^jw)|). */
    fun magnitudeDb(f: Float, sr: Int = STUDIO_RATE): Float {
        val w = 2.0 * PI * f / sr
        val c1 = cos(w); val s1 = sin(w); val c2 = cos(2 * w); val s2 = sin(2 * w)
        val nr = b0 + b1 * c1 + b2 * c2; val ni = -(b1 * s1 + b2 * s2)
        val dr = 1.0 + a1 * c1 + a2 * c2; val di = -(a1 * s1 + a2 * s2)
        val m = sqrt((nr * nr + ni * ni) / (dr * dr + di * di))
        return (20 * log10(m.coerceAtLeast(1e-9))).toFloat()
    }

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
    fun notch(f: Float, q: Float, sr: Int = STUDIO_RATE) = apply {
        val w = w0(f, sr); val al = sin(w) / (2 * q); val c = cos(w)
        set(1.0, -2 * c, 1.0, 1 + al, -2 * c, 1 - al)
    }
    /** Shelves take a Q too: 0.707 is the classic gentle shelf, higher gives the overshoot "bump" some engineers like. */
    fun lowShelf(f: Float, db: Float, sr: Int = STUDIO_RATE, q: Float = 0.7071f) = apply {
        val a = 10.0.pow(db / 40.0); val w = w0(f, sr); val c = cos(w); val s = sin(w)
        val al = s / (2 * q); val k = 2 * sqrt(a) * al
        set(a * ((a + 1) - (a - 1) * c + k), 2 * a * ((a - 1) - (a + 1) * c), a * ((a + 1) - (a - 1) * c - k),
            (a + 1) + (a - 1) * c + k, -2 * ((a - 1) + (a + 1) * c), (a + 1) + (a - 1) * c - k)
    }
    fun highShelf(f: Float, db: Float, sr: Int = STUDIO_RATE, q: Float = 0.7071f) = apply {
        val a = 10.0.pow(db / 40.0); val w = w0(f, sr); val c = cos(w); val s = sin(w)
        val al = s / (2 * q); val k = 2 * sqrt(a) * al
        set(a * ((a + 1) + (a - 1) * c + k), -2 * a * ((a - 1) + (a + 1) * c), a * ((a + 1) + (a - 1) * c - k),
            (a + 1) - (a - 1) * c + k, 2 * ((a - 1) - (a + 1) * c), (a + 1) - (a - 1) * c - k)
    }
}

/** What an EQ band does. The cuts take a slope; the shelves and bell take gain; the bell and notch take a width (Q). */
enum class BandType(val label: String) { LowCut("Low cut"), LowShelf("Low shelf"), Bell("Bell"), Notch("Notch"), HighShelf("High shelf"), HighCut("High cut") }

/** One band of the parametric EQ. [slope] is dB per octave for the cuts: 12, 24 or 48. */
data class EqBand(val on: Boolean, val type: BandType, val hz: Float, val db: Float = 0f, val q: Float = 1f, val slope: Int = 24) {
    /** A band that changes nothing is skipped, so an untouched EQ costs nothing. */
    val active get() = on && when (type) { BandType.LowCut, BandType.HighCut, BandType.Notch -> true; else -> db != 0f }
}

/** A channel's EQ: eight fully parametric bands. Every band can be any type, at any frequency, gain and width. */
data class EqSet(val bands: List<EqBand> = DEFAULT_BANDS) {
    fun with(i: Int, f: (EqBand) -> EqBand) = copy(bands = bands.mapIndexed { k, b -> if (k == i) f(b) else b })
    val flat get() = bands.none { it.active }
    /** The whole EQ's response in dB at [hz] (for the curve on screen). */
    fun responseDb(hz: Float, sr: Int = STUDIO_RATE): Float = response(floatArrayOf(hz), sr)[0]
    /** The response at many frequencies at once, building each band's filters only once. */
    fun response(hz: FloatArray, sr: Int = STUDIO_RATE): FloatArray {
        val all = bands.filter { it.active }.flatMap { stages(it, sr) }
        return FloatArray(hz.size) { i -> var d = 0f; for (f in all) d += f.magnitudeDb(hz[i], sr); d }
    }
    companion object {
        val DEFAULT_BANDS = listOf(
            EqBand(false, BandType.LowCut, 30f), EqBand(true, BandType.LowShelf, 100f), EqBand(true, BandType.Bell, 250f), EqBand(true, BandType.Bell, 700f),
            EqBand(true, BandType.Bell, 1800f), EqBand(true, BandType.Bell, 4500f), EqBand(true, BandType.HighShelf, 10_000f), EqBand(false, BandType.HighCut, 18_000f),
        )
        /** Butterworth Qs for cascaded 2nd-order sections: 12, 24 and 48 dB/octave. */
        private val BUTTER = mapOf(12 to floatArrayOf(0.7071f), 24 to floatArrayOf(0.5412f, 1.3066f), 48 to floatArrayOf(0.5098f, 0.6013f, 0.9000f, 2.5629f))
        /** The biquads one band needs, with their coefficients set. */
        fun stages(b: EqBand, sr: Int = STUDIO_RATE): List<Biquad> = when (b.type) {
            BandType.LowCut -> (BUTTER[b.slope] ?: BUTTER.getValue(24)).map { Biquad().highpass(b.hz, it, sr) }
            BandType.HighCut -> (BUTTER[b.slope] ?: BUTTER.getValue(24)).map { Biquad().lowpass(b.hz, it, sr) }
            BandType.LowShelf -> listOf(Biquad().lowShelf(b.hz, b.db, sr, b.q))
            BandType.HighShelf -> listOf(Biquad().highShelf(b.hz, b.db, sr, b.q))
            BandType.Bell -> listOf(Biquad().peak(b.hz, b.q, b.db, sr))
            BandType.Notch -> listOf(Biquad().notch(b.hz, b.q, sr))
        }
    }
}

/** Stereo parametric EQ. A band's filters are rebuilt only when that band changes, and keep their state otherwise. */
class Eq(private val sr: Int = STUDIO_RATE) {
    private var last: EqSet? = null
    private var chains: Array<Array<List<Biquad>>?> = emptyArray()
    fun update(s: EqSet) {
        if (s == last) return
        val prev = last?.bands
        chains = Array(s.bands.size) { i ->
            val b = s.bands[i]
            when {
                !b.active -> null
                prev != null && i < prev.size && prev[i] == b && i < chains.size && chains[i] != null -> chains[i]
                // same kind of band, new values (a drag): new coefficients on the running filters, so moving a band never clicks
                prev != null && i < prev.size && i < chains.size && chains[i] != null && prev[i].active && prev[i].type == b.type && prev[i].slope == b.slope ->
                    chains[i]!!.also { st -> val fresh = EqSet.stages(b, sr); for (side in st) side.forEachIndexed { k, f -> f.coefficientsOf(fresh[k]) } }
                else -> Array(2) { EqSet.stages(b, sr) }
            }
        }
        last = s
    }
    fun process(l: FloatArray, r: FloatArray, from: Int, to: Int) {
        for (st in chains) {
            if (st == null) continue
            for (f in st[0]) for (i in from until to) l[i] = f.process(l[i])
            for (f in st[1]) for (i in from until to) r[i] = f.process(r[i])
        }
    }
}

/** A 2048-point spectrum of the most recent sound, in dB per bin, Hann-windowed. For the analyzer behind the EQ curve. */
object Spectrum {
    const val N = 2048
    private val window = FloatArray(N) { (0.5 - 0.5 * cos(2 * PI * it / (N - 1))).toFloat() }
    /** [ring] holds the last N samples, [at] is where the next one would go. Returns N/2 magnitudes in dBFS. */
    fun of(ring: FloatArray, at: Int): FloatArray {
        val re = DoubleArray(N); val im = DoubleArray(N)
        for (i in 0 until N) re[i] = (ring[(at + i) % N] * window[i]).toDouble()
        fft(re, im)
        return FloatArray(N / 2) { k -> gainToDb((sqrt(re[k] * re[k] + im[k] * im[k]) * 4.0 / N).toFloat()) }
    }
    /** In-place radix-2 FFT. */
    fun fft(re: DoubleArray, im: DoubleArray) {
        val n = re.size
        var j = 0
        for (i in 1 until n) {
            var bit = n shr 1
            while (j and bit != 0) { j = j xor bit; bit = bit shr 1 }
            j = j xor bit
            if (i < j) { var t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t }
        }
        var len = 2
        while (len <= n) {
            val ang = -2 * PI / len; val wr = cos(ang); val wi = sin(ang)
            var i = 0
            while (i < n) {
                var cr = 1.0; var ci = 0.0
                for (k in 0 until len / 2) {
                    val ar = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci
                    val ai = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr
                    re[i + k + len / 2] = re[i + k] - ar; im[i + k + len / 2] = im[i + k] - ai
                    re[i + k] += ar; im[i + k] += ai
                    val t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t
                }
                i += len
            }
            len = len shl 1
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
