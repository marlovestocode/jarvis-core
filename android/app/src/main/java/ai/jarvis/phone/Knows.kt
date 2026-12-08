package ai.jarvis.phone

import org.json.JSONArray
import org.json.JSONObject

// "Jarvis knows" (owner's ask, 2026-12-08): what Jarvis has learned about the owner, from the PC's fact store (POST /api/memory,
// src/core/memory/facts.js). The PC opens it only after a fresh fingerprint and keeps it open for a few minutes; nothing here is
// saved on the phone. Plain data and helpers only, so the JVM tests can use them (KnowsTest).

/** One thing Jarvis knows. tier "profile": always in mind (in every answer); "note": recalled when it fits. from: "you" (you told
 *  him, or you kept a guess) or "chat" (a guess from a past chat, waiting for you). */
data class Known(val id: Long, val text: String, val tier: String, val from: String, val created: Long) {
    val always get() = tier == "profile"
}

data class Knows(val items: List<Known>, val pending: List<Known>, val cap: Int) {
    val always get() = items.filter { it.always }
    val sometimes get() = items.filterNot { it.always }

    /** Every word typed must appear (any order, any case), like the PC's own memory search. */
    fun search(q: String): List<Known> {
        val words = q.lowercase().split(Regex("\\s+")).filter { it.isNotBlank() }
        if (words.isEmpty()) return items
        return items.filter { k -> val t = k.text.lowercase(); words.all { it in t } }
    }

    fun without(id: Long) = copy(items = items.filterNot { it.id == id }, pending = pending.filterNot { it.id == id })
    fun edited(id: Long, text: String? = null, tier: String? = null) = copy(items = items.map { k ->
        if (k.id != id) k else k.copy(text = text ?: k.text, tier = tier ?: k.tier)
    })

    companion object {
        const val MAX_LEN = 200

        fun parse(j: JSONObject): Knows = Knows(
            list(j.optJSONArray("items")), list(j.optJSONArray("pending")),
            j.optJSONObject("stats")?.optInt("cap", 0) ?: 0,
        )

        private fun list(a: JSONArray?): List<Known> {
            if (a == null) return emptyList()
            return (0 until a.length()).mapNotNull { i ->
                val o = a.optJSONObject(i) ?: return@mapNotNull null
                val id = o.optLong("id", 0L)
                val text = o.optString("text", "").trim()
                if (id <= 0 || text.isEmpty()) null
                else Known(id, text, if (o.optString("tier") == "profile") "profile" else "note", if (o.optString("from") == "chat") "chat" else "you", o.optLong("created", 0L))
            }.distinctBy { it.id }
        }

        /** The line under the title: how much he knows, in words. */
        fun summary(k: Knows): String {
            val n = k.items.size
            val things = if (n == 1) "1 thing" else "$n things"
            val g = k.pending.size
            return when {
                n == 0 && g == 0 -> "Nothing yet"
                g == 0 -> things
                else -> "$things · $g to check"
            }
        }
    }
}
