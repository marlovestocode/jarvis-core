package ai.jarvis.phone

// Live camera (Look.kt): what goes to the PC with each frame, and how labels come back out of the answer.
// Pure Kotlin, no Android types, so the JVM tests cover it (LookLabelsTest).
//
// The PC's POST /api/photo takes a JPEG and up to 500 characters of text and answers in plain text. There is no
// separate field for places in the picture, so the question asks the model to end its answer with one line:
//     LABELS: breaker @ 42,61; loose wire @ 70,35
// x and y are percent of the frame's width and height from its top-left. The line is cut from the answer before it
// is shown or read aloud, and each label is drawn over the frame Jarvis looked at. No line, or one that can't be
// read: the answer still shows, just without labels.

/** A place in the frame: x and y are 0..1 of its width and height from the top-left. */
data class LookLabel(val name: String, val x: Float, val y: Float)

/** An answer from a look: the words to show and say, the labels to draw, and its chat message id. */
data class LookReply(val text: String, val labels: List<LookLabel>, val id: Long? = null, val failed: Boolean = false)

object LookLabels {
    /** What /api/photo keeps of the text (server.js trims it to 500). */
    const val MAX_TEXT = 500
    const val MAX_LABELS = 4

    private const val ASK = "You see my phone camera live. Answer in 1-3 short spoken sentences. " +
        "To point at things, end with one line: LABELS: name @ x,y; name @ x,y (x,y = % of width,height from top-left; max 4; 1-3 words each). " +
        "Leave it out if pointing doesn't help."

    /**
     * The text for /api/photo: the instructions, the last question and answer (so "and how do I fix it?" makes sense;
     * the PC keeps nothing between photos), then the question. Always under MAX_TEXT: the earlier turn is cut first,
     * then the question.
     */
    fun prompt(question: String, earlierQ: String? = null, earlierA: String? = null): String {
        val q = question.trim().replace(Regex("\\s+"), " ").ifEmpty { "What is this?" }
        val now = "\nNow: "
        val qRoom = MAX_TEXT - ASK.length - now.length
        val qCut = if (q.length > qRoom) q.take(qRoom - 1).trimEnd() + "…" else q
        val head = ASK
        val tail = now + qCut
        val room = MAX_TEXT - head.length - tail.length
        val earlier = if (!earlierQ.isNullOrBlank() && !earlierA.isNullOrBlank()) {
            val e = "\nBefore, I asked: ${earlierQ.trim()} You said: ${earlierA.trim()}".replace(Regex("[ \\t]+"), " ")
            when {
                room < 40 -> ""
                e.length > room -> e.take(room - 1).trimEnd() + "…"
                else -> e
            }
        } else ""
        return head + earlier + tail
    }

    private val LINE = Regex("""^[ \t>*_-]*labels?[ \t*_]*:(.*)$""", setOf(RegexOption.IGNORE_CASE, RegexOption.MULTILINE))
    private val ITEM = Regex("""^(.*?)[\s@:(\[\-–—=]*\(?\s*(-?\d+(?:\.\d+)?)\s*%?\s*[,/ ]\s*(-?\d+(?:\.\d+)?)\s*%?\s*[)\]]?\s*$""")

    /** Splits a reply into the words to show and the labels to draw. Anything it can't read is just left as words. */
    fun parse(reply: String): LookReply {
        val matches = LINE.findAll(reply).toList()
        val m = matches.lastOrNull() ?: return LookReply(reply.trim(), emptyList())
        val raw = m.groupValues[1].split(';', '|', '\n').map { it.trim().trim('.', '`') }.filter { it.isNotEmpty() }
        val found = raw.mapNotNull { item ->
            val g = ITEM.find(item) ?: return@mapNotNull null
            val name = g.groupValues[1].trim().trim('"', '\'', '*', '`', '-', ':', '@', '(', ' ').take(28).trim()
            val x = g.groupValues[2].toFloatOrNull() ?: return@mapNotNull null
            val y = g.groupValues[3].toFloatOrNull() ?: return@mapNotNull null
            if (name.isEmpty()) null else Triple(name, x, y)
        }
        // percent is what was asked for; a model that answers in fractions (all of them 0..1, some not whole) is read as that
        val fractions = found.isNotEmpty() && found.all { it.second in 0f..1f && it.third in 0f..1f } && found.any { it.second % 1f != 0f || it.third % 1f != 0f }
        val k = if (fractions) 1f else 100f
        val labels = found.take(MAX_LABELS).map { (n, x, y) -> LookLabel(n, (x / k).coerceIn(0f, 1f), (y / k).coerceIn(0f, 1f)) }
        val text = reply.removeRange(m.range).replace(Regex("\n{3,}"), "\n\n").trim()
            .ifEmpty { labels.joinToString(", ") { it.name }.ifEmpty { "I'm not sure what I'm looking at." } }
        return LookReply(text, labels)
    }
}
