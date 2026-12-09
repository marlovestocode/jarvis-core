package ai.jarvis.phone

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.drawable.Icon
import android.media.AudioManager
import android.media.MediaMetadata
import android.media.VolumeProvider
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

// The PC's music as a phone player (PcMusic.kt): an Android media session, so the lock screen, the Now Bar, the notification shade
// and the phone's volume keys all control what plays on the PC, the same as they would a music app on the phone.
// No audio plays here. It is a media foreground service only while there is music on the PC: Jarvis starts it when it sees a song
// playing there (the app open, PcMusic.lockScreen on), and it goes away on its own after 10 minutes paused, 2 minutes with nothing
// on the PC, when it is swiped away or closed from its X, or when the PC refuses this phone (unpaired, panic, a resident's phone).
class MusicService : Service() {
    companion object {
        private const val CHANNEL = "pc-music"
        private const val ID = 4410
        private const val ACT = "ai.jarvis.phone.music."
        private const val PAUSED_MS = 10 * 60_000L
        private const val EMPTY_MS = 2 * 60_000L
        @Volatile var running = false
            private set

        /** Starts the player. Only from the app in front (Android refuses a media service started from the background). */
        fun start(ctx: Context) {
            if (running || !PcMusic.lockScreen(ctx)) return
            runCatching { ctx.startForegroundService(Intent(ctx, MusicService::class.java)) }
        }
        fun stop(ctx: Context) { ctx.stopService(Intent(ctx, MusicService::class.java)) }
        /** Starts listening on the phone (Listen.kt; the ticket is already in Listen). From the app in front, like start(). */
        fun listen(ctx: Context) { runCatching { ctx.startForegroundService(Intent(ctx, MusicService::class.java).setAction(ACT + "listen")) } }
        fun stopListening(ctx: Context) { if (running) ctx.startService(Intent(ctx, MusicService::class.java).setAction(ACT + "stoplisten")) }
    }

    private lateinit var session: MediaSession
    private val main = Handler(Looper.getMainLooper())
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var volume: VolumeProvider? = null
    private var artFor: String? = null
    private var art: Bitmap? = null
    private var quietSince = 0L
    private val listener: (PcMusic.Now?) -> Unit = { show(it) }
    // listening on the phone (Listen.kt): the PC's sound played here
    private lateinit var player: Listen.Player
    private val noisy = object : android.content.BroadcastReceiver() {
        override fun onReceive(c: Context?, i: Intent?) { if (i?.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY) player.stop("Stopped when the headphones came out.") }
    }
    private val idle = object : Runnable {
        override fun run() { checkIdle(); main.postDelayed(this, 30_000) }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        running = true
        player = Listen.Player(this) { show(MusicLink.now) }
        registerReceiver(noisy, android.content.IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY), Context.RECEIVER_NOT_EXPORTED)
        getSystemService(NotificationManager::class.java)?.createNotificationChannel(NotificationChannel(CHANNEL, "PC music", NotificationManager.IMPORTANCE_LOW).apply {
            description = "What's playing on your PC, with its controls on the lock screen. Turn it off on the Music page."
            setShowBadge(false)
        })
        session = MediaSession(this, "Jarvis PC music").apply {
            setCallback(object : MediaSession.Callback() {
                override fun onPlay() = send("play")
                override fun onPause() = send("pause")
                override fun onSkipToNext() = send("next")
                override fun onSkipToPrevious() = send("prev")
                override fun onSeekTo(pos: Long) = send("seek", pos / 1000.0)
                override fun onStop() = close()
                override fun onCustomAction(action: String, extras: android.os.Bundle?) {
                    when (action) {
                        "like" -> MusicLink.now?.let { send("like", if (it.liked) "INDIFFERENT" else "LIKE") }
                        "close" -> close()
                        "listen" -> if (player.alive) player.stop() else if (Listen.hasTicket()) player.start()
                    }
                }
            })
            setSessionActivity(openApp())
            isActive = true
        }
        // a media service must be in front within seconds of starting, before the PC has answered
        startForeground(ID, note(MusicLink.now), ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
        MusicLink.listeners.add(listener)
        MusicLink.hold(this, "service")
        show(MusicLink.now)
        main.postDelayed(idle, 30_000)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action?.removePrefix(ACT)) {
            "toggle" -> send("toggle")
            "next" -> send("next")
            "prev" -> send("prev")
            "close" -> close()
            "listen" -> player.start()
            "stoplisten" -> player.stop()
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        running = false
        player.stop()
        runCatching { unregisterReceiver(noisy) }
        main.removeCallbacks(idle)
        MusicLink.listeners.remove(listener)
        MusicLink.release("service")
        scope.cancel()
        session.isActive = false
        session.release()
        super.onDestroy()
    }

