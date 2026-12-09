package ai.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class VisualsTest {
    @Test fun skyFromConditionText() {
        assertEquals(Sky.Clear, skyOf("Clear"))
        assertEquals(Sky.Clear, skyOf("Sunny"))
        assertEquals(Sky.PartCloud, skyOf("Partly cloudy"))
        assertEquals(Sky.PartCloud, skyOf("Mainly clear"))
        assertEquals(Sky.Cloudy, skyOf("Overcast"))
        assertEquals(Sky.Cloudy, skyOf("Mostly cloudy"))
        assertEquals(Sky.Fog, skyOf("Fog"))
        assertEquals(Sky.Drizzle, skyOf("Light drizzle"))
        assertEquals(Sky.Drizzle, skyOf("Slight rain showers"))
        assertEquals(Sky.Rain, skyOf("Moderate rain"))
        assertEquals(Sky.Rain, skyOf("Rain showers"))
        assertEquals(Sky.Storm, skyOf("Thunderstorm with slight hail"))
        assertEquals(Sky.Snow, skyOf("Heavy snow fall"))
        assertEquals(Sky.Snow, skyOf("Freezing drizzle"))
        assertEquals(Sky.Clear, skyOf(""))
    }

    @Test fun smoothCurveNeverOvershootsTheData() {
        val ys = floatArrayOf(10f, 10f, 40f, 41f, 12f, 12f, 30f)
        val xs = FloatArray(ys.size) { it.toFloat() }
        val m = monotoneTangents(xs, ys)
        // sample each cubic Hermite segment and check it stays within its two end values
        for (i in 0 until ys.size - 1) {
            val lo = minOf(ys[i], ys[i + 1]); val hi = maxOf(ys[i], ys[i + 1])
            for (k in 0..20) {
                val t = k / 20f
                val h00 = 2 * t * t * t - 3 * t * t + 1; val h10 = t * t * t - 2 * t * t + t
                val h01 = -2 * t * t * t + 3 * t * t; val h11 = t * t * t - t * t
                val y = h00 * ys[i] + h10 * m[i] + h01 * ys[i + 1] + h11 * m[i + 1]
                assertTrue("segment $i at $t: $y outside $lo..$hi", y >= lo - 1e-3f && y <= hi + 1e-3f)
            }
        }
        assertEquals(0f, m[1], 0f)   // a flat run stays flat
    }

    @Test fun lightningFlickersThenGoesDark() {
        val samples = (0 until 900).map { lightning(it * 0.01f) }
        assertTrue(samples.any { it >= 1f })
        assertTrue(samples.count { it == 0f } > 600)   // dark most of the time
        assertTrue(samples.all { it in 0f..1f })
    }

    @Test fun hashIsStableAndInRange() {
        assertEquals(hash01(7, 3), hash01(7, 3), 0f)
        assertTrue((0 until 1000).all { hash01(it, 1) in 0f..1f })
    }
}
