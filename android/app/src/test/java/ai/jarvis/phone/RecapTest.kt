package ai.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.ZoneId
import java.time.ZonedDateTime

class RecapTest {
    private val zone = ZoneId.of("America/Chicago")
    /** Sunday Dec 6 2026, 7 PM in Chicago. */
    private val now = ZonedDateTime.of(2026, 12, 6, 19, 0, 0, 0, zone).toInstant().toEpochMilli()
    private fun at(daysAgo: Int, hour: Int) = ZonedDateTime.of(2026, 12, 6, hour, 0, 0, 0, zone).minusDays(daysAgo.toLong()).toInstant().toEpochMilli()
    private fun ask(t: Long, s: String) = Line(t, true, s)
    private fun reply(t: Long, s: String, web: Boolean = false) = Line(t, false, s, sources = if (web) listOf(Source("t", "site.com", "https://site.com", 1)) else emptyList())

    private val convos = listOf(
        Convo("a", listOf(ask(at(0, 18), "Will it rain tonight?"), reply(at(0, 18), "No."), ask(at(0, 19) - 60_000, "How's my PC doing"), reply(at(0, 19) - 60_000, "Fine.", web = true))),
        Convo("b", listOf(ask(at(2, 20), "What's the weather tomorrow"), reply(at(2, 20), "Sunny."), ask(at(2, 21), "📷 What plant is this"), reply(at(2, 21), "A fern."))),
        Convo("c", listOf(ask(at(2, 19), "Add milk to my grocery list"), Line(at(2, 19), false, "Couldn't reach the PC.", notice = true))),
        // the week before: two questions
        Convo("old", listOf(ask(at(9, 10), "hello"), ask(at(10, 10), "news today"))),
    )

    @Test fun countsTheLastSevenDaysAndTheWeekBefore() {
        val w = Recap.build(convos, emptyList(), emptyList(), now, zone)
        assertTrue(w.history)
        assertEquals(5, w.asked)
        assertEquals(3, w.chats)
        assertEquals(2, w.askedBefore)
        assertEquals("3 more than the week before", Recap.change(w))
        assertEquals(listOf("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"), w.dayNames)
        assertEquals(listOf(0, 0, 0, 0, 3, 0, 2), w.days)
        assertEquals("Friday", w.busiest)
        assertEquals("evenings", w.partOfDay)
        assertEquals("Busiest on Friday, mostly in the evenings", Recap.rhythm(w))
        assertEquals(1, w.photos)
        assertEquals(1, w.lookedUp)
    }

    @Test fun topicsBiggestFirst() {
        val w = Recap.build(convos, emptyList(), emptyList(), now, zone)
        assertEquals(Recap.Topic.Weather to 2, w.topics.first())
        assertTrue(w.topics.contains(Recap.Topic.Pc to 1))
        assertTrue(w.topics.contains(Recap.Topic.Lists to 1))
        assertTrue(w.topics.contains(Recap.Topic.Photo to 1))
    }

    @Test fun topicWords() {
        assertEquals(Recap.Topic.Reminders, Recap.topicOf("remind me to call mom when I get home"))
        assertEquals(Recap.Topic.Travel, Recap.topicOf("How's traffic to work"))
        assertEquals(Recap.Topic.Media, Recap.topicOf("play some jazz"))
        assertNull(Recap.topicOf("display the time"))   // whole words only
        assertNull(Recap.topicOf("tell me a joke"))
    }

    @Test fun noHistoryMeansUnknownNotZero() {
        val w = Recap.build(null, emptyList(), emptyList(), now, zone)
        assertFalse(w.history)
        assertNull(Recap.change(w))
        assertTrue(w.quiet)
    }

    @Test fun tieHasNoBusiestDay() {
        val w = Recap.build(listOf(Convo("x", listOf(ask(at(1, 9), "a"), ask(at(0, 9), "b")))), emptyList(), emptyList(), now, zone)
        assertNull(w.busiest)
        assertNull(w.partOfDay)   // fewer than three questions
        assertNull(Recap.rhythm(w))
    }

    @Test fun handledCountsTallyAndTasksInsideTheWeek() {
        val did = listOf(Recap.Did.ReminderFired to at(1, 8), Recap.Did.ReminderFired to at(3, 8), Recap.Did.Nudge to at(2, 8), Recap.Did.Nudge to at(8, 8))
        val tasks = listOf(
            AgentSummary("task1", "Plan Saturday", "done", false, 3, 3, at(1, 12)),
            AgentSummary("task2", "Find a flight", "planned", true, 0, 2, at(0, 12)),
            AgentSummary("task3", "Old one", "done", false, 2, 2, at(12, 12)),
        )
        val w = Recap.build(emptyList(), did, tasks, now, zone)
        assertEquals(2, w.did[Recap.Did.ReminderFired])
        assertEquals(1, w.did[Recap.Did.Nudge])
        assertEquals(1, w.tasksDone)
        assertEquals(1, w.tasksPlanned)
        val h = Recap.handled(w)
        assertEquals("Reminders went off at the right moment" to 2, h.first())
        assertTrue(h.contains("Heads-up about traffic, rain or your PC" to 1))
        assertTrue(h.contains("Agent task finished" to 1))
    }

    @Test fun changeIsCalmForSmallMoves() {
        val w = Recap.build(convos, emptyList(), emptyList(), now, zone).copy(asked = 21, askedBefore = 20)
        assertEquals("About the same as the week before", Recap.change(w))
        assertEquals("5 fewer than the week before", Recap.change(w.copy(asked = 15)))
    }

    @Test fun tallyRoundTripsAndForgetsOldOnes() {
        val list = Recap.addDid(listOf(Recap.Did.Nudge to now - 20 * Recap.DAY, Recap.Did.ReminderSet to now - Recap.DAY), Recap.Did.WeatherAlert, 2, now)
        assertEquals(listOf(Recap.Did.ReminderSet to now - Recap.DAY, Recap.Did.WeatherAlert to now, Recap.Did.WeatherAlert to now), list)
        assertEquals(list, Recap.readDid(Recap.writeDid(list)))
        assertEquals(emptyList<Pair<Recap.Did, Long>>(), Recap.readDid("zz:1;nd:x;;garbage"))
    }

    @Test fun sundayEveningOncePerWeek() {
        val key = Recap.dueWeek(now, null, zone)
        assertEquals("2026-W49", key)
        assertNull(Recap.dueWeek(now, key, zone))
        assertNull(Recap.dueWeek(at(0, 17), null, zone))   // before 6 PM
        assertNull(Recap.dueWeek(at(0, 22), null, zone))   // 10 PM and later is quiet
        assertNull(Recap.dueWeek(at(1, 19), null, zone))   // Saturday
    }

    @Test fun noticeCarriesOnlyCounts() {
        assertEquals("See what you asked Jarvis this week.", Recap.noticeText(emptyMap()))
        assertEquals("1 reminder and 3 heads-ups handled. See what you asked this week.",
            Recap.noticeText(mapOf(Recap.Did.ReminderFired to 1, Recap.Did.Nudge to 2, Recap.Did.WeatherAlert to 1)))
    }

    @Test fun spanNamesTheSevenDays() {
        assertEquals("Nov 30 – Dec 6", Recap.span(Recap.build(null, emptyList(), emptyList(), now, zone), zone))
    }
}
