package ai.jarvis.phone

import org.json.JSONArray
import org.json.JSONObject

// Chat history on the phone (owner's ask, 2026-12-08): past conversations to browse and search, and answers pinned to keep.
// Kept only on this phone, encrypted (ChatVault), and only for the person this phone is paired to: a resident's phone holds
// her own chats, never the owner's. Plain data and rules here so the JVM tests can check them; the file and the key are in ChatVault.

/** One line of a saved conversation. */
data class Line(val at: Long, val mine: Boolean, val text: String, val notice: Boolean = false, val sources: List<Source> = emptyList())

/** A saved conversation, newest line last. */
data class Convo(val id: String, val lines: List<Line>) {
    val started: Long get() = lines.firstOrNull()?.at ?: 0L
    val updated: Long get() = lines.lastOrNull()?.at ?: 0L
    /** The first thing you asked, on one line. */
    val title: String get() = lines.firstOrNull { it.mine }?.text?.let(ChatLogs::oneLine)?.let { ChatLogs.clip(it, 60) } ?: "Notes from Jarvis"
    /** The last thing Jarvis said, for the list's second line. */
    val lastReply: String get() = lines.lastOrNull { !it.mine && !it.notice }?.text?.let(ChatLogs::oneLine).orEmpty()
}

/** An answer kept on its own: it stays when its conversation is deleted or pruned. */
data class Pin(val key: String, val at: Long, val convo: String, val question: String, val answer: String, val pinnedAt: Long)

data class ChatLog(val owner: String = "", val convos: List<Convo> = emptyList(), val pins: List<Pin> = emptyList())

/** A search match: a line of a conversation (line index), or a pin (line = -1). */
data class Hit(val convo: Convo?, val line: Int, val pin: Pin?, val text: String, val at: Long)

object ChatLogs {
    const val MAX_CONVOS = 150
    const val MAX_LINES = 400
    const val MAX_PINS = 100
    const val MAX_TEXT = 8000
    /** A chat you come back to within this long picks up where it was; later, a fresh one starts. */
    const val RESUME_MS = 6 * 60 * 60_000L

    fun oneLine(s: String) = s.replace(Regex("""\s+"""), " ").trim()
    fun clip(s: String, n: Int) = if (s.length <= n) s else s.take(n - 1).trimEnd() + "…"

    /** The same answer in the live chat and in a saved one: when it was said and what it says. */
    fun pinKey(at: Long, text: String) = "$at:${text.hashCode().toUInt().toString(36)}"

    /** Puts a conversation first (replacing its older copy) and drops the oldest past the cap. An empty one is removed. */
    fun upsert(log: ChatLog, c: Convo): ChatLog {
        val rest = log.convos.filter { it.id != c.id }
        if (c.lines.none { it.mine }) return log.copy(convos = rest)
        val kept = c.copy(lines = c.lines.takeLast(MAX_LINES).map { it.copy(text = it.text.take(MAX_TEXT)) })
        return log.copy(convos = (listOf(kept) + rest).sortedByDescending { it.updated }.take(MAX_CONVOS))
    }

    fun remove(log: ChatLog, id: String) = log.copy(convos = log.convos.filter { it.id != id })

    fun pin(log: ChatLog, p: Pin): ChatLog =
        if (log.pins.any { it.key == p.key }) log
        else log.copy(pins = (listOf(p.copy(question = p.question.take(MAX_TEXT), answer = p.answer.take(MAX_TEXT))) + log.pins).take(MAX_PINS))

    fun unpin(log: ChatLog, key: String) = log.copy(pins = log.pins.filter { it.key != key })

    /** Undo: puts back what was in `before` and is gone now (a deleted chat, an unpinned answer, or all of them), keeping
     *  anything newer in `now` (the chat you are in keeps saving meanwhile). A log from another pairing is never mixed in. */
    fun restore(now: ChatLog, before: ChatLog): ChatLog {
        if (now.owner != before.owner) return now
        val ids = now.convos.map { it.id }.toSet()
        val convos = (now.convos + before.convos.filter { it.id !in ids }).sortedByDescending { it.updated }.take(MAX_CONVOS)
        // pins keep their old places: ones pinned since go first, then the old list
        val pins = (now.pins.filter { p -> before.pins.none { it.key == p.key } } + before.pins).take(MAX_PINS)
        return now.copy(convos = convos, pins = pins)
    }

    /** Words of the query, each of which must appear (any case, any order). */
    fun terms(q: String): List<String> = q.lowercase().split(Regex("""\s+""")).map { it.trim('"', '\'', ',', '.', '?', '!') }.filter { it.isNotEmpty() }.distinct()

    /** Pins first, then lines, newest first. A line matches when it holds every word; Jarvis's notices are left out. */
    fun search(log: ChatLog, q: String, limit: Int = 60): List<Hit> {
        val t = terms(q)
        if (t.isEmpty()) return emptyList()
        fun has(s: String) = s.lowercase().let { low -> t.all { it in low } }
        val pins = log.pins.filter { has(it.question + "\n" + it.answer) }.map { Hit(null, -1, it, if (has(it.answer)) it.answer else it.question, it.at) }
        val lines = log.convos.flatMap { c -> c.lines.mapIndexedNotNull { i, l -> if (!l.notice && has(l.text)) Hit(c, i, null, l.text, l.at) else null } }.sortedByDescending { it.at }
        return (pins + lines).take(limit)
    }

