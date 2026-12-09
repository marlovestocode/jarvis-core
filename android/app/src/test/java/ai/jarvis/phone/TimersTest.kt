package ai.jarvis.phone

import ai.jarvis.phone.Timers.Kind
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDateTime
import java.time.ZoneId

// synthetic phrases and times only
class TimersTest {
    private val zone: ZoneId = ZoneId.systemDefault()
    private fun at(y: Int, mo: Int, d: Int, h: Int, mi: Int = 0) = LocalDateTime.of(y, mo, d, h, mi).atZone(zone).toInstant().toEpochMilli()
    // a Tuesday afternoon
    private val now = at(2026, 12, 8, 15, 0)
    private fun p(s: String) = Timers.parse(s, now)

    @Test fun durations() {
        assertEquals(600_000L, Timers.duration("10 minutes"))
        assertEquals(5_400_000L, Timers.duration("1 hour 30 minutes"))
        assertEquals(5_400_000L, Timers.duration("an hour and a half"))
        assertEquals(1_800_000L, Timers.duration("half an hour"))
        assertEquals(90_000L, Timers.duration("90 secs"))
        assertEquals(150_000L, Timers.duration("two and a half minutes"))
        assertNull(Timers.duration("pizza"))
    }

    @Test fun timers() {
        assertEquals(Timers.Parsed(Kind.Timer, "", now + 600_000L), p("Set a timer for 10 minutes"))
        assertEquals(Timers.Parsed(Kind.Timer, "pizza", now + 720_000L), p("pizza timer for 12 minutes"))
        assertEquals(Timers.Parsed(Kind.Timer, "pasta", now + 480_000L), p("Jarvis, set a timer for 8 min for pasta"))
        assertEquals(Timers.Parsed(Kind.Timer, "", now + 300_000L), p("start a 5 minute timer"))
        assertEquals(Timers.Parsed(Kind.Timer, "tea", now + 180_000L), p("3 minute timer for tea"))
        assertEquals(Timers.Parsed(Kind.Timer, "", now + 1_800_000L), p("can you set a timer for half an hour"))
        assertNull("over a week: the PC says it can't", p("set a timer for 9 days"))
        assertNull("not a timer", p("what time is it"))
    }

    @Test fun alarms() {
        assertEquals(Timers.Parsed(Kind.Alarm, "", at(2026, 12, 9, 7, 0)), p("wake me up at 7"))
        assertEquals(Timers.Parsed(Kind.Alarm, "", at(2026, 12, 8, 19, 30)), p("set an alarm for 7:30"))
        assertEquals(Timers.Parsed(Kind.Alarm, "", at(2026, 12, 9, 6, 15)), p("set an alarm for 6:15 am"))
        assertEquals(Timers.Parsed(Kind.Alarm, "gym", at(2026, 12, 9, 17, 0)), p("set an alarm for 5 pm tomorrow for gym"))
        assertEquals(Timers.Parsed(Kind.Alarm, "", now + 1_200_000L), p("wake me up in 20 minutes"))
        assertNull("repeats go to the PC", p("set an alarm for 7 every weekday"))
    }

    @Test fun reminders() {
        assertEquals(Timers.Parsed(Kind.Reminder, "Call mom", at(2026, 12, 8, 17, 0)), p("remind me to call mom at 5pm"))
        assertEquals(Timers.Parsed(Kind.Reminder, "Call mom", at(2026, 12, 8, 17, 0)), p("Remind me at 5 to call mom"))
        assertEquals(Timers.Parsed(Kind.Reminder, "Stretch", now + 1_200_000L), p("remind me in 20 minutes to stretch"))
        assertEquals(Timers.Parsed(Kind.Reminder, "Take the chicken out", now + 3_600_000L), p("remind me to take the chicken out in an hour"))
        assertEquals(Timers.Parsed(Kind.Reminder, "Pay rent", at(2026, 12, 9, 9, 0)), p("remind me to pay rent tomorrow at 9 am"))
        // the smart ones stay with Reminders.kt (home, rain); one with no time goes to the PC
        assertNull(p("remind me to take the trash out when I get home"))
        assertNull(p("remind me about the meeting"))
        assertNull("smart reminders parse first and don't take a clock time", Reminders.parse("remind me at 5 to call mom"))
    }

    @Test fun cancelByName() {
        val list = listOf(Timers.Item("p1aaaaaa", Kind.Timer, "pizza", now + 1000, now), Timers.Item("p2aaaaaa", Kind.Timer, "tea", now + 2000, now),
            Timers.Item("p3aaaaaa", Kind.Alarm, "", now + 3000, now))
        assertEquals("p1aaaaaa", Timers.parseCancel("cancel the pizza timer", list)?.id)
        assertNull("two timers: which one? the PC asks", Timers.parseCancel("cancel the timer", list))
        assertEquals("p3aaaaaa", Timers.parseCancel("stop my alarm", list)?.id)
    }

