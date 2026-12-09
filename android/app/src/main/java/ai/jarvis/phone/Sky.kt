package ai.jarvis.phone

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.graphics.Color

// The sky behind the weather: one of a few kinds, read from the forecast's condition text. The ambient backgrounds
// (Ambient.kt), the animated weather icons (WxIcons.kt) and the charts (Charts.kt) all key off it.
enum class Sky { Clear, PartCloud, Cloudy, Fog, Drizzle, Rain, Storm, Snow }

/** The kind of sky for a condition line such as "Partly cloudy", "Light rain showers" or "Thunderstorm with hail". */
fun skyOf(cond: String): Sky {
    val c = cond.lowercase()
    fun has(vararg w: String) = w.any { it in c }
    return when {
        has("thunder", "storm", "lightning", "tornado", "hurricane", "squall") -> Sky.Storm
        has("snow", "sleet", "flurr", "blizzard", "ice pellet", "freezing", "hail", "wintry") -> Sky.Snow
        has("drizzle", "sprinkle", "light rain", "slight rain") -> Sky.Drizzle
        has("rain", "shower", "downpour") -> Sky.Rain
        has("fog", "mist", "haze", "smoke", "dust", "sand") -> Sky.Fog
        has("partly", "mostly sunny", "mostly clear", "few clouds", "scattered clouds", "mainly clear", "intervals") -> Sky.PartCloud
        has("overcast", "cloud", "mostly cloudy", "gloom", "grey", "gray") -> Sky.Cloudy
        else -> Sky.Clear
    }
}

/** The visuals' own colours. Green is never used here: in this app green only ever means OK. */
object Vis {
    val Sun = Color(0xFFFFB347)       // the design's --warn, also the weather's warm colour
    val SunCore = Color(0xFFFFD58A)
    val Rain = Color(0xFF5AA8FF)      // --rain
    val Cold = Color(0xFF7FB2FF)
    val Night = Color(0xFF243A6B)
    val Moon = Color(0xFFE8EEFF)
    val Bolt = Color(0xFFFFE6A8)
    val Snow = Color(0xFFF2F7FF)
    val Cloud = Color(0xFFC9D6E6)
}

/**
 * Seconds since this clock started, ticking once a frame while [running]. Read it inside a draw lambda so that a tick
 * only redraws and never recomposes. Stopped, it holds still on [still] (a frame chosen to look good frozen).
 */
@Composable
fun rememberClock(running: Boolean, still: Float = 0f): State<Float> {
    val t = remember { mutableFloatStateOf(still) }
    LaunchedEffect(running) {
        if (!running) { t.floatValue = still; return@LaunchedEffect }
        val from = withFrameNanos { it } - (t.floatValue * 1e9).toLong()
        while (true) withFrameNanos { t.floatValue = ((it - from) / 1_000_000L) / 1000f }
    }
    return t
}

/** A cheap, repeatable 0..1 random for particle k of a layer: the same scene draws the same way every frame. */
internal fun hash01(k: Int, salt: Int = 0): Float {
    var x = k * 374761393 + salt * 668265263
    x = (x xor (x ushr 13)) * 1274126177
    x = x xor (x ushr 16)
    return (x and 0x00FFFFFF) / 16777216f
}
