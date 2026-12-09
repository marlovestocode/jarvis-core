package ai.jarvis.phone

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

// The PC's music on the phone (2026-12-08; PC side src/core/phone/music.js). The music keeps playing on the PC: the phone builds its
// own player from what the PC says is playing (MusicService: an Android media session for the lock screen, the Now Bar and the volume
// keys; MusicScreen: the full page with synced lyrics). Lock-screen controls must work while Jarvis is locked, like any music app's, so
// every music call uses a music pass from the widget key (no fingerprint; it opens nothing but the music routes, from this phone only,
// for 30 minutes). The owner's phone only: the PC answers 403 to a resident's.
object PcMusic {
    data class Track(val id: String, val title: String, val artist: String, val album: String, val art: String?, val duration: Double?)
    data class Next(val title: String, val artist: String)
    data class Now(
        val source: String?, val app: String, val playing: Boolean, val track: Track?, val position: Double?,
        /** When this was read, on the phone's clock: the position is extrapolated from here while it plays. */
        val at: Long,
        val volume: Double?, val muted: Boolean?, val like: String?, val repeat: String?, val next: List<Next>,
        val canSeek: Boolean, val canLike: Boolean, val canRepeat: Boolean, val canShuffle: Boolean, val sig: String,
    ) {
        /** Seconds into the song at [now] (phone clock), never past its end. */
        fun positionAt(now: Long): Double? {
            val p = position ?: return null
            val moved = if (playing) p + (now - at).coerceAtLeast(0) / 1000.0 else p
            return track?.duration?.let { moved.coerceAtMost(it) } ?: moved
        }
        val liked get() = like == "LIKE"
        /** "YouTube Music" or the player's name ("Spotify"). */
        val from get() = app.ifBlank { "your PC" }
    }
    data class Line(val t: Long, val text: String)
    data class Lyrics(val ok: Boolean, val id: String, val lines: List<Line>, val plain: String, val reason: String)

    /** Image hosts the art may come from (the same list as the PC's): the phone fetches nothing else for a song. */
    private val ART = Regex("^https://(i\\.ytimg\\.com|lh3\\.googleusercontent\\.com|yt3\\.ggpht\\.com)/")
    fun artOk(url: String?): Boolean = url != null && url.length <= 400 && ART.containsMatchIn(url)

    private fun JSONObject.str(k: String) = if (!has(k) || isNull(k)) "" else optString(k, "")
    private fun JSONObject.dbl(k: String): Double? = if (has(k) && !isNull(k)) optDouble(k).takeIf { !it.isNaN() } else null
    private fun JSONObject.bool(k: String): Boolean? = if (has(k) && !isNull(k)) optBoolean(k) else null

    fun parse(j: JSONObject, receivedAt: Long): Now {
        val t = j.optJSONObject("track")
        val track = t?.let { Track(it.str("id"), it.str("title"), it.str("artist"), it.str("album"), it.str("art").takeIf(::artOk), it.dbl("duration")?.takeIf { d -> d > 0 }) }
            ?.takeIf { it.title.isNotBlank() }
        val n = j.optJSONArray("next")
        val next = if (n == null) emptyList() else (0 until n.length()).mapNotNull { n.optJSONObject(it) }.map { Next(it.str("title"), it.str("artist")) }.filter { it.title.isNotBlank() }
        val can = j.optJSONObject("can") ?: JSONObject()
        return Now(
            j.str("source").ifBlank { null }, j.str("app"), j.optBoolean("playing") && track != null, track, j.dbl("position"), receivedAt,
            j.dbl("volume")?.coerceIn(0.0, 1.0), j.bool("muted"), j.str("like").ifBlank { null }, j.str("repeat").ifBlank { null }, next,
            can.optBoolean("seek"), can.optBoolean("like"), can.optBoolean("repeat"), can.optBoolean("shuffle"), j.str("sig"),
        )
    }

    fun parseLyrics(j: JSONObject): Lyrics {
        val a = j.optJSONArray("lines")
        val lines = if (a == null) emptyList() else (0 until a.length()).mapNotNull { a.optJSONObject(it) }.map { Line(it.optLong("t"), it.str("text")) }.sortedBy { it.t }
        return Lyrics(j.optBoolean("ok"), j.str("id"), lines, j.str("plain"), j.str("reason"))
    }

    /** The line being sung at [ms] into the song: the last one that has started, -1 before the first. */
    fun lineAt(lines: List<Line>, ms: Long): Int {
        var lo = 0; var hi = lines.size - 1; var found = -1
        while (lo <= hi) { val mid = (lo + hi) ushr 1; if (lines[mid].t <= ms) { found = mid; lo = mid + 1 } else hi = mid - 1 }
        return found
    }

