package ai.jarvis.phone

import kotlin.math.abs

// The widgets' sentences, written on the phone from the widget read (no model, no GPU): what the weather will do and when, what the
// news is about, how the PC is doing, and the day in one paragraph. Plain facts from the numbers; nothing is guessed.
object WidgetWords {
    data class Fact(val kind: String, val text: String)   // kind: rain, wind, sun, temp, air, alert
    data class Rain(val start: Int, val end: Int, val peak: Int)

    /** The first stretch of hours at 40% or more: where it starts, ends and peaks (indexes into hours). */
    fun rain(hours: List<WidgetFeed.Hour>): Rain? {
        val s = hours.indexOfFirst { (it.rain ?: 0) >= 40 }
        if (s < 0) return null
        var e = s
        while (e + 1 < hours.size && (hours[e + 1].rain ?: 0) >= 40) e++
        val peak = (s..e).maxByOrNull { hours[it].rain ?: 0 } ?: s
        return Rain(s, e, peak)
    }

    private fun at(h: WidgetFeed.Hour) = WidgetFeed.hourWords(h.hour)

    /** The rain sentence: "Rain from 3 PM, heaviest at 5 PM (90%)." */
    fun rainLine(f: WidgetFeed.Feed, short: Boolean = false): String? {
        val r = rain(f.hours) ?: return null
        val h = f.hours
        val till = if (r.end < h.size - 1) " until ${at(h[r.end + 1])}" else ""
        return when {
            r.start == 0 && short -> "Rain now$till."
            r.start == 0 -> "Rain now$till, ${h[r.peak].rain}% at its heaviest."
            short -> "Rain from ${at(h[r.start])}${if (r.peak != r.start) ", heaviest at ${at(h[r.peak])}" else ""}."
            else -> "Rain from ${at(h[r.start])}$till, ${h[r.peak].rain}% at ${at(h[r.peak])}."
        }
    }

    fun windLine(f: WidgetFeed.Feed): String? {
        val g = f.gusts ?: return null
        val w = f.wind ?: 0
        return when {
            g >= 45 -> "Strong gusts to $g mph."
            g >= 30 -> "Windy, gusts to $g mph${if (f.windDir.isNotBlank()) " from the ${f.windDir}" else ""}."
            w >= 15 -> "Breezy at $w mph."
            else -> null
        }
    }

    fun tomorrowLine(f: WidgetFeed.Feed): String? {
        val t = f.days.getOrNull(1) ?: return null
        val th = t.high; val fh = f.high
        val d = if (th != null && fh != null) th - fh else 0
        val rainy = (t.rain ?: 0) >= 50
        return when {
            abs(d) >= 4 && rainy -> "Tomorrow ${abs(d)}° ${if (d > 0) "warmer" else "colder"} with rain likely."
            abs(d) >= 4 -> "Tomorrow ${abs(d)}° ${if (d > 0) "warmer" else "colder"}, ${t.cond.lowercase().ifBlank { "high ${t.high}°" }}."
            rainy -> "Rain likely tomorrow (${t.rain}%)."
            else -> "Tomorrow much the same, high ${t.high ?: "–"}°."
        }
    }

    fun feelsLine(f: WidgetFeed.Feed): String? {
        val t = f.temp ?: return null; val fl = f.feels ?: return null
        return when {
            fl <= t - 4 -> "Feels like $fl°${if ((f.gusts ?: 0) >= 20) " in the wind" else ""}."
            fl >= t + 4 -> "Feels like $fl° with the humidity."
            else -> null
        }
    }

    fun swingLine(f: WidgetFeed.Feed): String? {
        val t = f.temp ?: return null; val p = f.prevTemp ?: return null
        if (abs(t - p) < 3 || f.prevAt <= 0) return null
        return "${if (t > p) "Up" else "Down"} ${abs(t - p)}° since ${WidgetFeed.clock(f.prevAt)}."
    }

    fun airLine(f: WidgetFeed.Feed): String? {
        val uv = f.days.firstOrNull()?.uv
        val a = f.aqi
        return when {
            a != null && a > 100 -> "Air quality ${f.aqiCat.lowercase()} (AQI $a)."
            uv != null && uv >= 6 -> "UV ${Math.round(uv)}: sunscreen if you're out midday."
            else -> null
        }
    }

    fun sunLine(f: WidgetFeed.Feed, now: java.time.LocalTime = java.time.LocalTime.now()): String? {
        val d = f.days.firstOrNull() ?: return null
        val set = runCatching { java.time.LocalTime.parse(d.sunset) }.getOrNull() ?: return null
        val rise = runCatching { java.time.LocalTime.parse(d.sunrise) }.getOrNull()
        return when {
            now.isBefore(set) && (rise == null || now.isAfter(rise)) -> {
                val m = java.time.Duration.between(now, set).toMinutes()
                "Sunset ${WidgetFeed.clock24(d.sunset)}, ${if (m >= 60) "${m / 60} h ${m % 60} m" else "$m min"} of light left."
            }
            else -> f.days.getOrNull(1)?.sunrise?.takeIf { it.isNotBlank() }?.let { "Sunrise ${WidgetFeed.clock24(it)}." }
        }
    }

