package ai.jarvis.phone

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject
import java.security.Signature

enum class Phase { Pair, Locked, Ready, Paused }

/** The unlock prompt was closed without a finger or PIN. */
private class Declined : Exception()

/**
 * Everything the screens show. Saved on the phone (not secret): the PC's name, this phone's device id, the look, and the last
 * weather and PC health so the home screen fills at once. Never saved: the session token. The chat history is saved encrypted and
 * opens only after a fingerprint or PIN (ChatVault); it can be turned off in You → Privacy.
 */
class AppState(ctx: Context, private val scope: CoroutineScope) {
    val voice = Voice(ctx)
    private val prefs = ctx.getSharedPreferences("jarvis", Context.MODE_PRIVATE)
    val appCtx: Context = ctx.applicationContext
    init { Feel.init(appCtx); Gestures.init(appCtx); Flip.onFaceDown.add { hush() } }   // face down: he stops mid-sentence

    var host by mutableStateOf(prefs.getString("host", null) ?: BuildConfig.JARVIS_HOST)
        private set
    private var deviceId: String? = prefs.getString("device", null)
    private var api = Api(host)

    var phase by mutableStateOf(if (deviceId != null && Keys.exists()) Phase.Locked else Phase.Pair)
    /** This phone was paired on the PC as a resident's (Mom's): her own lists, reminders and trip; no PC health, routines or price book.
     *  The PC decides and enforces this (it refuses the rest); the app only leaves out what she cannot use. */
    var resident by mutableStateOf(prefs.getBoolean("resident", false))
        private set
    private fun setRole(dev: JSONObject?) {
        resident = dev?.optString("role") == "resident"
        prefs.edit().putBoolean("resident", resident).apply()
        if (resident) { tiles.remove("pc"); prefs.edit().remove("pc").apply() }
    }
    var error by mutableStateOf<String?>(null)
    var working by mutableStateOf(false)

    // look
    var hue by mutableStateOf(prefs.getFloat("hue", 190f))
    var materialYou by mutableStateOf(prefs.getBoolean("materialYou", false))
    var glow by mutableStateOf(prefs.getFloat("glow", 0.7f))
    /** The Jarvis Disc theme: black and gold, from the Disc's smoked face and gold bezel. */
    var disc by mutableStateOf(prefs.getBoolean("disc", false))
    /** True black ground (AMOLED) and the night dim (Looks.Dim), both under You > Appearance. */
    var amoled by mutableStateOf(prefs.getBoolean("amoled", false))
    var dim by mutableStateOf(Looks.dimOf(prefs.getString("dim", null)))
    var readAloud by mutableStateOf(prefs.getBoolean("readAloud", false))
    /** Voice settings (VoiceStyle.kt): whose voice reads replies, how fast, how long an answer. */
    var voiceSource by mutableStateOf(VoiceSource.of(prefs.getString("voiceSource", null)))
    var phoneVoice by mutableStateOf(prefs.getString("phoneVoice", null))
    var speechRate by mutableStateOf(SpeechRate.snap(prefs.getFloat("speechRate", 1f)))
    var answerLength by mutableStateOf(AnswerLength.of(prefs.getString("answerLength", null)))
    fun saveVoiceStyle() {
        prefs.edit().putString("voiceSource", voiceSource.key).putString("phoneVoice", phoneVoice).putFloat("speechRate", speechRate)
            .putString("answerLength", answerLength.key).apply()
    }
    /** Adds the answer-length setting to a question for the PC; Normal sends nothing. */
    private fun JSONObject.styled(): JSONObject = apply { answerLength.wire?.let { put("length", it) } }
    /** Trips start where the phone is (owner's choice, 2026-12-06): sent to the PC only with a drive question, only while this is on. */
    var tripHere by mutableStateOf(prefs.getBoolean("tripHere", false))
    fun saveTripHere() { prefs.edit().putBoolean("tripHere", tripHere).apply() }
    private val tripWords = Regex("\b(trip|drive|driving|route|directions?|how far|distance|miles|traffic|commute|leave|eta|navigate|get to|head(ing)? to|from here)\b", RegexOption.IGNORE_CASE)
    /** Where the phone is now, for a trip's start: a fresh fix (up to 4 s), else a last-known one under 10 minutes old; null when off. */
    private suspend fun here(): JSONObject? {
        if (!tripHere || resident) return null
        val fine = androidx.core.content.ContextCompat.checkSelfPermission(appCtx, android.Manifest.permission.ACCESS_FINE_LOCATION) == android.content.pm.PackageManager.PERMISSION_GRANTED
        val coarse = androidx.core.content.ContextCompat.checkSelfPermission(appCtx, android.Manifest.permission.ACCESS_COARSE_LOCATION) == android.content.pm.PackageManager.PERMISSION_GRANTED
        if (!fine && !coarse) return null
        val lm = appCtx.getSystemService(Context.LOCATION_SERVICE) as android.location.LocationManager
        val prov = if (fine && lm.isProviderEnabled(android.location.LocationManager.GPS_PROVIDER)) android.location.LocationManager.GPS_PROVIDER else android.location.LocationManager.NETWORK_PROVIDER
        val fresh = runCatching {
            withTimeoutOrNull(4000) {
                kotlinx.coroutines.suspendCancellableCoroutine<android.location.Location?> { k ->
                    val cancel = android.os.CancellationSignal()
                    k.invokeOnCancellation { cancel.cancel() }
                    lm.getCurrentLocation(prov, cancel, appCtx.mainExecutor) { k.resume(it) { } }
                }
            }
        }.getOrNull()
        val loc = fresh ?: runCatching { listOf(android.location.LocationManager.GPS_PROVIDER, android.location.LocationManager.NETWORK_PROVIDER).mapNotNull { lm.getLastKnownLocation(it) }.maxByOrNull { it.time } }.getOrNull()
        if (loc == null || System.currentTimeMillis() - loc.time > 10 * 60_000) return null
        return JSONObject().put("lat", loc.latitude).put("lon", loc.longitude)
    }
    /** The comfort forecast's personal shift in °F (negative: runs cold), from the Weather page's Comfort card. */
    var comfortShift by mutableStateOf(Comfort.clampShift(prefs.getInt("comfortShift", 0)))
    fun saveComfort(shift: Int) { comfortShift = Comfort.clampShift(shift); prefs.edit().putInt("comfortShift", comfortShift).apply() }
    fun saveLook() { prefs.edit().putFloat("hue", hue).putBoolean("materialYou", materialYou).putFloat("glow", glow).putBoolean("disc", disc).putBoolean("readAloud", readAloud)
        .putBoolean("amoled", amoled).putString("dim", dim.name).apply() }
    /** Reads the look, voice, comfort and hands-free settings again, after a restore (Backup.kt) wrote them. */
    fun reloadSettings() {
        hue = prefs.getFloat("hue", 190f); materialYou = prefs.getBoolean("materialYou", false); glow = prefs.getFloat("glow", 0.7f)
        disc = prefs.getBoolean("disc", false); amoled = prefs.getBoolean("amoled", false); dim = Looks.dimOf(prefs.getString("dim", null))
        readAloud = prefs.getBoolean("readAloud", false)
        voiceSource = VoiceSource.of(prefs.getString("voiceSource", null)); phoneVoice = prefs.getString("phoneVoice", null)
        speechRate = SpeechRate.snap(prefs.getFloat("speechRate", 1f)); answerLength = AnswerLength.of(prefs.getString("answerLength", null))
        comfortShift = Comfort.clampShift(prefs.getInt("comfortShift", 0))
        followUp = prefs.getBoolean("followUp", true); quietOnSilent = prefs.getBoolean("quietOnSilent", true)
    }

