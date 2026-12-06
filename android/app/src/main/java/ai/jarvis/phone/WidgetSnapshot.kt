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
    data class Snap(val grocery: Grocery?, val leave: Leave?, val at: Long)

    private fun key(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        val g = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        g.init(KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setKeySize(256).build())
        return g.generateKey()
    }

    fun save(ctx: Context, grocery: Grocery?, leave: Leave?) {
        val j = JSONObject().put("at", System.currentTimeMillis())
        grocery?.let { g -> j.put("grocery", JSONObject().put("list", g.list).put("items", org.json.JSONArray(g.items.take(12))).put("count", g.count).put("total", g.total ?: JSONObject.NULL)) }
        leave?.let { l -> j.put("leave", JSONObject().put("where", l.where).put("leaveAt", l.leaveAt).put("travelMin", l.travelMin ?: JSONObject.NULL).put("delayMin", l.delayMin).put("trip", l.trip)) }
        val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, key()) }
        val ct = c.doFinal(j.toString().toByteArray(Charsets.UTF_8))
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putString("snap", Base64.encodeToString(c.iv + ct, Base64.NO_WRAP)).apply()
    }

    fun load(ctx: Context): Snap? {
        val p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val raw = p.getString("snap", null) ?: return null
        val j = runCatching {
            val b = Base64.decode(raw, Base64.NO_WRAP)
            val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, b, 0, 12)) }
            JSONObject(String(c.doFinal(b, 12, b.size - 12), Charsets.UTF_8))
        }.getOrNull() ?: run { clear(ctx); return null }
        val at = j.optLong("at")
        if (System.currentTimeMillis() - at > MAX_AGE_MS) { clear(ctx); return null }
        val g = j.optJSONObject("grocery")?.let { g ->
            val a = g.optJSONArray("items")
            Grocery(g.optString("list"), (0 until (a?.length() ?: 0)).map { a!!.optString(it) }, g.optInt("count"), if (g.isNull("total")) null else g.optDouble("total"))
        }
        val l = j.optJSONObject("leave")?.let { Leave(it.optString("where"), it.optLong("leaveAt"), if (it.isNull("travelMin")) null else it.optInt("travelMin"), it.optInt("delayMin"), it.optBoolean("trip")) }
        return Snap(g, l, at)
    }

    fun clear(ctx: Context) { ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().remove("snap").apply() }

    /** The shopping list among the lists: one named for groceries or shopping, else none. */
    fun groceryList(names: List<String>): String? = names.firstOrNull { Regex("grocer|shop", RegexOption.IGNORE_CASE).containsMatchIn(it) }
}
