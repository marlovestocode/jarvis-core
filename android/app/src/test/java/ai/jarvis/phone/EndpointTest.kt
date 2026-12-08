package ai.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class EndpointTest {
    /** Feeds one level per 50 ms; returns the first call that is not Go, with when it came. */
    private fun run(e: Endpoint, levels: List<Float>): Pair<Endpoint.Call, Long> {
        levels.forEachIndexed { i, l -> val t = i * 50L; val c = e.feed(l, t); if (c != Endpoint.Call.Go) return c to t }
        return Endpoint.Call.Go to levels.size * 50L
    }

    @Test fun silenceIsDroppedNotSent() {
        val (call, at) = run(Endpoint(waitMs = 6000), List(200) { 0.02f })
        assertEquals(Endpoint.Call.Drop, call)
        assertEquals(6000L, at)
    }

    @Test fun speechThenPauseSends() {
        val e = Endpoint(quietMs = 1100)
        val (call, at) = run(e, List(10) { 0.02f } + List(30) { 0.5f } + List(60) { 0.02f })
        assertEquals(Endpoint.Call.Send, call)
        assertTrue(e.heard)
        assertEquals((40 + 22) * 50L, at)   // 1.1 s of quiet after the last word
    }

    @Test fun oneClickIsNotSpeech() {
        val (call, _) = run(Endpoint(waitMs = 2000), List(5) { 0.02f } + listOf(0.9f) + List(60) { 0.02f })
        assertEquals(Endpoint.Call.Drop, call)
    }

    @Test fun aSteadyHumRaisesTheFloor() {
        val e = Endpoint(waitMs = 3000)
        val (call, _) = run(e, List(100) { 0.1f })
        assertEquals(Endpoint.Call.Drop, call)
        assertTrue(e.floor > 0.08f)
    }

    @Test fun loudRoomStillEndsAfterSpeech() {
        // background at 0.15 never drops under a fixed 0.06; the end follows how loud the speech was instead
        val e = Endpoint()
        val (call, _) = run(e, List(40) { 0.08f } + List(30) { 0.9f } + List(60) { 0.15f })
        assertEquals(Endpoint.Call.Send, call)
    }

    @Test fun neverLongerThanTheCap() {
        val (call, at) = run(Endpoint(maxMs = 5000), List(200) { 0.6f })
        assertEquals(Endpoint.Call.Send, call)
        assertEquals(5000L, at)
    }
}
