package ai.jarvis.phone

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

// One search across the app (owner's ask, 2026-12-08): a single box that finds your chats, reminders, what Jarvis knows,
// settings and the app's own screens. Everything is searched on this phone: chats from the encrypted history (ChatLog),
// reminders from their prefs (Reminders), memory from what the PC sent after the fingerprint (Knows, never saved). Plain data
// and rules here so the JVM tests can check them (SearchTest); the screen is SearchScreen.kt.

object Finder {
    enum class Kind(val label: String) { Go("Go to"), Chat("Chats"), Reminder("Reminders"), Memory("Jarvis knows"), Setting("Settings") }

    /** A place in the app you can search for by name. place: a WidgetNav place ("weather", "settings:APR-02"). */
    data class Spot(val title: String, val sub: String, val place: String, val words: String = "", val owner: Boolean = false)

    /** The app's screens, for "go to" results. owner: never offered on a family (resident) phone. */
    val SCREENS = listOf(
        Spot("Weather", "Forecast, radar and comfort", "weather", "rain forecast temperature radar storm wind humidity sun"),
        Spot("Workshop PC", "Load, heat and what's running", "pc", "computer desktop cpu gpu ram temperature status", owner = true),
        Spot("Headlines", "Today's news", "news", "news stories articles"),
        Spot("Alerts", "Weather warnings", "alerts", "warning storm severe watch"),
        Spot("Lists", "Grocery and other lists", "do", "grocery shopping list todo ops"),
        Spot("Reminders", "Timers, alarms, get home, rain", "reminders", "remind reminder timer timers alarm alarms countdown"),
        Spot("Agent mode", "Multi-step tasks you approve", "agent", "agent task tasks steps checklist approve", owner = true),
        Spot("Trip globe", "Your drive on the globe", "globe", "trip drive route map travel"),
        Spot("Morning briefing", "Your day at a glance", "briefing", "briefing morning summary day"),
        Spot("Chat history", "Past chats and pinned answers", "history", "history past chats pinned pins saved"),
        Spot("Jarvis knows", "What he has learned about you", "knows", "memory memories facts learned remember forget", owner = true),
    )

    /** One row per setting, so "true black" finds Appearance. place is "settings:" + the panel's code (SettingsMap). */
    val SETTINGS = listOf(
        Spot("This phone", "Pairing and the key in this phone", "settings:DEV-01", "pair paired device key tailscale host"),
        Spot("Lock now", "This phone", "settings:DEV-01", "lock"),
        Spot("Unpair this phone", "This phone", "settings:DEV-01", "unpair remove forget phone reset keys"),
        Spot("Accent colour", "Appearance", "settings:APR-02", "accent color colour theme hue look violet reactor disc"),
        Spot("Glow", "Appearance", "settings:APR-02", "glow brightness shine"),
        Spot("Wallpaper colors", "Appearance", "settings:APR-02", "material you wallpaper dynamic color colour"),
        Spot("True black", "Appearance", "settings:APR-02", "amoled oled black dark battery"),
        Spot("Night dim", "Appearance", "settings:APR-02", "dim night dark sunset"),
        Spot("Read replies aloud", "Voice", "settings:VOX-03", "voice speak speech aloud tts read"),
        Spot("Speaking voice", "Voice", "settings:VOX-03", "voice speaker tts accent"),
        Spot("Speaking speed", "Voice", "settings:VOX-03", "speed rate fast slow"),
        Spot("Answer length", "Voice", "settings:VOX-03", "answers length short long brief detail"),
        Spot("Listen for a follow-up", "Hands-free", "settings:HND-05", "hands free follow up conversation listen mic"),
        Spot("Quiet when on silent", "Hands-free", "settings:HND-05", "silent vibrate quiet headphones car"),
        Spot("Side key and quick settings tile", "Hands-free", "settings:HND-05", "side key button assistant tile shortcut screen read"),
        Spot("Haptics", "Feel", "settings:FEL-06", "vibration vibrate haptic touch buzz"),
        Spot("Sounds", "Feel", "settings:FEL-06", "sound sounds tones audio"),
        Spot("Nudges", "Heads-ups when they help", "settings:NDG-07", "nudge nudges traffic leave early rain notifications"),
        Spot("Quiet hours", "Nudges", "settings:NDG-07", "quiet hours night sleep do not disturb"),
        Spot("Flip to mute", "Gestures", "settings:GST-07", "gesture flip face down mute silence"),
        Spot("Double-tap the back", "Gestures", "settings:GST-07", "gesture back tap double knock"),
        Spot("Jarvis knows", "What he has learned about you", "settings:MEM-07", "memory facts learned forget", owner = true),
        Spot("Places", "Home and places he knows", "settings:PLC-07", "places home work location address geofence"),
        Spot("Start trips where I am", "Privacy", "settings:PRV-04", "location trip drive start privacy", owner = true),
        Spot("Keep chat history", "Privacy", "settings:PRV-04", "history chats save saved delete privacy encrypted"),
        Spot("Smart weather alerts", "Elsewhere in the app", "settings:LNK-09", "weather alerts smart storm warnings"),
        Spot("Error log", "Crash reports", "settings:LOG-07", "error errors crash crashes bug report log froze"),
        Spot("Help and what's new", "Replay the tour", "settings:HLP-08", "help tour whats new new features guide intro"),
    )

