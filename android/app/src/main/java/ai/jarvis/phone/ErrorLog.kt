package ai.jarvis.phone

import android.app.ActivityManager
import android.app.Application
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Build
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.setValue
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * Private crash and error reporting (You → Error log). Crashes, freezes (ANR, native crashes) and unexpected errors are written
 * to a small file on this phone only: no third-party SDK, no analytics, nothing sent on its own. "Send to PC" posts the lines to
 * the PC's /api/errors over the same Tailscale link as everything else, and only while unlocked.
 *
 * What a line holds: when, what kind, where in the app, the exception type, its message and the stack (class, method, file:line).
 * Scrub.clean runs over every message and stack before it is written, and the PC cleans again: tokens, keys, web addresses,
 * the PC's name, email and IP addresses, long numbers, coordinates and anything in double quotes are replaced. Chat text, lists,
 * photos and places are never recorded, because nothing here reads them.
 */
data class ErrEntry(
    val t: Long, val kind: String, val where: String, val type: String, val msg: String, val stack: String,
    val thread: String = "", val count: Int = 1, val sent: Boolean = false,
) {
    /** Same problem as [o]: one line with a count instead of fifty when something fails over and over. */
    fun sameAs(o: ErrEntry) = kind == o.kind && where == o.where && type == o.type && stack.lineSequence().take(3).toList() == o.stack.lineSequence().take(3).toList()

    fun json(): JSONObject = JSONObject().put("t", t).put("kind", kind).put("where", where).put("type", type).put("msg", msg)
        .put("stack", stack).put("thread", thread).put("count", count)

    fun line(): String = json().put("sent", sent).toString()

    companion object {
        fun of(j: JSONObject) = ErrEntry(j.optLong("t"), j.optString("kind", "error"), j.optString("where"), j.optString("type"),
            j.optString("msg"), j.optString("stack"), j.optString("thread"), j.optInt("count", 1).coerceAtLeast(1), j.optBoolean("sent"))
    }
}

/** Takes out anything that could be a secret or personal before a line is written. Plain Kotlin, so the JVM tests cover it. */
object Scrub {
    private val rules: List<Pair<Regex, (MatchResult) -> String>> = listOf(
        Regex("(?i)\\bbearer\\s+[^\\s,;)}\\]]+") to { _ -> "Bearer [hidden]" },
        Regex("(?i)\\b(token|key|secret|password|passwd|pwd|auth|authorization|cookie|session|signature|challenge)\\s*[=:]\\s*(?!bearer\\b)[^\\s,;)}\\]]+") to { m -> "${m.groupValues[1]}=[hidden]" },
        Regex("\"[^\"\\n]*\"") to { _ -> "\"…\"" },
        Regex("(?i)\\b[a-z][a-z0-9+.-]*://[^\\s,;)}\\]]+") to { _ -> "[url]" },
        Regex("(?i)[a-z0-9._%+-]+@[a-z0-9.-]+\\.[a-z]{2,}") to { _ -> "[email]" },
        Regex("(?i)\\b[a-z0-9-]+(\\.[a-z0-9-]+)*\\.ts\\.net\\b") to { _ -> "[pc]" },
        Regex("\\b\\d{1,3}(\\.\\d{1,3}){3}\\b") to { _ -> "[ip]" },
        Regex("(?i)(?<![\\w.])[0-9a-f]{0,4}(:[0-9a-f]{0,4}){4,7}(?![\\w.])") to { _ -> "[ip]" },
        Regex("-?\\b\\d{1,3}\\.\\d{4,}\\b") to { _ -> "[n]" },
        // keys and ids: a long run with digits in it. Class names (KeyPermanentlyInvalidatedException) are letters only and stay.
        Regex("[A-Za-z0-9_+/=-]{20,}") to { m -> if (m.value.any { it.isDigit() } && m.value.any { it.isLetter() }) "[hidden]" else m.value },
        Regex("\\+?\\d[\\d ().-]{6,}\\d") to { _ -> "[n]" },
    )

    fun clean(s: String?, max: Int = 300): String {
        var out = s.orEmpty()
        for ((re, to) in rules) out = re.replace(out, to)
        out = out.replace(Regex("[\\u0000-\\u0008\\u000B-\\u001F\\u007F]"), "")
        return if (out.length <= max) out else out.take(max - 1) + "…"
    }
}

