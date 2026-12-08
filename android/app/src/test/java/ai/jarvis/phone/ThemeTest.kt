package ai.jarvis.phone

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Theme options: accents stay off the status colours, and black and dimmed looks still read at 4.5:1. */
class ThemeTest {
    private fun ratio(a: Color, b: Color): Float {
        val x = a.luminance() + 0.05f; val y = b.luminance() + 0.05f
        return maxOf(x, y) / minOf(x, y)
    }
    private fun ladder(h: Float, sat: Float, black: Boolean) = (if (black) Looks.BLACK_LADDER else Looks.LADDER).map { Color.hsl(h, sat, it) }
    private val reactor = Looks.Inks(Ink, Muted, Faint)
    private val disc = Looks.Inks(Color(0xFFF7EFE2), Color(0xFFB8A88E), Color(0xFFA0907A))

    @Test fun hueMath() {
        assertEquals(154f, Looks.hue(Good), 2f)
        assertEquals(353f, Looks.hue(Warn), 2f)
        assertEquals(35f, Looks.hue(Sun), 2f)
        assertEquals(216f, Looks.hue(RamSeries), 2f)
        assertEquals(20f, Looks.apart(350f, 10f), 0.01f)
    }

    @Test fun noAccentLooksLikeAStatusOrTheRamBlue() {
        for (a in Looks.ACCENTS) assertTrue("${a.name} ${a.hue} is too near a status colour or RAM", Looks.clear(a.hue))
        // the Reactor and Violet presets too
        assertTrue(Looks.clear(190f)); assertTrue(Looks.clear(256f))
    }

    @Test fun secondSeriesNeverLandsOnAStatus() {
        for (h in Looks.ACCENTS.map { it.hue } + listOf(190f, 256f)) assertTrue("acc2 of $h", Looks.clear(Looks.secondHue(h)))
        // any wallpaper accent gets a clear second series as well
        for (h in 0 until 360 step 5) assertTrue("acc2 of $h", Looks.clear(Looks.secondHue(h.toFloat())))
    }

    @Test fun accentTextReadsOnEveryPanel() {
        // night dim always runs on the black ground
        for (a in Looks.ACCENTS) for (dim in listOf(false, true)) for (black in if (dim) listOf(true) else listOf(false, true))
            for (bg in ladder((a.hue + 22f) % 360f, 0.42f, black)) {
                val c = Looks.accent(a.hue).let { if (dim) androidx.compose.ui.graphics.lerp(it, Color.Black, 0.14f) else it }
                assertTrue("${a.name} dim=$dim on $bg is ${ratio(c, bg)}", ratio(c, bg) >= 4.5f)
            }
    }

    @Test fun greysReadInBlackAndDimLooks() {
        for ((inks, h, sat) in listOf(Triple(reactor, 212f, 0.42f), Triple(disc, 36f, 0.28f)))
            for (i in listOf(inks, Looks.dimmed(inks))) for (bg in ladder(h, sat, true))
                for ((name, c) in listOf("ink" to i.ink, "mut" to i.mut, "fnt" to i.fnt))
                    assertTrue("$name on $bg is ${ratio(c, bg)}", ratio(c, bg) >= 4.5f)
    }

    @Test fun dimKeepsTheTextOrder() {
        val d = Looks.dimmed(reactor)
        assertTrue(d.ink.luminance() > d.mut.luminance()); assertTrue(d.mut.luminance() >= d.fnt.luminance())
        assertTrue(d.ink.luminance() < Ink.luminance())
    }

    @Test fun blackGroundIsTrueBlack() = assertEquals(Color.Black, ladder(212f, 0.42f, true)[0])

    @Test fun nightFromSunsetAndSunrise() {
        assertTrue(Looks.isNight("07:12", "16:41", 17 * 60))
        assertFalse(Looks.isNight("07:12", "16:41", 12 * 60))
        assertTrue(Looks.isNight("2026-12-08T07:12", "2026-12-08T16:41", 6 * 60))
        // no sky data: 8 pm to 7 am
        assertTrue(Looks.isNight(null, null, 21 * 60)); assertFalse(Looks.isNight("", "", 9 * 60))
    }

    @Test fun dimModes() {
        assertFalse(Looks.dimOn(Looks.Dim.Off, "07:00", "17:00", 23 * 60))
        assertTrue(Looks.dimOn(Looks.Dim.Always, "07:00", "17:00", 12 * 60))
        assertTrue(Looks.dimOn(Looks.Dim.Sunset, "07:00", "17:00", 18 * 60))
        assertEquals(Looks.Dim.Off, Looks.dimOf(null)); assertEquals(Looks.Dim.Sunset, Looks.dimOf("Sunset"))
        assertEquals("On until 7:12 am", Looks.dimNote(true, "07:12", "16:41"))
        assertEquals("Turns on at 4:41 pm", Looks.dimNote(false, "07:12", "16:41"))
    }
}