    /** Up to n facts for the 4×2 weather, most useful first. */
    fun weatherFacts(f: WidgetFeed.Feed, n: Int = 3): List<Fact> = buildList {
        f.alerts.firstOrNull()?.let { (e, ends) -> add(Fact("alert", if (ends.isNotBlank()) "$e until ${WidgetFeed.clockOf(ends) ?: ends}." else "$e in effect.")) }
        rainLine(f)?.let { add(Fact("rain", it)) } ?: if (f.hours.isNotEmpty()) add(Fact("rain", "Dry for the next ${f.hours.size} hours.")) else Unit
        windLine(f)?.let { add(Fact("wind", it)) }
        (swingLine(f) ?: feelsLine(f))?.let { add(Fact("temp", it)) }
        airLine(f)?.let { add(Fact("air", it)) }
        tomorrowLine(f)?.let { add(Fact("sun", it)) }
        sunLine(f)?.let { add(Fact("sun", it)) }
    }.take(n)

    /** The 2×2 line: the one or two things that matter now. */
    fun weatherShort(f: WidgetFeed.Feed): String {
        f.alerts.firstOrNull()?.let { return "${it.first}. ${rainLine(f, short = true) ?: windLine(f) ?: ""}".trim() }
        val parts = listOfNotNull(rainLine(f, short = true), windLine(f), feelsLine(f))
        return parts.take(2).joinToString(" ").ifBlank { "Dry and ${f.cond.lowercase()}. ${tomorrowLine(f) ?: ""}".trim() }
    }

    /** The 4×4 paragraph: the day in order. */
    fun weatherStory(f: WidgetFeed.Feed): String {
        val r = rain(f.hours)
        val first = when {
            r == null && f.hours.isNotEmpty() -> "Dry for the next ${f.hours.size} hours${f.hours.mapNotNull { it.temp }.maxOrNull()?.let { ", topping out near $it°" } ?: ""}."
            r != null && r.start > 0 -> {
                val h = f.hours
                val till = if (r.end < h.size - 1) " until ${at(h[r.end + 1])}" else " through ${at(h.last())} at least"
                "Dry until ${at(h[r.start])}, then rain$till, heaviest around ${at(h[r.peak])} (${h[r.peak].rain}%)."
            }
            else -> rainLine(f) ?: ""
        }
        return listOfNotNull(first, windLine(f), feelsLine(f), airLine(f), tomorrowLine(f)).filter { it.isNotBlank() }.joinToString(" ")
    }

    // ---------- news ----------

    private val stop = setOf("about", "after", "with", "from", "that", "this", "have", "into", "over", "will", "what", "your", "their", "says", "said", "amid", "more", "than", "they", "were", "been")
    private fun words(t: String) = Regex("[a-z0-9']{4,}").findAll(t.lowercase()).map { it.value }.filter { it !in stop }.toSet()

    /** How many outlets carry each story: stories from other sources sharing three or more key words. */
    fun outlets(all: List<WidgetFeed.Story>): Map<String, Int> {
        val w = all.associate { it.title to words(it.title) }
        return all.associate { s -> s.title to all.filter { o -> o.source != s.source && (w[s.title]!! intersect w[o.title]!!).size >= 3 }.map { it.source }.toSet().size + 1 }
    }

    /** "14 new stories since 6:10, mostly Tech and U.S. The top story is in 4 outlets." */
    fun newsBrief(f: WidgetFeed.Feed): String {
        val all = f.sections.flatMap { it.stories }.distinctBy { it.title }
        if (all.isEmpty()) return "No headlines from the PC yet."
        val busiest = f.sections.map { s -> s.name to s.stories.count { it.new } }.filter { it.second > 0 && it.first.isNotBlank() }.sortedByDescending { it.second }.take(2).map { it.first }
        val head = when {
            f.newCount == 0 -> "Nothing new since ${WidgetFeed.clock(f.prevAt.takeIf { it > 0 } ?: f.at)}."
            f.newCount >= 10 -> "Busy news: ${f.newCount} new stories${if (f.prevAt > 0) " since ${WidgetFeed.clock(f.prevAt)}" else ""}${if (busiest.isNotEmpty()) ", mostly ${busiest.joinToString(" and ")}" else ""}."
            else -> "${f.newCount} new ${if (f.newCount == 1) "story" else "stories"}${if (busiest.isNotEmpty()) " in ${busiest.joinToString(" and ")}" else ""}."
        }
        val top = f.stories.firstOrNull() ?: all.first()
        val n = outlets(all)[top.title] ?: 1
        return head + if (n >= 2) " The lead story is in $n outlets." else " Leading: ${top.title.take(70)}${if (top.title.length > 70) "…" else ""}."
    }

    // ---------- PC ----------

