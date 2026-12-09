package ai.jarvis.phone

import android.content.Context
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONArray
import org.json.JSONObject

// What the home-screen widgets show, read with the widget key (Keys.kt: no fingerprint) from the PC's /api/widget: home weather,
// alert names, PC health numbers, headlines with their first lines and (owner only) StockMan's short numbers. Nothing personal comes this way (server.js widgetData). One
// read serves every widget; it is cached on the phone (not secret) so a widget fills at once and still shows something while the PC
// is away. WidgetWords turns it into sentences.
object WidgetFeed {
    data class Hour(val label: String, val hour: Int?, val temp: Int?, val rain: Int?, val cond: String)
    data class Day(val label: String, val high: Int?, val low: Int?, val rain: Int?, val amount: Double?, val cond: String, val uv: Double?, val sunrise: String, val sunset: String, val windMax: Int?)
    data class Pc(val cpuLoad: Int?, val cpuTemp: Int?, val gpuLoad: Int?, val gpuTemp: Int?, val ram: Int?, val diskMount: String, val diskPct: Int?, val rx: Int?, val tx: Int?, val uptime: Long, val jarvisUp: Long)
    /** StockMan at a glance (owner only; a resident's widget gets none): the paper account in short numbers (glance.js widgetGlance). */
    data class Stock(val status: String, val mode: String?, val equity: Long?, val dayPct: Double?, val daySpy: Double?, val positions: Int, val open: Boolean, val issues: Int)
    data class Story(val title: String, val source: String, val age: String, val summary: String, val new: Boolean, val ageMin: Long?)
    data class Section(val name: String, val stories: List<Story>)
    data class Feed(
        val place: String, val unit: String, val temp: Int?, val feels: Int?, val cond: String, val humidity: Int?, val wind: Int?, val gusts: Int?, val windDir: String,
        val aqi: Int?, val aqiCat: String, val hours: List<Hour>, val days: List<Day>, val alerts: List<Pair<String, String>>, val waiting: Int,
        val pc: Pc?, val pcUp: Boolean, val section: String, val stories: List<Story>, val more: List<Section>, val newCount: Int,
        val prevTemp: Int?, val prevAt: Long, val at: Long, val fresh: Boolean,
        /** Daylight at home now: the PC's own flag, else today's sunrise and sunset (picks the sun or the moon in the art). */
        val isDay: Boolean = true,
        /** How many of the waiting inbox items are a task on the PC waiting for this phone (a count, never the words). */
        val phoneAsks: Int = 0,
        /** StockMan at a glance; null on a resident's phone or when the PC has no StockMan. */
        val stock: Stock? = null,
    ) {
        /** The kind of sky now, for the widgets' art (Sky.kt). */
        val sky: Sky get() = skyOf(cond)
        val high get() = days.firstOrNull()?.high
        val low get() = days.firstOrNull()?.low
        /** Every section, the first one included. */
        val sections: List<Section> get() = listOf(Section(section, stories)) + more
    }

    private const val PREFS = "jarvis.widget"
    private const val MAX_AGE_MS = 10 * 60_000L
    private val lock = Mutex()

    private fun JSONObject.int(k: String): Int? = if (has(k) && !isNull(k)) optDouble(k).takeIf { !it.isNaN() }?.let { Math.round(it).toInt() } else null
    private fun JSONObject.dbl(k: String): Double? = if (has(k) && !isNull(k)) optDouble(k).takeIf { !it.isNaN() } else null
    private fun JSONObject.str(k: String) = if (!has(k) || isNull(k)) "" else optString(k, "")
    private fun JSONArray?.objs(): List<JSONObject> = if (this == null) emptyList() else (0 until length()).mapNotNull { optJSONObject(it) }

    /** The cached read, or a fresh one when it is older than ten minutes (force: always). Null only when there was never one. */
    suspend fun get(ctx: Context, force: Boolean = false): Feed? = lock.withLock {
        val p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val old = p.getString("raw", null)?.let { runCatching { JSONObject(it) }.getOrNull() }
        val prev = p.getString("prev", null)?.let { runCatching { JSONObject(it) }.getOrNull() }
        val age = System.currentTimeMillis() - p.getLong("at", 0)
        if (!force && old != null && age < MAX_AGE_MS) return@withLock parse(old, prev, true)
        val fresh = runCatching { read(ctx) }.getOrNull()
        if (fresh == null) return@withLock old?.let { parse(it, prev, false) }
        p.edit().putString("raw", fresh.toString()).putString("prev", old?.toString()).putLong("at", System.currentTimeMillis()).apply()
        parse(fresh, old, true)
    }

