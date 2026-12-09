package ai.jarvis.phone

import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.assertFalse
import org.junit.Test
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.sin

class StudioTest {
    private fun peak(a: FloatArray, from: Int = 0, to: Int = a.size): Float { var m = 0f; for (i in from until to) m = max(m, abs(a[i])); return m }
    private fun sine(hz: Float, n: Int, amp: Float = 0.5f) = FloatArray(n) { (sin(2 * Math.PI * hz * it / STUDIO_RATE) * amp).toFloat() }

    // ---------- DSP ----------
    @Test fun panIsConstantPower() {
        for (p in listOf(-1f, -0.5f, 0f, 0.3f, 1f)) assertEquals(1f, panL(p) * panL(p) + panR(p) * panR(p), 1e-5f)
        assertEquals(0f, panR(-1f), 1e-6f); assertEquals(0f, panL(1f), 1e-6f)
    }

    @Test fun lowpassCutsHighsAndKeepsLows() {
        val lo = sine(100f, 9600); val hi = sine(8000f, 9600)
        val f1 = Biquad().lowpass(1000f, 0.707f); val f2 = Biquad().lowpass(1000f, 0.707f)
        val a = FloatArray(lo.size) { f1.process(lo[it]) }; val b = FloatArray(hi.size) { f2.process(hi[it]) }
        assertEquals(rms(lo, 4800, 9600), rms(a, 4800, 9600), 0.01f)
        assertTrue(rms(b, 4800, 9600) < rms(hi, 4800, 9600) * 0.03f)
    }

    @Test fun eqShelfBoostsByItsGain() {
        val x = sine(25f, 48000); val l = x.copyOf(); val r = x.copyOf()
        val eq = Eq(); eq.update(EqSet().with(1) { it.copy(db = 6f) }); eq.process(l, r, 0, l.size)
        assertEquals(6f, gainToDb(rms(l, 24000, 48000) / rms(x, 24000, 48000)), 0.4f)
    }

    @Test fun parametricBandsDoWhatTheySay() {
        val e = EqSet().with(3) { it.copy(hz = 1000f, db = 9f, q = 2f) }
        assertEquals(9f, e.responseDb(1000f), 0.1f)
        assertEquals(0f, e.responseDb(60f), 0.3f)
        assertTrue(EqSet().flat)
        // a notch takes 1 kHz out and leaves an octave away nearly alone
        val n = EqSet().with(3) { it.copy(type = BandType.Notch, hz = 1000f, q = 4f) }
        assertTrue(n.responseDb(1000f) < -40f); assertTrue(n.responseDb(2000f) > -1f)
        // cut slopes: an octave below a 48 dB/oct low cut is about 48 dB down; 12 dB/oct about 12
        for ((slope, want) in listOf(12 to -12f, 24 to -24f, 48 to -48f)) {
            val c = EqSet().with(0) { it.copy(on = true, hz = 400f, slope = slope) }
            assertEquals("slope $slope", want, c.responseDb(100f) - c.responseDb(200f), slope * 0.25f)
            assertEquals("slope $slope at corner", -3f, c.responseDb(400f), 0.6f)
        }
        // the processed signal matches the drawn curve
        val x = sine(1000f, 48000); val l = x.copyOf(); val r = x.copyOf()
        Eq().apply { update(e) }.process(l, r, 0, l.size)
        assertEquals(9f, gainToDb(rms(l, 24000, 48000) / rms(x, 24000, 48000)), 0.3f)
    }

    @Test fun movingABandRetunesTheRunningFilter() {
        val x = sine(1000f, 48000); val l = x.copyOf(); val r = x.copyOf()
        val eq = Eq(); eq.update(EqSet().with(3) { it.copy(hz = 1000f, db = 3f, q = 2f) }); eq.process(l, r, 0, 24000)
        eq.update(EqSet().with(3) { it.copy(hz = 1000f, db = -9f, q = 2f) }); eq.process(l, r, 24000, 48000)
        assertEquals(-9f, gainToDb(rms(l, 36000, 48000) / rms(x, 36000, 48000)), 0.3f)
    }