    /** 187.4 → "3:07"; an hour or more → "1:02:03". */
    fun clock(sec: Double?): String {
        if (sec == null || sec.isNaN() || sec < 0) return "–:––"
        val s = sec.toLong(); val h = s / 3600; val m = (s % 3600) / 60; val r = s % 60
        return if (h > 0) "%d:%02d:%02d".format(h, m, r) else "%d:%02d".format(m, r)
    }

    /** What the next repeat tap sets: off → the whole list → this song → off. */
    fun nextRepeat(cur: String?): String = when (cur) { "list" -> "track"; "track" -> "none"; else -> "list" }

    /** The volume keys' step on the PC volume: 5 points, kept in 0..100. */
    fun stepVolume(cur: Int, dir: Int): Int = (cur + 5 * dir.coerceIn(-1, 1)).coerceIn(0, 100)

    /** What a control looks like before the PC answers. Pure. */
    fun optimistic(n: PcMusic.Now, action: String, value: Any?, at: Long = System.currentTimeMillis()): PcMusic.Now {
        val pos = n.positionAt(at)
        return when (action) {
            "play" -> n.copy(playing = n.track != null, position = pos, at = at)
            "pause" -> n.copy(playing = false, position = pos, at = at)
            "toggle" -> n.copy(playing = !n.playing && n.track != null, position = pos, at = at)
            "seek" -> (value as? Number)?.let { n.copy(position = it.toDouble(), at = at) } ?: n
            "volume" -> (value as? Number)?.let { n.copy(volume = it.toDouble().coerceIn(0.0, 1.0), muted = false) } ?: n
            "mute" -> n.copy(muted = value as? Boolean ?: true)
            "like" -> n.copy(like = value as? String)
            "repeat" -> n.copy(repeat = value as? String)
            else -> n
        }
    }