    /** Forget everything (the phone was unpaired). */
    fun clear(ctx: Context) { ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().remove("raw").remove("prev").remove("at").remove("newsSection").apply() }

    private suspend fun read(ctx: Context): JSONObject {
        val app = ctx.getSharedPreferences("jarvis", Context.MODE_PRIVATE)
        val host = app.getString("host", null) ?: BuildConfig.JARVIS_HOST
        val device = app.getString("device", null) ?: error("not paired")
        if (host.isBlank() || !Keys.exists()) error("not paired")
        val api = Api(host)
        val ch = api.post("/api/widget/start", timeoutMs = 15000).getString("challenge")
        val sig = Keys.widgetSign(Keys.message("widget", host, ch))
        return api.post("/api/widget", JSONObject().put("deviceId", device).put("challenge", ch).put("signature", sig), timeoutMs = 25000)
    }

    fun parse(j: JSONObject, prev: JSONObject?, fresh: Boolean, now: Long = System.currentTimeMillis()): Feed {
        val w = j.optJSONObject("weather")
        val c = w?.optJSONObject("current") ?: JSONObject()
        val dayList = w?.optJSONArray("days").objs().ifEmpty { listOfNotNull(w?.optJSONObject("today"), w?.optJSONObject("tomorrow")) }
        val days = dayList.mapIndexed { i, d ->
            Day(dayLabel(d.str("date"), i), d.int("high"), d.int("low"), d.int("rainChance"), d.dbl("rain"), d.str("conditions"), d.dbl("uv"), d.str("sunrise"), d.str("sunset"), d.int("windMax"))
        }
        val hours = w?.optJSONArray("hourly").objs().map { val t = it.str("time"); Hour(hourLabel(t), hourOf(t), it.int("temp"), it.int("rainChance"), it.str("conditions")) }
        val alerts = j.optJSONArray("alerts").objs().map { it.str("event") to it.str("ends") }.filter { it.first.isNotBlank() }
        val pcJ = j.optJSONObject("pc")
        val pc = pcJ?.let { x ->
            val cpu = x.optJSONObject("cpu"); val gpu = x.optJSONObject("gpu"); val disk = x.optJSONObject("disk"); val net = x.optJSONObject("net")
            Pc(cpu?.int("load"), cpu?.int("temp"), gpu?.int("load"), gpu?.int("temp"), x.int("ram"), disk?.str("mount").orEmpty(), disk?.int("pct"), net?.int("rx"), net?.int("tx"), x.optLong("uptime"), x.optLong("jarvisUp"))
        }
        val n = j.optJSONObject("news")
        val pn = prev?.optJSONObject("news")
        val seen = (pn?.optJSONArray("items").objs() + pn?.optJSONArray("more").objs().flatMap { it.optJSONArray("items").objs() }).map { it.str("title") }.toSet()
        fun stories(a: JSONArray?) = a.objs().map { s ->
            val t = s.str("title"); val iso = s.str("published")
            Story(t, s.str("source"), age(iso, now), s.str("summary"), pn != null && t !in seen, ageMin(iso, now))
        }
        val top = stories(n?.optJSONArray("items"))
        val more = n?.optJSONArray("more").objs().map { Section(it.str("name"), stories(it.optJSONArray("items"))) }.filter { it.stories.isNotEmpty() }
        val aqi = w?.optJSONObject("aqi")
        val sj = j.optJSONObject("stockman")
        val stock = sj?.let { x -> val dy = x.optJSONObject("day"); Stock(x.str("status").ifBlank { "off" }, x.str("mode").ifBlank { null }, x.dbl("equity")?.let { Math.round(it) }, dy?.dbl("pct"), dy?.dbl("spy"), x.optInt("positions"), x.optBoolean("open"), x.optInt("issues")) }
        return Feed(
            place = w?.str("place").orEmpty(), unit = w?.optJSONObject("units")?.optString("temp", "°F") ?: "°F",
            temp = c.int("temp"), feels = c.int("feels"), cond = c.str("conditions").replaceFirstChar { it.uppercase() },
            humidity = c.int("humidity"), wind = c.int("wind"), gusts = c.int("gusts"), windDir = c.str("windDir"),
            aqi = aqi?.int("value"), aqiCat = aqi?.str("category").orEmpty(), hours = hours, days = days, alerts = alerts, waiting = j.optInt("waiting"),
            pc = pc, pcUp = pcJ?.optBoolean("up") == true, section = n?.str("section").orEmpty(), stories = top, more = more,
            newCount = (top + more.flatMap { it.stories }).distinctBy { it.title }.count { it.new },
            prevTemp = prev?.optJSONObject("weather")?.optJSONObject("current")?.int("temp"), prevAt = prev?.optLong("at") ?: 0L,
            at = j.optLong("at", now), fresh = fresh,
            isDay = if (c.has("isDay") && !c.isNull("isDay")) c.optBoolean("isDay", true)
                else daylight(days.firstOrNull()?.sunrise.orEmpty(), days.firstOrNull()?.sunset.orEmpty(), java.time.LocalTime.now().let { it.hour * 60 + it.minute }),
            phoneAsks = j.optInt("phoneAsks"),
            stock = stock,
        )
    }

