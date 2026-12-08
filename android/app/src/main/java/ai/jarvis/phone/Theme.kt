package ai.jarvis.phone

import android.os.Build
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.dynamicDarkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp

// The look: Apple-like calm (near-black, frosted cards, generous space, one accent) with tech touches (hairline HUD lines,
// monospace readouts, a soft glow). The accent and glow are the owner's to change; Material You takes the wallpaper's color.
// disc = the Jarvis Disc look: warm black, gold accent, gold hairlines (edge), an amber second glow (glow2) and the
// Disc's bezel rings faint in the backdrop. bar = the solid color of the top bar, tab bar and composer.
// The Living Instrument surfaces (design/jarvis-living-instrument.html): void is the ground, s1 panels, s2 raised, s3 floating;
// line and line2 are the hairlines; acc2 is the second data series.
data class Palette(
    val accent: Color, val accentSoft: Color, val glow: Float, val bg: Color = Color(0xFF05080D), val disc: Boolean = false,
    val edge: Color = Color.White, val glow2: Color = Color(0xFF3A6BFF), val bar: Color = Color(0xFF0F1824),
    val s1: Color = Color(0xFF0A1119), val s2: Color = Color(0xFF0F1824), val s3: Color = Color(0xFF152131),
    val line: Color = Color(0x1A96D2FF), val line2: Color = Color(0x3896D2FF), val acc2: Color = Color(0xFF7C9CFF),
    val ink: Color = Color(0xFFE8F3FF), val mut: Color = Color(0xFF93A6BB), val fnt: Color = Color(0xFF8094AA), val accInk: Color = Color(0xFF021118),
)

/** The three looks of the design: Reactor (cyan, default), Disc (gold) and Violet. The surfaces carry a trace of the accent's hue. */
fun surfaces(accent: Color, hueOverride: Float? = null, warm: Boolean = false): List<Color> {
    val hsl = FloatArray(3)
    androidx.core.graphics.ColorUtils.colorToHSL(android.graphics.Color.rgb((accent.red * 255).toInt(), (accent.green * 255).toInt(), (accent.blue * 255).toInt()), hsl)
    val h = hueOverride ?: if (warm) 36f else (hsl[0] + 22f) % 360f
    val sat = if (warm) 0.28f else 0.42f
    // void, s1, s2, s3
    return listOf(Color.hsl(h, sat, 0.036f), Color.hsl(h, sat, 0.069f), Color.hsl(h, sat, 0.100f), Color.hsl(h, sat, 0.137f))
}
val DiscGold = Color(0xFFE9C27A)
val DiscSoft = Color(0xFFF7DFA6)
val DiscBlack = Color(0xFF0A0806)

val LocalPalette = staticCompositionLocalOf { Palette(Color(0xFF9D6BFF), Color(0xFFD5C2FF), 0.7f) }

val Mono = FontFamily.Monospace
val Ink = Color(0xFFE8F3FF)
val Muted = Color(0xFF93A6BB)
val Faint = Color(0xFF8094AA)
val Hairline = Color(0x1A96D2FF)
val Warn = Color(0xFFFF5468)      // alert, destructive (the design's --bad)
val Good = Color(0xFF3DEBA0)      // nominal (--ok)
val Sun = Color(0xFFFFB347)       // caution, weather (--warn)

@Composable
fun JarvisTheme(state: AppState, content: @Composable () -> Unit) {
    val ctx = LocalContext.current
    val dynamic: ColorScheme? = if (state.materialYou && Build.VERSION.SDK_INT >= 31) dynamicDarkColorScheme(ctx) else null
    val disc = state.disc
    val accent = if (disc) Color(0xFFF0C674) else dynamic?.primary ?: Color.hsl(state.hue, 1f, if (state.hue in 230f..300f) 0.77f else 0.655f)
    val soft = if (disc) DiscSoft else dynamic?.onPrimaryContainer ?: Color.hsl(state.hue, 1f, 0.88f)
    val surf = surfaces(accent, warm = disc)
    val bg = surf[0]
    val scheme = darkColorScheme(
        primary = accent, onPrimary = Color(0xFF021118), background = bg, surface = surf[1],
        onBackground = Ink, onSurface = Ink, surfaceVariant = surf[2], onSurfaceVariant = Muted, outline = Hairline,
    )
    val type = Typography(
        displayLarge = TextStyle(fontSize = 76.sp, lineHeight = 72.sp, fontWeight = FontWeight.ExtraLight, letterSpacing = (-3.8).sp, color = Ink),
        displayMedium = TextStyle(fontSize = 44.sp, fontWeight = FontWeight.Light, letterSpacing = (-1.2).sp, color = Ink),
        headlineMedium = TextStyle(fontSize = 28.sp, fontWeight = FontWeight.SemiBold, letterSpacing = (-0.6).sp, color = Ink),
        titleLarge = TextStyle(fontSize = 20.sp, fontWeight = FontWeight.SemiBold, letterSpacing = (-0.3).sp, color = Ink),
        titleMedium = TextStyle(fontSize = 16.sp, fontWeight = FontWeight.SemiBold, letterSpacing = (-0.2).sp, color = Ink),
        bodyLarge = TextStyle(fontSize = 16.sp, lineHeight = 23.sp, color = Ink),
        bodyMedium = TextStyle(fontSize = 14.sp, lineHeight = 20.sp, color = Muted),
        labelSmall = TextStyle(fontFamily = Mono, fontSize = 10.5.sp, letterSpacing = 1.6.sp, fontWeight = FontWeight.Medium, color = Muted),
        labelMedium = TextStyle(fontFamily = Mono, fontSize = 12.sp, letterSpacing = 0.4.sp, color = Muted),
    )
    val pal = Palette(
        accent, soft, state.glow, bg, disc, if (disc) DiscSoft else Color.White, if (disc) Color(0xFFB0702A) else Color(0xFF3A6BFF), surf[2],
        s1 = surf[1], s2 = surf[2], s3 = surf[3],
        line = (if (disc) Color(0xFFF0C882) else accent).copy(alpha = 0.11f), line2 = (if (disc) Color(0xFFF0C882) else accent).copy(alpha = 0.24f),
        acc2 = if (disc) Color(0xFFE0883C) else Color.hsl((hueOf(accent) + 150f) % 360f, 0.9f, 0.68f),
        ink = if (disc) Color(0xFFF7EFE2) else Ink, mut = if (disc) Color(0xFFB8A88E) else Muted, fnt = if (disc) Color(0xFFA0907A) else Faint,
        accInk = if (disc) Color(0xFF1A1205) else Color(0xFF021118),
    )
    CompositionLocalProvider(LocalPalette provides pal) {
        MaterialTheme(colorScheme = scheme, typography = type, content = content)
    }
}

fun hueOf(c: Color): Float {
    val hsl = FloatArray(3)
    androidx.core.graphics.ColorUtils.colorToHSL(android.graphics.Color.rgb((c.red * 255).toInt(), (c.green * 255).toInt(), (c.blue * 255).toInt()), hsl)
    return hsl[0]
}
