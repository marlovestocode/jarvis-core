package ai.jarvis.phone

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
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
import androidx.compose.ui.graphics.Color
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
                Label("Accent")
                Spacer(Modifier.height(14.dp))
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    for (h in HUES) {
                        val on = !state.materialYou && (state.hue - h).let { it * it } < 1f
                        Box(Modifier.size(32.dp).clip(CircleShape).background(Color.hsl(h, 0.92f, 0.70f)).border(if (on) 2.dp else 0.dp, Color.White, CircleShape)
                            .clickable { haptic(TICK); state.hue = h; state.materialYou = false; state.saveLook() })
                    }
                }
                Spacer(Modifier.height(18.dp))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("Hue", style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(0.3f))
                    Slider(state.hue, { v -> if (v.roundToInt() % 6 == 0) haptic(TICK); state.hue = v; state.materialYou = false }, valueRange = 0f..359f, onValueChangeFinished = state::saveLook,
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
                    Switch(state.materialYou, { haptic(TICK); state.materialYou = it; state.saveLook() }, colors = SwitchDefaults.colors(checkedTrackColor = p.accent))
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