    @Test fun ids() {
        val id = Timers.newId(now)
        assertTrue(id, Regex("^p[a-z0-9]{6,30}$").matches(id))
    }

    @Test fun localChangesAndThePcList() {
        val a = Timers.Item("tpc000001", Kind.Reminder, "", now + 60_000, now, named = true)
        val b = Timers.Item("pphone0001", Kind.Timer, "pizza", now + 120_000, now)
        // the background list came without words: the ones this phone had stay
        val local = listOf(a.copy(label = "call the bank"), b)
        val merged = Timers.merge(listOf(a, b.copy(label = "", named = true)), local)
        assertEquals(listOf("call the bank", "pizza"), merged.map { it.label })
        // a cancel and a done, at once on the phone's list
        val l1 = Timers.applyLocal(local, Timers.Op("cancel", b.id), now)
        assertEquals(listOf(a.id), l1.map { it.id })
        val l2 = Timers.applyLocal(local, Timers.Op("done", a.id, due = a.due), now)
        assertEquals(listOf(b.id), l2.map { it.id })
        // a repeating one moves to its next time under the same id
        val r = Timers.Item("tpc000002", Kind.Alarm, "", at(2026, 12, 8, 15, 0), now, Timers.Repeat("weekly", listOf(1, 2, 3, 4, 5), null, "15:00"))
        val moved = Timers.applyLocal(listOf(r), Timers.Op("done", r.id, due = r.due), now).single()
        assertEquals(at(2026, 12, 9, 15, 0), moved.due)
    }

    @Test fun dueAndStale() {
        val list = listOf(Timers.Item("p1aaaaaa", Kind.Timer, "", now - 30_000, now), Timers.Item("p2aaaaaa", Kind.Timer, "", now - 600_000, now),
            Timers.Item("p3aaaaaa", Kind.Timer, "", now + 60_000, now))
        assertEquals(listOf("p1aaaaaa"), Timers.due(list, now).map { it.id })
        assertEquals(listOf("p2aaaaaa"), Timers.stale(list, now).map { it.id })
        assertEquals(now + 60_000, Timers.next(list, now))
    }

    @Test fun repeatsMatchThePc() {
        // Friday 15:00 → the next weekday is Monday
        val fri = at(2026, 12, 11, 15, 0)
        assertEquals(at(2026, 12, 14, 8, 0), Timers.nextDue(Timers.Repeat("weekly", listOf(1, 2, 3, 4, 5), null, "08:00"), fri))
        assertEquals(at(2026, 12, 12, 8, 0), Timers.nextDue(Timers.Repeat("daily", at = "08:00"), fri))
        assertEquals(at(2027, 1, 3, 9, 30), Timers.nextDue(Timers.Repeat("monthly", dom = 3, at = "09:30"), fri))
        assertEquals("every weekday at 8:00 AM", Timers.sayRepeat(Timers.Repeat("weekly", listOf(1, 2, 3, 4, 5), null, "08:00")))
    }

    @Test fun jsonRoundTrip() {
        val t = Timers.Item("pphone0003", Kind.Alarm, "gym", now + 1000, now, Timers.Repeat("weekly", listOf(1, 3), null, "06:30"))
        assertEquals(t, Timers.Item.of(t.json()))
        val ops = listOf(Timers.Op("add", t.id, t), Timers.Op("cancel", "x1"), Timers.Op("done", "x2", due = 5))
        assertEquals(ops, Timers.decodeOps(Timers.encodeOps(ops)))
        assertNotNull(Timers.decode(Timers.encode(listOf(t))).single())
    }

    @Test fun words() {
        assertEquals("Timer set for 10 minutes, done at 3:10 PM.", Timers.reply(Timers.Item("p", Kind.Timer, "", now + 600_000, now), now))
        assertEquals("Alarm set for 7:00 AM tomorrow.", Timers.reply(Timers.Item("p", Kind.Alarm, "", at(2026, 12, 9, 7, 0), now), now))
        assertEquals("I'll remind you to call mom at 5:00 PM.", Timers.reply(Timers.Item("p", Kind.Reminder, "Call mom", at(2026, 12, 8, 17, 0), now), now))
        assertEquals("4:05", Timers.countdown(245_000))
        assertEquals("1:02:05", Timers.countdown(3_725_000))
    }
}
