package ai.jarvis.phone

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

// Timers, alarms and reminders: one set with the PC (src/core/timers/sync.js, spec docs/specs/2026-12-08-phone-timers-sync.md).
// The phone keeps its own copy (prefs "jarvis.timers") and rings it itself with AlarmManager (TimerRing.kt), so a timer rings here
// even when the PC is off or out of reach. Made here, it goes to the PC under the phone's own id ('p…'); made on the PC (by voice
// at the desk, or a voice turn from this phone), it comes down on the next sync. Changes made while the PC can't be reached wait
// as ops and go with the next sync (TimerSync.kt). The PC's list wins once it answers.
// This file has no Android in its logic (only the store at the bottom), so the tests run on the JVM.
object Timers {
    enum class Kind(val key: String, val word: String) {
        Timer("timer", "Timer"), Alarm("alarm", "Alarm"), Reminder("reminder", "Reminder");
        companion object { fun of(k: String) = entries.firstOrNull { it.key == k } }
    }

    /** A repeat as the PC keeps it (recur.js): daily, weekly on [days] (Sunday = 0), or monthly on [dom], at "HH:MM" local time. */
    data class Repeat(val kind: String, val days: List<Int> = emptyList(), val dom: Int? = null, val at: String) {
        fun json(): JSONObject = JSONObject().put("kind", kind).put("at", at).apply {
            if (kind == "weekly") put("days", JSONArray(days))
            if (kind == "monthly" && dom != null) put("dom", dom)
        }
        companion object {
            fun of(o: JSONObject?): Repeat? {
                o ?: return null
                val kind = o.optString("kind"); val at = o.optString("at")
                if (kind !in setOf("daily", "weekly", "monthly") || !Regex("""^\d{2}:\d{2}$""").matches(at)) return null
                val days = o.optJSONArray("days")?.let { a -> (0 until a.length()).map { a.optInt(it, -1) }.filter { it in 0..6 } }.orEmpty()
                val dom = if (o.has("dom")) o.optInt("dom") else null
                if (kind == "weekly" && days.isEmpty()) return null
                if (kind == "monthly" && (dom == null || dom !in 1..31)) return null
                return Repeat(kind, days, dom, at)
            }
        }
    }

    /**
     * One timer, alarm or reminder. [label]: blank when it has none, or when the PC's background list left the words out and this
     * phone hasn't had them yet ([named] true then). [created]: when it was set, for a timer's progress.
     */
    data class Item(val id: String, val kind: Kind, val label: String, val due: Long, val created: Long, val repeat: Repeat? = null, val named: Boolean = label.isNotBlank()) {
        /** What the list and the ringing screen call it. */
        val title: String get() = when {
            label.isNotBlank() && kind == Kind.Reminder -> label
            label.isNotBlank() -> "${label.replaceFirstChar { it.uppercase() }} ${kind.key}"
            kind == Kind.Reminder && named -> "Reminder"
            else -> kind.word
        }
        fun json(): JSONObject = JSONObject().put("id", id).put("kind", kind.key).put("label", label).put("due", due).put("created", created).put("named", named)
            .apply { repeat?.let { put("repeat", it.json()) } }
        companion object {
            fun of(o: JSONObject, now: Long = System.currentTimeMillis()): Item? {
                val kind = Kind.of(o.optString("kind")) ?: return null
                val id = o.optString("id").takeIf { it.isNotBlank() && it.length <= 40 } ?: return null
                val due = o.optLong("due", 0L).takeIf { it > 0 } ?: return null
                val label = if (o.isNull("label")) "" else o.optString("label").take(200)
                return Item(id, kind, label, due, o.optLong("created", now).takeIf { it > 0 } ?: now, Repeat.of(o.optJSONObject("repeat")),
                    if (o.has("named")) o.optBoolean("named") || label.isNotBlank() else label.isNotBlank())
            }
        }
    }

    /** A change made on this phone, waiting for the PC: add (the whole item), cancel, done (it rang here, at that time). */
    data class Op(val op: String, val id: String, val item: Item? = null, val due: Long = 0L) {
        fun json(): JSONObject = when (op) {
            "add" -> item!!.let { JSONObject().put("op", "add").put("id", it.id).put("kind", it.kind.key).put("label", it.label).put("due", it.due).put("created", it.created).apply { it.repeat?.let { r -> put("repeat", r.json()) } } }
            "done" -> JSONObject().put("op", "done").put("id", id).put("due", due)
            else -> JSONObject().put("op", op).put("id", id)
        }
        companion object {
            fun of(o: JSONObject): Op? = when (o.optString("op")) {
                "add" -> Item.of(o)?.let { Op("add", it.id, it) }
                "cancel" -> Op("cancel", o.optString("id"))
                "done" -> Op("done", o.optString("id"), due = o.optLong("due"))
                else -> null
            }
        }
    }

