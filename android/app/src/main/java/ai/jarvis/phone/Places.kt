package ai.jarvis.phone

import android.Manifest
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationManager
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject

// ============================== places ==============================
// The places you saved (home, the gym, the store...) and which one the phone is at now. Context cards (ContextCards.kt) and
// smart reminders both read this one layer. Everything stays on the phone: places are kept in this app's own storage (no
// backup, android:allowBackup=false), and no location is sent to the PC. No Google Play services: Android's own
// LocationManager, with the low-power network and passive fixes.

enum class PlaceKind(val id: String, val label: String) {
    Home("home", "Home"), Work("work", "Work"), Gym("gym", "Gym"), Store("store", "Store"), Other("other", "Other");

    companion object {
        /** Stored ids are these literal words; smart reminders look for "home". */
        fun of(id: String?) = entries.firstOrNull { it.id == id } ?: Other
        private fun has(pattern: String, s: String) = Regex(pattern, RegexOption.IGNORE_CASE).containsMatchIn(s)
        /** A kind from the name you typed, so "Kroger" is a store and "Planet Fitness" a gym. */
        fun guess(name: String): PlaceKind = when {
            has("""\b(home|house|apartment|apt)\b""", name) -> Home
            has("""gym|fitness|workout|ymca|crossfit|yoga|\bpool\b""", name) -> Gym
            has("""\b(work|office|job|school|campus|shop floor)\b""", name) -> Work
            has("""store|market|grocer|kroger|walmart|target|costco|aldi|publix|\bh-?e-?b\b|meijer|safeway|trader joe|whole foods|sam'?s club|food lion|wegmans|sprouts|winco|giant""", name) -> Store
            else -> Other
        }
    }
}

/** A saved place. notify: a quiet notification when you arrive (on for stores, so the list is there at the door). */
data class Place(
    val id: String, val name: String, val kind: PlaceKind, val lat: Double, val lon: Double,
    val radiusM: Int = PlaceMath.DEFAULT_RADIUS, val note: String = "", val notify: Boolean = kind == PlaceKind.Store,
)

/** Where the phone is, as last worked out: the place (null: none of them) and since when. */
data class Presence(val placeId: String?, val since: Long)

/** An arrival (entered) or a leaving. */
data class PlaceEvent(val place: Place, val entered: Boolean)

/** The arithmetic, kept free of Android so the JVM tests can run it. */
object PlaceMath {
    const val DEFAULT_RADIUS = 150
    val RADII = listOf(100, 200, 400)
    /** A fix vaguer than this can't tell an arrival from a drive past. */
    const val MAX_ACCURACY_M = 250f

    fun distanceM(lat1: Double, lon1: Double, lat2: Double, lon2: Double): Double {
        val r = 6_371_000.0
        val dLat = Math.toRadians(lat2 - lat1); val dLon = Math.toRadians(lon2 - lon1)
        val a = kotlin.math.sin(dLat / 2).let { it * it } +
            kotlin.math.cos(Math.toRadians(lat1)) * kotlin.math.cos(Math.toRadians(lat2)) * kotlin.math.sin(dLon / 2).let { it * it }
        return 2 * r * kotlin.math.asin(kotlin.math.sqrt(a.coerceIn(0.0, 1.0)))
    }

    private fun d(p: Place, lat: Double, lon: Double) = distanceM(p.lat, p.lon, lat, lon)

    /** The place this fix is in: the nearest whose circle holds it, with a little slack for a vague fix. */
    fun inside(places: List<Place>, lat: Double, lon: Double, accuracy: Float): Place? =
        places.map { it to d(it, lat, lon) }.filter { (p, dist) -> dist <= p.radiusM + kotlin.math.min(accuracy, 50f) }.minByOrNull { it.second }?.first

    /** Gone from p only when even the near edge of the fix is well outside, so a fix wobbling at the edge doesn't leave and arrive again. */
    fun left(p: Place, lat: Double, lon: Double, accuracy: Float): Boolean = d(p, lat, lon) - accuracy > p.radiusM * 1.5 + 50

