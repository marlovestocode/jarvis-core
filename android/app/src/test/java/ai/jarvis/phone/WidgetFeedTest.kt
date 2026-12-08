package ai.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

// synthetic weather, PC numbers and headlines only
class WidgetFeedTest {
    private fun h(hour: Int, temp: Int, rain: Int) = WidgetFeed.Hour(WidgetFeed.hourLabel("2026-12-06T%02d:00".format(hour)), hour, temp, rain, "")
    private fun st(t: String, src: String, new: Boolean = false) = WidgetFeed.Story(t, src, "1h", "", new, 60)
    private fun feed(
        hours: List<WidgetFeed.Hour> = emptyList(), alerts: List<Pair<String, String>> = emptyList(), gusts: Int? = null,
        pc: WidgetFeed.Pc? = null, pcUp: Boolean = true, stories: List<WidgetFeed.Story> = emptyList(), more: List<WidgetFeed.Section> = emptyList(), newCount: Int = 0,
    ) = WidgetFeed.Feed(
        "Home", "°F", 41, 41, "Cloudy", 60, 8, gusts, "NW", null, "", hours,
        listOf(WidgetFeed.Day("Today", 48, 33, 10, null, "Cloudy", null, "07:12", "16:41", null)), alerts, 0,
        pc, pcUp, "Top", stories, more, newCount, null, 0L, 1L, true,
    )

    @Test fun daylightFromSunriseAndSunset() {
        assertTrue(WidgetFeed.daylight("07:12", "16:41", 12 * 60))
        assertTrue(!WidgetFeed.daylight("07:12", "16:41", 7 * 60 + 11))
        assertTrue(WidgetFeed.daylight("07:12", "16:41", 7 * 60 + 12))
        assertTrue(!WidgetFeed.daylight("07:12", "16:41", 16 * 60 + 41))
        assertTrue(!WidgetFeed.daylight("2026-12-06T07:12", "2026-12-06T16:41", 22 * 60))
        assertTrue(WidgetFeed.daylight("", "", 2 * 60))
    }

    @Test fun isDayPrefersThePcsFlag() {
        val j = org.json.JSONObject("""{"weather":{"current":{"temp":40,"conditions":"Clear","isDay":false},"days":[{"date":"2026-12-06","sunrise":"00:00","sunset":"23:59"}]}}""")
        val f = WidgetFeed.parse(j, null, true)
        assertTrue(!f.isDay)
        assertEquals(Sky.Clear, f.sky)
    }

    @Test fun hourLabels() {
        assertEquals("12a", WidgetFeed.hourLabel("2026-12-06T00:00"))
        assertEquals("9a", WidgetFeed.hourLabel("2026-12-06T09:00"))
        assertEquals("12p", WidgetFeed.hourLabel("2026-12-06T12:00"))
        assertEquals("3p", WidgetFeed.hourLabel("2026-12-06T15:00"))
        assertEquals("7:12 AM", WidgetFeed.clock24("07:12"))
        assertEquals("4:41 PM", WidgetFeed.clock24("16:41"))
    }

    @Test fun rainStoryNamesStartEndAndPeak() {
        val f = feed(listOf(h(13, 45, 10), h(14, 44, 50), h(15, 43, 90), h(16, 42, 60), h(17, 41, 10)))
        assertEquals(WidgetWords.Rain(1, 3, 2), WidgetWords.rain(f.hours))
        assertEquals("Rain from 2 PM, heaviest at 3 PM.", WidgetWords.rainLine(f, short = true))
        assertTrue(WidgetWords.weatherStory(f).startsWith("Dry until 2 PM, then rain until 5 PM, heaviest around 3 PM (90%)."))
    }

    @Test fun dryAndCalmStillSaysSomething() {
        val f = feed(listOf(h(13, 45, 0), h(14, 47, 0)))
        assertNull(WidgetWords.rainLine(f))
        assertEquals("Dry for the next 2 hours.", WidgetWords.weatherFacts(f).first().text)
        assertTrue(WidgetWords.weatherStory(f).startsWith("Dry for the next 2 hours, topping out near 47°."))
    }

    @Test fun alertLeadsTheFacts() {
        val f = feed(listOf(h(13, 45, 0)), alerts = listOf("Wind Advisory" to ""))
        assertEquals(WidgetWords.Fact("alert", "Wind Advisory in effect."), WidgetWords.weatherFacts(f).first())
        assertTrue(WidgetWords.weatherShort(f).startsWith("Wind Advisory."))
    }

    @Test fun pcLineFlagsHeatAndOtherwiseIsCalm() {
        val calm = WidgetFeed.Pc(10, 50, 5, 45, 40, "C", 50, 1000, 100, 3600, 60)
        assertTrue(WidgetWords.pcLine(feed(pc = calm)).startsWith("All calm"))
        assertEquals("GPU hot at 86°.", WidgetWords.pcLine(feed(pc = calm.copy(gpuTemp = 86))))
        assertTrue(WidgetWords.pcLine(feed(pc = calm, pcUp = false)).startsWith("Jarvis isn't answering"))
    }

    @Test fun newsCountsOutletsAndNewStories() {
        val a = st("Storm closes mountain highway overnight", "AP", new = true)
        val b = st("Mountain highway closes as storm hits overnight", "Reuters", new = true)
        val c = st("Chip maker posts record quarter", "Verge")
        val out = WidgetWords.outlets(listOf(a, b, c))
        assertEquals(2, out[a.title]); assertEquals(1, out[c.title])
        val f = feed(stories = listOf(a, c), more = listOf(WidgetFeed.Section("World", listOf(b))), newCount = 2)
        assertEquals("2 new stories in Top and World. The lead story is in 2 outlets.", WidgetWords.newsBrief(f))
    }

    @Test fun widgetPlacesSplitIntoScreenAndName() {
        assertEquals("list+" to "Costco shopping", WidgetNav.split("list+:Costco shopping"))
        assertEquals("news" to "U.S.", WidgetNav.split("news:U.S."))
        assertEquals("weather" to "", WidgetNav.split("weather"))
    }

    @Test fun tripLineCountsDaysAndSaysWhen() {
        val z = java.time.ZoneId.of("America/Chicago")
        fun at(d: Int, h: Int, m: Int = 0) = java.time.ZonedDateTime.of(2026, 12, d, h, m, 0, 0, z).toInstant().toEpochMilli()
        val now = at(6, 21)
        val t = WidgetSnapshot.Trip("Lake", at(11, 6), at(11, 15), 550, 0, 2, "")
        assertEquals(5L, WidgetWords.daysTo(t.leaveAt, now, z))
        assertEquals("Leave Friday by 6:00 AM. 9 h 10 m drive, 2 stops.", WidgetWords.tripLine(t, now, z))
        assertEquals("Leave tomorrow by 6:00 AM. 45 min drive. +12 min traffic.", WidgetWords.tripLine(t.copy(leaveAt = at(7, 6), travelMin = 45, stops = 0, delayMin = 12), now, z))
    }

    @Test fun groceryListIsFoundByName() {
        assertEquals("Groceries", WidgetSnapshot.groceryList(listOf("To do", "Groceries")))
        assertEquals("Costco shopping", WidgetSnapshot.groceryList(listOf("Packing", "Costco shopping")))
        assertNull(WidgetSnapshot.groceryList(listOf("To do", "Packing")))
    }
}
