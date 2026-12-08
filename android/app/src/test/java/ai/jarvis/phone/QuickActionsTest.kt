package ai.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

// synthetic data only
class QuickActionsTest {
    @Test fun placesMatchTheAppSwitch() {
        assertEquals("weather", QuickActions.place(QuickActions.WEATHER, null))
        assertEquals("briefing", QuickActions.place(QuickActions.BRIEFING, null))
        assertEquals("list+:Shopping", QuickActions.place(QuickActions.GROCERY, "Shopping"))
    }

    @Test fun groceryFallsBackUntilSeen() {
        assertEquals("list+:Groceries", QuickActions.place(QuickActions.GROCERY, null))
        assertEquals("Groceries", QuickActions.groceryName(" "))
        assertEquals("Groceries", QuickActions.groceryName("x".repeat(61)))
    }

    @Test fun placesFitWidgetNav() {
        // WidgetNav.take drops anything over 80 characters
        QuickActions.ALL.forEach { assert(QuickActions.place(it, "x".repeat(60)).length <= 80) }
    }

    @Test fun shortcutIdsAreUnique() = assertEquals(QuickActions.ALL.size, QuickActions.ALL.map { it.id }.toSet().size)

    @Test fun weatherLineNeedsData() {
        assertNull(QuickActions.weatherLine(null))
        assertNull(QuickActions.weatherLine("not json"))
        assertNull(QuickActions.weatherLine("""{"forecast":{"current":{"conditions":"clear"}}}"""))
    }

    @Test fun weatherLineReadsSavedForecast() =
        assertEquals("72° · Partly cloudy", QuickActions.weatherLine("""{"forecast":{"current":{"temp":72,"conditions":"partly cloudy"}}}"""))
}
