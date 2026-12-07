package ai.jarvis.phone

import android.Manifest
import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build

// The leave-by countdown on the lock screen (and the Now Bar where the phone offers it): from 45 minutes before a
// leave-by time, an ongoing notification whose clock counts down by itself. It is set each time the unlock snapshot is
// saved (WidgetSnapshot.save). Only the time is kept outside the encrypted snapshot; the place shows only while that
// snapshot is fresh, and the lock screen's public version never names it.
object LeaveAlarm {
    private const val CHANNEL = "leave"
    private const val ID = 4107
    private const val PREFS = "jarvis.widget"
    private const val LEAD_MS = 45 * 60_000L
    private const val AFTER_MS = 10 * 60_000L

    fun allowed(ctx: Context) = Build.VERSION.SDK_INT < 33 ||
        ctx.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

    private fun alarmIntent(ctx: Context) = PendingIntent.getBroadcast(ctx, 7, Intent(ctx, LeaveAlarmReceiver::class.java).setAction("show"),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)

    /** Sets (or clears) the countdown for the next leave-by time. */
    fun schedule(ctx: Context, leaveAt: Long?) {
        val p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val am = ctx.getSystemService(AlarmManager::class.java)
        val now = System.currentTimeMillis()
        am.cancel(alarmIntent(ctx))
        if (leaveAt == null || leaveAt + AFTER_MS < now) {
            p.edit().remove("leaveAt").apply()
            ctx.getSystemService(NotificationManager::class.java).cancel(ID)
            return
        }
        val changed = p.getLong("leaveAt", 0L) != leaveAt
        p.edit().putLong("leaveAt", leaveAt).apply()
        val at = leaveAt - LEAD_MS
        if (at <= now) { if (changed || isShowing(ctx)) show(ctx) }
        else am.setWindow(AlarmManager.RTC_WAKEUP, at, 5 * 60_000L, alarmIntent(ctx))   // no exact-alarm permission needed
    }

    private fun isShowing(ctx: Context) = ctx.getSystemService(NotificationManager::class.java).activeNotifications.any { it.id == ID }

    /** Dismiss: gone for this leave-by time; a new time shows again. */
    fun cancel(ctx: Context) {
        ctx.getSystemService(NotificationManager::class.java).cancel(ID)
        val p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        p.edit().putLong("leaveDismissed", p.getLong("leaveAt", 0L)).apply()
    }

    fun show(ctx: Context) {
        if (!allowed(ctx)) return
        val leaveAt = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getLong("leaveAt", 0L)
        val now = System.currentTimeMillis()
        if (leaveAt == 0L || leaveAt + AFTER_MS < now) return
        if (ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getLong("leaveDismissed", 0L) == leaveAt) return
        val nm = ctx.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "Leave-by countdown", NotificationManager.IMPORTANCE_DEFAULT).apply {
            description = "Counts down to when you need to leave"; setSound(null, null); enableVibration(false)
        })
        val leave = WidgetSnapshot.load(ctx)?.leave?.takeIf { it.leaveAt == leaveAt }
        val where = leave?.where?.takeIf { it.isNotBlank() }
        val detail = listOfNotNull(where, leave?.travelMin?.let { "$it min drive" }, leave?.delayMin?.takeIf { it >= 5 }?.let { "+$it min traffic" }).joinToString(" · ")
        val open = PendingIntent.getActivity(ctx, 8, Intent(ctx, MainActivity::class.java)
            .putExtra(WidgetNav.OPEN, if (leave?.trip == true) "globe" else "do").putExtra(WidgetNav.TOKEN, WidgetNav.token(ctx))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val dismiss = PendingIntent.getBroadcast(ctx, 9, Intent(ctx, LeaveAlarmReceiver::class.java).setAction("dismiss"), PendingIntent.FLAG_IMMUTABLE)
        fun base() = Notification.Builder(ctx, CHANNEL).setSmallIcon(R.drawable.ic_mono).setCategory(Notification.CATEGORY_REMINDER)
            .setWhen(leaveAt).setShowWhen(true).setUsesChronometer(true).setChronometerCountDown(true)
            .setContentTitle(if (leaveAt > now) "Time to leave soon" else "Time to leave")
        // the lock screen's public version: the countdown only, never the place
        val public = base().build()
        val b = base().setContentTitle(if (where != null) "Leave for $where" else "Time to leave soon").setContentText(detail.ifBlank { "Leave by ${WidgetFeed.clock(leaveAt)}" })
            .setOngoing(true).setOnlyAlertOnce(true).setVisibility(Notification.VISIBILITY_PRIVATE).setPublicVersion(public)
            .setContentIntent(open).addAction(Notification.Action.Builder(null, "Dismiss", dismiss).build())
            .setTimeoutAfter(leaveAt + AFTER_MS - now)
        // Android 16 live update (Now Bar / status chip): the extra behind Notification.Builder.setRequestPromotedOngoing
        b.addExtras(android.os.Bundle().apply { putBoolean("android.requestPromotedOngoing", true) })
        nm.notify(ID, b.build())
    }
}

class LeaveAlarmReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        if (intent.action == "dismiss") LeaveAlarm.cancel(ctx) else LeaveAlarm.show(ctx)
    }
}
