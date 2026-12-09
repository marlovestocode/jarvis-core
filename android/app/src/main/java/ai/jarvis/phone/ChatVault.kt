package ai.jarvis.phone

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch
import java.io.File
import java.security.KeyStore
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * The chat history file, encrypted. A random AES-256 data key encrypts the file; that key is itself wrapped by a Keystore key
 * that only works for two minutes after a fingerprint or PIN (time-bound user auth). So the history can be opened only right
 * after you unlock Jarvis, the data key lives in memory only while Jarvis is unlocked, and nothing on disk can be read without
 * you. Lives in no-backup storage (and the app turns backups off), so it never leaves this phone. Unpairing deletes both.
 */
class ChatVault(ctx: Context) {
    private val dir = ctx.noBackupFilesDir
    private val data = File(dir, "chatlog.bin")
    private val wrapped = File(dir, "chatlog.key")
    private var key: SecretKey? = null

    val isOpen: Boolean get() = key != null

    /** Call right after the fingerprint or PIN: unwraps (or first makes) the data key. False when the Keystore says no. */
    fun open(): Boolean {
        if (key != null) return true
        return try { key = unwrapOrMake(); true }
        catch (e: KeyPermanentlyInvalidatedException) { wipe(); runCatching { key = unwrapOrMake() }.isSuccess }
        catch (e: Exception) { false }
    }

    fun close() { key = null }

    fun read(): String? {
        val k = key ?: return null
        if (!data.exists()) return null
        return runCatching {
            val b = data.readBytes()
            val c = Cipher.getInstance(GCM).apply { init(Cipher.DECRYPT_MODE, k, GCMParameterSpec(128, b, 0, IV)) }
            String(c.doFinal(b, IV, b.size - IV), Charsets.UTF_8)
        }.getOrNull()
    }

    fun write(json: String): Boolean {
        val k = key ?: return false
        return runCatching {
            val c = Cipher.getInstance(GCM).apply { init(Cipher.ENCRYPT_MODE, k) }
            val tmp = File(dir, "chatlog.tmp")
            tmp.writeBytes(c.iv + c.doFinal(json.toByteArray(Charsets.UTF_8)))
            if (!tmp.renameTo(data)) { data.delete(); tmp.renameTo(data) }
        }.isSuccess
    }

    /** Deletes the file, the wrapped key and the Keystore key. */
    fun wipe() {
        key = null
        data.delete(); wrapped.delete(); File(dir, "chatlog.tmp").delete()
        runCatching { store().deleteEntry(ALIAS) }
    }

    private fun store() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    private fun wrapKey(): SecretKey {
        (store().getKey(ALIAS, null) as? SecretKey)?.let { return it }
        fun spec(strongBox: Boolean) = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setKeySize(256)
            .setUserAuthenticationRequired(true)
            .setUserAuthenticationParameters(AUTH_WINDOW_S, KeyProperties.AUTH_BIOMETRIC_STRONG or KeyProperties.AUTH_DEVICE_CREDENTIAL)
            .setInvalidatedByBiometricEnrollment(false)
            .apply { if (strongBox) setIsStrongBoxBacked(true) }.build()
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        return try { gen.init(spec(true)); gen.generateKey() } catch (e: Exception) { gen.init(spec(false)); gen.generateKey() }
    }

    private fun unwrapOrMake(): SecretKey {
        val kek = wrapKey()
        if (wrapped.exists()) {
            val b = wrapped.readBytes()
            val c = Cipher.getInstance(GCM).apply { init(Cipher.DECRYPT_MODE, kek, GCMParameterSpec(128, b, 0, IV)) }
            return SecretKeySpec(c.doFinal(b, IV, b.size - IV), "AES")
        }
        val raw = ByteArray(32).also { SecureRandom().nextBytes(it) }
        val c = Cipher.getInstance(GCM).apply { init(Cipher.ENCRYPT_MODE, kek) }
        wrapped.writeBytes(c.iv + c.doFinal(raw))
        data.delete()   // a file from an older key can't be read any more
        return SecretKeySpec(raw, "AES")
    }

    private companion object {
        const val ALIAS = "jarvis.chatlog"
        const val GCM = "AES/GCM/NoPadding"
        const val IV = 12
        const val AUTH_WINDOW_S = 120
    }
}

/**
 * The history the screens show. Opened at unlock (with the vault), closed at lock; while closed it is empty and nothing is
 * saved. Writes go to disk off the main thread, the newest copy only.
 */
class ChatHistory(ctx: Context, private val scope: CoroutineScope) {
    private val prefs = ctx.getSharedPreferences("jarvis", Context.MODE_PRIVATE)
    private val vault = ChatVault(ctx)
    private val due = Channel<ChatLog>(Channel.CONFLATED)

    /** Owner's choice in You → Privacy; on unless turned off. Off deletes what is saved. */
    var enabled by mutableStateOf(prefs.getBoolean("history", true))
        private set
    var log by mutableStateOf(ChatLog())
        private set
    /** True while unlocked with the history open (false when off, locked, or the Keystore refused). */
    var ready by mutableStateOf(false)
        private set

    init { scope.launch(Dispatchers.IO) { for (l in due) if (vault.isOpen) vault.write(ChatLogs.toJson(l)) } }

    /** At unlock, right after the fingerprint. owner: this pairing (device id and role), so a file from another pairing is never shown. */
    fun open(owner: String) {
        if (!enabled) return
        if (!vault.open()) { ready = false; return }
        val l = ChatLogs.fromJson(vault.read())
        log = if (l.owner == owner) l else ChatLog(owner).also { due.trySend(it) }
        ready = true
    }

    fun close() { vault.close(); ready = false; log = ChatLog() }

    fun wipe() { vault.wipe(); ready = false; log = ChatLog() }

    fun setEnabled(on: Boolean, owner: String?) {
        enabled = on
        prefs.edit().putBoolean("history", on).apply()
        if (!on) wipe() else if (owner != null) open(owner)
    }

    private fun update(l: ChatLog) { if (!ready) return; log = l; due.trySend(l) }

    fun save(convo: Convo) = update(ChatLogs.upsert(log, convo))
    fun delete(id: String) = update(ChatLogs.remove(log, id))
    fun pin(p: Pin) = update(ChatLogs.pin(log, p))
    fun unpin(key: String) = update(ChatLogs.unpin(log, key))
    fun deleteAll() = update(ChatLog(log.owner))
    /** Undo for delete, unpin and delete all: `before` is the log as it was (ChatLogs.restore). */
    fun restore(before: ChatLog) = update(ChatLogs.restore(log, before))
    fun pinned(key: String) = log.pins.any { it.key == key }
}