/** A throwable as a short stack: our frames first-class, the rest kept but capped. */
object Stack {
    const val FRAMES = 18

    fun of(e: Throwable, frames: Int = FRAMES): String {
        val out = StringBuilder()
        var cur: Throwable? = e
        var depth = 0
        val seen = HashSet<Throwable>()
        while (cur != null && depth < 4 && seen.add(cur)) {
            if (depth > 0) out.append("Caused by: ").append(cur.javaClass.name).append(": ").append(Scrub.clean(cur.message, 160)).append('\n')
            cur.stackTrace.take(if (depth == 0) frames else frames / 2).forEach { f ->
                out.append("at ").append(f.className).append('.').append(f.methodName).append('(').append(f.fileName ?: "?").append(':').append(f.lineNumber).append(")\n")
            }
            cur = cur.cause
            depth++
        }
        return out.toString().trimEnd()
    }

    /** The main thread's frames from an ANR trace (ApplicationExitInfo.traceInputStream): the lines under "main" up to the blank. */
    fun anrMain(trace: String, frames: Int = FRAMES): String {
        val lines = trace.lineSequence().toList()
        val start = lines.indexOfFirst { it.startsWith("\"main\"") }
        if (start < 0) return ""
        return lines.drop(start + 1).takeWhile { it.isNotBlank() }.map { it.trim() }.filter { it.startsWith("at ") }
            .take(frames).joinToString("\n") { Scrub.clean(it, 200) }
    }

    /** Where in the app: the first frame in our own package, else the top frame. */
    fun where(e: Throwable): String {
        val f = generateSequence(e) { it.cause }.take(4).flatMap { it.stackTrace.asSequence() }.firstOrNull { it.className.startsWith("ai.jarvis.") }
            ?: e.stackTrace.firstOrNull() ?: return "unknown"
        return "${f.fileName ?: f.className.substringAfterLast('.')}:${f.lineNumber}"
    }
}

/** The list rules, apart from the file, so the JVM tests cover them. */
object ErrList {
    const val MAX = 60
    const val SAME_WINDOW_MS = 10 * 60_000L

    /** Adds [e]: an unsent line for the same problem in the last ten minutes counts up instead; the oldest go past [MAX]. */
    fun add(list: List<ErrEntry>, e: ErrEntry): List<ErrEntry> {
        val i = list.indexOfLast { !it.sent && it.sameAs(e) && e.t - it.t in 0..SAME_WINDOW_MS }
        val next = if (i >= 0) list.toMutableList().also { it[i] = it[i].copy(t = e.t, count = it[i].count + e.count, msg = e.msg) } else list + e
        return next.takeLast(MAX)
    }

    /** Worth a line: not the network being down, a lock, a pause or a refusal the app already explains; yes to the PC failing
     *  (500), a request the PC calls bad (a bug on one side) and anything else thrown (a broken answer, a bug). */
    fun worth(e: Throwable): Boolean = when {
        e is kotlinx.coroutines.CancellationException -> false
        e is ApiError -> e.status == 400 || (e.status >= 500 && e.status !in 502..504)
        else -> !unreachable(e)
    }

    fun whereOf(e: Throwable): String = if (e is ApiError) "${e.path.ifEmpty { "request" }} → ${e.status}" else Stack.where(e)

    fun markSent(list: List<ErrEntry>, upTo: Long) = list.map { if (it.t <= upTo) it.copy(sent = true) else it }

    /** What "Send to PC" posts: the app and phone build, and the unsent lines. No device id, name or account. */
    fun payload(list: List<ErrEntry>, version: String, sdk: Int, model: String): JSONObject = JSONObject()
        .put("app", JSONObject().put("version", version).put("sdk", sdk).put("model", Scrub.clean(model, 40)))
        .put("entries", JSONArray().also { a -> list.filter { !it.sent }.forEach { a.put(it.json()) } })
}

object ErrorLog {
    private const val FILE = "errors.jsonl"
    private const val PREFS = "errlog"
    @Volatile private var file: File? = null
    private var prefs: android.content.SharedPreferences? = null
    private val lock = Any()
    private var cache: List<ErrEntry>? = null

    /** Bumps on every change, so the You screen and the crash card redraw. */
    var version by mutableIntStateOf(0)
        private set

