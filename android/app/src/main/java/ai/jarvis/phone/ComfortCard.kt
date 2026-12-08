package ai.jarvis.phone

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/**
 * The Weather page's Comfort card: what the next hours will feel like to you, in clothes. Jarvis's own estimate (tagged so),
 * from the hourly forecast. A strip shows the bands hour by hour; below it, each band's time range, the best time to be outside,
 * and the tuning: runs cold / average / runs warm, and "felt colder" / "felt warmer" for a smaller nudge. onShift null: read only.
 */
@Composable
fun ComfortCard(w: Weather, shift: Int, now: Long, onShift: ((Int) -> Unit)?) {
    val f = Comfort.forecast(w, shift) ?: return
    val p = LocalPalette.current
    val haptic = rememberHaptics()
    Panel("WX-04", "How it will feel", Modifier.fillMaxWidth()) {
        JarvisTag()
        Spacer(Modifier.height(8.dp))
        Text(f.headline, style = TextStyle(fontSize = 18.sp, lineHeight = 24.sp, fontWeight = FontWeight.SemiBold, color = p.ink))
        Text(f.wear, Modifier.padding(top = 2.dp), style = TextStyle(fontSize = 14.sp, lineHeight = 19.sp, color = p.mut))
        Spacer(Modifier.height(14.dp))
        // the strip: one cell per hour in its band's colour, so a change shows where it falls
        Row(Modifier.fillMaxWidth().height(10.dp).clip(RoundedCornerShape(5.dp))
            .semantics { contentDescription = f.spans.mapIndexed { i, s -> "${Comfort.rangeText(s, i == 0)}: ${s.tier.short}" }.joinToString(". ") }) {
            f.spans.forEach { s -> Box(Modifier.weight(s.hours.toFloat()).height(10.dp).background(Color(s.tier.color))) }
        }
        Spacer(Modifier.height(10.dp))
        f.spans.take(4).forEachIndexed { i, s ->
            Row(Modifier.fillMaxWidth().padding(vertical = 3.dp), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(8.dp).clip(RoundedCornerShape(50)).background(Color(s.tier.color)))
                Spacer(Modifier.width(10.dp))
                Text(Comfort.rangeText(s, i == 0), Modifier.weight(1f), style = monoStyle(12.5f, p.mut))
                Text(s.tier.short, style = TextStyle(fontSize = 14.sp, fontWeight = FontWeight.Medium, color = p.ink))
            }
        }
        f.best?.let { b ->
            Text("Best time outside: ${hourName(b.time)}", Modifier.padding(top = 8.dp), style = TextStyle(fontSize = 14.sp, color = p.ink))
        }
        if (onShift != null) {
            Spacer(Modifier.height(14.dp))
            Text(Comfort.tuneText(shift, w.unitT), style = monoStyle(11.5f, p.mut))
            Spacer(Modifier.height(8.dp))
            // three presets as a radio group; each a full 44 dp target
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                listOf("I run cold" to -Comfort.PRESET, "Average" to 0, "I run warm" to Comfort.PRESET).forEach { (name, v) ->
                    val on = shift == v
                    val shape = RoundedCornerShape(12.dp)
                    Box(Modifier.weight(1f).heightIn(min = 44.dp).tap(kind = TICK, scale = 0.95f, role = Role.RadioButton) { onShift(v) }
                        .semantics { selected = on; role = Role.RadioButton }
                        .clip(shape).background(if (on) p.accent.copy(alpha = 0.16f) else Color.Transparent).border(1.dp, if (on) p.accent else p.line2, shape),
                        contentAlignment = Alignment.Center) {
                        Text(name, style = TextStyle(fontSize = 13.5.sp, fontWeight = if (on) FontWeight.SemiBold else FontWeight.Normal, color = if (on) p.ink else p.mut, textAlign = TextAlign.Center), maxLines = 1)
                    }
                }
            }
            // the smaller nudge, for "it said T-shirt and I was cold"
            Row(Modifier.fillMaxWidth().padding(top = 6.dp)) {
                Btn("Felt colder", BtnKind.G, Modifier.weight(1f), enabled = shift > -Comfort.MAX_SHIFT) { haptic(TICK); onShift(shift - Comfort.NUDGE) }
                Btn("Felt warmer", BtnKind.G, Modifier.weight(1f), enabled = shift < Comfort.MAX_SHIFT) { haptic(TICK); onShift(shift + Comfort.NUDGE) }
            }
        }
        PanelFoot(WxWords.ageLine(WxMeta(w.at, "Jarvis estimate from Open-Meteo hourly", false), WxLimits.FORECAST, now))
    }
}