    /** Whether [nowMin] (minutes after midnight) falls between "07:12" and "16:41"; daytime when either is unknown. */
    fun daylight(sunrise: String, sunset: String, nowMin: Int): Boolean {
        fun min(hm: String) = Regex("""(\d{1,2}):(\d{2})""").find(hm)?.destructured?.let { (h, m) -> h.toInt() * 60 + m.toInt() }
        val up = min(sunrise) ?: return true; val down = min(sunset) ?: return true
        return nowMin in up until down
    }

    fun hourOf(t: String): Int? = Regex("""T(\d{2}):""").find(t)?.groupValues?.get(1)?.toIntOrNull()
    /** "2026-12-06T15:00" → "3p" */
    fun hourLabel(t: String): String {
        val h = hourOf(t) ?: return t.takeLast(5)
        return when { h == 0 -> "12a"; h < 12 -> "${h}a"; h == 12 -> "12p"; else -> "${h - 12}p" }
    }
    /** 15 → "3 PM" */
    fun hourWords(h: Int?): String = when { h == null -> "later"; h == 0 -> "midnight"; h < 12 -> "$h AM"; h == 12 -> "noon"; else -> "${h - 12} PM" }
    private fun dayLabel(date: String, i: Int): String = when (i) {
        0 -> "Today"; 1 -> "Tomorrow"
        else -> runCatching { java.time.LocalDate.parse(date).dayOfWeek.getDisplayName(java.time.format.TextStyle.SHORT, java.util.Locale.US) }.getOrDefault("Day ${i + 1}")
    }
    fun clockOf(iso: String): String? = runCatching { clock(java.time.OffsetDateTime.parse(iso).toInstant().toEpochMilli()) }.getOrNull()
    fun clock(ms: Long): String = java.text.SimpleDateFormat("h:mm a", java.util.Locale.US).format(java.util.Date(ms))
    /** "07:12" → "7:12 AM" */
    fun clock24(hm: String): String = runCatching {
        val (h, m) = hm.split(":").map { it.toInt() }
        "${if (h % 12 == 0) 12 else h % 12}:${"%02d".format(m)} ${if (h < 12) "AM" else "PM"}"
    }.getOrDefault(hm)
    private fun epoch(iso: String): Long? = runCatching { java.time.OffsetDateTime.parse(iso).toInstant().toEpochMilli() }.getOrNull()
        ?: runCatching { java.time.Instant.parse(iso).toEpochMilli() }.getOrNull()
    private fun ageMin(iso: String, now: Long): Long? = epoch(iso)?.let { (now - it) / 60_000 }
    fun age(iso: String, now: Long = System.currentTimeMillis()): String {
        val m = ageMin(iso, now) ?: return ""
        return when { m < 1 -> "now"; m < 60 -> "${m}m"; m < 24 * 60 -> "${m / 60}h"; else -> "${m / 1440}d" }
    }
}
