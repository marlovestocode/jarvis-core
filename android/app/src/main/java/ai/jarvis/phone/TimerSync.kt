package ai.jarvis.phone

import android.content.Context
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest

// Keeps the phone's timers (Timers.kt) and the PC's the same (server.js /api/timers*). Two ways in:
//   unlocked   POST /api/timers with the session token: the phone's waiting changes, then the PC's list with the words
//   locked     POST /api/timers/sync with the widget key (no fingerprint): the same changes, signed over their SHA-256, and the
//              list without the words (nothing personal goes out without the fingerprint). Ones already known keep theirs.
// It runs when the app unlocks, after every chat or voice turn (a turn may have set one on the PC), about once a minute while the
// app is open, on every background check (AlertWatch, ~15 min), and right after a change made here.
object TimerSync {
    private val lock = Mutex()
    private val io = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    /** The app's unlocked connection, while there is one (State sets it): its token reads the words too. */
    @Volatile var session: Api? = null
    @Volatile private var lastRun = 0L

    private fun host(ctx: Context): String? {
        val app = ctx.getSharedPreferences("jarvis", Context.MODE_PRIVATE)
        return (app.getString("host", null) ?: BuildConfig.JARVIS_HOST).takeIf { it.isNotBlank() }
    }
    private fun device(ctx: Context): String? = ctx.getSharedPreferences("jarvis", Context.MODE_PRIVATE).getString("device", null)

    /** A sync in the background, now (after a change made here). */
    fun soon(ctx: Context) { val app = ctx.applicationContext; io.launch { runCatching { run(app) } } }

    /** At most once a minute (the app's live loop calls this on every answer). */
    fun maybe(ctx: Context, everyMs: Long = 60_000L) { if (System.currentTimeMillis() - lastRun >= everyMs) soon(ctx) }

    /** One sync. True when the PC answered. */
    suspend fun run(ctx: Context): Boolean = lock.withLock {
        val host = host(ctx) ?: return@withLock false
        val dev = device(ctx) ?: return@withLock false
        if (!Keys.exists()) return@withLock false
        lastRun = System.currentTimeMillis()
        val ops = Timers.pending(ctx)
        val opsJson = JSONArray(ops.map { it.json() })
        val s = session?.takeIf { it.token != null && it.host == host }
        val answer = runCatching {
            if (s != null) s.post("/api/timers", JSONObject().put("ops", opsJson), timeoutMs = 15000)
            else {
                val api = Api(host)
                val ch = api.post("/api/widget/start", timeoutMs = 15000).getString("challenge")
                val text = opsJson.toString()
                val sig = Keys.widgetSign(Keys.message("timers", host, ch, sha256u(text)))
                api.post("/api/timers/sync", JSONObject().put("deviceId", dev).put("challenge", ch).put("signature", sig).put("ops", text), timeoutMs = 20000)
            }
        }.getOrElse { e ->
            // a locked session: try again with the widget key next time
            if (e is ApiError && e.status == 401 && s != null) session = null
            return@withLock false
        }
        val now = System.currentTimeMillis()
        val list = answer.optJSONArray("timers")?.let { a -> (0 until a.length()).mapNotNull { a.optJSONObject(it)?.let { o -> Timers.Item.of(o, now) } } } ?: return@withLock false
        Timers.fromPc(ctx, list, ops.size, now)
        true
    }

    /**
     * As an alarm goes off: does it ring here? 'pc' only when the PC says you are at it and said it there. No answer within
     * [waitMs] (the PC is off, asleep or far away): it rings here.
     */
    suspend fun ringsHere(ctx: Context, t: Timers.Item, waitMs: Long = 3500): Boolean {
        val host = host(ctx) ?: return true
        val dev = device(ctx) ?: return true
        if (!Keys.exists()) return true
        val ask = io.async {
            runCatching {
                val api = Api(host)
                val ch = api.post("/api/widget/start", timeoutMs = 4000).getString("challenge")
                val sig = Keys.widgetSign(Keys.message("timers-ring", host, ch, "${t.id}:${t.due}"))
                api.post("/api/timers/ring", JSONObject().put("deviceId", dev).put("challenge", ch).put("signature", sig).put("id", t.id).put("due", t.due), timeoutMs = 4000).optString("ring")
            }.getOrNull()
        }
        // the call itself can't be cut short mid-read, so it is left to finish on its own: the alarm doesn't wait for it
        val ring = withTimeoutOrNull(waitMs) { ask.await() }
        return ring != "pc"
    }

    fun sha256u(text: String): String = Keys.b64u(MessageDigest.getInstance("SHA-256").digest(text.toByteArray(Charsets.UTF_8)))
}
