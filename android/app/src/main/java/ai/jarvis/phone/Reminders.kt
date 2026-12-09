package ai.jarvis.phone

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationManager
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject
import kotlin.coroutines.resume

// Smart reminders: "remind me to take the trash out when I get home", "let me know when it stops raining". They live on this
// phone only (prefs "jarvis.reminders"), and so does home: a point you set by standing there, never sent to the PC.
//   get home / leave home   a proximity alert on home (LocationManager, no Google services) plus a look at where the phone is
//                           on each AlertWatch check (~15 min). Hysteresis keeps a walk to the mailbox from firing it.
//   rain stops / rain coming  the home weather AlertWatch already reads with the widget key (WidgetFeed), on the same checks.
// Each reminder goes off once, as a notification on its own channel (Reminders), and is then gone. The lock screen's public
// version says only "Jarvis reminder"; the words show once the phone is unlocked.
object Reminders {
    enum class On(val key: String, val words: String, val label: String, val fact: String) {
        Home("home", "when you get home", "Get home", "You're home"),
        Leave("leave", "when you leave home", "Leave home", "You just left home"),
        Dry("dry", "when the rain stops at home", "Rain stops", "The rain has stopped at home"),
        Rain("rain", "when rain is on the way at home", "Rain coming", "Rain is on the way at home");
        val place get() = this == Home || this == Leave
        companion object { fun of(k: String) = entries.firstOrNull { it.key == k } }
    }

    data class Reminder(val id: Long, val text: String, val on: On, val at: Long) {
        /** What the notification and the list say: your words, else what happened ("The rain has stopped at home"). */
        val title get() = text.ifBlank { on.fact }
    }
    data class Parsed(val text: String, val on: On)

    const val CHANNEL = "reminders"
    private const val PREFS = "jarvis.reminders"
    private const val ID_BASE = 4400
    const val RADIUS_M = 150f
    private const val OUT_M = 300f   // past this you have left; between the two, the last answer stands
    private const val MAX = 30

    // ---------- understanding what was said ----------

    private val ASK = Regex("""\b(?:remind me|ping me|notify me|let me know)\b""", RegexOption.IGNORE_CASE)
    private const val WHEN = """(?:when|once|as soon as|after)"""
    private val TRIGGERS: List<Pair<On, Regex>> = listOf(
        On.Dry to Regex("""\b$WHEN (?:it|the rain) (?:stops(?: raining)?|let'?s up|lets up|clears up|is over|ends)\b|\b(?:when|once) it(?:'s| is) (?:dry|not raining)(?: anymore)?\b""", RegexOption.IGNORE_CASE),
        On.Rain to Regex("""\b(?:when|if|before|once) (?:it(?:'s| is| will|'ll)? (?:about to |going to |gonna )?(?:starts? (?:to )?)?rain(?:s|ing)?|(?:the )?rain(?:'s| is)? (?:coming|on the way|close|near|here))\b""", RegexOption.IGNORE_CASE),
        On.Leave to Regex("""\b$WHEN i(?:'m| am)? (?:leave|leaving|head out(?: of)?|get out of)(?: (?:the |my )?(?:home|house|place))?(?=\s*(?:$|[,.!?]|(?:remind|to|and|so)\b))""", RegexOption.IGNORE_CASE),
        On.Home to Regex("""\b$WHEN i(?:'m| am| get| got| arrive| make it| come| go)?(?: back)? (?:(?:at )?home|to (?:the )?house|to my place)\b""", RegexOption.IGNORE_CASE),
    )
    private val LEAD = Regex("""^(?:to|that i (?:need to|have to|should)|that|about|i need to|i have to)\s+""", RegexOption.IGNORE_CASE)

    /**
     * A reminder in [said], or null when it is not one this phone keeps (it goes to Jarvis on the PC as before). Needs both an
     * ask ("remind me", "let me know"...) and a trigger it knows. "Let me know when..." keeps no words of its own.
     */
    fun parse(said: String): Parsed? {
        val s = said.trim()
        val ask = ASK.find(s) ?: return null
        val (on, m) = TRIGGERS.firstNotNullOfOrNull { (on, re) -> re.find(s)?.let { on to it } } ?: return null
        if (!ask.value.equals("remind me", true)) return Parsed("", on)
        // the words: what is left once the ask, what came before it ("Jarvis, can you") and the trigger are gone
        val cut = s.removeRange(m.range)
        val after = cut.substring(cut.lowercase().indexOf("remind me").let { if (it < 0) 0 else it + "remind me".length })
        var t = after.replace(Regex("""\s+"""), " ").trim().trim(',', '.', '!', '?', ' ')
        t = t.replace(Regex("""^(?:please\s+)""", RegexOption.IGNORE_CASE), "").replace(LEAD, "")
        t = t.replace(Regex("""\s*(?:,|\bplease\b|\bthanks\b|\bjarvis\b)+\s*$""", RegexOption.IGNORE_CASE), "").trim().trim(',', '.', '!', '?', ' ')
        return Parsed(t.replaceFirstChar { it.uppercase() }.take(200), on)
    }

