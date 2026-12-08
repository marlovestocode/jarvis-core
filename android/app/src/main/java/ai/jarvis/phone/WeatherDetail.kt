package ai.jarvis.phone

import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.TextStyle
import java.util.Locale
import kotlin.math.abs
import kotlin.math.roundToInt

// The Weather page's detail, as the PC sends it (POST /api/weather/detail). The PC does all the weather work; the phone only
// shows it. Every block can be null (outside the US, a source down, not enough history yet) and every field is optional.
// Each block carries when the PC got it (at) and where from (source), and the page shows both.

/** When the PC got a block and where from. at = 0 in a block means "same as the answer's at". */
data class WxMeta(val at: Long, val source: String, val stale: Boolean)

data class RainSlot(val t: Long, val inches: Double)
data class RainNext(val meta: WxMeta, val wetNow: Boolean, val start: Long?, val end: Long?, val total: Double?, val peak: Double?, val slots: List<RainSlot>)

data class Threat(val meta: WxMeta, val level: String, val kind: String, val etaHours: Double?, val line: String) {
    /** Jarvis's threat line shows only from "watch" up. */
    val shown get() = level in listOf("watch", "warning", "severe", "extreme") && line.isNotBlank()
}

data class SpcRisk(val pct: Int?, val sig: Boolean)
data class SpcDay(val day: Int, val label: String, val cat: String, val level: Int, val of: Int, val name: String, val tornado: SpcRisk?, val hail: SpcRisk?, val wind: SpcRisk?)
data class Outlook(val meta: WxMeta, val days: List<SpcDay>) {
    /** The card hides when every day is below Marginal (level 1). */
    val worthShowing get() = days.any { it.level >= 1 }
}

data class Period(val name: String, val temp: Int?, val unit: String, val wind: String, val short: String, val text: String)
data class Official(val meta: WxMeta, val issued: String, val office: String, val periods: List<Period>)
data class DiscussionSection(val title: String, val text: String)
data class Discussion(val meta: WxMeta, val office: String, val issued: String, val sections: List<DiscussionSection>)

data class Agreement(val field: String, val spread: Double?, val agree: String)
data class Confidence(val meta: WxMeta, val models: Int?, val hours: Int?, val fields: List<Agreement>)

data class Shift(val was: Int?, val now: Int?) { val delta get() = if (was != null && now != null) now - was else null }
data class DayChange(val date: String, val high: Shift?, val low: Shift?, val rain: Shift?)
data class Changes(val meta: WxMeta, val since: Long?, val days: List<DayChange>)

data class NormalDay(val date: String, val high: Int?, val low: Int?, val normalHigh: Int?, val normalLow: Int?, val highDiff: Int?, val lowDiff: Int?)
data class Normals(val meta: WxMeta, val days: List<NormalDay>) { fun on(date: String) = days.firstOrNull { it.date == date } }

data class LeadError(val lead: Int, val highErr: Double?, val lowErr: Double?, val rainHit: Double?, val n: Int?)
data class TrackRecord(val meta: WxMeta, val days: Int?, val ready: Boolean, val byLead: List<LeadError>, val best: String, val line: String)

data class SunTimes(val rise: Long?, val set: Long?, val dawn: Long?, val dusk: Long?)
data class MoonInfo(val phase: String, val lit: Double?, val rise: Long?, val set: Long?)
data class SkyNight(val date: String, val score: Double?, val word: String, val hurts: List<String>, val dew: Boolean, val bestFrom: Long?, val bestTo: Long?)
data class SkyDetail(val meta: WxMeta, val sun: SunTimes?, val moon: MoonInfo?, val nights: List<SkyNight>)

/** Which smart alerts the PC sends, in a fixed order with their names on the page. */
data class AlertSwitch(val key: String, val name: String, val on: Boolean)