    // ---------- settings (on the phone, under the Music page) ----------
    private const val PREFS = "jarvis.music"
    /** Show the PC's music on the lock screen and in the Now Bar (MusicService), and start it when Jarvis sees music playing. */
    fun lockScreen(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean("lockScreen", true)
    fun setLockScreen(ctx: Context, on: Boolean) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean("lockScreen", on).apply()
    /** While the PC's music shows on the lock screen, the phone's volume keys change the PC's volume. */
    fun volumeKeys(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean("volumeKeys", true)
    fun setVolumeKeys(ctx: Context, on: Boolean) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean("volumeKeys", on).apply()

    // ---------- the PC ----------
    class NotAllowed : Exception("Music is not on this phone.")

    @Volatile private var pass: String? = null
    @Volatile private var passUntil = 0L
    private val passLock = Mutex()

    /** Forget the pass (unpaired, or the PC refused it). */
    fun forget() { pass = null; passUntil = 0 }

    private fun api(ctx: Context): Api {
        val app = ctx.getSharedPreferences("jarvis", Context.MODE_PRIVATE)
        val host = app.getString("host", null) ?: BuildConfig.JARVIS_HOST
        if (host.isBlank() || app.getString("device", null) == null || !Keys.exists()) throw NotAllowed()
        return Api(host)
    }

    private suspend fun freshPass(ctx: Context, api: Api): String = passLock.withLock {
        pass?.takeIf { System.currentTimeMillis() < passUntil - 60_000 }?.let { return@withLock it }
        val device = ctx.getSharedPreferences("jarvis", Context.MODE_PRIVATE).getString("device", null) ?: throw NotAllowed()
        val ch = api.post("/api/music/start", timeoutMs = 15000).getString("challenge")
        val sig = Keys.widgetSign(Keys.message("music", api.host, ch))
        val r = api.post("/api/music/pass", JSONObject().put("deviceId", device).put("challenge", ch).put("signature", sig), timeoutMs = 15000)
        pass = r.getString("pass"); passUntil = r.optLong("until", System.currentTimeMillis() + 30 * 60_000)
        pass!!
    }

    /** One music call with the pass; a refused pass is made again once (it ran out, or the PC restarted). */
    private suspend fun call(ctx: Context, path: String, body: JSONObject, timeoutMs: Int): JSONObject {
        val api = api(ctx)
        for (attempt in 0..1) {
            api.token = freshPass(ctx, api)
            try { return api.post(path, body, timeoutMs) }
            catch (e: ApiError) {
                when (e.status) {
                    401 -> if (attempt == 0) { forget(); continue } else throw e
                    403, 404 -> { forget(); throw NotAllowed() }
                    else -> throw e
                }
            }
        }
        error("unreachable")
    }

    suspend fun now(ctx: Context, wait: Boolean = false, since: String = ""): Now {
        val body = JSONObject().apply { if (wait) put("wait", true).put("since", since) }
        return parse(call(ctx, "/api/music", body, if (wait) 40000 else 15000), System.currentTimeMillis())
    }

    /** One control; the answer is the state after it. Throws ApiError with the PC's words when it could not be done. */
    suspend fun control(ctx: Context, action: String, value: Any? = null): Now {
        val body = JSONObject().put("action", action).apply { if (value != null) put("value", value) }
        val j = call(ctx, "/api/music/control", body, 20000)
        if (j.has("ok") && !j.optBoolean("ok") && j.has("error")) throw ApiError(409, j.optString("error"), "/api/music/control")
        return parse(j, System.currentTimeMillis())
    }

    suspend fun lyrics(ctx: Context): Lyrics = parseLyrics(call(ctx, "/api/music/lyrics", JSONObject(), 30000))

    // ---------- the art ----------
    private var artUrl: String? = null
    private var artBmp: Bitmap? = null

    /** The song's cover as a square bitmap (centre crop, at most 512 px), fetched once per song from an allowed host; null when none. */
    suspend fun art(url: String?): Bitmap? = withContext(Dispatchers.IO) {
        if (!artOk(url)) return@withContext null
        synchronized(this@PcMusic) { if (url == artUrl) return@withContext artBmp }
        val bmp = runCatching {
            val c = URL(url).openConnection() as HttpURLConnection
            c.connectTimeout = 8000; c.readTimeout = 10000; c.instanceFollowRedirects = false
            try {
                if (c.responseCode != 200) null
                else c.inputStream.use { it.readBytes() }.takeIf { it.size <= 2_000_000 }?.let { BitmapFactory.decodeByteArray(it, 0, it.size) }
            } finally { c.disconnect() }
        }.getOrNull()?.let(::square)
        synchronized(this@PcMusic) { artUrl = url; artBmp = bmp }
        bmp
    }

    // YouTube's video stills are 4:3 with the cover in the middle: the centre square is the cover
    private fun square(b: Bitmap): Bitmap {
        val side = minOf(b.width, b.height)
        val crop = Bitmap.createBitmap(b, (b.width - side) / 2, (b.height - side) / 2, side, side)
        return if (side > 512) Bitmap.createScaledBitmap(crop, 512, 512, true) else crop
    }
}

/**
 * One live link to the PC's music for the whole app: the Music page and the lock-screen service both read [now] from it, and it
 * runs while either holds it. It asks the PC to answer when something changes (a held request, up to 25 s), so a song change or a
 * pause on the PC shows within about a second, and a quiet PC costs one request every 25 s.
 */
object MusicLink {
    var now by mutableStateOf<PcMusic.Now?>(null)
        private set
    /** Why the link is not live ("offline", "not-here"), or null while it is. */
    var problem by mutableStateOf<String?>(null)
        private set
    /** Called on the main thread with every new state (the lock-screen service updates its session from it). */
    val listeners = mutableListOf<(PcMusic.Now?) -> Unit>()

    private val holders = mutableSetOf<String>()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var loop: Job? = null

    fun hold(ctx: Context, who: String) {
        holders.add(who)
        if (loop?.isActive != true) loop = scope.launch { follow(ctx.applicationContext) }
    }

    fun release(who: String) {
        holders.remove(who)
        if (holders.isEmpty()) { loop?.cancel(); loop = null }
    }

    private fun publish(n: PcMusic.Now?) { now = n; listeners.toList().forEach { runCatching { it(n) } } }

    private suspend fun follow(ctx: Context) {
        var fails = 0
        while (scope.isActive && holders.isNotEmpty()) {
            try {
                val last = now
                val n = withContext(Dispatchers.IO) { PcMusic.now(ctx, wait = last != null && problem == null, since = last?.sig ?: "") }
                problem = null; fails = 0
                publish(n)
            } catch (e: CancellationException) { throw e }
            catch (e: PcMusic.NotAllowed) { problem = "not-here"; publish(null); return }
            catch (e: Exception) {
                problem = "offline"; fails++
                delay(minOf(30_000L, 2_000L * fails))
            }
        }
    }

    /** A control from the page, the lock screen or a key. Shows the change at once, then whatever the PC says it did. */
    fun send(ctx: Context, action: String, value: Any? = null, onError: (String) -> Unit = {}) {
        val before = now
        if (before != null) publish(PcMusic.optimistic(before, action, value))
        scope.launch {
            try { publish(withContext(Dispatchers.IO) { PcMusic.control(ctx.applicationContext, action, value) }) }
            catch (e: CancellationException) { throw e }
            catch (e: Exception) {
                if (before != null) publish(before)
                onError(if (e is ApiError && (e.status == 400 || e.status == 409)) e.message ?: "It didn't change on the PC." else "Your PC didn't answer. Try again.")
            }
        }
    }

    /** One read now (no waiting), for Home's strip and the app opening: is something playing on the PC? */
    suspend fun peek(ctx: Context): PcMusic.Now? = runCatching { withContext(Dispatchers.IO) { PcMusic.now(ctx.applicationContext) } }.getOrNull()?.also { if (holders.isEmpty()) now = it }
}
