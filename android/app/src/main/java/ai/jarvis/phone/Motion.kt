package ai.jarvis.phone

import android.provider.Settings
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalContext

/** False when the owner turned system animations off (Developer options or Accessibility, "Remove animations"). Pass it
 *  as `animate` to WeatherAmbient, WxIcon and the charts so they hold a still frame instead of moving. */
@Composable
fun rememberMotionOn(): Boolean {
    val ctx = LocalContext.current
    return remember { Settings.Global.getFloat(ctx.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) > 0f }
}
