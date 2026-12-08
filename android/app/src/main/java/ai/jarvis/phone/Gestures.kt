package ai.jarvis.phone

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.os.IBinder
import android.os.PowerManager
import android.os.SystemClock
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.coroutines.resume
import kotlin.math.abs
import kotlin.math.sqrt

/**
 * Gesture shortcuts (owner's pick, 2026-12-08). Both are toggles under You → Gestures.
 *   Double-tap the back   opens the hands-free line (QuickVoice.kt), as the side key or the tile does. The accelerometer is
 *                         read only while the screen is on and battery saver is off, by GestureService. Android lets a
 *                         background app open a screen only with "Display over other apps", so the toggle asks for it.
 *   Flip face down        Jarvis stops talking, the hands-free line goes, and his sounds and buzzes stay quiet until the phone
 *                         is picked up. Read slowly (5 a second) and only while Jarvis is open or talking; the background alert
 *                         check takes a single reading when it has something to show. Severe weather still sounds.
 * No microphone is involved in either: the mic still opens only while the line shows.
 */
object Gestures {
    private const val PREFS = "jarvis"
    private var app: Context? = null

    var backTap by mutableStateOf(false)
        private set
    var flipMute by mutableStateOf(true)
        private set
    /** Catches softer taps; more likely to open by itself on a bumpy ride. */
    var lightTaps by mutableStateOf(false)
        private set
    /** Face down right now (while Flip is reading): speech, cues and in-app alert sounds stay quiet. */
    var muted by mutableStateOf(false)
        internal set

    fun init(ctx: Context) {
        if (app != null) return
        reload(ctx)
    }

    /** Reads the switches again (after a restore, Backup.kt). */
    fun reload(ctx: Context) {
        app = ctx.applicationContext
        val p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        backTap = p.getBoolean("backTap", false)
        flipMute = p.getBoolean("flipMute", true)
        lightTaps = p.getBoolean("lightTaps", false)
    }

    fun turnBackTap(ctx: Context, on: Boolean) { backTap = on; save("backTap", on); GestureService.sync(ctx) }
    fun turnFlip(on: Boolean) { flipMute = on; save("flipMute", on); Flip.refresh() }
    fun turnLightTaps(on: Boolean) { lightTaps = on; save("lightTaps", on) }
    private fun save(key: String, on: Boolean) { app?.getSharedPreferences(PREFS, Context.MODE_PRIVATE)?.edit()?.putBoolean(key, on)?.apply() }

    /** Back tap can open the line from the background only with this (Android's background-start rule). */
    fun canOpen(ctx: Context) = android.provider.Settings.canDrawOverlays(ctx)

    /**
     * One reading for code with no live Flip (the background alert check): is the phone lying face down now? Off, no sensor,
     * or no answer within 600 ms: false, so an alert is never silenced by mistake.
     */
    suspend fun faceDownNow(ctx: Context): Boolean {
        init(ctx)
        if (!flipMute) return false
        if (muted) return true
        val sm = ctx.getSystemService(SensorManager::class.java) ?: return false
        val acc = sm.getDefaultSensor(Sensor.TYPE_ACCELEROMETER) ?: return false
        val det = FlipDetector(downMs = 150)
        return withTimeoutOrNull(600) {
            suspendCancellableCoroutine { cont ->
                val l = object : SensorEventListener {
                    override fun onSensorChanged(e: SensorEvent) {
                        if (det.feed(e.values[0], e.values[1], e.values[2], e.timestamp / 1_000_000) && cont.isActive) { sm.unregisterListener(this); cont.resume(true) }
                    }
                    override fun onAccuracyChanged(s: Sensor?, a: Int) {}
                }
                sm.registerListener(l, acc, SensorManager.SENSOR_DELAY_GAME)
                cont.invokeOnCancellation { sm.unregisterListener(l) }
            }
        } ?: false
    }

    /** Makes a notification post without sound or buzz (still in the shade): the alert-only-the-summary trick NotificationCompat.setSilent uses. */
    fun hushed(b: Notification.Builder): Notification.Builder =
        b.setGroup("jarvis.facedown").setGroupSummary(false).setGroupAlertBehavior(Notification.GROUP_ALERT_SUMMARY)
}

/**
 * Face down, from the accelerometer (device frame: z points out of the screen). Face down is gravity on -z with the phone
 * nearly flat, held [downMs]; face up again is z clearly off -g for [upMs]. The gap between the two keeps a wobble on the
 * table from flicking it back and forth.
 */
class FlipDetector(private val downMs: Long = 400, private val upMs: Long = 250) {
    var down = false
        private set
    private var since = -1L