    // data
    /** Filled from the copy on disk off the main thread (see the init below), so opening the app never waits on parsing it. */
    var weather by mutableStateOf<Weather?>(null)
    /** The Weather page's detail (/api/weather/detail): slower than /api/weather, so loaded when the page opens. Kept on disk for
     *  offline viewing, never longer than WxLimits.CACHE (24 h). detailFailed: the last load did not answer (the page says "last known"). */
    var weatherDetail by mutableStateOf<WeatherDetail?>(null)
        private set
    var detailLoading by mutableStateOf(false)
        private set
    var detailFailed by mutableStateOf(false)
        private set
    private fun loadDetailCache(): WeatherDetail? {
        val savedAt = prefs.getLong("wxDetailAt", 0L)
        if (System.currentTimeMillis() - savedAt > WxLimits.CACHE) { prefs.edit().remove("wxDetail").remove("wxDetailAt").apply(); return null }
        return prefs.getString("wxDetail", null)?.let { runCatching { WeatherDetail.parse(JSONObject(it)) }.getOrNull() }
    }
    // the saved weather is only shown once unlocked, which takes a network round trip and a fingerprint: parse it in the
    // background meanwhile instead of on the first frame. A fresh answer from the PC that lands first is kept.
    init {
        scope.launch {
            val (w, d) = withContext(Dispatchers.Default) {
                prefs.getString("weather", null)?.let { runCatching { Weather.parse(JSONObject(it)) }.getOrNull() } to loadDetailCache()
            }
            if (weather == null) weather = w
            if (weatherDetail == null) weatherDetail = d
        }
    }
    /** The last answer of each panel (Loading.kt), so nothing opens on a skeleton when it has been seen before. */
    private val snaps = SnapStore(appCtx)
    private suspend fun loadSnaps() {
        class Saved(val tiles: Map<String, Tile>, val lists: List<ListInfo>?, val routines: List<Routine>?, val trip: TripInfo?, val items: Map<String, Pair<List<String>, PricedList?>>)
        val s = withContext(Dispatchers.Default) {
            runCatching {
                val tiles = listOf("alerts", "news", "lists").mapNotNull { k -> snaps.get("tile:$k", SnapAge.DAY)?.let { (j, _) -> k to Tile(k, true, j.optString("text"), j.optString("source"), j.optLong("at")) } }.toMap()
                val items = snaps.keys("list:").mapNotNull { n -> snaps.get("list:$n", SnapAge.WEEK)?.let { (j, _) -> n to (j.optJSONArray("items").strings() to PricedList.parse(j)) } }.toMap()
                Saved(tiles, snaps.get("lists", SnapAge.WEEK)?.first?.let { ListInfo.parse(it) }, if (resident) null else snaps.get("routines", SnapAge.WEEK)?.first?.let { Routine.parse(it) },
                    snaps.get("trip", SnapAge.DAY)?.first?.let { TripInfo.parse(it) }, items)
            }.getOrNull()
        } ?: return
        // a fresh answer from the PC that landed first is kept
        s.tiles.forEach { (k, t) -> if (tiles[k] == null) tiles[k] = t }
        if (lists.isEmpty()) s.lists?.let { lists.addAll(it) }
        if (routines.isEmpty()) s.routines?.let { routines.addAll(it) }
        if (trip == null) trip = s.trip
        s.items.forEach { (n, v) -> if (listItems[n] == null) { listItems[n] = v.first; v.second?.let { if (priced[n] == null) priced[n] = it } } }
    }
    /** One News section's last answer, shown while the PC is asked again (empty section: the first one). */
    fun newsSaved(section: String): JSONObject? = snaps.get("news:$section", SnapAge.DAY)?.first
    fun loadWeatherDetail() {
        if (detailLoading || phase != Phase.Ready) return
        detailLoading = true
        scope.launch {
            runCatching { api.post("/api/weather/detail", timeoutMs = 45000) }.onSuccess { j ->
                linked = true
                val d = WeatherDetail.parse(j)
                if (d != null) { weatherDetail = d; prefs.edit().putString("wxDetail", j.toString()).putLong("wxDetailAt", System.currentTimeMillis()).apply() }
                detailFailed = d == null
            }.onFailure { detailFailed = true; onFail(it) }
            // a cached view past 24 h goes, even while the PC is away
            if (detailFailed && System.currentTimeMillis() - prefs.getLong("wxDetailAt", 0L) > WxLimits.CACHE) { weatherDetail = null; prefs.edit().remove("wxDetail").remove("wxDetailAt").apply() }
            detailLoading = false
        }
    }
    val tiles = mutableStateMapOf<String, Tile>().apply {
        prefs.getString("pc", null)?.let { runCatching { JSONObject(it) }.getOrNull() }?.let { put("pc", Tile("pc", true, it.optString("text"), "", it.optLong("at"))) }
    }
    /** Did the last call reach the PC? null: not tried yet. false is the app's one "PC offline" state (Offline.kt). */
    private var linkState by mutableStateOf<Boolean?>(null)
    var linked: Boolean?
        get() = linkState
        set(v) { linkState = v; if (v == true) { why = LinkWhy.None; lastErr = null; markSeen(); flushQueue() } }
    /** Which link broke while offline (Connection.kt): the strip and the Connection sheet name it. */
    var why by mutableStateOf(LinkWhy.None)
        private set
    private var lastErr: Throwable? = null
    /** A check of the link is under way (a failed call being confirmed, or Check now). */
    var checking by mutableStateOf(false)
        private set
    /** When the link was last checked on purpose, and how long the PC took to answer then. */
    var checkedAt by mutableStateOf(0L)
        private set
    var rttMs by mutableStateOf<Long?>(null)
        private set
    private var confirm: Job? = null
    /** One ask of the PC: null when Jarvis answered, else what went wrong (a 502 when only Tailscale's proxy answered). */
    private suspend fun ping(): Throwable? {
        val t0 = System.currentTimeMillis()
        val e = try { if (api.alive()) null else ApiError(502, "Jarvis isn't answering", "/api/hello") } catch (e: CancellationException) { throw e } catch (e: Exception) { e }
        checkedAt = System.currentTimeMillis()
        if (e == null) rttMs = checkedAt - t0
        return e
    }
    private fun goOffline(e: Throwable?) { lastErr = e; why = whyOffline(e, phoneNet(appCtx)); linked = false }
    /**
     * A call couldn't reach the PC. One dropped request (a phone switching from Wi-Fi to mobile data, a long wait timing out)
     * shouldn't paint the whole app offline, so while linked the PC is asked once more first; only if that fails too is it
     * offline, with the reason.
     */
    fun lost(e: Throwable) {
        if (linked != true) { goOffline(e); return }
        if (confirm?.isActive == true) return
        confirm = scope.launch {
            checking = true
            val again = try { ping() } finally { checking = false }
            if (again != null) goOffline(again) else linked = true
        }
    }
    /** The Connection sheet's Check now: ask the PC at once, whatever state the app is in. */
    fun checkNow() {
        if (checking) return
        confirm?.cancel()
        confirm = scope.launch {
            checking = true
            val e = try { ping() } finally { checking = false }
            if (e == null) { val was = linked; linked = true; if (was == false && phase == Phase.Ready) refresh(); wake.trySend(Unit) } else goOffline(e)
        }
    }
    /** When the PC last answered, kept on the phone so "last seen" survives a restart. */
    var seenAt by mutableStateOf(prefs.getLong("seenAt", 0L))
        private set
    private fun markSeen() {
        val now = System.currentTimeMillis()
        if (now - seenAt > 30_000) prefs.edit().putLong("seenAt", now).apply()   // not a disk write on every answer
        seenAt = now
    }
    /** The offline strip's Retry: whatever waits to retry tries now, and the panels ask the PC again. */
    fun retryNow() { wake.trySend(Unit); if (phase == Phase.Ready) refresh() }
    /** PC load samples while the app is open (time, CPU, RAM, GPU), for the PC health graph; memory only, about the last hour. */
    val pcHistory = mutableStateListOf<PcSample>()
    /** Which PC meters count as busy, with a gap: busy from PC_HOT, calm again only below PC_CALM. */
    var pcHot by mutableStateOf(setOf<String>())
    /** The last thing that changed, in words, for the status strip ("Weather updated · 75°, up 2° since 4:31"). */
    var notice by mutableStateOf<Notice?>(null)
    /** A short tag on the card that just changed ("Warmer", "New"), with when. */
    val tags = mutableStateMapOf<String, Pair<String, Long>>()
    private fun tell(key: String, tag: String, title: String, detail: String, list: Boolean = true) {
        val now = System.currentTimeMillis(); tags[key] = tag to now; notice = Notice(title, detail, key, now)
        if (!list) return   // already in the bell as the notification it sent (Bell.kt)
        // the PC and the weather keep one note each: the newest replaces the old, so a calmed PC doesn't stay "working hard"
        if (key == "pc" || key == "weather") notes.removeAll { it.key == key }
        notes.add(0, Notice(title, detail, key, now)); while (notes.size > 30) notes.removeAt(notes.lastIndex)
    }
    /** Everything that changed while the app was open, newest first, for the notification centre; notesSeen marks what was read. */
    val notes = mutableStateListOf<Notice>()
    var notesSeen by mutableStateOf(System.currentTimeMillis() + 20_000)   // the first sync after opening is not "new"
    /** Storm alerts the user has already seen in the notification centre (event + end), so the bell stops counting them. */
    val alertsSeen = androidx.compose.runtime.mutableStateListOf<String>()
    /** A short line at the bottom of the screen saying how an action went ("Updated", "Your PC didn't answer"). */
    var toast by mutableStateOf<Pair<String, Long>?>(null)
    fun toast(s: String) { toast = s to System.currentTimeMillis() }
    /** Refresh everything, then say how it went. */
    fun refreshAll(what: String = "Everything") = scope.launch {
        val jobs = refresh(); jobs.forEach { it.join() }
        toast(if (linked == false) "Your PC didn't answer. Showing the last readings." else "$what is up to date")
    }
    fun refreshOne(kind: String, name: String) = scope.launch {
        (if (kind == "weather") refresh().take(1) else listOf(refreshTile(kind))).forEach { it.join() }
        toast(if (linked == false) "Your PC didn't answer" else "$name updated")
    }
    private fun clock(at: Long) = java.text.DateFormat.getTimeInstance(java.text.DateFormat.SHORT).format(java.util.Date(at))

    // chat
    val chat = mutableStateListOf<Msg>()
    var thinking by mutableStateOf(false)
    var step by mutableStateOf("")
    private var nextId = 1L
    /** Past chats and pinned answers (ChatLog.kt, ChatVault.kt): open only while unlocked. */
    val chatHistory = ChatHistory(ctx, scope)
    /** The live chat's id in the history; a new one after "New chat" or a long break. */
    private var convoId = newConvoId()
    var historyOpen by mutableStateOf(false)
    /** What you searched for lately (SearchScreen), newest first. Kept in memory only and gone when Jarvis locks. */
    var recentSearches by mutableStateOf(listOf<String>())

    private var live: Job? = null
    private var backgroundAt = 0L
    private var idleMs = 15 * 60000L

