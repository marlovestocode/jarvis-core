package ai.jarvis.phone

import android.content.Context
import android.content.Intent
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

// Where a widget tap asked to go. The widget puts a place ("weather", "news:Tech", "list+:Groceries", "voice"...) and this
// install's own token on the intent; MainActivity keeps the place here, and the app goes there once it is unlocked (Shell).
// The activity is exported (it is the launcher), so the token stops another app from opening the mic or a list through it.
object WidgetNav {
    const val OPEN = "jarvis.open"
    const val TOKEN = "jarvis.tok"
    private const val PREFS = "jarvis.widget"

    var pending by mutableStateOf<String?>(null)
    /** Consumed by the screens: the news section to show, the list to open and what to do there ("add" or "scan"). */
    var newsSection: String? = null
    var list by mutableStateOf<String?>(null)
    var listMode: String = ""
    /** A routine a widget button named: the Do tab asks "Run it?" before anything runs. */
    var routine by mutableStateOf<String?>(null)
    /** The briefing shortcut or tile: Home shows the briefing card now, even after noon or after it was put away today. */
    var briefing by mutableStateOf(false)
    /** The StockMan widget: Home brings the StockMan card into view and reads it fresh (owner only). */
    var stock by mutableStateOf(false)
    /** Agent mode was asked for (the drawer or a place "agent"): the Ops tab opens on its Agent pane. */
    var agent by mutableStateOf(false)
    /** A reminder's notification: the Ops tab opens on Reminders. */
    var reminders by mutableStateOf(false)
    /** A timer's notification or the alarm icon: the Ops tab opens on Timers. */
    var timers by mutableStateOf(false)

    fun token(ctx: Context): String {
        val p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        return p.getString("navTok", null) ?: java.util.UUID.randomUUID().toString().also { p.edit().putString("navTok", it).apply() }
    }

    /** Keeps a widget's place from the intent, if it carries this install's token. */
    fun take(ctx: Context, intent: Intent?) {
        val place = intent?.getStringExtra(OPEN) ?: return
        val ok = intent.getStringExtra(TOKEN) == token(ctx)
        intent.removeExtra(OPEN); intent.removeExtra(TOKEN)
        if (ok && place.length <= 80) pending = place
    }

    /** "list+:Groceries" → ("list+", "Groceries"); "weather" → ("weather", ""). */
    fun split(place: String): Pair<String, String> = place.substringBefore(':') to place.substringAfter(':', "")

    /**
     * Talk without holding the button: listens until you pause after speaking (Endpoint), then sends it like a released hold.
     * Nothing said within a few seconds: the recording is thrown away, not sent. Only from a widget tap; the chat's mic stays
     * hold-to-talk.
     */
    fun handsFree(state: AppState, scope: CoroutineScope) {
        if (state.startTalking() == null) return
        scope.launch {
            val call = listenUntilDone(state, Endpoint(waitMs = 7000))
            if (call == Endpoint.Call.Drop) state.cancelTalking() else state.stopTalking()
        }
    }

    /** Samples the mic level every 50 ms until the endpoint calls it (or listening stopped some other way: that is a Send). */
    suspend fun listenUntilDone(state: AppState, e: Endpoint): Endpoint.Call {
        delay(120)
        while (state.listening) {
            val c = e.feed(state.voice.level, System.currentTimeMillis())
            if (c != Endpoint.Call.Go) return c
            delay(50)
        }
        return Endpoint.Call.Send
    }
}