    const val TIMER_MAX_MS = 7 * 86_400_000L
    /** A timer that came due this long ago without ringing here (the phone was off) is not rung late. */
    const val LATE_MS = 2 * 60_000L

    /** A new id the PC keeps as is: 'p' and 6 to 30 lowercase letters or digits (store.js PHONE_ID). */
    fun newId(now: Long = System.currentTimeMillis(), rnd: kotlin.random.Random = kotlin.random.Random): String =
        "p" + now.toString(36) + (0 until 4).map { "abcdefghijklmnopqrstuvwxyz0123456789"[rnd.nextInt(36)] }.joinToString("")

    // ---------- the list and the PC's list ----------

    /** The PC's answer as this phone keeps it: the PC's list, with the words this phone already had for any the background read left unnamed. */
    fun merge(pc: List<Item>, local: List<Item>): List<Item> {
        val words = local.associate { it.id to it.label }
        return pc.map { t -> if (t.label.isBlank() && t.named) t.copy(label = words[t.id].orEmpty()) else t }.sortedBy { it.due }
    }

    /** One op on the phone's own list, at once (it also waits to go to the PC). */
    fun applyLocal(list: List<Item>, op: Op, now: Long): List<Item> = when (op.op) {
        "add" -> if (list.any { it.id == op.id }) list else (list + op.item!!).sortedBy { it.due }
        "cancel" -> list.filterNot { it.id == op.id }
        "done" -> list.flatMap { t ->
            if (t.id != op.id || t.due != op.due) listOf(t)
            else t.repeat?.let { r -> nextDue(r, maxOf(now, t.due))?.let { listOf(t.copy(due = it)) } } ?: emptyList()
        }.sortedBy { it.due }
        else -> list
    }

    /** What is due to ring now; ones that came due over [LATE_MS] ago are left out (see [stale]). */
    fun due(list: List<Item>, now: Long): List<Item> = list.filter { it.due <= now && now - it.due <= LATE_MS }
    /** Came due long ago and never rang here (the phone was off): dropped quietly, the PC said it or it was missed. */
    fun stale(list: List<Item>, now: Long): List<Item> = list.filter { now - it.due > LATE_MS }
    /** When the next one rings, or null. */
    fun next(list: List<Item>, now: Long): Long? = list.filter { it.due > now }.minOfOrNull { it.due }

    // ---------- repeats (the same rule as the PC's recur.js) ----------

    /** The first time strictly after [after] that fits [r], in [zone]. */
    fun nextDue(r: Repeat, after: Long, zone: ZoneId = ZoneId.systemDefault()): Long? {
        val (h, m) = r.at.split(":").map { it.toInt() }
        val base = Instant.ofEpochMilli(after).atZone(zone).toLocalDate()
        for (i in 0..400) {
            val d = base.plusDays(i.toLong())
            val c = d.atTime(h, m).atZone(zone).toInstant().toEpochMilli()
            if (c <= after) continue
            if (r.kind == "weekly" && (d.dayOfWeek.value % 7) !in r.days) continue
            if (r.kind == "monthly" && d.dayOfMonth != r.dom) continue
            return c
        }
        return null
    }

    fun sayRepeat(r: Repeat): String {
        val (h, m) = r.at.split(":").map { it.toInt() }
        val clock = clock(LocalTime.of(h, m))
        val names = listOf("Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday")
        return when {
            r.kind == "daily" -> "every day at $clock"
            r.kind == "monthly" -> "on day ${r.dom} of every month at $clock"
            r.days.sorted() == listOf(1, 2, 3, 4, 5) -> "every weekday at $clock"
            r.days.sorted() == listOf(0, 6) -> "every weekend at $clock"
            else -> "every ${r.days.sorted().joinToString(", ") { names[it] }} at $clock"
        }
    }

    // ---------- words ----------