    // reconnecting: the PC may be off or restarting when the app opens, or go away while it is open
    private val wake = Channel<Unit>(Channel.CONFLATED)   // a network change or coming to the front: retry now
    private var watcher: Job? = null
    private var foreground by mutableStateOf(false)
    private var promptDue = false
    /** Bumped when the unlock prompt should come up by itself (the lock screen watches it). */
    var unlockNudge by mutableStateOf(0)
        private set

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
        setRole(dev)
        phase = Phase.Locked
        doUnlock(authorize)
    }

    suspend fun unlock(authorize: suspend (Signature, String) -> Signature?) = guard { doUnlock(authorize) }

    private suspend fun doUnlock(authorize: suspend (Signature, String) -> Signature?) {
        val id = deviceId ?: run { phase = Phase.Pair; return }
        // the challenge and the fingerprint prompt run side by side: the prompt comes up at once instead of after a round trip to
        // the PC. The signature is only fed the challenge after the finger, so nothing about what is signed changes. If the PC
        // can't be reached, the failed request cancels the prompt (and the error path is the same as before).
        val (sig, ch) = try {
            coroutineScope {
                val challenge = async { api.post("/api/unlock/start", JSONObject().put("native", true)).getString("challenge") }
                val s = authorize(Keys.mainSigner(), "Unlock Jarvis") ?: throw Declined()   // also cancels the challenge
                s to challenge.await()
            }
        } catch (_: Declined) { if (!foreground) promptDue = true; return }
        chatHistory.open(id)   // inside the Keystore's two minutes after the fingerprint
        sig.update(Keys.message("unlock", host, ch))
        val r = api.post("/api/unlock/native", JSONObject().put("deviceId", id).put("challenge", ch).put("signature", Keys.b64u(sig.sign())))
        api.token = r.getString("token")
        TimerSync.session = api   // timers sync with their words while unlocked (TimerSync.kt)
        idleMs = r.optLong("idleMs", idleMs)
        setRole(r.optJSONObject("device"))
        phase = Phase.Ready
        Feel.cue(Cue.Unlock)
        linked = true
        refresh()
        loadActions()   // fills the personal widgets' snapshot (saveWidgetSnapshot)
        startLive()
        resumeChat()
        TimerSync.soon(appCtx)
    }

    fun lock() {
        val t = api.token
        api.token = null
        TimerSync.session = null
        live?.cancel()
        chatHistory.close()
        Undo.clear()   // nothing to take back once locked
        closeKnows()
        stock = null; stockNote = null   // the owner's numbers are not kept past the lock
        recentSearches = emptyList(); SearchNav.open = false; SearchNav.chat = null
        if (t != null) scope.launch { runCatching { Api(host).also { it.token = t }.post("/api/lock") } }
        if (phase == Phase.Ready) phase = Phase.Locked
    }

    fun unpair() {
        lock()
        Keys.reset()
        deviceId = null
        prefs.edit().remove("device").remove("weather").remove("wxDetail").remove("wxDetailAt").remove("pc").remove("resident").apply()
        WidgetSnapshot.clear(appCtx); WidgetFeed.clear(appCtx); scope.launch { runCatching { updateAllWidgets(appCtx) } }
        resident = false
        snaps.clear(); lists.clear(); listItems.clear(); priced.clear(); routines.clear(); trip = null
        weather = null; weatherDetail = null; tiles.clear(); chat.clear(); photoSent.clear()
        chatHistory.wipe(); convoId = newConvoId(); historyOpen = false
        Timers.clear(appCtx)
        phase = Phase.Pair
    }

    // the app went to the background / came back: past the PC's idle time the session is gone anyway, so lock now
    /** Past the PC's idle time since the app was last in front, the session is gone anyway: lock now (hands-free start). */
    fun checkIdle() { if (phase == Phase.Ready && backgroundAt > 0 && System.currentTimeMillis() - backgroundAt > idleMs) lock() }
    fun onBackground() { backgroundAt = System.currentTimeMillis(); foreground = false }
    fun onForeground() {
        foreground = true
        if (phase == Phase.Ready && backgroundAt > 0 && System.currentTimeMillis() - backgroundAt > idleMs) lock()
        else if (phase == Phase.Ready) { refresh(); startLive() }
        backgroundAt = 0
        if (phase == Phase.Locked && promptDue) { promptDue = false; unlockNudge++ }
        wake.trySend(Unit)
    }

    /** The phone's network changed (Wi-Fi, mobile data, Tailscale coming up): whatever is waiting to retry tries now. */
    fun onNetwork() { wake.trySend(Unit); if (linked == false) why = whyOffline(lastErr, phoneNet(appCtx)) }

    // Locked and the PC can't be reached: keep checking (backoff, sooner on a network change or coming to the front),
    // and once it answers bring the unlock prompt up again, so the app never has to be closed and reopened.
    private fun waitForPc() {
        if (watcher?.isActive == true) return
        watcher = scope.launch {
            retryUntil(Backoff(), wake) { phase != Phase.Locked || (foreground && api.alive()) }
            if (phase != Phase.Locked) return@launch
            linked = true; error = null
            if (foreground) unlockNudge++ else promptDue = true
        }
    }

    // ---------- data ----------
    fun refresh(): List<Job> {
        val w = scope.launch {
            runCatching { api.post("/api/weather") }.onSuccess { j ->
                linked = true
                if (j.optBoolean("ok")) Weather.parse(j)?.let { w ->
                    val old = weather
                    weather = w; prefs.edit().putString("weather", j.toString()).apply()
                    if (old != null) {
                        val fresh = w.alerts.filter { a -> old.alerts.none { it.event == a.event } }
                        if (fresh.isNotEmpty()) Feel.cue(Cue.Alert)
                        if (fresh.isNotEmpty()) tell("alerts", "New", "New alert", fresh.first().event + (fresh.first().ends.takeIf { it.isNotBlank() }?.let { " · until ${untilText(it)}" } ?: ""))
                        else if (w.temp != null && old.temp != null && w.temp != old.temp) {
                            // only a real change is news: a refresh that found the same temperature says nothing
                            val d = w.temp - old.temp
                            tell("weather", if (d > 0) "Warmer" else "Cooler", if (d > 0) "Warmer now" else "Cooler now", "${w.temp}°, ${if (d > 0) "up $d°" else "down ${-d}°"} since ${clock(old.at)}")
                        }
                    }
                }
            }.onFailure { onFail(it) }
        }
        return listOf(w) + (if (resident) emptyList() else listOf(loadStock())) + (if (resident) listOf("alerts", "news", "lists") else listOf("pc", "alerts", "news", "lists")).map { refreshTile(it) }
    }

    fun refreshTile(kind: String): Job {
        return scope.launch {
            runCatching { api.post("/api/tile", JSONObject().put("kind", kind)) }.onSuccess { j ->
                val (text, source) = cleanTool(j.optString("text"))
                val t = Tile(kind, j.optBoolean("ok"), text.ifEmpty { j.optString("text") }, source, j.optLong("at", System.currentTimeMillis()))
                val old = tiles[kind]
                tiles[kind] = t
                val wasHot = pcHot
                if (kind == "pc" && t.ok) pcHot = meters(t.text).filter { (k, v) -> v >= PC_HOT || (k in wasHot && v >= PC_CALM) }.map { it.first }.toSet()
                if (t.ok && old != null && old.text != t.text) when (kind) {
                    "pc" -> {
                        val a = meters(old.text).toMap(); val b = meters(t.text).toMap()
                        val cpu = b["CPU"]; val ram = b["RAM"]; val dc = (cpu ?: 0) - (a["CPU"] ?: 0)
                        val high = pcHot; val wasHigh = wasHot
                        // only news when the load moved a lot or crossed the limit, not every routine check
                        if (dc > 15 || dc < -15 || high != wasHigh) tell("pc", if (high.size > wasHigh.size || dc > 15) "Busier" else "Calmer", if (high.isEmpty()) "PC calmer" else "PC working hard",
                            if (high.isEmpty()) listOfNotNull(cpu?.let { "CPU $it%" }, ram?.let { "RAM $it%" }).joinToString(", ")
                            else if (high.all { (b[it] ?: 0) >= PC_HOT }) high.joinToString(", ") { k -> "$k ${b[k]}%" } + " · over your $PC_HOT% limit"
                            else high.joinToString(", ") { k -> "$k ${b[k]}% " + if ((b[k] ?: 0) >= PC_HOT) "(over $PC_HOT%)" else "(still high)" })
                    }
                    "news" -> tell("news", "New", "Headlines updated", plain(t.text).lineSequence().firstOrNull { it.isNotBlank() }?.trim()?.take(70) ?: "")
                    "lists" -> tell("lists", "Changed", "Lists changed", plain(t.text).lineSequence().firstOrNull { it.isNotBlank() }?.trim()?.take(70) ?: "")
                    "alerts" -> if (weather == null) tell("alerts", "New", "Alerts updated", plain(t.text).take(70))
                }
                if (kind != "pc" && t.ok) snaps.put("tile:$kind", JSONObject().put("text", t.text).put("source", t.source).put("at", t.at))
                if (kind == "pc" && t.ok) {
                    prefs.edit().putString("pc", JSONObject().put("text", t.text).put("at", t.at).toString()).apply()
                    val m = meters(t.text).toMap()
                    if (pcHistory.lastOrNull()?.at != t.at) { pcHistory.add(PcSample(t.at, m["CPU"], m["RAM"], m["GPU"])); while (pcHistory.size > 120) pcHistory.removeAt(0) }
                }
            }.onFailure { onFail(it) }
        }
    }

    // the live connection while the app is open: anything Jarvis has for the phone arrives within a moment
    private fun startLive() {
        if (live?.isActive == true) return
        live = scope.launch {
            val backoff = Backoff()
            while (isActive && phase == Phase.Ready) {
                val r = runCatching { api.post("/api/inbox/wait", timeoutMs = 40000) }
                r.onSuccess { j ->
                    if (linked == false) refresh()   // back after a gap: the screens catch up at once
                    linked = true
                    backoff.reset()
                    TimerSync.maybe(appCtx)   // timers set on the PC (by voice at the desk) come down within about a minute
                    val items = j.optJSONArray("items")
                    for (i in 0 until (items?.length() ?: 0)) items!!.optJSONObject(i)?.let {
                        val text = it.optString("text")
                        // Jarvis's smart weather alerts: a notification on the Weather channel and a note, not a chat line
                        if (it.optString("kind") == "weather") {
                            if (Bell.isMuted(appCtx, WeatherAlerts.muteKey(it))) return@let   // muted from the bell: no note either
                            val shown = WeatherAlerts.show(appCtx, it)
                            Feel.cue(Cue.Alert)
                            tell("weather", "Alert", "Weather alert", plain(text).trim().take(120), list = !shown)
                            loadWeatherDetail()
                            return@let
                        }
                        // a task on the PC waits for this phone (TaskPhone.kt): a high-priority notification that opens the Agent screen
                        if (it.optString("kind") == "task-phone") {
                            Feel.cue(Cue.Alert)
                            TaskPhoneAlert.show(appCtx, plain(text).trim())
                            loadTasks(open = true)
                            return@let
                        }
                        // the PC's own load alerts go where the phone's do (the notification centre), stamped with when they fired,
                        // since a spike may be over by the time you look; everything else is Jarvis talking, so it goes to chat
                        if (Regex("""\b(CPU|RAM|GPU|memory)\b.*\d+%.*limit""", RegexOption.IGNORE_CASE).containsMatchIn(text))
                            { Feel.cue(Cue.Alert); tell("pcspike", "Spike", "PC hit its limit", plain(text).trim().trimEnd('.') + " · at " + java.text.SimpleDateFormat("h:mm a", java.util.Locale.getDefault()).format(java.util.Date()).lowercase()) }
                        else { Feel.cue(Cue.Reply); add(false, text, notice = true) }
                    }
                }.onFailure { e ->
                    onFail(e)
                    if (e is ApiError && e.status == 401) return@launch
                    if (withTimeoutOrNull(backoff.next()) { wake.receive() } != null) backoff.reset()
                }
            }
        }
    }

    // ---------- voice ----------
    var listening by mutableStateOf(false)
    /** Words for the chat box to take (an unsure voice guess to fix); the box clears it once taken. */
    var draft by mutableStateOf<String?>(null)
    /** Hands-free (QuickVoice.kt): after a reply, keep listening a few seconds for a follow-up (owner's choice, 2026-12-08). */
    var followUp by mutableStateOf(prefs.getBoolean("followUp", true))
    /** Hands-free replies are shown, not spoken, while the phone is on silent or vibrate and no headphones or car are connected. */
    var quietOnSilent by mutableStateOf(prefs.getBoolean("quietOnSilent", true))
    fun saveHandsFree() { prefs.edit().putBoolean("followUp", followUp).putBoolean("quietOnSilent", quietOnSilent).apply() }
    /** The last voice turn's words and Jarvis's answer, for the hands-free caption. Blank words: nothing was heard. */
    var lastHeard by mutableStateOf("")
        private set
    var lastReply by mutableStateOf("")
        private set
    /** Until a reply being read aloud has finished. */
    suspend fun awaitSpeech() { sayJob?.join() }

    /**
     * Hold to talk: records until stopTalking(), then the PC hears it (Whisper) and answers like a typed message.
     * quick: a hands-free turn, which says nothing when nothing was heard (the caption just goes) and reads the answer aloud
     * only if speak() still says so when it arrives (the caption may have been closed, or the phone is on silent).
     * Returns the turn, or null when one is already running.
     */
    fun startTalking(quick: Boolean = false, speak: () -> Boolean = { true }): Job? {
        if (listening || thinking) return null
        hush()
        dropTalk = false
        listening = true
        Feel.cue(Cue.Listen)
        lastHeard = ""; lastReply = ""
        return scope.launch {
            val pcm = try { voice.record() } finally { listening = false }
            if (dropTalk) { dropTalk = false; return@launch }   // cancelled on the listening screen: nothing is sent
            if (pcm.size < 16000 * 2 * 3 / 10) return@launch   // under 0.3 s: a tap, not speech
            Feel.cue(Cue.Heard)
            thinking = true; step = "Listening"
            val mine = add(true, "…")
            var planned = false
            var silent = false
            var resend: String? = null
            try {
                // the words are not known until the PC hears them, so the PC drops the location unless they are about a drive
                val body = JSONObject().put("audio", android.util.Base64.encodeToString(pcm, android.util.Base64.NO_WRAP))
                    .put("localReminders", true).styled()   // "remind me ... when I get home" comes back as words only; the phone keeps it
                here()?.let { body.put("here", it) }
                val last = api.stream("/api/voice", body) { line ->
                    if (line.has("heard")) { val h = line.optString("heard"); silent = h.isBlank(); if (!silent) { replace(mine, h); lastHeard = h }; step = "Thinking" }
                    else if (line.optString("status") == "trip_plan") { planned = true; step = "Planning the trip" }
                    else line.optString("label").ifEmpty { line.optString("status") }.takeIf { it.isNotEmpty() && !line.has("reply") }?.let { step = plainStep(it) }
                }
                if (silent) {
                    // silence (a mic opened by mistake, or a pause before speaking): no "(nothing heard)" turn in the chat
                    chat.removeAll { it.id == mine }; keep()
                    if (!quick) toast("I didn't hear anything. Tap the mic to try again.")
                    return@launch
                }
                if (last.optBoolean("local")) {
                    // the PC heard a smart reminder and ran nothing: it is made here, on the phone (Reminders.kt)
                    val heard = lastHeard
                    val reply = Reminders.fromChat(appCtx, heard)
                    if (reply == null) { chat.removeAll { it.id == mine }; keep(); resend = heard; return@launch }   // not one after all: ask the PC as typed
                    val rid = add(false, reply)
                    Feel.cue(Cue.Reply)
                    lastReply = reply
                    if (speak()) say(reply, rid)
                    return@launch
                }
                if (last.optBoolean("unsure")) {
                    // Whisper was not sure: nothing ran on the PC. Check it here instead of acting on a guess; the words go in the box to fix.
                    val heard = chat.firstOrNull { it.id == mine }?.text.orEmpty()
                    draft = heard
                    val rid = add(false, "Not sure I heard that right. Send it as is, or fix it in the box below.", ask = heard, askLabel = "Yes, send it")
                    lastReply = "Not sure I heard that right. Open Jarvis to send it or fix it."
                    if (speak()) say("Did I get that right?", rid)
                    return@launch
                }
                val sources = Sources.parse(last.optJSONArray("sources"))
                val reply = last.optString("reply").ifEmpty { last.optString("error", "No answer.") }.let { if (sources.isEmpty()) it else Sources.withoutList(it) }
                val rid = add(false, reply, sources = sources)
                Feel.cue(Cue.Reply)
                lastReply = reply
                if (last.optString("reply").isNotEmpty() && speak()) say(reply, rid)   // asked by voice: answered by voice
                if (planned) openGlobe()
            } catch (e: Exception) {
                onFail(e)
                val why = if (e is ApiError && !unreachable(e)) e.message ?: "Something went wrong." else "The PC can't be reached right now."
                add(false, why, notice = true)
                lastReply = why
            } finally { thinking = false; step = ""; TimerSync.soon(appCtx); resend?.let { send(it) } }   // a voice turn may have set a timer on the PC
        }
    }
    fun stopTalking() = voice.stop()
    private var dropTalk = false
    /** Stop listening and throw the recording away. */
    fun cancelTalking() { dropTalk = true; voice.stop() }

    /** What the mark shows: your voice first, then his, then thinking. */
    val mood: Mood get() = when { listening -> Mood.Listen; voice.talking -> Mood.Talk; thinking -> Mood.Think; else -> Mood.Idle }

    var speakingId by mutableStateOf<Long?>(null)
    private var sayJob: Job? = null
    private var says = 0
    /**
     * A reply read aloud, in the voice and at the speed chosen in You > Voice. Jarvis's voice (Kokoro on the PC): the first sentence
     * goes alone and starts at once, and each next part is voiced while the one before it plays. If the PC can't voice even the first
     * part (asleep, unreachable, no Kokoro), the phone's own voice reads it instead, so a spoken question still gets a spoken answer.
     */
    fun say(text: String, id: Long? = null) {
        sayJob?.cancel()
        if (Gestures.muted) { speakingId = null; return }   // face down (Gestures.kt): the reply stays on screen, unspoken
        sayJob = scope.launch {
            val hold = "say" + (++says)   // its own tag: a cancelled reply's release can't end the next one's watch
            Flip.hold(appCtx, hold)
            speakingId = id
            try {
                val words = plain(text).take(1200)
                if (voiceSource == VoiceSource.Phone || !sayOnPc(words)) voice.speakOnPhone(words, speechRate, phoneVoice)
            } finally { if (speakingId == id) speakingId = null; Flip.release(hold) }
        }
    }
    /** False when nothing could be voiced on the PC (the phone's voice takes over); true once any part played. */
    private suspend fun sayOnPc(words: String): Boolean = kotlinx.coroutines.coroutineScope {
        val parts = speechChunks(words)
        val ready = Channel<ByteArray>(1)
        var voiced = 0
        val fetch = launch {
            try {
                for (p in parts) {
                    val body = JSONObject().put("text", p)
                    if (speechRate != 1f) body.put("rate", speechRate.toDouble())
                    ready.send(api.postBytes("/api/speak", body)); voiced++
                }
            }
            catch (e: Exception) { if (e !is kotlinx.coroutines.CancellationException) onFail(e) }
            finally { ready.close() }
        }
        try { voice.playAll(ready) } finally { fetch.cancel() }
        voiced > 0 || parts.isEmpty()
    }
    /** Jarvis just planned a drive: refresh the trip and fly the globe to it. */
    private fun openGlobe() { scope.launch { runCatching { api.post("/api/trip") }.onSuccess { trip = TripInfo.parse(it); tripLoaded = true; snaps.put("trip", it) } }; GlobeNav.open = true }
    fun hush() { sayJob?.cancel(); voice.stopPlaying(); speakingId = null }

    // ---------- chat ----------
    /** Sends a message. While the PC is offline it waits in the chat instead (queued) and goes once the PC is back. */
    fun send(text: String) {
        val q = text.trim()
        if (q.isEmpty()) return
        // a smart reminder ("remind me to ... when I get home"): kept on this phone, so it works with the PC away too (Reminders.kt).
        // A timer, alarm or clock-time reminder ("set a timer for 10 minutes"): made on this phone and synced with the PC (Timers.kt)
        // (not while a turn runs: nothing is made that the chat can't show)
        if (!thinking) (Reminders.fromChat(appCtx, q) ?: Timers.fromChat(appCtx, q))?.let { reply ->
            add(true, q); Feel.cue(Cue.Send)
            val rid = add(false, reply); Feel.cue(Cue.Reply)
            if (readAloud && linked != false) say(reply, rid)
            return
        }
        if (linked == false && phase == Phase.Ready) { add(true, q, queued = true); Feel.cue(Cue.Send); wake.trySend(Unit); return }
        if (thinking) return
        val id = add(true, q)
        Feel.cue(Cue.Send)
        thinking = true; step = ""
        scope.launch { turn(id, q) }
    }

    /** Takes a waiting message back out of the chat before it is sent. */
    fun unqueue(id: Long) { if (chat.removeAll { it.id == id && it.queued }) keep() }

    private var flushing: Job? = null
    /** The PC is back: send what was typed while it was away, one at a time and in order, each with its own reply. */
    private fun flushQueue() {
        if (flushing?.isActive == true || phase != Phase.Ready || chat.none { it.queued }) return
        flushing = scope.launch {
            // typed too long ago to send unasked: it stays, with a button to send it now
            val now = System.currentTimeMillis()
            for (m in chat.filter { it.queued && now - it.at > QUEUE_TTL_MS }) {
                setQueued(m.id, false)
                add(false, "“${m.text.take(60)}” waited over 12 hours for your PC, so I didn't send it by myself.", notice = true, ask = m.text, askLabel = "Send it now")
            }
            while (phase == Phase.Ready && linked == true) {
                if (thinking) { kotlinx.coroutines.delay(400); continue }
                val m = dueQueued(chat, System.currentTimeMillis()).firstOrNull() ?: break
                setQueued(m.id, false)
                thinking = true; step = ""
                turn(m.id, m.text)
            }
        }
    }
    private fun setQueued(id: Long, on: Boolean) { val i = chat.indexOfFirst { it.id == id }; if (i >= 0) chat[i] = chat[i].copy(queued = on) }

    /** One chat turn for message id (already shown), with thinking already set. */
    private suspend fun turn(id: Long, q: String) {
            try {
                var planned = false
                val body = JSONObject().put("text", q).styled()
                if (tripWords.containsMatchIn(q)) here()?.let { body.put("here", it) }   // only a drive question carries it
                val last = api.stream("/api/chat", body) { line ->
                    if (line.optString("status") == "trip_plan") planned = true
                    line.optString("label").ifEmpty { line.optString("status") }.takeIf { it.isNotEmpty() && !line.has("reply") }?.let { step = plainStep(it) }
                }
                val sources = Sources.parse(last.optJSONArray("sources"))
                val reply = last.optString("reply").ifEmpty { last.optString("error", "No answer.") }.let { if (sources.isEmpty()) it else Sources.withoutList(it) }
                val rid = add(false, reply, sources = sources)
                Feel.cue(Cue.Reply)
                if (readAloud && last.optString("reply").isNotEmpty()) say(reply, rid)
                if (planned) openGlobe()
            } catch (e: Exception) {
                onFail(e)
                // the PC went away mid-send: the message waits for it rather than failing (it goes again once the PC is back)
                if (unreachable(e)) setQueued(id, true)
                else add(false, (e as? ApiError)?.message ?: "Something went wrong.", notice = true, ask = q)
            } finally { thinking = false; step = ""; TimerSync.soon(appCtx) }   // a turn may have set or cancelled a timer on the PC
    }

    /** The JPEG each recent photo question sent, by its message id, so Retry can send the same picture again. Memory only; the last few. */
    private val photoSent = LinkedHashMap<Long, String>()

    /**
     * A photo and an optional question to the PC (POST /api/photo): the main local model looks at it in memory and answers.
     * jpegB64 comes from photoJpeg (Photo.kt), thumb from photoThumb. Share to Jarvis can call this too.
     */
    fun askPhoto(jpegB64: String, thumb: androidx.compose.ui.graphics.ImageBitmap?, question: String) {
        if (thinking) return
        val q = question.trim().take(500)
        val mine = add(true, q, photo = thumb)
        photoSent[mine] = jpegB64
        while (photoSent.size > 3) photoSent.remove(photoSent.keys.first())
        Feel.cue(Cue.Send)
        thinking = true; step = "Looking at the photo"
        scope.launch {
            try {
                // the PC gives the model 40 s; a cold model load can add more
                val r = api.post("/api/photo", JSONObject().put("image", jpegB64).put("text", q), timeoutMs = 90000)
                val reply = r.optString("reply").ifEmpty { r.optString("error", "No answer.") }
                val rid = add(false, reply)
                Feel.cue(Cue.Reply)
                if (readAloud && r.optString("reply").isNotEmpty()) say(reply, rid)
            } catch (e: Exception) {
                onFail(e)
                add(false, if (e is ApiError && !unreachable(e)) e.message ?: "Something went wrong." else "The PC can't be reached right now.", notice = true)
            } finally { thinking = false; step = "" }
        }
    }
    /**
     * A question about what was on screen when the line was summoned (ScreenRead.kt). The screen's text goes with it to
     * /api/chat; a screen that is mostly a picture goes as its screenshot to /api/photo. The chat shows only the short ask
     * ("Summarize my screen (Messages)"), never the screen's text. For the line: lastHeard is the ask, lastReply the answer.
     * Returns the turn, or null while another is running.
     */
    fun askScreen(screen: Screen, kind: ScreenAsk, question: String, speak: () -> Boolean): Job? {
        if (thinking || listening) return null
        hush()
        val shown = screenShown(kind, screen.app, question)
        val photo = screen.useShot
        lastHeard = shown; lastReply = ""
        add(true, shown, photo = if (photo) screen.thumb() else null)
        Feel.cue(Cue.Send)
        thinking = true; step = if (photo) "Looking at the screen" else "Reading the screen"
        return scope.launch {
            try {
                var sources = emptyList<Source>()
                val reply = if (photo) {
                    val jpeg = withContext(Dispatchers.Default) { screen.jpeg() }
                    if (jpeg == null) "I couldn't read the screen." else {
                        val r = api.post("/api/photo", JSONObject().put("image", jpeg).put("text", screenPhotoQuestion(kind, question)), timeoutMs = 90000)
                        r.optString("reply").ifEmpty { r.optString("error", "No answer.") }
                    }
                } else {
                    val last = api.stream("/api/chat", JSONObject().put("text", screenPrompt(kind, screen.app, screen.text, question)).styled()) { line ->
                        line.optString("label").ifEmpty { line.optString("status") }.takeIf { it.isNotEmpty() && !line.has("reply") }?.let { step = plainStep(it) }
                    }
                    sources = Sources.parse(last.optJSONArray("sources"))
                    last.optString("reply").ifEmpty { last.optString("error", "No answer.") }.let { if (sources.isEmpty()) it else Sources.withoutList(it) }
                }
                val rid = add(false, reply, sources = sources)
                Feel.cue(Cue.Reply)
                lastReply = reply
                if (reply.isNotBlank() && speak()) say(reply, rid)
            } catch (e: Exception) {
                onFail(e)
                val why = if (e is ApiError && !unreachable(e)) e.message ?: "Something went wrong." else "The PC can't be reached right now."
                add(false, why, notice = true)
                lastReply = why
            } finally { thinking = false; step = "" }
        }
    }

    /** Ask about the photo of message [id] again, if its picture is still in memory. */
    fun retryPhoto(id: Long): Boolean {
        val m = chat.firstOrNull { it.id == id } ?: return false
        val jpeg = photoSent[id] ?: return false
        askPhoto(jpeg, m.photo, m.text)
        return true
    }
    fun canRetryPhoto(id: Long) = photoSent.containsKey(id)

    /**
     * Live camera (Look.kt): one frame and a question to the PC (POST /api/photo, the same look as a photo question).
     * shown is the question as you asked it, for the chat; prompt is what goes to the PC (LookLabels.prompt). Both lines
     * go into the chat with the frame, so a look is not lost when the camera closes. Returns null while another turn runs.
     */
    suspend fun lookAsk(jpegB64: String, thumb: androidx.compose.ui.graphics.ImageBitmap?, shown: String, prompt: String): LookReply? {
        if (thinking) return null
        add(true, shown.trim().ifEmpty { "What is this?" }.take(500), photo = thumb)
        Feel.cue(Cue.Send)
        thinking = true; step = "Looking"
        try {
            val r = api.post("/api/photo", JSONObject().put("image", jpegB64).put("text", prompt.take(LookLabels.MAX_TEXT)), timeoutMs = 90000)
            val raw = r.optString("reply")
            if (raw.isBlank()) {
                val why = r.optString("error", "No answer.")
                add(false, why, notice = true)
                return LookReply(why, emptyList(), failed = true)
            }
            val got = LookLabels.parse(raw)
            val rid = add(false, got.text)
            Feel.cue(Cue.Reply)
            return got.copy(id = rid)
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            onFail(e)
            val why = if (e is ApiError && !unreachable(e)) e.message ?: "Something went wrong." else "The PC can't be reached right now."
            add(false, why, notice = true)
            return LookReply(why, emptyList(), failed = true)
        } finally { thinking = false; step = "" }
    }

    private fun add(mine: Boolean, text: String, notice: Boolean = false, ask: String? = null, askLabel: String? = null, sources: List<Source> = emptyList(), photo: androidx.compose.ui.graphics.ImageBitmap? = null, queued: Boolean = false): Long {
        val id = nextId++; chat.add(Msg(id, mine, text, System.currentTimeMillis(), notice, ask, askLabel, sources, photo, queued)); keep(); return id
    }
    private fun replace(id: Long, text: String) { val i = chat.indexOfFirst { it.id == id }; if (i >= 0) { chat[i] = chat[i].copy(text = text); keep() } }

    // ---------- chat history (owner's ask, 2026-12-08) ----------
    private fun newConvoId() = java.util.UUID.randomUUID().toString()
    /** Saves the live chat as it stands (nothing until you have said something in it). */
    private fun keep() { if (chatHistory.ready) chatHistory.save(ChatLogs.fromChat(convoId, chat)) }

    /** After unlock: a chat still in memory carries on; otherwise the last one comes back if it was within RESUME_MS. */
    private fun resumeChat() {
        if (!chatHistory.ready) return
        if (chat.any { it.mine }) { keep(); return }
        val last = chatHistory.log.convos.firstOrNull()?.takeIf { System.currentTimeMillis() - it.updated < ChatLogs.RESUME_MS } ?: return
        load(last)
    }

    private fun load(c: Convo) {
        val notices = chat.filter { !it.mine }   // anything that came in while locked stays, after the old lines
        chat.clear()
        c.lines.forEach { l -> chat.add(Msg(nextId++, l.mine, l.text, l.at, l.notice, sources = l.sources)) }
        chat.addAll(notices.map { it.copy(id = nextId++) })
        convoId = c.id
        keep()
    }

    /** A clean chat. The PC keeps its own short memory of the talk; this only starts a new page here. */
    fun newChat() {
        if (thinking) return
        hush(); chat.clear(); convoId = newConvoId(); historyOpen = false
    }

    /** Picks a saved chat back up in the Chat tab. */
    fun continueChat(id: String) {
        if (thinking) return
        val c = chatHistory.log.convos.firstOrNull { it.id == id } ?: return
        hush(); load(c); historyOpen = false
    }

    fun deleteChat(id: String) { chatHistory.delete(id); if (id == convoId) { chat.clear(); convoId = newConvoId() } }

    /** Pins an answer with the question before it. at/text identify it in the live chat and in saved ones alike. */
    fun togglePin(at: Long, answer: String, question: String, convo: String = convoId) {
        val key = ChatLogs.pinKey(at, answer)
        when {
            !chatHistory.enabled -> toast("Turn on chat history in You to pin answers")
            !chatHistory.ready -> toast("Lock and unlock Jarvis to open your history")
            chatHistory.pinned(key) -> { val before = chatHistory.log; chatHistory.unpin(key); Undo.offer("Answer unpinned") { chatHistory.restore(before) } }
            else -> { chatHistory.pin(Pin(key, at, convo, question, answer, System.currentTimeMillis())); toast("Pinned. Find it in History.") }
        }
    }

    fun setHistory(on: Boolean) { chatHistory.setEnabled(on, deviceId?.takeIf { phase == Phase.Ready }); if (on) keep() }

    // ---------- actions (owner-approved 2026-12-05): routines, lists, the trip ----------
    /** The fingerprint prompt, set by the activity; a risky action signs its own text with it (server.js confirm). */
    var authorize: Authorize? = null
    val routines = mutableStateListOf<Routine>()
    val lists = mutableStateListOf<ListInfo>()
    val listItems = mutableStateMapOf<String, List<String>>()
    var trip by mutableStateOf<TripInfo?>(null)
    /** Home on the globe (lat, lon), for the fly-in when nothing is planned. */
    var home: Pair<Double, Double>? = null
    /** The trip globe's data: the plan with its map section (route, ends, stops, weather). */
    suspend fun tripData(): JSONObject {
        runCatching { api.post("/api/globe") }.getOrNull()?.optJSONObject("home")?.let { home = it.optDouble("lat") to it.optDouble("lon") }
        return api.post("/api/trip")
    }
    /** One News section (empty: the first), from the PC: { sections, section, items }. */
    suspend fun news(section: String): JSONObject = api.post("/api/news", JSONObject().put("section", section)).also { j ->
        if (!j.has("error") && (j.optJSONArray("items")?.length() ?: 0) > 0) {
            snaps.put("news:$section", j)
            j.optString("section").takeIf { it.isNotEmpty() && it != section }?.let { snaps.put("news:$it", j) }
        }
    }
    /** A road or traffic map tile (PNG) from the PC's tile cache. */
    suspend fun mapTile(layer: String, z: Int, x: Int, y: Int): ByteArray = api.postBytes("/api/map", JSONObject().put("layer", layer).put("z", z).put("x", x).put("y", y))
    /** The Weather page's radar (RadarArt.kt): frame times, storm cells and home. Home comes from the globe's pin when the answer has none. */
    suspend fun radar(): JSONObject {
        if (home == null) runCatching { api.post("/api/globe") }.getOrNull()?.optJSONObject("home")?.let { home = it.optDouble("lat") to it.optDouble("lon") }
        return api.post("/api/radar")
    }
    /** One radar tile (transparent PNG) for frame time t, from the PC. */
    suspend fun radarTile(t: Long, z: Int, x: Int, y: Int): ByteArray = api.postBytes("/api/map", JSONObject().put("layer", "radar").put("z", z).put("x", x).put("y", y).put("t", t))
    var tripLoaded by mutableStateOf(false)
    var note by mutableStateOf<String?>(null)   // the last action's answer, shown briefly
    var acting by mutableStateOf<String?>(null)

    // a long task on the lock screen (LiveStatus.kt): a turn or routine still running 4 s after you leave the app
    init {
        scope.launch {
            var since = 0L; var shown = false; var routine = false
            androidx.compose.runtime.snapshotFlow { Triple(thinking || acting != null, LiveStatus.workLine(step, acting != null), foreground) }
                .collectLatest { (busy, line, front) ->
                    if (!busy) { if (shown || front) LiveStatus.finished(appCtx, background = shown && !front, routine = routine); shown = false; since = 0L; return@collectLatest }
                    if (since == 0L) since = System.currentTimeMillis()
                    routine = acting != null
                    if (front) { if (shown) LiveStatus.clearWork(appCtx); shown = false; return@collectLatest }
                    kotlinx.coroutines.delay((since + 4000 - System.currentTimeMillis()).coerceAtLeast(0))
                    LiveStatus.working(appCtx, line, since); shown = true
                }
        }
    }

    fun loadActions() {
        scope.launch {
            if (resident) routines.clear()
            else runCatching { api.post("/api/routines") }.onSuccess { j -> routines.clear(); routines.addAll(Routine.parse(j)); snaps.put("routines", j) }.onFailure { onFail(it) }
            runCatching { api.post("/api/lists") }.onSuccess { j ->
                lists.clear(); lists.addAll(ListInfo.parse(j)); snaps.put("lists", j)
                // a list that is gone on the PC goes from the phone too
                val names = lists.map { it.name }.toSet()
                snaps.keys("list:").filter { it !in names }.forEach { snaps.remove("list:$it"); listItems.remove(it); priced.remove(it) }
            }.onFailure { onFail(it) }
            runCatching { api.post("/api/trip") }.onSuccess { j -> trip = TripInfo.parse(j); tripLoaded = true; snaps.put("trip", j) }.onFailure { onFail(it) }
            val g = WidgetSnapshot.groceryList(lists.map { it.name })
            if (g != null && g !in listsFresh) openList(g) else saveWidgetSnapshot()
        }
    }
    /** The personal widgets' snapshot (owner's choice A, 2026-12-06): saved only from what this unlocked session read. */
    private fun saveWidgetSnapshot() {
        val name = WidgetSnapshot.groceryList(lists.map { it.name })
        val grocery = name?.let { n -> WidgetSnapshot.Grocery(n, listItems[n].orEmpty(), lists.firstOrNull { it.name == n }?.count ?: listItems[n].orEmpty().size, priced[n]?.total?.takeIf { it > 0 }) }
        val now = System.currentTimeMillis(); val p = trip?.plan; val c = trip?.commute
        val leave = when {
            p?.leaveAt != null && p.leaveAt > now -> WidgetSnapshot.Leave(p.dest, p.leaveAt, p.travelMin, p.delayMin, true)
            c?.leaveAt != null && c.leaveAt > now -> WidgetSnapshot.Leave(c.where, c.leaveAt, c.travelMin, c.delayMin, false)
            else -> null
        }
        // the quick-actions and trip widgets: routine buttons (none on a resident's phone) and the next planned trip
        val actions = WidgetSnapshot.actions(routines.toList()) { WidgetFeed.clock(it) }
        val tripW = p?.leaveAt?.let { at -> WidgetSnapshot.Trip(p.dest, at, p.arriveAt, p.travelMin, p.delayMin, p.stops.size, p.advice ?: p.warnings.firstOrNull() ?: "") }
        scope.launch { runCatching { WidgetSnapshot.save(appCtx, grocery, leave, actions, tripW); updateAllWidgets(appCtx) } }
    }
    /** Lists read from the PC since the app opened (the rest of listItems may be the saved copy). */
    private val listsFresh = mutableSetOf<String>()
    fun openList(name: String) {
        scope.launch {
            runCatching { api.post("/api/list", JSONObject().put("name", name)) }
                .onSuccess { j -> listItems[name] = j.optJSONArray("items").strings(); PricedList.parse(j)?.let { priced[name] = it }; listsFresh.add(name); snaps.put("list:$name", j); saveWidgetSnapshot() }
                .onFailure { onFail(it) }
        }
    }
    fun runRoutine(name: String) = act(name, "/api/routine/run", JSONObject().put("name", name)) { loadActions() }
    fun undoRoutine(name: String) = act(name, "/api/routine/undo", JSONObject().put("name", name)) { loadActions() }
    fun addItems(list: String, text: String) {
        val items = text.split(',', '\n').map { it.trim() }.filter { it.isNotEmpty() }
        if (items.isEmpty()) return
        act(list, "/api/list/add", JSONObject().put("name", list).put("items", org.json.JSONArray(items)), quiet = true) { openList(list); loadActions() }
    }
    fun checkItem(list: String, item: String) {
        listItems[list] = listItems[list].orEmpty() - item   // at once; the PC's answer follows
        // checked off a shopping list = bought, so it counts toward "my usual" (not for to-do or packing lists)
        val bought = !Regex("to ?do|task|chore|pack", RegexOption.IGNORE_CASE).containsMatchIn(list)
        checked = list to item
        act(list, "/api/list/remove", JSONObject().put("name", list).put("item", item).put("bought", bought), quiet = true) { openList(list); loadActions() }
    }
    fun clearList(list: String) = act(list, "/api/list/clear", JSONObject().put("name", list)) { openList(list); loadActions() }
    /** Something shared from another app (Share.kt), kept as one line on a list on the PC (commas and all), then a toast. */
    fun saveShared(list: String, item: String) {
        scope.launch {
            try {
                val r = api.post("/api/list/add", JSONObject().put("name", list).put("items", org.json.JSONArray(listOf(item))))
                toast(when { (r.optJSONArray("dupes")?.length() ?: 0) > 0 -> "Already on your $list list"; r.optBoolean("ok") -> "Saved to your $list list"; else -> r.optString("error", "That didn't save.") })
                loadActions()
            } catch (e: Exception) { toast(if (e is ApiError && !unreachable(e)) e.message ?: "That didn't save." else "Can't reach the PC. Nothing saved."); onFail(e) }
        }
    }

    // ---------- grocery prices on the lists (src/core/prices on the PC) ----------
    /** Each open list's prices, store totals and the usual items not on it. */
    val priced = mutableStateMapOf<String, PricedList>()
    /** Known items for what is being typed in a list's add field. */
    val suggestions = mutableStateListOf<String>()
    /** The last item checked off (list, item), for Undo. */
    var checked by mutableStateOf<Pair<String, String>?>(null)
    /** A receipt read by the PC, waiting for the owner to check it; reading = the PC is reading one now. */
    var receipt by mutableStateOf<ReceiptDraft?>(null)
    var reading by mutableStateOf(false)
    /** The last saved receipt (id, words), for Undo. */
    var savedReceipt by mutableStateOf<Pair<String, String>?>(null)
    /** One item's price history, when its row is opened. */
    val history = mutableStateMapOf<String, PriceHistory>()

    fun uncheck() {
        val (list, item) = checked ?: return
        checked = null
        addOne(list, item)
    }
    /** One item onto a list at once (a usual item, a suggestion, Undo): shown before the PC answers, so quick taps never wait on each other. */
    fun addOne(list: String, item: String) {
        suggestions.clear()
        if (listItems[list].orEmpty().none { it.equals(item, ignoreCase = true) }) listItems[list] = listItems[list].orEmpty() + item
        priced[list]?.let { p -> priced[list] = p.copy(usuals = p.usuals.filterNot { it.name.equals(item, ignoreCase = true) }) }
        scope.launch {
            runCatching { api.post("/api/list/add", JSONObject().put("name", list).put("items", org.json.JSONArray(listOf(item)))) }
                .onSuccess { openList(list); loadActions() }
                .onFailure { note = if (unreachable(it)) "Can't reach the PC." else (it.message ?: "That didn't work."); onFail(it); openList(list) }
        }
    }
    fun addUsual(list: String, all: Boolean = false) = act(list, "/api/list/usual", JSONObject().put("name", list).put("all", all)) { openList(list); loadActions() }
    private var suggestJob: Job? = null
    fun suggest(text: String) {
        suggestJob?.cancel()
        val t = text.substringAfterLast(',').trim()
        if (t.length < 2 || resident) { suggestions.clear(); return }
        suggestJob = scope.launch {
            kotlinx.coroutines.delay(180)   // wait for a pause in typing
            runCatching { api.post("/api/list/suggest", JSONObject().put("text", t)) }
                .onSuccess { j -> suggestions.clear(); suggestions.addAll(j.optJSONArray("names").strings()) }
        }
    }
    fun loadHistory(item: String) {
        scope.launch { runCatching { api.post("/api/price", JSONObject().put("item", item)) }.onSuccess { history[item] = PriceHistory.parse(it) }.onFailure { onFail(it) } }
    }
    /** A receipt photo (JPEG, base64) to the PC, which reads it in memory; the draft comes back for checking. Nothing is saved yet. */
    fun readReceipt(jpegB64: String) {
        if (reading) return
        reading = true
        scope.launch {
            try {
                val r = api.post("/api/receipt/read", JSONObject().put("image", jpegB64), timeoutMs = 150000)
                if (r.optBoolean("ok")) receipt = ReceiptDraft.parse(r) else note = r.optString("error", "I could not read that receipt.")
            } catch (e: ApiError) { note = if (unreachable(e)) "Can't reach the PC." else e.message; onFail(e) }
            catch (e: Exception) { note = "Can't reach the PC."; onFail(e) }
            finally { reading = false }
        }
    }
    fun saveReceipt(d: ReceiptDraft, list: String) {
        val lines = org.json.JSONArray()
        for (l in d.lines) if (l.name.isNotBlank() && l.price.toDoubleOrNull() != null) lines.put(JSONObject().put("text", l.text).put("name", l.name.trim()).put("price", l.price.toDouble()).put("qty", l.qty))
        act("receipt", "/api/receipt/save", JSONObject().put("store", d.store.trim()).put("date", d.date).put("lines", lines).put("list", list), quiet = true) {
            receipt = null
            savedReceipt = (lastId ?: "") to "Saved ${lines.length()} prices from ${d.store.trim()}."
            openList(list)
        }
    }
    fun undoReceipt(list: String) {
        val id = savedReceipt?.first ?: return
        savedReceipt = null
        act("receipt", "/api/receipt/undo", JSONObject().put("id", id)) { openList(list) }
    }
    private var lastId: String? = null

    // one action; when the PC answers { confirm, action } the fingerprint signs that exact action, then it is sent again
    private fun act(what: String, path: String, body: JSONObject, quiet: Boolean = false, after: () -> Unit) {
        if (acting != null) return
        acting = what
        scope.launch {
            try {
                val r = postConfirmed(path, body) ?: run { note = "Cancelled."; return@launch }
                lastId = r.optString("id").ifEmpty { null }
                if (!quiet || r.has("text")) note = r.optString("text").ifEmpty { if (r.optBoolean("ok", true)) "Done." else "That didn't work." }
                after()
            } catch (e: ApiError) { note = if (unreachable(e)) "Can't reach the PC." else e.message; onFail(e) }
            catch (e: Exception) { note = "Can't reach the PC."; onFail(e) }
            finally { acting = null }
        }
    }

    /** Posts an action; when the PC answers { confirm, action }, the fingerprint signs that exact action and it is sent again.
     *  null: the fingerprint prompt was cancelled (or the activity has none), so nothing changed. */
    private suspend fun postConfirmed(path: String, body: JSONObject, expect: String? = null): JSONObject? {
        val r = api.post(path, body, timeoutMs = 120000)
        if (!r.has("confirm")) return r
        // expect: the action the app worked out itself (a phone answer, Agent.phoneAction); the fingerprint never signs anything else
        if (expect != null && r.optString("action") != expect) throw ApiError(409, "The PC asked to sign something other than what is shown. Nothing was sent.", path)
        val auth = authorize ?: return null
        val ch = api.post("/api/confirm/start").getString("challenge")
        val sig = auth(Keys.mainSigner(), r.getString("confirm").take(90)) ?: return null
        sig.update(Keys.message("confirm", host, ch, r.getString("action")))
        return api.post(path, body.put("challenge", ch).put("signature", Keys.b64u(sig.sign())), timeoutMs = 120000)
    }

    // ---------- smart alerts from the phone (owner only) ----------
    /** The alert switch being changed (its key) while the PC and the fingerprint answer; alertNote: what happened, shown on the card. */
    var alertPending by mutableStateOf<String?>(null)
        private set
    var alertNote by mutableStateOf<String?>(null)
    /** Turns one smart alert on or off on the PC (POST /api/alerts/set). Owner only: a resident's phone never offers it and the PC
     *  refuses it. The PC always asks for the fingerprint first ({ confirm, action }), so a change needs the owner's own finger. */
    fun setAlert(key: String, on: Boolean) {
        if (resident || phase != Phase.Ready || alertPending != null) return
        val name = WeatherDetail.ALERT_NAMES.firstOrNull { it.first == key }?.second ?: return
        alertPending = key; alertNote = null
        scope.launch {
            try {
                val r = postConfirmed("/api/alerts/set", JSONObject().put("key", key).put("on", on))
                    ?: run { alertNote = "Cancelled. Nothing changed."; return@launch }
                if (!r.optBoolean("ok", false)) { alertNote = r.optString("error").ifEmpty { "That didn't work." }; return@launch }
                val now = r.optJSONObject("alertsOn")
                weatherDetail = weatherDetail?.let { d -> if (now != null) d.withAlerts(now) else d.withAlert(key, on) }
                // the cached copy on disk says the same, so the page reopens with the new switch
                prefs.getString("wxDetail", null)?.let { raw -> runCatching {
                    val j = JSONObject(raw)
                    val a = now ?: (j.optJSONObject("alertsOn") ?: JSONObject()).put(key, on)
                    prefs.edit().putString("wxDetail", j.put("alertsOn", a).toString()).apply()
                } }
                alertNote = r.optString("text").ifEmpty { "$name alerts ${if (on) "on" else "off"}." }
            } catch (e: ApiError) {
                alertNote = when {
                    e.status == 404 -> "The PC can't change alerts yet. Use Jarvis settings on the PC."
                    e.status == 403 -> "Only the owner's phone can change alerts."
                    unreachable(e) -> "Can't reach the PC. Nothing changed."
                    else -> e.message
                }
                onFail(e)
            } catch (e: Exception) { alertNote = "Can't reach the PC. Nothing changed."; onFail(e) }
            finally { alertPending = null }
        }
    }

    // ---------- agent mode (Agent.kt): the PC's tasks as a checklist, owner only ----------
    val agentTasks = mutableStateListOf<AgentSummary>()
    /** The task open on the Agent pane, as the PC last described it. */
    var agentTask by mutableStateOf<AgentTask?>(null)
        private set
    var agentPlanning by mutableStateOf(false)
        private set
    /** The task an approve, pause or cancel is waiting on (the PC and maybe the fingerprint), so the buttons wait too. */
    var agentActing by mutableStateOf<String?>(null)
        private set
    /** Jarvis's own answer when he did not plan a task (one lookup was enough, or he could not), shown under the box. */
    var agentReply by mutableStateOf<String?>(null)
    /** What the last approve, pause or cancel did, shown on the task card. */
    var agentNote by mutableStateOf<String?>(null)

    /** The recent tasks; open: also show the one that leads (still needs something, else the newest) unless another is open. */
    fun loadTasks(open: Boolean = false) {
        if (resident || phase != Phase.Ready) return
        scope.launch {
            runCatching { api.post("/api/tasks") }.onSuccess { j ->
                val list = AgentSummary.parse(j)
                agentTasks.clear(); agentTasks.addAll(list)
                val cur = agentTask?.id?.takeIf { id -> list.any { it.id == id } }
                (cur ?: Agent.lead(list)?.id)?.let { if (open || cur != null) openTask(it, quiet = true) }
            }.onFailure { onFail(it) }
        }
    }
    fun openTask(id: String, quiet: Boolean = false) {
        if (resident || !Agent.ID.matches(id)) return
        if (!quiet) agentNote = null
        scope.launch {
            runCatching { api.post("/api/task", JSONObject().put("id", id)) }.onSuccess { j -> showTask(AgentTask.parse(j)) }
                .onFailure { e -> if (e is ApiError && e.status == 404) { if (agentTask?.id == id) agentTask = null; agentTasks.removeAll { it.id == id } } else onFail(e) }
        }
    }
    private fun showTask(t: AgentTask?) {
        if (t == null) return
        agentTask = t
        val i = agentTasks.indexOfFirst { it.id == t.id }
        val s = AgentSummary(t.id, t.title, t.status, t.hold, t.done, t.steps.size, t.updated)
        if (i >= 0) agentTasks[i] = s else agentTasks.add(0, s)
    }
    /** Asks Jarvis to plan the request as a task. Nothing runs: the plan comes back held, for Approve. */
    fun planTask(text: String) {
        if (resident || phase != Phase.Ready || agentPlanning) return
        agentPlanning = true; agentReply = null; agentNote = null
        scope.launch {
            val before = agentTasks.map { it.id }.toSet()
            try {
                val r = api.post("/api/task/plan", JSONObject().put("text", text), timeoutMs = 180000)
                val reply = Sources.withoutList(r.optString("reply").trim())
                val j = api.post("/api/tasks")
                val list = AgentSummary.parse(j)
                agentTasks.clear(); agentTasks.addAll(list)
                val made = list.firstOrNull { it.id !in before }
                if (made != null) { openTask(made.id, quiet = true); Feel.cue(Cue.Reply) }
                else agentReply = reply.ifEmpty { r.optString("error").ifEmpty { "Jarvis didn't make a plan. Try saying it another way." } }
            } catch (e: ApiError) {
                // a PC without this change answers 404: say so, rather than "not found"
                agentReply = when { unreachable(e) -> "Can't reach the PC."; e.status == 404 -> "Jarvis on your PC doesn't have agent mode yet. Update it, then try again."; else -> e.message }
                onFail(e)
            }
            catch (e: Exception) { agentReply = "Can't reach the PC."; onFail(e) }
            finally { agentPlanning = false }
        }
    }
    /** Approve: runs a held plan or a paused task, or answers the task's waiting question yes. The PC asks for the fingerprint
     *  ({ confirm, action }) whenever a step would change something, and that exact action is signed. */
    fun approveTask(id: String) {
        if (resident || agentActing != null) return
        agentActing = id; agentNote = null
        scope.launch {
            try {
                val r = postConfirmed("/api/task/approve", JSONObject().put("id", id)) ?: run { agentNote = "Cancelled. Nothing ran."; return@launch }
                agentNote = r.optString("text").ifEmpty { null }
                if (r.optBoolean("ok", true)) Feel.cue(Cue.Check)
                AgentTask.parse(r.optJSONObject("task"))?.let(::showTask) ?: openTask(id, quiet = true)
            } catch (e: ApiError) { agentNote = if (unreachable(e)) "Can't reach the PC. Nothing ran." else e.message; onFail(e); openTask(id, quiet = true) }
            catch (e: Exception) { agentNote = "Can't reach the PC. Nothing ran."; onFail(e) }
            finally { agentActing = null }
        }
    }
    /** Answers a task's request for this phone (TaskPhone.kt): the code, the photo (base64 JPEG), the place, or nothing for an OK.
     *  The fingerprint signs exactly this answer (Agent.phoneAction); the PC then runs the rest of the task. */
    fun answerPhone(t: AgentTask, r: AgentRequest, value: String? = null, imageB64: String? = null, lat: Double? = null, lon: Double? = null) {
        if (resident || agentActing != null) return
        val body = JSONObject().put("id", t.id).put("step", r.step).put("kind", r.kind)
        val x = when (r.kind) {
            "code" -> { val v = SmsCode.typed(value ?: return) ?: return; body.put("value", v); v }
            "photo" -> {
                val b64 = imageB64 ?: return
                val bytes = runCatching { android.util.Base64.decode(b64, android.util.Base64.NO_WRAP) }.getOrNull() ?: return
                body.put("image", b64); Agent.sha256Hex(bytes)
            }
            "location" -> {
                val a = Agent.coord(lat ?: return); val b = Agent.coord(lon ?: return)
                body.put("lat", a.toDouble()).put("lon", b.toDouble()); "$a,$b"
            }
            else -> ""
        }
        agentActing = t.id; agentNote = null
        scope.launch {
            try {
                val res = postConfirmed("/api/task/answer", body, expect = Agent.phoneAction(t.id, r.step, r.kind, x)) ?: run { agentNote = "Cancelled. Nothing was sent."; return@launch }
                agentNote = res.optString("text").ifEmpty { null }
                Feel.cue(Cue.Check)
                TaskPhoneAlert.clear(appCtx)
                AgentTask.parse(res.optJSONObject("task"))?.let(::showTask) ?: openTask(t.id, quiet = true)
            } catch (e: ApiError) { agentNote = if (unreachable(e)) "Can't reach the PC. Nothing was sent." else e.message; onFail(e); openTask(t.id, quiet = true) }
            catch (e: Exception) { agentNote = "Can't reach the PC. Nothing was sent."; onFail(e) }
            finally { agentActing = null }
        }
    }
    /** Declines a task's request for this phone: nothing is sent, so no fingerprint; the step and the task fail on the PC. */
    fun declinePhone(id: String, step: String) {
        if (resident || agentActing != null) return
        agentActing = id; agentNote = null
        scope.launch {
            try {
                val r = api.post("/api/task/decline", JSONObject().put("id", id).put("step", step))
                agentNote = r.optString("text").ifEmpty { null }?.lineSequence()?.firstOrNull()
                TaskPhoneAlert.clear(appCtx)
                AgentTask.parse(r.optJSONObject("task"))?.let(::showTask) ?: openTask(id, quiet = true)
            } catch (e: ApiError) { agentNote = if (unreachable(e)) "Can't reach the PC." else e.message; onFail(e); openTask(id, quiet = true) }
            catch (e: Exception) { agentNote = "Can't reach the PC."; onFail(e) }
            finally { agentActing = null }
        }
    }
    /** Pause or cancel: stopping never acts, so no fingerprint. */
    fun stopTask(id: String, cancel: Boolean) {
        if (resident || agentActing != null) return
        agentActing = id; agentNote = null
        scope.launch {
            try {
                val r = api.post(if (cancel) "/api/task/cancel" else "/api/task/pause", JSONObject().put("id", id))
                agentNote = r.optString("text").ifEmpty { null }
                AgentTask.parse(r.optJSONObject("task"))?.let(::showTask) ?: openTask(id, quiet = true)
            } catch (e: ApiError) { agentNote = if (unreachable(e)) "Can't reach the PC." else e.message; onFail(e) }
            catch (e: Exception) { agentNote = "Can't reach the PC."; onFail(e) }
            finally { agentActing = null }
        }
    }

    // the private error log (ErrorLog.kt): "Send to PC" posts the lines not sent yet, only while unlocked
    var errNote by mutableStateOf<String?>(null)
    var errSending by mutableStateOf(false)
        private set
    fun sendErrors() {
        if (errSending) return
        val list = ErrorLog.unsent()
        if (list.isEmpty()) { errNote = "Nothing new to send."; return }
        val upTo = list.maxOf { it.t }
        errSending = true; errNote = null
        scope.launch {
            try {
                val r = api.post("/api/errors", ErrorLog.payload())
                ErrorLog.markSent(upTo)
                val n = r.optInt("saved", list.size)
                errNote = "Sent $n report${if (n == 1) "" else "s"} to your PC."
                Feel.cue(Cue.Check)
            } catch (e: ApiError) {
                // not through onFail: a failed send is not itself a new line in the log
                errNote = when {
                    e.status == 404 -> "Your PC can't take error reports yet. Update Jarvis on the PC."
                    e.status == 401 -> { api.token = null; if (phase == Phase.Ready) phase = Phase.Locked; "Unlock Jarvis, then send again." }
                    unreachable(e) -> { lost(e); "Can't reach the PC. Nothing sent." }
                    else -> e.message ?: "That didn't send."
                }
            } catch (e: Exception) { errNote = "Can't reach the PC. Nothing sent." }
            finally { errSending = false }
        }
    }

    // ---------- StockMan at a glance (owner only, Stock.kt) ----------
    /** The PC's last glance at the paper-trading sandbox; null: not read since the unlock, or this phone is a resident's. Memory only. */
    var stock by mutableStateOf<StockGlance?>(null)
        private set
    /** Whether the PC lets the phone flip the kill switch (it answers canSwitch). */
    var stockCanSwitch by mutableStateOf(false)
        private set
    /** The kill switch is being flipped (the PC and the fingerprint are answering), so the button waits. */
    var stockSwitching by mutableStateOf(false)
        private set
    /** What the last Pause / Resume did, or why the card has no numbers, in plain words. */
    var stockNote by mutableStateOf<String?>(null)
    /** False once the PC said it has no StockMan (503) or does not know the route yet (404): the card hides. */
    var stockThere by mutableStateOf(true)
        private set

    fun loadStock(fresh: Boolean = false): Job = scope.launch {
        if (resident || phase != Phase.Ready) return@launch
        try {
            val r = api.post("/api/stockman", JSONObject().put("fresh", fresh))
            stock = StockGlance.parse(r.optJSONObject("glance")); stockCanSwitch = r.optBoolean("canSwitch"); stockThere = true
        } catch (e: ApiError) {
            if (e.status == 404 || e.status == 503 || e.status == 403) { stockThere = false; stock = null } else onFail(e)
        } catch (e: Exception) { onFail(e) }
    }

    /** Pause (kill switch on) or resume paper orders. The PC always asks for a fresh fingerprint first ({ confirm, action }). */
    fun switchStock(on: Boolean) {
        if (resident || phase != Phase.Ready || stockSwitching || !stockCanSwitch) return
        stockSwitching = true; stockNote = null
        scope.launch {
            try {
                val r = postConfirmed("/api/stockman/switch", JSONObject().put("on", on)) ?: run { stockNote = "Cancelled. Nothing changed."; return@launch }
                StockGlance.parse(r.optJSONObject("glance"))?.let { stock = it }
                stockNote = r.optString("text").ifEmpty { if (r.optBoolean("ok")) "Done." else "That didn't work." }
                if (r.optBoolean("ok")) { Feel.cue(Cue.Check); toast(if (on) "Paper orders back on" else "Paper orders paused") }
            } catch (e: ApiError) { stockNote = if (unreachable(e)) "Can't reach the PC. Nothing changed." else e.message ?: "That didn't work."; onFail(e) }
            catch (e: Exception) { stockNote = "Can't reach the PC. Nothing changed."; onFail(e) }
            finally { stockSwitching = false }
        }
    }

    // ---------- "Jarvis knows" (owner only, Knows.kt) ----------
    /** The page is showing (on the You tab). */
    var knowsOpen by mutableStateOf(false)
    /** What the PC sent after the fingerprint; null: not opened since the last unlock. Kept in memory only, never on disk. */
    var knows by mutableStateOf<Knows?>(null)
        private set
    var knowsBusy by mutableStateOf(false)
        private set
    /** What just happened on the page ("Deleted.", a refusal in plain words); the page shows it under the title. */
    var knowsNote by mutableStateOf<String?>(null)

    /** Listening to the PC on the phone (Listen.kt): a ticket from this unlocked session, so the stream can reconnect after the app locks. */
    suspend fun listenTicket(): JSONObject = api.post("/api/music/listen/start", timeoutMs = 15000)

    /** Opens the page: the PC asks for a fresh fingerprint first ({ confirm, action: "memory:open" }). show = false: only
     *  fetches it (the search sheet searches it in place), and not again while it is already open. */
    fun openKnows(show: Boolean = true) {
        if (show) knowsOpen = true
        if (resident || phase != Phase.Ready || knowsBusy || (!show && knows != null)) return
        knowsBusy = true; knowsNote = null
        scope.launch {
            try {
                val r = postConfirmed("/api/memory", JSONObject()) ?: run { knowsNote = "Cancelled. It opens with your fingerprint."; return@launch }
                knows = Knows.parse(r)
            } catch (e: Exception) { knowsNote = knowsError(e); onFail(e) }
            finally { knowsBusy = false }
        }
    }

    /** Fetches the list again while the page is open (no fingerprint): after a change, or Pull to refresh. */
    private suspend fun reloadKnows() {
        runCatching { api.post("/api/memory") }
            .onSuccess { r -> knows = if (r.has("confirm")) null else Knows.parse(r) }
            .onFailure { e -> if (e is ApiError && e.status == 403) { knows = null; knowsNote = knowsError(e) } else onFail(e) }
    }

    /** One change on the PC. The list changes at once (local), then the PC's answer replaces it; a refusal puts it back. */
    private fun knowsChange(path: String, body: JSONObject, done: String, local: (Knows) -> Knows) {
        val before = knows ?: return
        if (knowsBusy) return
        knowsBusy = true; knowsNote = null
        knows = local(before)
        scope.launch {
            try {
                val r = api.post(path, body)
                if (!r.optBoolean("ok", false)) { knows = before; knowsNote = r.optString("error").ifEmpty { "That didn't work." } }
                else knowsNote = if (r.optBoolean("duplicate")) "He already knew that." else done
                reloadKnows()
            } catch (e: Exception) {
                knows = if (e is ApiError && e.status == 403) null else before
                knowsNote = knowsError(e); onFail(e)
            } finally { knowsBusy = false }
        }
    }

    fun forgetKnown(k: Known) = knowsChange("/api/memory/forget", JSONObject().put("id", k.id), "Forgotten.") { it.without(k.id) }
    fun editKnown(k: Known, text: String) {
        val t = text.trim().replace(Regex("\\s+"), " ")
        if (t.isEmpty() || t == k.text) return
        knowsChange("/api/memory/edit", JSONObject().put("id", k.id).put("text", t), "Saved.") { it.edited(k.id, text = t) }
    }
    fun setAlways(k: Known, always: Boolean) {
        val tier = if (always) "profile" else "note"
        if (tier == k.tier) return
        knowsChange("/api/memory/edit", JSONObject().put("id", k.id).put("tier", tier), if (always) "He'll keep that in mind every time." else "He'll bring that up when it fits.") { it.edited(k.id, tier = tier) }
    }
    fun keepGuess(k: Known, text: String? = null) {
        val body = JSONObject().put("id", k.id)
        val t = text?.trim()?.replace(Regex("\\s+"), " ")?.takeIf { it.isNotEmpty() && it != k.text }
        if (t != null) body.put("text", t)
        knowsChange("/api/memory/approve", body, "Kept.") { it.copy(pending = it.pending.filterNot { p -> p.id == k.id }, items = listOf(k.copy(text = t ?: k.text, from = "you")) + it.items) }
    }
    fun dropGuess(k: Known) = knowsChange("/api/memory/reject", JSONObject().put("id", k.id), "Dropped. He won't guess that again.") { it.without(k.id) }
    fun teach(text: String) {
        val t = text.trim().replace(Regex("\\s+"), " ")
        if (t.isEmpty()) return
        knowsChange("/api/memory/add", JSONObject().put("text", t.take(Knows.MAX_LEN)), "Got it.") { it }
    }
    fun refreshKnows() {
        if (knows == null || knowsBusy) return
        knowsBusy = true
        scope.launch { try { reloadKnows() } finally { knowsBusy = false } }
    }
    /** Locking closes it: the next look needs the fingerprint again (the PC forgets the open page with the session too). */
    private fun closeKnows() { knows = null; knowsOpen = false; knowsNote = null }

    private fun knowsError(e: Throwable): String = when {
        e is ApiError && e.status == 403 -> e.message ?: "Open Jarvis knows again with your fingerprint."
        e is ApiError && e.status == 404 -> "The PC can't show this yet. Update Jarvis on the PC."
        e is ApiError && e.status == 503 -> e.message ?: "Memory is not available on the PC."
        unreachable(e) -> "Can't reach the PC. Nothing changed."
        e is ApiError -> e.message ?: "That didn't work."
        else -> "Can't reach the PC. Nothing changed."
    }

    private fun onFail(e: Throwable) {
        when {
            e is ApiError && e.status == 401 -> { api.token = null; closeKnows(); if (phase == Phase.Ready) phase = Phase.Locked }
            e is ApiError && e.status == 423 -> { phase = Phase.Paused; error = e.message }
            unreachable(e) -> lost(e)
        }
        if (ErrList.worth(e)) ErrorLog.record(ErrList.whereOf(e), e)
    }

    private suspend fun guard(block: suspend () -> Unit) {
        if (working) return
        working = true; error = null
        try { block() }
        catch (e: ApiError) { if (ErrList.worth(e)) ErrorLog.record(ErrList.whereOf(e), e); if (unreachable(e)) offline(e) else { if (e.status == 423) phase = Phase.Paused; error = e.message } }
        catch (e: android.security.keystore.KeyPermanentlyInvalidatedException) { error = "This phone's key was reset. Pair it again."; phase = Phase.Pair }
        catch (e: Exception) { if (ErrList.worth(e)) ErrorLog.record(ErrList.whereOf(e), e); if (unreachable(e)) offline(e) else { error = "Can't reach the PC. Check that Tailscale is on."; goOffline(e) } }
        finally { working = false }
    }

    private fun offline(e: Throwable) {
        goOffline(e)
        // the reason, not a guess: "Check that Tailscale is on" was wrong whenever Tailscale was on
        val head = if (why == LinkWhy.Unknown) "Can't reach the PC" else whyWords(why).first
        if (phase == Phase.Locked) { error = "$head. Trying again…"; waitForPc() }
        else error = "$head."
    }

    // last: every list and map it fills is made by now
    init { scope.launch { loadSnaps() } }
}

/** A tool step in plain words: "news_headlines · “homelessness”" → "Checking the news · “homelessness”". */
fun plainStep(s: String): String {
    val head = s.substringBefore(" · "); val rest = s.substringAfter(" · ", "")
    if (!Regex("""^[a-z0-9]+(_[a-z0-9]+)+$|^[a-z]+$""").matches(head)) return s
    val words = when {
        "news" in head || "headline" in head -> "Checking the news"
        "weather" in head || "forecast" in head -> "Checking the weather"
        "pc" in head || "system" in head || "cpu" in head -> "Checking your PC"
        "search" in head || "web" in head -> "Searching the web"
        "list" in head || "grocer" in head -> "Updating your lists"
        "trip" in head || "route" in head || "drive" in head -> "Planning the trip"
        else -> head.replace('_', ' ').replaceFirstChar { it.uppercase() }
    }
    return if (rest.isEmpty()) words else "$words · $rest"
}
