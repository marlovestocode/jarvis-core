package ai.jarvis.phone

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.temporal.IsoFields

// Weekly usage insights (owner's ask, 2026-12-08): a recap of the last seven days, what you asked Jarvis and what he handled
// for you. Everything is counted on this phone: questions come from the encrypted chat history (ChatLog), so the page only
// fills in while Jarvis is unlocked; reminders, nudges and weather alerts are tallied here as they go off (times and kinds
// only, never their words); agent tasks are the PC's own list (/api/tasks). Nothing new is sent to the PC.
// A quiet notification on Sunday evening says the recap is ready; it carries only counts, so nothing personal shows.

object Recap {
    const val DAY = 24 * 60 * 60_000L
    const val WEEK = 7 * DAY
    private const val KEEP = 15 * DAY
    private const val MAX = 800
    private const val PREFS = "jarvis.recap"
    private const val CHANNEL = "recap"
    private const val ID = 4500
    /** The Sunday notice comes between these hours, local time. */
    const val SEND_FROM = 18
    const val SEND_UNTIL = 22

    /** What Jarvis did by himself, tallied as it happens. */
    enum class Did(val key: String) {
        ReminderSet("rs"), ReminderFired("rf"), Nudge("nd"), WeatherAlert("wa");
        companion object { fun of(k: String) = entries.firstOrNull { it.key == k } }
    }

    /** What a question was about: the first that matches wins, so the narrow ones come first. */
    enum class Topic(val label: String, val words: Regex) {
        Reminders("Reminders and plans", Regex("""\b(remind|reminder|calendar|schedule|meeting|appointment|alarm|timer|tomorrow at|plan my)\b""")),
        Travel("Getting around", Regex("""\b(traffic|drive|driving|route|commute|leave by|trip|directions|eta|miles|gas|flight)\b""")),
        Weather("Weather", Regex("""\b(weather|rain|raining|forecast|temperature|temp|snow|wind|windy|storm|umbrella|humid|sunny|cold out|hot out|uv)\b""")),
        Lists("Lists and shopping", Regex("""\b(grocery|groceries|list|lists|buy|shopping|store|price|prices|cheapest|order)\b""")),
        Pc("Your PC", Regex("""\b(pc|computer|cpu|gpu|disk|ram|restart|shut ?down|desktop|download|install)\b""")),
        News("News and scores", Regex("""\b(news|headline|headlines|stock|stocks|score|scores|game last night|election)\b""")),
        Media("Music and media", Regex("""\b(play|song|songs|music|spotify|playlist|volume|youtube|movie|podcast)\b""")),
        Photo("Photos", Regex("""^📷""")),
    }

    data class Week(
        val from: Long, val to: Long,
        /** False when the chat history was off or still locked: the question counts are then unknown, not zero. */
        val history: Boolean,
        val asked: Int, val askedBefore: Int, val chats: Int,
        /** Questions on each of the seven days, oldest first, and those days' short names. */
        val days: List<Int>, val dayNames: List<String>,
        val busiest: String?, val partOfDay: String?,
        val topics: List<Pair<Topic, Int>>,
        val photos: Int, val lookedUp: Int,
        val did: Map<Did, Int>,
        val tasksDone: Int, val tasksPlanned: Int,
    ) {
        val quiet get() = asked == 0 && did.values.sum() == 0 && tasksDone == 0 && tasksPlanned == 0
    }

    private val SHORT = listOf("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")
    private val LONG = listOf("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")

    fun topicOf(text: String): Topic? {
        val s = text.lowercase()
        return Topic.entries.firstOrNull { it.words.containsMatchIn(s) }
    }

    fun partOf(hour: Int) = when (hour) {
        in 5..11 -> "mornings"
        in 12..16 -> "afternoons"
        in 17..21 -> "evenings"
        else -> "late at night"
    }

