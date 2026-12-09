package ai.jarvis.phone

import java.util.concurrent.ConcurrentLinkedQueue
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.roundToInt
import kotlin.math.sin

/**
 * The studio's mixer and sequencer (Studio*.kt). [render] makes the next block of stereo audio: it fires the pattern's
 * hits and notes on their exact frame, plays the audio tracks, runs each channel through EQ, compressor, volume and pan,
 * adds the reverb and delay sends, and finishes with the master glue compressor and look-ahead limiter. No Android: the
 * same engine plays live (StudioAudio) and renders the export offline, so the file sounds exactly like the phone did.
 */
class StudioEngine(val song: Song, val sr: Int = STUDIO_RATE, private val live: Boolean = true) {
    private sealed interface Ev { val frame: Long }
    private data class Hit(override val frame: Long, val pad: Int, val vel: Float) : Ev
    private data class On(override val frame: Long, val ch: Int, val pitch: Int, val vel: Float) : Ev
    private data class Off(override val frame: Long, val ch: Int, val pitch: Int) : Ev

    /** Something played by hand: a pad or a key, heard on the next block. */
    sealed interface Live
    data class PadHit(val pad: Int, val vel: Float = 0.9f) : Live
    data class KeyOn(val ch: Int, val pitch: Int, val vel: Float = 0.85f) : Live
    data class KeyOff(val ch: Int, val pitch: Int) : Live

    @Volatile var playing = false; private set
    /** Song frame of the next block, inside the loop. */
    @Volatile var pos = 0L; private set
    /** Frames rendered since the engine was made; the audio output's frame counter matches it one to one. */
    @Volatile var rendered = 0L; private set
    /** Count-in frames still to click before the song starts. */
    @Volatile var countInLeft = 0L; private set
    /** The rendered frame at which song frame [anchorPos] played, while playing; recording maps captured audio through it. */
    @Volatile var anchorRendered = -1L; private set
    @Volatile var anchorPos = 0L; private set
    /** Only this channel is heard (stems); -1 for the full mix. */
    var onlyChannel = -1
    /** Output latency in frames (set by StudioAudio), so pads played live land on the step you heard. */
    @Volatile var outLatency = 0
    /** Pads played by hand go into the pattern while this is on and the song is playing. */
    @Volatile var recordPads = false
    /** Called from the audio thread when a hand-played pad went into the pattern. */
    var onPattern: (() -> Unit)? = null

    val meters = FloatArray(CHANNELS)
    @Volatile var masterPeak = 0f; private set
    @Volatile var limiting = 0f; private set
    val compMeters = FloatArray(CHANNELS)

    private val queue = ConcurrentLinkedQueue<Live>()
    private var events: List<Ev> = emptyList()
    private var builtFor = -1L
    private var builtLoop = -1L
    private var kitFor: Kit? = null
    private val kitSounds = arrayOfNulls<FloatArray>(PADS)
    private val drumVoices = ArrayList<SampleVoice>()
    private val synth = mapOf(CH_BASS to Array(4) { SynthVoice(sr) }, CH_KEYS to Array(10) { SynthVoice(sr) })
    private val started = mutableMapOf<SynthVoice, Long>()

    private var cap = 0
    private var chL = Array(CHANNELS) { FloatArray(0) }; private var chR = Array(CHANNELS) { FloatArray(0) }
    private var revL = FloatArray(0); private var revR = FloatArray(0); private var dlyL = FloatArray(0); private var dlyR = FloatArray(0)
    private var mixL = FloatArray(0); private var mixR = FloatArray(0)
    private val eqs = Array(CHANNELS) { Eq(sr) }
    private val comps = Array(CHANNELS) { Compressor(sr) }
    private val reverb = Reverb(sr); private val delay = Delay(sr)
    private val glue = Compressor(sr); private val limiter = Limiter(sr); private val masterEq = Eq(sr)
    /** The channel the analyzer listens to after its EQ (-1 the master, after its EQ), and its last [Spectrum.N] samples. */
    @Volatile var analyze = -1
    val scope = FloatArray(Spectrum.N)
    @Volatile var scopeAt = 0; private set
    private fun feed(l: FloatArray, r: FloatArray, n: Int) {
        if (!live) return
        var w = scopeAt
        for (k in 0 until n) { scope[w] = (l[k] + r[k]) * 0.5f; w = (w + 1) % Spectrum.N }
        scopeAt = w
    }
    private var countInTotal = 0L
    private var clickPhase = 0.0; private var clickLeft = 0; private var clickHz = 0.0

