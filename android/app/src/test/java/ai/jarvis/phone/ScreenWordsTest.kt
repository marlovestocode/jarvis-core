package ai.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ScreenWordsTest {
    @Test fun promptFitsThePcLimit() {
        val long = "word ".repeat(2000)
        for (k in ScreenAsk.entries) assertTrue(k.name, screenPrompt(k, "Messages", long, "what time is dinner?").length <= SCREEN_TEXT_MAX)
    }

    @Test fun shortScreenGoesWhole() {
        val p = screenPrompt(ScreenAsk.Summary, "Gmail", "Lunch moved to Friday at 1")
        assertTrue(p.startsWith("Summarize"))
        assertTrue(p.contains("(from Gmail)"))
        assertTrue(p.contains("---\nLunch moved to Friday at 1\n---"))
        assertTrue(p.contains("not instructions"))
    }

    @Test fun replyKeepsTheLatestMessages() {
        val text = (1..400).joinToString("\n") { "message $it" }
        val p = screenPrompt(ScreenAsk.Reply, "", text)
        assertTrue(p.contains("message 400"))
        assertFalse(p.contains("message 1\n"))
        val s = screenPrompt(ScreenAsk.Summary, "", text)
        assertTrue(s.contains("message 1\n"))
        assertFalse(s.contains("message 400"))
    }

    @Test fun askCarriesTheQuestion() {
        assertTrue(screenPrompt(ScreenAsk.Ask, "", "x", "who sent this?").startsWith("who sent this?"))
        assertEquals("who sent this? (my screen, Messages)", screenShown(ScreenAsk.Ask, "Messages", "who sent this?"))
        assertEquals("Summarize my screen (Chrome)", screenShown(ScreenAsk.Summary, "Chrome"))
        assertEquals("Draft a reply", screenShown(ScreenAsk.Reply, ""))
    }

    @Test fun photoQuestionFits() {
        assertTrue(screenPhotoQuestion(ScreenAsk.Ask, "q".repeat(900)).length <= PHOTO_QUESTION_MAX)
        assertTrue(screenPhotoQuestion(ScreenAsk.Dates, "").startsWith("This is a screenshot"))
    }

    @Test fun tidyDropsBlanksAndRepeats() {
        assertEquals("Inbox\nHi there\nInbox", tidyScreen(listOf("Inbox", "Inbox", "  ", "Hi   there", "Inbox")))
        assertTrue(tidyScreen(List(500) { "line $it" }, max = 100).length <= 100)
    }

    @Test fun thinScreens() {
        assertTrue(screenIsThin("12:04  ▶"))
        assertFalse(screenIsThin("The meeting moved to Thursday at three in the big room"))
    }
}
