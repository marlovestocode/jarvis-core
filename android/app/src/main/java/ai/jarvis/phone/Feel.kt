package ai.jarvis.phone

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioTrack
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.VibrationAttributes
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import java.util.concurrent.Executors
import kotlin.math.PI
import kotlin.math.exp
import kotlin.math.min
import kotlin.math.sin

/**
 * The moments Jarvis marks with feel, beyond the plain taps in rememberHaptics. Each one is a short haptic shape built
 * from the phone's own primitives (crisp on the S25 Ultra's actuator) and, when sounds are on, a soft glassy tone.
 */
enum class Cue { Listen, Heard, Send, Reply, Alert, Unlock, Lock, Check }

/**
 * Haptics and sound design. Both are owner toggles under You → Feel. Sounds never play on silent or vibrate, and are
 * mixed as UI sonification (the "system sounds" volume), so they stay under Jarvis's voice and media.
 */
object Feel {
    private const val PREFS = "jarvis"
    private var app: Context? = null
    private val main = Handler(Looper.getMainLooper())
    private val synth = Executors.newSingleThreadExecutor()

    var haptics by mutableStateOf(true)
        private set
    var sounds by mutableStateOf(true)
        private set

    fun init(ctx: Context) {
        if (app != null) return
        reload(ctx)
    }

    /** Reads the switches again (after a restore, Backup.kt). */
    fun reload(ctx: Context) {
        app = ctx.applicationContext
        val p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        haptics = p.getBoolean("haptics", true)
        sounds = p.getBoolean("sounds", true)
    }

    fun turnHaptics(on: Boolean) { haptics = on; save("haptics", on); if (on) cue(Cue.Check) }
    fun turnSounds(on: Boolean) { sounds = on; save("sounds", on); if (on) cue(Cue.Reply) }
    private fun save(key: String, on: Boolean) { app?.getSharedPreferences(PREFS, Context.MODE_PRIVATE)?.edit()?.putBoolean(key, on)?.apply() }

    /** Plays a cue. Safe from any thread; does nothing until init. */
    fun cue(c: Cue) {
        val ctx = app ?: return
        if (Gestures.muted) return   // face down (Gestures.kt): no buzz on the table, no tone
        if (haptics) runCatching { buzz(ctx, c) }
        if (sounds && ringing(ctx)) synth.execute { runCatching { tone(c) } }
    }

    // ---------- haptics ----------
    @Suppress("DEPRECATION")
    private fun vibrator(ctx: Context): Vibrator? =
        if (Build.VERSION.SDK_INT >= 31) ctx.getSystemService(VibratorManager::class.java)?.defaultVibrator
        else ctx.getSystemService(Vibrator::class.java)

    private class P(val id: Int, val scale: Float, val delay: Int = 0)

    /** Each cue's shape. A rise opens (listen, unlock), a fall closes (heard, lock), a soft pair answers (reply). */
    private fun shape(c: Cue): List<P> = when (c) {
        Cue.Listen -> listOf(P(VibrationEffect.Composition.PRIMITIVE_QUICK_RISE, 0.35f), P(VibrationEffect.Composition.PRIMITIVE_CLICK, 0.55f))
        Cue.Heard -> listOf(P(VibrationEffect.Composition.PRIMITIVE_QUICK_FALL, 0.45f))
        Cue.Send -> listOf(P(VibrationEffect.Composition.PRIMITIVE_CLICK, 0.5f))
        Cue.Reply -> listOf(P(VibrationEffect.Composition.PRIMITIVE_TICK, 0.55f), P(VibrationEffect.Composition.PRIMITIVE_TICK, 0.35f, 80))
        Cue.Alert -> listOf(P(VibrationEffect.Composition.PRIMITIVE_SLOW_RISE, 0.45f), P(VibrationEffect.Composition.PRIMITIVE_CLICK, 0.9f, 20), P(VibrationEffect.Composition.PRIMITIVE_CLICK, 0.6f, 120))
        Cue.Unlock -> listOf(P(VibrationEffect.Composition.PRIMITIVE_QUICK_RISE, 0.3f), P(VibrationEffect.Composition.PRIMITIVE_CLICK, 0.8f, 10))
        Cue.Lock -> listOf(P(VibrationEffect.Composition.PRIMITIVE_CLICK, 0.6f), P(VibrationEffect.Composition.PRIMITIVE_QUICK_FALL, 0.3f, 30))
        Cue.Check -> listOf(P(VibrationEffect.Composition.PRIMITIVE_CLICK, 0.7f), P(VibrationEffect.Composition.PRIMITIVE_TICK, 0.3f, 70))
    }