    fun play(fromStart: Boolean = false, withCountIn: Boolean = false) {
        if (fromStart) pos = 0L
        countInLeft = if (withCountIn) (song.stepFrames(sr) * STEPS_PER_BAR).toLong() else 0L
        countInTotal = countInLeft
        anchorRendered = if (countInLeft > 0) -1L else rendered
        anchorPos = pos
        playing = true
    }
    fun stop() {
        playing = false; countInLeft = 0; anchorRendered = -1L
        synth.values.forEach { vs -> vs.forEach { it.release() } }
    }
    fun seek(frame: Long) { pos = floorMod(frame, song.loopFrames(sr)); if (playing) { anchorRendered = rendered; anchorPos = pos } }
    fun hit(l: Live) { queue.add(l) }

    /** The song frame that was playing at rendered frame [r], or -1 if the song wasn't playing then (count-in, stopped). */
    fun songFrameAt(r: Long): Long {
        val a = anchorRendered
        if (a < 0 || r < a) return -1
        return floorMod(anchorPos + (r - a), song.loopFrames(sr))
    }

    /** Builds the loop's events in frame order: note-offs before note-ons on the same frame, so repeated notes retrigger. */
    private fun rebuild() {
        val loop = song.loopFrames(sr)
        val steps = song.loopSteps()
        val out = ArrayList<Ev>()
        for (p in 0 until PADS) { val row = song.drums[p]; for (s in 0 until steps) if (row[s] > 0f) out += Hit(song.stepAt(s, sr), p, row[s]) }
        for (ch in intArrayOf(CH_BASS, CH_KEYS)) for (n in song.notes(ch)) {
            if (n.step >= steps) continue
            out += On(song.stepAt(n.step, sr), ch, n.pitch, n.vel)
            val end = song.stepAt(n.step + n.len, sr) - (sr / 500)   // a 2 ms gap so legato notes on one pitch still retrigger
            out += Off(floorMod(end, loop), ch, n.pitch)
        }
        events = out.sortedWith(compareBy<Ev> { it.frame }.thenBy { if (it is Off) 0 else 1 })
        builtFor = song.version; builtLoop = loop
    }

    private fun kit() {
        if (kitFor == song.kit) return
        for (p in Pad.entries) kitSounds[p.ordinal] = DrumSynth.render(p, song.kit, sr)
        kitFor = song.kit
    }

    private fun ensure(n: Int) {
        if (n <= cap) return
        cap = max(n, 1024)
        chL = Array(CHANNELS) { FloatArray(cap) }; chR = Array(CHANNELS) { FloatArray(cap) }
        revL = FloatArray(cap); revR = FloatArray(cap); dlyL = FloatArray(cap); dlyR = FloatArray(cap)
        mixL = FloatArray(cap); mixR = FloatArray(cap)
    }

    private fun fire(e: Ev) = when (e) {
        is Hit -> trigger(e.pad, e.vel)
        is On -> noteOn(e.ch, e.pitch, e.vel)
        is Off -> noteOff(e.ch, e.pitch)
    }

    private fun trigger(pad: Int, vel: Float) {
        val own = song.padSample[pad]
        val data = own ?: kitSounds[pad] ?: return
        // the closed hat chokes the open hat, like a real hi-hat
        if (pad == Pad.HatClosed.ordinal) drumVoices.forEach { if (it.pad == Pad.HatOpen.ordinal) it.choke() }
        // a pad retriggered cuts its last hit short only if it is the 808 (two 808 tails at once just mud the low end)
        if (pad == Pad.Bass808.ordinal) drumVoices.forEach { if (it.pad == pad) it.choke() }
        val g = vel * vel * song.padLevel[pad]
        drumVoices += SampleVoice(data, g, semisRate(song.padTune[pad]), pad)
        if (drumVoices.size > 48) drumVoices.removeAt(0)
    }
    private fun noteOn(ch: Int, pitch: Int, vel: Float) {
        val vs = synth[ch] ?: return
        val v = vs.firstOrNull { !it.active } ?: vs.minBy { started[it] ?: 0L }
        v.start(pitch, vel, song.patch(ch), Long.MAX_VALUE)
        started[v] = rendered
    }
    private fun noteOff(ch: Int, pitch: Int) { synth[ch]?.forEach { if (it.active && it.note == pitch) it.release() } }

