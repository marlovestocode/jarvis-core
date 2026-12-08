package ai.jarvis.phone

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.ui.unit.dp
import kotlin.math.roundToInt

private val HUES = listOf(268f, 215f, 190f, 160f, 40f, 15f, 340f, 300f)

@Composable
fun SettingsScreen(state: AppState, top: Int, bottom: Int) {
    val p = LocalPalette.current
    val haptic = rememberHaptics()
    var confirm by remember { mutableStateOf(false) }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(start = 18.dp, end = 18.dp, top = top.dp, bottom = bottom.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
        item {
            Glass(Modifier.fillMaxWidth()) {
                Label("Theme")
                Spacer(Modifier.height(14.dp))
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    ThemeTile("Jarvis", "Your accent", Color.hsl(state.hue, 0.92f, 0.70f), Color(0xFF05050A), !state.disc, Modifier.weight(1f)) {
                        state.disc = false; state.saveLook()
                    }
                    ThemeTile("Jarvis Disc", "Black and gold", DiscGold, DiscBlack, state.disc, Modifier.weight(1f)) {
                        state.disc = true; state.materialYou = false; state.saveLook()
                    }
                }
            }
        }
        item {
            Glass(Modifier.fillMaxWidth()) {
                Label(if (state.disc) "Accent · off while Jarvis Disc is on" else "Accent")
                Spacer(Modifier.height(14.dp))
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    for (h in HUES) {
                        val on = !state.disc && !state.materialYou && (state.hue - h).let { it * it } < 1f
                        val ring by animateDpAsState(if (on) 2.dp else 0.dp, spring(Spring.DampingRatioMediumBouncy), label = "swatch")
                        Box(Modifier.tap(kind = TICK, scale = 0.82f) { state.hue = h; state.materialYou = false; state.disc = false; state.saveLook() }
                            .size(32.dp).clip(CircleShape).background(Color.hsl(h, 0.92f, 0.70f).copy(alpha = if (state.disc) 0.45f else 1f)).border(ring, Color.White, CircleShape))
                    }
                }
                Spacer(Modifier.height(18.dp))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("Hue", style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(0.3f))
                    Slider(state.hue, { v -> if (v.roundToInt() % 6 == 0) haptic(TICK); state.hue = v; state.materialYou = false; state.disc = false }, valueRange = 0f..359f, onValueChangeFinished = state::saveLook,
                        colors = SliderDefaults.colors(thumbColor = Color.White, activeTrackColor = p.accent, inactiveTrackColor = Color.White.copy(alpha = 0.1f)), modifier = Modifier.weight(1f))
                    Text("${state.hue.roundToInt()}°", style = MaterialTheme.typography.labelMedium, modifier = Modifier.weight(0.25f))
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("Glow", style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(0.3f))
                    Slider(state.glow, { v -> state.glow = v }, valueRange = 0f..1f, onValueChangeFinished = state::saveLook,
                        colors = SliderDefaults.colors(thumbColor = Color.White, activeTrackColor = p.accent, inactiveTrackColor = Color.White.copy(alpha = 0.1f)), modifier = Modifier.weight(1f))
                    Text("${(state.glow * 100).roundToInt()}%", style = MaterialTheme.typography.labelMedium, modifier = Modifier.weight(0.25f))
                }
                Spacer(Modifier.height(6.dp))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("Wallpaper colors", style = MaterialTheme.typography.bodyLarge)
                        Text("Material You picks the accent", style = MaterialTheme.typography.bodyMedium)
                    }
                    Switch(state.materialYou, { haptic(TICK); state.materialYou = it; if (it) state.disc = false; state.saveLook() }, colors = SwitchDefaults.colors(checkedTrackColor = p.accent))
                }
            }
        }
        item {
            Glass(Modifier.fillMaxWidth()) {
                Label("Voice")
                Spacer(Modifier.height(10.dp))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("Read replies aloud", style = MaterialTheme.typography.bodyLarge)
                        Text("Typed questions too. Spoken ones are always answered aloud.", style = MaterialTheme.typography.bodyMedium)
                    }
                    Switch(state.readAloud, { haptic(TICK); state.readAloud = it; state.saveLook() }, colors = SwitchDefaults.colors(checkedTrackColor = p.accent))
                }
            }
        }
        if (!state.resident) item {
            val ask = androidx.activity.compose.rememberLauncherForActivityResult(androidx.activity.result.contract.ActivityResultContracts.RequestMultiplePermissions()) { got ->
                state.tripHere = got.values.any { it }; state.saveTripHere()
            }
            Glass(Modifier.fillMaxWidth()) {
                Label("Trips")
                Spacer(Modifier.height(10.dp))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("Start trips where I am", style = MaterialTheme.typography.bodyLarge)
                        Text("Sends this phone's location to your PC only with a drive question, like \"how far am I from…\". Off: trips start from home.", style = MaterialTheme.typography.bodyMedium)
                    }
                    Switch(state.tripHere, { on ->
                        haptic(TICK)
                        if (on) ask.launch(arrayOf(android.Manifest.permission.ACCESS_FINE_LOCATION, android.Manifest.permission.ACCESS_COARSE_LOCATION))
                        else { state.tripHere = false; state.saveTripHere() }
                    }, colors = SwitchDefaults.colors(checkedTrackColor = p.accent))
                }
            }
        }
        item {
            Glass(Modifier.fillMaxWidth()) {
                Label("Connection")
                Spacer(Modifier.height(12.dp))
                Readout("PC", state.host)
                Spacer(Modifier.height(12.dp))
                Readout("Sign-in", "Fingerprint key · this phone only")
            }
        }
        item { PrimaryButton("Lock now") { haptic(CONFIRM); state.lock() } }
        item {
            Glass(Modifier.fillMaxWidth(), onClick = { if (confirm) { haptic(REJECT); state.unpair() } else confirm = true }, tint = Warn, radius = 18.dp) {
                Text(if (confirm) "Tap again to unpair this phone" else "Unpair this phone", style = MaterialTheme.typography.titleMedium.copy(color = Warn))
                Text("Deletes this phone's keys. Also remove it on the PC (Settings → Phone).", style = MaterialTheme.typography.bodyMedium)
            }
        }
    }
}

