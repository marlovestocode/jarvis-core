package ai.jarvis.phone

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

// Proactive Jarvis: short nudges at the moment they help, without being asked. They ride on AlertWatch's background check (about
// every 15 minutes, no fingerprint), so they only use what that check can read: the widget read (PC health, home weather) and the
// unlock snapshot (the next leave-by time and its traffic). Nothing here asks the PC for anything new.
//   leave early     the next leave-by is 30 minutes or less away and traffic adds 10+ minutes (the snapshot must be under 90 min old)
//   rain on the way rain is likely (50%+) in the hour you leave, from 90 minutes before
//   PC busy         CPU at 90%+ for about an hour
//   PC hot          CPU or GPU at 90°C+ for about 20 minutes
//   disk full       the PC's drive is 95%+ full
// What AlertWatch, LiveStatus and LeaveAlarm already say (NWS alerts, rain starting, the 45-minute leave countdown, inbox count)
// is not repeated here. Limits: each nudge once (each leave-by time once), the PC ones again only after hours, at least 20 minutes
// between nudges, at most 6 a day, none while the app is open (leave ones excepted), and quiet hours 10 PM to 7 AM (on by default)
// hold everything but a leave nudge less than an hour before you go. One channel, "Jarvis nudges"; the switch is in You.
object Nudges {
    const val CHANNEL = "nudges"
    private const val PREFS = "jarvis.nudges"
    private const val ID = 4400
    private const val MIN = 60_000L
    private const val HOUR = 60 * MIN

    const val GAP_MS = 20 * MIN
    const val PER_DAY = 6
    const val QUIET_FROM = 22   // 10 PM
    const val QUIET_TO = 7      // 7 AM

    enum class Kind(val cooldownMs: Long, val place: String) {
        Leave(0, "do"), Rain(0, "weather"), Busy(3 * HOUR, "pc"), Hot(1 * HOUR, "pc"), Disk(24 * HOUR, "pc")
    }

    /** One nudge: [key] says when it is the same one again (a leave-by time, a kind); [public] is the lock screen's line. */
    data class Nudge(val kind: Kind, val key: String, val title: String, val text: String, val public: String, val urgent: Boolean = false)

    /** One PC reading kept between checks: CPU load (%) and the hotter of CPU and GPU (°C). */
    data class Sample(val at: Long, val load: Int?, val temp: Int?)

    // ---------- the switches (You > Nudges) ----------

    var on by mutableStateOf(true)
        private set
    var quiet by mutableStateOf(true)
        private set

    fun init(ctx: Context) {
        val p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        on = p.getBoolean("on", true)
        quiet = p.getBoolean("quiet", true)
    }

    fun turnOn(ctx: Context, v: Boolean) {
        on = v
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean("on", v).apply()
        if (!v) ctx.getSystemService(NotificationManager::class.java)?.let { nm -> Kind.values().forEach { nm.cancel(ID + it.ordinal) } }
    }

    fun turnQuiet(ctx: Context, v: Boolean) { quiet = v; ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean("quiet", v).apply() }

    // ---------- deciding (plain functions, tested on the JVM) ----------

    /** Keeps the last 90 minutes of readings, oldest first. */
    fun keep(samples: List<Sample>, add: Sample?, now: Long): List<Sample> = (samples + listOfNotNull(add)).filter { now - it.at <= 90 * MIN }.sortedBy { it.at }

    /**
     * Whether [value] held at [min] or more for the whole of the last [windowMs]: the readings reach back that far (10 minutes
     * of slack, the checks drift), no gap between them is over 25 minutes, and none fell below. Three readings at least.
     */
    fun held(samples: List<Sample>, now: Long, windowMs: Long, min: Int, value: (Sample) -> Int?): Boolean {
        val s = samples.filter { now - it.at <= windowMs + 10 * MIN }
        if (s.size < 3 || now - s.first().at < windowMs - 10 * MIN) return false
        if (s.zipWithNext().any { (a, b) -> b.at - a.at > 25 * MIN }) return false
        return s.all { (value(it) ?: return false) >= min }
    }

