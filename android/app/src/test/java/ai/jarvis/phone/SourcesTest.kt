package ai.jarvis.phone

import org.json.JSONArray
import org.junit.Assert.assertEquals
import org.junit.Test

class SourcesTest {
    @Test fun keepsOnlyWebAddressesAndShowsTheRealHost() {
        val a = JSONArray("""[
            {"n":2,"title":"Bridge history","site":"history.com","url":"https://www.history.com/gg"},
            {"title":"bad","site":"x","url":"javascript:alert(1)"},
            {"title":"login","site":"bank.com","url":"https://user:pw@evil.example/"},
            {"title":"","site":"lies.com","url":"http://en.wikipedia.org/wiki/GG"},
            {"n":2,"title":"dup","url":"https://www.history.com/gg"}
        ]""")
        assertEquals(listOf(
            Source("Bridge history", "history.com", "https://www.history.com/gg", 2),
            Source("en.wikipedia.org", "en.wikipedia.org", "http://en.wikipedia.org/wiki/GG", null),
        ), Sources.parse(a))
        assertEquals(emptyList<Source>(), Sources.parse(null))
    }

    @Test fun dropsTheReplysOwnSourceListOnlyWhenItIsAList() {
        val reply = "It opened in 1937. [1]\n\nConfidence: high.\n\n**Sources**\n1. [Golden Gate](https://en.wikipedia.org/wiki/GG)\n2. https://www.history.com/gg"
        assertEquals("It opened in 1937. [1]\n\nConfidence: high.", Sources.withoutList(reply))
        assertEquals("A", Sources.withoutList("A\nSources:\n- [1] Wikipedia https://en.wikipedia.org/wiki/GG"))
        val prose = "It opened in 1937.\n\nSources:\nI read three pages and they agree."
        assertEquals(prose, Sources.withoutList(prose))
        assertEquals("Sources are mixed on this.", Sources.withoutList("Sources are mixed on this."))
    }
}