    fun pcLine(f: WidgetFeed.Feed): String {
        if (!f.fresh || !f.pcUp) return "Jarvis isn't answering. Last heard ${WidgetFeed.clock(f.at)}."
        val p = f.pc ?: return "Jarvis is up."
        val issues = buildList {
            p.gpuTemp?.takeIf { it >= 83 }?.let { add("GPU hot at $it°") }
            p.cpuTemp?.takeIf { it >= 85 }?.let { add("CPU hot at $it°") }
            p.cpuLoad?.takeIf { it >= 85 }?.let { add("CPU busy at $it%") }
            p.ram?.takeIf { it >= 90 }?.let { add("memory nearly full ($it%)") }
            p.diskPct?.takeIf { it >= 90 }?.let { add("drive ${p.diskMount} ${it}% full") }
        }
        if (issues.isNotEmpty()) return issues.joinToString(", ").replaceFirstChar { it.uppercase() } + "."
        val gpu = p.gpuLoad ?: 0
        return when {
            gpu >= 50 -> "All fine. GPU working at $gpu%${p.gpuTemp?.let { ", $it°" } ?: ""}."
            (p.cpuLoad ?: 0) >= 50 -> "All fine. CPU busy at ${p.cpuLoad}%."
            else -> "All calm${p.gpuTemp?.let { ". GPU $it°, temps fine" } ?: ""}."
        }
    }

    fun duration(sec: Long): String = when { sec < 3600 -> "${sec / 60} m"; sec < 86400 -> "${sec / 3600} h ${(sec % 3600) / 60} m"; else -> "${sec / 86400} d ${(sec % 86400) / 3600} h" }
    fun rate(b: Int?): String = when { b == null -> "–"; b >= 1_000_000 -> "%.1f MB/s".format(b / 1e6); b >= 1000 -> "${b / 1000} KB/s"; else -> "$b B/s" }

    // ---------- the day ----------

    fun greeting(hour: Int): String = when (hour) { in 4..11 -> "Good morning."; in 12..16 -> "Good afternoon."; else -> "Good evening." }

    /** The briefing's paragraph: weather, then the personal snapshot (when there is one), then anything wrong. */
    fun day(f: WidgetFeed.Feed?, snap: WidgetSnapshot.Snap?, hour: Int, now: Long = System.currentTimeMillis()): String = buildList {
        add(greeting(hour))
        if (f != null) {
            f.alerts.firstOrNull()?.let { add("${it.first} in effect.") }
            add(rainLine(f, short = true) ?: "${f.temp ?: "–"}° and ${f.cond.lowercase()}, dry for now.")
        }
        snap?.leave?.takeIf { it.leaveAt > now }?.let { add("Leave by ${WidgetFeed.clock(it.leaveAt)}${if (it.where.isNotBlank()) " for ${it.where}" else ""}.") }
        snap?.grocery?.takeIf { it.count > 0 }?.let { add("${it.count} ${if (it.count == 1) "thing" else "things"} on the ${it.list.lowercase()} list.") }
        if (f != null && f.pcUp && f.fresh) pcLine(f).takeIf { !it.startsWith("All") }?.let { add("PC: $it") }
    }.joinToString(" ")

    // ---------- trip ----------

    /** Whole days from now's date to the leave date (local), 0 on the day. */
    fun daysTo(at: Long, now: Long = System.currentTimeMillis(), zone: java.time.ZoneId = java.time.ZoneId.systemDefault()): Long =
        java.time.temporal.ChronoUnit.DAYS.between(java.time.Instant.ofEpochMilli(now).atZone(zone).toLocalDate(), java.time.Instant.ofEpochMilli(at).atZone(zone).toLocalDate())

    fun driveTime(min: Int): String = if (min < 60) "$min min" else "${min / 60} h${if (min % 60 > 0) " ${min % 60} m" else ""}"

    /** "Leave Friday by 6:00 AM. 9 h 10 m drive, 2 stops. +15 min traffic." */
    fun tripLine(t: WidgetSnapshot.Trip, now: Long = System.currentTimeMillis(), zone: java.time.ZoneId = java.time.ZoneId.systemDefault()): String {
        val d = daysTo(t.leaveAt, now, zone)
        val time = java.time.format.DateTimeFormatter.ofPattern("h:mm a", java.util.Locale.US).format(java.time.Instant.ofEpochMilli(t.leaveAt).atZone(zone))
        val day = when (d) { 0L -> "today"; 1L -> "tomorrow"; in 2L..6L -> java.time.Instant.ofEpochMilli(t.leaveAt).atZone(zone).dayOfWeek.getDisplayName(java.time.format.TextStyle.FULL, java.util.Locale.US)
            else -> java.time.format.DateTimeFormatter.ofPattern("MMM d", java.util.Locale.US).format(java.time.Instant.ofEpochMilli(t.leaveAt).atZone(zone)) }
        return listOfNotNull(
            "Leave $day by $time.",
            t.travelMin?.let { driveTime(it) + " drive" + (if (t.stops > 0) ", ${t.stops} ${if (t.stops == 1) "stop" else "stops"}" else "") + "." },
            if (t.delayMin >= 5) "+${t.delayMin} min traffic." else null,
        ).joinToString(" ")
    }
}