    private fun clock(t: LocalTime) = t.format(DateTimeFormatter.ofPattern("h:mm a", Locale.US))
    /** "3:42 PM", "7:00 AM tomorrow", "Tue 7:00 AM" (later this week), "Dec 14 7:00 AM". */
    fun sayTime(at: Long, now: Long, zone: ZoneId = ZoneId.systemDefault()): String {
        val a = Instant.ofEpochMilli(at).atZone(zone); val n = Instant.ofEpochMilli(now).atZone(zone)
        val c = clock(a.toLocalTime())
        val days = java.time.temporal.ChronoUnit.DAYS.between(n.toLocalDate(), a.toLocalDate())
        return when {
            days == 0L -> c
            days == 1L -> "$c tomorrow"
            days in 2..6 -> a.format(DateTimeFormatter.ofPattern("EEE", Locale.US)) + " $c"
            else -> a.format(DateTimeFormatter.ofPattern("MMM d", Locale.US)) + " $c"
        }
    }

    fun sayDuration(ms: Long): String {
        val total = (ms + 500) / 1000
        val h = total / 3600; val m = (total % 3600) / 60; val s = total % 60
        fun pl(n: Long, w: String) = "$n $w" + if (n == 1L) "" else "s"
        return listOfNotNull(pl(h, "hour").takeIf { h > 0 }, pl(m, "minute").takeIf { m > 0 }, pl(s, "second").takeIf { s > 0 && h == 0L })
            .joinToString(" ").ifEmpty { "0 seconds" }
    }

    /** "4:05" or "1:02:05" left, for the list and the countdown. */
    fun countdown(ms: Long): String {
        val t = maxOf(0L, (ms + 999) / 1000)
        val h = t / 3600; val m = (t % 3600) / 60; val s = t % 60
        return if (h > 0) "%d:%02d:%02d".format(h, m, s) else "%d:%02d".format(m, s)
    }

    /** What Jarvis says back when one is made on the phone (the PC's own words, tools/timers.js). */
    fun reply(t: Item, now: Long): String = when (t.kind) {
        Kind.Timer -> "${if (t.label.isNotBlank()) t.label.replaceFirstChar { it.uppercase() } + " timer" else "Timer"} set for ${sayDuration(t.due - now)}, done at ${sayTime(t.due, now)}."
        Kind.Alarm -> "${if (t.label.isNotBlank()) t.label.replaceFirstChar { it.uppercase() } + " alarm" else "Alarm"} set for ${sayTime(t.due, now)}."
        Kind.Reminder -> "I'll remind you to ${t.label.replaceFirstChar { it.lowercase() }} at ${sayTime(t.due, now)}."
    }

    // ---------- understanding what was said ----------

    private const val NUM = """(?:\d+(?:\.\d+)?|an?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|forty-five|fifty|sixty|ninety|half an?)"""
    private const val UNIT = """(?:hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)"""
    private const val DUR = """(?:$NUM\s*-?\s*$UNIT(?:\s*(?:and\s+)?(?:a\s+half|$NUM\s*-?\s*$UNIT))*|half an? hour|an? hour and a half|a couple (?:of )?minutes)"""
    private val WORDS = mapOf("a" to 1.0, "an" to 1.0, "one" to 1.0, "two" to 2.0, "three" to 3.0, "four" to 4.0, "five" to 5.0, "six" to 6.0, "seven" to 7.0,
        "eight" to 8.0, "nine" to 9.0, "ten" to 10.0, "eleven" to 11.0, "twelve" to 12.0, "fifteen" to 15.0, "twenty" to 20.0, "thirty" to 30.0, "forty" to 40.0,
        "forty-five" to 45.0, "fifty" to 50.0, "sixty" to 60.0, "ninety" to 90.0, "half a" to 0.5, "half an" to 0.5)

    /** "10 minutes", "1 hour 30 minutes", "an hour and a half", "90 secs" → ms; null when it is not a length of time. */
    fun duration(text: String): Long? {
        val t = text.lowercase().trim()
        if (Regex("""^half an? hour$""").matches(t)) return 30 * 60_000L
        if (Regex("""^an? hour and a half$""").matches(t)) return 90 * 60_000L
        if (Regex("""^a couple (?:of )?minutes$""").matches(t)) return 2 * 60_000L
        var ms = 0.0; var any = false; var lastUnit = 0L
        // "two and a half minutes" → "2.5 minutes"
        val h = Regex("""\b($NUM)\s+and\s+a\s+half\s+($UNIT)\b""").replace(t) { m ->
            val n = m.groupValues[1].toDoubleOrNull() ?: WORDS[m.groupValues[1]] ?: return@replace m.value
            "${n + 0.5} ${m.groupValues[2]}"
        }
        for (m in Regex("""($NUM)\s*-?\s*($UNIT)\b|(and\s+)?a\s+half""").findAll(h)) {
            if (m.groupValues[1].isEmpty()) { if (lastUnit > 0) ms += lastUnit / 2.0; continue }
            val n = m.groupValues[1].toDoubleOrNull() ?: WORDS[m.groupValues[1]] ?: return null
            val u = when (m.groupValues[2].first()) { 'h' -> 3_600_000L; 'm' -> 60_000L; else -> 1000L }
            ms += n * u; lastUnit = u; any = true
        }
        return if (any && ms >= 1000) ms.toLong() else null
    }

