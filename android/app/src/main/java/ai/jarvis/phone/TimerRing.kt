package ai.jarvis.phone

import android.Manifest
import android.app.AlarmManager
import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

// Ringing timers, alarms and reminders on the phone, like the Clock app (Timers.kt keeps the list).
//   one alarm      AlarmManager.setAlarmClock for the next one (exact, through Doze; the status bar shows the alarm icon)
//   going off      TimerReceiver: each one due asks the PC whether you are at it (TimerSync.ringsHere, 3.5 s at most). At the PC,
//                  Jarvis says it there and this phone shows a quiet "rang on your PC". Otherwise, or with no answer, it rings
//                  here: an alarm-sound notification that repeats until stopped, and the full screen over the lock screen
//                  (TimerRingActivity) with Stop and +1 min (a timer) or Snooze 10 min (an alarm or reminder). It stops by itself
//                  after 10 minutes and stays in the bell.
//   counting down  an ongoing notification for the next timer within the hour: its clock counts down by itself, on the lock
//                  screen too (the Now Bar where the phone has one). The lock screen's public version never shows the words.
// Reboots and app updates clear AlarmManager, so TimerBootReceiver arms it again.
object TimerRing {
    const val CHANNEL_RING = "timer_ring"
    const val CHANNEL_COUNT = "timer_count"
    const val CHANNEL_QUIET = "timer_quiet"
    private const val ID_COUNT = 4501
    private const val ID_RING = 4510
    private const val RING_FOR_MS = 10 * 60_000L
    private const val COUNT_LEAD_MS = 60 * 60_000L
    const val EXTRA_ID = "timer.id"
    private val io = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    fun ringId(id: String) = ID_RING + (id.hashCode() and 0x3ff)

    private fun fireIntent(ctx: Context) = PendingIntent.getBroadcast(ctx, 4500, Intent(ctx, TimerReceiver::class.java).setAction(ACTION_FIRE),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)