    /**
     * The last seven days up to now. convos null: the history could not be read (off or locked). Agent tasks count when they
     * were last touched inside the week: finished ones as done, the rest that are still going as planned.
     */
    fun build(convos: List<Convo>?, did: List<Pair<Did, Long>>, tasks: List<AgentSummary>, now: Long, zone: ZoneId = ZoneId.systemDefault()): Week {
        val from = now - WEEK
        val today = Instant.ofEpochMilli(now).atZone(zone).toLocalDate()
        val first = today.minusDays(6)
        fun dateOf(t: Long): LocalDate = Instant.ofEpochMilli(t).atZone(zone).toLocalDate()
        val mine = convos.orEmpty().flatMap { c -> c.lines.filter { it.mine && !it.notice }.map { c.id to it } }
        val week = mine.filter { it.second.at in from..now }
        val before = mine.count { it.second.at in (from - WEEK) until from }
        val perDay = IntArray(7)
        week.forEach { (_, l) -> val i = (dateOf(l.at).toEpochDay() - first.toEpochDay()).toInt(); if (i in 0..6) perDay[i]++ }
        val dayNames = (0..6).map { SHORT[first.plusDays(it.toLong()).dayOfWeek.value - 1] }
        val top = perDay.indices.maxByOrNull { perDay[it] }?.takeIf { perDay[it] > 0 && perDay.count { n -> n == perDay[it] } == 1 }
        val busiest = top?.let { LONG[first.plusDays(it.toLong()).dayOfWeek.value - 1] }
        val parts = week.groupingBy { partOf(Instant.ofEpochMilli(it.second.at).atZone(zone).hour) }.eachCount()
        val part = parts.maxByOrNull { it.value }?.takeIf { week.size >= 3 && it.value * 2 > week.size }?.key
        val topics = week.mapNotNull { topicOf(it.second.text) }.groupingBy { it }.eachCount().entries
            .sortedWith(compareByDescending<Map.Entry<Topic, Int>> { it.value }.thenBy { it.key.ordinal }).map { it.key to it.value }
        val replies = convos.orEmpty().flatMap { it.lines }.filter { !it.mine && !it.notice && it.at in from..now }
        val tallied = did.filter { it.second in from..now }.groupingBy { it.first }.eachCount()
        val recent = tasks.filter { it.updated in from..now }
        return Week(
            from, now, convos != null, week.size, before, week.map { it.first }.distinct().size,
            perDay.toList(), dayNames, busiest, part, topics,
            week.count { it.second.text.startsWith("📷") }, replies.count { it.sources.isNotEmpty() },
            tallied, recent.count { it.status == "done" }, recent.count { it.status !in setOf("done", "failed", "cancelled") },
        )
    }

    /** "12 more than the week before", or null when there is nothing to compare. */
    fun change(w: Week): String? {
        if (!w.history || w.askedBefore == 0) return null
        val d = w.asked - w.askedBefore
        val close = kotlin.math.abs(d) <= maxOf(1, w.askedBefore / 10)
        return when {
            close -> "About the same as the week before"
            d > 0 -> "$d more than the week before"
            else -> "${-d} fewer than the week before"
        }
    }

    /** "Busiest on Tuesday, mostly in the evenings". */
    fun rhythm(w: Week): String? = when {
        w.busiest != null && w.partOfDay != null -> "Busiest on ${w.busiest}, mostly ${inThe(w.partOfDay)}"
        w.busiest != null -> "Busiest on ${w.busiest}"
        w.partOfDay != null -> "Mostly ${inThe(w.partOfDay)}"
        else -> null
    }
    private fun inThe(part: String) = if (part.startsWith("late")) part else "in the $part"

    /** What Jarvis handled, one plain line each, biggest first; nothing that did not happen. */
    fun handled(w: Week): List<Pair<String, Int>> {
        fun n(d: Did) = w.did[d] ?: 0
        fun s(k: Int, one: String, many: String) = if (k == 1) one else many
        return listOfNotNull(
            n(Did.ReminderFired).takeIf { it > 0 }?.let { s(it, "Reminder went off at the right moment", "Reminders went off at the right moment") to it },
            n(Did.ReminderSet).takeIf { it > 0 }?.let { s(it, "Reminder you set", "Reminders you set") to it },
            n(Did.Nudge).takeIf { it > 0 }?.let { s(it, "Heads-up about traffic, rain or your PC", "Heads-ups about traffic, rain or your PC") to it },
            n(Did.WeatherAlert).takeIf { it > 0 }?.let { s(it, "Weather alert passed on", "Weather alerts passed on") to it },
            w.tasksDone.takeIf { it > 0 }?.let { s(it, "Agent task finished", "Agent tasks finished") to it },
            w.tasksPlanned.takeIf { it > 0 }?.let { s(it, "Agent task still going", "Agent tasks still going") to it },
            w.lookedUp.takeIf { it > 0 }?.let { s(it, "Answer looked up on the web", "Answers looked up on the web") to it },
            w.photos.takeIf { it > 0 }?.let { s(it, "Photo question answered", "Photo questions answered") to it },
        ).sortedByDescending { it.second }
    }

    /** "Dec 1 – Dec 7" for the seven days ending at w.to. */
    fun span(w: Week, zone: ZoneId = ZoneId.systemDefault()): String {
        val f = java.time.format.DateTimeFormatter.ofPattern("MMM d", java.util.Locale.US)
        val end = Instant.ofEpochMilli(w.to).atZone(zone).toLocalDate()
        return "${f.format(end.minusDays(6))} – ${f.format(end)}"
    }

    // ---------- the tally (prefs "jarvis.recap", "rs:1733650000000;nd:...") ----------
    fun readDid(s: String?): List<Pair<Did, Long>> = s.orEmpty().split(';').mapNotNull { e ->
        val i = e.indexOf(':'); if (i <= 0) return@mapNotNull null
        val d = Did.of(e.substring(0, i)) ?: return@mapNotNull null
        e.substring(i + 1).toLongOrNull()?.let { d to it }
    }

