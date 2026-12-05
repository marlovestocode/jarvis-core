package ai.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class SpeechChunksTest {
    @Test fun firstSentenceGoesAlone() {
        val r = speechChunks("It will rain today. Bring a coat. Tomorrow is dry and warmer.")
        assertEquals("It will rain today.", r[0])
        assertEquals("Bring a coat. Tomorrow is dry and warmer.", r[1])
    }

    @Test fun longFirstSentenceIsCutAtAComma() {
        val s = "The forecast for the week shows a mix of conditions, with " + "light rain on Saturday and a slight chance on Wednesday, ".repeat(3) + "then dry."
        val r = speechChunks(s)
        assertTrue(r[0].length <= 160)
        assertEquals(s, r.joinToString(" "))
    }

    @Test fun groupsStayShortAndKeepEverything() {
        val text = (1..20).joinToString(" ") { "Sentence number $it is here." }
        val r = speechChunks(text)
        assertTrue(r.drop(1).all { it.length <= 220 })
        assertEquals(text, r.joinToString(" "))
    }

    @Test fun emptyAndLines() {
        assertEquals(emptyList<String>(), speechChunks("  "))
        assertEquals(listOf("One", "Two"), speechChunks("One\n\nTwo"))
    }
}