    /** One fix in: where the phone is now, and the arrivals and leavings that makes. */
    fun step(places: List<Place>, cur: Presence, lat: Double, lon: Double, accuracy: Float, now: Long): Pair<Presence, List<PlaceEvent>> {
        if (accuracy > MAX_ACCURACY_M) return cur to emptyList()
        val at = places.firstOrNull { it.id == cur.placeId }
        if (at != null && !left(at, lat, lon, accuracy)) return cur to emptyList()
        val next = inside(places, lat, lon, accuracy)
        if (next == null && at == null) return (if (cur.placeId == null) cur else Presence(null, now)) to emptyList()
        val events = listOfNotNull(at?.let { PlaceEvent(it, false) }, next?.let { PlaceEvent(it, true) })
        return Presence(next?.id, now) to events
    }

    fun toJson(list: List<Place>): String = JSONArray(list.map {
        JSONObject().put("id", it.id).put("name", it.name).put("kind", it.kind.id).put("lat", it.lat).put("lon", it.lon)
            .put("r", it.radiusM).put("note", it.note).put("notify", it.notify)
    }).toString()

    fun fromJson(s: String?): List<Place> = runCatching {
        val a = JSONArray(s ?: return emptyList())
        (0 until a.length()).mapNotNull { a.optJSONObject(it) }.mapNotNull { j ->
            val lat = j.optDouble("lat"); val lon = j.optDouble("lon")
            if (lat.isNaN() || lon.isNaN() || j.optString("id").isBlank()) null
            else Place(j.optString("id"), j.optString("name").ifBlank { "Place" }, PlaceKind.of(j.optString("kind")), lat, lon,
                j.optInt("r", DEFAULT_RADIUS).coerceIn(50, 2000), j.optString("note"), j.optBoolean("notify", false))
        }
    }.getOrDefault(emptyList())

    /** A name for a new place: Home first, then the kinds not saved yet, then "Place 2", "Place 3". */
    fun suggestName(saved: List<Place>): Pair<String, PlaceKind> {
        val have = saved.map { it.kind }.toSet()
        listOf(PlaceKind.Home, PlaceKind.Work, PlaceKind.Gym, PlaceKind.Store).firstOrNull { it !in have }?.let { return (if (it == PlaceKind.Store) "Grocery store" else it.label) to it }
        var n = saved.size + 1
        while (saved.any { it.name == "Place $n" }) n++
        return "Place $n" to PlaceKind.Other
    }
}

/** Something that wants to hear about arrivals and leavings. */
fun interface PlaceListener { fun onPlace(ctx: Context, place: Place, entered: Boolean) }

object PlaceEvents {
    /**
     * A fixed list, not one screens add to: the receiver can start with the app closed, in a fresh process, and must still
     * reach every listener. Smart reminders add theirs here.
     */
    private val listeners: List<PlaceListener> = listOf(ContextNotify)
    fun fire(ctx: Context, e: PlaceEvent) = listeners.forEach { l -> runCatching { l.onPlace(ctx, e.place, e.entered) } }
}

object Places {
    private const val PREFS = "jarvis.places"
    /** Bumped on every change, so screens reading places or presence redraw. */
    var version by mutableIntStateOf(0)
        private set

    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    fun all(ctx: Context): List<Place> = PlaceMath.fromJson(prefs(ctx).getString("places", null))

    fun save(ctx: Context, list: List<Place>) {
        val p = prefs(ctx)
        val wasEmpty = PlaceMath.fromJson(p.getString("places", null)).isEmpty()
        val e = p.edit().putString("places", PlaceMath.toJson(list))
        // a deleted place can't be where you are
        if (list.none { it.id == p.getString("at", null) }) e.remove("at").remove("since")
        e.apply()
        version++
        // the watch only cares whether there is anything to watch for; renaming a place doesn't restart it
        if (wasEmpty != list.isEmpty()) PlaceWatch.sync(ctx)
    }
    fun upsert(ctx: Context, place: Place) = save(ctx, all(ctx).filter { it.id != place.id } + place)
    fun remove(ctx: Context, id: String) = save(ctx, all(ctx).filter { it.id != id })

    fun presence(ctx: Context): Presence = prefs(ctx).let { Presence(it.getString("at", null), it.getLong("since", 0L)) }
    /** The saved place the phone is at now, with since when; null when it's at none of them. */
    fun here(ctx: Context): Pair<Place, Long>? { val pr = presence(ctx); return all(ctx).firstOrNull { it.id == pr.placeId }?.let { it to pr.since } }

