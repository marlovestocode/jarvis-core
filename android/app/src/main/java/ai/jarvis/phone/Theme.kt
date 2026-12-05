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
data class Palette(
    val accent: Color, val accentSoft: Color, val glow: Float, val bg: Color = Color(0xFF05050A), val disc: Boolean = false,
    val edge: Color = Color.White, val glow2: Color = Color(0xFF3A6BFF), val bar: Color = Color(0xFF121019),
)
val DiscGold = Color(0xFFE9C27A)
val DiscSoft = Color(0xFFF7DFA6)
val DiscBlack = Color(0xFF0A0806)

val LocalPalette = staticCompositionLocalOf { Palette(Color(0xFF9D6BFF), Color(0xFFD5C2FF), 0.7f) }

val Mono = FontFamily.Monospace
val Ink = Color(0xFFF4F2FA)
val Muted = Color(0xFF9A96AA)
val Faint = Color(0xFF5E5A6E)
val Hairline = Color(0x1FFFFFFF)
val Warn = Color(0xFFFF6B81)
val Good = Color(0xFF5BE3A1)
val Sun = Color(0xFFFFC56B)

@Composable
fun JarvisTheme(state: AppState, content: @Composable () -> Unit) {
    val ctx = LocalContext.current
    val dynamic: ColorScheme? = if (state.materialYou && Build.VERSION.SDK_INT >= 31) dynamicDarkColorScheme(ctx) else null
    val disc = state.disc
    val accent = if (disc) DiscGold else dynamic?.primary ?: Color.hsl(state.hue, 0.92f, 0.70f)
    val soft = if (disc) DiscSoft else dynamic?.onPrimaryContainer ?: Color.hsl(state.hue, 0.9f, 0.86f)
    val bg = if (disc) DiscBlack else Color(0xFF05050A)
    val scheme = darkColorScheme(
        primary = accent, onPrimary = Color(0xFF0B0814), background = bg, surface = if (disc) Color(0xFF14100A) else Color(0xFF0E0D15),
        onBackground = Ink, onSurface = Ink, surfaceVariant = Color(0xFF17151F), onSurfaceVariant = Muted, outline = Hairline,
    )
    val type = Typography(
        displayLarge = TextStyle(fontSize = 64.sp, fontWeight = FontWeight.ExtraLight, letterSpacing = (-2).sp, color = Ink),
        displayMedium = TextStyle(fontSize = 44.sp, fontWeight = FontWeight.Light, letterSpacing = (-1.2).sp, color = Ink),
        headlineMedium = TextStyle(fontSize = 28.sp, fontWeight = FontWeight.SemiBold, letterSpacing = (-0.6).sp, color = Ink),
        titleLarge = TextStyle(fontSize = 20.sp, fontWeight = FontWeight.SemiBold, letterSpacing = (-0.3).sp, color = Ink),
        titleMedium = TextStyle(fontSize = 16.sp, fontWeight = FontWeight.SemiBold, letterSpacing = (-0.2).sp, color = Ink),
        bodyLarge = TextStyle(fontSize = 16.sp, lineHeight = 23.sp, color = Ink),
        bodyMedium = TextStyle(fontSize = 14.sp, lineHeight = 20.sp, color = Muted),
        labelSmall = TextStyle(fontFamily = Mono, fontSize = 10.5.sp, letterSpacing = 1.6.sp, fontWeight = FontWeight.Medium, color = Muted),
        labelMedium = TextStyle(fontFamily = Mono, fontSize = 12.sp, letterSpacing = 0.4.sp, color = Muted),
    )
    CompositionLocalProvider(LocalPalette provides (if (disc) Palette(accent, soft, state.glow, bg, true, DiscSoft, Color(0xFFB0702A), Color(0xFF17120B)) else Palette(accent, soft, state.glow))) {
        MaterialTheme(colorScheme = scheme, typography = type, content = content)
    }
}
