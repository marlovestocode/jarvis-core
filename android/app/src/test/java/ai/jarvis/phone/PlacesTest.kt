package ai.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

// synthetic places and fixes only
class PlacesTest {
    private val home = Place("h", "Home", PlaceKind.Home, 40.0, -75.0, 150)
    private val store = Place("s", "Kroger", PlaceKind.Store, 40.01, -75.0, 150)   // about 1.1 km north
    private val all = listOf(home, store)
    // a point d metres north of home
    private fun north(d: Double) = 40.0 + d / 111_195.0

    @Test fun distanceIsRoughlyRight() {
        val d = PlaceMath.distanceM(40.0, -75.0, 40.01, -75.0)
        assertTrue(d in 1100.0..1125.0)
    }

    @Test fun arrivingFiresOnce() {
        val (p1, e1) = PlaceMath.step(all, Presence(null, 0), north(30.0), -75.0, 20f, 1000)
        assertEquals("h", p1.placeId); assertEquals(1, e1.size); assertTrue(e1[0].entered)
        val (p2, e2) = PlaceMath.step(all, p1, north(60.0), -75.0, 20f, 2000)
        assertEquals(p1, p2); assertTrue(e2.isEmpty())
    }

    @Test fun edgeWobbleDoesNotLeave() {
        val at = Presence("h", 0)
        // 200 m out is past the 150 m circle but inside the 1.5x + 50 m leave line
        assertTrue(PlaceMath.step(all, at, north(200.0), -75.0, 20f, 5).second.isEmpty())
        val (p, e) = PlaceMath.step(all, at, north(400.0), -75.0, 20f, 5)
        assertNull(p.placeId); assertEquals(listOf(PlaceEvent(home, false)), e)
    }

    @Test fun vagueFixChangesNothing() {
        val at = Presence("h", 0)
        assertEquals(at to emptyList<PlaceEvent>(), PlaceMath.step(all, at, 41.0, -75.0, 900f, 5))
    }

    @Test fun movingStraightToAnotherPlaceLeavesThenArrives() {
        val (p, e) = PlaceMath.step(all, Presence("h", 0), 40.01, -75.0, 15f, 9)
        assertEquals("s", p.placeId)
        assertEquals(listOf(PlaceEvent(home, false), PlaceEvent(store, true)), e)
    }

    @Test fun deletedPlaceIsDropped() {
        val (p, e) = PlaceMath.step(listOf(store), Presence("h", 0), north(10.0), -75.0, 10f, 9)
        assertNull(p.placeId); assertTrue(e.isEmpty())
    }

    @Test fun jsonRoundTrip() {
        val list = listOf(home.copy(note = "Gate 4417"), store)
        assertEquals(list, PlaceMath.fromJson(PlaceMath.toJson(list)))
        assertTrue(PlaceMath.fromJson("not json").isEmpty())
        // the kind is stored as its literal word, which smart reminders read
        assertTrue(PlaceMath.toJson(list).contains("\"kind\":\"home\""))
    }

    @Test fun kindsAreGuessedFromNames() {
        assertEquals(PlaceKind.Store, PlaceKind.guess("Trader Joe's"))
        assertEquals(PlaceKind.Gym, PlaceKind.guess("Planet Fitness"))
        assertEquals(PlaceKind.Home, PlaceKind.guess("Mom's house"))
        assertEquals(PlaceKind.Work, PlaceKind.guess("Office"))
        assertEquals(PlaceKind.Other, PlaceKind.guess("Lake"))
    }

    @Test fun namesSuggestTheMissingKinds() {
        assertEquals("Home" to PlaceKind.Home, PlaceMath.suggestName(emptyList()))
        assertEquals("Work" to PlaceKind.Work, PlaceMath.suggestName(listOf(home)))
        val four = PlaceKind.entries.filter { it != PlaceKind.Other }.map { Place(it.id, it.label, it, 0.0, 0.0) }
        assertEquals("Place 5" to PlaceKind.Other, PlaceMath.suggestName(four))
    }

    private val clock = { ms: Long -> "t$ms" }
    private fun inp(vararg pairs: Pair<String, Any?>) = HereInputs(now = 3_600_000, since = 0, hour = 19).let { b ->
        var x = b
        pairs.forEach { (k, v) -> x = when (k) {
            "grocery" -> x.copy(grocery = v as WidgetSnapshot.Grocery?); "wx" -> x.copy(wxNow = v as String?); "pc" -> x.copy(pc = v as String?)
            "leave" -> x.copy(leave = v as WidgetSnapshot.Leave?); else -> x } }
        x
    }

    @Test fun storeCardShowsTheList() {
        val c = ContextCards.build(store, inp("grocery" to WidgetSnapshot.Grocery("Groceries", listOf("milk", "eggs", "bread", "rice", "tea", "salt"), 6, 23.5)), clock)
        assertEquals("At Kroger", c.title)
        assertEquals("list:Groceries", c.open)
        assertEquals("6 on Groceries", c.lines[0].label)
        assertEquals("milk, eggs, bread, rice and 2 more", c.lines[0].text)
        assertEquals("About $23.50", c.lines[0].sub)
    }

    @Test fun storeCardWithoutTheList() {
        val c = ContextCards.build(store, inp(), clock)
        assertEquals("do", c.open)
        assertEquals(HereLine.Kind.List, c.lines.single().kind)
    }

    @Test fun noteComesFirst() {
        val c = ContextCards.build(home.copy(note = "Take the trash out"), inp("wx" to "60°, clear", "pc" to "CPU 9%"), clock)
        assertEquals(HereLine.Kind.Note, c.lines.first().kind)
        assertEquals("Welcome home", c.title)
        assertEquals("Tonight", c.lines[1].label)
        assertEquals("pc", c.open)
    }

    @Test fun onlyNearLeaveTimesShow() {
        val soon = WidgetSnapshot.Leave("Work", 3_600_000 + 30 * 60_000, 25, 0, false)
        val later = soon.copy(leaveAt = 3_600_000 + 5 * 3_600_000L)
        val work = Place("w", "Office", PlaceKind.Work, 0.0, 0.0)
        assertEquals("Leave by t${soon.leaveAt} for Work", ContextCards.build(work, inp("leave" to soon), clock).lines.first().text)
        assertTrue(ContextCards.build(work, inp("leave" to later), clock).lines.none { it.kind == HereLine.Kind.Leave })
    }

    @Test fun gymCountsTime() {
        assertEquals("1 h", ContextCards.elapsed(3_600_000))
        assertEquals("1 h 5 min", ContextCards.elapsed(65 * 60_000))
        assertEquals("12 min", ContextCards.elapsed(12 * 60_000))
        val c = ContextCards.build(Place("g", "Gym", PlaceKind.Gym, 0.0, 0.0), inp(), clock)
        assertEquals("1 h", c.lines.single().text)
    }
}
