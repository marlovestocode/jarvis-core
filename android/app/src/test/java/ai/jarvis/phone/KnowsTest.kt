package ai.jarvis.phone

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test

class KnowsTest {
    private val sample = JSONObject("""{
        "items": [
            {"id": 3, "text": "Works night shifts", "tier": "note", "from": "you", "created": 30},
            {"id": 2, "text": "Prefers Fahrenheit", "tier": "profile", "from": "chat", "created": 20},
            {"id": 0, "text": "no id"},
            {"id": 4, "text": "   "},
            {"id": 2, "text": "dup"},
            {"id": 5, "text": "Has a beagle named Rex", "tier": "weird"}
        ],
        "pending": [{"id": 9, "text": "Lives in Ohio", "tier": "note", "from": "chat"}],
        "stats": {"active": 3, "pending": 1, "cap": 300}
    }""")

    @Test fun parsesAndDropsBadRows() {
        val k = Knows.parse(sample)
        assertEquals(listOf(3L, 2L, 5L), k.items.map { it.id })
        assertEquals("note", k.items.last().tier)
        assertEquals(listOf("Prefers Fahrenheit"), k.always.map { it.text })
        assertEquals(listOf(3L, 5L), k.sometimes.map { it.id })
        assertEquals("chat", k.pending.single().from)
        assertEquals(300, k.cap)
        assertEquals(Knows(emptyList(), emptyList(), 0), Knows.parse(JSONObject("{}")))
    }

    @Test fun searchNeedsEveryWord() {
        val k = Knows.parse(sample)
        assertEquals(listOf(5L), k.search("rex BEAGLE").map { it.id })
        assertEquals(emptyList<Long>(), k.search("rex cat").map { it.id })
        assertEquals(3, k.search("  ").size)
    }

    @Test fun localChangesAndSummary() {
        val k = Knows.parse(sample)
        assertEquals(listOf(3L, 5L), k.without(2).items.map { it.id })
        assertEquals(emptyList<Known>(), k.without(9).pending)
        val e = k.edited(3, text = "Works nights", tier = "profile")
        assertEquals(Known(3, "Works nights", "profile", "you", 30), e.items.first())
        assertEquals("3 things · 1 to check", Knows.summary(k))
        assertEquals("Nothing yet", Knows.summary(Knows(emptyList(), emptyList(), 0)))
        assertEquals("1 thing", Knows.summary(Knows(listOf(k.items[0]), emptyList(), 0)))
    }
}