    /**
     * A clock time ("7", "7:30", "7 am", "7:30pm", "noon", "midnight") with an optional day ("tomorrow", "tonight") → the next
     * such time. Without am or pm, the sooner of the two (a wake-up alarm takes the morning one).
     */
    fun clockTime(text: String, now: Long, morning: Boolean = false, zone: ZoneId = ZoneId.systemDefault()): Long? {
        val t = text.lowercase().trim().replace(Regex("""\s+"""), " ")
        val m = Regex("""^(?:(?:at|for)\s+)?(?:(noon|midnight)|(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?|in the morning|in the evening|at night|tonight)?)(?:\s+(tomorrow|today|tonight))?$""").find(t) ?: return null
        val nowT = Instant.ofEpochMilli(now).atZone(zone)
        var h: Int; val min: Int
        var pm: Boolean? = null
        when (m.groupValues[1]) {
            "noon" -> { h = 12; min = 0; pm = true }
            "midnight" -> { h = 0; min = 0; pm = false }
            else -> {
                h = m.groupValues[2].toInt(); min = m.groupValues[3].ifEmpty { "0" }.toInt()
                if (h > 23 || min > 59) return null
                val ap = m.groupValues[4]
                if (ap.startsWith("a") || ap == "in the morning") pm = false
                if (ap.startsWith("p") || ap == "in the evening" || ap == "at night" || ap == "tonight" || m.groupValues[5] == "tonight") pm = true
                if (h > 12) pm = null else if (pm != null) { if (h == 12) h = 0; if (pm == true) h += 12 }
            }
        }
        val day = m.groupValues[5]
        val startDay: LocalDate = if (day == "tomorrow") nowT.toLocalDate().plusDays(1) else nowT.toLocalDate()
        fun at(d: LocalDate, hh: Int) = LocalDateTime.of(d, LocalTime.of(hh % 24, min)).atZone(zone).toInstant().toEpochMilli()
        val hours = if (pm == null && h in 1..12) listOf(h % 12, h % 12 + 12) else listOf(h)
        val cands = (0..1).flatMap { k -> hours.map { at(startDay.plusDays(k.toLong()), it) } }.filter { it > now }.sorted()
        if (cands.isEmpty()) return null
        if (morning && pm == null && hours.size == 2) return cands.first { Instant.ofEpochMilli(it).atZone(zone).hour < 12 }
        if (day == "tomorrow") return cands.firstOrNull { Instant.ofEpochMilli(it).atZone(zone).toLocalDate() == startDay } ?: cands.first()
        return cands.first()
    }

    data class Parsed(val kind: Kind, val label: String, val due: Long)

    private val REPEATS = Regex("""\b(?:every|each|daily|weekdays?|weekends?|weekly|monthly)\b""", RegexOption.IGNORE_CASE)
    private val LEAD = Regex("""^(?:hey |ok |okay )?(?:jarvis[,]?\s+)?(?:please\s+|can you\s+|could you\s+|would you\s+)*""", RegexOption.IGNORE_CASE)
    private fun tidy(s: String) = s.trim().trim(',', '.', '!', '?', ' ').replace(Regex("""\s*(?:,|\bplease\b|\bthanks\b|\bjarvis\b)+\s*$""", RegexOption.IGNORE_CASE), "").trim().trim(',', '.', '!', '?', ' ')