    /** Arms the next one and puts up (or takes down) the countdown. Called every time the list is saved. */
    fun arm(ctx: Context, list: List<Timers.Item>, now: Long = System.currentTimeMillis()) {
        val am = ctx.getSystemService(AlarmManager::class.java) ?: return
        am.cancel(fireIntent(ctx))
        // missed while the phone was off: dropped quietly, the PC said it (or it was missed there too)
        val next = Timers.next(list, now - Timers.LATE_MS)
        if (next != null) {
            val show = PendingIntent.getActivity(ctx, 4502, Intent(ctx, MainActivity::class.java).putExtra(WidgetNav.OPEN, "timers")
                .putExtra(WidgetNav.TOKEN, WidgetNav.token(ctx)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            val at = maxOf(next, now + 500)
            try { am.setAlarmClock(AlarmManager.AlarmClockInfo(at, show), fireIntent(ctx)) }
            catch (_: SecurityException) { am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, fireIntent(ctx)) }   // exact alarms not allowed: within a few minutes
        }
        countdown(ctx, list, now)
    }

    /** Exact alarms are allowed (Android 12 and 13 can switch them off; 14 and later allow them for an alarm app). */
    fun exactAllowed(ctx: Context) = Build.VERSION.SDK_INT < 31 || ctx.getSystemService(AlarmManager::class.java)?.canScheduleExactAlarms() == true
    /** The full screen over the lock screen is allowed (Android 14 lets you switch it off per app). */
    fun fullScreenAllowed(ctx: Context) = Build.VERSION.SDK_INT < 34 || ctx.getSystemService(NotificationManager::class.java)?.canUseFullScreenIntent() == true

    fun channels(ctx: Context) {
        val nm = ctx.getSystemService(NotificationManager::class.java) ?: return
        nm.createNotificationChannel(NotificationChannel(CHANNEL_RING, "Timers and alarms ringing", NotificationManager.IMPORTANCE_HIGH).apply {
            description = "Timers, alarms and reminders going off. Uses the alarm sound and volume, like the Clock app."
            setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM) ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION),
                AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
            enableVibration(true); vibrationPattern = longArrayOf(0, 600, 400, 600, 400)
            setBypassDnd(true); lockscreenVisibility = Notification.VISIBILITY_PUBLIC
        })
        nm.createNotificationChannel(NotificationChannel(CHANNEL_COUNT, "Timer countdown", NotificationManager.IMPORTANCE_LOW).apply {
            description = "The next timer counting down, on the lock screen too"; setSound(null, null); enableVibration(false)
        })
        nm.createNotificationChannel(NotificationChannel(CHANNEL_QUIET, "Rang on your PC", NotificationManager.IMPORTANCE_LOW).apply {
            description = "A timer that Jarvis said out loud on the PC because you were at it"; setSound(null, null); enableVibration(false)
        })
    }

    private fun canNotify(ctx: Context) = Build.VERSION.SDK_INT < 33 ||
        ctx.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

    private fun countdown(ctx: Context, list: List<Timers.Item>, now: Long) {
        val nm = ctx.getSystemService(NotificationManager::class.java) ?: return
        val running = list.filter { it.kind == Timers.Kind.Timer && it.due > now && it.due - now <= COUNT_LEAD_MS }
        val t = running.minByOrNull { it.due }
        if (t == null || !canNotify(ctx)) { nm.cancel(ID_COUNT); return }
        channels(ctx)
        val open = PendingIntent.getActivity(ctx, 4503, Intent(ctx, MainActivity::class.java).putExtra(WidgetNav.OPEN, "timers")
            .putExtra(WidgetNav.TOKEN, WidgetNav.token(ctx)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val cancel = PendingIntent.getBroadcast(ctx, 4504, Intent(ctx, TimerReceiver::class.java).setAction(ACTION_CANCEL).putExtra(EXTRA_ID, t.id),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        fun base() = Notification.Builder(ctx, CHANNEL_COUNT).setSmallIcon(R.drawable.ic_mono).setCategory(Notification.CATEGORY_STOPWATCH)
            .setWhen(t.due).setShowWhen(true).setUsesChronometer(true).setChronometerCountDown(true).setContentTitle("Timer")
        val more = running.size - 1
        val b = base().setContentTitle(t.title).setContentText("Done at ${Timers.sayTime(t.due, now)}" + if (more > 0) " · $more more running" else "")
            .setOngoing(true).setOnlyAlertOnce(true).setVisibility(Notification.VISIBILITY_PRIVATE).setPublicVersion(base().build())
            .setContentIntent(open).addAction(Notification.Action.Builder(null, "Cancel", cancel).build()).setTimeoutAfter(t.due - now + 1000)
        b.addExtras(Bundle().apply { putBoolean("android.requestPromotedOngoing", true) })   // Android 16 live update, as LeaveAlarm does
        nm.notify(ID_COUNT, b.build())
    }

    /** One that came due: rung here, or a quiet note when it rang on the PC. */
    suspend fun goOff(ctx: Context, t: Timers.Item) {
        if (!canNotify(ctx)) return
        channels(ctx)
        val nm = ctx.getSystemService(NotificationManager::class.java) ?: return
        val here = TimerSync.ringsHere(ctx, t)
        val now = System.currentTimeMillis()
        val nid = ringId(t.id)
        val open = PendingIntent.getActivity(ctx, nid, Intent(ctx, MainActivity::class.java).putExtra(WidgetNav.OPEN, "timers")
            .putExtra(WidgetNav.TOKEN, WidgetNav.token(ctx)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val word = doneWord(t)
        if (!here) {
            nm.notify(nid, Notification.Builder(ctx, CHANNEL_QUIET).setSmallIcon(R.drawable.ic_mono).setCategory(Notification.CATEGORY_REMINDER)
                .setContentTitle(t.title).setContentText("$word · Jarvis said it on your PC").setShowWhen(true).setAutoCancel(true)
                .setContentIntent(open).setVisibility(Notification.VISIBILITY_PRIVATE)
                .setPublicVersion(Notification.Builder(ctx, CHANNEL_QUIET).setSmallIcon(R.drawable.ic_mono).setContentTitle(t.kind.word).build())
                .setTimeoutAfter(15 * 60_000L).build())
            return
        }
        fun act(action: String, code: Int) = PendingIntent.getBroadcast(ctx, nid + code, Intent(ctx, TimerReceiver::class.java).setAction(action).putExtra(EXTRA_ID, t.id)
            .putExtra("json", t.json().toString()), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val full = PendingIntent.getActivity(ctx, nid + 3000, Intent(ctx, TimerRingActivity::class.java).putExtra("json", t.json().toString())
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_USER_ACTION), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        // the lock screen's public version: what kind of thing went off, never your words
        val public = Notification.Builder(ctx, CHANNEL_RING).setSmallIcon(R.drawable.ic_mono).setContentTitle(word).build()
        val b = Notification.Builder(ctx, CHANNEL_RING).setSmallIcon(R.drawable.ic_mono).setCategory(Notification.CATEGORY_ALARM)
            .setContentTitle(t.title).setContentText(word + " · " + Timers.sayTime(t.due, now)).setShowWhen(true).setWhen(t.due)
            .setOngoing(true).setAutoCancel(false).setContentIntent(full).setFullScreenIntent(full, true)
            .setVisibility(Notification.VISIBILITY_PRIVATE).setPublicVersion(public).setTimeoutAfter(RING_FOR_MS)
            .setDeleteIntent(act(ACTION_STOP, 1))
            .addAction(Notification.Action.Builder(null, "Stop", act(ACTION_STOP, 1)).build())
            .addAction(Notification.Action.Builder(null, if (t.kind == Timers.Kind.Timer) "+1 min" else "Snooze 10 min", act(ACTION_MORE, 2)).build())
        val n = b.build().apply { flags = flags or Notification.FLAG_INSISTENT }   // the sound repeats until stopped, like the Clock app
        nm.notify(nid, n)
        // in the bell (Bell.kt), so one that rang while you were away is still there to see
        Bell.record(ctx, Sent("timer:${t.id}:${t.due}", BellSource.Reminder, t.title, word, now, "timers", nid = nid))
        Recap.note(ctx, Recap.Did.ReminderFired)
    }

    fun doneWord(t: Timers.Item) = when (t.kind) { Timers.Kind.Timer -> "Time's up"; Timers.Kind.Alarm -> "Alarm"; Timers.Kind.Reminder -> "Reminder" }

    fun stop(ctx: Context, id: String) {
        ctx.getSystemService(NotificationManager::class.java)?.cancel(ringId(id))
        TimerRingActivity.close?.invoke(id)
    }

    /** +1 min on a timer, 10 more minutes on an alarm or reminder: a new one with the same words. */
    fun more(ctx: Context, t: Timers.Item) {
        stop(ctx, t.id)
        val now = System.currentTimeMillis()
        Timers.add(ctx, Timers.Parsed(t.kind, t.label, now + if (t.kind == Timers.Kind.Timer) 60_000L else 10 * 60_000L), now)
    }

    const val ACTION_FIRE = "ai.jarvis.phone.TIMER_FIRE"
    const val ACTION_STOP = "ai.jarvis.phone.TIMER_STOP"
    const val ACTION_MORE = "ai.jarvis.phone.TIMER_MORE"
    const val ACTION_CANCEL = "ai.jarvis.phone.TIMER_CANCEL"

    /** The alarm went off: ring what is due, tell the PC it rang here, arm the next. */
    suspend fun fire(ctx: Context) {
        val now = System.currentTimeMillis()
        val list = Timers.all(ctx)
        val due = Timers.due(list, now + 1000)
        for (t in due) Timers.change(ctx, Timers.Op("done", t.id, due = t.due), now)
        val stale = Timers.stale(list, now)
        if (stale.isNotEmpty()) Timers.save(ctx, Timers.all(ctx).filterNot { s -> stale.any { it.id == s.id && it.due == s.due } })
        if (due.isEmpty()) { arm(ctx, Timers.all(ctx)); return }
        due.forEach { runCatching { goOff(ctx, it) } }
        runCatching { TimerSync.run(ctx) }
    }
}

/** The alarm going off, and the buttons on the ringing and countdown notifications. */
class TimerReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        val app = ctx.applicationContext
        val id = intent.getStringExtra(TimerRing.EXTRA_ID).orEmpty()
        when (intent.action) {
            TimerRing.ACTION_FIRE -> {
                val pending = goAsync()   // ~10 s: the PC's answer gets 3.5 of them
                CoroutineScope(SupervisorJob() + Dispatchers.IO).launch { try { TimerRing.fire(app) } finally { pending.finish() } }
            }
            TimerRing.ACTION_STOP -> TimerRing.stop(app, id)
            TimerRing.ACTION_MORE -> intent.getStringExtra("json")?.let { j -> runCatching { Timers.Item.of(org.json.JSONObject(j)) }.getOrNull() }?.let { TimerRing.more(app, it) }
            TimerRing.ACTION_CANCEL -> if (id.isNotEmpty()) Timers.cancel(app, id)
        }
    }
}

/** A restart, an app update or a clock change clears or moves AlarmManager's alarms: arm the next one again. */
class TimerBootReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) { TimerRing.arm(ctx.applicationContext, Timers.all(ctx.applicationContext)) }
}

/** The full screen of a ringing timer, over the lock screen: what went off, Stop, and +1 min or Snooze. */
class TimerRingActivity : ComponentActivity() {
    companion object {
        /** Stop from the notification closes this screen too. */
        @Volatile var close: ((String) -> Unit)? = null
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setShowWhenLocked(true)
        setTurnScreenOn(true)
        val t = intent.getStringExtra("json")?.let { runCatching { Timers.Item.of(org.json.JSONObject(it)) }.getOrNull() }
        if (t == null) { finish(); return }
        close = { id -> if (id == t.id) runOnUiThread { finish() } }
        val locked = getSystemService(KeyguardManager::class.java)?.isKeyguardLocked == true
        val state = Jarvis.state(applicationContext)
        setContent {
            JarvisTheme(state) {
                RingScreen(t, locked, stop = { TimerRing.stop(this, t.id); finish() }, more = { TimerRing.more(this, t); finish() })
            }
        }
    }

    override fun onDestroy() { close = null; super.onDestroy() }
}

@Composable
private fun RingScreen(t: Timers.Item, locked: Boolean, stop: () -> Unit, more: () -> Unit) {
    val p = LocalPalette.current
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(Unit) { while (true) { delay(1000); now = System.currentTimeMillis() } }
    // a reminder's words stay off the lock screen (as in the shade); a timer's or alarm's name shows, like the Clock app
    val title = if (locked && t.kind == Timers.Kind.Reminder) "Reminder" else t.title
    Box(Modifier.fillMaxSize().background(p.bg).padding(28.dp), contentAlignment = Alignment.Center) {
        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Glyph(G.Clock, p.accent, 44.dp)
            Text(TimerRing.doneWord(t).uppercase(), style = TextStyle(fontSize = 13.sp, letterSpacing = 2.sp, color = p.mut, fontWeight = FontWeight.Medium))
            Text(title, Modifier.semantics { heading() }, style = TextStyle(fontSize = 34.sp, lineHeight = 40.sp, color = p.ink, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center))
            if (locked && t.kind == Timers.Kind.Reminder && t.label.isNotBlank()) Text("Unlock to see what it's about", style = TextStyle(fontSize = 14.sp, color = p.mut))
            // how long ago it went off, so a screen found late says so
            Text(if (now - t.due < 60_000L) Timers.sayTime(t.due, now) else "${Timers.countdown(now - t.due)} ago", style = TextStyle(fontSize = 16.sp, color = p.mut))
            Spacer(Modifier.height(28.dp))
            Btn("Stop", BtnKind.P, Modifier.fillMaxWidth(), glyph = G.X) { stop() }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.Center) {
                Btn(if (t.kind == Timers.Kind.Timer) "+1 min" else "Snooze 10 min", BtnKind.S, Modifier.fillMaxWidth(), glyph = G.Plus) { more() }
            }
        }
    }
}
