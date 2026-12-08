package ai.jarvis.phone

import android.content.Context
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_STRONG
import androidx.biometric.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.suspendCancellableCoroutine
import java.security.Signature
import kotlin.coroutines.resume

/**
 * One AppState for the whole app process, so the app and the hands-free line (QuickVoice.kt) share the unlocked session, the
 * chat and the voice. The session token still lives in memory only, and still ends at the PC's idle time.
 */
object Jarvis {
    private var app: AppState? = null
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    fun state(ctx: Context): AppState = app ?: AppState(ctx.applicationContext, scope).also { app = it }
}

/** The fingerprint or PIN prompt; the Keystore lets the signature be used only after it succeeds. */
suspend fun FragmentActivity.fingerprint(sig: Signature, title: String): Signature? = suspendCancellableCoroutine { cont ->
    val prompt = BiometricPrompt(this, ContextCompat.getMainExecutor(this), object : BiometricPrompt.AuthenticationCallback() {
        override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) { if (cont.isActive) cont.resume(result.cryptoObject?.signature) }
        override fun onAuthenticationError(code: Int, msg: CharSequence) { if (cont.isActive) cont.resume(null) }
    })
    val info = BiometricPrompt.PromptInfo.Builder().setTitle(title).setSubtitle("Jarvis on ${android.os.Build.MODEL}")
        .setAllowedAuthenticators(BIOMETRIC_STRONG or DEVICE_CREDENTIAL).setConfirmationRequired(false).build()
    prompt.authenticate(info, BiometricPrompt.CryptoObject(sig))
    cont.invokeOnCancellation { prompt.cancelAuthentication() }
}
