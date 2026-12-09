package ai.jarvis.phone

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class LoadingTest {
    private val now = 1_800_000_000_000L
    private val v = JSONObject().put("text", "Milk, eggs").put("n", 2)

    @Test fun savedAnswerComesBackWithItsTime() {
        val (j, at) = Snap.unwrap(Snap.wrap(v, now - 60_000), now, SnapAge.DAY)!!
        assertEquals("Milk, eggs", j.optString("text"))
        assertEquals(2, j.optInt("n"))
        assertEquals(now - 60_000, at)
    }

    @Test fun tooOldIsDropped() {
        assertNull(Snap.unwrap(Snap.wrap(v, now - SnapAge.DAY - 1), now, SnapAge.DAY))
        // a week-long limit still keeps a two-day-old list
        assertEquals("Milk, eggs", Snap.unwrap(Snap.wrap(v, now - 2 * SnapAge.DAY), now, SnapAge.WEEK)?.first?.optString("text"))
    }

    @Test fun brokenOrMissingIsNothing() {
        assertNull(Snap.unwrap(null, now, SnapAge.DAY))
        assertNull(Snap.unwrap("", now, SnapAge.DAY))
        assertNull(Snap.unwrap("{not json", now, SnapAge.DAY))
        assertNull(Snap.unwrap("""{"at":$now}""", now, SnapAge.DAY))          // no answer in it
        assertNull(Snap.unwrap("""{"v":{"a":1}}""", now, SnapAge.DAY))        // no time
    }

    @Test fun fromTheFutureIsNotTrusted() {
        // a clock set back by hours would keep it forever
        assertNull(Snap.unwrap(Snap.wrap(v, now + 3_600_000), now, SnapAge.DAY))
        // a few seconds of drift is fine
        assertEquals(2, Snap.unwrap(Snap.wrap(v, now + 10_000), now, SnapAge.DAY)?.first?.optInt("n"))
    }
}
