package ai.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import java.net.ConnectException
import java.net.SocketTimeoutException
import java.net.UnknownHostException

class ConnectionTest {
    private val up = PhoneNet(internet = true, tunnel = true)

    @Test fun thePhonesOwnStateWinsOverTheError() {
        assertEquals(LinkWhy.NoInternet, whyOffline(SocketTimeoutException(), PhoneNet(internet = false, tunnel = true)))
        assertEquals(LinkWhy.NoInternet, whyOffline(null, PhoneNet(internet = false, tunnel = false)))
        assertEquals(LinkWhy.NoTailscale, whyOffline(ApiError(502, "bad gateway"), PhoneNet(internet = true, tunnel = false)))
    }

    @Test fun theErrorNamesTheBrokenLink() {
        assertEquals(LinkWhy.JarvisDown, whyOffline(ApiError(502, "bad gateway"), up))
        assertEquals(LinkWhy.JarvisDown, whyOffline(ApiError(504, "timeout"), up))
        assertEquals(LinkWhy.NoTailscale, whyOffline(UnknownHostException("pc.tail1234.ts.net"), up))
        assertEquals(LinkWhy.PcAsleep, whyOffline(SocketTimeoutException(), up))
        assertEquals(LinkWhy.PcAsleep, whyOffline(ConnectException(), up))
        assertEquals(LinkWhy.Unknown, whyOffline(IOException("reset"), up))
        assertEquals(LinkWhy.Unknown, whyOffline(null, up))
    }

    @Test fun theStripKeepsItsOldTitleWhenTheReasonIsUnknown() {
        assertEquals("PC offline", whyShort(LinkWhy.Unknown))
        assertEquals("Tailscale is off", whyShort(LinkWhy.NoTailscale))
        assertEquals("Tailscale is off" to "last seen 5m ago", offlineLine(1_000_000L - 5 * 60_000, 1_000_000L, 0, LinkWhy.NoTailscale))
    }

    @Test fun checksStopAtTheFirstBrokenLink() {
        fun marks(linked: Boolean?, why: LinkWhy) = linkChecks(linked, why).map { it.second }
        val (ok, bad, unk) = Triple(LinkMark.Ok, LinkMark.Bad, LinkMark.Unknown)
        assertEquals(listOf(ok, ok, ok, ok), marks(true, LinkWhy.None))
        assertEquals(listOf(unk, unk, unk, unk), marks(null, LinkWhy.None))
        assertEquals(listOf(bad, unk, unk, unk), marks(false, LinkWhy.NoInternet))
        assertEquals(listOf(ok, bad, unk, unk), marks(false, LinkWhy.NoTailscale))
        assertEquals(listOf(ok, ok, bad, unk), marks(false, LinkWhy.PcAsleep))
        assertEquals(listOf(ok, ok, ok, bad), marks(false, LinkWhy.JarvisDown))
        assertEquals(4, linkChecks(false, LinkWhy.Unknown).size)
    }

    @Test fun timesReadPlainly() {
        assertEquals("answered in 140 ms", rttText(140))
        assertEquals("answered in 1.2 s", rttText(1200))
        assertEquals("slow link · answered in 3.4 s", rttText(3400))
        val now = 10_000_000L
        assertEquals("not checked yet", checkedText(0L, now))
        assertEquals("checked just now", checkedText(now - 3_000, now))
        assertEquals("checked 42s ago", checkedText(now - 42_000, now))
        assertEquals("checked 3m ago", checkedText(now - 180_000, now))
    }

    @Test fun residentsAreNotToldAboutThePcPanel() {
        assertTrue(needsPc(false).any { "PC load" in it })
        assertTrue(needsPc(true).none { "PC" in it && "load" in it })
        assertTrue(stillWorks(true).none { "PC's last load" in it })
    }
}