data class WeatherDetail(
    val at: Long, val place: String,
    val rain: RainNext?, val threat: Threat?, val outlook: Outlook?, val official: Official?, val discussion: Discussion?,
    val confidence: Confidence?, val changes: Changes?, val normal: Normals?, val trackRecord: TrackRecord?, val sky: SkyDetail?,
    val alertsOn: List<AlertSwitch>?,
) {
    /** This answer with one switch changed (after the PC confirmed it); a key it does not list stays out. */
    fun withAlert(key: String, on: Boolean): WeatherDetail = copy(alertsOn = alertsOn?.map { if (it.key == key) it.copy(on = on) else it })
    /** This answer with the PC's own alertsOn after a change (its whole object, so a change made on the PC meanwhile shows too). */
    fun withAlerts(a: JSONObject): WeatherDetail = copy(alertsOn = alertsFrom(a))

    companion object {
        private fun JSONObject.has_(k: String) = has(k) && !isNull(k)
        private fun JSONObject.int(k: String): Int? = if (has_(k)) optDouble(k).takeIf { !it.isNaN() && !it.isInfinite() }?.roundToInt() else null
        private fun JSONObject.dbl(k: String): Double? = if (has_(k)) optDouble(k).takeIf { !it.isNaN() && !it.isInfinite() } else null
        /** Epoch ms; 0, negative or missing is "not known". */
        private fun JSONObject.time(k: String): Long? = if (has_(k)) optLong(k).takeIf { it > 0 } else null
        private fun JSONObject.str(k: String): String = if (has_(k)) optString(k, "").trim() else ""
        private fun JSONObject.obj(k: String): JSONObject? = if (has_(k)) optJSONObject(k) else null
        private fun JSONObject.objs(k: String): List<JSONObject> { val a: JSONArray = (if (has_(k)) optJSONArray(k) else null) ?: return emptyList(); return (0 until a.length()).mapNotNull { a.optJSONObject(it) } }

        private fun meta(o: JSONObject, at: Long, fallback: String) = WxMeta(o.time("at") ?: at, o.str("source").ifEmpty { fallback }, o.optBoolean("stale", false))
        private fun risk(o: JSONObject?) = o?.let { SpcRisk(it.int("pct"), it.optBoolean("sig", false)) }
        private fun shift(o: JSONObject?) = o?.let { Shift(it.int("was"), it.int("now")) }

        /** null when the answer is not a detail answer at all; any block that is missing or malformed is null on its own. */
        fun parse(j: JSONObject): WeatherDetail? {
            if (!j.optBoolean("ok", false)) return null
            val at = j.time("at") ?: System.currentTimeMillis()
            fun <T> block(k: String, f: (JSONObject) -> T): T? = j.obj(k)?.let { runCatching { f(it) }.getOrNull() }
            return WeatherDetail(
                at = at, place = j.str("place"),
                rain = block("rain") { r ->
                    RainNext(meta(r, at, "Open-Meteo"), r.optBoolean("wetNow", false), r.time("start"), r.time("end"), r.dbl("total"), r.dbl("peak"),
                        r.objs("slots").mapNotNull { s -> s.time("t")?.let { RainSlot(it, s.dbl("in") ?: 0.0) } })
                },
                threat = block("threat") { t -> Threat(meta(t, at, "Jarvis analysis"), t.str("level").lowercase(), t.str("kind").lowercase(), t.dbl("etaHours"), t.str("line")) },
                outlook = block("outlook") { o ->
                    Outlook(meta(o, at, "NOAA SPC"), o.objs("days").map { d ->
                        SpcDay(d.int("day") ?: 0, d.str("label"), d.str("cat").uppercase(), d.int("level") ?: 0, d.int("of") ?: 5, d.str("name"), risk(d.obj("tornado")), risk(d.obj("hail")), risk(d.obj("wind")))
                    }.sortedBy { it.day })
                },
                official = block("official") { o ->
                    Official(meta(o, at, "National Weather Service"), o.str("issued"), o.str("office"), o.objs("periods").map { p ->
                        Period(p.str("name"), p.int("temp"), p.str("unit").ifEmpty { "F" }, p.str("wind"), p.str("short"), if (p.has_("text")) p.optString("text") else "")
                    })
                },
                discussion = block("discussion") { o ->
                    Discussion(meta(o, at, "NWS forecast discussion"), o.str("office"), o.str("issued"),
                        o.objs("sections").map { s -> DiscussionSection(s.str("title"), if (s.has_("text")) s.optString("text") else "") }.filter { it.text.isNotBlank() })
                },
                confidence = block("confidence") { c ->
                    val f = c.obj("fields")
                    Confidence(meta(c, at, "Jarvis analysis"), c.int("models"), c.int("hours"),
                        listOf("high", "low", "rain", "gust").mapNotNull { k -> f?.obj(k)?.let { Agreement(k, it.dbl("spread"), it.str("agree").lowercase()) } }.filter { it.agree in AGREE })
                },
                changes = block("changes") { c ->
                    Changes(meta(c, at, "Jarvis analysis"), c.time("since"), c.objs("days").map { d -> DayChange(d.str("date"), shift(d.obj("high")), shift(d.obj("low")), shift(d.obj("rain"))) })
                },
                normal = block("normal") { n ->
                    Normals(meta(n, at, "ERA5 1991-2020 normals"), n.objs("days").map { d -> NormalDay(d.str("date"), d.int("high"), d.int("low"), d.int("normalHigh"), d.int("normalLow"), d.int("highDiff"), d.int("lowDiff")) })
                },
                trackRecord = block("trackRecord") { t ->
                    TrackRecord(meta(t, at, "Jarvis analysis"), t.int("days"), t.optBoolean("ready", false),
                        t.objs("byLead").mapNotNull { l -> l.int("lead")?.let { LeadError(it, l.dbl("highErr"), l.dbl("lowErr"), l.dbl("rainHit"), l.int("n")) } }.sortedBy { it.lead },
                        t.str("best"), t.str("line"))
                },
                sky = block("sky") { s ->
                    SkyDetail(meta(s, at, "Jarvis analysis"),
                        s.obj("sun")?.let { SunTimes(it.time("rise"), it.time("set"), it.time("dawn"), it.time("dusk")) },
                        s.obj("moon")?.let { MoonInfo(it.str("phase"), it.dbl("lit"), it.time("rise"), it.time("set")) },
                        s.objs("nights").map { n ->
                            val b = n.obj("best")
                            SkyNight(n.str("date"), n.dbl("score"), n.str("word"), n.optJSONArray("hurts").strings(), n.optBoolean("dew", false), b?.time("from"), b?.time("to"))
                        })
                },
                alertsOn = j.obj("alertsOn")?.let(::alertsFrom),
            )
        }

        private val AGREE = setOf("high", "medium", "low")
        /** The switches from an alertsOn object (the detail's, or /api/alerts/set's answer), in ALERT_NAMES order; unknown keys left out. */
        fun alertsFrom(a: JSONObject): List<AlertSwitch> = ALERT_NAMES.filter { (k, _) -> a.has(k) }.map { (k, name) -> AlertSwitch(k, name, a.optBoolean(k, false)) }
        val ALERT_NAMES = listOf("rainSoon" to "Rain soon", "clearTonight" to "Clear night for stargazing", "forecastShift" to "Big forecast changes", "severe" to "Severe weather risk")
    }
}

