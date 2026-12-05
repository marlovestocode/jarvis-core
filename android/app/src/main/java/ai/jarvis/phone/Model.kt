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
            )
        }
    }
}

data class PcSample(val at: Long, val cpu: Int?, val ram: Int?, val gpu: Int?)

data class Notice(val title: String, val detail: String, val key: String, val at: Long)
data class Tile(val kind: String, val ok: Boolean, val text: String, val source: String, val at: Long)

data class Msg(val id: Long, val mine: Boolean, val text: String, val at: Long, val notice: Boolean = false)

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