    /**
     * A timer, alarm or reminder in [said] that this phone can make by itself, or null (it goes to Jarvis on the PC as before).
     * Repeats ("every weekday") go to the PC, which understands more of them, and come back on the next sync.
     */
    fun parse(said: String, now: Long = System.currentTimeMillis()): Parsed? {
        val s = said.trim().replace(Regex("""\s+"""), " ").replace(LEAD, "")
        if (s.isEmpty() || REPEATS.containsMatchIn(s)) return null
        val ic = RegexOption.IGNORE_CASE
        // ---- timers ----
        Regex("""^(?:set|start|make|put on|give me)?\s*(?:a |an |the |my )?(?:(.{1,40}?)\s+)?(?:timer|countdown)\s+(?:for|of|on)?\s*($DUR)(?:\s+(?:for|called|named|labell?ed)\s+(?:the\s+|my\s+)?(.{1,60}))?$""", ic).find(s)?.let { m ->
            val ms = duration(m.groupValues[2]) ?: return null
            if (ms > TIMER_MAX_MS) return null
            val label = tidy(m.groupValues[3].ifBlank { m.groupValues[1] }).takeUnless { Regex("""^(?:a|an|new|quick)$""", ic).matches(it) }.orEmpty()
            return Parsed(Kind.Timer, label, now + ms)
        }
        Regex("""^(?:set |start )?(?:a |an )?($DUR)\s+(?:timer|countdown)(?:\s+(?:for|called|on)\s+(?:the\s+|my\s+)?(.{1,60}))?$""", ic).find(s)?.let { m ->
            val ms = duration(m.groupValues[1]) ?: return null
            if (ms > TIMER_MAX_MS) return null
            return Parsed(Kind.Timer, tidy(m.groupValues[2]), now + ms)
        }
        Regex("""^time (?:me )?(?:for )?($DUR)$""", ic).find(s)?.let { m -> return duration(m.groupValues[1])?.let { Parsed(Kind.Timer, "", now + it) } }
        // ---- alarms ----
        Regex("""^(?:set (?:an |my |the )?alarm|wake me(?: up)?|alarm)\s+(?:for |at )?(.+?)(?:\s+(?:for|called|to)\s+(.{1,60}))?$""", ic).find(s)?.let { m ->
            val wake = s.lowercase().startsWith("wake")
            val inMs = Regex("""^in\s+(.+)$""", ic).find(m.groupValues[1])?.let { duration(it.groupValues[1]) }
            val at = inMs?.let { now + it } ?: clockTime(m.groupValues[1], now, morning = wake) ?: return null
            return Parsed(Kind.Alarm, tidy(m.groupValues[2]), at)
        }
        // ---- reminders ----
        if (Regex("""^remind me\b""", ic).containsMatchIn(s)) {
            val rest = s.replaceFirst(Regex("""^remind me\s*""", ic), "")
            // "in 20 minutes to …" / "at 5 pm to …" first, then "to … in 20 minutes" / "to … at 5 pm"
            Regex("""^(in\s+$DUR|(?:at\s+)?[^ ]+(?:\s*(?:am|pm|a\.m\.|p\.m\.))?(?:\s+(?:tomorrow|tonight))?)\s+(?:to|that|about)\s+(.+)$""", ic).find(rest)?.let { m ->
                when2(m.groupValues[1], now)?.let { due -> val label = tidy(m.groupValues[2]); if (label.isNotEmpty()) return Parsed(Kind.Reminder, cap(label), due) }
            }
            Regex("""^(?:to |that |about )?(.+?)\s+(in\s+$DUR|(?:at|by)\s+\S+(?:\s*(?:am|pm|a\.m\.|p\.m\.))?(?:\s+(?:tomorrow|tonight))?|tomorrow at \S+(?:\s*(?:am|pm))?)$""", ic).find(rest)?.let { m ->
                val label = tidy(m.groupValues[1])
                when2(m.groupValues[2].replace(Regex("""^tomorrow at (.+)$""", ic), "at $1 tomorrow").replace(Regex("""^by\s""", ic), "at "), now)?.let { due -> if (label.isNotEmpty()) return Parsed(Kind.Reminder, cap(label), due) }
            }
        }
        return null
    }

    private fun cap(s: String) = s.replaceFirstChar { it.uppercase() }.take(200)
    private fun when2(w: String, now: Long): Long? {
        val t = w.trim()
        Regex("""^in\s+(.+)$""", RegexOption.IGNORE_CASE).find(t)?.let { return duration(it.groupValues[1])?.let { ms -> now + ms } }
        return clockTime(t.replaceFirst(Regex("""^at\s+""", RegexOption.IGNORE_CASE), ""), now)
    }

    /** "cancel the timer", "stop my pizza timer": the one it names (or the only one), else null (the PC decides). */
    fun parseCancel(said: String, list: List<Item>): Item? {
        val m = Regex("""^(?:cancel|stop|delete|remove|clear)\s+(?:the |my |that )?(?:(.{1,40}?)\s+)?(timer|alarm|reminder)$""", RegexOption.IGNORE_CASE)
            .find(said.trim().trim('.', '!', '?').replace(LEAD, "")) ?: return null
        val kind = Kind.of(m.groupValues[2].lowercase()) ?: return null
        val name = m.groupValues[1].lowercase().trim()
        val same = list.filter { it.kind == kind && (name.isEmpty() || it.label.lowercase().contains(name)) }
        return same.singleOrNull()
    }

