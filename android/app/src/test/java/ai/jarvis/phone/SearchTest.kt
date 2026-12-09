package ai.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SearchTest {
    @Test fun settingsMatchByTitleOrWords() {
        assertEquals("True black", Finder.spots(Finder.SETTINGS, "true black", false).first().title)
        assertEquals("settings:APR-02", Finder.spots(Finder.SETTINGS, "amoled", false).first().place)
        assertEquals("Haptics", Finder.spots(Finder.SETTINGS, "vibration", false).first().title)
        assertTrue(Finder.spots(Finder.SETTINGS, "zzzz", false).isEmpty())
        assertTrue(Finder.spots(Finder.SETTINGS, "   ", false).isEmpty())
    }

    @Test fun titleStartRanksFirst() {
        // "dim" is in Night dim's title and nowhere near the top of others
        assertEquals("Night dim", Finder.spots(Finder.SETTINGS, "dim", false).first().title)
        // a title that starts with the query beats one that only has it in its words
        assertEquals("Quiet hours", Finder.spots(Finder.SETTINGS, "quiet h", false).first().title)
    }

    @Test fun everyWordMustMatch() {
        assertEquals(listOf("Flip to mute"), Finder.spots(Finder.SETTINGS, "flip mute", false).map { it.title })
        assertTrue(Finder.spots(Finder.SETTINGS, "flip haptics", false).isEmpty())
    }

    @Test fun familyPhoneHidesOwnerOnly() {
        assertTrue(Finder.spots(Finder.SCREENS, "memory", true).none { it.place == "knows" })
        assertTrue(Finder.spots(Finder.SCREENS, "memory", false).any { it.place == "knows" })
        assertTrue(Finder.spots(Finder.SCREENS, "pc", true).none { it.place == "pc" })
        assertTrue(Finder.spots(Finder.SETTINGS, "start trips", true).isEmpty())
    }

    @Test fun everySettingPointsAtAPanel() {
        Finder.SETTINGS.forEach { assertTrue(it.place, it.place.startsWith("settings:") && SettingsMap.groupOf(it.place.substringAfter(':')) != null) }
    }

    @Test fun remindersMatchTextAndTrigger() {
        val list = listOf(
            Reminders.Reminder(1, "take the bins out", Reminders.On.Home, 0),
            Reminders.Reminder(2, "", Reminders.On.Dry, 0),
        )
        assertEquals(listOf(1L), Finder.reminders(list, "bins").map { it.id })
        assertEquals(listOf(1L), Finder.reminders(list, "bins home").map { it.id })
        assertEquals(listOf(2L), Finder.reminders(list, "rain stops").map { it.id })
        assertTrue(Finder.reminders(list, "").isEmpty())
    }

    @Test fun memoryNeedsItOpenAndAQuery() {
        val k = Knows(listOf(Known(1, "Has a beagle named Rex", "note", "you", 0), Known(2, "Works nights", "profile", "you", 0)), emptyList(), 300)
        assertTrue(Finder.memory(null, "rex").isEmpty())
        assertTrue(Finder.memory(k, " ").isEmpty())   // Knows.search returns everything for a blank query; search doesn't
        assertEquals(listOf(1L), Finder.memory(k, "REX beagle").map { it.id })
    }

    @Test fun chatPlaces() {
        val c = Convo("abc", listOf(Line(10, true, "what's the weather"), Line(11, false, "Sunny and 70")))
        val pin = Pin("k", 11, "abc", "what's the weather", "Sunny and 70", 12)
        val gone = Pin("k2", 5, "zzz", "q", "a", 6)
        val log = ChatLog(convos = listOf(c), pins = listOf(pin, gone))
        assertEquals("history:abc:1", Finder.chatPlace(Hit(c, 1, null, "Sunny and 70", 11), log))
        assertEquals("history:abc:1", Finder.chatPlace(Hit(null, -1, pin, "Sunny and 70", 11), log))
        assertNull(Finder.chatPlace(Hit(null, -1, gone, "a", 5), log))
        val (where, arg) = WidgetNav.split("history:abc:1")
        assertEquals("history", where)
        assertEquals("abc", arg.substringBeforeLast(':', arg))
        assertEquals("1", arg.substringAfterLast(':', ""))
    }

    @Test fun recentKeepsSixNewestWithoutRepeats() {
        var r = emptyList<String>()
        listOf("rain", "a", "Rex", "bins", "pc", "glow", "night", "RAIN").forEach { r = Finder.recent(r, it) }
        assertEquals(listOf("RAIN", "night", "glow", "pc", "bins", "Rex"), r)
    }
}