    /** Once per process (JarvisApp): the crash catcher, then what ended the last run (freeze, native crash). */
    fun install(app: Application) {
        if (file != null) return
        file = File(app.noBackupFilesDir, FILE)
        prefs = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val prev = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { t, e ->
            // written at once, on this thread: the process is about to end
            runCatching { add(ErrEntry(System.currentTimeMillis(), "crash", Stack.where(e), e.javaClass.name, Scrub.clean(e.message), Scrub.clean(Stack.of(e), 2000), t.name.take(40))) }
            prev?.uncaughtException(t, e)
        }
        Thread { runCatching { lastExit(app) } }.apply { isDaemon = true; name = "errlog" }.start()
    }

    /** An error the app caught and lived through (a failed request that was not just the network being down, a broken answer). */
    fun record(where: String, e: Throwable) {
        if (file == null || e is kotlinx.coroutines.CancellationException) return
        runCatching { add(ErrEntry(System.currentTimeMillis(), "error", where.take(60), e.javaClass.name, Scrub.clean(e.message), Scrub.clean(Stack.of(e, 10), 2000), Thread.currentThread().name.take(40))) }
    }

    fun entries(): List<ErrEntry> = synchronized(lock) { load() }

    fun unsent(): List<ErrEntry> = entries().filter { !it.sent }

    /** The newest crash or freeze that has not gone to the PC and has not been put away: the Home card's reason to show. */
    fun pendingCrash(): ErrEntry? {
        val dismissed = prefs?.getLong("dismissed", 0L) ?: 0L
        return unsent().lastOrNull { it.kind != "error" && it.t > dismissed }
    }

    fun dismiss() { prefs?.edit()?.putLong("dismissed", System.currentTimeMillis())?.apply(); version++ }

    fun payload(): JSONObject = ErrList.payload(entries(), runCatching { BuildConfig.VERSION_NAME }.getOrDefault("?"), Build.VERSION.SDK_INT, Build.MODEL ?: "")

    fun markSent(upTo: Long) = change { ErrList.markSent(it, upTo) }

    fun clear() = change { emptyList() }

    private fun add(e: ErrEntry) = change { ErrList.add(it, e) }

    private fun change(fn: (List<ErrEntry>) -> List<ErrEntry>) {
        val f = file ?: return
        synchronized(lock) {
            val next = fn(load())
            val tmp = File(f.parentFile, "$FILE.tmp")
            tmp.writeText(next.joinToString("\n") { it.line() })
            if (!tmp.renameTo(f)) { f.delete(); tmp.renameTo(f) }
            cache = next
        }
        version++
    }

    private fun load(): List<ErrEntry> = cache ?: run {
        val f = file ?: return emptyList()
        val list = if (!f.exists()) emptyList() else f.readLines().mapNotNull { l -> runCatching { ErrEntry.of(JSONObject(l)) }.getOrNull() }
        cache = list
        list
    }

    /** Freezes and native crashes never reach the crash catcher; Android keeps why the last runs ended, so read those once. */
    private fun lastExit(ctx: Context) {
        val am = ctx.getSystemService(ActivityManager::class.java) ?: return
        val p = prefs ?: return
        val seen = p.getLong("exitSeen", 0L)
        val exits = am.getHistoricalProcessExitReasons(ctx.packageName, 0, 5).filter { it.timestamp > seen }
        if (exits.isEmpty()) return
        p.edit().putLong("exitSeen", exits.maxOf { it.timestamp }).apply()
        // the first run after install has no line yet: old exits are from before the log existed, so only mark them seen
        if (seen == 0L) return
        exits.sortedBy { it.timestamp }.forEach { x ->
            val kind = when (x.reason) { ApplicationExitInfo.REASON_ANR -> "anr"; ApplicationExitInfo.REASON_CRASH_NATIVE -> "native"; else -> return@forEach }
            val stack = if (kind == "anr") runCatching { x.traceInputStream?.bufferedReader()?.use { Stack.anrMain(it.readText()) } }.getOrNull().orEmpty() else ""
            add(ErrEntry(x.timestamp, kind, if (kind == "anr") "main thread froze" else "native code", if (kind == "anr") "ANR" else "Native crash",
                Scrub.clean(x.description), stack, "main"))
        }
    }
}

/** The app process: the error log is on before anything else runs, for the app, the hands-free line, widgets and the alert job. */
class JarvisApp : Application() {
    override fun onCreate() {
        super.onCreate()
        ErrorLog.install(this)
    }
}
