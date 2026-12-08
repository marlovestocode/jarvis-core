package ai.jarvis.phone
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
// Stand-ins for Theme.kt (which needs Android) so the visuals render on the desktop. Same names and fields as the app.
data class Palette(
    val accent: Color, val accentSoft: Color, val glow: Float, val bg: Color = Color(0xFF05080D), val disc: Boolean = false,
    val edge: Color = Color.White, val glow2: Color = Color(0xFF3A6BFF), val bar: Color = Color(0xFF0F1824),
    val s1: Color = Color(0xFF0A1119), val s2: Color = Color(0xFF0F1824), val s3: Color = Color(0xFF152131),
    val line: Color = Color(0x1A96D2FF), val line2: Color = Color(0x3896D2FF), val acc2: Color = Color(0xFF7C9CFF),
    val ink: Color = Color(0xFFE8F3FF), val mut: Color = Color(0xFF93A6BB), val fnt: Color = Color(0xFF6C7F95), val accInk: Color = Color(0xFF021118),
)
val LocalPalette = staticCompositionLocalOf { Palette(Color(0xFF4FE0FF), Color(0xFFC2F5FF), 0.55f) }
val Mono = FontFamily.Monospace
val Ink = Color(0xFFE8F3FF)
val Muted = Color(0xFF93A6BB)
val Faint = Color(0xFF6C7F95)
val Warn = Color(0xFFFF5468)
val Good = Color(0xFF3DEBA0)
val Sun = Color(0xFFFFB347)
val RamSeries = Color(0xFF7FB2FF)
val GpuSeries = Color(0xFFE9E4F2)
