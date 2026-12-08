package ai.jarvis.phone

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.setValue
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.time.LocalTime
import java.time.ZoneId

// The notification centre's memory: every alert, nudge and reminder Jarvis put in the shade, kept on the phone for two
// weeks so the bell can show what came while the app was closed. Each one can be snoozed (it comes back later as a fresh
// notification) or muted ("don't tell me this again": that kind stops, until it is turned back on under Muted).
// BellLog is the plain logic (JVM-tested in BellTest); Bell does the phone's side.

/** Where a notification came from. */
enum class BellSource { Weather, Nws, Nudge, Reminder, Place }

/**
 * One notification Jarvis sent. [open] is the WidgetNav place a tap opens; [mute] names its kind for "don't tell me this
 * again" (null: it can't be muted, like a reminder you set yourself or a severe alert), [muteLabel] says that kind in words.
 * [nid] is its notification id in the shade. [until] > 0: snoozed until then; [back]: the snoozed copy has gone off.
 */
data class Sent(
    val id: String, val source: BellSource, val title: String, val text: String, val at: Long,
    val open: String? = null, val mute: String? = null, val muteLabel: String = "", val nid: Int = 0,
    val until: Long = 0L, val back: Boolean = false,
) {
    /** When it last showed: a snoozed one comes back to the top when it goes off. */
    val shownAt: Long get() = if (until > 0) maxOf(at, until) else at
}

enum class SnoozeFor(val label: String) { Hour("1 hour"), ThreeHours("3 hours"), Morning("Tomorrow 8 AM") }

object BellLog {
    const val KEEP = 100
    const val KEEP_MS = 14 * 24 * 3_600_000L
    private const val HOUR = 3_600_000L

    /** Adds [s] on top: the same id replaces the old one, and anything past two weeks or the newest 100 goes. */
    fun add(log: List<Sent>, s: Sent, now: Long): List<Sent> =
        (listOf(s) + log.filter { it.id != s.id }).let { prune(it, now) }

    fun prune(log: List<Sent>, now: Long): List<Sent> =
        log.filter { now - it.shownAt < KEEP_MS }.sortedByDescending { it.shownAt }.take(KEEP)

    /** What the bell lists now: newest first, without anything still snoozed. */
    fun visible(log: List<Sent>, now: Long): List<Sent> = log.filter { it.until <= now }.sortedByDescending { it.shownAt }

    /** Snoozed ones whose time has come but whose notification hasn't gone off yet (the phone was off, or the alarm was lost). */
    fun due(log: List<Sent>, now: Long): List<Sent> = log.filter { it.until in 1..now && !it.back }

    fun pending(log: List<Sent>, now: Long): List<Sent> = log.filter { it.until > now && !it.back }

    /** When a snooze ends. Tomorrow 8 AM means the coming 8 AM: before 8 in the morning, that's today. */
    fun until(f: SnoozeFor, now: Long, zone: ZoneId = ZoneId.systemDefault()): Long = when (f) {
        SnoozeFor.Hour -> now + HOUR
        SnoozeFor.ThreeHours -> now + 3 * HOUR
        SnoozeFor.Morning -> {
            val t = Instant.ofEpochMilli(now).atZone(zone)
            val eight = t.toLocalDate().atTime(LocalTime.of(8, 0)).atZone(zone)
            (if (t.isBefore(eight)) eight else eight.plusDays(1)).toInstant().toEpochMilli()
        }
    }

    fun snooze(log: List<Sent>, id: String, until: Long): List<Sent> = log.map { if (it.id == id) it.copy(until = until, back = false) else it }

    /** Mutes [key]: the muted kinds (key to words) gain it, and the log drops everything of that kind. */
    fun mute(log: List<Sent>, muted: Map<String, String>, key: String, label: String): Pair<List<Sent>, Map<String, String>> =
        log.filter { it.mute != key } to (muted + (key to label.ifBlank { key }))

    fun write(log: List<Sent>): String = JSONArray().apply {
        log.forEach { s ->
            put(JSONObject().put("id", s.id).put("src", s.source.name).put("title", s.title).put("text", s.text).put("at", s.at)
                .put("open", s.open ?: "").put("mute", s.mute ?: "").put("ml", s.muteLabel).put("nid", s.nid).put("until", s.until).put("back", s.back))
        }
    }.toString()

