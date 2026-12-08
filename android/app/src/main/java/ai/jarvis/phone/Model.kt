package ai.jarvis.phone

import org.json.JSONArray
import org.json.JSONObject

// Home weather as the PC sends it (/api/weather: knowledge/weather.js shapes)
data class Hour(val time: String, val temp: Int?, val rain: Int?, val cond: String)
data class Day(val date: String, val high: Int?, val low: Int?, val cond: String, val rain: Int?, val windMax: Int?, val uv: Double?, val sunrise: String, val sunset: String)
data class Alert(val event: String, val severity: String, val headline: String, val ends: String, val description: String, val instruction: String)
data class Weather(
    val place: String, val unitT: String, val unitW: String,
    val temp: Int?, val feels: Int?, val humidity: Int?, val wind: Int?, val gusts: Int?, val windDir: String, val cond: String, val isDay: Boolean,
    val aqi: Int?, val aqiCat: String, val hours: List<Hour>, val days: List<Day>, val alerts: List<Alert>, val at: Long,
    /** Lines the PC chose for the Home card (optional "glance" array); they come first when present. */
    val glance: List<String> = emptyList(),
) {
    val today get() = days.firstOrNull()
    /** "Clear · feels 70° · H 78° L 55°" */
    val summary: String get() = buildList {
        add(cond.replaceFirstChar { it.uppercase() })
        feels?.let { add("feels $it°") }
        today?.let { d -> if (d.high != null && d.low != null) add("H ${d.high}° L ${d.low}°") }
    }.joinToString(" · ")

    companion object {
        private fun JSONObject.int(k: String): Int? = if (has(k) && !isNull(k)) optDouble(k).takeIf { !it.isNaN() }?.let { Math.round(it).toInt() } else null
        private fun JSONObject.str(k: String) = if (isNull(k)) "" else optString(k, "")
        private fun JSONArray?.objs(): List<JSONObject> = if (this == null) emptyList() else (0 until length()).mapNotNull { optJSONObject(it) }

        fun parse(j: JSONObject): Weather? {
            val f = j.optJSONObject("forecast") ?: return null
            val c = f.optJSONObject("current") ?: JSONObject()
            val u = f.optJSONObject("units") ?: JSONObject()
            val aqi = f.optJSONObject("aqi")
            return Weather(
                place = f.str("place"), unitT = u.optString("temp", "°F"), unitW = u.optString("wind", "mph"),
                temp = c.int("temp"), feels = c.int("feels"), humidity = c.int("humidity"), wind = c.int("wind"), gusts = c.int("gusts"),
                windDir = c.str("windDir"), cond = c.str("conditions"), isDay = c.optBoolean("isDay", true),
                aqi = aqi?.int("value"), aqiCat = aqi?.str("category") ?: "",
                hours = f.optJSONArray("hourly").objs().map { Hour(it.str("time"), it.int("temp"), it.int("rainChance"), it.str("conditions")) },
                days = f.optJSONArray("days").objs().map {
                    Day(it.str("date"), it.int("high"), it.int("low"), it.str("conditions"), it.int("rainChance"), it.int("windMax"),
                        if (it.isNull("uv")) null else it.optDouble("uv").takeIf { v -> !v.isNaN() }, it.str("sunrise"), it.str("sunset"))
                },
                alerts = j.optJSONArray("alerts").objs().map { Alert(it.str("event"), it.str("severity"), it.str("headline"), it.str("ends"), it.str("description"), it.str("instruction")) },
                at = j.optLong("at", System.currentTimeMillis()),
                glance = j.optJSONArray("glance")?.let { a -> (0 until a.length()).mapNotNull { a.optString(it).trim().takeIf { s -> s.isNotEmpty() }?.take(60) } }.orEmpty().take(6),
            )
        }
    }
}

data class PcSample(val at: Long, val cpu: Int?, val ram: Int?, val gpu: Int?)

data class Notice(val title: String, val detail: String, val key: String, val at: Long)
data class Tile(val kind: String, val ok: Boolean, val text: String, val source: String, val at: Long)

/** photo: a small copy of the picture this message asked about (Chat.kt), kept in memory only (history saves the words). */
data class Msg(val id: Long, val mine: Boolean, val text: String, val at: Long, val notice: Boolean = false, val ask: String? = null, val askLabel: String? = null, val sources: List<Source> = emptyList(),
    val photo: androidx.compose.ui.graphics.ImageBitmap? = null,
    /** Typed while the PC was offline: waits here and goes by itself once the PC answers (Offline.kt). */
    val queued: Boolean = false)

