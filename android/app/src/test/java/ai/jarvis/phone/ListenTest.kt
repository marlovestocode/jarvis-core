package ai.jarvis.phone

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ListenTest {
    private fun hex(s: String) = ByteArray(s.length / 2) { s.substring(it * 2, it * 2 + 2).toInt(16).toByte() }

    // a block cut to 16 frames, encoded by the PC (listen.js) mid-stream, and what listen.js decodes it to
    @Test fun decodesTheSameAsThePc() {
        val b = hex("502330002202380049292b1d8cabbddbccbbbbac9b8b1c3a")
        val out = ShortArray(32)
        assertEquals(32, Listen.decodeBlock(b, b.size, out))
        val want = intArrayOf(8769, 2292, 8523, 3465, 8001, 4531, 7253, 5113, 6358, 4937, 5517, 4136, 4313, 3117, 3192, 1660, 1881, -86, 648, -1728, -473, -3220, -1784, -4190, -3017, -4718, -4138, -4878, -5449, -4442, -6330, -3515)
        assertArrayEquals(want.map { it.toShort() }.toShortArray(), out)
    }

    @Test fun readsTheHead() {
        val h = ByteArray(16).also { "JVA1".toByteArray().copyInto(it); it[4] = 1; it[5] = 2; it[8] = 0x80.toByte(); it[9] = 0xBB.toByte(); it[12] = 0; it[13] = 4 }
        assertEquals(Triple(1, 48000, 1024), Listen.head(h))
        assertNull(Listen.head(ByteArray(16)))
        assertNull(Listen.head(h.copyOf().also { it[5] = 6 }))
        val o = h.copyOf().also { it[4] = 2; it[12] = 0xC0.toByte(); it[13] = 3 }   // Opus, 960 frames a packet
        assertEquals(Triple(2, 48000, 960), Listen.head(o))
        assertNull(Listen.head(o.copyOf().also { it[8] = 0x44; it[9] = 0xAC.toByte() }))   // Opus only at 48 kHz
    }

    @Test fun opusHeadIsRfc7845() {
        val h = Listen.opusHead()
        assertEquals(19, h.size)
        assertEquals("OpusHead", String(h, 0, 8, Charsets.ISO_8859_1))
        assertEquals(1, h[8].toInt()); assertEquals(2, h[9].toInt())
        assertEquals(312, (h[10].toInt() and 0xFF) or ((h[11].toInt() and 0xFF) shl 8))
        assertEquals(48000, (h[12].toInt() and 0xFF) or ((h[13].toInt() and 0xFF) shl 8) or ((h[14].toInt() and 0xFF) shl 16))
    }

    @Test fun qualityAndBackoff() {
        assertEquals("opus", Listen.wire(Listen.Quality.Auto, metered = true))
        assertEquals("high", Listen.wire(Listen.Quality.Auto, metered = false))
        assertEquals("opus", Listen.wire(Listen.Quality.Saver, metered = false))
        assertEquals(3000, Listen.reserveMs(metered = true)); assertEquals(400, Listen.reserveMs(metered = false))
        assertEquals(listOf(1000L, 2000L, 4000L, 8000L, 15000L, 15000L), (1..6).map { Listen.backoff(it) })
    }
}