    /** A window of text around the first match, on one line, at most about n characters. */
    fun snippet(text: String, q: String, n: Int = 120): String {
        val s = oneLine(text)
        if (s.length <= n) return s
        val at = terms(q).map { s.lowercase().indexOf(it) }.filter { it >= 0 }.minOrNull() ?: 0
        val from = (at - n / 3).coerceIn(0, (s.length - n).coerceAtLeast(0))
        val cut = s.substring(from, (from + n).coerceAtMost(s.length))
        return (if (from > 0) "…" else "") + cut.trim() + (if (from + n < s.length) "…" else "")
    }

    /** Where each query word sits in s (start, end), for highlighting. */
    fun marks(s: String, q: String): List<IntRange> {
        val low = s.lowercase()
        return terms(q).flatMap { t -> generateSequence(low.indexOf(t).takeIf { it >= 0 }) { i -> low.indexOf(t, i + t.length).takeIf { it >= 0 } }.map { it until it + t.length }.toList() }
            .sortedBy { it.first }
    }

    // ---------- the file's JSON (inside the encryption) ----------
    fun toJson(log: ChatLog): String = JSONObject()
        .put("v", 1).put("owner", log.owner)
        .put("convos", JSONArray(log.convos.map { c ->
            JSONObject().put("id", c.id).put("lines", JSONArray(c.lines.map { l ->
                JSONObject().put("at", l.at).put("mine", l.mine).put("text", l.text).apply {
                    if (l.notice) put("notice", true)
                    if (l.sources.isNotEmpty()) put("sources", JSONArray(l.sources.map { x -> JSONObject().put("title", x.title).put("site", x.site).put("url", x.url).apply { x.n?.let { put("n", it) } } }))
                }
            }))
        }))
        .put("pins", JSONArray(log.pins.map { p ->
            JSONObject().put("key", p.key).put("at", p.at).put("convo", p.convo).put("q", p.question).put("a", p.answer).put("pinnedAt", p.pinnedAt)
        }))
        .toString()

    /** A damaged or unknown file reads as empty rather than failing the app. */
    fun fromJson(s: String?): ChatLog {
        val j = runCatching { JSONObject(s ?: return ChatLog()) }.getOrNull() ?: return ChatLog()
        val convos = j.optJSONArray("convos").objects().mapNotNull { c ->
            val id = c.optString("id").takeIf { it.isNotEmpty() } ?: return@mapNotNull null
            val lines = c.optJSONArray("lines").objects().mapNotNull { l ->
                val text = l.optString("text").takeIf { it.isNotEmpty() } ?: return@mapNotNull null
                // sources go back through Sources.parse, so a saved card is held to the same rules as a fresh one
                Line(l.optLong("at"), l.optBoolean("mine"), text, l.optBoolean("notice"), Sources.parse(l.optJSONArray("sources")))
            }
            Convo(id, lines).takeIf { lines.isNotEmpty() }
        }.sortedByDescending { it.updated }
        val pins = j.optJSONArray("pins").objects().mapNotNull { p ->
            val key = p.optString("key").takeIf { it.isNotEmpty() } ?: return@mapNotNull null
            Pin(key, p.optLong("at"), p.optString("convo"), p.optString("q"), p.optString("a"), p.optLong("pinnedAt"))
        }
        return ChatLog(j.optString("owner"), convos, pins)
    }

    private fun JSONArray?.objects(): List<JSONObject> = if (this == null) emptyList() else (0 until length()).mapNotNull { optJSONObject(it) }

    /** The live chat as a saved conversation: no "…" placeholder and no retry notices (they only make sense in the moment). */
    fun fromChat(id: String, msgs: List<Msg>): Convo =
        // a photo question keeps its words with a camera mark; the picture itself is never saved
        Convo(id, msgs.filter { (it.text.isNotBlank() || it.photo != null) && it.text != "…" && it.ask == null }
            .map { Line(it.at, it.mine, if (it.photo != null) "📷 " + it.text.ifBlank { "Photo" } else it.text, it.notice, it.sources) })

    /** "Today", "Yesterday", or the date, for grouping the list. */
    fun dayLabel(at: Long, now: Long, zone: java.util.TimeZone = java.util.TimeZone.getDefault()): String {
        fun day(t: Long) = java.util.Calendar.getInstance(zone).apply { timeInMillis = t }.let { it.get(java.util.Calendar.YEAR) * 1000 + it.get(java.util.Calendar.DAY_OF_YEAR) }
        val d = day(at); val today = day(now); val yday = day(now - 24 * 60 * 60_000L)
        return when (d) {
            today -> "Today"
            yday -> "Yesterday"
            else -> java.text.SimpleDateFormat(if (d / 1000 == today / 1000) "EEE, MMM d" else "MMM d, yyyy", java.util.Locale.getDefault()).apply { timeZone = zone }.format(java.util.Date(at))
        }
    }
}