    @Test fun spectrumFindsTheTone() {
        val x = sine(3000f, Spectrum.N, 0.5f)
        val sp = Spectrum.of(x, 0)
        val bin = sp.indices.maxBy { sp[it] }
        assertEquals(3000f, bin * STUDIO_RATE.toFloat() / Spectrum.N, STUDIO_RATE.toFloat() / Spectrum.N)
        assertEquals(gainToDb(0.5f), sp[bin], 1.6f)
    }

    @Test fun compressorReducesLoudPartsOnly() {
        val quiet = sine(200f, 24000, 0.05f); val loud = sine(200f, 24000, 0.9f)
        val c = Compressor(); val s = CompSet(true, -20f, 4f, 5f, 100f, 0f)
        val q2 = quiet.copyOf(); c.process(s, q2, q2.copyOf(), 0, q2.size)
        assertEquals(rms(quiet, 12000, 24000), rms(q2, 12000, 24000), 0.002f)
        val c2 = Compressor(); val l2 = loud.copyOf(); c2.process(s, l2, l2.copyOf(), 0, l2.size)
        assertTrue(c2.reduction > 6f)
        assertTrue(rms(l2, 12000, 24000) < rms(loud, 12000, 24000) * 0.6f)
    }

    @Test fun limiterHoldsTheCeiling() {
        val l = sine(120f, 48000, 3f); val r = l.copyOf()
        Limiter().process(l, r, 0, l.size)
        assertTrue(peak(l) <= dbToGain(-0.3f) + 1e-6f)
        assertTrue(rms(l, 24000, 48000) > 0.5f)   // limited, not muted
    }

    @Test fun reverbAndDelayAddATail() {
        val n = 48000; val inL = FloatArray(n); inL[0] = 1f; val inR = inL.copyOf()
        val oL = FloatArray(n); val oR = FloatArray(n)
        Reverb().apply { set(0.8f, 0.3f) }.process(inL, inR, oL, oR, 0, n)
        assertTrue(rms(oL, 12000, 24000) > 0f && rms(oR, 12000, 24000) > 0f)
        val dL = FloatArray(n); val dR = FloatArray(n)
        Delay().process(1f, 120f, inL, inR, dL, dR, 0, n)       // one beat at 120 = 0.5 s
        assertEquals(0f, peak(dL, 0, 23990), 1e-6f)
        assertTrue(peak(dL, 23990, 24100) > 0.02f)
    }

    // ---------- instruments ----------
    @Test fun everyDrumRendersNormalisedAndEndsSilent() {
        for (k in Kit.entries) for (p in Pad.entries) {
            val a = DrumSynth.render(p, k)
            assertTrue("$k $p", a.size > 1000)
            assertEquals("$k $p", 0.89f, peak(a), 0.01f)
            assertEquals("$k $p tail", 0f, a.last(), 1e-4f)
        }
        // seeded: two renders are identical, so exports match what played
        assertArrayEquals(DrumSynth.render(Pad.Snare, Kit.Studio), DrumSynth.render(Pad.Snare, Kit.Studio), 0f)
    }

    @Test fun synthVoicePlaysItsPitchAndReleases() {
        val v = SynthVoice(); v.start(69, 1f, Patch("t", Wave.Sine, Wave.Sine, 0f, 0f, cutoff = 1f, envAmt = 0f, attack = 0.001f, sustain = 1f, release = 0.01f), Long.MAX_VALUE)
        val out = FloatArray(48000); v.render(out, 0, 48000)
        // count rising zero crossings over the second half second: about 220 for A440
        var z = 0; for (i in 24001 until 48000) if (out[i - 1] < 0 && out[i] >= 0) z++
        assertEquals(220f, z.toFloat(), 2f)
        v.release(); val tail = FloatArray(48000); v.render(tail, 0, 48000)
        assertFalse(v.active)
    }

    @Test fun choke() {
        val data = FloatArray(4800) { 1f }
        val v = SampleVoice(data, 1f, 1f, 4); val out = FloatArray(4800)
        v.render(out, 0, 100); v.choke()
        assertFalse(v.render(out, 100, 4800))
        assertEquals(0f, out[100 + STUDIO_RATE * 3 / 1000 + 1], 0f)
    }

