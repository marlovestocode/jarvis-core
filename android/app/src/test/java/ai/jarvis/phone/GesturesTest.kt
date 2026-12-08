package ai.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.sin

class GesturesTest {
    // ---------- back tap: synthetic accelerometer at 200 a second (5 ms) ----------
    private data class S(val x: Float, val y: Float, val z: Float)

    /** A phone held in the hand, tilted toward you: gravity mostly down the long edge and through the back, a little tremor. */
    private fun held(n: Int, seed: Int = 0) = List(n) { i -> val j = 0.04f * sin((i + seed) * 0.7f); S(0.2f + j, 6.2f - j, 7.5f + j) }
    /** A tap on the back: a sharp jolt through the phone that rings down in ~15 ms. */
    private fun tap(base: S, k: Float = 5f) = listOf(k, -0.6f * k, 0.3f * k, -0.1f * k).map { S(base.x + 0.1f * it, base.y + 0.1f * it, base.z + it) }

    private fun count(d: BackTapDetector, samples: List<S>): Int {
        var fired = 0
        samples.forEachIndexed { i, s -> if (d.feed(s.x, s.y, s.z, i * 5L)) fired++ }
        return fired
    }

    private fun doubleTap(gapSamples: Int, k: Float = 5f): List<S> {
        val calm = held(100)
        return calm + tap(calm.last(), k) + held(gapSamples, 3) + tap(calm.last(), k) + held(200, 7)
    }

    @Test fun doubleTapFiresOnce() = assertEquals(1, count(BackTapDetector(), doubleTap(gapSamples = 46)))   // ~250 ms apart

    @Test fun oneTapDoesNothing() {
        val calm = held(100)
        assertEquals(0, count(BackTapDetector(), calm + tap(calm.last()) + held(300)))
    }

    @Test fun tapsTooFarApartDoNothing() = assertEquals(0, count(BackTapDetector(), doubleTap(gapSamples = 160)))   // ~820 ms

    @Test fun softTapsNeedLightTaps() {
        assertEquals(0, count(BackTapDetector(BackTapDetector.NORMAL), doubleTap(46, k = 2f)))
        assertEquals(1, count(BackTapDetector(BackTapDetector.LIGHT), doubleTap(46, k = 2f)))
    }

    @Test fun walkingNeverStartsOne() {
        // steps: a strong ~2 Hz sway on every axis, with the same taps mixed in
        val walk = List(600) { i -> val w = 2.5f * sin(i * 0.063f); S(0.2f + w, 6.2f + 0.8f * w, 7.5f + 1.2f * w) }.toMutableList()
        listOf(200, 246).forEach { at -> tap(walk[at], 5f).forEachIndexed { k, s -> walk[at + k] = s } }
        assertEquals(0, count(BackTapDetector(), walk))
    }

    @Test fun aKnockOnTheTableIsIgnored() {
        val flat = List(400) { S(0.02f, 0.03f, 9.81f) }.toMutableList()
        listOf(150, 200).forEach { at -> tap(flat[at]).forEachIndexed { k, s -> flat[at + k] = s } }
        assertEquals(0, count(BackTapDetector(), flat))
    }

    @Test fun aLongBumpIsNotATap() {
        val calm = held(100)
        val bump = List(30) { S(calm.last().x, calm.last().y, calm.last().z + 4f) }   // 150 ms push, like setting it down
        assertEquals(0, count(BackTapDetector(), calm + bump + held(40) + bump + held(200)))
    }

    @Test fun restsAfterADoubleTap() {
        val calm = held(100)
        val pair = tap(calm.last()) + held(46, 3) + tap(calm.last())
        // a second pair 300 ms later is inside the rest; after it, a third pair works again
        assertEquals(2, count(BackTapDetector(), calm + pair + held(60) + pair + held(400) + pair + held(100)))
    }

    // ---------- flip ----------
    private fun flip(d: FlipDetector, z: Float, from: Long, ms: Long, x: Float = 0.1f): Boolean {
        var down = d.down
        var t = from
        while (t < from + ms) { down = d.feed(x, 0.2f, z, t); t += 200 }
        return down
    }

    @Test fun faceDownAfterItSettles() {
        val d = FlipDetector()
        assertFalse(flip(d, 9.8f, 0, 1000))
        assertFalse(flip(d, -9.7f, 1000, 300))   // not yet: under 400 ms
        assertTrue(flip(d, -9.7f, 1300, 400))
        assertTrue(flip(d, -6.5f, 1700, 1000))   // a wobble on the table stays face down
        assertFalse(flip(d, 3f, 2700, 600))      // picked up
    }

    @Test fun onItsSideIsNotFaceDown() {
        val d = FlipDetector()
        assertFalse(flip(d, -8f, 0, 2000, x = 6f))
    }

    @Test fun oneReadingCanSayFaceDown() {
        val d = FlipDetector(downMs = 150)
        var t = 0L; var down = false
        repeat(6) { down = d.feed(0f, 0.1f, -9.8f, t); t += 40 }
        assertTrue(down)
    }
}
