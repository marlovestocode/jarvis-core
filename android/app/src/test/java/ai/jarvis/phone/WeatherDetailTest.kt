package ai.jarvis.phone

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.ZoneId

// Synthetic fixtures (src/test/resources/weather): a full answer, every block null, a home outside the US, stale blocks, and a
// resident's phone (the owner-only blocks left out by the PC). The answer's at is 7:20 AM in Abilene's zone.
class WeatherDetailTest {
    private val zone = ZoneId.of("America/Chicago")
    private val at = 1765200000000L
    private fun fixture(name: String): JSONObject =
        JSONObject(javaClass.classLoader!!.getResourceAsStream("weather/$name.json")!!.bufferedReader().use { it.readText() })
    private fun parse(name: String) = WeatherDetail.parse(fixture(name))!!

    @Test fun fullAnswerParsesEveryBlock() {
        val d = parse("full")
        assertEquals("Abilene", d.place)
        assertNotNull(d.rain); assertNotNull(d.threat); assertNotNull(d.outlook); assertNotNull(d.official); assertNotNull(d.discussion)
        assertNotNull(d.confidence); assertNotNull(d.changes); assertNotNull(d.normal); assertNotNull(d.trackRecord); assertNotNull(d.sky)
        assertEquals(24, d.rain!!.slots.size)
        assertEquals(listOf(1, 2, 3), d.outlook!!.days.map { it.day })
        assertTrue(d.outlook!!.days[0].hail!!.sig)
        assertEquals("SJT", d.official!!.office)
        assertEquals(listOf("high", "rain", "gust"), d.confidence!!.fields.map { it.field })
        assertEquals(7, d.trackRecord!!.byLead.size)
        assertEquals(listOf("rainSoon" to true, "clearTonight" to false, "forecastShift" to true, "severe" to true), d.alertsOn!!.map { it.key to it.on })
        assertTrue(d.threat!!.shown)
    }

    @Test fun everyBlockNullIsFine() {
        val d = parse("all-null")
        listOf(d.rain, d.threat, d.outlook, d.official, d.discussion, d.confidence, d.changes, d.normal, d.trackRecord, d.sky, d.alertsOn).forEach { assertNull(it) }
    }

    @Test fun notADetailAnswer() {
        assertNull(WeatherDetail.parse(JSONObject("""{"ok":false,"error":"not found"}""")))
        assertNull(WeatherDetail.parse(JSONObject("{}")))
    }

    @Test fun aBrokenBlockOnlyLosesItself() {
        val j = fixture("full").put("rain", "oops").put("outlook", JSONObject().put("days", "nope")).put("sky", JSONObject().put("nights", JSONObject()))
        val d = WeatherDetail.parse(j)!!
        assertNull(d.rain)
        assertTrue(d.outlook!!.days.isEmpty()); assertFalse(d.outlook!!.worthShowing)
        assertTrue(d.sky!!.nights.isEmpty())
        assertNotNull(d.official)
    }

    @Test fun nonUsHomeHasNoUsBlocks() {
        val d = parse("non-us")
        assertEquals("Lisbon", d.place)
        assertNull(d.outlook); assertNull(d.official); assertNull(d.discussion); assertNull(d.threat); assertNull(d.normal)
        assertNotNull(d.rain)
        assertEquals(listOf("Jarvis is still collecting its track record (3 of 7 days)"), WxWords.trackLines(d.trackRecord!!))
    }

    @Test fun residentPhoneLeavesOutOwnerParts() {
        val d = parse("resident")
        assertNull(d.alertsOn); assertNull(d.changes); assertNull(d.trackRecord); assertNull(d.confidence); assertNull(d.sky); assertNull(d.threat)
        assertNotNull(d.official); assertNotNull(d.rain); assertNotNull(d.outlook)
    }

    @Test fun staleBlocksAreMarked() {
        val d = parse("stale")
        val now = at + 60_000
        assertTrue(WxWords.isStale(d.rain!!.meta, WxLimits.RAIN, now))                // the PC said so
        assertTrue(WxWords.isStale(d.outlook!!.meta, WxLimits.ALERTS, now))           // 46 min old
        assertTrue(WxWords.isStale(d.official!!.meta, WxLimits.FORECAST, now))        // 4 h old
        assertFalse(WxWords.isStale(d.discussion!!.meta, WxLimits.SLOW, now))         // 6 h old, limit 12 h
        assertTrue(WxWords.isStale(d.sky!!.meta, WxLimits.SLOW, now))                 // 13 h old
        assertFalse(WxWords.isStale(d.confidence!!.meta, WxLimits.FORECAST, now))
        assertEquals("Last known · 46 min ago · NOAA SPC", WxWords.ageLine(d.outlook!!.meta, WxLimits.ALERTS, now))
        assertEquals("Updated 1 min ago · Jarvis analysis", WxWords.ageLine(d.confidence!!.meta, WxLimits.FORECAST, now))
    }

    @Test fun blockWithoutItsOwnTimeUsesTheAnswers() {
        val j = fixture("full"); j.getJSONObject("rain").put("at", 0); j.getJSONObject("rain").remove("source")
        val r = WeatherDetail.parse(j)!!.rain!!
        assertEquals(at, r.meta.at)
        assertEquals("Open-Meteo", r.meta.source)
    }

