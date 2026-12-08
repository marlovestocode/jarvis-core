package ai.jarvis.phone

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import org.junit.Assert.assertTrue
import org.junit.Test

/** Small text has to reach WCAG AA (4.5:1) on every panel surface, the raised s3 included. */
class ContrastTest {
    private fun ratio(a: Color, b: Color): Float {
        val x = a.luminance() + 0.05f; val y = b.luminance() + 0.05f
        return maxOf(x, y) / minOf(x, y)
    }
    // the same lightness ladder as surfaces(): void, s1, s2, s3
    private fun ladder(h: Float, sat: Float) = listOf(0.036f, 0.069f, 0.100f, 0.137f).map { Color.hsl(h, sat, it) }

    @Test fun greysReadOnEveryReactorSurface() {
        for (bg in ladder(212f, 0.42f)) for ((name, ink) in listOf("Faint" to Faint, "Muted" to Muted, "Ink" to Ink))
            assertTrue("$name on $bg is ${ratio(ink, bg)}", ratio(ink, bg) >= 4.5f)
    }

    @Test fun greysReadOnEveryDiscSurface() {
        for (bg in ladder(36f, 0.28f)) for (ink in listOf(Color(0xFFA0907A), Color(0xFFB8A88E), Color(0xFFF7EFE2)))
            assertTrue("$ink on $bg is ${ratio(ink, bg)}", ratio(ink, bg) >= 4.5f)
    }
}