    // ---------- deciding (no Android here, so the tests run on the JVM) ----------

    private val WET = Regex("""rain|shower|drizzle|storm|thunder|sleet""", RegexOption.IGNORE_CASE)
    fun wetNow(cond: String) = WET.containsMatchIn(cond)
    /** Dry now and the next hour under 30%. */
    fun dry(cond: String, hours: List<WidgetFeed.Hour>) = !wetNow(cond) && hours.take(2).all { (it.rain ?: 0) < 30 }
    /** Raining now, or 60% or more in this hour or the next (what AlertWatch calls rain soon). */
    fun wet(cond: String, hours: List<WidgetFeed.Hour>) = wetNow(cond) || hours.take(2).any { (it.rain ?: 0) >= 60 }

    fun weatherDue(list: List<Reminder>, cond: String, hours: List<WidgetFeed.Hour>): List<Reminder> {
        val dry = dry(cond, hours); val wet = wet(cond, hours)
        return list.filter { (it.on == On.Dry && dry) || (it.on == On.Rain && wet) }
    }

    /** At home or not, from how far the phone is from home. [was]: the last answer (null: never known). */
    fun inside(distM: Float, was: Boolean?): Boolean = when {
        distM <= RADIUS_M -> true
        distM >= OUT_M -> false
        else -> was ?: (distM < (RADIUS_M + OUT_M) / 2)
    }

    /** Which place reminders go off when home went from [was] to [now]. Unknown before: nothing (it is only learned). */
    fun placeDue(list: List<Reminder>, was: Boolean?, now: Boolean): List<Reminder> = when {
        was == null || was == now -> emptyList()
        now -> list.filter { it.on == On.Home }
        else -> list.filter { it.on == On.Leave }
    }

    /** What Jarvis says back when one is made. */
    fun reply(r: Reminder, homeSet: Boolean, canPlace: Boolean, dryNow: Boolean?): String {
        val what = if (r.text.isBlank()) "I'll let you know ${r.on.words}" else "I'll remind you to ${r.text.replaceFirstChar { it.lowercase() }} ${r.on.words}"
        val extra = when {
            r.on.place && !homeSet -> " Set your home first: Ops, then Reminders, then Set home here, while you're at home."
            r.on.place && !canPlace -> " For this, Jarvis needs location set to \"Allow all the time\". Ops, then Reminders has the button."
            r.on == On.Dry && dryNow == true -> " It already looks dry at home, so this will go off at the next check, within about 15 minutes."
            r.on == On.Rain && dryNow == false -> " It looks wet at home already, so this will go off at the next check."
            else -> ""
        }
        return "Got it. $what.$extra It stays on this phone."
    }

    // ---------- the store ----------

    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun all(ctx: Context): List<Reminder> = decode(prefs(ctx).getString("list", null))

    fun decode(raw: String?): List<Reminder> {
        val a = runCatching { JSONArray(raw ?: return emptyList()) }.getOrNull() ?: return emptyList()
        return (0 until a.length()).mapNotNull { a.optJSONObject(it) }.mapNotNull { o ->
            On.of(o.optString("on"))?.let { Reminder(o.optLong("id"), o.optString("text"), it, o.optLong("at")) }
        }
    }
    fun encode(list: List<Reminder>): String = JSONArray(list.map { JSONObject().put("id", it.id).put("text", it.text).put("on", it.on.key).put("at", it.at) }).toString()

    private fun save(ctx: Context, list: List<Reminder>) {
        prefs(ctx).edit().putString("list", encode(list.takeLast(MAX))).apply()
        listeners.forEach { it() }
    }

    /** Screens that show the list (the Ops pane) refresh through this. */
    val listeners = mutableListOf<() -> Unit>()

