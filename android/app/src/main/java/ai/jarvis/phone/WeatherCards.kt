package ai.jarvis.phone

import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.core.animateFloat
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.time.Instant
import java.time.ZoneId
import java.util.Locale
import kotlin.math.roundToInt

// The Weather page's cards from /api/weather/detail. Three kinds of text, never mixed: the PC's data (numbers), Jarvis's own
// analysis (labelled "Jarvis analysis", never shown as a percent chance), and the National Weather Service's words (in their own
// box, word for word, with the issue time, nothing in them a link). Every card says where its data came from and how old it is,
// and greys out as "last known" past its limit (WxLimits).

private val NwsInk = Color(0xFFDCE6F0)
private val Orange = Color(0xFFFF9A3C)

/** A card with its source and age at the foot; greyed with "Last known" when stale. warnStale: stale reads as a warning. */
@Composable
fun WxPanel(code: String, title: String, meta: WxMeta, limit: Long, now: Long, warnStale: Boolean = false, content: @Composable ColumnScope.() -> Unit) {
    val stale = WxWords.isStale(meta, limit, now)
    Panel(code, title, Modifier.fillMaxWidth(), status = if (stale) "Last known" else "", statusColor = if (warnStale) Warn else Sun) {
        Column(Modifier.graphicsLayer { alpha = if (stale && !warnStale) 0.55f else 1f }, content = content)
        if (stale && warnStale) { Spacer(Modifier.height(8.dp)); Text("May be out of date", style = monoStyle(12f, Warn, FontWeight.Medium)) }
        PanelFoot(WxWords.ageLine(meta, limit, now))
    }
}

/** The small label over Jarvis's own numbers. */
@Composable
fun JarvisTag(modifier: Modifier = Modifier) {
    val p = LocalPalette.current
    Text("JARVIS ANALYSIS", modifier.clip(RoundedCornerShape(6.dp)).background(p.accent.copy(alpha = 0.10f)).padding(horizontal = 6.dp, vertical = 2.dp),
        style = monoStyle(10f, p.accent, FontWeight.Medium, 0.1f), maxLines = 1)
}

/**
 * The National Weather Service's own words, in a box of their own: labelled, with the office and the issue time. Plain text: no
 * styling as Jarvis's, nothing tappable inside it.
 */
@Composable
fun NwsBox(issued: String, office: String, modifier: Modifier = Modifier, title: String = "National Weather Service", content: @Composable ColumnScope.() -> Unit) {
    val p = LocalPalette.current
    Column(modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(Color(0xFF0B1118)).border(1.dp, p.line2, RoundedCornerShape(12.dp)).padding(12.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(title.uppercase(), Modifier.weight(1f).semantics { heading() }, style = monoStyle(10.5f, p.mut, FontWeight.Medium, 0.12f), maxLines = 1)
            if (office.isNotBlank()) Text(office, style = monoStyle(10.5f, p.fnt))
        }
        if (issued.isNotBlank()) Text("Issued $issued", style = monoStyle(10.5f, p.fnt))
        Spacer(Modifier.height(8.dp))
        content()
    }
}

@Composable
fun NwsText(text: String) = Text(WxWords.unwrap(text), style = MaterialTheme.typography.bodyMedium.copy(fontSize = 13.5.sp, lineHeight = 20.sp, color = NwsInk))

