package ai.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Test

class OfflineTest {
    private val now = 1_800_000_000_000L
    private fun msg(id: Long, at: Long, queued: Boolean = true, mine: Boolean = true) = Msg(id, mine, "m$id", at, queued = queued)

    @Test fun lastSeenNamesTheAge() {
        assertEquals("not reached yet", lastSeenText(0L, now))
        assertEquals("last seen just now", lastSeenText(now - 20_000, now))
        assertEquals("last seen 12m ago", lastSeenText(now - 12 * 60_000, now))
        assertEquals("last seen 3h ago", lastSeenText(now - 3 * 3_600_000, now))
        assertEquals("last seen 2d ago", lastSeenText(now - 2 * 86_400_000L - 1, now))
        // a clock that moved backwards never reads as the future
        assertEquals("last seen just now", lastSeenText(now + 60_000, now))
    }

    @Test fun offlineLineCountsWaitingMessages() {
        assertEquals("PC offline" to "last seen 5m ago", offlineLine(now - 5 * 60_000, now, 0))
        assertEquals("PC offline" to "last seen 5m ago · 1 message waiting", offlineLine(now - 5 * 60_000, now, 1))
        assertEquals("PC offline" to "not reached yet · 3 messages waiting", offlineLine(0L, now, 3))
    }

    @Test fun dueQueuedKeepsOrderAndDropsOldOnes() {
        val chat = listOf(
            msg(1, now - QUEUE_TTL_MS - 1),         // too old to send unasked
            msg(2, now - 60_000),
            msg(3, now - 50_000, queued = false),   // already sent
            msg(4, now - 10_000),
        )
        assertEquals(listOf(2L, 4L), dueQueued(chat, now).map { it.id })
        assertEquals(emptyList<Msg>(), dueQueued(emptyList(), now))
    }
}