    fun add(ctx: Context, p: Parsed, now: Long = System.currentTimeMillis()): Reminder {
        val r = Reminder(now, p.text, p.on, now)
        save(ctx, all(ctx) + r)
        arm(ctx)
        Recap.note(ctx, Recap.Did.ReminderSet)   // the weekly recap's tally (Recap.kt)
        return r
    }

    fun remove(ctx: Context, id: Long) { save(ctx, all(ctx).filterNot { it.id == id }); arm(ctx) }

    /** Undo of a delete: the same reminder back (same id, so it is never doubled). */
    fun restore(ctx: Context, r: Reminder) { save(ctx, putBack(all(ctx), r)); arm(ctx) }
    fun putBack(list: List<Reminder>, r: Reminder): List<Reminder> = if (list.any { it.id == r.id }) list else (list + r).sortedBy { it.at }

    /** Makes one from what was said, and the words to say back; null when it isn't a reminder this phone keeps. */
    fun fromChat(ctx: Context, said: String): String? {
        val p = parse(said) ?: return null
        val r = add(ctx, p)
        val feed = ctx.getSharedPreferences("jarvis.widget", Context.MODE_PRIVATE).getString("raw", null)
            ?.let { runCatching { WidgetFeed.parse(JSONObject(it), null, false) }.getOrNull() }
        return reply(r, home(ctx) != null, canPlace(ctx), feed?.let { dry(it.cond, it.hours) })
    }

    fun home(ctx: Context): Pair<Double, Double>? {
        val p = prefs(ctx)
        val lat = p.getString("homeLat", null)?.toDoubleOrNull() ?: return null
        val lon = p.getString("homeLon", null)?.toDoubleOrNull() ?: return null
        return lat to lon
    }

    /** Home is where the phone is now. Returns false when no location could be had. */
    suspend fun setHomeHere(ctx: Context): Boolean {
        val loc = locate(ctx, 8000) ?: return false
        prefs(ctx).edit().putString("homeLat", loc.latitude.toString()).putString("homeLon", loc.longitude.toString()).putBoolean("atHome", true).apply()
        arm(ctx)
        listeners.forEach { it() }
        return true
    }

    /** Undo of Forget: home back where it was (in or out is learned again on the next check). */
    fun putHome(ctx: Context, home: Pair<Double, Double>) {
        prefs(ctx).edit().putString("homeLat", home.first.toString()).putString("homeLon", home.second.toString()).apply()
        arm(ctx)
        listeners.forEach { it() }
    }

    fun clearHome(ctx: Context) {
        prefs(ctx).edit().remove("homeLat").remove("homeLon").remove("atHome").apply()
        arm(ctx)
        listeners.forEach { it() }
    }

    // ---------- location ----------

    fun canLocate(ctx: Context) = ctx.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
        ctx.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
    /** Place reminders work while the app is closed only with "Allow all the time". */
    fun canPlace(ctx: Context) = canLocate(ctx) && ctx.checkSelfPermission(Manifest.permission.ACCESS_BACKGROUND_LOCATION) == PackageManager.PERMISSION_GRANTED

