package ai.jarvis.phone

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle

// Live status on the lock screen: one ongoing notification that Android 16 promotes to a live update (the status-bar chip, and
// Samsung's Now Bar on One UI 8), and a plain ongoing notification on older phones.
//   rain arriving    "Rain around 3 PM" from the hourly forecast, with a 6-hour bar (dry, rain, storm) and a dot where it starts
//   storm ETA        "Storms around 5 PM" from thunder in the hourly forecast, or an active thunderstorm/tornado warning
//   a long PC task   "Jarvis is working" while a chat, voice turn or routine you started is still running after you left the app
// Weather comes from AlertWatch's background check (the widget key's read: home weather, no fingerprint), so it updates about every
// 5 minutes while rain is close. Nothing personal shows: no place name, no chat words, no routine names; the task line is one of a
// fixed set of phrases. The weather one has a Hide button (until a different rain or storm), and the whole thing turned off in Android's settings for
// Jarvis ("Live status").
object LiveStatus {
    const val CHANNEL = "live"
    private const val ID_WX = 4330
    private const val ID_WORK = 4331
    private const val PREFS = "jarvis.live"
    private const val HOURS = 6
    private const val SHOW = 60      // rain chance that starts the live update
    private const val KEEP = 40      // ...and keeps it up once showing, so it doesn't flicker at the edge
    private const val TIMEOUT_MS = 75 * 60_000L   // if the checks stop (no network, Doze), a stale ETA goes by itself

    private const val DRY = 0xFF3A4150.toInt()
    private const val RAIN = 0xFF4EA8FF.toInt()
    private const val STORM = 0xFFA99BFF.toInt()   // BoltGlow

    enum class Kind { Rain, Storm }

    /**
     * What the weather live update says. [inHours]: 0 when it is here now, else hours from this hour. [hour]: its clock hour.
     * [dryHour]: when it is expected to stop (null: not within the forecast). [alert]/[alertEnds]: an active warning drives it.
     */
    data class Wx(
        val kind: Kind, val inHours: Int, val hour: Int?, val chance: Int, val dryHour: Int?,
        val bar: List<Kind?>, val alert: String? = null, val alertEnds: String = "",
    ) {
        /** One key per event, so "Hide" holds until a different rain or storm comes. */
        val key get() = alert?.let { "a|$it|$alertEnds" } ?: "$kind|$hour"
    }

    private val thunder = Regex("thunder|t-storm|tstorm", RegexOption.IGNORE_CASE)
    private val stormAlert = Regex("thunderstorm|tornado", RegexOption.IGNORE_CASE)

    /** The hourly forecast from this hour on (the PC's list can begin an hour or so back). */
    fun ahead(hours: List<WidgetFeed.Hour>, nowHour: Int): List<WidgetFeed.Hour> {
        val i = hours.indexOfFirst { it.hour == nowHour }
        return if (i >= 0) hours.drop(i) else hours
    }

    private fun kindOf(h: WidgetFeed.Hour, min: Int): Kind? {
        val r = h.rain ?: 0
        return when {
            thunder.containsMatchIn(h.cond) && r >= KEEP -> Kind.Storm
            r >= min -> Kind.Rain
            else -> null
        }
    }

    /**
     * Decides the weather live update from the hourly forecast (from this hour on) and the active NWS alerts. [showing]: one is
     * up already, so the lower threshold keeps it. Null: nothing to show.
     */
    fun weather(hours: List<WidgetFeed.Hour>, alerts: List<AlertWatch.Nws>, showing: Boolean): Wx? {
        val next = hours.take(HOURS)
        val bar = next.map { kindOf(it, KEEP) }
        val warn = alerts.firstOrNull { stormAlert.containsMatchIn(it.event) && (it.severe || it.event.contains("Warning", true)) }
        if (warn != null) return Wx(Kind.Storm, 0, next.firstOrNull()?.hour, next.firstOrNull()?.rain ?: 0, null, bar, warn.event, warn.ends)
        val min = if (showing) KEEP else SHOW
        // storms within 4 hours win over plain rain sooner: they are what you plan around
        val s = next.take(4).indexOfFirst { kindOf(it, min) == Kind.Storm }
        val r = next.take(3).indexOfFirst { kindOf(it, min) != null }
        val i = if (s >= 0) s else r
        if (i < 0) return null
        val kind = if (s >= 0) Kind.Storm else kindOf(next[i], min)!!
        val dry = next.drop(i + 1).firstOrNull { kindOf(it, KEEP) == null }?.hour
        return Wx(kind, i, next[i].hour, next[i].rain ?: 0, dry, bar)
    }