    /** Words of the query: lower case, without quotes and end punctuation. Every one must match. */
    fun terms(q: String): List<String> = ChatLogs.terms(q)

    /** How well a spot fits (0: not at all). Every word must appear in its title, sub or words; a title that starts with
     *  the query ranks first, then one whose words start with each term (so "dim" finds Night dim before Accent). */
    fun score(s: Spot, q: String): Int {
        val t = terms(q)
        if (t.isEmpty()) return 0
        val title = s.title.lowercase()
        val all = "$title ${s.sub.lowercase()} ${s.words}"
        if (!t.all { it in all }) return 0
        val starts = title.split(' ', '-').let { ws -> t.count { term -> ws.any { it.startsWith(term) } } }
        return when {
            title.startsWith(q.trim().lowercase()) -> 100
            starts == t.size -> 50 + starts
            else -> 10 + starts
        }
    }

    fun spots(list: List<Spot>, q: String, resident: Boolean): List<Spot> =
        list.filter { !(resident && it.owner) }.map { it to score(it, q) }.filter { it.second > 0 }.sortedByDescending { it.second }.map { it.first }
            .distinctBy { it.place + it.title }

    fun reminders(list: List<Reminders.Reminder>, q: String): List<Reminders.Reminder> {
        val t = terms(q)
        if (t.isEmpty()) return emptyList()
        return list.filter { r -> "${r.title} ${r.on.label} ${r.on.words}".lowercase().let { s -> t.all { it in s } } }
    }

    fun memory(k: Knows?, q: String): List<Known> = if (k == null || terms(q).isEmpty()) emptyList() else k.search(q)

    /** A chat hit as a place: "history:<chat id>:<line>"; a pin whose chat is gone has none (the screen copies it instead). */
    fun chatPlace(h: Hit, log: ChatLog): String? {
        val pin = h.pin ?: return h.convo?.let { "history:${it.id}:${h.line}" }
        val c = log.convos.firstOrNull { it.id == pin.convo } ?: return null
        return "history:${c.id}:${c.lines.indexOfFirst { it.at == pin.at && it.text == pin.answer }}"
    }

    /** The search a recent list keeps: trimmed, newest first, no repeats in any case, at most 6. */
    fun recent(recent: List<String>, q: String): List<String> {
        val s = ChatLogs.oneLine(q).take(60)
        if (s.length < 2) return recent
        return (listOf(s) + recent.filterNot { it.equals(s, ignoreCase = true) }).take(6)
    }
}

/** What a search result asked the screens to show. Consumed by the screen it names, then cleared. */
object SearchNav {
    /** The search sheet is showing (from the bar, the drawer or the "search" place). */
    var open by mutableStateOf(false)
    /** A chat to open in the history and the line to jump to (-1: its top). */
    var chat by mutableStateOf<Pair<String, Int>?>(null)
}