    private suspend fun locate(ctx: Context, timeoutMs: Long): Location? {
        if (!canLocate(ctx)) return null
        val lm = ctx.getSystemService(LocationManager::class.java) ?: return null
        val fine = ctx.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
        val prov = when {
            lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER) -> LocationManager.NETWORK_PROVIDER
            fine && lm.isProviderEnabled(LocationManager.GPS_PROVIDER) -> LocationManager.GPS_PROVIDER
            else -> null
        }
        val fresh = prov?.let { pv -> runCatching {
            withTimeoutOrNull(timeoutMs) {
                kotlinx.coroutines.suspendCancellableCoroutine<Location?> { k ->
                    val cancel = android.os.CancellationSignal()
                    k.invokeOnCancellation { cancel.cancel() }
                    lm.getCurrentLocation(pv, cancel, ctx.mainExecutor) { k.resume(it) }
                }
            }
        }.getOrNull() }
        val last = runCatching { listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER).mapNotNull { lm.getLastKnownLocation(it) }.maxByOrNull { it.time } }.getOrNull()
        return fresh ?: last?.takeIf { System.currentTimeMillis() - it.time < 15 * 60_000 }
    }

    private fun distance(loc: Location, home: Pair<Double, Double>): Float {
        val out = FloatArray(1)
        Location.distanceBetween(loc.latitude, loc.longitude, home.first, home.second, out)
        return out[0]
    }

    private fun atHome(ctx: Context): Boolean? = prefs(ctx).let { if (it.contains("atHome")) it.getBoolean("atHome", false) else null }

    /** A new answer to "is the phone at home": fires what it should and keeps it. */
    fun placeIs(ctx: Context, now: Boolean) {
        val was = atHome(ctx)
        prefs(ctx).edit().putBoolean("atHome", now).apply()
        val due = placeDue(all(ctx), was, now)
        if (due.isNotEmpty()) fire(ctx, due)
    }

    /** Where the phone is, against home (AlertWatch's check, and right after a place reminder is made). */
    suspend fun checkPlace(ctx: Context) {
        val home = home(ctx) ?: return
        if (all(ctx).none { it.on.place }) return
        val loc = locate(ctx, 20_000) ?: return
        if (loc.accuracy > OUT_M) return   // too rough to say either way
        placeIs(ctx, inside(distance(loc, home), atHome(ctx)))
    }

    /** The home weather from the widget read (AlertWatch's check). */
    fun checkWeather(ctx: Context, feed: WidgetFeed.Feed) {
        if (!feed.fresh) return
        val due = weatherDue(all(ctx), feed.cond, feed.hours)
        if (due.isNotEmpty()) fire(ctx, due)
    }

    private fun alertIntent(ctx: Context, flags: Int) = PendingIntent.getBroadcast(ctx, 4401,
        Intent(ctx, ReminderReceiver::class.java).setAction("ai.jarvis.phone.HOME"), flags)

    /**
     * The proximity alert on home, set while a place reminder waits (and taken off when none does). Android drops these on a
     * restart; the app and every AlertWatch check set it again. Mutable: Android adds whether you went in or out.
     */
    @android.annotation.SuppressLint("MissingPermission")
    fun arm(ctx: Context) {
        val lm = ctx.getSystemService(LocationManager::class.java) ?: return
        alertIntent(ctx, PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_MUTABLE)?.let { runCatching { lm.removeProximityAlert(it) }; it.cancel() }
        val home = home(ctx) ?: return
        if (all(ctx).none { it.on.place }) return
        if (ctx.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) return
        runCatching { lm.addProximityAlert(home.first, home.second, RADIUS_M, -1, alertIntent(ctx, PendingIntent.FLAG_MUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)) }
    }

    // ---------- going off ----------

    private fun fire(ctx: Context, due: List<Reminder>) {
        val ids = due.map { it.id }.toSet()
        save(ctx, all(ctx).filterNot { it.id in ids })
        arm(ctx)
        Recap.note(ctx, Recap.Did.ReminderFired, due.size)
        if (!LeaveAlarm.allowed(ctx)) return
        val nm = ctx.getSystemService(NotificationManager::class.java) ?: return
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "Reminders", NotificationManager.IMPORTANCE_HIGH).apply {
            description = "Reminders you set for when you get home, leave home, or the rain starts or stops"
        })
        for (r in due) {
            val open = PendingIntent.getActivity(ctx, 15, Intent(ctx, MainActivity::class.java)
                .putExtra(WidgetNav.OPEN, "reminders").putExtra(WidgetNav.TOKEN, WidgetNav.token(ctx))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            val public = Notification.Builder(ctx, CHANNEL).setSmallIcon(R.drawable.ic_mono).setContentTitle("Jarvis reminder").build()
            val nid = ID_BASE + (r.id.hashCode() and 0x3ff)
            val text = if (r.text.isBlank()) "Jarvis reminder" else r.on.fact
            val b = Notification.Builder(ctx, CHANNEL).setSmallIcon(R.drawable.ic_mono)
                .setCategory(Notification.CATEGORY_REMINDER).setContentTitle(r.title)
                .setContentText(text)
                .setShowWhen(true).setAutoCancel(true).setContentIntent(open)
                .setVisibility(Notification.VISIBILITY_PRIVATE).setPublicVersion(public)
            // in the bell (Bell.kt) with snooze; a reminder you set yourself has no "don't tell me again"
            val sent = Sent("rem:${r.id}", BellSource.Reminder, r.title, text, System.currentTimeMillis(), "reminders", nid = nid)
            nm.notify(nid, Bell.actions(ctx, b, sent).build())
            Bell.record(ctx, sent)
        }
    }
}

/** The proximity alert on home: Android says whether the phone went in or out. */
class ReminderReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        if (!intent.hasExtra(LocationManager.KEY_PROXIMITY_ENTERING)) return
        Reminders.placeIs(ctx, intent.getBooleanExtra(LocationManager.KEY_PROXIMITY_ENTERING, false))
    }
}
