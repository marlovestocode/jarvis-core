package ai.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LookLabelsTest {
    @Test fun labelsLineIsReadAndCut() {
        val r = LookLabels.parse("The breaker on the left is tripped. Flip it fully off, then on.\nLABELS: tripped breaker @ 42,61; main switch @ 70,20")
        assertEquals("The breaker on the left is tripped. Flip it fully off, then on.", r.text)
        assertEquals(2, r.labels.size)
        assertEquals(LookLabel("tripped breaker", 0.42f, 0.61f), r.labels[0])
        assertEquals(LookLabel("main switch", 0.70f, 0.20f), r.labels[1])
    }

    @Test fun noLineMeansNoLabels() {
        val r = LookLabels.parse("  It's a Phillips screwdriver.  ")
        assertEquals("It's a Phillips screwdriver.", r.text)
        assertTrue(r.labels.isEmpty())
    }

    @Test fun parenthesesBoldAndPercentSignsAreRead() {
        val r = LookLabels.parse("Here.\n**Labels:** crack (55%, 30%); \"drain\" [10, 90]")
        assertEquals("Here.", r.text)
        assertEquals(listOf(LookLabel("crack", 0.55f, 0.30f), LookLabel("drain", 0.10f, 0.90f)), r.labels)
    }

    @Test fun fractionsAreReadAsFractions() {
        val r = LookLabels.parse("Ok\nLABELS: valve @ 0.25, 0.5")
        assertEquals(LookLabel("valve", 0.25f, 0.5f), r.labels.single())
    }

    @Test fun outOfRangeIsClampedAndExtraLabelsDropped() {
        val r = LookLabels.parse("x\nLABELS: a @ 120,-5; b @ 1,2; c @ 3,4; d @ 5,6; e @ 7,8")
        assertEquals(4, r.labels.size)
        assertEquals(LookLabel("a", 1f, 0f), r.labels[0])
    }

    @Test fun unreadableItemsAreSkipped() {
        val r = LookLabels.parse("Look closer.\nLABELS: the left one; knob @ 20,40")
        assertEquals(listOf(LookLabel("knob", 0.2f, 0.4f)), r.labels)
    }

    @Test fun onlyLabelsStillGivesWords() {
        val r = LookLabels.parse("LABELS: fuse @ 50,50")
        assertEquals("fuse", r.text)
    }

    @Test fun promptStaysUnderTheLimit() {
        val p = LookLabels.prompt("what's wrong with this?".repeat(40), "q".repeat(300), "a".repeat(300))
        assertTrue(p.length <= LookLabels.MAX_TEXT)
        assertTrue(p.contains("LABELS:"))
        val short = LookLabels.prompt("how do I fix it", "what's this", "A tripped breaker.")
        assertTrue(short.contains("A tripped breaker.") && short.endsWith("Now: how do I fix it"))
        assertTrue(short.length <= LookLabels.MAX_TEXT)
    }

    @Test fun blankQuestionAsksWhatItIs() {
        assertTrue(LookLabels.prompt("  ").endsWith("Now: What is this?"))
        assertFalse(LookLabels.prompt("hi").contains("Before"))
    }
}