    private fun sources(from: Int, to: Int) {
        if (from >= to) return
        val dl = chL[CH_DRUMS]
        val it = drumVoices.iterator()
        while (it.hasNext()) if (!it.next().render(dl, from, to)) it.remove()
        for ((ch, vs) in synth) { val b = chL[ch]; for (v in vs) if (v.active) v.render(b, from, to) }
    }

    /** Renders [n] frames into [outL]/[outR] (overwriting them). */
    fun render(outL: FloatArray, outR: FloatArray, n: Int) {
        ensure(n)
        kit()
        if (song.version != builtFor || song.loopFrames(sr) != builtLoop) rebuild()
        val loop = song.loopFrames(sr)
        if (pos >= loop) pos %= loop
        for (c in 0 until CHANNELS) { chL[c].fill(0f, 0, n); chR[c].fill(0f, 0, n) }

        while (true) {
            val l = queue.poll() ?: break
            when (l) {
                is PadHit -> { trigger(l.pad, l.vel); if (recordPads && playing && countInLeft == 0L) stamp(l.pad, l.vel) }
                is KeyOn -> noteOn(l.ch, l.pitch, l.vel)
                is KeyOff -> noteOff(l.ch, l.pitch)
            }
        }

        // the count-in clicks a bar before the song moves; the song starts on the frame it ends
        var start = 0
        if (playing && countInLeft > 0) {
            val c = minOf(countInLeft, n.toLong()).toInt()
            sources(0, c)
            countInLeft -= c
            start = c
            if (countInLeft == 0L) { anchorRendered = rendered + c; anchorPos = pos }
        }

        var i = start
        if (playing && start < n) {
            val span = n - start
            for ((off, e) in window(pos, span, loop)) { sources(i, start + off); fire(e); i = start + off }
        }
        sources(i, n)

        // audio tracks read straight from their buffers at the song frame
        if (playing && start < n) for (t in 0 until AUDIO_TRACKS) {
            val a = song.audio[t] ?: continue
            val b = chL[CH_AUDIO + t]
            var f = pos
            for (k in start until n) { if (f < a.size) b[k] = a[f.toInt()]; f++; if (f >= loop) f = 0 }
        }

        mix(n)
        click(outL, outR, n, start)
        rendered += n
        if (playing && start < n) pos = (pos + (n - start)) % loop
    }

    /** Events in [p, p+span) of the loop, with their offsets, wrapping at the loop end. */
    private fun window(p: Long, span: Int, loop: Long): List<Pair<Int, Ev>> {
        val ev = events
        if (ev.isEmpty()) return emptyList()
        val out = ArrayList<Pair<Int, Ev>>()
        val end = p + span
        var k = lower(ev, p)
        while (k < ev.size && ev[k].frame < minOf(end, loop)) { out += (ev[k].frame - p).toInt() to ev[k]; k++ }
        if (end > loop) { k = 0; while (k < ev.size && ev[k].frame < end - loop) { out += (ev[k].frame + loop - p).toInt() to ev[k]; k++ } }
        return out
    }
    private fun lower(ev: List<Ev>, f: Long): Int { var lo = 0; var hi = ev.size; while (lo < hi) { val m = (lo + hi) ushr 1; if (ev[m].frame < f) lo = m + 1 else hi = m }; return lo }

    /** A pad played by hand while recording: onto the nearest step to what you heard (the output latency behind). */
    private fun stamp(pad: Int, vel: Float) {
        val loop = song.loopFrames(sr)
        val heard = floorMod(pos - outLatency, loop)
        val s = ((heard / song.stepFrames(sr)).roundToInt()) % song.loopSteps()
        song.drums[pad][s] = maxOf(song.drums[pad][s], vel)
        song.touch()
        onPattern?.invoke()
    }