    // ---------- song ----------
    @Test fun swingPushesOffSteps() {
        val s = Song().apply { bpm = 120f }          // a 16th at 120 = 6000 frames
        assertEquals(6000L, s.stepAt(1)); assertEquals(12000L, s.stepAt(2))
        s.swing = 0.66f
        assertEquals(7920L, s.stepAt(1)); assertEquals(12000L, s.stepAt(2))
        assertEquals(4L * 4 * 4 * 6000, s.loopFrames())
    }

    @Test fun songSurvivesJson() {
        val s = Song("Late night").apply {
            bpm = 87.5f; swing = 0.6f; bars = 2; key = 2; minor = false; kit = Kit.BoomBap
            drums[0][0] = 1f; drums[3][5] = 0.45f; padTune[7] = -3; padLevel[2] = 0.5f
            keys = listOf(StudioNote(0, 16, 60, 0.6f)); bass = listOf(StudioNote(4, 2, 38))
            channels[CH_AUDIO] = channels[CH_AUDIO].copy(name = "Vocals", volume = -2f, pan = 0.3f, eq = EqSet().with(0) { it.copy(on = true, hz = 90f, slope = 48) }.with(3) { it.copy(type = BandType.Notch, hz = 2500f, q = 6f) }, comp = CompSet(true, -24f, 3f), reverb = 0.2f)
            masterGain = 1.5f; metronome = false; masterEq = EqSet().with(6) { it.copy(db = 2.5f, q = 1.2f) }
        }
        val b = Song.fromJson(JSONObject(s.toJson().toString()))
        assertEquals(s.toJson().toString(), b.toJson().toString())
        assertEquals("Vocals", b.channels[CH_AUDIO].name)
        assertEquals(0.45f, b.drums[3][5], 1e-6f)
    }

    @Test fun wavHeadersAndRoundTrip() {
        val w = Wav.pcm24(floatArrayOf(0f, 1f, -1f), floatArrayOf(0.5f, 0f, 0f))
        assertEquals(44 + 3 * 2 * 3, w.size)
        assertEquals("RIFF", String(w, 0, 4)); assertEquals("WAVE", String(w, 8, 4))
        // full-scale positive is 0x7FFFFF (dither is far below one step at full scale's rounding)
        val i = 44 + 6
        val v = (w[i].toInt() and 0xFF) or ((w[i + 1].toInt() and 0xFF) shl 8) or (w[i + 2].toInt() shl 16)
        assertEquals(8_388_607, v)
        val m = floatArrayOf(0.25f, -0.5f, 1f)
        assertArrayEquals(m, Wav.readFloat32(Wav.float32(m)), 0f)
        assertNull(Wav.readFloat32(ByteArray(10)))
    }

    // ---------- engine ----------
    private fun render(e: StudioEngine, frames: Int, block: Int = 512): Pair<FloatArray, FloatArray> {
        val l = FloatArray(frames); val r = FloatArray(frames); val bl = FloatArray(block); val br = FloatArray(block)
        var at = 0
        while (at < frames) { val n = minOf(block, frames - at); e.render(bl, br, n); System.arraycopy(bl, 0, l, at, n); System.arraycopy(br, 0, r, at, n); at += n }
        return l to r
    }

    @Test fun hitsLandOnTheirFrameWhateverTheBlockSize() {
        val s = Song().apply { bpm = 120f; bars = 1; metronome = false; glue = false; drums[Pad.Rim.ordinal][2] = 1f }
        for (block in listOf(64, 333, 1024)) {
            val e = StudioEngine(s, live = false); e.play(fromStart = true)
            val (l, _) = render(e, 20000, block)
            // nothing before step 2 (frame 12000) apart from the limiter's look-ahead latency
            val first = l.indexOfFirst { abs(it) > 1e-4f }
            assertTrue("block $block first $first", first in 12000..12000 + 80)
        }
    }

