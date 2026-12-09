package ai.jarvis.phone

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

// StockMan at a glance on Home (owner only; Stock.kt). A resident's phone never draws it, and it hides when the PC has no StockMan.
// The kill switch is the button at the bottom: the PC asks for a fresh fingerprint either way. Paper money only.

private val SpyLine = Color(0xFF93A6BB)

@Composable
fun StockPanel(state: AppState, actions: List<PanelAction>, modifier: Modifier = Modifier) {
    val p = LocalPalette.current
    val g = state.stock
    val status = g?.let(StockWords::status) ?: "…"
    val color = when { g == null -> p.mut; g.killed || g.status == "attention" -> Warn; g.status == "off" || g.mode == "dry" -> Sun; else -> Good }
    Panel("STK-04", "StockMan", modifier.anchor("stock"), status = status, statusColor = color, age = g?.let { ago(it.at) } ?: "", actions = actions) {
        if (g == null) { Text(state.stockNote ?: "Reading the paper account…", style = TextStyle(fontSize = 13.sp, color = p.mut)); return@Panel }
        // the account: its last close, and today against SPY (ahead green, behind amber)
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.Bottom) {
            Text(StockGlance.money(g.equity), Modifier.semantics { contentDescription = "Paper account ${StockGlance.money(g.equity)}" }, style = TextStyle(fontSize = 26.sp, fontWeight = FontWeight.SemiBold, color = p.ink))
            Spacer(Modifier.width(8.dp))
            Text("paper", Modifier.padding(bottom = 4.dp), style = monoStyle(11f, p.mut))
            Spacer(Modifier.weight(1f))
            Text(if (g.marketOpen) "Market open" else "Market closed", Modifier.padding(bottom = 4.dp), style = monoStyle(11f, if (g.marketOpen) Good else p.mut))
        }
        StockWords.today(g)?.let { t ->
            val ahead = (g.dayPct ?: 0.0) >= (g.daySpy ?: 0.0)
            Text(t, Modifier.padding(top = 2.dp), style = monoStyle(12.5f, if (ahead) Good else Sun))
        }
        StockWords.sinceLine(g)?.let { Text(it, style = monoStyle(11.5f, p.mut)) }
        if (g.curve.size >= 2) {
            TwoLines(g.curve.map { it.account }, g.curve.map { it.spy }, p.accent, Modifier.padding(top = 10.dp).fillMaxWidth().height(40.dp)
                .semantics { contentDescription = "Account against SPY over the last ${g.curve.size} closes" })
            Row(Modifier.padding(top = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                Dot(p.accent, 6.dp); Text(" Account   ", style = monoStyle(10.5f, p.mut)); Dot(SpyLine, 6.dp); Text(" SPY", style = monoStyle(10.5f, p.mut))
            }
        }
        Column(Modifier.padding(top = 10.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Text(StockWords.mode(g), style = TextStyle(fontSize = 13.sp, color = if (g.killed) Warn else p.ink, fontWeight = if (g.killed) FontWeight.SemiBold else FontWeight.Normal))
            g.killedReason?.takeIf { g.killed }?.let { Text(it, style = TextStyle(fontSize = 12.sp, color = p.mut)) }
            if (g.mode != null) Text(StockWords.positions(g), style = monoStyle(11.5f, p.mut), maxLines = 2)
            StockWords.plan(g.plan)?.let { Text(it, style = monoStyle(11.5f, p.mut), maxLines = 2) }
        }
        // what needs a look, from the same checks as the hourly report (the kill switch line is already said above)
        g.issues.filterNot { g.killed && it.startsWith("KILL SWITCH") }.take(3).forEach { i ->
            Row(Modifier.padding(top = 6.dp), verticalAlignment = Alignment.Top) {
                Glyph(G.Alert, Warn, 14.dp, Modifier.padding(top = 2.dp)); Spacer(Modifier.width(6.dp))
                Text(i, style = TextStyle(fontSize = 12.sp, color = p.ink))
            }
        }
        if (state.stockCanSwitch && g.mode != null) {
            Btn(if (state.stockSwitching) "Waiting for your fingerprint…" else StockWords.switchLabel(g), if (g.killed) BtnKind.S else BtnKind.D,
                Modifier.padding(top = 12.dp).fillMaxWidth(), glyph = if (g.killed) G.Play else G.Power, enabled = !state.stockSwitching) { state.switchStock(on = g.killed) }
        }
        state.stockNote?.let { Text(it, Modifier.padding(top = 6.dp), style = TextStyle(fontSize = 12.sp, color = p.mut)) }
        Text("Paper money only.", Modifier.padding(top = 8.dp), style = monoStyle(10f, p.fnt))
    }
}

/** The account (accent) and SPY (grey) on one axis, as % from the first close shown. */
@Composable
private fun TwoLines(a: List<Double>, s: List<Double>, color: Color, modifier: Modifier) {
    Canvas(modifier) {
        val all = a + s
        val lo = all.min(); val hi = all.max(); val span = (hi - lo).takeIf { it > 0 } ?: 1.0
        fun path(v: List<Double>) = Path().apply { v.forEachIndexed { i, x -> val o = Offset(size.width * i / (v.size - 1).coerceAtLeast(1), (size.height * (1 - (x - lo) / span)).toFloat()); if (i == 0) moveTo(o.x, o.y) else lineTo(o.x, o.y) } }
        if (lo < 0 && hi > 0) { val y = (size.height * (1 - (0 - lo) / span)).toFloat(); drawLine(SpyLine.copy(alpha = 0.25f), Offset(0f, y), Offset(size.width, y), 1.dp.toPx()) }
        drawPath(path(s), SpyLine, style = Stroke(1.4.dp.toPx(), cap = StrokeCap.Round))
        drawPath(path(a), color, style = Stroke(1.8.dp.toPx(), cap = StrokeCap.Round))
    }
}
