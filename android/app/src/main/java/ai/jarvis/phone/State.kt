package ai.jarvis.phone

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.security.Signature

enum class Phase { Pair, Locked, Ready, Paused }

/**
 * Everything the screens show. Saved on the phone (not secret): the PC's name, this phone's device id, the look, and the last
 * weather and PC health so the home screen fills at once. Never saved: the session token and the chat (memory only, as before).
 */
class AppState(ctx: Context, private val scope: CoroutineScope) {
    private val prefs = ctx.getSharedPreferences("jarvis", Context.MODE_PRIVATE)

    var host by mutableStateOf(prefs.getString("host", null) ?: BuildConfig.JARVIS_HOST)
        private set
    private var deviceId: String? = prefs.getString("device", null)
    private var api = Api(host)

    var phase by mutableStateOf(if (deviceId != null && Keys.exists()) Phase.Locked else Phase.Pair)
    var error by mutableStateOf<String?>(null)
    var working by mutableStateOf(false)

    // look
    var hue by mutableStateOf(prefs.getFloat("hue", 268f))
    var materialYou by mutableStateOf(prefs.getBoolean("materialYou", false))
    var glow by mutableStateOf(prefs.getFloat("glow", 0.7f))
    fun saveLook() { prefs.edit().putFloat("hue", hue).putBoolean("materialYou", materialYou).putFloat("glow", glow).apply() }

    // data
    var weather by mutableStateOf(prefs.getString("weather", null)?.let { runCatching { Weather.parse(JSONObject(it)) }.getOrNull() })
    val tiles = mutableStateMapOf<String, Tile>().apply {
        prefs.getString("pc", null)?.let { runCatching { JSONObject(it) }.getOrNull() }?.let { put("pc", Tile("pc", true, it.optString("text"), "", it.optLong("at"))) }
    }
    var linked by mutableStateOf<Boolean?>(null)

    // chat
    val chat = mutableStateListOf<Msg>()
    var thinking by mutableStateOf(false)
    var step by mutableStateOf("")
    private var nextId = 1L

    private var live: Job? = null
    private var backgroundAt = 0L
    private var idleMs = 15 * 60000L

    // ---------- pairing and unlock ----------
    suspend fun pair(newHost: String, code: String, authorize: suspend (Signature, String) -> Signature?) = guard {
        val h = newHost.trim().lowercase().removePrefix("https://").trimEnd('/')
        if (!Regex("""^[a-z0-9.-]+\.ts\.net$""").matches(h)) throw ApiError(0, "Enter the PC's Tailscale name (it ends in .ts.net).")
        host = h; api = Api(h)
        val start = api.post("/api/pair/start", JSONObject().put("code", code).put("native", true))
        val ch = start.getString("challenge")
        val rpId = start.optString("rpId", h)
        Keys.create()
        val sig = authorize(Keys.mainSigner(), "Pair this phone with Jarvis") ?: throw ApiError(0, "Pairing needs your fingerprint or PIN.")
        sig.update(Keys.message("pair", rpId, ch, Keys.widgetHash()))
        val body = JSONObject()
            .put("challenge", ch).put("key", Keys.mainKey()).put("widgetKey", Keys.widgetKey())
            .put("signature", Keys.b64u(sig.sign()))
            .put("widgetSignature", Keys.widgetSign(Keys.message("pair-widget", rpId, ch, Keys.mainHash())))
            .put("name", android.os.Build.MODEL.take(40))
        val dev = api.post("/api/pair/native", body).getJSONObject("device")
        deviceId = dev.getString("id")
        prefs.edit().putString("host", h).putString("device", deviceId).apply()
        phase = Phase.Locked
        doUnlock(authorize)
    }

    suspend fun unlock(authorize: suspend (Signature, String) -> Signature?) = guard { doUnlock(authorize) }

    private suspend fun doUnlock(authorize: suspend (Signature, String) -> Signature?) {
        val id = deviceId ?: run { phase = Phase.Pair; return }
        val ch = api.post("/api/unlock/start", JSONObject().put("native", true)).getString("challenge")
        val sig = authorize(Keys.mainSigner(), "Unlock Jarvis") ?: return
        sig.update(Keys.message("unlock", host, ch))
        val r = api.post("/api/unlock/native", JSONObject().put("deviceId", id).put("challenge", ch).put("signature", Keys.b64u(sig.sign())))
        api.token = r.getString("token")
        idleMs = r.optLong("idleMs", idleMs)
        phase = Phase.Ready
        linked = true
        refresh()
        startLive()
    }

