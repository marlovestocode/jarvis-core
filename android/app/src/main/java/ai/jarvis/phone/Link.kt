package ai.jarvis.phone

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.channels.ReceiveChannel
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.random.Random

/** Wait times between tries to reach the PC: 1 s, 2 s, 4 s ... up to maxMs, each nudged a little so retries don't line up. */
class Backoff(private val baseMs: Long = 1000, private val maxMs: Long = 30_000, private val jitter: Double = 0.2, private val random: Random = Random.Default) {
    private var tries = 0
    fun next(): Long {
        val d = (baseMs shl tries.coerceAtMost(20)).coerceAtMost(maxMs)
        if (d < maxMs) tries++
        if (jitter <= 0.0) return d
        return (d * (1 + jitter * (random.nextDouble() * 2 - 1))).toLong().coerceAtLeast(1)
    }
    fun reset() { tries = 0 }
}

/**
 * The PC can't be reached right now, as opposed to the PC saying no. No network, a timeout or a refused connection, or a
 * 502/503/504: `tailscale serve` still answers when Jarvis itself is down, with a bad-gateway page.
 */
fun unreachable(e: Throwable): Boolean = if (e is ApiError) e.status in 502..504 else e is java.io.IOException

/**
 * Tries until [attempt] says the PC answered. Between tries it waits the backoff, or less when something is sent on [wake]
 * (the network changed, the app came to the front): then it tries at once and starts the backoff over.
 */
suspend fun retryUntil(backoff: Backoff, wake: ReceiveChannel<Unit>, attempt: suspend () -> Boolean) {
    while (true) {
        if (wake.tryReceive().isSuccess) backoff.reset()
        val ok = try { attempt() } catch (e: CancellationException) { throw e } catch (e: Exception) { false }
        if (ok) { backoff.reset(); return }
        if (withTimeoutOrNull(backoff.next()) { wake.receive() } != null) backoff.reset()
    }
}
