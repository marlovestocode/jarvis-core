package ai.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ShareTest {
    @Test fun aBareAddressIsALink() {
        val s = Share.fromText("https://www.example.com/story?id=4", null)!!
        assertEquals(Shared.Kind.Link, s.kind)
        assertEquals("https://www.example.com/story?id=4", s.url)
        assertEquals("", s.title)
    }

    @Test fun titleAndAddressIsALinkWithThatTitle() {
        val s = Share.fromText("Storm moves east tonight - https://news.example.com/a/1", null)!!
        assertEquals(Shared.Kind.Link, s.kind)
        assertEquals("https://news.example.com/a/1", s.url)
        assertEquals("Storm moves east tonight", s.title)
    }

    @Test fun theSubjectWinsAsTheTitle() {
        val s = Share.fromText("https://example.com/x.", "Page title")!!
        assertEquals("https://example.com/x", s.url)   // trailing punctuation is not part of the address
        assertEquals("Page title", s.title)
    }

    @Test fun longWritingWithALinkInItIsText() {
        val body = "word ".repeat(60) + "see https://example.com for more"
        assertEquals(Shared.Kind.Text, Share.fromText(body, null)!!.kind)
    }

    @Test fun nothingSharedIsNull() {
        assertNull(Share.fromText("   ", "subject"))
        assertNull(Share.fromText(null, null))
    }

    @Test fun summarizeALinkNamesTheAddress() {
        val s = Share.fromText("https://example.com/a", "A page")!!
        assertEquals("Summarize this page for me (\"A page\"): https://example.com/a", Share.summarize(s))
    }

    @Test fun longTextIsCutToWhatThePcTakes() {
        val s = Share.fromText("x".repeat(5000), null)!!
        val q = Share.summarize(s)
        assertTrue(q.length <= 2000)
        assertTrue(q.startsWith("Summarize this for me:"))
        assertTrue(q.endsWith("…"))
        assertTrue(Share.ask(s, "Is this right?").length <= 2000)
    }

    @Test fun askPutsTheQuestionFirst() {
        val s = Share.fromText("https://example.com/a", null)!!
        assertEquals("Is it open today?\n\nAbout this page: https://example.com/a", Share.ask(s, "  Is it open today? "))
        assertTrue(Share.ask(s, "").startsWith("What is this?"))
    }

    @Test fun savedItemsFitOneListLine() {
        val link = Share.fromText("A title\nhttps://example.com/a", null)!!
        assertEquals("A title — https://example.com/a", Share.item(link))
        val long = Share.fromText("t".repeat(400) + " https://example.com/" + "p".repeat(100), null)!!
        assertTrue(Share.item(long).length <= 200)
        val text = Share.fromText("line one\n\nline   two " + "z".repeat(300), null)!!
        val item = Share.item(text)
        assertTrue(item.length <= 200)
        assertTrue(item.startsWith("line one line two"))
    }
}