    // ---------- the store (prefs "jarvis.timers") ----------

    private const val PREFS = "jarvis.timers"
    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun decode(raw: String?, now: Long = System.currentTimeMillis()): List<Item> {
        val a = runCatching { JSONArray(raw ?: return emptyList()) }.getOrNull() ?: return emptyList()
        return (0 until a.length()).mapNotNull { a.optJSONObject(it)?.let { o -> Item.of(o, now) } }.sortedBy { it.due }
    }
    fun encode(list: List<Item>): String = JSONArray(list.map { it.json() }).toString()
    fun decodeOps(raw: String?): List<Op> {
        val a = runCatching { JSONArray(raw ?: return emptyList()) }.getOrNull() ?: return emptyList()
        return (0 until a.length()).mapNotNull { a.optJSONObject(it)?.let(Op::of) }
    }
    fun encodeOps(ops: List<Op>): String = JSONArray(ops.map { it.json() }).toString()

    fun all(ctx: Context): List<Item> = decode(prefs(ctx).getString("list", null))
    fun pending(ctx: Context): List<Op> = decodeOps(prefs(ctx).getString("ops", null))
    /** When the PC last answered a sync (0: never). */
    fun syncedAt(ctx: Context): Long = prefs(ctx).getLong("syncedAt", 0L)

    /** Screens that show the list refresh through this. */
    val listeners = mutableListOf<() -> Unit>()
    private val lock = Any()

    /** Saves the list and arms the next ring (TimerRing.arm) and the countdown on the lock screen. */
    fun save(ctx: Context, list: List<Item>) {
        prefs(ctx).edit().putString("list", encode(list.sortedBy { it.due })).apply()
        TimerRing.arm(ctx, list)
        listeners.toList().forEach { runCatching { it() } }
    }

    /** A change made on this phone: on the list at once, and in line for the PC. */
    fun change(ctx: Context, op: Op, now: Long = System.currentTimeMillis()) {
        synchronized(lock) {
            val ops = (pending(ctx) + op).takeLast(60)
            prefs(ctx).edit().putString("ops", encodeOps(ops)).apply()
            save(ctx, applyLocal(all(ctx), op, now))
        }
    }

    /** The PC answered: its list (with the words this phone had), and the [sent] ops that went with it leave the line. */
    fun fromPc(ctx: Context, pc: List<Item>, sent: Int, now: Long = System.currentTimeMillis()) {
        synchronized(lock) {
            val left = pending(ctx).drop(sent)
            // ops made while this sync was on its way are kept and laid over the PC's answer, so nothing flickers back
            val list = left.fold(merge(pc, all(ctx))) { l, op -> applyLocal(l, op, now) }
            prefs(ctx).edit().putString("ops", encodeOps(left)).putLong("syncedAt", now).apply()
            save(ctx, list)
        }
    }

    fun add(ctx: Context, p: Parsed, now: Long = System.currentTimeMillis()): Item {
        val t = Item(newId(now), p.kind, p.label, p.due, now)
        change(ctx, Op("add", t.id, t), now)
        TimerSync.soon(ctx)
        return t
    }

    fun cancel(ctx: Context, id: String) { change(ctx, Op("cancel", id)); TimerSync.soon(ctx) }

    /** Undo of a cancel: the same one back, under a new id (the PC already let the old one go). */
    fun restore(ctx: Context, t: Item) {
        val back = t.copy(id = newId())
        change(ctx, Op("add", back.id, back)); TimerSync.soon(ctx)
    }

    /** Forget everything (the phone was unpaired). */
    fun clear(ctx: Context) { prefs(ctx).edit().clear().apply(); TimerRing.arm(ctx, emptyList()) }

    /** Makes one from what was said, and the words to say back; null when it isn't one this phone makes. */
    fun fromChat(ctx: Context, said: String, now: Long = System.currentTimeMillis()): String? {
        parseCancel(said, all(ctx))?.let { t -> cancel(ctx, t.id); return "Cancelled the ${t.title.replaceFirstChar { it.lowercase() }}." }
        val p = parse(said, now) ?: return null
        return reply(add(ctx, p, now), now)
    }
}
