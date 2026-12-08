package ai.jarvis.phone

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import org.json.JSONObject

// Jarvis's smart weather alerts (rain soon, clear tonight, forecast shift, severe risk). The PC decides when to alert, dedupes
// and keeps quiet hours; they reach the phone through the inbox with kind "weather", and this shows them. They have their own
// channels, so they can be silenced apart from the leave-by countdown and everything else: severe risk on a high-importance
// channel, the rest on a default one. The text is Jarvis's own short line, shown as it came; NWS alert text never goes in a
// notification (NWS alerts arrive as kind "info" and stay in the chat as before).
object WeatherAlerts {
    const val CHANNEL = "weather"
    const val CHANNEL_SEVERE = "weather_severe"
    private const val ID_BASE = 4200
    private val collapse = WxCollapse()

    /** Severe when the PC says so (topic "severe", severe: true, or a level from warning up); otherwise a default alert. */
    fun isSevere(item: JSONObject): Boolean =
        item.optString("topic").equals("severe", true) || item.optBoolean("severe", false) ||
            item.optString("level").lowercase() in setOf("warning", "severe", "extreme")

    fun channels(ctx: Context) {
        val nm = ctx.getSystemService(NotificationManager::class.java) ?: return
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "Weather", NotificationManager.IMPORTANCE_DEFAULT).apply {
            description = "Jarvis's weather alerts: rain soon, a clear night, a big forecast change"
        })
        nm.createNotificationChannel(NotificationChannel(CHANNEL_SEVERE, "Severe weather", NotificationManager.IMPORTANCE_HIGH).apply {
            description = "Jarvis's severe weather risk alerts"
        })
    }

    /** The kind a weather item is, for "don't tell me this again" (Bell.kt): its topic. Severe ones can't be muted. */
    fun muteKey(item: JSONObject): String? = if (isSevere(item)) null else "weather:" + item.optString("topic").trim().lowercase().ifEmpty { "smart" }
    private fun muteLabel(item: JSONObject): String = item.optString("topic").trim().takeIf { it.isNotEmpty() && it.lowercase() != "smart" }
        ?.let { "Weather alerts about ${it.lowercase()}" } ?: "Jarvis's everyday weather alerts"

    /** Shows one weather item. Returns false when it was not shown (no permission, empty, or the same text within a minute). */
    fun show(ctx: Context, item: JSONObject, now: Long = System.currentTimeMillis()): Boolean {
        val text = item.optString("text").trim().take(300)
        if (text.isEmpty() || !LeaveAlarm.allowed(ctx) || Bell.isMuted(ctx, muteKey(item)) || !collapse.fresh(text, now)) return false
        channels(ctx)
        val severe = isSevere(item)
        // tapping opens the Weather page, which loads the detail again when it opens
        val open = PendingIntent.getActivity(ctx, 12, Intent(ctx, MainActivity::class.java)
            .putExtra(WidgetNav.OPEN, "weather").putExtra(WidgetNav.TOKEN, WidgetNav.token(ctx))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val at = item.optLong("at", now).takeIf { it > 0 } ?: now
        val title = if (severe) "Severe weather risk" else "Weather"
        val public = Notification.Builder(ctx, if (severe) CHANNEL_SEVERE else CHANNEL).setSmallIcon(R.drawable.ic_mono).setContentTitle(title).build()
        val b = Notification.Builder(ctx, if (severe) CHANNEL_SEVERE else CHANNEL)
            .setSmallIcon(R.drawable.ic_mono).setCategory(if (severe) Notification.CATEGORY_ALARM else Notification.CATEGORY_RECOMMENDATION)
            .setContentTitle(title).setContentText(text).setStyle(Notification.BigTextStyle().bigText(text))
            .setWhen(at).setShowWhen(true).setAutoCancel(true).setContentIntent(open)
            .setVisibility(Notification.VISIBILITY_PRIVATE).setPublicVersion(public)
        // face down (Gestures.kt): it still lands in the shade, without a sound. Severe weather always sounds.
        val nid = ID_BASE + ((text + at).hashCode() and 0xfff)
        val sent = Sent("w${(text + at).hashCode()}", BellSource.Weather, title, text, at, "weather", muteKey(item), muteLabel(item), nid)
        if (!severe) Bell.actions(ctx, b, sent)
        val n = (if (Gestures.muted && !severe) Gestures.hushed(b) else b).build()
        val nm = ctx.getSystemService(NotificationManager::class.java) ?: return false
        // each alert keeps its own notification: the PC already dedupes, so nothing here replaces or hides an earlier one
        nm.notify(nid, n)
        Bell.record(ctx, sent)
        return true
    }
}