    @Test fun mutedAndSoloedChannels() {
        val s = Song().apply { bpm = 120f; bars = 1; metronome = false; drums[0][0] = 1f; bass = listOf(StudioNote(0, 4, 40)) }
        val e = StudioEngine(s, live = false); e.play(true); render(e, 4096)
        assertTrue(e.meters[CH_DRUMS] > 0f && e.meters[CH_BASS] > 0f)
        s.set(CH_BASS) { it.copy(solo = true) }
        val e2 = StudioEngine(s, live = false); e2.play(true); render(e2, 4096)
        assertEquals(0f, e2.meters[CH_DRUMS], 0f); assertTrue(e2.meters[CH_BASS] > 0f)
    }

    @Test fun audioTracksPlayAtTheirSongFrame() {
        val s = Song().apply { bpm = 120f; bars = 1; metronome = false; glue = false }
        s.audio[0] = FloatArray(s.loopFrames().toInt()).also { it[30000] = 0.5f }
        val e = StudioEngine(s, live = false); e.play(true)
        val (l, _) = render(e, 40000, 700)
        val at = l.indices.maxBy { abs(l[it]) }
        assertTrue("at $at", at in 30000..30080)
    }

    @Test fun countInDelaysTheSongByABarAndAnchorsRecording() {
        val s = Song().apply { bpm = 120f; bars = 1; drums[Pad.Rim.ordinal][0] = 1f; glue = false; metronome = false }
        val e = StudioEngine(s, live = false); e.play(fromStart = true, withCountIn = true)
        assertEquals(-1L, e.songFrameAt(0))
        val bar = (s.stepFrames() * 16).toLong()
        render(e, bar.toInt() + 1000)
        assertEquals(bar, e.anchorRendered)
        assertEquals(0L, e.songFrameAt(bar)); assertEquals(500L, e.songFrameAt(bar + 500))
    }

    @Test fun livePadsRecordOntoTheNearestStep() {
        val s = Song().apply { bpm = 120f; bars = 1; metronome = false }
        val e = StudioEngine(s, live = false); e.recordPads = true; e.play(true)
        render(e, 6000 * 5 + 2000)            // a little past step 5
        e.hit(StudioEngine.PadHit(Pad.Snare.ordinal, 0.8f)); render(e, 256)
        assertEquals(0.8f, s.drums[Pad.Snare.ordinal][5], 0f)
    }

    @Test fun bounceIsRepeatableAndIncludesTheTail() {
        val s = Song().apply { bpm = 120f; bars = 1; StudioWriter.beat(this, Genre.House); keys = listOf(StudioNote(0, 16, 60)) }
        val a = StudioEngine(s, live = false).bounce(1, 1f); val b = StudioEngine(s, live = false).bounce(1, 1f)
        assertEquals((s.loopFrames() + 48000).toInt(), a.first.size)
        assertArrayEquals(a.first, b.first, 0f)
        assertTrue(peak(a.first) <= dbToGain(-0.3f) + 1e-6f)
    }

    // ---------- Jarvis commands ----------
    @Test fun genreBeatWithChordsAndBass() {
        val s = Song()
        val r = StudioCommands.run(s, "Jarvis make a trap beat with chords and a bassline in F minor")
        assertEquals(140f, s.bpm, 0f); assertEquals(Kit.Trap, s.kit); assertEquals(5, s.key); assertTrue(s.minor)
        assertTrue(s.drums[Pad.Kick.ordinal][0] > 0f); assertTrue(s.keys.isNotEmpty()); assertTrue(s.bass.isNotEmpty())
        assertTrue(r.said, r.said.startsWith("Trap beat at 140 BPM with chords and bass"))
        // every chord tone and bass note is in the key
        for (n in s.keys + s.bass) assertTrue("${noteName(n.pitch)} not in F minor", s.inKey(n.pitch))
    }

    @Test fun tempoSwingBarsAndKey() {
        val s = Song()
        StudioCommands.run(s, "set the tempo to 128"); assertEquals(128f, s.bpm, 0f)
        StudioCommands.run(s, "faster"); assertEquals(133f, s.bpm, 0f)
        StudioCommands.run(s, "swing 62"); assertEquals(0.62f, s.swing, 1e-6f)
        StudioCommands.run(s, "make it 8 bars"); assertEquals(8, s.bars)
        StudioCommands.run(s, "change the key to E flat major"); assertEquals(3, s.key); assertFalse(s.minor)
        StudioCommands.run(s, "transpose down 2"); assertEquals(1, s.key)
    }