    /** The nudges this moment calls for, before the limits. */
    fun decide(now: Long, samples: List<Sample>, pc: WidgetFeed.Pc?, pcUp: Boolean, hours: List<WidgetFeed.Hour>,
               leave: WidgetSnapshot.Leave?, snapAt: Long?, leaveHour: Int? = leave?.let { hourAt(it.leaveAt) }): List<Nudge> {
        val out = mutableListOf<Nudge>()
        if (leave != null && leave.leaveAt > now) {
            val inMin = ((leave.leaveAt - now + MIN - 1) / MIN).toInt()
            val where = leave.where.trim().takeIf { it.isNotEmpty() }
            val by = WidgetFeed.clock(leave.leaveAt)
            if (inMin <= 30 && leave.delayMin >= 10 && snapAt != null && now - snapAt <= 90 * MIN)
                out += Nudge(Kind.Leave, "leave|${leave.leaveAt}", "Leave in $inMin min",
                    "Traffic adds ${leave.delayMin} min" + (where?.let { " on the way to $it" } ?: "") + ". Leave by $by.", "Leave in $inMin min", urgent = true)
            val wet = hours.take(4).firstOrNull { it.hour != null && it.hour == leaveHour }?.rain
            if (inMin <= 90 && wet != null && wet >= 50)
                out += Nudge(Kind.Rain, "rain|${leave.leaveAt}", "Rain when you leave",
                    "$wet% chance around ${WidgetFeed.hourWords(leaveHour)}" + (where?.let { " heading to $it" } ?: "") + ". Grab a jacket.", "Rain likely later")
        }
        if (pcUp && pc != null) {
            if (held(samples, now, HOUR, 90) { it.load }) {
                val avg = samples.filter { now - it.at <= HOUR + 10 * MIN }.mapNotNull { it.load }.average().toInt()
                out += Nudge(Kind.Busy, "busy", "Your PC has been at $avg% for an hour", "Something is working it hard. Open PC to see what.", "Your PC is busy")
            }
            if (held(samples, now, 20 * MIN, 90) { it.temp })
                out += Nudge(Kind.Hot, "hot", "Your PC is running hot", "${samples.last().temp}°C for 20 minutes. Check the fans or what's running.", "Your PC is running hot")
            val disk = pc.diskPct
            if (disk != null && disk >= 95)
                out += Nudge(Kind.Disk, "disk", "Your PC's drive is $disk% full", (pc.diskMount.ifBlank { "The main drive" }) + " is almost out of room.", "Your PC's drive is nearly full")
        }
        return out
    }

    /**
     * Which of [wanted] may go now. [sent]: key → when it last went. [today]: how many went today. [lastAny]: when the last one went.
     * [hour]: the hour of day now (0-23). [foreground]: the app is open.
     */
    fun allow(wanted: List<Nudge>, now: Long, hour: Int, sent: Map<String, Long>, today: Int, lastAny: Long, foreground: Boolean,
              quietHours: Boolean, leaveAt: Long?): List<Nudge> {
        val quietNow = quietHours && (hour >= QUIET_FROM || hour < QUIET_TO)
        var count = today
        var last = lastAny
        val out = mutableListOf<Nudge>()
        for (n in wanted.sortedByDescending { it.urgent }) {
            val prev = sent[n.key]
            if (prev != null && (n.kind.cooldownMs == 0L || now - prev < n.kind.cooldownMs)) continue
            val soon = leaveAt != null && leaveAt - now <= HOUR
            if (quietNow && !(n.kind == Kind.Leave && soon)) continue
            if (foreground && n.kind != Kind.Leave) continue
            if (!n.urgent && (count >= PER_DAY || now - last < GAP_MS)) continue
            out += n
            if (!n.urgent) { count++; last = now }
        }
        return out
    }

    private fun hourAt(ms: Long) = java.time.Instant.ofEpochMilli(ms).atZone(java.time.ZoneId.systemDefault()).hour

    // ---------- one check (from AlertWatch.check) ----------

    /** Runs after AlertWatch's widget read. True when a leave-by is close enough that the next check should come sooner. */
    fun check(ctx: Context, feed: WidgetFeed.Feed, foreground: Boolean): Boolean {
        init(ctx)
        val p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val now = System.currentTimeMillis()
        val pc = feed.pc
        val reading = if (feed.fresh && feed.pcUp && pc != null) Sample(now, pc.cpuLoad, listOfNotNull(pc.cpuTemp, pc.gpuTemp).maxOrNull()) else null
        val samples = if (feed.fresh && !feed.pcUp) emptyList() else keep(readSamples(p.getString("samples", "")), reading, now)
        p.edit().putString("samples", samples.joinToString(";") { "${it.at}:${it.load ?: ""}:${it.temp ?: ""}" }).apply()
        val snap = WidgetSnapshot.load(ctx)
        val leave = snap?.leave
        val soon = leave != null && leave.leaveAt - now in 0..(40 * MIN)
        if (!on || !LeaveAlarm.allowed(ctx)) return soon
        // a kind muted from the bell (Bell.kt) is never wanted, so it takes up none of the day's six
        val wanted = decide(now, samples, pc, feed.fresh && feed.pcUp, feed.hours, leave, snap?.at).filterNot { Bell.isMuted(ctx, muteKey(it.kind)) }
        if (wanted.isEmpty()) return soon
        val day = java.time.LocalDate.now().toString()
        val today = if (p.getString("day", "") == day) p.getInt("today", 0) else 0
        val sent = readSent(p.getString("sent", ""))
        val go = allow(wanted, now, java.time.LocalTime.now().hour, sent, today, p.getLong("lastAny", 0L), foreground, quiet, leave?.leaveAt)
        if (go.isEmpty()) return soon
        val nm = ctx.getSystemService(NotificationManager::class.java) ?: return soon
        channel(nm)
        go.forEach { show(ctx, nm, it) }
        Recap.note(ctx, Recap.Did.Nudge, go.size)   // the weekly recap's tally (Recap.kt)
        val keptSent = (sent + go.associate { it.key to now }).filterValues { now - it < 2 * 24 * HOUR }
        p.edit().putString("sent", keptSent.entries.joinToString(";") { "${it.key}=${it.value}" })
            .putString("day", day).putInt("today", today + go.count { !it.urgent }).putLong("lastAny", now).apply()
        return soon
    }

