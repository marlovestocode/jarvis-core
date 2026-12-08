package ai.jarvis.phone

/**
 * Decides when a hands-free turn is over, from the mic level (0..1) sampled every 50 ms or so. It learns the room's noise
 * floor while you have not spoken yet, so a steady hum does not count as speech, and once you have spoken it ends after a
 * short quiet measured against how loud you were. With no speech at all it says Drop: nothing is sent, so a mic opened by
 * mistake never becomes a "(nothing heard)" turn.
 */
class Endpoint(private val waitMs: Long = 6000, private val quietMs: Long = 1100, private val maxMs: Long = 25000) {
    enum class Call { Go, Send, Drop }

    var floor = 0.03f
        private set
    var heard = false
        private set
    private var started = -1L
    private var loudRun = 0
    private var quietSince = -1L
    private var peak = 0f

    fun feed(level: Float, now: Long): Call {
        if (started < 0) started = now
        val t = now - started
        if (!heard) {
            if (level > maxOf(0.12f, floor * 3f)) { if (++loudRun >= 2) heard = true }
            else { loudRun = 0; floor = (floor * 0.9f + level * 0.1f).coerceIn(0.01f, 0.25f) }
            if (!heard) return if (t >= waitMs) Call.Drop else Call.Go
        }
        peak = maxOf(peak, level)
        val end = maxOf(0.06f, floor * 1.8f, peak * 0.22f)
        if (level < end) { if (quietSince < 0) quietSince = now; if (now - quietSince >= quietMs) return Call.Send }
        else quietSince = -1
        return if (t >= maxMs) Call.Send else Call.Go
    }
}
