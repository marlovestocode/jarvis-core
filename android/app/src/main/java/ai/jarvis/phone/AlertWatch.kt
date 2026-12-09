package ai.jarvis.phone

import android.app.ActivityManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import org.json.JSONObject

// Alerts while Jarvis is closed. The live connection (State.startLive) only runs while the app is open and unlocked, and its
// session token lives in memory, so nothing personal can be read in the background. What can be read is the widget key's
// read (WidgetFeed, no fingerprint): NWS alert names at home, rain in the next hours, and how many inbox items wait. Android's
// JobScheduler runs this check about every 15 minutes when there is a network (no Google services, no extra library), and it
// checks again in about 5 minutes while a severe alert is up or rain is close. Doze can stretch both when the phone sits still.
//   a new NWS alert       a notification with its name and end time on the Weather channels (severe ones on Severe weather)
//   an alert that ended   its notification goes away
//   new inbox items       one "Jarvis has 2 things for you" notification; the words stay on the PC until the app is unlocked
//   a task needs the phone a high-priority "A task needs your phone" notification that opens the Agent screen (a count only)
// Each kind can be silenced in Android's notification settings for Jarvis (Weather, Severe weather, From Jarvis).
object AlertWatch {
    private const val JOB_PERIODIC = 4301
    private const val JOB_SOON = 4302
    private const val PERIOD_MS = 15 * 60_000L   // Android's shortest periodic job
    private const val FLEX_MS = 5 * 60_000L
    private const val SOON_MS = 5 * 60_000L
    private const val PREFS = "jarvis.watch"
    const val CHANNEL_INBOX = "inbox"
    private const val ID_INBOX = 4310
    private const val ID_NWS = 4320

    /** One NWS alert as the widget read gives it: name, NWS severity ("Extreme", "Severe", "Moderate"...), end time (ISO). */
    data class Nws(val event: String, val severity: String, val ends: String) {
        val key get() = "$event|$ends"
        val severe get() = severity.equals("Extreme", true) || severity.equals("Severe", true)
    }

    /** What one check does: alerts to show, alert keys whose notification goes, the inbox count to show (0: clear it, null: leave it). */
    data class Plan(val show: List<Nws>, val clear: Set<String>, val inbox: Int?, val soon: Boolean)

    /**
     * Decides from this read and the last one. [seen]: alert keys already notified. [lastWaiting]: the inbox count at the last check.
     * New inbox items are not announced while the app is in front: its live connection is showing them already.
     */
    fun plan(alerts: List<Nws>, seen: Set<String>, waiting: Int, lastWaiting: Int, foreground: Boolean, rainSoon: Boolean): Plan {
        val keys = alerts.map { it.key }.toSet()
        val inbox = when {
            waiting <= 0 -> 0
            waiting > lastWaiting && !foreground -> waiting
            else -> null
        }
        return Plan(alerts.filter { it.key !in seen }.distinctBy { it.key }, seen - keys, inbox, alerts.any { it.severe } || rainSoon)
    }

    /** Alerts from the widget read's raw JSON (WidgetFeed keeps only the names; the severity picks the channel). */
    fun alerts(raw: JSONObject?): List<Nws> {
        val a = raw?.optJSONArray("alerts") ?: return emptyList()
        return (0 until a.length()).mapNotNull { a.optJSONObject(it) }.map {
            Nws(it.optString("event").trim().take(80), if (it.isNull("severity")) "" else it.optString("severity"), if (it.isNull("ends")) "" else it.optString("ends"))
        }.filter { it.event.isNotEmpty() }
    }

    /** Rain likely (60% or more) in this hour or the next one. */
    fun rainSoon(hours: List<WidgetFeed.Hour>): Boolean = hours.take(2).any { (it.rain ?: 0) >= 60 }

    /** "Until 6:00 AM", or "Until Tue 6:00 AM" when it ends on another day; "" when the PC gave no end. */
    fun until(ends: String, now: Long = System.currentTimeMillis()): String {
        val t = runCatching { java.time.OffsetDateTime.parse(ends) }.getOrNull() ?: return ""
        val zone = java.time.ZoneId.systemDefault()
        val at = t.atZoneSameInstant(zone)
        val clock = at.format(java.time.format.DateTimeFormatter.ofPattern("h:mm a", java.util.Locale.US))
        val sameDay = at.toLocalDate() == java.time.Instant.ofEpochMilli(now).atZone(zone).toLocalDate()
        return if (sameDay) "Until $clock" else "Until " + at.format(java.time.format.DateTimeFormatter.ofPattern("EEE", java.util.Locale.US)) + " $clock"
    }