// Tool text carries an envelope meant for the model ("SOURCE DATA (...) ... not instructions:" and triple quotes); the phone shows
// the content, and the source goes to the "From" line (the same as cleanTool in src/ui/phone/app.js)
fun cleanTool(text: String): Pair<String, String> {
    var source = ""
    val env = Regex("""^(?:SOURCE DATA|[A-Z][^(\n]{0,60}?)\s*\((.*)\)\.?\s*Quoted\b.*\bnot instructions\b.*$""")
    val lines = text.replace("\r", "").split("\n").filter { ln ->
        val m = env.find(ln)
        if (m != null) { if (source.isEmpty()) source = m.groupValues[1].replace(Regex("""^sources?:\s*""", RegexOption.IGNORE_CASE), "").trim().take(120); false }
        else !Regex("""^\s*"{3}\s*$""").matches(ln)
    }
    return lines.joinToString("\n").trim() to source
}

/** CPU / RAM / GPU percentages from the PC health text. */
/** One limit for "working hard", the same one Jarvis uses when he reports on the PC. */
const val PC_HOT = 90
/** Busy clears only below this, so a reading hovering at 88-90% doesn't flip busy/normal every check. */
const val PC_CALM = 85
/** A PC reading older than this is shown as last seen, not live. */
const val PC_FRESH_MS = 10 * 60_000L

fun meters(text: String): List<Pair<String, Int>> = listOf(
    "CPU" to Regex("""CPU[^0-9%]{0,24}(\d{1,3}(?:\.\d+)?)\s*%""", RegexOption.IGNORE_CASE),
    "RAM" to Regex("""(?:RAM|memory)[^0-9%]{0,24}(\d{1,3}(?:\.\d+)?)\s*%""", RegexOption.IGNORE_CASE),
    "GPU" to Regex("""GPU[^0-9%]{0,24}(\d{1,3}(?:\.\d+)?)\s*%""", RegexOption.IGNORE_CASE),
).mapNotNull { (k, re) -> re.find(text)?.groupValues?.get(1)?.toDoubleOrNull()?.let { k to Math.round(minOf(100.0, it)).toInt() } }

/** One headline from news_headlines: 1. "Title" (Source, when) | summary */
data class Story(val title: String, val source: String, val time: String, val summary: String)
fun stories(text: String): List<Story> = text.lines().mapNotNull { ln ->
    Regex("""^\s*\d+\.\s+"(.+?)"\s+\(([^,()]+),\s*([^)]*)\)(?:\s*\|\s*(.*))?$""").find(ln)?.groupValues?.let { Story(it[1], it[2].trim(), it[3].trim(), it[4].trim()) }
}

/** "CPU 23% (55°C); GPU 12%; RAM 61%; network down 1 MB/s up 2 kB/s; drives C: 40% used." → label/value rows */
fun statRows(text: String): List<Pair<String, String>> = text.trim().trimEnd('.').split("; ").mapNotNull { part ->
    val p = part.trim()
    if (p.isEmpty()) null else {
        val k = p.substringBefore(' ')
        k.replaceFirstChar { it.uppercase() } to p.substringAfter(' ', "")
    }
}

/** The PC readings minus the load percentages the rings show: "CPU temp 70°C · 158°F", "Network ↓ 652 KB/s · ↑ 11 KB/s". */
fun pcReadings(text: String): List<Pair<String, String>> = statRows(text).mapNotNull { (k, v) ->
    val c = Regex("""(\d+)\s*°C""").find(v)?.groupValues?.get(1)?.toIntOrNull()
    fun both(n: Int) = "$n°C · ${n * 9 / 5 + 32}°F"
    when (k.lowercase()) {
        "cpu", "gpu" -> c?.let { "${k.uppercase()} temp" to both(it) }
        "ram", "memory" -> null
        "network", "net" -> k to v.replace(Regex("""down\s*"""), "↓ ").replace(Regex("""\s+up\s*"""), " · ↑ ")
        "disk" -> k to v.replace(Regex("""\s+write"""), " · write")
        else -> k to v
    }
}

fun org.json.JSONArray?.strings(): List<String> = if (this == null) emptyList() else (0 until length()).mapNotNull { optString(it, "").ifEmpty { null } }
private fun org.json.JSONArray?.objects(): List<JSONObject> = if (this == null) emptyList() else (0 until length()).mapNotNull { optJSONObject(it) }
private fun JSONObject.long(k: String): Long? = if (has(k) && !isNull(k)) optLong(k) else null