    /** One reading, [t] in ms. Returns whether the phone is face down after it. */
    fun feed(x: Float, y: Float, z: Float, t: Long): Boolean {
        val flatDown = z < -7.5f && sqrt(x * x + y * y) < 4f
        val clearlyUp = z > -5f
        val toward = if (down) clearlyUp else flatDown
        if (!toward) { since = -1; return down }
        if (since < 0) since = t
        if (t - since >= if (down) upMs else downMs) { down = !down; since = -1 }
        return down
    }

    fun reset() { down = false; since = -1 }
}

/**
 * Two taps on the back, from the accelerometer at ~200 a second. A tap is a short, sharp jolt mostly through the phone
 * (along z) that dies away within [maxSpikeMs]; a bump, a set-down or a step lasts longer and is thrown out. The first tap
 * must come out of stillness (nothing above the quiet level for [quietMs]), so walking or a ride never starts one; the
 * second must come [minGapMs]..[maxGapMs] after it. A phone lying flat (on a table, where a knock on the table looks like
 * a tap) is ignored. After a double tap it rests [cooldownMs].
 */
class BackTapDetector(
    var threshold: Float = NORMAL,
    private val quietMs: Long = 140,
    private val maxSpikeMs: Long = 70,
    private val minGapMs: Long = 90,
    private val maxGapMs: Long = 500,
    private val cooldownMs: Long = 1200,
) {
    companion object { const val NORMAL = 2.4f; const val LIGHT = 1.5f }

    private var gx = 0f; private var gy = 0f; private var gz = 0f
    private var started = false
    private var lastNoise = 0L
    private var spikeAt = -1L
    private var firstTap = -1L
    private var restUntil = 0L

    /** One reading in m/s², [t] in ms. True on the second tap of a double tap. */
    fun feed(x: Float, y: Float, z: Float, t: Long): Boolean {
        if (!started) { gx = x; gy = y; gz = z; started = true; lastNoise = t; return false }
        val hx = x - gx; val hy = y - gy; val hz = z - gz
        val side = sqrt(hx * hx + hy * hy)
        val through = abs(hz)
        val total = sqrt(hx * hx + hy * hy + hz * hz)
        if (firstTap >= 0 && t - firstTap > maxGapMs) firstTap = -1

        if (spikeAt >= 0) {
            // inside a jolt: it must end quickly to be a tap
            if (total < threshold * 0.45f) {
                val at = spikeAt; spikeAt = -1; lastNoise = t
                return tapped(at, t)
            }
            if (t - spikeAt > maxSpikeMs) { spikeAt = -1; firstTap = -1; lastNoise = t }
            return false
        }

        // gravity, slowly (not updated through a jolt, so the jolt doesn't bend it)
        val a = 0.05f
        gx += hx * a; gy += hy * a; gz += hz * a
        val flat = sqrt(gx * gx + gy * gy) < 1.4f
        if (through > threshold && through > side * 1.3f && !flat && t >= restUntil) {
            val calm = firstTap >= 0 || t - lastNoise >= quietMs
            if (calm) { spikeAt = t; return false }
        }
        if (total > threshold * 0.3f) {
            lastNoise = t
            // a sideways shove or a long rumble between the taps calls the pair off
            if (firstTap >= 0 && total > threshold * 0.8f) firstTap = -1
        }
        return false
    }

    private fun tapped(at: Long, now: Long): Boolean {
        if (firstTap < 0) { firstTap = at; return false }
        val gap = at - firstTap
        if (gap < minGapMs) return false
        firstTap = -1
        restUntil = now + cooldownMs
        return true
    }
}

/**
 * Reads face down while someone holds it: the app in front ("app"), the hands-free line ("quick"), a reply being read
 * aloud ("say"). Nothing held, or Flip to mute off: the sensor is off and nothing is muted.
 */
object Flip {
    private val holders = mutableSetOf<String>()
    private var sm: SensorManager? = null
    private var on = false
    private val det = FlipDetector()
    /** Called on the main thread when the phone goes face down. */
    val onFaceDown = CopyOnWriteArrayList<() -> Unit>()

    private val listener = object : SensorEventListener {
        override fun onSensorChanged(e: SensorEvent) {
            val was = det.down
            val now = det.feed(e.values[0], e.values[1], e.values[2], e.timestamp / 1_000_000)
            if (now == was) return
            Gestures.muted = now
            if (now) onFaceDown.forEach { runCatching { it() } }
        }
        override fun onAccuracyChanged(s: Sensor?, a: Int) {}
    }

