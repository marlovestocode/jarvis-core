package ai.jarvis.phone

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.abs

// The radar's data and maths (RadarArt.kt), against synthetic answers in the shape POST /api/radar is meant to have.
class RadarTest {
    private val home = 32.45 to -99.73   // Abilene

    @Test fun parsesAnAnswerAndDropsBadParts() {
        val j = JSONObject("""{"ok":true,"at":1765200000000,"source":"NOAA MRMS","stepMin":10,"zMax":9,
            "times":[1765199400000,1765198800000,0,1765199400000],"home":{"lat":32.45,"lon":-99.73},
            "cells":[{"lat":32.6,"lon":-100.2,"dbz":52,"heading":75,"kmh":45},{"lat":"x","lon":-99},{"lat":32.1,"lon":-99.1,"dbz":38}]}""")
        val r = RadarInfo.parse(j)!!
        assertEquals(listOf(1765198800000L, 1765199400000L), r.times)
        assertEquals(9, r.zMax); assertEquals(home, r.home)
        assertEquals(2, r.cells.size)
        assertNull(r.cells[1].heading)
        assertNull(RadarInfo.parse(JSONObject("""{"ok":false}""")))
        assertEquals(0, RadarInfo.parse(JSONObject("""{"ok":true,"times":[]}"""))!!.times.size)
    }

    @Test fun aCellHeadedHomeGetsAnEta() {
        // 30 km due west, moving east at 60 km/h: about 30 minutes (less the 12 km reach)
        val c = RadarCell(home.first, home.second - 30 / (111.32 * Math.cos(Math.toRadians(home.first))), 55, 90.0, 60.0, null)
        val eta = RadarMath.etaMin(c, home)!!
        assertTrue("eta $eta", eta in 16..20)
        // the same cell moving north misses
        assertNull(RadarMath.etaMin(c.copy(heading = 0.0), home))
        // one moving away misses
        assertNull(RadarMath.etaMin(c.copy(heading = 270.0), home))
        // the PC's own estimate wins
        assertEquals(42, RadarMath.etaMin(c.copy(etaMin = 42), home))
    }

    @Test fun headlineNamesTheStormThatMatters() {
        val west = RadarCell(home.first, home.second - 0.45, 55, 90.0, 50.0, null)
        val s = RadarMath.headline(listOf(west, RadarCell(home.first + 0.5, home.second, 62, 0.0, 40.0, null)), home)!!
        assertTrue(s, s.startsWith("Strong storm") && s.contains(" W, here in about") && s.endsWith("mph)"))
        val passing = RadarMath.headline(listOf(RadarCell(home.first + 0.4, home.second, 48, 0.0, 40.0, null)), home)!!
        assertTrue(passing, passing.contains("missing you"))
        assertNull(RadarMath.headline(listOf(RadarCell(home.first + 3, home.second, 48, 0.0, 40.0, null)), home))
        assertNull(RadarMath.headline(emptyList(), home))
    }

    @Test fun aheadMovesAlongTheHeading() {
        val c = RadarCell(35.0, -97.0, 50, 0.0, 111.32, null)
        val (la, lo) = RadarMath.ahead(c, 60.0)!!
        assertEquals(36.0, la, 1e-6); assertEquals(-97.0, lo, 1e-9)
        assertNull(RadarMath.ahead(c.copy(kmh = null), 30.0))
    }

    @Test fun viewPutsTheCentreInTheMiddleAndPansBack() {
        val v = RadarView(35.0, -97.0, 7f, 1000f, 600f, 2f)
        val o = v.xy(35.0, -97.0)
        assertEquals(500f, o.x, 0.01f); assertEquals(300f, o.y, 0.01f)
        val moved = v.panned(-200f, 0f)
        assertTrue(moved.lon > -97.0)
        val back = moved.panned(200f, 0f)
        assertTrue(abs(back.lon + 97.0) < 1e-3 && abs(back.lat - 35.0) < 1e-3)
        assertTrue(v.tiles(7).isNotEmpty())
    }

    @Test fun playbackHoldsTheNewest() {
        assertEquals(0 to 0f, RadarMath.play(6, 0.0))
        assertEquals(5, RadarMath.play(6, 5 * 0.42 + 0.5).first)
        assertEquals(1, RadarMath.play(6, 0.43).first)
        assertTrue(RadarMath.play(6, 0.41).second > 0.9f)
        assertEquals("now", RadarMath.ago(1000L, 1000L)); assertEquals("10 min ago", RadarMath.ago(0L, 600_000L)); assertEquals("1 hr 10 min ago", RadarMath.ago(0L, 4_200_000L))
    }
}