    /** One fix in: saves where the phone is and tells the listeners what changed. */
    @Synchronized fun feed(ctx: Context, loc: Location) {
        val places = all(ctx)
        if (places.isEmpty()) return
        val cur = presence(ctx)
        val (next, events) = PlaceMath.step(places, cur, loc.latitude, loc.longitude, if (loc.hasAccuracy()) loc.accuracy else 100f, System.currentTimeMillis())
        if (next != cur) { prefs(ctx).edit().putString("at", next.placeId).putLong("since", next.since).apply(); version++ }
        events.forEach { PlaceEvents.fire(ctx, it) }
    }
}

/** Keeps a low-power watch on where the phone is, for arrivals while the app is closed, and takes a fix when the app asks. */
object PlaceWatch {
    private const val ACTION_FIX = "ai.jarvis.phone.PLACE_FIX"

    fun canLocate(ctx: Context) = granted(ctx, Manifest.permission.ACCESS_FINE_LOCATION) || granted(ctx, Manifest.permission.ACCESS_COARSE_LOCATION)
    /** "Allow all the time": needed for arrivals while the app is closed. Without it the card still shows when you open the app. */
    fun inBackground(ctx: Context) = granted(ctx, Manifest.permission.ACCESS_BACKGROUND_LOCATION)
    private fun granted(ctx: Context, p: String) = ctx.checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED

    // mutable: the location manager puts the fix into it
    private fun pending(ctx: Context) = PendingIntent.getBroadcast(ctx, 41, Intent(ctx, PlaceWatchReceiver::class.java).setAction(ACTION_FIX),
        PendingIntent.FLAG_MUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)

    /** Starts or stops the watch to match: places saved, and location allowed all the time. */
    fun sync(ctx: Context) {
        val lm = ctx.getSystemService(LocationManager::class.java) ?: return
        val pi = pending(ctx)
        runCatching { lm.removeUpdates(pi) }
        if (Places.all(ctx).isEmpty() || !canLocate(ctx) || !inBackground(ctx)) return
        // passive: fixes other apps asked for, free; network: Wi-Fi and cell, a few times an hour at most in the background
        runCatching { lm.requestLocationUpdates(LocationManager.PASSIVE_PROVIDER, 60_000L, 25f, pi) }
        runCatching { if (lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) lm.requestLocationUpdates(LocationManager.NETWORK_PROVIDER, 4 * 60_000L, 50f, pi) }
    }

    /** A fix now, while the app is open: a fresh one (up to 5 s), else one under 10 minutes old. */
    suspend fun fixNow(ctx: Context): Location? {
        if (!canLocate(ctx)) return null
        val lm = ctx.getSystemService(LocationManager::class.java) ?: return null
        val fine = granted(ctx, Manifest.permission.ACCESS_FINE_LOCATION)
        val prov = if (fine && lm.isProviderEnabled(LocationManager.GPS_PROVIDER)) LocationManager.GPS_PROVIDER else LocationManager.NETWORK_PROVIDER
        val fresh = runCatching {
            withTimeoutOrNull(5000) {
                kotlinx.coroutines.suspendCancellableCoroutine<Location?> { k ->
                    val cancel = android.os.CancellationSignal()
                    k.invokeOnCancellation { cancel.cancel() }
                    lm.getCurrentLocation(prov, cancel, ctx.mainExecutor) { k.resume(it) { } }
                }
            }
        }.getOrNull()
        val loc = fresh ?: runCatching { listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER).mapNotNull { lm.getLastKnownLocation(it) }.maxByOrNull { it.time } }.getOrNull()
        return loc?.takeIf { System.currentTimeMillis() - it.time < 10 * 60_000 }
    }

    internal fun fixOf(intent: Intent): Location? =
        if (android.os.Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(LocationManager.KEY_LOCATION_CHANGED, Location::class.java)
        else @Suppress("DEPRECATION") intent.getParcelableExtra(LocationManager.KEY_LOCATION_CHANGED)
}

/** Fixes from the watch, and the phone restarting or the app updating (the watch is set up again). */
class PlaceWatchReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        when (intent.action) {
            Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED -> PlaceWatch.sync(ctx)
            else -> PlaceWatch.fixOf(intent)?.let { Places.feed(ctx, it) }
        }
    }
}
