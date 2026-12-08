package ai.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

// synthetic forecasts only
class LiveStatusTest {
    private fun h(hour: Int, rain: Int, cond: String = "Cloudy") = WidgetFeed.Hour(WidgetFeed.hourLabel("T%02d:".format(hour)), hour, 60, rain, cond)
    private fun day(vararg r: Int, from: Int = 13) = r.mapIndexed { i, x -> h(from + i, x) }

    @Test fun dryNoLiveUpdate() {
        assertNull(LiveStatus.weather(day(10, 20, 30, 50, 10, 0), emptyList(), showing = false))
    }

    @Test fun rainArrivingSaysWhenAndWhenItStops() {
        val w = LiveStatus.weather(day(10, 20, 70, 80, 30, 10), emptyList(), false)!!
        assertEquals(LiveStatus.Kind.Rain, w.kind)
        assertEquals(2, w.inHours)
        assertEquals("Rain around 3 PM", LiveStatus.title(w))
        assertEquals("70% chance · dry again by 5 PM", LiveStatus.text(w))
        assertEquals("Rain 3p", LiveStatus.chip(w))
        assertEquals(listOf(null, null, LiveStatus.Kind.Rain, LiveStatus.Kind.Rain, null, null), w.bar)
    }

    @Test fun rainFourHoursOutIsTooFar() {
        assertNull(LiveStatus.weather(day(10, 20, 30, 90), emptyList(), false))
    }

    @Test fun onceShowingItHoldsAtALowerChance() {
        val f = day(10, 50, 50, 10)
        assertNull(LiveStatus.weather(f, emptyList(), showing = false))
        assertEquals(1, LiveStatus.weather(f, emptyList(), showing = true)!!.inHours)
    }

    @Test fun rainNow() {
        val w = LiveStatus.weather(day(90, 90, 20), emptyList(), false)!!
        assertEquals("Rain now", LiveStatus.title(w))
        assertEquals("Rain", LiveStatus.chip(w))
    }

    @Test fun stormsBeatEarlierRain() {
        val f = listOf(h(13, 70), h(14, 20), h(15, 60, "Thunderstorms"), h(16, 30))
        val w = LiveStatus.weather(f, emptyList(), false)!!
        assertEquals(LiveStatus.Kind.Storm, w.kind)
        assertEquals("Storms around 3 PM", LiveStatus.title(w))
        assertEquals("Storm 3p", LiveStatus.chip(w))
    }

    @Test fun aWarningDrivesIt() {
        val tor = AlertWatch.Nws("Tornado Warning", "Extreme", "2026-12-08T21:30:00-05:00")
        val fog = AlertWatch.Nws("Dense Fog Advisory", "Minor", "")
        assertNull(LiveStatus.weather(day(0, 0), listOf(fog), false))
        val w = LiveStatus.weather(day(0, 0), listOf(fog, tor), false)!!
        assertEquals("Tornado Warning", LiveStatus.title(w))
        assertEquals("Tornado", LiveStatus.chip(w))
    }

    @Test fun startsFromThisHour() {
        assertEquals(listOf(14, 15), LiveStatus.ahead(day(0, 0, 0), 14).map { it.hour })
        assertEquals(3, LiveStatus.ahead(day(0, 0, 0), 9).size)   // not in the list: keep it all
    }

    @Test fun theTaskLineIsNeverTheStepsOwnWords() {
        assertEquals("Searching the web", LiveStatus.workLine("web_search · flights to Denver", false))
        assertEquals("Thinking", LiveStatus.workLine("Looking up Mom's address", false))
        assertEquals("Running a routine", LiveStatus.workLine("", true))
    }
}