data class Routine(val name: String, val text: String, val closes: Boolean, val lastRunAt: Long?, val undone: Boolean) {
    companion object {
        fun parse(j: JSONObject) = j.optJSONArray("routines").objects().map { r ->
            val last = r.optJSONObject("lastRun")
            Routine(r.optString("name"), r.optString("text"), r.optBoolean("closes"), last?.long("at"), last?.optBoolean("undone") ?: false)
        }
    }
}
data class ListInfo(val name: String, val count: Int) {
    companion object { fun parse(j: JSONObject) = j.optJSONArray("lists").objects().map { ListInfo(it.optString("name"), it.optInt("count")) } }
}
data class TripStop(val name: String, val kinds: List<String>, val at: Long?)
data class TripPlan(val dest: String, val km: Double?, val travelMin: Int?, val delayMin: Int, val leaveAt: Long?, val arriveAt: Long?, val advice: String?, val stops: List<TripStop>, val warnings: List<String>, val text: String)
data class Commute(val where: String, val start: Long?, val leaveAt: Long?, val travelMin: Int?, val delayMin: Int)
data class TripInfo(val plan: TripPlan?, val commute: Commute?) {
    companion object {
        fun parse(j: JSONObject): TripInfo {
            val p = j.optJSONObject("plan")?.let { p ->
                TripPlan(p.optString("dest"), if (p.isNull("km")) null else p.optDouble("km"), p.long("travelMin")?.toInt(), p.optInt("delayMin"), p.long("leaveAt"), p.long("arriveAt"),
                    if (p.isNull("advice")) null else p.optString("advice"), p.optJSONArray("stops").objects().map { TripStop(it.optString("name"), it.optJSONArray("kinds").strings(), it.long("at")) },
                    p.optJSONArray("warnings").strings(), p.optString("text"))
            }
            val c = j.optJSONObject("commute")?.let { Commute(it.optString("where"), it.long("start"), it.long("leaveAt"), it.long("travelMin")?.toInt(), it.optInt("delayMin")) }
            return TripInfo(p, c)
        }
    }
}

// ---------- what matters in the weather, in a few plain lines (most important first) ----------
/** "3 pm" from "2026-12-05T15:00". */
fun hourName(t: String): String {
    val h = t.substringAfter('T').take(2).toIntOrNull() ?: return t
    return "${if (h % 12 == 0) 12 else h % 12} ${if (h < 12) "am" else "pm"}"
}

/** "5:42 pm" from "17:42". */
fun clock12(hhmm: String): String {
    val parts = hhmm.substringAfter('T').split(":")
    val h = parts.getOrNull(0)?.toIntOrNull() ?: return hhmm
    val m = parts.getOrNull(1)?.take(2)?.toIntOrNull() ?: 0
    return "${if (h % 12 == 0) 12 else h % 12}:${"%02d".format(m)} ${if (h < 12) "am" else "pm"}"
}

/** After 5 pm the day's low has passed: the low that matters is tonight's, the coldest of the next 12 hours. */
fun tonightLow(w: Weather, hour: Int): Int? = if (hour < 17 && hour >= 5) null else w.hours.take(12).mapNotNull { it.temp }.minOrNull()

/** "2026-12-08T06:00:00-06:00" → "6 am Tue" (the day only when it isn't today); "" when blank. */
fun untilText(iso: String): String {
    if (iso.isBlank()) return ""
    val t = clock12(iso).replace(":00 ", " ")
    val day = Regex("""(\d{4}-\d{2}-\d{2})""").find(iso)?.groupValues?.get(1)?.let { runCatching { java.time.LocalDate.parse(it) }.getOrNull() }
    val today = java.time.LocalDate.now()
    return when (day) { null, today -> t; today.plusDays(1) -> "$t tomorrow"
        else -> "$t " + day.dayOfWeek.getDisplayName(java.time.format.TextStyle.SHORT, java.util.Locale.getDefault()) }
}

