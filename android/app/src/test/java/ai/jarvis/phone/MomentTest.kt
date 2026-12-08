package ai.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

// synthetic data only
class MomentTest {
    private val now = 1_000_000_000_000L
    private val min = 60_000L
    private val clock: (Long) -> String = { "t+${(it - now) / min}m" }
    private fun s(hour: Int, leaveIn: Long? = null, live: Boolean = false, active: Boolean = false, atHome: Boolean? = null, resident: Boolean = false) =
        MomentSignals(hour, now, leaveIn?.let { now + it }, live, active, atHome, resident)

    @Test fun nightIsWindDown() {
        assertEquals(Moment.WindDown, Moments.pick(s(21)))
        assertEquals(Moment.WindDown, Moments.pick(s(2, live = true, active = true, atHome = true)))
        assertEquals(Moment.Morning, Moments.pick(s(5)))
    }

    @Test fun morningUntilTenOrUntilTheDriveBeforeNoon() {
        assertEquals(Moment.Morning, Moments.pick(s(9, live = true, active = true, atHome = true)))
        assertEquals(Moment.Day, Moments.pick(s(10)))
        assertEquals(Moment.Morning, Moments.pick(s(11, leaveIn = 90 * min)))
        assertEquals(Moment.Day, Moments.pick(s(11, leaveIn = 5 * 60 * min)))
        assertEquals(Moment.Day, Moments.pick(s(13, leaveIn = 30 * min)))
    }

    @Test fun deskNeedsALiveBusyPcAndNotBeingAway() {
        assertEquals(Moment.Desk, Moments.pick(s(14, live = true, active = true, atHome = true)))
        assertEquals(Moment.Desk, Moments.pick(s(14, live = true, active = true, atHome = null)))
        assertEquals(Moment.Day, Moments.pick(s(14, live = true, active = true, atHome = false)))
        assertEquals(Moment.Day, Moments.pick(s(14, live = true, active = false, atHome = true)))
        assertEquals(Moment.Day, Moments.pick(s(14, live = false, active = true, atHome = true)))
        assertEquals(Moment.Day, Moments.pick(s(14, live = true, active = true, atHome = true, resident = true)))
    }

    @Test fun activeFromRecentCpuOrAHotReading() {
        assertTrue(Moments.active(listOf(2, 3, 30, 25, 20, 18), false))
        assertTrue(!Moments.active(listOf(40, 40, 3, 4, 5, 2), false))
        assertTrue(!Moments.active(listOf(50), false))
        assertTrue(Moments.active(emptyList(), true))
    }

    @Test fun aPinHoldsOnlyWhileTheAutomaticViewIsTheSame() {
        val pin = Moments.pin(Moment.Day, Moment.Desk)
        assertEquals(Moment.Day, Moments.pinned(pin, Moment.Desk))
        assertNull(Moments.pinned(pin, Moment.WindDown))
        assertNull(Moments.pinned(null, Moment.Desk))
        assertNull(Moments.pinned("bogus@desk", Moment.Desk))
    }

    @Test fun orderOnlyMovesBlocks() {
        Moment.entries.forEach { m -> assertEquals(Moments.Block.entries.toSet(), (Moments.situation(m) + Moments.feeds(m)).toSet()) }
        assertEquals(Moments.Block.PcAlerts, Moments.situation(Moment.Desk).first())
        assertEquals(Moments.Block.Lists, Moments.feeds(Moment.WindDown).first())
    }

    private fun hour(t: String, temp: Int, rain: Int, cond: String = "clear") = Hour(t, temp, rain, cond)
    private fun w(hours: List<Hour>, days: List<Day> = emptyList()) =
        Weather("Home", "F", "mph", 50, 50, 50, 5, null, "N", "Clear", false, null, "", hours, days, emptyList(), now)
    private fun day(high: Int, rain: Int, cond: String = "cloudy") = Day("2026-01-02", high, 40, cond, rain, 10, 2.0, "07:00", "17:30")