// ---------- 1. alert banners and Jarvis's threat line ----------
@Composable
fun AlertBanners(w: Weather, now: Long) {
    val stale = now - w.at > WxLimits.ALERTS
    for (a in w.alerts) {
        var open by remember(a.event, a.ends) { mutableStateOf(false) }
        val c = if (a.severity.lowercase() in setOf("extreme", "severe") || a.event.contains("Warning", true)) Warn else Orange
        Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(c.copy(alpha = 0.14f)).border(1.dp, c.copy(alpha = 0.5f), RoundedCornerShape(16.dp))) {
            Row(Modifier.tap(scale = 0.98f) { open = !open }.fillMaxWidth().padding(horizontal = 14.dp, vertical = 12.dp)
                .semantics { contentDescription = "${a.event}" + (a.ends.takeIf { it.isNotBlank() }?.let { ", until ${untilText(it)}" } ?: "") + ". ${if (open) "Hide" else "Show"} the full text" },
                verticalAlignment = Alignment.CenterVertically) {
                Icon(Ic.Alert, c, 18.dp)
                Spacer(Modifier.width(10.dp))
                Column(Modifier.weight(1f)) {
                    Text(a.event, style = MaterialTheme.typography.titleMedium)
                    Text(listOfNotNull(a.ends.takeIf { it.isNotBlank() }?.let { "Until ${untilText(it)}" }, if (stale) "may be out of date" else null).joinToString(" · ").ifEmpty { "In effect" },
                        style = monoStyle(12f, if (stale) Sun else c))
                }
                Glyph(G.Chev, Faint, 14.dp, Modifier.graphicsLayer { rotationZ = if (open) 90f else 0f })
            }
            AnimatedVisibility(open, enter = expandVertically() + fadeIn(), exit = shrinkVertically() + fadeOut()) {
                NwsBox("", "", Modifier.padding(start = 10.dp, end = 10.dp, bottom = 10.dp), title = "National Weather Service · alert text") {
                    if (a.headline.isNotBlank()) { NwsText(a.headline); Spacer(Modifier.height(8.dp)) }
                    if (a.description.isNotBlank()) NwsText(a.description)
                    if (a.instruction.isNotBlank()) { Spacer(Modifier.height(8.dp)); NwsText(a.instruction) }
                    Spacer(Modifier.height(8.dp))
                    Text(WxWords.ageLine(WxMeta(w.at, "NWS", false), WxLimits.ALERTS, now), style = monoStyle(10.5f, if (stale) Sun else Faint))
                }
            }
        }
    }
}

@Composable
fun ThreatLine(t: Threat, now: Long) {
    if (!t.shown) return
    val c = if (t.level in setOf("severe", "extreme")) Warn else Sun
    val stale = WxWords.isStale(t.meta, WxLimits.ALERTS, now)
    Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(c.copy(alpha = 0.08f)).border(1.dp, c.copy(alpha = 0.3f), RoundedCornerShape(14.dp)).padding(12.dp),
        verticalAlignment = Alignment.Top) {
        Text("JARVIS", Modifier.padding(top = 2.dp), style = monoStyle(10.5f, c, FontWeight.SemiBold, 0.12f))
        Spacer(Modifier.width(10.dp))
        Column(Modifier.weight(1f)) {
            Text(t.line, style = MaterialTheme.typography.bodyMedium.copy(fontSize = 14.sp))
            Text(WxWords.ageLine(t.meta, WxLimits.ALERTS, now) + if (stale) " · may be out of date" else "", style = monoStyle(10.5f, if (stale) Sun else Faint))
        }
    }
}

// ---------- 2. rain in the next 6 hours ----------
@Composable
fun RainCard(r: RainNext, now: Long) = WxPanel("WX-02", "Next 6 hours", r.meta, WxLimits.RAIN, now) {
    val wet = r.wetNow || r.start != null
    Text(WxWords.rainSentence(r, now), style = MaterialTheme.typography.titleMedium.copy(color = if (wet) Color(0xFF9DBBFF) else LocalPalette.current.ink))
    val slots = r.slots.take(24)
    if (slots.isNotEmpty() && slots.any { it.inches > 0 }) {
        Spacer(Modifier.height(12.dp))
        val top = maxOf(slots.maxOf { it.inches }, r.peak ?: 0.0, 0.05)
        Canvas(Modifier.fillMaxWidth().height(64.dp).semantics { contentDescription = "Rain every 15 minutes, up to ${WxWords.inches(top)}" }) {
            val gap = 2.dp.toPx(); val bw = (size.width - gap * (24 - 1)) / 24
            slots.forEachIndexed { i, s ->
                val h = (size.height * (s.inches / top)).toFloat().coerceAtLeast(if (s.inches > 0) 2.dp.toPx() else 1.dp.toPx())
                drawRoundRect(if (s.inches > 0) Rain.copy(alpha = 0.45f + 0.55f * (s.inches / top).toFloat()) else Color.White.copy(alpha = 0.08f),
                    Offset(i * (bw + gap), size.height - h), Size(bw, h), CornerRadius(2.dp.toPx()))
            }
        }
        Row(Modifier.fillMaxWidth().padding(top = 4.dp)) {
            listOf(0, 8, 16).forEach { i -> slots.getOrNull(i)?.let { Text(WxWords.clock(it.t), Modifier.weight(1f), style = monoStyle(10.5f, Faint)) } }
            slots.lastOrNull()?.let { Text(WxWords.clock(it.t), style = monoStyle(10.5f, Faint)) }
        }
    }
}

