package ai.jarvis.phone

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

/** The You tab's settings, grouped. Shown as a section head each, in this order, and as the jump chips on top. */
enum class SettingsGroup(val title: String, val chip: String) {
    Look("Look and feel", "Look"),
    Controls("Voice and controls", "Voice"),
    HeadsUps("Heads-ups", "Heads-ups"),
    Privacy("Privacy and data", "Privacy"),
    Phone("This phone", "Phone"),
}

/**
 * One settings panel. [code] is the panel's rail code and its LazyColumn item key, so anything that wants to open it (app
 * search, the what's-new tour) sets [SettingsMap.jump] to the code. [words] are what a person might search for.
 */
data class SettingsPanel(val code: String, val title: String, val group: SettingsGroup, val words: List<String>, val ownerOnly: Boolean = false)

/**
 * Every settings panel, in screen order. SettingsScreen draws one item per entry, so a new panel is added here and in the
 * screen's `when`; SettingsMapTest checks the two agree on codes.
 */
object SettingsMap {
    val PANELS = listOf(
        SettingsPanel("APR-02", "Appearance", SettingsGroup.Look, listOf("theme", "accent", "colour", "color", "reactor", "disc", "violet", "glow", "wallpaper", "material you", "true black", "amoled", "night dim", "dark")),
        SettingsPanel("FEL-06", "Feel", SettingsGroup.Look, listOf("haptics", "vibration", "sounds", "tones")),
        SettingsPanel("VOX-03", "Voice", SettingsGroup.Controls, listOf("read aloud", "speaking voice", "speed", "rate", "answer length", "short", "detailed")),
        SettingsPanel("HND-05", "Hands-free", SettingsGroup.Controls, listOf("follow-up", "silent", "side key", "digital assistant", "quick settings", "tile", "screen reading", "use text from screen")),
        SettingsPanel("GST-07", "Gestures", SettingsGroup.Controls, listOf("flip to mute", "face down", "back tap", "double tap", "good lock")),
        SettingsPanel("NDG-07", "Nudges", SettingsGroup.HeadsUps, listOf("traffic", "leave early", "rain", "pc hot", "quiet hours", "proactive")),
        SettingsPanel("PLC-07", "Places", SettingsGroup.HeadsUps, listOf("home", "work", "arrive", "geofence", "location", "heads-up")),
        SettingsPanel("LNK-09", "Elsewhere in the app", SettingsGroup.HeadsUps, listOf("smart alerts", "weather alerts", "reminders", "rain stops")),
        SettingsPanel("PRV-04", "Privacy", SettingsGroup.Privacy, listOf("location", "trips", "chat history", "delete chats", "encrypted")),
        SettingsPanel("MEM-07", "Jarvis knows", SettingsGroup.Privacy, listOf("memory", "facts", "forget", "learned"), ownerOnly = true),
        SettingsPanel("LOG-07", "Error log", SettingsGroup.Privacy, listOf("crash", "freeze", "errors", "report", "send to pc")),
        SettingsPanel("BAK-10", "Backup", SettingsGroup.Privacy, listOf("backup", "restore", "export", "import", "new phone", "passphrase", "file")),
        SettingsPanel("DEV-01", "This phone", SettingsGroup.Phone, listOf("pairing", "paired", "key", "lock", "unpair", "pc")),
        SettingsPanel("HLP-08", "Help and what's new", SettingsGroup.Phone, listOf("tour", "what's new", "changes", "help", "update")),
    )

    /** A panel to scroll to the next time the settings show; SettingsScreen clears it once there. */
    var jump by mutableStateOf<String?>(null)

    /** The panels a phone shows: a resident's (family) phone has no "Jarvis knows". */
    fun shown(resident: Boolean) = PANELS.filter { !(resident && it.ownerOnly) }

    fun groupOf(code: String) = PANELS.firstOrNull { it.code == code }?.group

    /**
     * The LazyColumn layout: the jump-chip row, then each group as a head followed by its panels. Item keys are "chips",
     * "head:<Group>" and the panel codes; returns them in order so the screen and the chips agree on indexes.
     */
    fun layout(resident: Boolean): List<String> = buildList {
        add("chips")
        shown(resident).groupBy { it.group }.forEach { (g, ps) -> add("head:${g.name}"); ps.forEach { add(it.code) } }
    }
}