    private fun mix(n: Int) {
        val solo = song.anySolo()
        revL.fill(0f, 0, n); revR.fill(0f, 0, n); dlyL.fill(0f, 0, n); dlyR.fill(0f, 0, n)
        val bl = mixL; val br = mixR
        bl.fill(0f, 0, n); br.fill(0f, 0, n)
        for (c in 0 until CHANNELS) {
            val set = song.channels[c]
            val l = chL[c]; val r = chR[c]
            // everything is mono at the source except what effects spread: copy, then EQ/comp in stereo
            System.arraycopy(l, 0, r, 0, n)
            val on = if (onlyChannel >= 0) c == onlyChannel else !set.mute && (!solo || set.solo)
            eqs[c].update(set.eq); eqs[c].process(l, r, 0, n)
            if (c == analyze) feed(l, r, n)
            comps[c].process(set.comp, l, r, 0, n); compMeters[c] = comps[c].reduction
            val g = dbToGain(set.volume); val gl = g * panL(set.pan) * 1.4142f; val gr = g * panR(set.pan) * 1.4142f
            var peak = 0f
            for (k in 0 until n) {
                val a = l[k] * gl; val b = r[k] * gr
                l[k] = a; r[k] = b
                val m = max(abs(a), abs(b)); if (m > peak) peak = m
            }
            meters[c] = if (on) peak else 0f
            if (!on) continue
            for (k in 0 until n) { bl[k] += l[k]; br[k] += r[k] }
            if (set.reverb > 0f) for (k in 0 until n) { revL[k] += l[k] * set.reverb; revR[k] += r[k] * set.reverb }
            if (set.delay > 0f) for (k in 0 until n) { dlyL[k] += l[k] * set.delay; dlyR[k] += r[k] * set.delay }
        }
        reverb.set(song.reverbSize, 0.5f)
        reverb.process(revL, revR, bl, br, 0, n)
        delay.process(song.delayBeats, song.bpm, dlyL, dlyR, bl, br, 0, n)
        val stem = onlyChannel >= 0
        if (!stem) { masterEq.update(song.masterEq); masterEq.process(bl, br, 0, n) }
        if (analyze < 0) feed(bl, br, n)
        if (song.glue && !stem) glue.process(GLUE, bl, br, 0, n)
        val mg = dbToGain(song.masterGain)
        for (k in 0 until n) { bl[k] *= mg; br[k] *= mg }
        if (!stem) { limiter.process(bl, br, 0, n); limiting = limiter.reduction }
        var pk = 0f
        for (k in 0 until n) { val m = max(abs(bl[k]), abs(br[k])); if (m > pk) pk = m }
        masterPeak = pk
    }

    /** The metronome: live only, never in an export. A higher click on the bar. */
    private fun click(outL: FloatArray, outR: FloatArray, n: Int, songStart: Int) {
        System.arraycopy(mixL, 0, outL, 0, n); System.arraycopy(mixR, 0, outR, 0, n)
        if (!live || !playing || (!song.metronome && songStart == 0)) return
        val beat = (song.stepFrames(sr) * 4).toLong()
        val loop = song.loopFrames(sr)
        for (k in 0 until n) {
            val counting = k < songStart
            if (counting || song.metronome) {
                // where in the beat this frame is: the count-in counts from its own start, the song from its bar line
                val f = if (counting) countInTotal - (countInLeft + songStart - k) else floorMod(pos + (k - songStart), loop)
                if (f >= 0 && f % beat == 0L) { clickLeft = sr / 30; clickPhase = 0.0; clickHz = if ((f / beat) % 4 == 0L) 1760.0 else 1175.0 }
            }
            if (clickLeft > 0) {
                val e = clickLeft.toFloat() / (sr / 30)
                val s = (sin(clickPhase) * 0.32 * e * e).toFloat()
                clickPhase += 2 * Math.PI * clickHz / sr
                outL[k] += s; outR[k] += s; clickLeft--
            }
        }
    }

    /** Renders the loop [passes] times plus a tail for the reverb and delay to ring out, from the top. For export. */
    fun bounce(passes: Int, tailSeconds: Float = 2.5f, block: Int = 1024, progress: (Float) -> Unit = {}): Pair<FloatArray, FloatArray> {
        val total = (song.loopFrames(sr) * passes + (tailSeconds * sr).toLong()).toInt()
        val l = FloatArray(total); val r = FloatArray(total)
        val bl = FloatArray(block); val br = FloatArray(block)
        pos = 0; playing = true; countInLeft = 0; anchorRendered = rendered; anchorPos = 0
        val songEnd = song.loopFrames(sr) * passes
        var at = 0
        while (at < total) {
            val n = minOf(block, total - at)
            if (at >= songEnd && playing) { playing = false; synth.values.forEach { vs -> vs.forEach { it.release() } } }
            render(bl, br, n)
            System.arraycopy(bl, 0, l, at, n); System.arraycopy(br, 0, r, at, n)
            at += n
            progress(at.toFloat() / total)
        }
        return l to r
    }

    companion object {
        /** The master bus's glue: slow attack, gentle ratio, just pulls the mix together a dB or two. */
        val GLUE = CompSet(true, -14f, 2f, 30f, 200f, 1f)
    }
}
