package ai.jarvis.phone

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.lerp
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

// Theme options (You > Appearance): the accent swatches, true black, and night dim.
// Pure helpers only (no android.graphics), so ThemeTest can check them on the JVM.
//
// The colour rules from the redesign still hold in every look:
//  - green only ever means OK, red means alert, amber means caution: Good, Warn and Sun never change, and no accent
//    swatch sits near their hues, so an accent can't be read as a status;
//  - RAM is blue (RamSeries) and CPU takes the accent, so no swatch sits on top of the RAM blue either;
//  - small text keeps 4.5:1 on every surface, in black and dimmed looks too (ContrastTest, ThemeTest).
object Looks {
    data class Accent(val name: String, val hue: Float)

    /** The swatches. Hues near the status colours (green, red, amber) and the RAM blue are left out on purpose. */
    val ACCENTS = listOf(
        Accent("Cyan", 188f), Accent("Indigo", 234f), Accent("Periwinkle", 248f), Accent("Lavender", 266f),
        Accent("Orchid", 282f), Accent("Plum", 296f), Accent("Pink", 309f), Accent("Magenta", 322f),
    )

    /** Hues an accent must keep clear of, and how far: the status colours by 30°, the RAM series by 15°. */
    val RESERVED: List<Pair<Float, Float>> get() = listOf(hue(Good) to 30f, hue(Warn) to 30f, hue(Sun) to 30f, hue(RamSeries) to 15f)

    /** The accent at a hue; blues and violets run lighter so they read on the dark panels. Night dim takes 6% off the lightness. */
    fun accent(h: Float, dim: Boolean = false): Color {
        val l = if (h in 230f..300f) 0.77f else 0.655f
        return Color.hsl(h, 1f, if (dim) l * 0.94f else l)
    }

    /** Whether a hue keeps clear of the status colours and the RAM blue. */
    fun clear(h: Float) = RESERVED.all { (r, gap) -> apart(h, r) >= gap }

    /**
     * The second data series (acc2, the start of a meter's gradient): opposite-ish the accent, as before, but never landing
     * on green, red, amber or the RAM blue. The plain +150° turned Cyan's into a near-red and Magenta's into green.
     */
    fun secondHue(h: Float): Float =
        listOf(150f, -150f, 60f, -60f, 100f, -100f, 180f).map { (h + it).mod(360f) }.firstOrNull(::clear) ?: (h + 180f).mod(360f)

    /** Lightness of void, s1, s2, s3. Black: a true #000 ground for AMOLED, with the panels a step darker too. */
    val LADDER = listOf(0.036f, 0.069f, 0.100f, 0.137f)
    val BLACK_LADDER = listOf(0f, 0.045f, 0.072f, 0.105f)

    enum class Dim(val label: String) { Off("Off"), Sunset("After sunset"), Always("Always") }
    fun dimOf(s: String?) = Dim.values().firstOrNull { it.name.equals(s, true) } ?: Dim.Off

    /**
     * Whether it is night at [nowMin] (minutes after midnight), from today's "07:12" sunrise and "16:41" sunset.
     * With no sky data yet, night is 8 pm to 7 am.
     */
    fun isNight(sunrise: String?, sunset: String?, nowMin: Int): Boolean {
        val up = minutes(sunrise) ?: 7 * 60; val down = minutes(sunset) ?: 20 * 60
        return nowMin !in up until down
    }

    fun dimOn(mode: Dim, sunrise: String?, sunset: String?, nowMin: Int) = when (mode) {
        Dim.Off -> false; Dim.Always -> true; Dim.Sunset -> isNight(sunrise, sunset, nowMin)
    }

    /** "Until 7:12 am" / "From 4:41 pm": when the dim turns over next. */
    fun dimNote(on: Boolean, sunrise: String?, sunset: String?): String {
        val t = if (on) sunrise else sunset
        val m = minutes(t) ?: if (on) 7 * 60 else 20 * 60
        val h = m / 60; val mm = m % 60
        return "${if (on) "On until" else "Turns on at"} ${if (h % 12 == 0) 12 else h % 12}:${mm.toString().padStart(2, '0')} ${if (h < 12) "am" else "pm"}"
    }

    /** Night text: ink and muted come down toward the faint grey, faint stays put so it still reads at 4.5:1. */
    data class Inks(val ink: Color, val mut: Color, val fnt: Color)
    fun dimmed(i: Inks) = Inks(lerp(i.ink, i.mut, 0.35f), lerp(i.mut, i.fnt, 0.35f), i.fnt)

    /** Glow at night: a third of the owner's setting, so live elements stop shining. */
    fun dimGlow(glow: Float) = glow * 0.35f

    private fun minutes(hm: String?): Int? =
        hm?.let { Regex("""(\d{1,2}):(\d{2})""").find(it) }?.destructured?.let { (h, m) -> h.toInt() * 60 + m.toInt() }

    /** The hue of a colour, 0..360. */
    fun hue(c: Color): Float {
        val mx = max(c.red, max(c.green, c.blue)); val mn = min(c.red, min(c.green, c.blue)); val d = mx - mn
        if (d == 0f) return 0f
        val h = when (mx) { c.red -> ((c.green - c.blue) / d).mod(6f); c.green -> (c.blue - c.red) / d + 2f; else -> (c.red - c.green) / d + 4f }
        return h * 60f
    }

    /** Distance between two hues around the wheel, 0..180. */
    fun apart(a: Float, b: Float): Float { val d = abs(a - b) % 360f; return if (d > 180f) 360f - d else d }
}
