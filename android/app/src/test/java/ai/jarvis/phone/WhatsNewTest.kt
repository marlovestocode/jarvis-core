package ai.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class WhatsNewTest {
    private val latest = WhatsNew.PAGES.filter { it.since == WhatsNew.RELEASE }

    @Test fun freshInstallSeesNothing() = assertTrue(WhatsNew.pending(seen = null, fresh = true, resident = false).isEmpty())

    @Test fun updateFromBeforeTheTourSeesTheLatest() = assertEquals(latest.take(WhatsNew.MAX), WhatsNew.pending(seen = null, fresh = false, resident = false))

    @Test fun seenOnceStaysQuiet() = assertTrue(WhatsNew.pending(seen = WhatsNew.RELEASE, fresh = false, resident = false).isEmpty())

    @Test fun familyPhoneSkipsOwnerCards() = assertTrue(WhatsNew.pending(seen = null, fresh = false, resident = true).none { it.ownerOnly })

    @Test fun replayShowsTheLatestEvenWhenSeen() = assertEquals(latest.take(WhatsNew.MAX), WhatsNew.pending(seen = WhatsNew.RELEASE, fresh = true, resident = false, replay = true))

    @Test fun tourStaysShort() = assertTrue(WhatsNew.pending(seen = 0, fresh = false, resident = false).size <= WhatsNew.MAX)

    @Test fun releaseHasPages() = assertTrue(latest.isNotEmpty())

    @Test fun showMeGoesSomewhereReal() {
        // places Shell's WidgetNav switch knows, and settings codes SettingsMap knows
        val places = setOf("weather", "alerts", "pc", "news", "do", "agent", "globe", "chat", "briefing", "you", "reminders", "voice")
        WhatsNew.PAGES.mapNotNull { it.show }.forEach { s ->
            val (where, arg) = WidgetNav.split(s)
            if (where == "settings") assertTrue("unknown panel $arg", SettingsMap.groupOf(arg) != null)
            else assertTrue("unknown place $where", where in places)
        }
    }

    @Test fun cardsFitTheCard() = WhatsNew.PAGES.forEach {
        assertTrue("${it.title} title too long", it.title.length <= 36)
        assertTrue("${it.title} body too long", it.body.length <= 200)
    }
}