    fun writeDid(list: List<Pair<Did, Long>>): String = list.joinToString(";") { "${it.first.key}:${it.second}" }

    /** Adds n of d at now, and drops what is older than two weeks or past the cap. */
    fun addDid(list: List<Pair<Did, Long>>, d: Did, n: Int, now: Long): List<Pair<Did, Long>> =
        (list.filter { now - it.second <= KEEP } + List(n.coerceIn(0, 50)) { d to now }).takeLast(MAX)

    /** The week key ("2026-W49") when the Sunday notice is due now, else null. */
    fun dueWeek(now: Long, lastSent: String?, zone: ZoneId = ZoneId.systemDefault()): String? {
        val t = Instant.ofEpochMilli(now).atZone(zone)
        if (t.dayOfWeek != DayOfWeek.SUNDAY || t.hour < SEND_FROM || t.hour >= SEND_UNTIL) return null
        val key = "${t.get(IsoFields.WEEK_BASED_YEAR)}-W${t.get(IsoFields.WEEK_OF_WEEK_BASED_YEAR)}"
        return key.takeIf { it != lastSent }
    }

    /** The notice's line: counts only, since the chats stay locked until you open Jarvis. */
    fun noticeText(did: Map<Did, Int>): String {
        val r = did[Did.ReminderFired] ?: 0
        val h = (did[Did.Nudge] ?: 0) + (did[Did.WeatherAlert] ?: 0)
        val parts = listOfNotNull(
            r.takeIf { it > 0 }?.let { if (it == 1) "1 reminder" else "$it reminders" },
            h.takeIf { it > 0 }?.let { if (it == 1) "1 heads-up" else "$it heads-ups" },
        )
        return if (parts.isEmpty()) "See what you asked Jarvis this week." else "${parts.joinToString(" and ")} handled. See what you asked this week."
    }

    // ---------- on the phone ----------
    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun did(ctx: Context): List<Pair<Did, Long>> = readDid(prefs(ctx).getString("did", null))

    /** Counts n of d now. Called where each thing actually goes off; safe to call from any thread. */
    fun note(ctx: Context, d: Did, n: Int = 1) {
        if (n <= 0) return
        synchronized(this) {
            val p = prefs(ctx)
            p.edit().putString("did", writeDid(addDid(readDid(p.getString("did", null)), d, n, System.currentTimeMillis()))).apply()
        }
    }

    fun weekly(ctx: Context) = prefs(ctx).getBoolean("weekly", true)
    fun setWeekly(ctx: Context, on: Boolean) {
        prefs(ctx).edit().putBoolean("weekly", on).apply()
        if (!on) ctx.getSystemService(NotificationManager::class.java)?.cancel(ID)
    }

    /** The phone was unpaired: forget the tally. */
    fun clear(ctx: Context) {
        prefs(ctx).edit().remove("did").remove("sent").apply()
        ctx.getSystemService(NotificationManager::class.java)?.cancel(ID)
    }

    /** Runs on each AlertWatch check: on Sunday evening, once a week, a quiet notice that the recap is ready. */
    fun check(ctx: Context, foreground: Boolean) {
        val p = prefs(ctx)
        if (foreground || !weekly(ctx) || !LeaveAlarm.allowed(ctx)) return
        val now = System.currentTimeMillis()
        val key = dueWeek(now, p.getString("sent", null)) ?: return
        val counts = did(ctx).filter { now - it.second <= WEEK }.groupingBy { it.first }.eachCount()
        val nm = ctx.getSystemService(NotificationManager::class.java) ?: return
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "Weekly recap", NotificationManager.IMPORTANCE_LOW).apply {
            description = "On Sunday evening: your week with Jarvis, what you asked and what he handled."
        })
        val open = PendingIntent.getActivity(ctx, 45, Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            .putExtra(WidgetNav.OPEN, "recap").putExtra(WidgetNav.TOKEN, WidgetNav.token(ctx)), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val text = noticeText(counts)
        nm.notify(ID, Notification.Builder(ctx, CHANNEL).setSmallIcon(R.drawable.ic_mono)
            .setCategory(Notification.CATEGORY_RECOMMENDATION).setContentTitle("Your week with Jarvis").setContentText(text)
            .setStyle(Notification.BigTextStyle().bigText(text)).setShowWhen(true).setAutoCancel(true).setContentIntent(open)
            .setVisibility(Notification.VISIBILITY_PUBLIC).build())
        p.edit().putString("sent", key).apply()
    }
}

/** The recap page is showing (MainActivity puts it over everything, like the trip globe). */
object RecapNav {
    var open by mutableStateOf(false)
}