// a theme choice drawn as a small Disc: its face, a bezel in the theme's color, a lit centre. The chosen one gets a
// colored edge that springs in.
@Composable
private fun ThemeTile(name: String, sub: String, color: Color, face: Color, on: Boolean, modifier: Modifier, pick: () -> Unit) {
    val lit by animateFloatAsState(if (on) 1f else 0f, spring(Spring.DampingRatioMediumBouncy, Spring.StiffnessLow), label = "tile")
    val shape = RoundedCornerShape(18.dp)
    Column(modifier.tap(kind = CONFIRM, scale = 0.94f, onClick = pick).clip(shape)
        .background(Brush.verticalGradient(listOf(color.copy(alpha = 0.06f + 0.10f * lit), Color.White.copy(alpha = 0.02f))))
        .border((0.6f + 1.2f * lit).dp, color.copy(alpha = 0.18f + 0.6f * lit), shape).padding(14.dp)) {
        Canvas(Modifier.size(46.dp)) {
            val r = size.minDimension / 2
            drawCircle(face, r)
            drawCircle(Brush.sweepGradient(listOf(color, color.copy(alpha = 0.35f), color, color.copy(alpha = 0.35f), color)), r - 2.dp.toPx(), style = Stroke(2.4.dp.toPx()))
            for (i in 0 until 24) {
                val a = Math.toRadians(i * 15.0)
                val o = Offset(center.x + Math.cos(a).toFloat() * r * 0.62f, center.y + Math.sin(a).toFloat() * r * 0.62f)
                drawCircle(color.copy(alpha = 0.25f + 0.3f * lit), 0.9.dp.toPx(), o)
            }
            drawCircle(Brush.radialGradient(listOf(Color.White, color, color.copy(alpha = 0f)), center, r * 0.42f), r * 0.42f)
        }
        Spacer(Modifier.height(10.dp))
        Text(name, style = MaterialTheme.typography.titleMedium)
        Text(sub, style = MaterialTheme.typography.bodyMedium)
    }
}
