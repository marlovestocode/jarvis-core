package ai.jarvis.phone

import android.content.Context
import android.net.Uri
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.PBEKeySpec
import javax.crypto.spec.SecretKeySpec

/**
 * Backup and restore (owner's pick, 2026-12-08): settings, the look, places and smart reminders go into one file the owner
 * saves wherever they like (Drive, Downloads, a USB stick), so a reinstall or a new phone keeps them.
 *
 * Why a file and not Android's own backup: the app's data is kept out of Google's backup on purpose (xml/no_backup), because
 * the pairing keys live in this phone's Keystore and a restored device id without its key would leave a broken pairing.
 * So the file holds only an allowlist ([BackupFile.KEYS]): never the device id, the PC address, the session, chat history,
 * caches or the error log. Places and home are locations, so the file is sealed with a passphrase (PBKDF2 + AES-GCM).
 * On a new phone you pair with the PC as usual, then restore.
 *
 * The pure part is [BackupFile] (JVM-tested); [Backup] reads and writes the phone's prefs and the picked file.
 */
object BackupFile {
    const val VERSION = 1
    const val MIN_PASS = 6
    private const val MAGIC = "jarvis-backup"
    private const val KDF = "PBKDF2WithHmacSHA256"
    const val ROUNDS = 210_000
    private val AAD = "$MAGIC-v$VERSION".toByteArray()

    enum class T { Bool, Float, Int, Str }
    data class Key(val file: String, val key: String, val t: T)

    private const val MAIN = "jarvis"
    const val PLACES = "jarvis.places"
    const val REMINDERS = "jarvis.reminders"
    private fun main(t: T, vararg k: String) = k.map { Key(MAIN, it, t) }

    /** Everything a backup carries. Anything not here stays on the phone. */
    val KEYS: List<Key> =
        // the look (You > Appearance)
        main(T.Float, "hue", "glow") + main(T.Bool, "materialYou", "disc", "amoled") + main(T.Str, "dim") +
        // voice and hands-free
        main(T.Bool, "readAloud", "followUp", "quietOnSilent") + main(T.Str, "voiceSource", "phoneVoice", "answerLength") + main(T.Float, "speechRate") +
        // weather comfort, feel, gestures
        main(T.Int, "comfortShift") + main(T.Bool, "haptics", "sounds", "backTap", "flipMute", "lightTaps") +
        listOf(Key("jarvis.nudges", "on", T.Bool), Key("jarvis.nudges", "quiet", T.Bool),
            Key(PLACES, "places", T.Str),
            Key(REMINDERS, "list", T.Str), Key(REMINDERS, "homeLat", T.Str), Key(REMINDERS, "homeLon", T.Str))

    /**
     * Files whose contents a restore replaces as a whole, so the phone ends up with the backup's places and reminders rather
     * than a mix. Where the phone is right now ("at", "atHome") goes too; the next location check sets it again.
     */
    val REPLACED = mapOf(PLACES to listOf("places", "at", "since"), REMINDERS to listOf("list", "homeLat", "homeLon", "atHome"))

    sealed class Problem(msg: String) : Exception(msg) {
        class NotBackup : Problem("That file isn't a Jarvis backup.")
        class Newer : Problem("That backup is from a newer Jarvis. Update the app, then restore.")
        class WrongPass : Problem("That passphrase doesn't open this backup.")
    }

    /** What a backup holds, for the line shown before and after a restore. */
    data class Summary(val settings: Int, val places: Int, val reminders: Int, val home: Boolean, val made: Long) {
        fun words(): String {
            val parts = mutableListOf<String>()
            if (settings > 0) parts += "$settings setting${if (settings == 1) "" else "s"}"
            if (places > 0) parts += "$places place${if (places == 1) "" else "s"}"
            if (reminders > 0) parts += "$reminders reminder${if (reminders == 1) "" else "s"}"
            if (home) parts += "home"
            return if (parts.isEmpty()) "nothing yet" else when (parts.size) { 1 -> parts[0]; else -> parts.dropLast(1).joinToString(", ") + " and " + parts.last() }
        }
    }

    // ---------- the inside: plain JSON of the allowed values ----------

