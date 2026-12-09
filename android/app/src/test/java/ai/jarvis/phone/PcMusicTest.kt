package ai.jarvis.phone

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PcMusicTest {
    private val raw = JSONObject("""
        {"ok":true,"source":"ytmusic","app":"YouTube Music","playing":true,
         "track":{"id":"abcDEF12345","title":"Song One","artist":"Band","album":"Record","art":"https://i.ytimg.com/vi/abcDEF12345/hqdefault.jpg","duration":200},
         "position":42.5,"at":1,"volume":0.4,"muted":false,"like":"INDIFFERENT","repeat":"none",
         "next":[{"title":"Song Two","artist":"Band"},{"title":"","artist":"x"}],
         "can":{"seek":true,"like":true,"repeat":true,"shuffle":true},"sig":"s@1"}
    """.trimIndent())

    @Test fun parsesWhatThePcSays() {
        val n = PcMusic.parse(raw, 10_000)
        assertEquals("Song One", n.track?.title)
        assertEquals(200.0, n.track?.duration!!, 0.0)
        assertTrue(n.playing)
        assertEquals(listOf("Song Two"), n.next.map { it.title })
        assertTrue(n.canSeek && n.canLike)
        assertFalse(n.liked)
        assertEquals("YouTube Music", n.from)
    }

    @Test fun artOnlyFromAllowedHosts() {
        assertTrue(PcMusic.artOk("https://lh3.googleusercontent.com/abc=w544-h544"))
        assertFalse(PcMusic.artOk("https://evil.example/i.ytimg.com/x.jpg"))
        assertFalse(PcMusic.artOk("http://i.ytimg.com/vi/x/hqdefault.jpg"))
        val bad = PcMusic.parse(JSONObject(raw.toString()).also { it.getJSONObject("track").put("art", "https://evil.example/x.jpg") }, 0)
        assertNull(bad.track?.art)
    }

    @Test fun nothingPlayingIsNeverPlaying() {
        val n = PcMusic.parse(JSONObject("""{"ok":true,"playing":true,"track":null,"volume":0.5,"next":[],"can":{},"sig":"none"}"""), 0)
        assertNull(n.track)
        assertFalse(n.playing)
        assertEquals(0.5, n.volume!!, 0.0)
    }

    @Test fun positionRunsOnWhilePlayingAndStopsAtTheEnd() {
        val n = PcMusic.parse(raw, 10_000)
        assertEquals(42.5, n.positionAt(10_000)!!, 0.001)
        assertEquals(52.5, n.positionAt(20_000)!!, 0.001)
        assertEquals(200.0, n.positionAt(10_000_000)!!, 0.001)
        val paused = n.copy(playing = false)
        assertEquals(42.5, paused.positionAt(20_000)!!, 0.001)
    }

    @Test fun theLineBeingSung() {
        val lines = listOf(PcMusic.Line(1000, "a"), PcMusic.Line(3000, "b"), PcMusic.Line(7000, "c"))
        assertEquals(-1, PcMusic.lineAt(lines, 500))
        assertEquals(0, PcMusic.lineAt(lines, 1000))
        assertEquals(1, PcMusic.lineAt(lines, 6999))
        assertEquals(2, PcMusic.lineAt(lines, 99_000))
        assertEquals(-1, PcMusic.lineAt(emptyList(), 5))
    }

    @Test fun lyricsParse() {
        val l = PcMusic.parseLyrics(JSONObject("""{"ok":true,"id":"x","lines":[{"t":3000,"text":"b"},{"t":1000,"text":"a"}],"plain":""}"""))
        assertEquals(listOf("a", "b"), l.lines.map { it.text })
        val none = PcMusic.parseLyrics(JSONObject("""{"ok":false,"reason":"not-found"}"""))
        assertFalse(none.ok); assertEquals("not-found", none.reason)
    }

    @Test fun clockRepeatAndVolumeSteps() {
        assertEquals("3:07", PcMusic.clock(187.4))
        assertEquals("1:02:03", PcMusic.clock(3723.0))
        assertEquals("–:––", PcMusic.clock(null))
        assertEquals("list", PcMusic.nextRepeat("none"))
        assertEquals("track", PcMusic.nextRepeat("list"))
        assertEquals("none", PcMusic.nextRepeat("track"))
        assertEquals(100, PcMusic.stepVolume(98, 1))
        assertEquals(0, PcMusic.stepVolume(3, -1))
        assertEquals(45, PcMusic.stepVolume(40, 7))
    }

    @Test fun aControlShowsBeforeThePcAnswers() {
        val n = PcMusic.parse(raw, 10_000)
        val paused = PcMusic.optimistic(n, "toggle", null, 12_000)
        assertFalse(paused.playing)
        assertEquals(44.5, paused.position!!, 0.001)
        assertTrue(PcMusic.optimistic(paused, "play", null, 13_000).playing)
        assertEquals(90.0, PcMusic.optimistic(n, "seek", 90.0, 12_000).position!!, 0.0)
        assertEquals(1.0, PcMusic.optimistic(n, "volume", 3, 12_000).volume!!, 0.0)
        assertEquals("LIKE", PcMusic.optimistic(n, "like", "LIKE").like)
        // nothing playing: play changes nothing it can't
        val empty = n.copy(track = null, playing = false)
        assertFalse(PcMusic.optimistic(empty, "play", null).playing)
    }
}
