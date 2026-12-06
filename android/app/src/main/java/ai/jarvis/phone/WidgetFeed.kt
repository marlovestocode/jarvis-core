package ai.jarvis.phone

import android.content.Context
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.abs

// What the home-screen widgets show, read with the widget key (Keys.kt: no fingerprint) from the PC's /api/widget: home weather,
// alert names, PC health numbers and headline titles. Nothing personal comes this way (server.js widgetData). One read serves every
// widget; it is cached on the phone (not secret) so a widget fills at once and still shows something while the PC is away.
object WidgetFeed {
    data class Hour(val label: String, val temp: Int?, val rain: Int?)
    data class Pc(val cpuLoad: Int?, val cpuTemp: Int?, val gpuLoad: Int?, val gpuTemp: Int?, val ram: Int?)
    data class Story(val title: String, val source: String, val age: String, val new: Boolean)
    data class Feed(
        val place: String, val unit: String, val temp: Int?, val feels: Int?, val cond: String, val high: Int?, val low: Int?, val wind: Int?,
        val hours: List<Hour>, val alerts: List<Pair<String, String>>, val waiting: Int,
        val pc: Pc?, val pcUp: Boolean, val section: String, val stories: List<Story>, val newCount: Int,
        val insights: List<String>, val at: Long, val fresh: Boolean,
    ) {
        /** One of the "what changed" lines; it moves on with each refresh. */
        fun insight(now: Long = System.currentTimeMillis()): String = if (insights.isEmpty()) "" else insights[((now / INSIGHT_MS) % insights.size).toInt()]
    }

    private const val PREFS = "jarvis.widget"
    private const val MAX_AGE_MS = 10 * 60_000L
    private const val INSIGHT_MS = 20 * 60_000L
    private val lock = Mutex()

    private fun JSONObject.int(k: String): Int? = if (has(k) && !isNull(k)) optDouble(k).takeIf { !it.isNaN() }?.let { Math.round(it).toInt() } else null
    private fun JSONObject.str(k: String) = if (!has(k) || isNull(k)) "" else optString(k, "")
    private fun JSONArray?.objs(): List<JSONObject> = if (this == null) emptyList() else (0 until length()).mapNotNull { optJSONObject(it) }

    /** The cached read, or a fresh one when it is older than ten minutes (force: always). Null only when there was never one. */
    suspend fun get(ctx: Context, force: Boolean = false): Feed? = lock.withLock {
        val p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val old = p.getString("raw", null)?.let { runCatching { JSONObject(it) }.getOrNull() }
        val age = System.currentTimeMillis() - p.getLong("at", 0)
        if (!force && old != null && age < MAX_AGE_MS) return@withLock parse(old, p.getString("prev", null)?.let { runCatching { JSONObject(it) }.getOrNull() }, true)
        val fresh = runCatching { read(ctx) }.getOrNull()
        if (fresh == null) return@withLock old?.let { parse(it, null, false) }
        p.edit().putString("raw", fresh.toString()).putString("prev", old?.toString()).putLong("at", System.currentTimeMillis()).apply()
        parse(fresh, old, true)
    }

    /** Forget everything (the phone was unpaired). */
    fun clear(ctx: Context) { ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().clear().apply() }

    private suspend fun read(ctx: Context): JSONObject {
        val app = ctx.getSharedPreferences("jarvis", Context.MODE_PRIVATE)
        val host = app.getString("host", null) ?: BuildConfig.JARVIS_HOST
        val device = app.getString("device", null) ?: error("not paired")
        if (host.isBlank() || !Keys.exists()) error("not paired")
        val api = Api(host)
        val ch = api.post("/api/widget/start", timeoutMs = 15000).getString("challenge")
        val sig = Keys.widgetSign(Keys.message("widget", host, ch))
        return api.post("/api/widget", JSONObject().put("deviceId", device).put("challenge", ch).put("signature", sig), timeoutMs = 20000)
    }

