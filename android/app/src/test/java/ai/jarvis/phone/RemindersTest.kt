package ai.jarvis.phone

import ai.jarvis.phone.Reminders.On
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

// synthetic phrases and weather only
class RemindersTest {
    private fun p(s: String) = Reminders.parse(s)

    @Test fun homeAndLeave() {
        assertEquals(Reminders.Parsed("Take the trash out", On.Home), p("Remind me to take the trash out when I get home"))
        assertEquals(Reminders.Parsed("Call mom", On.Home), p("When I get home, remind me to call mom."))
        assertEquals(Reminders.Parsed("Feed the cat", On.Home), p("Jarvis, can you remind me to feed the cat once I'm back home?"))
        assertEquals(Reminders.Parsed("Grab the trash bags", On.Leave), p("remind me to grab the trash bags when I leave"))
        assertEquals(Reminders.Parsed("Lock the back door", On.Leave), p("Remind me to lock the back door when I leave the house"))
        // leaving somewhere else is not leaving home: the PC gets it
        assertNull(p("remind me to clock out when I leave work"))
    }

    @Test fun rain() {
        assertEquals(Reminders.Parsed("Walk the dog", On.Dry), p("remind me to walk the dog when it stops raining"))
        assertEquals(Reminders.Parsed("", On.Dry), p("Let me know when the rain stops"))
        assertEquals(Reminders.Parsed("Bring in the cushions", On.Rain), p("Remind me to bring in the cushions before it rains"))
        assertEquals(Reminders.Parsed("", On.Rain), p("let me know when rain is coming"))
        assertEquals(On.Rain, p("ping me if it's going to rain")?.on)
    }

    @Test fun notReminders() {
        assertNull(p("is it going to rain when I get home"))   // a question, no ask
        assertNull(p("remind me at 5 pm to call mom"))          // a timed one: the PC keeps those
        assertNull(p("what's the weather"))
    }

    private fun h(vararg rain: Int) = rain.map { WidgetFeed.Hour("", null, null, it, "") }

    @Test fun weather() {
        val list = listOf(Reminders.Reminder(1, "", On.Dry, 0), Reminders.Reminder(2, "", On.Rain, 0), Reminders.Reminder(3, "", On.Home, 0))
        assertEquals(listOf(1L), Reminders.weatherDue(list, "Partly cloudy", h(10, 20)).map { it.id })
        assertEquals(listOf(2L), Reminders.weatherDue(list, "Light rain", h(80, 70)).map { it.id })
        assertEquals(listOf(2L), Reminders.weatherDue(list, "Cloudy", h(20, 65)).map { it.id })   // rain next hour
        assertTrue(Reminders.weatherDue(list, "Cloudy", h(40, 45)).isEmpty())                       // neither
    }

    @Test fun place() {
        assertTrue(Reminders.inside(80f, false))
        assertTrue(!Reminders.inside(400f, true))
        assertTrue(Reminders.inside(220f, true))    // between: stays home
        assertTrue(!Reminders.inside(220f, false))  // between: stays out
        val list = listOf(Reminders.Reminder(1, "a", On.Home, 0), Reminders.Reminder(2, "b", On.Leave, 0))
        assertEquals(listOf(1L), Reminders.placeDue(list, false, true).map { it.id })
        assertEquals(listOf(2L), Reminders.placeDue(list, true, false).map { it.id })
        assertTrue(Reminders.placeDue(list, null, true).isEmpty())
        assertTrue(Reminders.placeDue(list, true, true).isEmpty())
    }

    @Test fun storeRoundTrip() {
        val list = listOf(Reminders.Reminder(5, "Call mom", On.Home, 9), Reminders.Reminder(6, "", On.Dry, 10))
        assertEquals(list, Reminders.decode(Reminders.encode(list)))
        assertTrue(Reminders.decode("not json").isEmpty())
    }

    @Test fun replies() {
        val r = Reminders.Reminder(1, "Walk the dog", On.Dry, 0)
        assertTrue(Reminders.reply(r, homeSet = false, canPlace = false, dryNow = true).contains("already looks dry"))
        val home = Reminders.Reminder(2, "Call mom", On.Home, 0)
        assertTrue(Reminders.reply(home, homeSet = false, canPlace = true, dryNow = null).contains("Set your home first"))
        assertEquals("Got it. I'll remind you to call mom when you get home. It stays on this phone.", Reminders.reply(home, true, true, null))
    }
}
