package ai.jarvis.phone

import ai.jarvis.phone.Reminders.On
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class UndoTest {
    @Test fun undoRunsOnceAndOnlyTheNewest() {
        var a = 0; var b = 0
        Undo.offer("first") { a++ }
        Undo.offer("second") { b++ }
        Undo.take(); Undo.take()
        assertEquals(0, a)   // replaced: can no longer be undone
        assertEquals(1, b)   // runs once, however many taps
        assertNull(Undo.current)
    }

    @Test fun anOldTimerNeverHidesANewerBar() {
        Undo.offer("old") { }
        val old = Undo.current!!
        Undo.offer("new") { }
        Undo.expire(old)
        assertEquals("new", Undo.current?.words)
        Undo.expire(Undo.current!!)
        assertNull(Undo.current)
    }

    @Test fun switchWords() {
        assertEquals("Haptics on", Undo.switched("Haptics", true))
        assertEquals("Flip to mute off", Undo.switched("Flip to mute", false))
    }

    @Test fun notesComeBackInOrderWithoutDoubles() {
        val n1 = Notice("a", "", "pc", 1); val n2 = Notice("b", "", "pc", 2); val n3 = Notice("c", "", "pc", 3); val n4 = Notice("d", "", "pc", 4)
        // n2 dismissed, then n4 arrived
        assertEquals(listOf(n4, n3, n2, n1), Undo.notesBack(listOf(n4, n3, n1), listOf(n2)))
        assertEquals(listOf(n3, n1), Undo.notesBack(listOf(n3, n1), listOf(n3)))
    }

    private fun convo(id: String, at: Long) = Convo(id, listOf(Line(at, true, "q$id"), Line(at + 1, false, "a$id")))

    @Test fun deletedChatComesBackInItsPlaceKeepingNewerChats() {
        val before = ChatLog("dev1", listOf(convo("c", 300), convo("b", 200), convo("a", 100)))
        val now = ChatLogs.upsert(ChatLogs.remove(before, "b"), convo("d", 400))   // the live chat saved meanwhile
        assertEquals(listOf("d", "c", "b", "a"), ChatLogs.restore(now, before).convos.map { it.id })
    }

    @Test fun deleteAllComesBackWithPins() {
        val pin = Pin("k", 101, "a", "qa", "aa", 500)
        val before = ChatLog("dev1", listOf(convo("a", 100)), listOf(pin))
        val back = ChatLogs.restore(ChatLog("dev1"), before)
        assertEquals(before, back)
    }

    @Test fun unpinnedAnswerKeepsItsPlace() {
        val p1 = Pin("1", 1, "a", "", "", 10); val p2 = Pin("2", 2, "a", "", "", 20); val p3 = Pin("3", 3, "a", "", "", 30)
        val before = ChatLog("dev1", pins = listOf(p3, p2, p1))
        assertEquals(listOf(p3, p2, p1), ChatLogs.restore(ChatLogs.unpin(before, "2"), before).pins)
    }

    @Test fun anotherPairingsLogIsNeverMixedIn() {
        val mine = ChatLog("dev1", listOf(convo("a", 100)))
        assertEquals(mine, ChatLogs.restore(mine, ChatLog("dev2", listOf(convo("x", 900)))))
    }

    @Test fun reminderComesBackOnce() {
        val r1 = Reminders.Reminder(1, "trash", On.Home, 1); val r2 = Reminders.Reminder(2, "umbrella", On.Rain, 2)
        assertEquals(listOf(r1, r2), Reminders.putBack(listOf(r2), r1))
        assertEquals(listOf(r1, r2), Reminders.putBack(listOf(r1, r2), r1))
    }
}
