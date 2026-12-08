package ai.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.ZoneId
import java.time.ZonedDateTime

class BellTest {
    private val zone = ZoneId.of("America/Chicago")
    private val day = 24 * 3_600_000L
    private fun sent(id: String, at: Long, mute: String? = "nudge:rain", until: Long = 0L, back: Boolean = false) =
        Sent(id, BellSource.Nudge, "Rain at 5", "Take a jacket", at, "weather", mute, "Rain on your way out", 4401, until, back)

    @Test fun addPutsNewestFirstAndReplacesSameId() {
        val log = BellLog.add(BellLog.add(listOf(sent("a", 1000)), sent("b", 2000), 3000), sent("a", 2500), 3000)
        assertEquals(listOf("a", "b"), log.map { it.id })
        assertEquals(2500L, log.first().at)
    }

    @Test fun keepsTwoWeeksAndAHundred() {
        val now = 30 * day
        val old = sent("old", now - 15 * day)
        assertTrue(BellLog.add(listOf(old), sent("new", now), now).none { it.id == "old" })
        val many = (1..150).fold(emptyList<Sent>()) { l, i -> BellLog.add(l, sent("s$i", now - 150 + i), now) }
        assertEquals(BellLog.KEEP, many.size)
        assertEquals("s150", many.first().id)
    }

    @Test fun snoozedHideUntilTheyComeBackOnTop() {
        val now = 10 * day
        val log = BellLog.snooze(listOf(sent("a", now - 100), sent("b", now - 50)), "a", now + 3_600_000L)
        assertEquals(listOf("b"), BellLog.visible(log, now).map { it.id })
        assertEquals(listOf("a"), BellLog.pending(log, now).map { it.id })
        val later = now + 3_600_001L
        assertEquals(listOf("a", "b"), BellLog.visible(log, later).map { it.id })
        assertEquals(listOf("a"), BellLog.due(log, later).map { it.id })
        assertTrue(BellLog.due(log.map { it.copy(back = true) }, later).isEmpty())
    }

    @Test fun morningMeansTheComing8am() {
        val early = ZonedDateTime.of(2026, 12, 8, 6, 30, 0, 0, zone).toInstant().toEpochMilli()
        assertEquals(ZonedDateTime.of(2026, 12, 8, 8, 0, 0, 0, zone).toInstant().toEpochMilli(), BellLog.until(SnoozeFor.Morning, early, zone))
        val evening = ZonedDateTime.of(2026, 12, 8, 21, 0, 0, 0, zone).toInstant().toEpochMilli()
        assertEquals(ZonedDateTime.of(2026, 12, 9, 8, 0, 0, 0, zone).toInstant().toEpochMilli(), BellLog.until(SnoozeFor.Morning, evening, zone))
        assertEquals(early + 3 * 3_600_000L, BellLog.until(SnoozeFor.ThreeHours, early, zone))
    }

    @Test fun muteDropsTheKindAndRemembersItsWords() {
        val log = listOf(sent("a", 1), sent("b", 2, mute = "nudge:hot"), sent("c", 3))
        val (left, muted) = BellLog.mute(log, emptyMap(), "nudge:rain", "Rain on your way out")
        assertEquals(listOf("b"), left.map { it.id })
        assertEquals(mapOf("nudge:rain" to "Rain on your way out"), muted)
    }

    @Test fun roundTripsThroughJson() {
        val log = listOf(sent("a", 5, until = 9, back = true), Sent("r", BellSource.Reminder, "Milk", "When you get home", 7, null, null))
        assertEquals(log, BellLog.read(BellLog.write(log)))
        val m = mapOf("nws:heat advisory" to "Heat Advisory alerts")
        assertEquals(m, BellLog.readMuted(BellLog.writeMuted(m)))
        assertTrue(BellLog.read("not json").isEmpty())
        assertFalse(BellLog.read(null).isNotEmpty())
    }
}