    // a swipe from Recents leaves the PC's music alone; the player goes with the app's task only when it was paused
    override fun onTaskRemoved(rootIntent: Intent?) { if (MusicLink.now?.playing != true && !player.alive) close() }

    private fun send(action: String, value: Any? = null) = MusicLink.send(this, action, value)

    private fun close() {
        player.stop()
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private fun checkIdle() {
        val n = MusicLink.now
        if (MusicLink.problem == "not-here") { close(); return }
        if (n?.playing == true) { quietSince = 0; return }
        val now = System.currentTimeMillis()
        if (quietSince == 0L) quietSince = now
        if (now - quietSince > (if (n?.track == null) EMPTY_MS else PAUSED_MS)) close()
    }

    private fun show(n: PcMusic.Now?) {
        if (!running) return
        if (n?.playing == true) quietSince = 0
        val t = n?.track
        session.setMetadata(MediaMetadata.Builder().apply {
            putString(MediaMetadata.METADATA_KEY_TITLE, t?.title ?: "Nothing playing on your PC")
            putString(MediaMetadata.METADATA_KEY_ARTIST, t?.artist ?: "")
            putString(MediaMetadata.METADATA_KEY_ALBUM, t?.album ?: "")
            putString(MediaMetadata.METADATA_KEY_DISPLAY_SUBTITLE, listOfNotNull(t?.artist?.ifBlank { null }, n?.from?.let { "on your PC" }).joinToString(" · "))
            t?.duration?.let { putLong(MediaMetadata.METADATA_KEY_DURATION, (it * 1000).toLong()) }
            if (t != null && t.art == artFor) art?.let { putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, it) }
        }.build())
        session.setPlaybackState(PlaybackState.Builder().apply {
            val state = when { t == null -> PlaybackState.STATE_STOPPED; n?.playing == true -> PlaybackState.STATE_PLAYING; else -> PlaybackState.STATE_PAUSED }
            val pos = n?.position?.let { (it * 1000).toLong() } ?: PlaybackState.PLAYBACK_POSITION_UNKNOWN
            // the position as of when the PC said it, so the lock screen's bar runs on its own between updates
            setState(state, pos, if (n?.playing == true) 1f else 0f, android.os.SystemClock.elapsedRealtime() - (System.currentTimeMillis() - (n?.at ?: System.currentTimeMillis())))
            var acts = PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or PlaybackState.ACTION_PLAY_PAUSE or PlaybackState.ACTION_STOP
            if (t != null) acts = acts or PlaybackState.ACTION_SKIP_TO_NEXT or PlaybackState.ACTION_SKIP_TO_PREVIOUS
            if (n?.canSeek == true) acts = acts or PlaybackState.ACTION_SEEK_TO
            setActions(acts)
            if (n?.canLike == true) { val liked = n?.liked == true; addCustomAction(PlaybackState.CustomAction.Builder("like", if (liked) "Unlike" else "Like", if (liked) R.drawable.music_liked else R.drawable.music_like).build()) }
            // listen here, or stop: the music keeps playing on the PC either way
            if (player.alive) addCustomAction(PlaybackState.CustomAction.Builder("listen", "Stop listening on the phone", R.drawable.music_listening).build())
            else if (Listen.hasTicket()) addCustomAction(PlaybackState.CustomAction.Builder("listen", "Listen on the phone", R.drawable.music_listen).build())
            addCustomAction(PlaybackState.CustomAction.Builder("close", "Close", R.drawable.music_close).build())
        }.build())
        setVolume(n)
        getSystemService(NotificationManager::class.java)?.notify(ID, note(n))
        // the cover, once per song; the session and the notification are shown again when it arrives
        if (t != null && t.art != artFor) {
            artFor = t.art; art = null
            scope.launch { art = PcMusic.art(t.art); if (art != null && artFor == t.art) show(MusicLink.now) }
        }
    }