    fun read(raw: String?): List<Sent> {
        val a = runCatching { JSONArray(raw ?: return emptyList()) }.getOrNull() ?: return emptyList()
        return (0 until a.length()).mapNotNull { i ->
            val o = a.optJSONObject(i) ?: return@mapNotNull null
            val src = runCatching { BellSource.valueOf(o.optString("src")) }.getOrNull() ?: return@mapNotNull null
            Sent(o.optString("id").ifEmpty { return@mapNotNull null }, src, o.optString("title"), o.optString("text"), o.optLong("at"),
                o.optString("open").ifEmpty { null }, o.optString("mute").ifEmpty { null }, o.optString("ml"), o.optInt("nid"),
                o.optLong("until"), o.optBoolean("back"))
        }
    }

    fun writeMuted(m: Map<String, String>): String = JSONObject().apply { m.forEach { (k, v) -> put(k, v) } }.toString()
    fun readMuted(raw: String?): Map<String, String> {
        val o = runCatching { JSONObject(raw ?: return emptyMap()) }.getOrNull() ?: return emptyMap()
        return o.keys().asSequence().associateWith { o.optString(it) }
    }
}

object Bell {
    private const val PREFS = "jarvis.bell"
    const val CHANNEL = "snoozed"
    private const val ID_BASE = 4600

    /** Bumped on every change, so the open notification centre redraws when a background check adds one. */
    var version by mutableIntStateOf(0)
        private set

    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    fun log(ctx: Context): List<Sent> = BellLog.read(prefs(ctx).getString("log", null))
    fun muted(ctx: Context): Map<String, String> = BellLog.readMuted(prefs(ctx).getString("muted", null))
    fun isMuted(ctx: Context, key: String?): Boolean = key != null && key in muted(ctx)

    @Synchronized private fun change(ctx: Context, f: (List<Sent>) -> List<Sent>) {
        val p = prefs(ctx)
        p.edit().putString("log", BellLog.write(f(BellLog.read(p.getString("log", null))))).apply()
        version++
    }

    /** Keeps a notification that was just put in the shade. */
    fun record(ctx: Context, s: Sent) = runCatching { change(ctx) { BellLog.add(it, s, System.currentTimeMillis()) } }

    /** When the bell was last opened, for its badge: kept, so what came while the app was closed counts as new. */
    fun seen(ctx: Context): Long = prefs(ctx).getLong("seen", 0L)
    fun markSeen(ctx: Context) { prefs(ctx).edit().putLong("seen", System.currentTimeMillis()).apply() }

    fun dismiss(ctx: Context, id: String) = change(ctx) { l -> l.filter { it.id != id } }

    /** Clear all: what is listed goes; snoozed ones still come back. */
    fun clear(ctx: Context) { val now = System.currentTimeMillis(); change(ctx) { l -> l.filter { it.until > now && !it.back } } }

    fun snooze(ctx: Context, id: String, f: SnoozeFor) {
        val s = log(ctx).firstOrNull { it.id == id } ?: return
        val until = BellLog.until(f, System.currentTimeMillis())
        change(ctx) { BellLog.snooze(it, id, until) }
        if (s.nid != 0) ctx.getSystemService(NotificationManager::class.java)?.cancel(s.nid)
        arm(ctx, id, until)
    }

    /** "Don't tell me this again". Returns the words for the kind that was muted, or null when it can't be. */
    @Synchronized fun mute(ctx: Context, id: String): String? {
        val s = log(ctx).firstOrNull { it.id == id } ?: return null
        val key = s.mute ?: return null
        val (log, muted) = BellLog.mute(log(ctx), muted(ctx), key, s.muteLabel)
        prefs(ctx).edit().putString("log", BellLog.write(log)).putString("muted", BellLog.writeMuted(muted)).apply()
        if (s.nid != 0) ctx.getSystemService(NotificationManager::class.java)?.cancel(s.nid)
        version++
        return s.muteLabel.ifBlank { key }
    }

    /** Mutes a kind with no logged notification behind it (a storm alert listed live in the bell). */
    @Synchronized fun muteKey(ctx: Context, key: String, label: String) {
        val (log, muted) = BellLog.mute(log(ctx), muted(ctx), key, label)
        prefs(ctx).edit().putString("log", BellLog.write(log)).putString("muted", BellLog.writeMuted(muted)).apply()
        version++
    }

    /** The key a National Weather Service alert type is muted under. */
    fun nwsKey(event: String) = "nws:" + event.trim().lowercase()

    @Synchronized fun unmute(ctx: Context, key: String) {
        prefs(ctx).edit().putString("muted", BellLog.writeMuted(muted(ctx) - key)).apply()
        version++
    }

    /** Forget everything (the phone was unpaired). */
    fun forget(ctx: Context) {
        val now = System.currentTimeMillis()
        BellLog.pending(log(ctx), now).forEach { ctx.getSystemService(AlarmManager::class.java)?.cancel(alarm(ctx, it.id)) }
        prefs(ctx).edit().clear().apply(); version++
    }

