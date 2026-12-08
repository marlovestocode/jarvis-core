package ai.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ErrorLogTest {
    private fun e(t: Long, kind: String = "error", where: String = "State.kt:10", type: String = "org.json.JSONException", sent: Boolean = false) =
        ErrEntry(t, kind, where, type, "msg", "at a.B.c(B.kt:1)\nat a.B.d(B.kt:2)", "main", sent = sent)

    @Test fun scrubTakesOutSecretsAndPersonalText() {
        val raw = "Authorization: Bearer abcDEF123456789012345678 token=s3cr3t key: k1 at https://pc-name.tail1234.ts.net/api/chat?x=1 " +
            "from mom@example.com 100.101.102.103 fd7a:115c:a1e0::1:2:3 lat 41.88321 call 312-555-0199 said \"buy milk and eggs\" pc-name.tail1234.ts.net"
        val out = Scrub.clean(raw, 1000)
        for (leak in listOf("abcDEF", "s3cr3t", "k1 ", "tail1234", "mom@", "100.101", "fd7a", "41.88321", "555-0199", "milk", "pc-name"))
            assertFalse("leaked $leak in $out", out.contains(leak))
        assertTrue(out.contains("Bearer [hidden]"))
        assertTrue(out.contains("\"…\""))
    }

    @Test fun scrubKeepsWhatHelpsFixIt() {
        val stack = "at ai.jarvis.phone.AppState\$refresh\$1.invokeSuspend(State.kt:433)\n" +
            "Caused by: android.security.keystore.KeyPermanentlyInvalidatedException: Key permanently invalidated"
        assertEquals(stack, Scrub.clean(stack, 1000))
        assertEquals("Error 500 at 12:30", Scrub.clean("Error 500 at 12:30"))
    }

    @Test fun scrubCapsLength() {
        val out = Scrub.clean("x".repeat(500), 50)
        assertEquals(50, out.length)
        assertTrue(out.endsWith("…"))
    }

    @Test fun stackListsFramesAndCauses() {
        val err = RuntimeException("outer", IllegalStateException("inner token=abc"))
        val s = Stack.of(err, 3)
        assertTrue(s.startsWith("at "))
        assertTrue(s.contains("Caused by: java.lang.IllegalStateException: inner token=[hidden]"))
        assertTrue(s.lines().count { it.startsWith("at ") } <= 3 + 1)
        assertTrue(Stack.where(err).startsWith("ErrorLogTest.kt:"))
    }

    @Test fun anrTraceKeepsOnlyTheMainThread() {
        val trace = """
            ----- pid 123 -----
            "Signal Catcher" daemon prio=10
              at x.Y.z(Y.java:1)

            "main" prio=5 tid=1 Blocked
              | group="main"
              at ai.jarvis.phone.Radar.draw(Radar.kt:88)
              - waiting to lock <0x0abc>
              at android.os.Looper.loop(Looper.java:300)

            "other" prio=5
              at q.R.s(R.java:9)
        """.trimIndent()
        assertEquals("at ai.jarvis.phone.Radar.draw(Radar.kt:88)\nat android.os.Looper.loop(Looper.java:300)", Stack.anrMain(trace))
        assertEquals("", Stack.anrMain("no threads here"))
    }

    @Test fun sameProblemCountsUpInsteadOfRepeating() {
        var l = ErrList.add(emptyList(), e(1_000))
        l = ErrList.add(l, e(2_000))
        assertEquals(1, l.size)
        assertEquals(2, l[0].count)
        assertEquals(2_000, l[0].t)
        // outside ten minutes, or a different place: its own line
        l = ErrList.add(l, e(2_000 + ErrList.SAME_WINDOW_MS + 1))
        l = ErrList.add(l, e(3_000_000, where = "Chat.kt:5"))
        assertEquals(3, l.size)
    }

    @Test fun sentLinesStartFresh() {
        var l = ErrList.markSent(ErrList.add(emptyList(), e(1_000)), 1_000)
        l = ErrList.add(l, e(2_000))
        assertEquals(2, l.size)
        assertTrue(l[0].sent)
        assertFalse(l[1].sent)
    }

    @Test fun keepsTheNewestSixty() {
        var l = emptyList<ErrEntry>()
        for (i in 0 until 100) l = ErrList.add(l, e(i * 1_000_000L, where = "F.kt:$i"))
        assertEquals(ErrList.MAX, l.size)
        assertEquals("F.kt:99", l.last().where)
    }

    @Test fun payloadHasOnlyUnsentLinesAndNoIdentity() {
        val l = listOf(e(1, sent = true), e(2, where = "Chat.kt:9"))
        val j = ErrList.payload(l, "1.0", 36, "SM-S938U")
        assertEquals(1, j.getJSONArray("entries").length())
        assertEquals("Chat.kt:9", j.getJSONArray("entries").getJSONObject(0).getString("where"))
        assertEquals(setOf("app", "entries"), j.keys().asSequence().toSet())
        assertEquals(setOf("version", "sdk", "model"), j.getJSONObject("app").keys().asSequence().toSet())
    }

    @Test fun entryRoundTrips() {
        val a = e(5).copy(count = 3, sent = true)
        assertEquals(a, ErrEntry.of(org.json.JSONObject(a.line())))
    }

    @Test fun onlyRealProblemsAreWorthALine() {
        assertFalse(ErrList.worth(java.net.SocketTimeoutException()))
        assertFalse(ErrList.worth(ApiError(502, "x")))
        assertFalse(ErrList.worth(ApiError(401, "locked")))
        assertFalse(ErrList.worth(ApiError(404, "not found")))
        assertFalse(ErrList.worth(ApiError(0, "Enter the PC's Tailscale name")))
        assertFalse(ErrList.worth(kotlinx.coroutines.CancellationException()))
        assertTrue(ErrList.worth(ApiError(500, "server error", "/api/chat")))
        assertTrue(ErrList.worth(ApiError(400, "bad", "/api/list/add")))
        assertTrue(ErrList.worth(org.json.JSONException("bad")))
        assertEquals("/api/chat → 500", ErrList.whereOf(ApiError(500, "x", "/api/chat")))
    }
}