/** How long each kind of block stays fresh before the page greys it and says "last known". */
object WxLimits {
    const val RAIN = 30 * 60_000L
    const val ALERTS = 30 * 60_000L          // NWS alerts and the SPC outlook (and Jarvis's threat line, which follows them)
    const val FORECAST = 3 * 3600_000L       // forecast, model agreement, the official forecast, what changed
    const val SLOW = 12 * 3600_000L          // discussion, normals, track record, sky
    /** The detail answer is never kept on the phone longer than this. */
    const val CACHE = 24 * 3600_000L
}

/** Words the page needs, kept out of the UI so the tests can check them. Times are in the phone's zone unless one is given. */
object WxWords {
    fun isStale(m: WxMeta, limit: Long, now: Long) = m.stale || now - m.at > limit

    /** "12 min ago", "3 h ago", "2 days ago", "just now". */
    fun age(at: Long, now: Long): String {
        val m = ((now - at) / 60_000).toInt()
        return when { m < 1 -> "just now"; m < 60 -> "$m min ago"; m < 48 * 60 -> "${m / 60} h ago"; else -> "${m / 1440} days ago" }
    }

    /** "Updated 12 min ago · NWS" or, when stale, "Last known · 4 h ago · NWS". */
    fun ageLine(m: WxMeta, limit: Long, now: Long): String =
        (if (isStale(m, limit, now)) "Last known · ${age(m.at, now)}" else "Updated ${age(m.at, now)}") + (if (m.source.isNotBlank()) " · ${m.source}" else "")

    fun clock(t: Long, zone: ZoneId = ZoneId.systemDefault()): String {
        val z = Instant.ofEpochMilli(t).atZone(zone)
        val h = z.hour; val m = z.minute
        return "${if (h % 12 == 0) 12 else h % 12}${if (m == 0) "" else ":%02d".format(m)} ${if (h < 12) "AM" else "PM"}"
    }

