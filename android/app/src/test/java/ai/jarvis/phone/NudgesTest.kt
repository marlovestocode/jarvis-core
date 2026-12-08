package ai.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

// synthetic readings, places and times only
class NudgesTest {
    private val min = 60_000L
    private val now = 1_800_000_000_000L
    private fun pc(disk: Int? = 60) = WidgetFeed.Pc(50, 60, 20, 55, 40, "C:", disk, null, null, 0, 0)
    private fun every10(count: Int, load: Int?, temp: Int?) = (0 until count).map { Nudges.Sample(now - it * 10 * min, load, temp) }.reversed()
    private fun leave(inMin: Int, delay: Int) = WidgetSnapshot.Leave("Gym", now + inMin * min, 20, delay, false)
    private fun hour(h: Int, rain: Int) = WidgetFeed.Hour("${h}p", h, 50, rain, "Rain")

    @Test fun busyOnlyAfterAFullHourAbove90() {
        val hour = every10(7, 96, 70)
        assertTrue(Nudges.held(hour, now, 60 * min, 90) { it.load })
        assertFalse(Nudges.held(every10(4, 96, 70), now, 60 * min, 90) { it.load })   // only 30 minutes so far
        assertFalse(Nudges.held(hour.mapIndexed { i, s -> if (i == 3) s.copy(load = 70) else s }, now, 60 * min, 90) { it.load })
        assertFalse(Nudges.held(hour.filterIndexed { i, _ -> i !in 2..4 }, now, 60 * min, 90) { it.load })   // a 40-minute gap
        val n = Nudges.decide(now, hour, pc(), true, emptyList(), null, null)
        assertEquals(listOf(Nudges.Kind.Busy), n.map { it.kind })
        assertEquals("Your PC has been at 96% for an hour", n[0].title)
    }

    @Test fun hotAfter20MinutesAndFullDisk() {
        val n = Nudges.decide(now, every10(3, 40, 93), pc(disk = 97), true, emptyList(), null, null)
        assertEquals(setOf(Nudges.Kind.Hot, Nudges.Kind.Disk), n.map { it.kind }.toSet())
        assertTrue(Nudges.decide(now, every10(7, 99, 99), pc(), false, emptyList(), null, null).isEmpty())   // PC offline: nothing
    }

    @Test fun leaveEarlyNeedsTrafficCloseTimeAndAFreshSnapshot() {
        val n = Nudges.decide(now, emptyList(), null, false, emptyList(), leave(22, 14), now - 30 * min, leaveHour = 17)
        assertEquals(1, n.size)
        assertEquals("Leave in 22 min", n[0].title)
        assertTrue(n[0].text.startsWith("Traffic adds 14 min on the way to Gym."))
        assertFalse(n[0].public.contains("Gym"))
        assertTrue(Nudges.decide(now, emptyList(), null, false, emptyList(), leave(22, 4), now, 17).isEmpty())         // light traffic
        assertTrue(Nudges.decide(now, emptyList(), null, false, emptyList(), leave(45, 14), now, 17).isEmpty())        // not yet
        assertTrue(Nudges.decide(now, emptyList(), null, false, emptyList(), leave(22, 14), now - 3 * 60 * min, 17).isEmpty())   // old traffic
    }

    @Test fun rainInTheHourYouLeave() {
        val hours = listOf(hour(15, 10), hour(16, 20), hour(17, 70))
        val n = Nudges.decide(now, emptyList(), null, false, hours, leave(80, 0), now, leaveHour = 17)
        assertEquals(listOf(Nudges.Kind.Rain), n.map { it.kind })
        assertTrue(n[0].text.startsWith("70% chance around 5 PM"))
        assertTrue(Nudges.decide(now, emptyList(), null, false, hours, leave(80, 0), now, leaveHour = 16).isEmpty())
    }

    @Test fun limitsQuietHoursAndRepeats() {
        val busy = Nudges.Nudge(Nudges.Kind.Busy, "busy", "t", "x", "p")
        val go = Nudges.Nudge(Nudges.Kind.Leave, "leave|1", "t", "x", "p", urgent = true)
        assertEquals(1, Nudges.allow(listOf(busy), now, 14, emptyMap(), 0, 0, false, true, null).size)
        assertTrue(Nudges.allow(listOf(busy), now, 23, emptyMap(), 0, 0, false, true, null).isEmpty())          // quiet hours
        assertEquals(1, Nudges.allow(listOf(busy), now, 23, emptyMap(), 0, 0, false, false, null).size)         // quiet hours off
        assertTrue(Nudges.allow(listOf(busy), now, 14, mapOf("busy" to now - 60 * min), 0, 0, false, true, null).isEmpty())   // 3 h cooldown
        assertEquals(1, Nudges.allow(listOf(busy), now, 14, mapOf("busy" to now - 4 * 60 * min), 0, 0, false, true, null).size)
        assertTrue(Nudges.allow(listOf(busy), now, 14, emptyMap(), 6, 0, false, true, null).isEmpty())          // 6 a day
        assertTrue(Nudges.allow(listOf(busy), now, 14, emptyMap(), 0, now - 5 * min, false, true, null).isEmpty())   // 20-min gap
        assertTrue(Nudges.allow(listOf(busy), now, 14, emptyMap(), 0, 0, true, true, null).isEmpty())           // app open
        // a leave nudge less than an hour out goes even at 6 AM, with the app open, after other nudges; but only once
        assertEquals(listOf(go), Nudges.allow(listOf(busy, go), now, 6, emptyMap(), 6, now, true, true, now + 20 * min))
        assertTrue(Nudges.allow(listOf(go), now, 14, mapOf("leave|1" to now - 99 * min), 0, 0, false, true, now + 20 * min).isEmpty())
    }

    @Test fun storedFormsRoundTrip() {
        val s = listOf(Nudges.Sample(5, 91, null), Nudges.Sample(6, null, 88))
        assertEquals(s, Nudges.readSamples(s.joinToString(";") { "${it.at}:${it.load ?: ""}:${it.temp ?: ""}" }))
        assertEquals(mapOf("leave|170" to 9L, "busy" to 3L), Nudges.readSent("leave|170=9;busy=3"))
        assertTrue(Nudges.readSamples("").isEmpty())
        assertEquals(2, Nudges.keep(s, null, 7).size)
        assertTrue(Nudges.keep(s, null, 7 + 2 * 60 * min).isEmpty())
    }
}