    fun lock() {
        val t = api.token
        api.token = null
        live?.cancel()
        if (t != null) scope.launch { runCatching { Api(host).also { it.token = t }.post("/api/lock") } }
        if (phase == Phase.Ready) phase = Phase.Locked
    }

    fun unpair() {
        lock()
        Keys.reset()
        deviceId = null
        prefs.edit().remove("device").remove("weather").remove("pc").apply()
        weather = null; tiles.clear(); chat.clear()
        phase = Phase.Pair
    }

    // the app went to the background / came back: past the PC's idle time the session is gone anyway, so lock now
    fun onBackground() { backgroundAt = System.currentTimeMillis() }
    fun onForeground() {
        if (phase == Phase.Ready && backgroundAt > 0 && System.currentTimeMillis() - backgroundAt > idleMs) lock()
        else if (phase == Phase.Ready) { refresh(); startLive() }
        backgroundAt = 0
    }

    // ---------- data ----------
    fun refresh() {
        scope.launch {
            runCatching { api.post("/api/weather") }.onSuccess { j ->
                linked = true
                if (j.optBoolean("ok")) Weather.parse(j)?.let { weather = it; prefs.edit().putString("weather", j.toString()).apply() }
            }.onFailure { onFail(it) }
        }
        for (kind in listOf("pc", "alerts", "news", "lists")) refreshTile(kind)
    }

    fun refreshTile(kind: String) {
        scope.launch {
            runCatching { api.post("/api/tile", JSONObject().put("kind", kind)) }.onSuccess { j ->
                val (text, source) = cleanTool(j.optString("text"))
                val t = Tile(kind, j.optBoolean("ok"), text.ifEmpty { j.optString("text") }, source, j.optLong("at", System.currentTimeMillis()))
                tiles[kind] = t
                if (kind == "pc" && t.ok) prefs.edit().putString("pc", JSONObject().put("text", t.text).put("at", t.at).toString()).apply()
            }.onFailure { onFail(it) }
        }
    }

    // the live connection while the app is open: anything Jarvis has for the phone arrives within a moment
    private fun startLive() {
        if (live?.isActive == true) return
        live = scope.launch {
            while (isActive && phase == Phase.Ready) {
                val r = runCatching { api.post("/api/inbox/wait", timeoutMs = 40000) }
                r.onSuccess { j ->
                    linked = true
                    val items = j.optJSONArray("items")
                    for (i in 0 until (items?.length() ?: 0)) items!!.optJSONObject(i)?.let { add(false, it.optString("text"), notice = true) }
                }.onFailure { e -> onFail(e); if (e is ApiError && e.status == 401) return@launch; delay(4000) }
            }
        }
    }

    // ---------- chat ----------
    fun send(text: String) {
        val q = text.trim()
        if (q.isEmpty() || thinking) return
        add(true, q)
        thinking = true; step = ""
        scope.launch {
            try {
                val last = api.stream("/api/chat", JSONObject().put("text", q)) { line ->
                    line.optString("label").ifEmpty { line.optString("status") }.takeIf { it.isNotEmpty() && !line.has("reply") }?.let { step = it }
                }
                val reply = last.optString("reply").ifEmpty { last.optString("error", "No answer.") }
                add(false, reply)
            } catch (e: Exception) {
                onFail(e)
                add(false, if (e is ApiError) e.message ?: "Something went wrong." else "The PC can't be reached right now.", notice = true)
            } finally { thinking = false; step = "" }
        }
    }

    private fun add(mine: Boolean, text: String, notice: Boolean = false) { chat.add(Msg(nextId++, mine, text, System.currentTimeMillis(), notice)) }

    private fun onFail(e: Throwable) {
        when {
            e is ApiError && e.status == 401 -> { api.token = null; if (phase == Phase.Ready) phase = Phase.Locked }
            e is ApiError && e.status == 423 -> { phase = Phase.Paused; error = e.message }
            e !is ApiError -> linked = false
        }
    }

    private suspend fun guard(block: suspend () -> Unit) {
        if (working) return
        working = true; error = null
        try { block() }
        catch (e: ApiError) { if (e.status == 423) phase = Phase.Paused; error = e.message }
        catch (e: android.security.keystore.KeyPermanentlyInvalidatedException) { error = "This phone's key was reset. Pair it again."; phase = Phase.Pair }
        catch (e: Exception) { error = "Can't reach the PC. Check that Tailscale is on." ; linked = false }
        finally { working = false }
    }
}