    /** Rain amounts in inches, as people say them. */
    fun inches(v: Double): String = when { v < 0.005 -> "0 in"; v < 0.1 -> "under 0.1 in"; else -> "%.1f in".format(Locale.US, v) }

    /** The one sentence of the rain card. */
    fun rainSentence(r: RainNext, now: Long, zone: ZoneId = ZoneId.systemDefault()): String {
        val total = r.total?.takeIf { it > 0.0 }?.let { ", ${inches(it)}" } ?: ""
        val end = r.end?.let { " until about ${clock(roundQuarter(it), zone)}" } ?: ""
        return when {
            r.wetNow -> "Raining now$end$total"
            r.start != null && r.start > now -> "Rain from ${clock(r.start, zone)}" + (r.end?.let { " to about ${clock(roundQuarter(it), zone)}" } ?: "") + total
            r.start != null -> "Rain starting now$end$total"
            else -> "No rain in the next 6 hours"
        }
    }

    private fun roundQuarter(t: Long): Long { val q = 15 * 60_000L; return (t + q / 2) / q * q }

    /** "Today", "Tomorrow" or the weekday, for a yyyy-mm-dd date. */
    fun dayName(date: String, today: LocalDate): String {
        val d = runCatching { LocalDate.parse(date) }.getOrNull() ?: return date
        return when (d) { today -> "Today"; today.plusDays(1) -> "Tomorrow"; else -> d.dayOfWeek.getDisplayName(TextStyle.FULL, Locale.US) }
    }

    /** "since this morning", "since yesterday", "since Sunday". */
    fun since(since: Long?, now: Long, zone: ZoneId = ZoneId.systemDefault()): String {
        if (since == null) return "since the last check"
        val s = Instant.ofEpochMilli(since).atZone(zone); val n = Instant.ofEpochMilli(now).atZone(zone)
        val days = n.toLocalDate().toEpochDay() - s.toLocalDate().toEpochDay()
        return when {
            days == 0L -> when { s.hour < 12 -> "since this morning"; s.hour < 17 -> "since this afternoon"; else -> "since this evening" }
            days == 1L -> if (s.hour >= 17) "since last night" else "since yesterday"
            days < 7 -> "since " + s.dayOfWeek.getDisplayName(TextStyle.FULL, Locale.US)
            else -> "since ${s.toLocalDate()}"
        }
    }

    /**
     * What changed, one line per day that changed enough to matter: "Tomorrow's high dropped 6° since this morning; rain chance up
     * to 60%". Empty when nothing changed (the card's third part hides).
     */
    fun changeLines(c: Changes, now: Long, zone: ZoneId = ZoneId.systemDefault()): List<String> {
        val today = Instant.ofEpochMilli(now).atZone(zone).toLocalDate()
        val when_ = since(c.since, now, zone)
        return c.days.mapNotNull { d ->
            val parts = mutableListOf<String>()
            fun temp(name: String, s: Shift?) { val k = s?.delta ?: return; if (abs(k) >= 2) parts += "$name ${if (k < 0) "dropped" else "rose"} ${abs(k)}°" }
            temp("high", d.high); temp("low", d.low)
            d.rain?.let { s -> val k = s.delta ?: return@let; if (abs(k) >= 10) parts += "rain chance ${if (k > 0) "up" else "down"} to ${s.now}%" }
            if (parts.isEmpty()) null else {
                val first = "${dayName(d.date, today)}'s ${parts[0]}" + (if (parts[0].startsWith("rain")) "" else " $when_")
                (listOf(first) + parts.drop(1)).joinToString("; ")
            }
        }
    }

    /** "Models agree: high" for one field, and how far apart they are in plain units. Never a percent. */
    fun agreeLine(a: Agreement): String = "${fieldName(a.field)}: models agree ${a.agree}"
    fun spreadLine(a: Agreement, unitT: String = "°F", unitW: String = "mph"): String? {
        val s = a.spread ?: return null
        return when (a.field) {
            "high", "low" -> "models differ by ${s.roundToInt()} ${unitT.trim()}"
            "rain" -> "models differ by %.2f in".format(Locale.US, s)
            "gust" -> "models differ by ${s.roundToInt()} $unitW"
            else -> null
        }
    }
    fun fieldName(f: String) = when (f) { "high" -> "Today's high"; "low" -> "Tonight's low"; "rain" -> "Rain"; "gust" -> "Gusts"; else -> f.replaceFirstChar { it.uppercase() } }

