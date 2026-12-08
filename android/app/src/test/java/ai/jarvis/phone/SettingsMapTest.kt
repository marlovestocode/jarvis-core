package ai.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class SettingsMapTest {
    @Test fun codesAreUnique() = assertEquals(SettingsMap.PANELS.size, SettingsMap.PANELS.map { it.code }.toSet().size)

    @Test fun groupsComeInOrderAndTogether() {
        // the screen draws a head each time the group changes, so a group split in two would show twice
        val groups = SettingsMap.PANELS.map { it.group }
        assertEquals(groups.distinct(), groups.distinct().sortedBy { it.ordinal })
        assertEquals(groups.distinct().size, groups.zipWithNext().count { (a, b) -> a != b } + 1)
        assertEquals(SettingsGroup.values().toList(), groups.distinct())
    }

    @Test fun layoutHasChipsHeadsAndEveryPanel() {
        val l = SettingsMap.layout(resident = false)
        assertEquals("chips", l.first())
        assertEquals(SettingsGroup.values().map { "head:${it.name}" }, l.filter { it.startsWith("head:") })
        assertEquals(SettingsMap.PANELS.map { it.code }, l.filter { it != "chips" && !it.startsWith("head:") })
        assertEquals(l.size, l.toSet().size)   // LazyColumn keys must be unique
    }

    @Test fun familyPhoneHasNoMemoryPanel() {
        assertFalse("MEM-07" in SettingsMap.layout(resident = true))
        assertTrue("MEM-07" in SettingsMap.layout(resident = false))
    }

    @Test fun everyPanelIsDrawn() {
        val src = File("src/main/java/ai/jarvis/phone/Settings.kt").readText()
        SettingsMap.PANELS.forEach { assertTrue("${it.code} has no branch in SettingsPanelFor", "\"${it.code}\" ->" in src) }
    }

    @Test fun lookup() {
        assertEquals(SettingsGroup.Controls, SettingsMap.groupOf("GST-07"))
        assertEquals(null, SettingsMap.groupOf("NOPE"))
    }
}
