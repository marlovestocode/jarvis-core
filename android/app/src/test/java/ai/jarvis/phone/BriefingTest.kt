package ai.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

// synthetic data only
class BriefingTest {
    private val now = 1_000_000_000_000L
    private val clock: (Long) -> String = { "t+${(it - now) / 60_000}m" }
    private fun w(hours: List<Hour>, alerts: List<Alert> = emptyList()) =
        Weather("Home", "F", "mph", 52, 52, 50, 5, null, "N", "Partly cloudy", true, null, "", hours, listOf(Day("2026-01-01", 68, 45, "clear", 0, 10, 3.0, "07:00", "17:30")), alerts, now)
    private fun hour(h: Int, rain: Int) = Hour("2026-01-01T%02d:00".format(h), 55, rain, "clear")
    private fun brief(w: Weather? = null, trip: TripInfo? = null, news: List<Story> = emptyList(), flags: List<Notice> = emptyList(), msgs: List<Msg> = emptyList(), linked: Boolean? = true) =
        dailyBriefing(w, trip, news, flags, msgs, linked, now, clock)

    @Test fun weatherLeadsWithRainTiming() {
        val l = brief(w(listOf(hour(7, 0), hour(8, 10), hour(15, 60)))).first()
        assertEquals(BriefLine.Kind.Weather, l.kind)
        assertEquals(listOf("52° and partly cloudy, high 68°", "Rain likely around 3 pm (60%)"), l.lines)
    }

    @Test fun alertBeatsRain() {
        val l = brief(w(listOf(hour(7, 0), hour(15, 60)), listOf(Alert("Wind Advisory", "Moderate", "", "", "", "")))).first()
        assertEquals("Wind Advisory", l.lines[1])
    }

    @Test fun dryDaySaysSo() {
        assertEquals("No rain expected", brief(w(listOf(hour(7, 0), hour(8, 0)))).first().lines[1])
    }

    @Test fun calendarFromCommuteOnlyWhenAhead() {
        val c = Commute("Dentist", now + 90 * 60_000, now + 60 * 60_000, 20, 5)
        val l = brief(trip = TripInfo(null, c)).single { it.kind == BriefLine.Kind.Calendar }
        assertEquals(listOf("Dentist at t+90m", "Leave by t+60m · 5 min of traffic · 20 min drive"), l.lines)
        assertTrue(brief(trip = TripInfo(null, c.copy(start = now - 60_000))).none { it.kind == BriefLine.Kind.Calendar })
    }

    @Test fun twoHeadlines() {
        val l = brief(news = listOf(Story("A", "s", "", ""), Story("B", "s", "", ""), Story("C", "s", "", ""))).single { it.kind == BriefLine.Kind.News }
        assertEquals(listOf("A", "B"), l.lines)
    }

    @Test fun flaggedKeepsOnlyRealFlagsFromTheNight() {
        val flags = listOf(
            Notice("PC hit its limit", "CPU 97%", "pcspike", now - 3 * 3_600_000L),
            Notice("Warmer now", "55°, up 3°", "weather", now - 60_000),          // routine, not a flag
            Notice("New alert", "Frost Advisory", "alerts", now - 20 * 3_600_000L), // too old
        )
        val msgs = listOf(Msg(1, false, "**Reminder:** take the trash out", now - 3_600_000L, notice = true), Msg(2, false, "hi", now, notice = false))
        val l = brief(flags = flags, msgs = msgs).single { it.kind == BriefLine.Kind.Flagged }
        assertEquals("Flagged overnight · 2", l.label)
        assertEquals(listOf("t+-60m · Reminder: take the trash out", "t+-180m · PC hit its limit: CPU 97%"), l.lines)
    }

    @Test fun quietNightOnlyOnceThePcAnswered() {
        assertEquals(listOf("Nothing. A quiet night."), brief().single { it.kind == BriefLine.Kind.Flagged }.lines)
        assertTrue(brief(linked = null).isEmpty())
    }

    @Test fun morningOnly() {
        assertTrue(briefingHours(5) && briefingHours(11))
        assertTrue(!briefingHours(4) && !briefingHours(12))
    }
}
