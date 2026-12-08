package ai.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

// synthetic data only
class ChatLogTest {
    private fun convo(id: String, at: Long, vararg pairs: Pair<String, String>) =
        Convo(id, pairs.flatMapIndexed { i, (q, a) -> listOf(Line(at + i * 2L, true, q), Line(at + i * 2L + 1, false, a)) })

    @Test fun roundTripsThroughJson() {
        val log = ChatLog("dev1", listOf(convo("a", 1000, "Will it rain?" to "Yes, around 3 pm.")), listOf(Pin("k", 1001, "a", "Will it rain?", "Yes, around 3 pm.", 5000)))
        assertEquals(log, ChatLogs.fromJson(ChatLogs.toJson(log)))
    }

    @Test fun keepsAnswerSourcesAndDropsUnsafeOnes() {
        val good = Source("Rain timing", "weather.gov", "https://www.weather.gov/x", 1)
        val bad = Source("Sneaky", "evil", "javascript:alert(1)")
        val log = ChatLog("dev1", listOf(Convo("a", listOf(Line(1, true, "Rain?"), Line(2, false, "Yes.", sources = listOf(good, bad))))))
        assertEquals(listOf(good), ChatLogs.fromJson(ChatLogs.toJson(log)).convos[0].lines[1].sources)
        val msgs = listOf(Msg(1, true, "Rain?", 1), Msg(2, false, "Yes.", 2, sources = listOf(good)))
        assertEquals(listOf(good), ChatLogs.fromChat("a", msgs).lines[1].sources)
    }

    @Test fun damagedFileReadsEmpty() {
        assertEquals(ChatLog(), ChatLogs.fromJson("{not json"))
        assertEquals(ChatLog(), ChatLogs.fromJson(null))
    }

    @Test fun upsertKeepsNewestFirstAndReplaces() {
        var log = ChatLog()
        log = ChatLogs.upsert(log, convo("a", 1000, "one" to "1"))
        log = ChatLogs.upsert(log, convo("b", 2000, "two" to "2"))
        log = ChatLogs.upsert(log, convo("a", 1000, "one" to "1", "three" to "3").let { it.copy(lines = it.lines.map { l -> l.copy(at = l.at + 5000) }) })
        assertEquals(listOf("a", "b"), log.convos.map { it.id })
        assertEquals(4, log.convos[0].lines.size)
    }

    @Test fun nothingSavedUntilYouSaySomething() {
        val onlyNotice = Convo("n", listOf(Line(1, false, "Storm warning", notice = true)))
        assertTrue(ChatLogs.upsert(ChatLog(), onlyNotice).convos.isEmpty())
    }

    @Test fun capsConversations() {
        var log = ChatLog()
        repeat(ChatLogs.MAX_CONVOS + 5) { log = ChatLogs.upsert(log, convo("c$it", it * 10L, "q$it" to "a$it")) }
        assertEquals(ChatLogs.MAX_CONVOS, log.convos.size)
        assertEquals("c${ChatLogs.MAX_CONVOS + 4}", log.convos.first().id)
    }

    @Test fun fromChatDropsPlaceholderAndRetryNotices() {
        val msgs = listOf(Msg(1, true, "…", 1), Msg(2, true, "hi", 2), Msg(3, false, "The PC can't be reached right now.", 3, notice = true, ask = "hi"), Msg(4, false, "Hello", 4))
        assertEquals(listOf("hi", "Hello"), ChatLogs.fromChat("x", msgs).lines.map { it.text })
    }

    @Test fun searchNeedsEveryWordAnyCase() {
        val log = ChatLog(convos = listOf(convo("a", 1000, "Will it RAIN tomorrow?" to "Rain after 3 pm.", "PC temps?" to "CPU at 61°.")))
        val hits = ChatLogs.search(log, "rain tomorrow")
        assertEquals(1, hits.size)
        assertEquals(0, hits[0].line)
        assertEquals(2, ChatLogs.search(log, "rain").size)
        assertTrue(ChatLogs.search(log, "   ").isEmpty())
    }

    @Test fun searchSkipsNoticesAndListsPinsFirst() {
        val c = Convo("a", listOf(Line(1, true, "storm?"), Line(2, false, "No storm today."), Line(3, false, "Storm warning", notice = true)))
        val log = ChatLog(convos = listOf(c), pins = listOf(Pin("k", 2, "a", "storm?", "No storm today.", 9)))
        val hits = ChatLogs.search(log, "storm")
        assertTrue(hits[0].pin != null)
        assertEquals(listOf(1, 0), hits.drop(1).map { it.line })
    }

    @Test fun pinOnceAndUnpin() {
        val p = Pin(ChatLogs.pinKey(5, "x"), 5, "a", "q", "x", 1)
        val log = ChatLogs.pin(ChatLogs.pin(ChatLog(), p), p)
        assertEquals(1, log.pins.size)
        assertTrue(ChatLogs.unpin(log, p.key).pins.isEmpty())
    }

    @Test fun pinKeyFollowsTimeAndText() {
        assertEquals(ChatLogs.pinKey(5, "x"), ChatLogs.pinKey(5, "x"))
        assertTrue(ChatLogs.pinKey(5, "x") != ChatLogs.pinKey(6, "x"))
        assertTrue(ChatLogs.pinKey(5, "x") != ChatLogs.pinKey(5, "y"))
    }

    @Test fun snippetCentersOnTheMatch() {
        val text = "a ".repeat(200) + "the forecast says rain" + " b".repeat(200)
        val s = ChatLogs.snippet(text, "rain", 60)
        assertTrue(s.startsWith("…") && s.endsWith("…") && "rain" in s)
        val m = ChatLogs.marks("Rain and rain", "rain")
        assertEquals(listOf(0..3, 9..12), m)
    }

    @Test fun titleIsTheFirstQuestion() {
        assertEquals("Will it rain?", convo("a", 1, "Will it\n rain?" to "Yes").title)
        assertEquals("Notes from Jarvis", Convo("n", listOf(Line(1, false, "hi", true))).title)
    }

    @Test fun dayLabels() {
        val z = java.util.TimeZone.getTimeZone("UTC")
        val now = 1_765_000_000_000L
        assertEquals("Today", ChatLogs.dayLabel(now - 60_000, now, z))
        assertEquals("Yesterday", ChatLogs.dayLabel(now - 24 * 3_600_000L, now, z))
    }
}