    /** The allowed values [read] finds (null = not set), grouped by prefs file. */
    fun collect(read: (Key) -> Any?, now: Long): JSONObject {
        val prefs = JSONObject()
        KEYS.forEach { k ->
            val v = read(k) ?: return@forEach
            val typed: Any = when (k.t) {
                T.Bool -> v as? Boolean ?: return@forEach
                T.Float -> (v as? Number)?.toDouble() ?: return@forEach
                T.Int -> (v as? Number)?.toInt() ?: return@forEach
                T.Str -> v as? String ?: return@forEach
            }
            (prefs.optJSONObject(k.file) ?: JSONObject().also { prefs.put(k.file, it) }).put(k.key, typed)
        }
        return JSONObject().put("v", VERSION).put("made", now).put("prefs", prefs)
    }

    /** The values in a backup's inside, checked against [KEYS]: unknown keys and wrong types are dropped. */
    fun values(inside: JSONObject): List<Pair<Key, Any>> {
        val prefs = inside.optJSONObject("prefs") ?: return emptyList()
        return KEYS.mapNotNull { k ->
            val o = prefs.optJSONObject(k.file) ?: return@mapNotNull null
            if (!o.has(k.key) || o.isNull(k.key)) return@mapNotNull null
            val v: Any = when (k.t) {
                T.Bool -> o.opt(k.key) as? Boolean
                T.Float -> (o.opt(k.key) as? Number)?.toFloat()?.takeIf { it.isFinite() }
                T.Int -> (o.opt(k.key) as? Number)?.toInt()
                T.Str -> (o.opt(k.key) as? String)?.take(64_000)
            } ?: return@mapNotNull null
            k to v
        }
    }

    fun summary(inside: JSONObject): Summary {
        val vs = values(inside)
        fun count(file: String, key: String) = vs.firstOrNull { it.first.file == file && it.first.key == key }
            ?.let { runCatching { JSONArray(it.second as String).length() }.getOrDefault(0) } ?: 0
        return Summary(
            settings = vs.count { it.first.file != PLACES && it.first.file != REMINDERS },
            places = count(PLACES, "places"), reminders = count(REMINDERS, "list"),
            home = vs.any { it.first.file == REMINDERS && it.first.key == "homeLat" },
            made = inside.optLong("made"))
    }

    // ---------- the outside: sealed with the passphrase ----------

    private val b64 = Base64.getEncoder()
    private val unb64 = Base64.getDecoder()

    private fun key(pass: CharArray, salt: ByteArray, rounds: Int): SecretKeySpec {
        val spec = PBEKeySpec(pass, salt, rounds, 256)
        try { return SecretKeySpec(SecretKeyFactory.getInstance(KDF).generateSecret(spec).encoded, "AES") } finally { spec.clearPassword() }
    }

    /** Seals [inside] with [pass]. Slow on purpose (about a second): run it off the main thread. */
    fun seal(inside: JSONObject, pass: CharArray, rounds: Int = ROUNDS, random: SecureRandom = SecureRandom()): String {
        val salt = ByteArray(16).also(random::nextBytes)
        val iv = ByteArray(12).also(random::nextBytes)
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.ENCRYPT_MODE, key(pass, salt, rounds), GCMParameterSpec(128, iv))
        c.updateAAD(AAD)
        val data = c.doFinal(inside.toString().toByteArray(Charsets.UTF_8))
        return JSONObject().put("app", MAGIC).put("v", VERSION).put("kdf", KDF).put("rounds", rounds)
            .put("salt", b64.encodeToString(salt)).put("iv", b64.encodeToString(iv)).put("data", b64.encodeToString(data)).toString(1)
    }

    /** Opens a sealed backup. Throws a [Problem] with words fit to show. */
    fun open(text: String, pass: CharArray): JSONObject {
        val o = runCatching { JSONObject(text) }.getOrNull()?.takeIf { it.optString("app") == MAGIC } ?: throw Problem.NotBackup()
        if (o.optInt("v") > VERSION) throw Problem.Newer()
        if (o.optString("kdf") != KDF) throw Problem.NotBackup()
        val rounds = o.optInt("rounds").takeIf { it in 10_000..5_000_000 } ?: throw Problem.NotBackup()
        val (salt, iv, data) = runCatching { Triple(unb64.decode(o.getString("salt")), unb64.decode(o.getString("iv")), unb64.decode(o.getString("data"))) }
            .getOrNull() ?: throw Problem.NotBackup()
        val plain = try {
            val c = Cipher.getInstance("AES/GCM/NoPadding")
            c.init(Cipher.DECRYPT_MODE, key(pass, salt, rounds), GCMParameterSpec(128, iv))
            c.updateAAD(AAD)
            c.doFinal(data)
        } catch (e: AEADBadTagException) { throw Problem.WrongPass() }
        catch (e: Exception) { throw Problem.NotBackup() }
        return runCatching { JSONObject(String(plain, Charsets.UTF_8)) }.getOrNull() ?: throw Problem.NotBackup()
    }

    /** A file name with the day in it, so several backups sort and don't overwrite each other. */
    fun fileName(day: java.time.LocalDate) = "jarvis-backup-$day.jarvis"
}