    @Test fun rainSentences() {
        val r = parse("full").rain!!
        assertEquals("Rain from 8:20 AM to about 10:15 AM, 0.4 in", WxWords.rainSentence(r, at, zone))
        assertEquals("Raining now until about 10:15 AM, 0.4 in", WxWords.rainSentence(r.copy(wetNow = true), at, zone))
        assertEquals("No rain in the next 6 hours", WxWords.rainSentence(r.copy(start = null, end = null, total = 0.0), at, zone))
        assertEquals("Rain from 8:20 AM, under 0.1 in", WxWords.rainSentence(r.copy(end = null, total = 0.03), at, zone))
    }

    @Test fun whatChanged() {
        val c = parse("full").changes!!
        // the 1° change on the 10th is noise, so only tomorrow is named
        assertEquals(listOf("Tomorrow's high dropped 6° since this morning; rain chance up to 60%"), WxWords.changeLines(c, at, zone))
        assertTrue(WxWords.changeLines(c.copy(days = listOf(DayChange("2025-12-09", Shift(58, 58), null, Shift(20, 25)))), at, zone).isEmpty())
        assertEquals("since last night", WxWords.since(at - 12 * 3600_000L, at, zone))
    }

    @Test fun agreementIsNeverAPercent() {
        val c = parse("full").confidence!!
        val words = c.fields.flatMap { listOfNotNull(WxWords.agreeLine(it), WxWords.spreadLine(it)) }
        assertTrue(words.none { '%' in it })
        assertEquals("models differ by 4 °F", WxWords.spreadLine(c.fields[0]))
        assertEquals("models differ by 0.05 in", WxWords.spreadLine(c.fields[1]))
        assertEquals("models differ by 9 mph", WxWords.spreadLine(c.fields[2]))
    }

    @Test fun trackRecordLines() {
        val lines = WxWords.trackLines(parse("full").trackRecord!!)
        assertEquals("Last 14 days: tomorrow's high was off by 2.3 °F on average.", lines[0])
        assertTrue(lines.contains("Rain calls were right 8 times in 10"))
        assertTrue(lines.contains("Best model here lately: ECMWF (European)"))
    }

    @Test fun outlookHidesBelowMarginal() {
        val o = parse("full").outlook!!
        assertTrue(o.worthShowing)
        assertFalse(o.copy(days = o.days.map { it.copy(level = 0, cat = "TSTM") }).worthShowing)
        assertEquals(0xFFF6F67F, WxWords.spcColor("slgt"))
    }

    @Test fun threatOnlyFromWatchUp() {
        val t = parse("full").threat!!
        assertFalse(t.copy(level = "none").shown)
        assertTrue(t.copy(level = "extreme").shown)
    }

    @Test fun nwsTextKeepsEveryWord() {
        val raw = parse("full").discussion!!.sections[0].text
        val shown = WxWords.unwrap(raw)
        assertEquals(raw.split(Regex("\\s+")).filter { it.isNotEmpty() }, shown.split(Regex("\\s+")).filter { it.isNotEmpty() })
        assertEquals("- Showers and storms this morning, some could be strong.\n\n- Cooler and dry Tuesday.", shown)
        assertEquals("* WHAT...Wind gusts to 50 mph.\n* WHERE...Taylor County.", WxWords.unwrap("* WHAT...Wind gusts\nto 50 mph.\n* WHERE...Taylor County."))
    }

    @Test fun normalsInWords() {
        val n = parse("full").normal!!.on("2025-12-09")
        assertEquals("High 5° below normal (57°), low 2° above normal (31°)", WxWords.normalText(n))
        assertNull(WxWords.normalText(null))
    }

    @Test fun sameTextWithinAMinuteCollapses() {
        val c = WxCollapse()
        assertTrue(c.fresh("Rain likely starting around 3:15 PM, about 0.3 in.", 0))
        assertFalse(c.fresh("Rain likely starting around 3:15 PM, about 0.3 in. ", 30_000))
        assertTrue(c.fresh("Clear tonight from 9 PM.", 30_000))
        assertTrue(c.fresh("Rain likely starting around 3:15 PM, about 0.3 in.", 61_000))
    }

    @Test fun clockAndAge() {
        assertEquals("7:20 AM", WxWords.clock(at, zone))
        assertEquals("6 AM", WxWords.clock(at - 80 * 60_000L, zone))
        assertEquals("12 min ago", WxWords.age(at - 12 * 60_000L, at))
        assertEquals("3 h ago", WxWords.age(at - 3 * 3600_000L, at))
    }

    // the phone's alert switches (POST /api/alerts/set): one change, or the PC's whole answer
    @Test fun oneAlertChangesAndTheRestStay() {
        val d = parse("full").withAlert("clearTonight", true)
        assertEquals(listOf("rainSoon" to true, "clearTonight" to true, "forecastShift" to true, "severe" to true), d.alertsOn!!.map { it.key to it.on })
    }

    @Test fun thePcsAnswerReplacesTheSwitches() {
        val d = parse("full").withAlerts(JSONObject("""{"rainSoon":false,"clearTonight":false,"forecastShift":true,"severe":true,"bogus":true}"""))
        assertEquals(listOf("rainSoon" to false, "clearTonight" to false, "forecastShift" to true, "severe" to true), d.alertsOn!!.map { it.key to it.on })
    }

    @Test fun aResidentsAnswerGetsNoSwitchesFromAChange() {
        assertNull(parse("all-null").withAlert("rainSoon", false).alertsOn)
    }
}
