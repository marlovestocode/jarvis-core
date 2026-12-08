package ai.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

// synthetic data only
class ComfortTest {
    private fun hour(h: Int, temp: Int, rain: Int = 0, cond: String = "clear") = Hour("2026-01-01T%02d:00".format(h), temp, rain, cond)
    private fun w(hours: List<Hour>, temp: Int? = hours.firstOrNull()?.temp, feels: Int? = temp, unit: String = "°F") =
        Weather("Home", unit, "mph", temp, feels, 50, 5, null, "N", "Clear", true, null, "", hours, emptyList(), emptyList(), 0L)
    /** Hours from h0 on, one temperature each. */
    private fun day(h0: Int, vararg temps: Int) = temps.mapIndexed { i, t -> hour(h0 + i, t) }

    @Test fun bandsByFeltTemperature() {
        assertEquals(Comfort.Tier.Bundle, Comfort.Tier.of(20))
        assertEquals(Comfort.Tier.Coat, Comfort.Tier.of(32))
        assertEquals(Comfort.Tier.Hoodie, Comfort.Tier.of(58))
        assertEquals(Comfort.Tier.Tee, Comfort.Tier.of(72))
        assertEquals(Comfort.Tier.Hot, Comfort.Tier.of(95))
    }

    @Test fun headlineNamesTheFirstChange() {
        // 72 until 3 pm, then 58 from 6 pm (66 in between)
        val f = Comfort.forecast(w(day(12, 72, 72, 72, 66, 66, 66, 58, 58, 58, 58)), 0)!!
        assertEquals("T-shirt weather now, long-sleeve weather by 3 pm", f.headline)
        assertEquals(listOf(Comfort.Tier.Tee, Comfort.Tier.Sleeves, Comfort.Tier.Hoodie), f.spans.map { it.tier })
        assertEquals("Hoodie weather", f.spans[2].tier.word)
        assertEquals("Now to 3 pm", Comfort.rangeText(f.spans[0], true))
        assertEquals("3 pm to 6 pm", Comfort.rangeText(f.spans[1], false))
        assertEquals("From 6 pm", Comfort.rangeText(f.spans[2], false))
    }

    @Test fun steadyDayAllDay() {
        val f = Comfort.forecast(w(day(8, *IntArray(14) { 58 })), 0)!!
        assertEquals("Hoodie weather all day", f.headline)
        assertEquals("Wear a hoodie or light jacket", f.wear)
    }

    @Test fun runningColdShiftsTheBand() {
        val hs = day(12, 72, 72, 72)
        assertEquals(Comfort.Tier.Tee, Comfort.forecast(w(hs), 0)!!.now)
        assertEquals(Comfort.Tier.Sleeves, Comfort.forecast(w(hs), -5)!!.now)
        assertEquals(Comfort.Tier.Shorts, Comfort.forecast(w(hs), 7)!!.now)
    }

    @Test fun shiftIsClamped() {
        assertEquals(Comfort.MAX_SHIFT, Comfort.clampShift(40))
        assertEquals(-Comfort.MAX_SHIFT, Comfort.clampShift(-40))
    }

    @Test fun feelsLikeGapFadesOut() {
        // wind chill: 50 out, feels 42 now; the gap holds 2 hours and is gone by hour 6
        val f = Comfort.hours(w(day(6, 50, 50, 50, 50, 50, 50, 50, 50), temp = 50, feels = 42), 0)
        assertEquals(listOf(42, 42, 42, 44, 46, 48, 50, 50), f.map { it.felt })
    }

    @Test fun oneHourBlipDoesNotSplit() {
        val f = Comfort.forecast(w(day(12, 72, 72, 68, 72, 72)), 0)!!
        assertEquals(1, f.spans.size)
        assertEquals("T-shirt weather for now", f.headline)
    }

    @Test fun wetHoursFeelColderAndAskForAnUmbrella() {
        val hs = listOf(hour(12, 72), hour(13, 72), hour(14, 72, rain = 70), hour(15, 72, rain = 70), hour(16, 72, rain = 70))
        val f = Comfort.forecast(w(hs), 0)!!
        assertEquals(69, f.hours[2].felt)
        assertEquals("Umbrella from 2 pm", f.gear)
        assertTrue(f.wear.endsWith("Umbrella from 2 pm"))
        assertEquals("Boots from 1 pm", Comfort.forecast(w(listOf(hour(12, 30), hour(13, 30, cond = "light snow"), hour(14, 30))), 0)!!.gear)
    }

    @Test fun bestHourIsTheMostComfortableDaytimeHour() {
        val f = Comfort.forecast(w(day(10, 60, 64, 69, 71, 70, 66, 60)), 0)!!
        assertEquals("2026-01-01T12:00", f.best!!.time)   // 69 and 71 both score 10; the earlier wins
        // night hours are never "best"
        assertNull(Comfort.forecast(w(day(21, 70, 70, 70)), 0)!!.best)
    }

    @Test fun celsiusIsConverted() {
        // 22 °C = 71.6 °F: T-shirt weather; the tune line speaks Celsius
        assertEquals(Comfort.Tier.Tee, Comfort.forecast(w(day(12, 22, 22, 22), unit = "°C"), 0)!!.now)
        assertEquals("Tuned for you: runs 3° cold", Comfort.tuneText(-5, "°C"))
        assertEquals("Tuned for you: runs 5° warm", Comfort.tuneText(5, "°F"))
        assertEquals("Tuned for you: average", Comfort.tuneText(0, "°F"))
    }

    @Test fun tooFewHoursIsNothing() {
        assertNull(Comfort.forecast(w(day(12, 70, 70)), 0))
    }

    @Test fun briefingCarriesTheComfortLine() {
        val wx = w(day(7, 58, 58, 58, 66, 66, 66, 72, 72))
        val lines = dailyBriefing(wx, null, emptyList(), emptyList(), emptyList(), true, 0L, { "" }, comfortShift = 0).first().lines
        assertEquals("Hoodie weather now, long-sleeve weather by 10 am", lines.last())
        // without a shift (no preference read) the line is left out
        assertTrue(dailyBriefing(wx, null, emptyList(), emptyList(), emptyList(), true, 0L, { "" }).first().lines.none { "weather now" in it })
    }
}