    /** The track record in a few plain lines (or the "still collecting" line). */
    fun trackLines(t: TrackRecord): List<String> {
        if (!t.ready) return listOf("Jarvis is still collecting its track record (${(t.days ?: 0).coerceIn(0, 7)} of 7 days)")
        val one = t.byLead.firstOrNull { it.lead == 1 }
        return buildList {
            if (t.line.isNotBlank()) add(t.line)
            one?.highErr?.let { if (t.line.isBlank()) add("Tomorrow's high was off by %.1f° on average".format(Locale.US, it)) }
            one?.lowErr?.let { add("Tomorrow's low was off by %.1f° on average".format(Locale.US, it)) }
            one?.rainHit?.let { add("Rain calls were right ${(it * 10).roundToInt()} times in 10") }
            if (t.best.isNotBlank()) add("Best model here lately: ${modelName(t.best)}")
        }
    }

    fun modelName(m: String) = when (m.lowercase()) {
        "ecmwf" -> "ECMWF (European)"; "gfs" -> "GFS (American)"; "icon" -> "ICON (German)"; "gem" -> "GEM (Canadian)"
        "hrrr" -> "HRRR (US short range)"; "nbm" -> "NBM (US blend)"; "ukmo" -> "UK Met Office"; "jma" -> "JMA (Japanese)"
        else -> m
    }

    /** The SPC's own colours for its categories (TSTM light green, MRGL green, SLGT yellow, ENH orange, MDT red, HIGH magenta). */
    fun spcColor(cat: String): Long = when (cat.uppercase()) {
        "TSTM" -> 0xFFC1E9C1; "MRGL" -> 0xFF66A366; "SLGT" -> 0xFFF6F67F; "ENH" -> 0xFFE6C27A; "MDT" -> 0xFFE67F7F; "HIGH" -> 0xFFFF66FF
        else -> 0xFF6C7F95
    }

    /**
     * NWS text as NWS wrote it: the words, punctuation and paragraph breaks unchanged. Only the hard line wraps inside a paragraph
     * (NWS wraps at about 66 columns) are joined so it reads on a phone; a line that starts a list item ("* ", "- ", "...") keeps
     * its break.
     */
    fun unwrap(text: String): String = text.replace("\r", "").trim('\n').split(Regex("""\n[ \t]*\n""")).joinToString("\n\n") { para ->
        para.split('\n').fold(StringBuilder()) { b, line ->
            val l = line.trimEnd()
            if (b.isNotEmpty()) b.append(if (Regex("""^\s*(\*|-|\.\.\.|&&)""").containsMatchIn(l)) "\n" else " ")
            b.append(if (b.isEmpty() || b.endsWith("\n")) l else l.trimStart())
        }.toString()
    }

    /** "High 5° below normal (57°), low 2° above (31°)" for a day, from the PC's normals; null without them. */
    fun normalText(n: NormalDay?): String? {
        if (n == null) return null
        fun part(name: String, diff: Int?, normal: Int?): String? = diff?.let { k ->
            (if (k == 0) "$name normal" else "$name ${kotlin.math.abs(k)}° ${if (k < 0) "below" else "above"} normal") + (normal?.let { " ($it°)" } ?: "")
        }
        return listOfNotNull(part("High", n.highDiff, n.normalHigh), part("low", n.lowDiff, n.normalLow)).joinToString(", ").ifEmpty { null }
    }

    /** Stargazing score as a word when the PC sent none. */
    fun skyWord(n: SkyNight) = n.word.ifBlank { n.score?.let { when { it >= 0.8 -> "Excellent"; it >= 0.6 -> "Good"; it >= 0.4 -> "Fair"; else -> "Poor" } } ?: "" }
}

/** Collapses the same text arriving twice within a minute (the PC dedupes; this only stops a double ping). Hides nothing else. */
class WxCollapse(private val windowMs: Long = 60_000L) {
    private val seen = LinkedHashMap<String, Long>()
    @Synchronized fun fresh(text: String, now: Long): Boolean {
        seen.entries.removeAll { now - it.value > windowMs }
        val key = text.trim()
        if (seen[key]?.let { now - it <= windowMs } == true) return false
        seen[key] = now
        return true
    }
}