/** The phone side: reads the prefs into a file the owner picked, and a picked file back into the prefs. */
object Backup {
    private const val LAST = "jarvis.backup"
    /** When this phone last saved a backup; 0 = never. */
    fun lastSaved(ctx: Context): Long = ctx.getSharedPreferences(LAST, Context.MODE_PRIVATE).getLong("at", 0L)

    /** What the phone would back up now, for the panel's line. */
    fun current(ctx: Context): BackupFile.Summary = BackupFile.summary(BackupFile.collect({ read(ctx, it) }, 0L))

    private fun read(ctx: Context, k: BackupFile.Key): Any? {
        val p = ctx.getSharedPreferences(k.file, Context.MODE_PRIVATE)
        return if (p.contains(k.key)) p.all[k.key] else null
    }

    suspend fun save(ctx: Context, to: Uri, pass: CharArray): BackupFile.Summary = withContext(Dispatchers.IO) {
        val inside = BackupFile.collect({ read(ctx, it) }, System.currentTimeMillis())
        val text = BackupFile.seal(inside, pass)
        (ctx.contentResolver.openOutputStream(to, "wt") ?: error("Couldn't write there")).use { it.write(text.toByteArray(Charsets.UTF_8)) }
        ctx.getSharedPreferences(LAST, Context.MODE_PRIVATE).edit().putLong("at", System.currentTimeMillis()).apply()
        BackupFile.summary(inside)
    }

    /** Restores a picked backup over this phone's settings, places and reminders, then reloads what's on screen. */
    suspend fun restore(ctx: Context, state: AppState, from: Uri, pass: CharArray): BackupFile.Summary {
        val inside = withContext(Dispatchers.IO) {
            val text = (ctx.contentResolver.openInputStream(from) ?: throw BackupFile.Problem.NotBackup()).use { s ->
                // a backup is a few kilobytes; anything huge isn't one
                val bytes = s.readBytes()
                if (bytes.size > 2_000_000) throw BackupFile.Problem.NotBackup()
                String(bytes, Charsets.UTF_8)
            }
            BackupFile.open(text, pass)
        }
        val values = BackupFile.values(inside)
        withContext(Dispatchers.IO) {
            values.groupBy { it.first.file }.keys.plus(BackupFile.REPLACED.keys).forEach { file ->
                val e = ctx.getSharedPreferences(file, Context.MODE_PRIVATE).edit()
                // places and reminders become the backup's, not a mix (only when the backup carries that file at all)
                if (values.any { it.first.file == file }) BackupFile.REPLACED[file]?.forEach { e.remove(it) }
                values.filter { it.first.file == file }.forEach { (k, v) ->
                    when (v) { is Boolean -> e.putBoolean(k.key, v); is Float -> e.putFloat(k.key, v); is Int -> e.putInt(k.key, v); is String -> e.putString(k.key, v) }
                }
                e.commit()
            }
        }
        // what's on screen and running picks the restored values up, without restarting the app
        state.reloadSettings()
        Feel.reload(ctx); Gestures.reload(ctx); GestureService.sync(ctx); Flip.refresh()
        Nudges.init(ctx)
        Places.save(ctx, Places.all(ctx)); PlaceWatch.sync(ctx)
        Reminders.arm(ctx); Reminders.listeners.forEach { it() }
        runCatching { updateAllWidgets(ctx) }   // widgets take the restored accent
        return BackupFile.summary(inside)
    }
}