// ---------- 3. severe weather outlook (SPC) ----------
@Composable
fun OutlookCard(o: Outlook, now: Long) {
    if (!o.worthShowing) return
    WxPanel("WX-03", "Severe weather outlook", o.meta, WxLimits.ALERTS, now, warnStale = true) {
        o.days.take(3).forEachIndexed { i, d ->
            if (i > 0) Spacer(Modifier.height(12.dp))
            val c = Color(WxWords.spcColor(d.cat))
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.semantics(mergeDescendants = true) { }) {
                Text(d.label.ifBlank { "Day ${d.day}" }, Modifier.width(78.dp), style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Medium))
                Row(Modifier.weight(1f), horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                    for (k in 1..d.of.coerceIn(1, 5)) Box(Modifier.weight(1f).height(8.dp).clip(RoundedCornerShape(2.dp)).background(if (k <= d.level) c else Color.White.copy(alpha = 0.08f)))
                }
                Spacer(Modifier.width(10.dp))
                Text("${d.level} of ${d.of}", style = monoStyle(12f, LocalPalette.current.mut))
            }
            Text(listOf(d.name.ifBlank { d.cat }, d.cat).distinct().filter { it.isNotBlank() }.joinToString(" · "), Modifier.padding(start = 78.dp, top = 2.dp), style = monoStyle(12f, c))
            if (i == 0) {
                val risks = listOfNotNull(d.tornado?.let { "Tornado" to it }, d.hail?.let { "Hail" to it }, d.wind?.let { "Wind" to it }).filter { it.second.pct != null }
                if (risks.isNotEmpty()) {
                    Spacer(Modifier.height(10.dp))
                    Row(Modifier.fillMaxWidth()) {
                        risks.forEach { (name, r) ->
                            Column(Modifier.weight(1f)) {
                                Label(name, color = Faint)
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Text("${r.pct}%", style = MaterialTheme.typography.titleMedium.copy(fontFamily = Mono, fontSize = 15.sp))
                                    if (r.sig) { Spacer(Modifier.width(6.dp)); Text("SIG", Modifier.border(1.dp, Warn, RoundedCornerShape(4.dp)).padding(horizontal = 4.dp), style = monoStyle(9.5f, Warn, FontWeight.SemiBold)) }
                                }
                            }
                        }
                    }
                    if (risks.any { it.second.sig }) Text("SIG: the SPC's hatched area, a chance of significant severe weather", Modifier.padding(top = 6.dp), style = monoStyle(10.5f, Faint))
                    Text("SPC probabilities within 25 miles of home", Modifier.padding(top = 4.dp), style = monoStyle(10.5f, Faint))
                }
            }
        }
    }
}

