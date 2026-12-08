package ai.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

// synthetic weather only
class InsightsTest {
    private fun w(hours: List<Hour>, days: List<Day>, alerts: List<Alert> = emptyList(), gusts: Int? = null) =
        Weather("Home", "F", "mph", 70, 70, 50, 5, gusts, "N", "clear", true, null, "", hours, days, alerts, 0L)
    private fun day(high: Int, rain: Int = 0, uv: Double = 3.0) = Day("2026-01-01", high, 50, "clear", rain, 10, uv, "07:30", "17:42")
    private fun hour(h: Int, rain: Int) = Hour("2026-01-01T%02d:00".format(h), 70, rain, "clear")

    @Test fun alertComesFirstThenRain() {
        val r = insights(w(listOf(hour(14, 0), hour(15, 60)), listOf(day(75)), listOf(Alert("Tornado Watch", "Severe", "", "21:00", "", ""))))
        assertEquals("Tornado Watch until 9 pm", r[0])
        assertEquals("Rain likely around 3 pm (60%)", r[1])
    }

    @Test fun dryAndBigSwingAndGusts() {
        val r = insights(w(listOf(hour(14, 0), hour(15, 5), hour(16, 0)), listOf(day(78), day(62)), gusts = 30))
        assertEquals(listOf("No rain expected for 3 hours", "Tomorrow 16° cooler", "Gusts to 30 mph"), r)
    }

    @Test fun atMostThree() {
        val r = insights(w(listOf(hour(14, 0), hour(15, 50)), listOf(day(90, uv = 9.0), day(70)), listOf(Alert("Heat Advisory", "Moderate", "", "", "", "")), gusts = 40))
        assertTrue(r.size == 3)
    }

    @Test fun nextSunEvent() {
        val x = w(emptyList(), listOf(day(70), day(70)))
        assertEquals("Sunrise 7:30 am", sunNext(x, 6 * 60))
        assertEquals("Sunset 5:42 pm", sunNext(x, 12 * 60))
        assertEquals("Sunrise 7:30 am tomorrow", sunNext(x, 20 * 60))
    }

    @Test fun facetsPutThePcLinesFirstAndSkipTheAlert() {
        val base = w(listOf(hour(14, 0), hour(15, 60)), listOf(day(75), day(70)), listOf(Alert("Tornado Watch", "Severe", "", "", "", "")))
        val f = glanceFacets(base.copy(glance = listOf("Leave by 5 to beat the rain")), 12 * 60)
        assertEquals("Leave by 5 to beat the rain", f[0])
        assertEquals("Rain likely around 3 pm (60%)", f[1])
        assertTrue(f.none { it.startsWith("Tornado") })
        assertTrue(f.contains("Feels 70° · humidity 50%"))
        assertTrue(f.contains("Sunset 5:42 pm"))
        assertTrue(f.contains("Tomorrow 70°, clear"))
        assertEquals(f.size, f.distinct().size)
    }
}
