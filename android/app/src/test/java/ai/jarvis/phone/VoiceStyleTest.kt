package ai.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.util.Locale

class VoiceStyleTest {
    @Test fun answerLengthOnlySendsShortOrDetailed() {
        assertEquals("short", AnswerLength.of("short").wire)
        assertEquals("detailed", AnswerLength.of("detailed").wire)
        assertNull(AnswerLength.of("normal").wire)
        assertEquals(AnswerLength.Normal, AnswerLength.of(null))
        assertEquals(AnswerLength.Normal, AnswerLength.of("essay"))
    }

    @Test fun voiceSourceDefaultsToJarvis() {
        assertEquals(VoiceSource.Jarvis, VoiceSource.of(null))
        assertEquals(VoiceSource.Phone, VoiceSource.of("phone"))
    }

    @Test fun speedSnapsToTheSliderStopsAndReadsPlainly() {
        assertEquals(1f, SpeechRate.snap(1.03f))
        assertEquals(1.4f, SpeechRate.snap(3f))
        assertEquals(0.8f, SpeechRate.snap(0f))
        assertEquals("Normal", SpeechRate.label(1f))
        assertEquals("1.25×", SpeechRate.label(1.25f))
        assertEquals("0.8×", SpeechRate.label(0.8f))
        // every stop is inside what the PC accepts
        SpeechRate.STEPS.forEach { assert(it in 0.7f..1.6f) }
    }

    @Test fun phoneVoicesAreEnglishInstalledAmericanFirstAndNamedByAccent() {
        val us = Locale("en", "US"); val gb = Locale("en", "GB")
        val raw = listOf(
            PhoneVoiceRaw("en-gb-x-rjs-local", gb, 400, network = false, installed = true),
            PhoneVoiceRaw("en-us-x-net", us, 500, network = true, installed = true),
            PhoneVoiceRaw("en-us-x-iol-local", us, 300, network = false, installed = true),
            PhoneVoiceRaw("en-us-x-tpd-local", us, 400, network = false, installed = true),
            PhoneVoiceRaw("en-us-x-missing", us, 500, network = false, installed = false),
            PhoneVoiceRaw("fr-fr-x-local", Locale("fr", "FR"), 500, network = false, installed = true),
        )
        val got = phoneVoiceOptions(raw)
        assertEquals(listOf("en-us-x-tpd-local", "en-us-x-iol-local", "en-us-x-net", "en-gb-x-rjs-local"), got.map { it.name })
        assertEquals(listOf("American 1", "American 2", "American 3 · online", "British 1"), got.map { it.label })
    }
}