// ---------- 6. how good is this forecast? ----------
@Composable
fun QualityCard(c: Confidence?, t: TrackRecord?, ch: Changes?, now: Long, unitT: String, unitW: String) {
    val changes = ch?.let { WxWords.changeLines(it, now) }.orEmpty()
    if ((c == null || c.fields.isEmpty()) && t == null && changes.isEmpty()) return
    val meta = listOfNotNull(c?.meta, t?.meta, ch?.meta).minBy { it.at }
    WxPanel("WX-06", "How good is this forecast?", meta, if (t != null && c == null && ch == null) WxLimits.SLOW else WxLimits.FORECAST, now) {
        JarvisTag()
        if (c != null && c.fields.isNotEmpty()) {
            Spacer(Modifier.height(10.dp))
            Label("Today's confidence", color = Faint)
            Spacer(Modifier.height(6.dp))
            c.fields.forEach { a ->
                Row(Modifier.fillMaxWidth().padding(vertical = 3.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(WxWords.fieldName(a.field), Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
                    Column(horizontalAlignment = Alignment.End) {
                        Text("Models agree: ${a.agree}", style = monoStyle(12.5f, when (a.agree) { "high" -> Good; "medium" -> Sun; else -> Warn }, FontWeight.Medium))
                        WxWords.spreadLine(a, unitT, unitW)?.let { Text(it, style = monoStyle(11f, Faint)) }
                    }
                }
            }
            listOfNotNull(c.models?.let { "$it models" }, c.hours?.let { "next $it hours" }).takeIf { it.isNotEmpty() }?.let {
                Text("Agreement across ${it.joinToString(", ")}. Not a chance of anything happening.", Modifier.padding(top = 4.dp), style = monoStyle(10.5f, Faint))
            }
        }
        if (t != null) {
            Spacer(Modifier.height(14.dp))
            Label("Track record", color = Faint)
            Spacer(Modifier.height(6.dp))
            WxWords.trackLines(t).forEach { Text(it, style = MaterialTheme.typography.bodyMedium.copy(fontSize = 13.5.sp)) }
            if (t.ready && t.byLead.any { it.highErr != null }) {
                Spacer(Modifier.height(10.dp))
                val leads = t.byLead.filter { it.lead in 1..7 && it.highErr != null }
                val top = leads.maxOf { it.highErr!! }.coerceAtLeast(1.0)
                Text("Average miss on the high, by days ahead", style = monoStyle(10.5f, Faint))
                Spacer(Modifier.height(4.dp))
                leads.forEach { l ->
                    Row(Modifier.fillMaxWidth().padding(vertical = 2.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text("${l.lead}d", Modifier.width(28.dp), style = monoStyle(11f, LocalPalette.current.mut))
                        Box(Modifier.weight(1f).height(8.dp)) {
                            Box(Modifier.fillMaxWidth((l.highErr!! / top).toFloat().coerceIn(0.04f, 1f)).height(8.dp).clip(RoundedCornerShape(3.dp)).background(LocalPalette.current.accent.copy(alpha = 0.7f)))
                        }
                        Text(" %.1f°".format(Locale.US, l.highErr), Modifier.width(48.dp), style = monoStyle(11f, LocalPalette.current.mut))
                    }
                }
            }
        }
        if (changes.isNotEmpty()) {
            Spacer(Modifier.height(14.dp))
            Label("What changed", color = Faint)
            Spacer(Modifier.height(6.dp))
            changes.forEach { Text(it, style = MaterialTheme.typography.bodyMedium.copy(fontSize = 13.5.sp)) }
        }
    }
}

// ---------- 7. the official forecast and the forecaster's discussion ----------
@Composable
fun OfficialCard(o: Official?, d: Discussion?, now: Long) {
    if ((o == null || o.periods.isEmpty()) && (d == null || d.sections.isEmpty())) return
    val meta = o?.meta ?: d!!.meta
    WxPanel("NWS-07", "Official forecast", meta, if (o != null) WxLimits.FORECAST else WxLimits.SLOW, now) {
        if (o != null && o.periods.isNotEmpty()) NwsBox(o.issued, o.office) {
            o.periods.forEachIndexed { i, p ->
                if (i > 0) Box(Modifier.fillMaxWidth().padding(vertical = 8.dp).height(0.6.dp).background(Hairline))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(p.name, Modifier.weight(1f), style = MaterialTheme.typography.titleSmall.copy(color = NwsInk))
                    p.temp?.let { Text("$it°${p.unit}", style = monoStyle(13f, NwsInk)) }
                }
                if (p.short.isNotBlank() || p.wind.isNotBlank()) Text(listOf(p.short, p.wind).filter { it.isNotBlank() }.joinToString(" · "), style = monoStyle(11.5f, Muted))
                if (p.text.isNotBlank()) { Spacer(Modifier.height(4.dp)); NwsText(p.text) }
            }
        }
        if (d != null && d.sections.isNotEmpty()) {
            var open by remember { mutableStateOf(false) }
            Spacer(Modifier.height(10.dp))
            Btn(if (open) "Hide the forecaster's discussion" else "Read the forecaster's discussion", BtnKind.S, Modifier.fillMaxWidth(), glyph = G.News) { open = !open }
            AnimatedVisibility(open, enter = expandVertically() + fadeIn(), exit = shrinkVertically() + fadeOut()) {
                Column(Modifier.padding(top = 10.dp)) {
                    NwsBox(d.issued, d.office, title = "National Weather Service · forecast discussion") {
                        d.sections.forEachIndexed { i, s ->
                            if (i > 0) Spacer(Modifier.height(12.dp))
                            if (s.title.isNotBlank()) Text(s.title, Modifier.semantics { heading() }, style = monoStyle(11.5f, NwsInk, FontWeight.SemiBold, 0.06f))
                            Text(s.text.replace("\r", "").trim('\n'), style = monoStyle(11.5f, NwsInk).copy(lineHeight = 17.sp))
                        }
                    }
                    if (o != null) Text(WxWords.ageLine(d.meta, WxLimits.SLOW, now), Modifier.padding(top = 6.dp), style = monoStyle(10.5f, Faint))
                }
            }
        }
    }
}

// ---------- 9. tonight's sky ----------
@Composable
fun SkyCard(s: SkyDetail, now: Long) {
    if (s.sun == null && s.moon == null && s.nights.isEmpty()) return
    WxPanel("WX-09", "Tonight's sky", s.meta, WxLimits.SLOW, now) {
        JarvisTag()
        Spacer(Modifier.height(10.dp))
        s.sun?.let { sun ->
            val cells = listOfNotNull(sun.dawn?.let { "Dawn" to it }, sun.rise?.let { "Sunrise" to it }, sun.set?.let { "Sunset" to it }, sun.dusk?.let { "Dusk" to it })
            if (cells.isNotEmpty()) Row(Modifier.fillMaxWidth()) { cells.forEach { (k, v) -> Readout(k, WxWords.clock(v), Modifier.weight(1f)) } }
        }
        s.moon?.let { m ->
            Spacer(Modifier.height(12.dp))
            Row(verticalAlignment = Alignment.CenterVertically) {
                MoonDisc(m.lit ?: 0.0, m.phase.contains("wan", true))
                Spacer(Modifier.width(10.dp))
                Column {
                    Text(m.phase.ifBlank { "Moon" }, style = MaterialTheme.typography.titleMedium)
                    Text(listOfNotNull(m.lit?.let { "${(it * 100).roundToInt()}% lit" }, m.rise?.let { "rises ${WxWords.clock(it)}" }, m.set?.let { "sets ${WxWords.clock(it)}" }).joinToString(" · "),
                        style = monoStyle(11.5f, Muted))
                }
            }
        }
        if (s.nights.isNotEmpty()) {
            Spacer(Modifier.height(14.dp))
            Label("Stargazing", color = Faint)
            val today = Instant.ofEpochMilli(now).atZone(ZoneId.systemDefault()).toLocalDate()
            s.nights.take(4).forEach { n ->
                Spacer(Modifier.height(8.dp))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(WxWords.dayName(n.date, today).let { if (it == "Today") "Tonight" else "$it night" }, Modifier.width(118.dp), style = MaterialTheme.typography.bodyMedium)
                    Box(Modifier.weight(1f).height(6.dp).clip(RoundedCornerShape(3.dp)).background(Color.White.copy(alpha = 0.08f))) {
                        Box(Modifier.fillMaxWidth((n.score ?: 0.0).toFloat().coerceIn(0.02f, 1f)).height(6.dp).clip(RoundedCornerShape(3.dp)).background(LocalPalette.current.accent))
                    }
                    Text(WxWords.skyWord(n), Modifier.width(76.dp).padding(start = 10.dp), style = monoStyle(12f, LocalPalette.current.ink, FontWeight.Medium))
                }
                val why = listOfNotNull(
                    n.hurts.takeIf { it.isNotEmpty() }?.let { "Held back by: " + it.joinToString(", ") { h -> h.lowercase() } },
                    if (n.dew) "dew likely, cover the lens" else null,
                    if (n.bestFrom != null && n.bestTo != null) "best ${WxWords.clock(n.bestFrom)} to ${WxWords.clock(n.bestTo)}" else null,
                )
                if (why.isNotEmpty()) Text(why.joinToString(" · "), Modifier.padding(start = 118.dp), style = monoStyle(11f, if (n.dew) Sun else Faint))
            }
        }
    }
}

@Composable
private fun MoonDisc(lit: Double, waning: Boolean) = Canvas(Modifier.size(28.dp)) {
    val r = size.minDimension / 2
    drawCircle(Color.White.copy(alpha = 0.10f), r)
    // the lit part, roughly: a circle offset away from the dark side
    val shift = (1 - lit.toFloat().coerceIn(0f, 1f)) * 2 * r * (if (waning) 1 else -1)
    drawContext.canvas.save()
    drawContext.canvas.clipPath(androidx.compose.ui.graphics.Path().apply { addOval(androidx.compose.ui.geometry.Rect(center, r)) })
    drawCircle(Color(0xFFEDE6C8), r, Offset(center.x - shift, center.y))
    drawContext.canvas.restore()
}

// ---------- 10. smart alerts (read only) ----------
@Composable
fun SmartAlertsCard(on: List<AlertSwitch>, notificationsAllowed: Boolean, askNotifications: () -> Unit,
                    pending: String? = null, note: String? = null, onToggle: ((String, Boolean) -> Unit)? = null) {
    if (on.isEmpty()) return
    Panel("WX-10", "Smart alerts", Modifier.fillMaxWidth(), status = if (pending != null) "Confirm" else "", statusColor = Sun) {
        on.forEach { a ->
            val busy = pending == a.key
            Row(Modifier.fillMaxWidth().heightIn(min = 44.dp).padding(vertical = 2.dp).semantics(mergeDescendants = onToggle == null) { }, verticalAlignment = Alignment.CenterVertically) {
                LiveDot(if (busy) Sun else if (a.on) Good else Faint)
                Spacer(Modifier.width(10.dp))
                Text(a.name, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
                if (onToggle == null) Text(if (a.on) "On" else "Off", style = monoStyle(12f, if (a.on) Good else Faint, FontWeight.Medium))
                else Box(Modifier.graphicsLayer { alpha = if (pending != null && !busy) 0.45f else 1f }) {
                    // the switch shows where it will land while the fingerprint and the PC answer; it settles back if not
                    Switch(if (busy) !a.on else a.on, "${a.name} alerts") { want -> if (pending == null) onToggle(a.key, want) }
                }
            }
        }
        Spacer(Modifier.height(6.dp))
        AnimatedVisibility(note != null, enter = fadeIn() + expandVertically(), exit = fadeOut() + shrinkVertically()) {
            Text(note ?: "", Modifier.padding(bottom = 6.dp), style = monoStyle(11.5f, Sun))
        }
        Text(if (onToggle != null) "Changing one asks for your fingerprint. Alerts are sent by the PC." else "Change these in Jarvis settings on the PC.",
            style = monoStyle(11.5f, Faint))
        if (!notificationsAllowed && on.any { it.on }) {
            Spacer(Modifier.height(10.dp))
            Pill("Allow notifications on this phone  ›", Sun, Modifier.tap(onClick = askNotifications).minimumInteractiveComponentSize())
        }
    }
}

// ---------- while the detail loads ----------
@Composable
fun WxSkeleton(title: String) {
    val p = LocalPalette.current
    val a by androidx.compose.animation.core.rememberInfiniteTransition(label = "sk").animateFloat(0.05f, 0.12f,
        androidx.compose.animation.core.infiniteRepeatable(androidx.compose.animation.core.tween(900), androidx.compose.animation.core.RepeatMode.Reverse), label = "a")
    Panel("WX", title, Modifier.fillMaxWidth(), status = "Loading", statusColor = Sun) {
        listOf(0.8f, 0.55f, 0.65f).forEach { f -> Box(Modifier.padding(vertical = 5.dp).fillMaxWidth(f).height(12.dp).clip(RoundedCornerShape(4.dp)).background(p.ink.copy(alpha = a))) }
    }
}
