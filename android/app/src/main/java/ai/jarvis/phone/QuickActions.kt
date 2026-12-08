package ai.jarvis.phone

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.ShortcutInfo
import android.content.pm.ShortcutManager
import android.graphics.drawable.Icon
import android.os.Build
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import org.json.JSONObject

// Quick actions for the top asks, without opening the app first: long-press the icon (launcher shortcuts) or a
// quick-settings tile. Each one opens the app at a WidgetNav place with this install's token, so the fingerprint gate
// still comes first and another app can't use them. "Listen" (QuickVoice.kt) is the static shortcut and the Jarvis tile.
object QuickActions {
    data class Act(val id: String, val short: String, val long: String, val icon: Int)

    val WEATHER = Act("weather", "Weather", "Weather now", R.drawable.qa_weather)
    val GROCERY = Act("grocery", "Add grocery", "Add to the grocery list", R.drawable.qa_grocery)
    val BRIEFING = Act("briefing", "Briefing", "Today's briefing", R.drawable.qa_briefing)
    val ALL = listOf(WEATHER, GROCERY, BRIEFING)

    /** The grocery list's name as last seen while unlocked (WidgetSnapshot); "Groceries" until then. */
    fun groceryName(snapList: String?): String = snapList?.takeIf { it.isNotBlank() && it.length <= 60 } ?: "Groceries"

    /** Where each action lands in the app (MainActivity's WidgetNav switch). */
    fun place(a: Act, groceryList: String?): String = when (a.id) {
        "weather" -> "weather"
        "grocery" -> "list+:${groceryName(groceryList)}"
        else -> "briefing"
    }

    fun intent(ctx: Context, a: Act): Intent = Intent(ctx, MainActivity::class.java).setAction(Intent.ACTION_VIEW)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        .putExtra(WidgetNav.OPEN, place(a, WidgetSnapshot.load(ctx)?.grocery?.list))
        .putExtra(WidgetNav.TOKEN, WidgetNav.token(ctx))

    /** Long-press shortcuts. Republished at each start so the grocery one follows the list's name. */
    fun publish(ctx: Context) {
        runCatching {
            val sm = ctx.getSystemService(ShortcutManager::class.java) ?: return
            sm.dynamicShortcuts = ALL.mapIndexed { i, a ->
                ShortcutInfo.Builder(ctx, a.id).setShortLabel(a.short).setLongLabel(a.long)
                    .setIcon(Icon.createWithResource(ctx, a.icon)).setIntent(intent(ctx, a)).setRank(i).build()
            }
        }
    }

    /** "72° · Cloudy" from the last weather the app saved; null when there is none yet. */
    fun weatherLine(saved: String?): String? {
        val w = saved?.let { runCatching { Weather.parse(JSONObject(it)) }.getOrNull() } ?: return null
        val t = w.temp ?: return null
        return "$t° · ${w.cond.replaceFirstChar { it.uppercase() }}".trimEnd(' ', '·')
    }
}

/** A quick-settings tile that opens the app at one quick action. From the lock screen, the phone is unlocked first. */
abstract class ActionTile(private val act: QuickActions.Act, private val code: Int) : TileService() {
    /** The tile's second line. Must not show anything personal while the phone is locked. */
    abstract fun subtitle(): String

    override fun onStartListening() {
        qsTile?.apply {
            state = Tile.STATE_INACTIVE; label = act.short
            icon = Icon.createWithResource(this@ActionTile, act.icon)
            if (Build.VERSION.SDK_INT >= 29) subtitle = subtitle()
            updateTile()
        }
    }

    override fun onClick() {
        if (isLocked) unlockAndRun { open() } else open()
    }

    private fun open() {
        runCatching { getSystemService(android.content.pm.ShortcutManager::class.java)?.reportShortcutUsed(act.id) }
        val i = QuickActions.intent(this, act)
        if (Build.VERSION.SDK_INT >= 34) startActivityAndCollapse(PendingIntent.getActivity(this, code, i, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
        else @Suppress("DEPRECATION", "StartActivityAndCollapseDeprecated") startActivityAndCollapse(i)
    }
}

/** The current temperature and sky (not personal: the weather widget shows the same). */
class WeatherTileService : ActionTile(QuickActions.WEATHER, 31) {
    override fun subtitle() = QuickActions.weatherLine(getSharedPreferences("jarvis", MODE_PRIVATE).getString("weather", null)) ?: "Now"
}

/** The list's name only once the phone is unlocked; on the lock screen just "Add item". */
class GroceryTileService : ActionTile(QuickActions.GROCERY, 32) {
    override fun subtitle(): String = if (isLocked) "Add item" else QuickActions.groceryName(WidgetSnapshot.load(this)?.grocery?.list)
}

class BriefingTileService : ActionTile(QuickActions.BRIEFING, 33) {
    override fun subtitle() = "Today"
}
