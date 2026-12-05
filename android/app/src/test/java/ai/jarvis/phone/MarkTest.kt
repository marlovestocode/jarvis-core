package ai.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.hypot

class MarkTest {
    // a 16-bit mono WAV like the PC's /api/speak sends (src/core/phone/server.js wavBytes)
    private fun wav(samples: ShortArray, rate: Int = 24000): ByteArray {
        val b = ByteBuffer.allocate(44 + samples.size * 2).order(ByteOrder.LITTLE_ENDIAN)
        b.put("RIFF".toByteArray()).putInt(36 + samples.size * 2).put("WAVE".toByteArray())
        b.put("fmt ".toByteArray()).putInt(16).putShort(1).putShort(1).putInt(rate).putInt(rate * 2).putShort(2).putShort(16)
        b.put("data".toByteArray()).putInt(samples.size * 2)
        samples.forEach { b.putShort(it) }
        return b.array()
    }

    @Test fun envelopeFollowsLoudness() {
        val rate = 24000
        val frame = rate * 40 / 1000
        // 40 ms of silence, 40 ms loud, 40 ms half as loud
        val s = ShortArray(frame * 3) { i -> when (i / frame) { 0 -> 0; 1 -> if (i % 2 == 0) 20000 else -20000; else -> if (i % 2 == 0) 10000 else -10000 }.toShort() }
        val env = envelope(wav(s, rate))
        assertEquals(3, env.size)
        assertEquals(0f, env[0], 0.01f)
        assertEquals(1f, env[1], 0.01f)
        assertEquals(0.5f, env[2], 0.01f)
    }

    @Test fun envelopeOfNonsenseIsEmpty() {
        assertEquals(0, envelope(ByteArray(10)).size)
        assertEquals(0, envelope("not a wav file at all, just some text bytes here".toByteArray()).size)
    }

    @Test fun markHasAJInsideTheField() {
        val g = buildMarkGeo()
        assertTrue("J dots", g.jX.size in 12..60)
        assertTrue("field dots", g.fieldX.size > g.jX.size * 2)
        for (i in g.jX.indices) assertTrue(hypot(g.jX[i] - 100f, g.jY[i] - 100f) <= MARK_FIELD)
        // the J runs from its top (along = 0) to the end of its hook (along = 1)
        assertTrue(g.jAlong.min() < 0.1f && g.jAlong.max() > 0.9f)
        assertTrue(g.spike.all { it > 0f && MARK_RING + it < 96f })
    }
}
