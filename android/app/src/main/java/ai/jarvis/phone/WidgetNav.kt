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
     * Talk without holding the button: listens until about a second and a half of quiet after you have spoken (or 7 s of
     * nothing, or 25 s in all), then sends it like a released hold. Only from a widget tap; the chat's mic stays hold-to-talk.
     */
    fun handsFree(state: AppState, scope: CoroutineScope) {
        if (state.listening || state.thinking) return
        state.startTalking()
        scope.launch {
            val start = System.currentTimeMillis()
            var heard = false
            var quietSince = 0L
            delay(150)
            while (state.listening) {
                delay(100)
                val now = System.currentTimeMillis()
                val l = state.voice.level
                if (l > 0.18f) { heard = true; quietSince = 0L }
                else if (heard && l < 0.08f) { if (quietSince == 0L) quietSince = now; if (now - quietSince > 1500) break }
                if ((!heard && now - start > 7000) || now - start > 25000) break
            }
            state.stopTalking()
        }
    }
}