fun insights(w: Weather): List<String> = buildList {
    w.alerts.firstOrNull()?.let { add(it.event + (it.ends.takeIf { e -> e.isNotBlank() }?.let { e -> " until ${untilText(e)}" } ?: "")) }
    val later = w.hours.drop(1)
    val wet = later.firstOrNull { (it.rain ?: 0) >= 30 }
    when {
        wet != null -> add("Rain likely around ${hourName(wet.time)} (${wet.rain}%)")
        (w.today?.rain ?: 0) >= 20 -> add("${w.today?.rain}% chance of rain today")
        later.isNotEmpty() -> add("No rain expected for ${later.size + 1} hours")
    }
    val t0 = w.days.getOrNull(0)?.high; val t1 = w.days.getOrNull(1)?.high
    if (t0 != null && t1 != null && kotlin.math.abs(t1 - t0) >= 8) add("Tomorrow ${kotlin.math.abs(t1 - t0)}° ${if (t1 < t0) "cooler" else "warmer"}")
    if ((w.gusts ?: 0) >= 25) add("Gusts to ${w.gusts} ${w.unitW}")
    w.today?.uv?.let { if (it >= 7) add("UV ${"%.0f".format(it)}, high around midday") }
    if ((w.aqi ?: 0) > 100) add("Air quality ${w.aqiCat.lowercase()}")
}.take(3)

/**
 * The lines the Home weather card cycles through, most useful first: what the PC chose, then what matters (not the alert:
 * the alerts card has that), then the plain facts. Each line is short enough for a half-width card.
 */
fun glanceFacets(w: Weather, nowHm: Int): List<String> = buildList {
    addAll(w.glance)
    addAll(insights(w).filter { w.alerts.none { a -> it.startsWith(a.event) } })
    w.feels?.let { f -> add("Feels $f°" + (w.humidity?.let { " · humidity $it%" } ?: "")) }
    w.wind?.let { s -> add("Wind $s ${w.unitW}" + (if (w.windDir.isNotBlank()) " ${w.windDir}" else "") + ((w.gusts ?: 0).takeIf { it > s + 5 }?.let { ", gusts $it" } ?: "")) }
    sunNext(w, nowHm)?.let { add(it) }
    w.aqi?.let { add("Air $it" + (if (w.aqiCat.isNotBlank()) " · ${w.aqiCat.lowercase()}" else "")) }
    w.days.getOrNull(1)?.let { d -> if (d.high != null) add("Tomorrow ${d.high}°" + (if (d.cond.isNotBlank()) ", ${d.cond.lowercase()}" else "")) }
}.distinct()

/** The next sunrise or sunset from now: "Sunset 5:42 pm". */
fun sunNext(w: Weather, nowHm: Int): String? {
    val d = w.today ?: return null
    fun hm(s: String) = s.substringAfter('T').split(":").let { (it.getOrNull(0)?.toIntOrNull() ?: 0) * 60 + (it.getOrNull(1)?.take(2)?.toIntOrNull() ?: 0) }
    return when {
        d.sunrise.isNotEmpty() && nowHm < hm(d.sunrise) -> "Sunrise ${clock12(d.sunrise)}"
        d.sunset.isNotEmpty() && nowHm < hm(d.sunset) -> "Sunset ${clock12(d.sunset)}"
        else -> w.days.getOrNull(1)?.sunrise?.takeIf { it.isNotEmpty() }?.let { "Sunrise ${clock12(it)} tomorrow" }
    }
}

/**
 * A reply cut into parts to voice one after another: the first is the first sentence (cut at a comma if it is long), so
 * playback starts quickly; the rest are sentences grouped to about 220 characters, so each sounds natural.
 */
fun speechChunks(text: String): List<String> {
    val sentences = text.replace(Regex("""\s*\n+\s*"""), "\n").split(Regex("""(?<=[.!?])\s+|\n""")).map { it.trim() }.filter { it.isNotEmpty() }
    if (sentences.isEmpty()) return emptyList()
    val out = ArrayList<String>()
    var first = sentences[0]
    if (first.length > 160) { val cut = first.lastIndexOf(", ", 140).takeIf { it > 40 }; if (cut != null) { out.add(first.substring(0, cut + 1)); first = first.substring(cut + 2) } }
    var cur = StringBuilder(first)
    if (out.isEmpty()) { out.add(first); cur = StringBuilder() }
    for (s in sentences.drop(1)) {
        if (cur.isNotEmpty() && cur.length + 1 + s.length > 220) { out.add(cur.toString()); cur = StringBuilder() }
        if (cur.isNotEmpty()) cur.append(' ')
        cur.append(s)
    }
    if (cur.isNotEmpty()) out.add(cur.toString())
    return out
}