    // the phone's volume keys move the PC's volume while this is the music on screen (PcMusic.volumeKeys); off: they stay the phone's
    private fun setVolume(n: PcMusic.Now?) {
        val v = n?.volume
        // while the phone plays the sound, its volume keys are the phone's, like any music app
        if (v == null || !PcMusic.volumeKeys(this) || player.alive) {
            if (volume != null) { session.setPlaybackToLocal(android.media.AudioAttributes.Builder().setUsage(android.media.AudioAttributes.USAGE_MEDIA).build()); volume = null }
            return
        }
        val cur = (v * 100).toInt()
        val p = volume
        if (p != null) { if (p.currentVolume != cur) p.currentVolume = cur; return }
        volume = object : VolumeProvider(VOLUME_CONTROL_ABSOLUTE, 100, cur) {
            override fun onSetVolumeTo(volume: Int) { currentVolume = volume.coerceIn(0, 100); MusicLink.send(this@MusicService, "volume", currentVolume / 100.0) }
            override fun onAdjustVolume(direction: Int) {
                if (direction == 0) return
                currentVolume = PcMusic.stepVolume(currentVolume, direction)
                MusicLink.send(this@MusicService, "volume", currentVolume / 100.0)
            }
        }.also { session.setPlaybackToRemote(it) }
    }

    private fun openApp(): PendingIntent = PendingIntent.getActivity(this, 4411, Intent(this, MainActivity::class.java)
        .setFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        .putExtra(WidgetNav.OPEN, "music").putExtra(WidgetNav.TOKEN, WidgetNav.token(this)), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)

    private fun act(name: String, code: Int): PendingIntent =
        PendingIntent.getService(this, code, Intent(this, MusicService::class.java).setAction(ACT + name), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)

    private fun note(n: PcMusic.Now?): Notification {
        val t = n?.track
        val playing = n?.playing == true
        return Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_mono)
            .setContentTitle(t?.title ?: "PC music")
            .setContentText(listOfNotNull(t?.artist?.ifBlank { null }, when (Listen.phase) { Listen.Phase.Playing -> "playing here from your PC"; Listen.Phase.Connecting -> "connecting to your PC…"; else -> "on your PC" }).joinToString(" · "))
            .setSubText(n?.from)
            .apply { if (t != null && t.art == artFor) art?.let { setLargeIcon(it) } }
            .setContentIntent(openApp())
            .setDeleteIntent(act("close", 4415))
            .setOngoing(playing || player.alive)
            .setShowWhen(false)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setCategory(Notification.CATEGORY_TRANSPORT)
            .addAction(Notification.Action.Builder(Icon.createWithResource(this, R.drawable.music_prev), "Previous", act("prev", 4412)).build())
            .addAction(Notification.Action.Builder(Icon.createWithResource(this, if (playing) R.drawable.music_pause else R.drawable.music_play), if (playing) "Pause" else "Play", act("toggle", 4413)).build())
            .addAction(Notification.Action.Builder(Icon.createWithResource(this, R.drawable.music_next), "Next", act("next", 4414)).build())
            .setStyle(Notification.MediaStyle().setMediaSession(session.sessionToken).setShowActionsInCompactView(0, 1, 2))
            .build()
    }
}