    // ---------- snooze alarms ----------

    private fun alarm(ctx: Context, id: String) = PendingIntent.getBroadcast(ctx, 4600 + (id.hashCode() and 0x3ff),
        Intent(ctx, BellReceiver::class.java).setAction(BellReceiver.FIRE).putExtra("id", id), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)

    private fun arm(ctx: Context, id: String, at: Long) {
        // a five-minute window, like the leave-by alarm: no exact-alarm permission needed
        ctx.getSystemService(AlarmManager::class.java)?.setWindow(AlarmManager.RTC_WAKEUP, at, 5 * 60_000L, alarm(ctx, id))
    }

    /** From each background check: anything whose snooze ran out goes off now, and the rest are set again (alarms don't survive a restart). */
    fun rearm(ctx: Context) {
        val now = System.currentTimeMillis()
        val log = log(ctx)
        BellLog.due(log, now).forEach { fire(ctx, it.id) }
        BellLog.pending(log, now).forEach { arm(ctx, it.id, it.until) }
    }

    /** A snooze ran out: the notification comes back, on its own channel. */
    fun fire(ctx: Context, id: String) {
        val s = log(ctx).firstOrNull { it.id == id && it.until > 0 && !it.back } ?: return
        change(ctx) { l -> l.map { if (it.id == id) it.copy(back = true) else it } }
        if (isMuted(ctx, s.mute) || !LeaveAlarm.allowed(ctx)) return
        val nm = ctx.getSystemService(NotificationManager::class.java) ?: return
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "Snoozed", NotificationManager.IMPORTANCE_DEFAULT).apply {
            description = "Alerts, nudges and reminders you snoozed, back when you asked"
        })
        val nid = ID_BASE + (id.hashCode() and 0x3ff)
        val public = Notification.Builder(ctx, CHANNEL).setSmallIcon(R.drawable.ic_mono).setContentTitle("Jarvis").setContentText("Something you snoozed").build()
        val b = Notification.Builder(ctx, CHANNEL).setSmallIcon(R.drawable.ic_mono).setCategory(Notification.CATEGORY_REMINDER)
            .setContentTitle(s.title).setContentText(s.text).setStyle(Notification.BigTextStyle().bigText(s.text))
            .setShowWhen(true).setAutoCancel(true).setContentIntent(open(ctx, s.open, nid))
            .setVisibility(Notification.VISIBILITY_PRIVATE).setPublicVersion(public)
        change(ctx) { l -> l.map { if (it.id == id) it.copy(nid = nid) else it } }
        actions(ctx, b, s.copy(nid = nid))
        nm.notify(nid, b.build())
    }

    private fun open(ctx: Context, place: String?, code: Int): PendingIntent {
        val i = Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        if (place != null) i.putExtra(WidgetNav.OPEN, place).putExtra(WidgetNav.TOKEN, WidgetNav.token(ctx))
        return PendingIntent.getActivity(ctx, code, i, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    /** The shade's own buttons: Snooze 1 hour, and Don't tell me again where the kind can be muted. */
    fun actions(ctx: Context, b: Notification.Builder, s: Sent): Notification.Builder {
        fun pi(action: String, code: Int) = PendingIntent.getBroadcast(ctx, code, Intent(ctx, BellReceiver::class.java).setAction(action).putExtra("id", s.id),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val code = 5000 + (s.id.hashCode() and 0x3ff) * 2
        b.addAction(Notification.Action.Builder(null, "Snooze 1 hour", pi(BellReceiver.SNOOZE, code)).build())
        if (s.mute != null) b.addAction(Notification.Action.Builder(null, "Don't tell me again", pi(BellReceiver.MUTE, code + 1)).build())
        return b
    }
}

/** The shade's Snooze and Don't tell me again buttons, and snoozes running out. */
class BellReceiver : BroadcastReceiver() {
    companion object { const val FIRE = "ai.jarvis.phone.bell.FIRE"; const val SNOOZE = "ai.jarvis.phone.bell.SNOOZE"; const val MUTE = "ai.jarvis.phone.bell.MUTE" }
    override fun onReceive(ctx: Context, intent: Intent) {
        val id = intent.getStringExtra("id") ?: return
        when (intent.action) {
            FIRE -> Bell.fire(ctx, id)
            SNOOZE -> Bell.snooze(ctx, id, SnoozeFor.Hour)
            MUTE -> Bell.mute(ctx, id)
        }
    }
}
