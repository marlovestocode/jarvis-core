package ai.jarvis.phone

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.MessageDigest
import java.security.PrivateKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec

// The phone's two keys, made in the Android Keystore and never exported (PC side: src/core/phone/native.js).
//   main    needs the fingerprint or PIN for every signature: pairing and each unlock
//   widget  no fingerprint; the PC lets it read only home weather, alert names and a count of waiting items
object Keys {
    private const val MAIN = "jarvis.main"
    private const val WIDGET = "jarvis.widget"

    private fun store() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    fun exists(): Boolean = store().containsAlias(MAIN) && store().containsAlias(WIDGET)

    fun reset() { val s = store(); s.deleteEntry(MAIN); s.deleteEntry(WIDGET) }

    fun create() {
        reset()
        make(MAIN, userAuth = true)
        make(WIDGET, userAuth = false)
    }

    private fun make(alias: String, userAuth: Boolean) {
        fun spec(strongBox: Boolean) = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
            .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
            .setDigests(KeyProperties.DIGEST_SHA256)
            .apply {
                if (userAuth) {
                    setUserAuthenticationRequired(true)
                    // 0: every signature needs its own fingerprint or PIN
                    setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG or KeyProperties.AUTH_DEVICE_CREDENTIAL)
                    setInvalidatedByBiometricEnrollment(false)
                }
                if (strongBox) setIsStrongBoxBacked(true)
            }.build()
        val gen = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore")
        try { gen.initialize(spec(true)); gen.generateKeyPair() }
        catch (e: Exception) { gen.initialize(spec(false)); gen.generateKeyPair() }   // no StrongBox chip: the TEE
    }

    private fun spkiBytes(alias: String): ByteArray = store().getCertificate(alias).publicKey.encoded
    fun mainKey(): String = b64u(spkiBytes(MAIN))
    fun widgetKey(): String = b64u(spkiBytes(WIDGET))
    fun mainHash(): String = b64u(MessageDigest.getInstance("SHA-256").digest(spkiBytes(MAIN)))
    fun widgetHash(): String = b64u(MessageDigest.getInstance("SHA-256").digest(spkiBytes(WIDGET)))

    private fun signer(alias: String): Signature =
        Signature.getInstance("SHA256withECDSA").apply { initSign(store().getKey(alias, null) as PrivateKey) }
    /** Ready to sign once the fingerprint prompt unlocks it (BiometricPrompt.CryptoObject). */
    fun mainSigner(): Signature = signer(MAIN)
    fun widgetSign(msg: ByteArray): String = b64u(signer(WIDGET).run { update(msg); sign() })

    fun message(purpose: String, rpId: String, challenge: String, extra: String = ""): ByteArray =
        ("jarvis-$purpose-v1\n$rpId\n$challenge" + (if (extra.isNotEmpty()) "\n$extra" else "")).toByteArray(Charsets.UTF_8)

    fun b64u(b: ByteArray): String = Base64.encodeToString(b, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)
}