    fun parse(j: JSONObject, prev: JSONObject?, fresh: Boolean): Feed {
        val w = j.optJSONObject("weather")
        val c = w?.optJSONObject("current") ?: JSONObject()
        val today = w?.optJSONObject("today") ?: JSONObject()
        val tomorrow = w?.optJSONObject("tomorrow")
        val hours = w?.optJSONArray("hourly").objs().map { Hour(hourLabel(it.str("time")), it.int("temp"), it.int("rainChance")) }
        val alerts = j.optJSONArray("alerts").objs().map { it.str("event") to it.str("ends") }.filter { it.first.isNotBlank() }
        val pcJ = j.optJSONObject("pc")
        val pc = pcJ?.let { x ->
            val cpu = x.optJSONObject("cpu"); val gpu = x.optJSONObject("gpu")
            Pc(cpu?.int("load"), cpu?.int("temp"), gpu?.int("load"), gpu?.int("temp"), x.int("ram"))
        }
        val n = j.optJSONObject("news")
        val seen = prev?.optJSONObject("news")?.optJSONArray("items").objs().map { it.str("title") }.toSet()
        val stories = n?.optJSONArray("items").objs().map { s ->
            val t = s.str("title")
            Story(t, s.str("source"), age(s.str("published")), prev != null && t !in seen)
        }
        val temp = c.int("temp")
        val f = Feed(
            place = w?.str("place").orEmpty(), unit = w?.optJSONObject("units")?.optString("temp", "°F") ?: "°F",
            temp = temp, feels = c.int("feels"), cond = c.str("conditions").replaceFirstChar { it.uppercase() },
            high = today.int("high"), low = today.int("low"), wind = c.int("wind"),
            hours = hours, alerts = alerts, waiting = j.optInt("waiting"),
            pc = pc, pcUp = pcJ?.optBoolean("up") == true, section = n?.str("section").orEmpty(), stories = stories, newCount = stories.count { it.new },
            insights = emptyList(), at = j.optLong("at", System.currentTimeMillis()), fresh = fresh,
        )
        val prevTemp = prev?.optJSONObject("weather")?.optJSONObject("current")?.int("temp")
        return f.copy(insights = insights(f, prevTemp, prev?.optLong("at") ?: 0L, tomorrow?.int("high")))
    }

    /** The weather card's "what changed" lines, most useful first. */
    fun insights(f: Feed, prevTemp: Int?, prevAt: Long, tomorrowHigh: Int?): List<String> = buildList {
        f.alerts.firstOrNull()?.let { (e, ends) -> add(if (ends.isNotBlank()) "$e until ${clockOf(ends) ?: ends}" else "$e in effect") }
        val rainAt = f.hours.indexOfFirst { (it.rain ?: 0) >= 40 }
        when {
            rainAt == 0 -> add("Rain now, ${f.hours[0].rain}% chance this hour")
            rainAt > 0 -> add("Rain likely around ${f.hours[rainAt].label.uppercase()}, ${f.hours[rainAt].rain}% chance")
            f.hours.isNotEmpty() -> add("Dry for the next ${f.hours.size} hours")
        }
        if (prevTemp != null && f.temp != null && abs(f.temp - prevTemp) >= 3 && prevAt > 0)
            add("${if (f.temp > prevTemp) "Up" else "Down"} ${abs(f.temp - prevTemp)}° since ${clock(prevAt)}")
        if (f.feels != null && f.temp != null && abs(f.feels - f.temp) >= 4) add("Feels like ${f.feels}°${if ((f.wind ?: 0) >= 10) " in ${f.wind} mph wind" else ""}")
        if (tomorrowHigh != null && f.high != null && abs(tomorrowHigh - f.high) >= 4)
            add("Tomorrow ${if (tomorrowHigh > f.high) "warmer" else "cooler"} by ${abs(tomorrowHigh - f.high)}°, high $tomorrowHigh°")
        val peak = f.hours.mapNotNull { it.temp }.maxOrNull()
        if (isEmpty() || size < 2) peak?.let { add("Peaks at $it° in the next hours") }
    }

    /** "2026-12-06T15:00" → "3p" */
    fun hourLabel(t: String): String {
        val h = Regex("""T(\d{2}):""").find(t)?.groupValues?.get(1)?.toIntOrNull() ?: return t.takeLast(5)
        return when { h == 0 -> "12a"; h < 12 -> "${h}a"; h == 12 -> "12p"; else -> "${h - 12}p" }
    }
    fun clockOf(iso: String): String? = runCatching { clock(java.time.OffsetDateTime.parse(iso).toInstant().toEpochMilli()) }.getOrNull()
    fun clock(ms: Long): String = java.text.SimpleDateFormat("h:mm a", java.util.Locale.US).format(java.util.Date(ms))
    fun age(iso: String): String {
        val t = runCatching { java.time.OffsetDateTime.parse(iso).toInstant().toEpochMilli() }.getOrNull()
            ?: runCatching { java.time.Instant.parse(iso).toEpochMilli() }.getOrNull() ?: return ""
        val m = (System.currentTimeMillis() - t) / 60_000
        return when { m < 1 -> "now"; m < 60 -> "${m}m"; m < 24 * 60 -> "${m / 60}h"; else -> "${m / 1440}d" }
    }
}
