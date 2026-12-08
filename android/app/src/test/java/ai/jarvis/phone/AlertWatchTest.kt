package ai.jarvis.phone

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

// synthetic alerts and counts only
class AlertWatchTest {
    private val storm = AlertWatch.Nws("Severe Thunderstorm Warning", "Severe", "2026-12-08T21:30:00-05:00")
    private val fog = AlertWatch.Nws("Dense Fog Advisory", "Minor", "2026-12-09T09:00:00-05:00")

    @Test fun newAlertsShowOnceAndEndedOnesClear() {
        val first = AlertWatch.plan(listOf(storm, fog), emptySet(), 0, 0, foreground = false, rainSoon = false)
        assertEquals(listOf(storm, fog), first.show)
        assertTrue(first.soon)   // a severe alert is up: check again soon
        val again = AlertWatch.plan(listOf(storm, fog), setOf(storm.key, fog.key), 0, 0, false, false)
        assertTrue(again.show.isEmpty())
        val ended = AlertWatch.plan(listOf(fog), setOf(storm.key, fog.key), 0, 0, false, false)
        assertEquals(setOf(storm.key), ended.clear)
        assertFalse(ended.soon)
    }

    @Test fun anExtendedAlertIsNew() {
        val longer = storm.copy(ends = "2026-12-08T23:00:00-05:00")
        assertEquals(listOf(longer), AlertWatch.plan(listOf(longer), setOf(storm.key), 0, 0, false, false).show)
    }

    @Test fun inboxCountsOnlyWhenItGrowsAndTheAppIsClosed() {
        assertEquals(2, AlertWatch.plan(emptyList(), emptySet(), 2, 0, false, false).inbox)
        assertNull(AlertWatch.plan(emptyList(), emptySet(), 2, 2, false, false).inbox)
        assertEquals(3, AlertWatch.plan(emptyList(), emptySet(), 3, 2, false, false).inbox)
        assertNull(AlertWatch.plan(emptyList(), emptySet(), 3, 0, true, false).inbox)   // open: the live connection shows them
        assertEquals(0, AlertWatch.plan(emptyList(), emptySet(), 0, 3, false, false).inbox)
        assertEquals("Jarvis has something for you", AlertWatch.inboxText(1))
        assertEquals("Jarvis has 3 things for you", AlertWatch.inboxText(3))
    }

    @Test fun rainSoonLooksAtTheNextTwoHours() {
        fun h(r: Int) = WidgetFeed.Hour("", null, null, r, "")
        assertTrue(AlertWatch.rainSoon(listOf(h(10), h(70))))
        assertFalse(AlertWatch.rainSoon(listOf(h(10), h(20), h(90))))
        assertTrue(AlertWatch.plan(emptyList(), emptySet(), 0, 0, false, rainSoon = true).soon)
    }

    @Test fun alertsFromTheWidgetRead() {
        val raw = JSONObject("""{"alerts":[{"event":"Wind Advisory","severity":"Moderate","ends":null},{"event":"","severity":"Severe"}]}""")
        assertEquals(listOf(AlertWatch.Nws("Wind Advisory", "Moderate", "")), AlertWatch.alerts(raw))
        assertTrue(AlertWatch.alerts(null).isEmpty())
    }

    @Test fun untilSaysTheDayWhenItIsNotToday() {
        val now = java.time.OffsetDateTime.parse("2026-12-08T12:00:00Z").toInstant().toEpochMilli()
        val tz = java.util.TimeZone.getDefault()
        try {
            java.util.TimeZone.setDefault(java.util.TimeZone.getTimeZone("UTC"))
            assertEquals("Until 9:30 PM", AlertWatch.until("2026-12-08T21:30:00Z", now))
            assertEquals("Until Wed 9:00 AM", AlertWatch.until("2026-12-09T09:00:00Z", now))
            assertEquals("", AlertWatch.until("", now))
        } finally { java.util.TimeZone.setDefault(tz) }
    }
}
