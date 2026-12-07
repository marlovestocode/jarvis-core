package ai.jarvis.phone

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONObject
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

// The personal widgets' data (owner's choice A, 2026-12-06): a snapshot the app saves while it is unlocked with the fingerprint, so
// the PC never hands lists or trips to the widget key. Encrypted on the phone with its own Keystore key, shown on the home screen
// only (these widgets are not offered on the lock screen), with its time, and gone after 12 hours or when the phone is unpaired.
object WidgetSnapshot {
    private const val ALIAS = "jarvis.snap"
    private const val PREFS = "jarvis.widget"
    const val MAX_AGE_MS = 12 * 60 * 60_000L

    data class Grocery(val list: String, val items: List<String>, val count: Int, val total: Double?)
    data class Leave(val where: String, val leaveAt: Long, val travelMin: Int?, val delayMin: Int, val trip: Boolean)
    /** A routine button: its name and a short line on what it does or when it last ran. */
    data class Action(val name: String, val hint: String)
    /** The next planned trip (Trips tab): where, when to leave and arrive, the drive, and its first note. */
    data class Trip(val dest: String, val leaveAt: Long, val arriveAt: Long?, val travelMin: Int?, val delayMin: Int, val stops: Int, val note: String)
    data class Snap(val grocery: Grocery?, val leave: Leave?, val at: Long, val actions: List<Action> = emptyList(), val trip: Trip? = null)

    private fun key(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        val g = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        g.init(KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setKeySize(256).build())
        return g.generateKey()
    }

    fun save(ctx: Context, grocery: Grocery?, leave: Leave?, actions: List<Action> = emptyList(), trip: Trip? = null) {
        val j = JSONObject().put("at", System.currentTimeMillis())
        if (actions.isNotEmpty()) j.put("actions", org.json.JSONArray(actions.take(6).map { JSONObject().put("name", it.name).put("hint", it.hint) }))
        trip?.let { t -> j.put("trip", JSONObject().put("dest", t.dest).put("leaveAt", t.leaveAt).put("arriveAt", t.arriveAt ?: JSONObject.NULL).put("travelMin", t.travelMin ?: JSONObject.NULL)
            .put("delayMin", t.delayMin).put("stops", t.stops).put("note", t.note)) }
        grocery?.let { g -> j.put("grocery", JSONObject().put("list", g.list).put("items", org.json.JSONArray(g.items.take(12))).put("count", g.count).put("total", g.total ?: JSONObject.NULL)) }
        leave?.let { l -> j.put("leave", JSONObject().put("where", l.where).put("leaveAt", l.leaveAt).put("travelMin", l.travelMin ?: JSONObject.NULL).put("delayMin", l.delayMin).put("trip", l.trip)) }
        val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, key()) }
        val ct = c.doFinal(j.toString().toByteArray(Charsets.UTF_8))
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putString("snap", Base64.encodeToString(c.iv + ct, Base64.NO_WRAP)).apply()
        LeaveAlarm.schedule(ctx, leave?.leaveAt)
    }

    fun load(ctx: Context): Snap? {
        val p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val raw = p.getString("snap", null) ?: return null
        val j = runCatching {
            val b = Base64.decode(raw, Base64.NO_WRAP)
            val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, b, 0, 12)) }
            JSONObject(String(c.doFinal(b, 12, b.size - 12), Charsets.UTF_8))
        }.getOrNull() ?: run { drop(ctx); return null }
        val at = j.optLong("at")
        if (System.currentTimeMillis() - at > MAX_AGE_MS) { drop(ctx); return null }
        val g = j.optJSONObject("grocery")?.let { g ->
            val a = g.optJSONArray("items")
            Grocery(g.optString("list"), (0 until (a?.length() ?: 0)).map { a!!.optString(it) }, g.optInt("count"), if (g.isNull("total")) null else g.optDouble("total"))
        }
        val l = j.optJSONObject("leave")?.let { Leave(it.optString("where"), it.optLong("leaveAt"), if (it.isNull("travelMin")) null else it.optInt("travelMin"), it.optInt("delayMin"), it.optBoolean("trip")) }
        val acts = j.optJSONArray("actions")?.let { a -> (0 until a.length()).mapNotNull { a.optJSONObject(it) }.map { Action(it.optString("name"), it.optString("hint")) } }.orEmpty()
        val t = j.optJSONObject("trip")?.let { Trip(it.optString("dest"), it.optLong("leaveAt"), if (it.isNull("arriveAt")) null else it.optLong("arriveAt"),
            if (it.isNull("travelMin")) null else it.optInt("travelMin"), it.optInt("delayMin"), it.optInt("stops"), it.optString("note")) }
        return Snap(g, l, at, acts, t)
    }

    private fun drop(ctx: Context) { ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().remove("snap").apply() }
    /** Forget it (the phone was unpaired), the leave-by countdown too. */
    fun clear(ctx: Context) { drop(ctx); LeaveAlarm.schedule(ctx, null) }

    /** The shopping list among the lists: one named for groceries or shopping, else none. */
    fun groceryList(names: List<String>): String? = names.firstOrNull { Regex("grocer|shop", RegexOption.IGNORE_CASE).containsMatchIn(it) }

    /** Routine buttons, most recently run first (then the PC's order): "last run 10:41 PM" or what the routine does. */
    fun actions(routines: List<Routine>, clock: (Long) -> String): List<Action> =
        routines.withIndex().sortedWith(compareByDescending<IndexedValue<Routine>> { it.value.lastRunAt ?: 0L }.thenBy { it.index }).map { it.value }.take(6)
            .map { r -> Action(r.name, r.lastRunAt?.let { "last run " + clock(it) } ?: r.text.substringAfter(": ", r.text).take(40)) }
}
