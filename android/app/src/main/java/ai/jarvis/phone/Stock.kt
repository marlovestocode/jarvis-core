package ai.jarvis.phone

import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.abs
import kotlin.math.roundToLong

// StockMan at a glance (owner only, 2026-12-08): the PC's paper-trading sandbox as one small card on Home and one home screen widget.
// The PC builds it from numbers only (src/core/stockman/jarvis/glance.js); this file reads it and says it in words. Never on a resident's
// phone: the PC refuses /api/stockman to one, sends her widget nothing, and the app never shows the card. Paper money only.
// The kill switch (Pause / Resume) is a button on the card; the PC asks for a fresh fingerprint either way (stockman:pause / stockman:resume).

data class StockPlan(val day: String, val orders: Int, val state: String, val sent: Int?, val failed: Int?, val refused: Int)

data class StockPoint(val day: String, val account: Double, val spy: Double)

data class StockGlance(
    val status: String,          // ok | attention | off
    val engine: String,
    val marketOpen: Boolean,
    val marketText: String,
    val issues: List<String>,
    val mode: String?,           // live | dry | killed; null: the sandbox is off or unreadable
    val killedReason: String?,
    val equity: Long?,
    val dayPct: Double?, val daySpy: Double?,
    val sincePct: Double?, val sinceSpy: Double?, val since: String?,
    val positions: Int,
    val holding: List<String>,
    val plan: StockPlan?,
    val curve: List<StockPoint>,
    val at: Long,
) {
    val killed get() = mode == "killed"

    companion object {
        private fun d(j: JSONObject?, k: String): Double? = j?.takeIf { it.has(k) && !it.isNull(k) }?.optDouble(k)?.takeIf { it.isFinite() }
        private fun s(j: JSONObject?, k: String): String? = j?.takeIf { it.has(k) && !it.isNull(k) }?.optString(k)?.ifBlank { null }

        /** The PC's glance (POST /api/stockman → { glance }); null when it is not one. */
        fun parse(g: JSONObject?): StockGlance? {
            if (g == null || !g.has("status")) return null
            val sb = g.optJSONObject("sandbox")
            val day = sb?.optJSONObject("day"); val since = sb?.optJSONObject("since"); val mk = g.optJSONObject("market")
            val plan = sb?.optJSONObject("plan")?.let { p ->
                StockPlan(p.optString("day"), p.optInt("orders"), p.optString("state"), p.takeIf { !it.isNull("sent") && it.has("sent") }?.optInt("sent"),
                    p.takeIf { !it.isNull("failed") && it.has("failed") }?.optInt("failed"), p.optInt("refused"))
            }
            return StockGlance(
                status = g.optString("status", "off"), engine = g.optString("engine", "unknown"),
                marketOpen = mk?.optBoolean("open") == true, marketText = mk?.optString("text").orEmpty(),
                issues = strings(g.optJSONArray("issues")).take(4),
                mode = s(sb, "mode"), killedReason = s(sb, "killedReason"),
                equity = d(sb, "equity")?.roundToLong(),
                dayPct = d(day, "pct"), daySpy = d(day, "spy"),
                sincePct = d(since, "pct"), sinceSpy = d(since, "spy"), since = s(since, "from"),
                positions = sb?.optInt("positions") ?: 0,
                holding = strings(sb?.optJSONArray("holding")).take(8),
                plan = plan,
                curve = g.optJSONArray("curve")?.let { a -> (0 until a.length()).mapNotNull { i -> a.optJSONObject(i)?.let { p -> val x = d(p, "a"); val y = d(p, "s"); if (x == null || y == null) null else StockPoint(p.optString("day"), x, y) } } }.orEmpty(),
                at = g.optLong("at"),
            )
        }

        private fun strings(a: JSONArray?): List<String> = if (a == null) emptyList() else (0 until a.length()).mapNotNull { a.optString(it).ifBlank { null } }

        /** "+0.46%" / "-1.20%"; null → "n/a". */
        fun pct(x: Double?): String = if (x == null) "n/a" else (if (x >= 0 || abs(x) < 0.005) "+" else "-") + String.format(java.util.Locale.US, "%.2f%%", abs(x))

        /** "$100,282" */
        fun money(x: Long?): String = if (x == null) "n/a" else "$" + String.format(java.util.Locale.US, "%,d", x)
    }
}

/** The card's words: the head line, what the sandbox is doing, and the plan, from numbers only. */
object StockWords {
    fun status(g: StockGlance): String = when {
        g.killed -> "Paused"
        g.status == "off" -> "Off"
        g.status == "attention" -> "Check"
        g.mode == "dry" -> "Dry run"
        else -> "OK"
    }

    /** "Today +0.46% vs SPY +0.20%" (ahead or behind is said by color, not words) */
    fun today(g: StockGlance): String? = g.dayPct?.let { "Today ${StockGlance.pct(it)} vs SPY ${StockGlance.pct(g.daySpy)}" }

    fun sinceLine(g: StockGlance): String? = g.sincePct?.let { "Since ${g.since?.let(::shortDay) ?: "start"} ${StockGlance.pct(it)} vs SPY ${StockGlance.pct(g.sinceSpy)}" }

    fun mode(g: StockGlance): String = when (g.mode) {
        "killed" -> "Kill switch on: no paper orders go out"
        "dry" -> "Dry run: nothing is sent"
        "live" -> "Paper orders on"
        else -> if (g.engine == "running") "Sandbox off" else "Engine ${g.engine}"
    }

    fun positions(g: StockGlance): String = "${g.positions} position${if (g.positions == 1) "" else "s"}" + if (g.holding.isNotEmpty()) " · " + g.holding.joinToString(", ") + (if (g.positions > g.holding.size) " +${g.positions - g.holding.size}" else "") else ""

    fun plan(p: StockPlan?): String? {
        p ?: return null
        val n = "${p.orders} order${if (p.orders == 1) "" else "s"}"
        val tail = when (p.state) {
            "sent" -> "sent ${p.sent ?: 0}" + ((p.failed ?: 0).takeIf { it > 0 }?.let { ", $it failed" } ?: "")
            "missed" -> "entry window missed"
            "dry" -> "dry run"
            "waiting" -> "waiting for the open"
            else -> "not sent"
        }
        return "Plan for ${shortDay(p.day)}: $n · $tail" + (if (p.refused > 0) " · ${p.refused} refused" else "")
    }

    /** "2026-11-19" → "Nov 19" */
    fun shortDay(d: String): String {
        val m = Regex("""^\d{4}-(\d{2})-(\d{2})$""").find(d) ?: return d
        val mo = m.groupValues[1].toInt(); val dd = m.groupValues[2].toInt()
        val names = listOf("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")
        return if (mo in 1..12) "${names[mo - 1]} $dd" else d
    }

    /** What the button does, and what the fingerprint prompt is for. */
    fun switchLabel(g: StockGlance): String = if (g.killed) "Resume orders" else "Pause orders"

    /** One line for the widget: "$100,282 · +0.46% today" */
    fun widgetLine(equity: Long?, dayPct: Double?): String = listOfNotNull(equity?.let { StockGlance.money(it) }, dayPct?.let { "${StockGlance.pct(it)} today" }).joinToString(" · ").ifEmpty { "No numbers yet" }
}