    fun hold(ctx: Context, tag: String) {
        Gestures.init(ctx)
        if (sm == null) sm = ctx.applicationContext.getSystemService(SensorManager::class.java)
        holders.add(tag); refresh()
    }
    fun release(tag: String) { holders.remove(tag); refresh() }

    fun refresh() {
        val want = Gestures.flipMute && holders.isNotEmpty()
        if (want == on) return
        val s = sm ?: return
        if (want) {
            val acc = s.getDefaultSensor(Sensor.TYPE_ACCELEROMETER) ?: return
            on = s.registerListener(listener, acc, SensorManager.SENSOR_DELAY_NORMAL)
        } else {
            s.unregisterListener(listener); on = false; det.reset(); Gestures.muted = false
        }
    }
}

/**
 * Watches for a double tap on the back. A foreground service (a quiet, minimised notification) so it keeps running with the
 * app closed; the accelerometer itself is on only while the screen is on and battery saver is off.
 */
class GestureService : Service() {
    companion object {
        private const val CHANNEL = "gestures"
        private const val ID = 4401

        /** Starts or stops the service to match the Back tap toggle. */
        fun sync(ctx: Context) {
            Gestures.init(ctx)
            val i = Intent(ctx, GestureService::class.java)
            if (Gestures.backTap) runCatching { ctx.startForegroundService(i) } else ctx.stopService(i)
        }
    }

    private val det = BackTapDetector()
    private var reading = false
    private val sm by lazy { getSystemService(SensorManager::class.java) }
    private val pm by lazy { getSystemService(PowerManager::class.java) }

    private val taps = object : SensorEventListener {
        override fun onSensorChanged(e: SensorEvent) {
            if (det.feed(e.values[0], e.values[1], e.values[2], e.timestamp / 1_000_000)) summon()
        }
        override fun onAccuracyChanged(s: Sensor?, a: Int) {}
    }

    private val changes = object : BroadcastReceiver() { override fun onReceive(c: Context, i: Intent) = update() }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        Gestures.init(this)
        getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CHANNEL, "Gestures", NotificationManager.IMPORTANCE_MIN).apply {
                description = "Shown while Jarvis watches for a double tap on the back. You can hide this channel; the gesture keeps working."
                setShowBadge(false)
            })
        startForeground(ID, note("Double-tap the back to talk"), ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        registerReceiver(changes, IntentFilter().apply {
            addAction(Intent.ACTION_SCREEN_ON); addAction(Intent.ACTION_SCREEN_OFF); addAction(PowerManager.ACTION_POWER_SAVE_MODE_CHANGED)
        })
        update()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (!Gestures.backTap) { stopSelf(); return START_NOT_STICKY }
        update()
        return START_STICKY
    }

    override fun onDestroy() {
        runCatching { unregisterReceiver(changes) }
        sm.unregisterListener(taps)
        super.onDestroy()
    }

    private fun update() {
        det.threshold = if (Gestures.lightTaps) BackTapDetector.LIGHT else BackTapDetector.NORMAL
        val saver = pm.isPowerSaveMode
        val want = pm.isInteractive && !saver
        if (want != reading) {
            if (want) sm.getDefaultSensor(Sensor.TYPE_ACCELEROMETER)?.let { reading = sm.registerListener(taps, it, 5_000) }
            else { sm.unregisterListener(taps); reading = false }
        }
        val text = when { saver -> "Paused while battery saver is on"; !Gestures.canOpen(this) -> "Needs \"Display over other apps\" to open"; else -> "Double-tap the back to talk" }
        getSystemService(NotificationManager::class.java).notify(ID, note(text))
    }

    private var lastSummon = 0L
    private fun summon() {
        val now = SystemClock.elapsedRealtime()
        if (now - lastSummon < 1500) return
        lastSummon = now
        if (!Gestures.canOpen(this)) return
        Feel.init(this)
        runCatching { startActivity(Intent(this, QuickVoiceActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
    }

    private fun note(text: String): Notification {
        // tapping it opens You → Gestures, where it can be turned off
        val open = PendingIntent.getActivity(this, 44, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            .putExtra(WidgetNav.OPEN, "you").putExtra(WidgetNav.TOKEN, WidgetNav.token(this)), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        return Notification.Builder(this, CHANNEL).setSmallIcon(R.drawable.ic_mono).setContentTitle("Back tap").setContentText(text)
            .setCategory(Notification.CATEGORY_SERVICE).setOngoing(true).setShowWhen(false).setContentIntent(open)
            .setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE).build()
    }
}

/** After a restart or an app update, the back-tap watch comes back if it was on. */
class GestureBootReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_BOOT_COMPLETED || intent.action == Intent.ACTION_MY_PACKAGE_REPLACED) GestureService.sync(ctx)
    }
}