    fun readSamples(s: String?): List<Sample> = s.orEmpty().split(';').mapNotNull { e ->
        val f = e.split(':'); if (f.size != 3) return@mapNotNull null
        Sample(f[0].toLongOrNull() ?: return@mapNotNull null, f[1].toIntOrNull(), f[2].toIntOrNull())
    }

    fun readSent(s: String?): Map<String, Long> = s.orEmpty().split(';').mapNotNull { e ->
        val i = e.lastIndexOf('='); if (i <= 0) null else e.substring(i + 1).toLongOrNull()?.let { e.substring(0, i) to it }
    }.toMap()

    /** Forget the readings and what went (the phone was unpaired). */
    fun clear(ctx: Context) {
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().remove("samples").remove("sent").remove("day").remove("today").remove("lastAny").apply()
        ctx.getSystemService(NotificationManager::class.java)?.let { nm -> Kind.values().forEach { nm.cancel(ID + it.ordinal) } }
    }

    private fun channel(nm: NotificationManager) {
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "Jarvis nudges", NotificationManager.IMPORTANCE_DEFAULT).apply {
            description = "Jarvis speaks up when it helps: leave early for traffic, rain on your way out, your PC working hard or running hot."
        })
    }

    /** The kind a nudge is for "don't tell me this again" (Bell.kt), and that kind in words for the Muted list. */
    fun muteKey(k: Kind) = "nudge:" + k.name.lowercase()
    fun muteLabel(k: Kind) = when (k) {
        Kind.Leave -> "Leave early for traffic"; Kind.Rain -> "Rain on your way out"; Kind.Busy -> "PC working hard"
        Kind.Hot -> "PC running hot"; Kind.Disk -> "PC disk nearly full"
    }

    private fun show(ctx: Context, nm: NotificationManager, n: Nudge) {
        val i = Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            .putExtra(WidgetNav.OPEN, n.kind.place).putExtra(WidgetNav.TOKEN, WidgetNav.token(ctx))
        val open = PendingIntent.getActivity(ctx, 40 + n.kind.ordinal, i, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        // the lock screen shows only the plain line: never the place you're going
        val public = Notification.Builder(ctx, CHANNEL).setSmallIcon(R.drawable.ic_mono).setContentTitle(n.public).build()
        val b = Notification.Builder(ctx, CHANNEL).setSmallIcon(R.drawable.ic_mono)
            .setCategory(if (n.kind == Kind.Leave) Notification.CATEGORY_REMINDER else Notification.CATEGORY_RECOMMENDATION)
            .setContentTitle(n.title).setContentText(n.text).setStyle(Notification.BigTextStyle().bigText(n.text))
            .setShowWhen(true).setAutoCancel(true).setContentIntent(open)
            .setVisibility(Notification.VISIBILITY_PRIVATE).setPublicVersion(public)
        if (n.kind == Kind.Leave || n.kind == Kind.Rain) WidgetSnapshot.load(ctx)?.leave?.let { b.setTimeoutAfter((it.leaveAt + 10 * MIN - System.currentTimeMillis()).coerceAtLeast(MIN)) }
        val sent = Sent("nudge:${n.key}", BellSource.Nudge, n.title, n.text, System.currentTimeMillis(), n.kind.place, muteKey(n.kind), muteLabel(n.kind), ID + n.kind.ordinal)
        Bell.actions(ctx, b, sent)
        nm.notify(ID + n.kind.ordinal, b.build())
        Bell.record(ctx, sent)
    }
}