    fun title(w: Wx): String = when {
        w.alert != null -> w.alert
        w.kind == Kind.Storm -> if (w.inHours == 0) "Storms now" else "Storms around ${WidgetFeed.hourWords(w.hour)}"
        else -> if (w.inHours == 0) "Rain now" else "Rain around ${WidgetFeed.hourWords(w.hour)}"
    }

    fun text(w: Wx): String {
        if (w.alert != null) return AlertWatch.until(w.alertEnds).ifEmpty { "Active now at home" }
        val odds = "${w.chance}% chance"
        return if (w.dryHour != null) "$odds · dry again by ${WidgetFeed.hourWords(w.dryHour)}" else odds
    }

    /** The status-bar chip: a few characters ("Rain 3p", "Storm", "Tornado"). */
    fun chip(w: Wx): String {
        val name = when {
            w.alert?.contains("Tornado", true) == true -> "Tornado"
            w.kind == Kind.Storm -> "Storm"
            else -> "Rain"
        }
        return if (w.alert != null || w.inHours == 0 || w.hour == null) name else "$name " + WidgetFeed.hourLabel("T%02d:".format(w.hour))
    }

    /** The one line a running task may show: a fixed phrase, never the words of the step itself (they can hold a search or a name). */
    fun workLine(step: String, routine: Boolean): String {
        if (routine) return "Running a routine"
        val s = plainStep(step).substringBefore(" · ")
        return listOf("Checking the news", "Checking the weather", "Checking your PC", "Searching the web", "Updating your lists", "Planning the trip", "Listening", "Thinking")
            .firstOrNull { it.equals(s, true) } ?: "Thinking"
    }

    // ---------- weather ----------

    /** Called by AlertWatch after each fresh read. Returns true while a live update is up (so the next check comes sooner). */
    fun updateWeather(ctx: Context, hours: List<WidgetFeed.Hour>, alerts: List<AlertWatch.Nws>): Boolean {
        val nm = ctx.getSystemService(NotificationManager::class.java) ?: return false
        val p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val showing = p.getString("wx", null) != null
        val nowHour = java.time.LocalTime.now().hour
        val w = weather(ahead(hours, nowHour), alerts, showing)
        if (w == null || w.key == p.getString("hidden", null) || !LeaveAlarm.allowed(ctx)) {
            nm.cancel(ID_WX); p.edit().remove("wx").apply()
            return false
        }
        channel(nm)
        val b = base(ctx, Notification.CATEGORY_STATUS).setContentTitle(title(w)).setContentText(text(w))
            .setContentIntent(open(ctx, "weather", 31)).setTimeoutAfter(TIMEOUT_MS)
            .addAction(Notification.Action.Builder(null, "Hide", hide(ctx)).build())
        if (Build.VERSION.SDK_INT >= 36) b.setStyle(bar(w, java.time.LocalTime.now().minute))
        live(b, chip(w))
        nm.notify(ID_WX, b.build())
        p.edit().putString("wx", w.key).apply()
        return true
    }

    /** Six hour-long segments from this hour (grey dry, blue rain, violet storm), the bar filled to now, a dot where it starts. */
    private fun bar(w: Wx, minute: Int): Notification.ProgressStyle {
        val segs = (0 until HOURS).map { i ->
            val c = when (w.bar.getOrNull(i)) { Kind.Storm -> STORM; Kind.Rain -> RAIN; null -> DRY }
            Notification.ProgressStyle.Segment(60).setColor(c)
        }
        val st = Notification.ProgressStyle().setStyledByProgress(false).setProgressSegments(segs).setProgress(minute.coerceIn(0, 59))
        if (w.alert == null && w.inHours > 0) st.setProgressPoints(listOf(Notification.ProgressStyle.Point(w.inHours * 60).setColor(if (w.kind == Kind.Storm) STORM else RAIN)))
        return st
    }