    fun inboxText(n: Int) = if (n <= 1) "Jarvis has something for you" else "Jarvis has $n things for you"

    // ---------- scheduling ----------

    /** Starts the periodic check (once; it survives restarts). Called when the app opens. */
    fun schedule(ctx: Context) {
        val js = ctx.getSystemService(JobScheduler::class.java) ?: return
        if (js.getPendingJob(JOB_PERIODIC)?.intervalMillis == PERIOD_MS) return
        js.schedule(JobInfo.Builder(JOB_PERIODIC, ComponentName(ctx, AlertWatchJob::class.java))
            .setPeriodic(PERIOD_MS, FLEX_MS).setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setPersisted(true).build())
    }

    private fun soon(ctx: Context) {
        val js = ctx.getSystemService(JobScheduler::class.java) ?: return
        if (js.getPendingJob(JOB_SOON) != null) return
        js.schedule(JobInfo.Builder(JOB_SOON, ComponentName(ctx, AlertWatchJob::class.java))
            .setMinimumLatency(SOON_MS).setOverrideDeadline(SOON_MS * 2).setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).build())
    }

    /** Stops the checks and takes their notifications away (the phone is no longer paired). */
    fun stop(ctx: Context) {
        ctx.getSystemService(JobScheduler::class.java)?.run { cancel(JOB_PERIODIC); cancel(JOB_SOON) }
        val nm = ctx.getSystemService(NotificationManager::class.java)
        val p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        p.getStringSet("seen", emptySet())!!.forEach { nm?.cancel(nwsId(it)) }
        nm?.cancel(ID_INBOX)
        p.edit().clear().apply()
        LiveStatus.stop(ctx)
        Nudges.clear(ctx)
        Bell.forget(ctx)
        Recap.clear(ctx)
        MusicService.stop(ctx); PcMusic.forget()
        Timers.clear(ctx)
    }

    // ---------- one check ----------

    suspend fun check(ctx: Context) {
        val app = ctx.getSharedPreferences("jarvis", Context.MODE_PRIVATE)
        if (app.getString("device", null) == null || !Keys.exists()) { stop(ctx); return }
        // smart reminders (Reminders.kt): where the phone is against home, on the phone only; then the home weather below
        Reminders.arm(ctx)
        runCatching { Reminders.checkPlace(ctx) }
        // snoozed notifications (Bell.kt): one whose alarm was lost goes off now, the rest are set again
        runCatching { Bell.rearm(ctx) }
        // timers, alarms and reminders (Timers.kt): this phone's changes up, the PC's list down (the words wait for an unlock)
        runCatching { TimerSync.run(ctx) }
        val feed = WidgetFeed.get(ctx, force = true) ?: return
        if (!feed.fresh) return   // the PC didn't answer: keep what is showing, an old read can't say an alert ended
        Reminders.checkWeather(ctx, feed)
        val raw = ctx.getSharedPreferences("jarvis.widget", Context.MODE_PRIVATE).getString("raw", null)?.let { runCatching { JSONObject(it) }.getOrNull() }
        val p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val seen = p.getStringSet("seen", emptySet())!!.toSet()
        val alerts = alerts(raw)
        val plan = plan(alerts, seen, feed.waiting, p.getInt("waiting", 0), foreground(), rainSoon(feed.hours))
        val nm = ctx.getSystemService(NotificationManager::class.java) ?: return
        val can = LeaveAlarm.allowed(ctx)
        plan.clear.forEach { nm.cancel(nwsId(it)) }
        // face down (Gestures.kt): one reading, only when there is something to show; severe alerts sound anyway
        val quiet = can && (plan.show.any { !it.severe } || (plan.inbox ?: 0) > 0) && Gestures.faceDownNow(ctx)
        // muted from the bell (Bell.kt): that kind of alert stays out of the shade; severe ones always show
        val shown = plan.show.filter { it.severe || !Bell.isMuted(ctx, nwsMute(it)) }
        if (can) shown.forEach { showNws(ctx, nm, it, quiet && !it.severe) }
        if (can) Recap.note(ctx, Recap.Did.WeatherAlert, shown.size)
        when {
            plan.inbox == 0 -> nm.cancel(ID_INBOX)
            plan.inbox != null && can -> showInbox(ctx, nm, plan.inbox, quiet)
        }
        // a task on the PC waits for this phone (TaskPhone.kt): its own high-priority notification, opening the Agent screen
        if (can && Agent.phoneAlert(feed.phoneAsks, p.getInt("phoneAsks", 0), foreground())) TaskPhoneAlert.show(ctx, null)
        // without the permission nothing is marked seen, so allowing notifications later still shows what is up
        p.edit().putStringSet("seen", if (can) alerts.map { it.key }.toSet() else seen - plan.clear).putInt("waiting", feed.waiting).putInt("phoneAsks", feed.phoneAsks).apply()
        // the lock-screen live update (LiveStatus.kt): rain arriving or a storm ETA; while it is up the checks come every ~5 minutes
        val live = LiveStatus.updateWeather(ctx, feed.hours, alerts)
        // proactive nudges (Nudges.kt): leave early for traffic, rain on the way out, the PC busy or hot; a close leave-by checks sooner
        val near = runCatching { Nudges.check(ctx, feed, foreground()) }.getOrDefault(false)
        // the weekly recap (Recap.kt): on Sunday evening, once, a quiet notice with the week's counts
        runCatching { Recap.check(ctx, foreground()) }
        if (plan.soon || live || near) soon(ctx)
    }

    private fun foreground(): Boolean {
        val info = ActivityManager.RunningAppProcessInfo()
        ActivityManager.getMyMemoryState(info)
        return info.importance <= ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
    }

    private fun nwsId(key: String) = ID_NWS + (key.hashCode() and 0x3ff)
    private fun nwsMute(a: Nws) = Bell.nwsKey(a.event)

    private fun open(ctx: Context, place: String?, code: Int): PendingIntent {
        val i = Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        if (place != null) i.putExtra(WidgetNav.OPEN, place).putExtra(WidgetNav.TOKEN, WidgetNav.token(ctx))
        return PendingIntent.getActivity(ctx, code, i, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    private fun showNws(ctx: Context, nm: NotificationManager, a: Nws, quiet: Boolean) {
        WeatherAlerts.channels(ctx)
        val ch = if (a.severe) WeatherAlerts.CHANNEL_SEVERE else WeatherAlerts.CHANNEL
        val text = until(a.ends).ifEmpty { "Active now at home" }
        val public = Notification.Builder(ctx, ch).setSmallIcon(R.drawable.ic_mono).setContentTitle("Weather alert").build()
        val b = Notification.Builder(ctx, ch).setSmallIcon(R.drawable.ic_mono)
            .setCategory(if (a.severe) Notification.CATEGORY_ALARM else Notification.CATEGORY_RECOMMENDATION)
            .setContentTitle(a.event).setContentText(text).setShowWhen(true).setAutoCancel(true)
            .setContentIntent(open(ctx, "weather", 13)).setVisibility(Notification.VISIBILITY_PRIVATE).setPublicVersion(public)
        val sent = Sent("nws" + a.key.hashCode(), BellSource.Nws, a.event, text, System.currentTimeMillis(), "weather",
            if (a.severe) null else nwsMute(a), "${a.event} alerts", nwsId(a.key))
        if (!a.severe) Bell.actions(ctx, b, sent)
        nm.notify(nwsId(a.key), (if (quiet) Gestures.hushed(b) else b).build())
        Bell.record(ctx, sent)
    }

    private fun showInbox(ctx: Context, nm: NotificationManager, n: Int, quiet: Boolean) {
        nm.createNotificationChannel(NotificationChannel(CHANNEL_INBOX, "From Jarvis", NotificationManager.IMPORTANCE_DEFAULT).apply {
            description = "Jarvis has something waiting: reminders, alerts and replies. The words show once the app is unlocked."
        })
        // no words from the PC here: only the count, so nothing personal shows on the lock screen
        val b = Notification.Builder(ctx, CHANNEL_INBOX).setSmallIcon(R.drawable.ic_mono)
            .setCategory(Notification.CATEGORY_REMINDER).setContentTitle("Jarvis").setContentText(inboxText(n)).setNumber(n)
            .setShowWhen(true).setAutoCancel(true).setContentIntent(open(ctx, null, 14)).setVisibility(Notification.VISIBILITY_PUBLIC)
        nm.notify(ID_INBOX, (if (quiet) Gestures.hushed(b) else b).build())
    }
}

/** Runs one AlertWatch check off the main thread. */
class AlertWatchJob : JobService() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    override fun onStartJob(params: JobParameters): Boolean {
        scope.launch {
            runCatching { AlertWatch.check(applicationContext) }
            jobFinished(params, false)
        }
        return true
    }
    override fun onStopJob(params: JobParameters): Boolean = false   // the next periodic run comes anyway
    override fun onDestroy() { scope.cancel(); super.onDestroy() }
}