    /** Phones without rich primitives get the closest predefined effect. */
    private fun fallback(c: Cue): Int = when (c) {
        Cue.Alert -> VibrationEffect.EFFECT_HEAVY_CLICK
        Cue.Reply, Cue.Heard -> VibrationEffect.EFFECT_TICK
        else -> VibrationEffect.EFFECT_CLICK
    }

    @Suppress("DEPRECATION")
    private fun buzz(ctx: Context, c: Cue) {
        val v = vibrator(ctx)?.takeIf { it.hasVibrator() } ?: return
        val parts = shape(c)
        val effect = if (v.areAllPrimitivesSupported(*parts.map { it.id }.distinct().toIntArray()))
            VibrationEffect.startComposition().apply { parts.forEach { addPrimitive(it.id, it.scale, it.delay) } }.compose()
        else VibrationEffect.createPredefined(fallback(c))
        // touch usage follows the phone's own "touch feedback" strength; an alert follows notification strength
        if (Build.VERSION.SDK_INT >= 33)
            v.vibrate(effect, VibrationAttributes.createForUsage(if (c == Cue.Alert) VibrationAttributes.USAGE_NOTIFICATION else VibrationAttributes.USAGE_TOUCH))
        else
            v.vibrate(effect, AudioAttributes.Builder().setUsage(if (c == Cue.Alert) AudioAttributes.USAGE_NOTIFICATION else AudioAttributes.USAGE_ASSISTANCE_SONIFICATION).build())
    }

    // ---------- sound ----------
    private fun ringing(ctx: Context): Boolean {
        val am = ctx.getSystemService(AudioManager::class.java) ?: return false
        return am.ringerMode == AudioManager.RINGER_MODE_NORMAL && am.mode == AudioManager.MODE_NORMAL
    }

    /** A note: pitch in Hz, length in ms, start in ms from the cue's start, and loudness 0..1. */
    private class N(val hz: Double, val ms: Int, val at: Int = 0, val gain: Double = 1.0)

    // Pitches from one scale (C major around C5/C6) so every cue sounds like the same instrument.
    private fun notes(c: Cue): List<N> = when (c) {
        Cue.Listen -> listOf(N(659.3, 90), N(987.8, 140, 70))                 // E5 → B5, opening up
        Cue.Heard -> listOf(N(987.8, 80), N(659.3, 130, 60, 0.8))             // B5 → E5, settling
        Cue.Send -> listOf(N(1318.5, 70, 0, 0.6))                              // E6, a light tick
        Cue.Reply -> listOf(N(784.0, 220), N(1174.7, 260, 90, 0.7))           // G5 + D6, a soft chime
        Cue.Alert -> listOf(N(880.0, 160), N(698.5, 160, 150), N(880.0, 220, 300, 0.8))   // A5 F5 A5, noticeable but not a siren
        Cue.Unlock -> listOf(N(523.3, 80), N(784.0, 160, 60))                 // C5 → G5
        Cue.Lock -> listOf(N(784.0, 80), N(523.3, 150, 60, 0.8))              // G5 → C5
        Cue.Check -> listOf(N(1046.5, 60, 0, 0.7), N(1568.0, 110, 45, 0.5))   // C6 → G6, a bright tick
    }

    private const val RATE = 44100
    private const val LOUD = 0.16   // quiet: a cue sits under the interface, never over it

    private fun tone(c: Cue) {
        val ns = notes(c)
        val total = ns.maxOf { it.at + it.ms } + 20
        val n = RATE * total / 1000
        val buf = DoubleArray(n)
        for (note in ns) {
            val start = RATE * note.at / 1000
            val len = RATE * note.ms / 1000
            for (i in 0 until min(len, n - start)) {
                val t = i.toDouble() / RATE
                val attack = min(1.0, t / 0.004)                     // 4 ms attack: no click
                val decay = exp(-t * 5.5 / (note.ms / 1000.0))       // falls away like a struck glass
                val w = 2 * PI * note.hz * t
                // the note plus a faint octave and twelfth: glassy rather than a bare beep
                buf[start + i] += note.gain * attack * decay * (sin(w) + 0.18 * sin(2 * w) + 0.06 * sin(3 * w))
            }
        }
        val pcm = ShortArray(n) { i -> (buf[i].coerceIn(-1.5, 1.5) / 1.5 * LOUD * Short.MAX_VALUE).toInt().toShort() }
        val track = AudioTrack.Builder()
            .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANCE_SONIFICATION).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
            .setAudioFormat(AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT).setSampleRate(RATE).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
            .setTransferMode(AudioTrack.MODE_STATIC)
            .setBufferSizeInBytes(n * 2)
            .build()
        track.write(pcm, 0, n)
        track.play()
        main.postDelayed({ runCatching { track.stop() }; track.release() }, total + 150L)
    }
}
