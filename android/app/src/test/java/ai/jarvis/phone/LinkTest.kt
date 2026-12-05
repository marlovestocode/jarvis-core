package ai.jarvis.phone

import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import java.net.ConnectException
import java.net.SocketTimeoutException
import kotlin.random.Random

class LinkTest {
    @Test fun backoffDoublesUpToTheCap() {
        val b = Backoff(baseMs = 1000, maxMs = 8000, jitter = 0.0)
        assertEquals(listOf(1000L, 2000L, 4000L, 8000L, 8000L), List(5) { b.next() })
    }

    @Test fun backoffResetStartsOver() {
        val b = Backoff(baseMs = 1000, maxMs = 30000, jitter = 0.0)
        repeat(4) { b.next() }
        b.reset()
        assertEquals(1000L, b.next())
    }

    @Test fun backoffJitterStaysInRange() {
        val b = Backoff(baseMs = 1000, maxMs = 30000, jitter = 0.2, random = Random(7))
        repeat(50) { b.reset(); val d = b.next(); assertTrue("$d", d in 800L..1200L) }
    }

    @Test fun downPcCountsAsUnreachable() {
        assertTrue(unreachable(ConnectException("refused")))
        assertTrue(unreachable(SocketTimeoutException()))
        assertTrue(unreachable(IOException("no route")))
        // tailscale serve is up but Jarvis is not: the proxy answers 502
        assertTrue(unreachable(ApiError(502, "Bad Gateway")))
        assertTrue(unreachable(ApiError(503, "x")))
        assertTrue(unreachable(ApiError(504, "x")))
    }

    @Test fun realAnswersAreNotUnreachable() {
        assertFalse(unreachable(ApiError(401, "locked")))
        assertFalse(unreachable(ApiError(423, "paused")))
        assertFalse(unreachable(ApiError(400, "bad")))
        assertFalse(unreachable(ApiError(0, "Enter the PC's Tailscale name")))
    }

    @Test fun retriesUntilThePcAnswers() = runBlocking {
        var calls = 0
        val wake = Channel<Unit>(Channel.CONFLATED)
        withTimeout(2000) { retryUntil(Backoff(baseMs = 1, maxMs = 4, jitter = 0.0), wake) { ++calls >= 4 } }
        assertEquals(4, calls)
    }

    @Test fun aWakeRetriesAtOnceInsteadOfWaitingOutTheBackoff() = runBlocking {
        var calls = 0
        val wake = Channel<Unit>(Channel.CONFLATED)
        val backoff = Backoff(baseMs = 60_000, maxMs = 60_000, jitter = 0.0)
        val job = launch { retryUntil(backoff, wake) { ++calls >= 2 } }
        while (calls < 1) kotlinx.coroutines.yield()
        wake.trySend(Unit)   // the network came back, or the app came to the front
        withTimeout(2000) { job.join() }
        assertEquals(2, calls)
    }

    @Test fun aWakeAlsoResetsTheBackoff() = runBlocking {
        var calls = 0
        val wake = Channel<Unit>(Channel.CONFLATED)
        val backoff = Backoff(baseMs = 1, maxMs = 60_000, jitter = 0.0)
        repeat(10) { backoff.next() }
        wake.trySend(Unit)
        withTimeout(2000) { retryUntil(backoff, wake) { ++calls >= 3 } }
        assertEquals(3, calls)
    }

    @Test fun aThrowingAttemptCountsAsAFailure() = runBlocking {
        var calls = 0
        val wake = Channel<Unit>(Channel.CONFLATED)
        withTimeout(2000) { retryUntil(Backoff(baseMs = 1, maxMs = 2, jitter = 0.0), wake) { if (++calls < 3) throw ConnectException("down"); true } }
        assertEquals(3, calls)
    }
}