    // ---------- a long task ----------

    /** A turn or routine started on the phone is still running and the app is in the background. */
    fun working(ctx: Context, line: String, since: Long) {
        if (!LeaveAlarm.allowed(ctx)) return
        val nm = ctx.getSystemService(NotificationManager::class.java) ?: return
        channel(nm)
        val b = base(ctx, Notification.CATEGORY_PROGRESS).setContentTitle("Jarvis is working").setContentText(line)
            .setWhen(since).setShowWhen(true).setUsesChronometer(true).setContentIntent(open(ctx, null, 32))
            .setTimeoutAfter(10 * 60_000L)
        if (Build.VERSION.SDK_INT >= 36) b.setStyle(Notification.ProgressStyle().setProgressIndeterminate(true))
        else b.setProgress(0, 0, true)
        live(b, "Jarvis")
        nm.notify(ID_WORK, b.build())
    }

    /** It finished: in the background, a quiet "done" that goes when tapped or the app opens; in front, nothing. */
    fun finished(ctx: Context, background: Boolean, routine: Boolean) {
        val nm = ctx.getSystemService(NotificationManager::class.java) ?: return
        if (!background || !LeaveAlarm.allowed(ctx)) { nm.cancel(ID_WORK); return }
        channel(nm)
        nm.notify(ID_WORK, Notification.Builder(ctx, CHANNEL).setSmallIcon(R.drawable.ic_mono).setCategory(Notification.CATEGORY_STATUS)
            .setContentTitle(if (routine) "Routine finished" else "Jarvis answered").setContentText("Open Jarvis to see it")
            .setShowWhen(true).setAutoCancel(true).setOnlyAlertOnce(true).setVisibility(Notification.VISIBILITY_PUBLIC)
            .setContentIntent(open(ctx, null, 33)).setTimeoutAfter(30 * 60_000L).build())
    }

    fun clearWork(ctx: Context) { ctx.getSystemService(NotificationManager::class.java)?.cancel(ID_WORK) }

    /** Unpaired: everything goes. */
    fun stop(ctx: Context) {
        ctx.getSystemService(NotificationManager::class.java)?.run { cancel(ID_WX); cancel(ID_WORK) }
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().clear().apply()
    }

    /** "Hide": this rain or storm stays hidden; a different one shows again. */
    internal fun onHide(ctx: Context) {
        val p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        p.getString("wx", null)?.let { p.edit().putString("hidden", it).remove("wx").apply() }
        ctx.getSystemService(NotificationManager::class.java)?.cancel(ID_WX)
    }

    // ---------- shared ----------

    private fun channel(nm: NotificationManager) {
        // default importance: a promoted live update can't sit on a silent (min) channel; it makes no sound and doesn't buzz
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "Live status", NotificationManager.IMPORTANCE_DEFAULT).apply {
            description = "Rain arriving, a storm on its way, or Jarvis still working, on the lock screen and in the status bar"
            setSound(null, null); enableVibration(false); setShowBadge(false)
        })
    }

    private fun base(ctx: Context, category: String) = Notification.Builder(ctx, CHANNEL).setSmallIcon(R.drawable.ic_mono)
        .setCategory(category).setOngoing(true).setOnlyAlertOnce(true).setVisibility(Notification.VISIBILITY_PUBLIC)

    /** Android 16 live update: the extras behind setRequestPromotedOngoing and setShortCriticalText (the chip's text). */
    private fun live(b: Notification.Builder, chip: String) {
        b.addExtras(Bundle().apply { putBoolean("android.requestPromotedOngoing", true); putString("android.shortCriticalText", chip) })
    }

    private fun open(ctx: Context, place: String?, code: Int): PendingIntent {
        val i = Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        if (place != null) i.putExtra(WidgetNav.OPEN, place).putExtra(WidgetNav.TOKEN, WidgetNav.token(ctx))
        return PendingIntent.getActivity(ctx, code, i, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    private fun hide(ctx: Context) = PendingIntent.getBroadcast(ctx, 34,
        Intent(ctx, LiveStatusReceiver::class.java).setAction("hide"), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
}

class LiveStatusReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        if (intent.action == "hide") LiveStatus.onHide(ctx)
    }
}
