package ai.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

// synthetic weather only
class WidgetFeedTest {
    private fun feed(hours: List<WidgetFeed.Hour>, temp: Int = 41, feels: Int = 41, high: Int = 48, alerts: List<Pair<String, String>> = emptyList()) =
        WidgetFeed.Feed("Home", "°F", temp, feels, "Cloudy", high, 33, 12, hours, alerts, 0, null, false, "", emptyList(), 0, emptyList(), 0L, true)

    @Test fun hourLabels() {
        assertEquals("12a", WidgetFeed.hourLabel("2026-12-06T00:00"))
        assertEquals("9a", WidgetFeed.hourLabel("2026-12-06T09:00"))
        assertEquals("12p", WidgetFeed.hourLabel("2026-12-06T12:00"))
        assertEquals("3p", WidgetFeed.hourLabel("2026-12-06T15:00"))
    }

    @Test fun alertThenRainThenChange() {
        val hours = listOf(WidgetFeed.Hour("1p", 45, 10), WidgetFeed.Hour("2p", 44, 20), WidgetFeed.Hour("3p", 43, 70))
        val r = WidgetFeed.insights(feed(hours, alerts = listOf("Wind Advisory" to "")), prevTemp = 36, prevAt = 1L, tomorrowHigh = 56)
        assertEquals("Wind Advisory in effect", r[0])
        assertEquals("Rain likely around 3P, 70% chance", r[1])
        assertTrue(r[2].startsWith("Up 5° since"))
        assertEquals("Tomorrow warmer by 8°, high 56°", r[3])
    }

    @Test fun dryAndCalmStillSaysSomething() {
        val hours = listOf(WidgetFeed.Hour("1p", 45, 0), WidgetFeed.Hour("2p", 47, 0))
        val r = WidgetFeed.insights(feed(hours), prevTemp = null, prevAt = 0L, tomorrowHigh = null)
        assertEquals(listOf("Dry for the next 2 hours", "Peaks at 47° in the next hours"), r)
    }

    @Test fun groceryListIsFoundByName() {
        assertEquals("Groceries", WidgetSnapshot.groceryList(listOf("To do", "Groceries")))
        assertEquals("Costco shopping", WidgetSnapshot.groceryList(listOf("Packing", "Costco shopping")))
        assertNull(WidgetSnapshot.groceryList(listOf("To do", "Packing")))
    }
}