    @Test fun drumPlacementAndClearing() {
        val s = Song().apply { bars = 1 }
        StudioCommands.run(s, "put the clap on 2 and 4")
        assertEquals(listOf(4, 12), (0 until 16).filter { s.drums[Pad.Clap.ordinal][it] > 0f })
        StudioCommands.run(s, "add open hats on the off beats")
        assertEquals(listOf(2, 6, 10, 14), (0 until 16).filter { s.drums[Pad.HatOpen.ordinal][it] > 0f })
        StudioCommands.run(s, "hi hats on every 8th")
        assertEquals(8, (0 until 16).count { s.drums[Pad.HatClosed.ordinal][it] > 0f })
        StudioCommands.run(s, "clear the clap"); assertTrue(s.drums[Pad.Clap.ordinal].all { it == 0f })
        assertEquals(4, s.drums[Pad.HatOpen.ordinal].count { it > 0f })
    }

    @Test fun mixerMovesByName() {
        val s = Song()
        StudioCommands.run(s, "more reverb on the keys"); assertEquals(0.30f, s.channels[CH_KEYS].reverb, 1e-5f)
        StudioCommands.run(s, "mute track 2"); assertTrue(s.channels[CH_AUDIO + 1].mute)
        StudioCommands.run(s, "unmute track two"); assertFalse(s.channels[CH_AUDIO + 1].mute)
        StudioCommands.run(s, "turn the bass down"); assertEquals(-3f, s.channels[CH_BASS].volume, 0f)
        StudioCommands.run(s, "solo the drums"); assertTrue(s.channels[CH_DRUMS].solo)
        StudioCommands.run(s, "mute the kick"); assertEquals(0f, s.padLevel[Pad.Kick.ordinal], 0f)
        StudioCommands.run(s, "pan track 1 left"); assertEquals(-0.6f, s.channels[CH_AUDIO].pan, 0f)
    }

    @Test fun eqByWords() {
        val s = Song()
        StudioCommands.run(s, "make the vocals brighter")
        assertEquals(3f, s.channels[CH_AUDIO].eq.bands[6].db, 0f)
        StudioCommands.run(s, "cut 300 hz on the bass")
        val b = s.channels[CH_BASS].eq.bands.first { it.hz == 300f }
        assertEquals(-3f, b.db, 0f); assertEquals(BandType.Bell, b.type)
        StudioCommands.run(s, "low cut on track 1 at 120")
        assertTrue(s.channels[CH_AUDIO].eq.bands[0].on); assertEquals(120f, s.channels[CH_AUDIO].eq.bands[0].hz, 0f)
        StudioCommands.run(s, "boost the lows a lot on the master"); assertEquals(6f, s.masterEq.bands[1].db, 0f)
        StudioCommands.run(s, "add some highs to the keys"); assertEquals(3f, s.channels[CH_KEYS].eq.bands[6].db, 0f)
        assertTrue(s.keys.isEmpty())      // not mistaken for "add keys"
        StudioCommands.run(s, "boost the lows on the kick"); assertEquals(3f, s.channels[CH_DRUMS].eq.bands[1].db, 0f)
        assertTrue(s.drums[Pad.Kick.ordinal].all { it == 0f })
        StudioCommands.run(s, "flat eq on track 1"); assertTrue(s.channels[CH_AUDIO].eq.flat)
    }

    @Test fun transportAndUnknown() {
        val s = Song()
        assertEquals(StudioCommands.Play, StudioCommands.run(s, "play").action)
        assertEquals(StudioCommands.Record(2), StudioCommands.run(s, "record on track 3").action)
        val u = StudioCommands.run(s, "what's the weather")
        assertFalse(u.changed); assertNull(u.action)
        assertNotNull(StudioCommands.keyIn(" in c sharp minor "))
        assertEquals(1 to true, StudioCommands.keyIn(" in c sharp minor "))
    }
}