    @Test fun driveCardWithTrafficAndRainInTheLeaveHour() {
        val leave = WidgetSnapshot.Leave("Work", now + 40 * min, 25, 8, false)
        val wx = w(listOf(hour("2026-01-01T08:00", 48, 10), hour("2026-01-01T09:00", 47, 70, "Rain")))
        val l = Moments.drive(leave, wx, now, clock) { "2026-01-01T09" }!!
        assertEquals(listOf(MomentLine.Kind.Leave, MomentLine.Kind.Traffic, MomentLine.Kind.Rain), l.map { it.kind })
        assertEquals("Leave by t+40m for Work", l[0].text)
        assertEquals("25 min drive", l[0].sub)
        assertEquals("70% chance of rain", l[2].text)
    }

    @Test fun noDriveCardWithoutASoonLeaveBy() {
        assertNull(Moments.drive(null, null, now, clock) { "" })
        assertNull(Moments.drive(WidgetSnapshot.Leave("Work", now + 4 * 60 * min, 25, 0, false), null, now, clock) { "" })
        // light traffic and a dry hour leave just the leave-by line
        assertEquals(1, Moments.drive(WidgetSnapshot.Leave("", now + 20 * min, null, 2, false), null, now, clock) { "" }!!.size)
    }

    @Test fun windDownTonightTomorrowFirstThingRemindersPc() {
        val wx = w(listOf(hour("2026-01-01T22:00", 45, 0), hour("2026-01-02T03:00", 39, 40), hour("2026-01-02T05:00", 38, 10)), listOf(day(50, 0), day(58, 60)))
        val trip = TripInfo(null, Commute("Dentist", now + 11 * 60 * min, now + 10 * 60 * min + 35 * min, 20, 0))
        val l = Moments.windDown(wx, trip, listOf("Take the trash out", "Grab the mail"), listOf("CPU" to 93), now, 22, clock)
        assertEquals(listOf(MomentLine.Kind.Tonight, MomentLine.Kind.Tomorrow, MomentLine.Kind.First, MomentLine.Kind.Reminders, MomentLine.Kind.Pc), l.map { it.kind })
        assertEquals("Down to 38° by 5 am", l[0].text)
        assertEquals("Rain likely around 3 am (40%)", l[0].sub)
        assertEquals("High 58°, cloudy", l[1].text)
        assertEquals("60% chance of rain", l[1].sub)
        assertEquals("Dentist at t+660m", l[2].text)
        assertEquals("and 1 more", l[3].sub)
        assertEquals("Still working hard: CPU 93%", l[4].text)
    }

    @Test fun afterMidnightTomorrowIsToday() {
        val wx = w(listOf(hour("2026-01-02T02:00", 40, 0)), listOf(day(61, 0, "sunny"), day(70, 0)))
        val t = Moments.windDown(wx, null, emptyList(), emptyList(), now, 1, clock).single { it.kind == MomentLine.Kind.Tomorrow }
        assertEquals("Later today", t.label)
        assertEquals("High 61°, sunny", t.text)
    }

    @Test fun windDownSaysNothingItDoesNotKnow() {
        assertTrue(Moments.windDown(null, null, emptyList(), emptyList(), now, 22, clock).isEmpty())
        // an event that already started, or one more than 18 hours out, isn't "first thing"
        val past = TripInfo(null, Commute("Gym", now - min, null, null, 0))
        val far = TripInfo(null, Commute("Gym", now + 20 * 60 * min, null, null, 0))
        assertTrue(Moments.windDown(null, past, emptyList(), emptyList(), now, 22, clock).isEmpty())
        assertTrue(Moments.windDown(null, far, emptyList(), emptyList(), now, 22, clock).isEmpty())
    }

    @Test fun quickQuestionsFollowTheMoment() {
        assertEquals("How's my drive looking?", Moments.quick(Moment.Morning, false).first().second)
        assertEquals("What's my PC busy with?", Moments.quick(Moment.Desk, false).first().second)
        assertEquals(Moments.quick(Moment.Day, true), Moments.quick(Moment.Desk, true))
        assertEquals("What's on tomorrow?", Moments.quick(Moment.WindDown, false).first().second)
    }
}
