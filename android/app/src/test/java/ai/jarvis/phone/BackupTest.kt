package ai.jarvis.phone

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class BackupTest {
    private val rounds = 10_000   // the real count is slow on purpose; the tests only need the round trip

    private val phone = mapOf(
        "jarvis" to mapOf("hue" to 256f, "disc" to false, "dim" to "Sunset", "comfortShift" to -3, "haptics" to false,
            // never in a backup: pairing, the PC address, caches
            "device" to "dev-123", "host" to "pc.local", "weather" to "{}", "history" to true),
        "jarvis.places" to mapOf("places" to """[{"id":"a"},{"id":"b"}]""", "at" to "a"),
        "jarvis.reminders" to mapOf("list" to """[{"id":1,"text":"call mom","on":"home","at":1}]""", "homeLat" to "41.8", "homeLon" to "-87.6", "atHome" to true),
        "jarvis.nudges" to mapOf("on" to true, "samples" to "[]"),
    )
    private fun read(k: BackupFile.Key) = phone[k.file]?.get(k.key)

    @Test fun keepsOnlyTheAllowlist() {
        val inside = BackupFile.collect(::read, 5L)
        val text = inside.toString()
        listOf("dev-123", "pc.local", "\"weather\"", "\"history\"", "\"at\":\"a\"", "atHome", "samples").forEach { assertFalse(it, text.contains(it)) }
        val keys = BackupFile.values(inside).map { it.first.key }.toSet()
        assertEquals(setOf("hue", "disc", "dim", "comfortShift", "haptics", "places", "list", "homeLat", "homeLon", "on"), keys)
    }

    @Test fun roundTripsThroughThePassphrase() {
        val sealed = BackupFile.seal(BackupFile.collect(::read, 5L), "correct horse".toCharArray(), rounds)
        assertFalse(sealed.contains("call mom"))   // the inside is not readable without the passphrase
        val back = BackupFile.values(BackupFile.open(sealed, "correct horse".toCharArray())).associate { it.first.key to it.second }
        assertEquals(256f, back["hue"])
        assertEquals(-3, back["comfortShift"])
        assertEquals(false, back["haptics"])
        assertEquals("Sunset", back["dim"])
        assertEquals("41.8", back["homeLat"])
    }

    @Test fun summaryCountsWhatItHolds() {
        val s = BackupFile.summary(BackupFile.collect(::read, 5L))
        assertEquals(6, s.settings); assertEquals(2, s.places); assertEquals(1, s.reminders); assertTrue(s.home)
        assertEquals("6 settings, 2 places, 1 reminder and home", s.words())
        assertEquals("nothing yet", BackupFile.Summary(0, 0, 0, false, 0).words())
    }

    @Test fun wrongPassphraseSaysSo() {
        val sealed = BackupFile.seal(BackupFile.collect(::read, 5L), "right one".toCharArray(), rounds)
        try { BackupFile.open(sealed, "wrong one".toCharArray()); fail() } catch (e: BackupFile.Problem.WrongPass) { }
    }

    @Test fun otherFilesAreNotBackups() {
        listOf("", "hello", "{}", """{"app":"jarvis-backup","v":1,"kdf":"PBKDF2WithHmacSHA256","rounds":10000,"salt":"!!","iv":"x","data":"y"}""").forEach {
            try { BackupFile.open(it, "pass12".toCharArray()); fail(it) } catch (e: BackupFile.Problem.NotBackup) { }
        }
        try { BackupFile.open("""{"app":"jarvis-backup","v":99}""", "pass12".toCharArray()); fail() } catch (e: BackupFile.Problem.Newer) { }
    }

    @Test fun dropsWrongTypesAndUnknownKeys() {
        val inside = JSONObject().put("v", 1).put("prefs", JSONObject()
            .put("jarvis", JSONObject().put("hue", "blue").put("disc", true).put("device", "x"))
            .put("jarvis.other", JSONObject().put("on", true)))
        assertEquals(listOf("disc"), BackupFile.values(inside).map { it.first.key })
    }
}
