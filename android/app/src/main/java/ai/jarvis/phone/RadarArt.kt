package ai.jarvis.phone

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import org.json.JSONObject
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.ln
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

// The live radar on the Weather page: the data, the map maths and the drawing. Plain Compose only (no Android calls), so the
// desktop preview in tools/visuals-preview renders it too; Radar.kt is the card and the full-screen map around it.
//
// Where it comes from (the weather spec's rule: the phone never calls a weather site, everything comes from Jarvis on the PC):
//   POST /api/radar                         { ok, at, source, stepMin, zMax, times: [ms, oldest first], home?: { lat, lon },
//                                             cells: [{ lat, lon, dbz, heading, kmh, etaMin? }] }   heading: where the cell is going,
//                                             degrees from north; etaMin: the PC's own estimate of when it reaches home, if it will
//   POST /api/map { layer: 'radar', z, x, y, t }   a transparent radar PNG for one web-map tile at frame time t (one of times)
// A PC without them answers 404 and 400; the card then shows the base map and says the radar needs the PC update.

data class RadarCell(val lat: Double, val lon: Double, val dbz: Int, val heading: Double?, val kmh: Double?, val etaMin: Int?)

data class RadarInfo(val at: Long, val source: String, val stepMin: Int, val zMax: Int, val times: List<Long>, val home: Pair<Double, Double>?, val cells: List<RadarCell>) {
    companion object {
        private fun JSONObject.has_(k: String) = has(k) && !isNull(k)
        private fun JSONObject.dbl(k: String): Double? = if (has_(k)) optDouble(k).takeIf { !it.isNaN() && !it.isInfinite() } else null

        /** null when the answer is not a radar answer; bad cells and times are dropped on their own. */
        fun parse(j: JSONObject): RadarInfo? {
            if (!j.optBoolean("ok", false)) return null
            val ts = j.optJSONArray("times") ?: return null
            val times = (0 until ts.length()).mapNotNull { ts.optLong(it, 0L).takeIf { t -> t > 0 } }.distinct().sorted()
            val home = j.optJSONObject("home")?.let { h -> val la = h.dbl("lat"); val lo = h.dbl("lon"); if (la != null && lo != null && abs(la) <= 85 && abs(lo) <= 180) la to lo else null }
            val cs = j.optJSONArray("cells")
            val cells = (0 until (cs?.length() ?: 0)).mapNotNull { i ->
                val c = cs!!.optJSONObject(i) ?: return@mapNotNull null
                val la = c.dbl("lat") ?: return@mapNotNull null; val lo = c.dbl("lon") ?: return@mapNotNull null
                RadarCell(la, lo, (c.dbl("dbz") ?: return@mapNotNull null).roundToInt(), c.dbl("heading")?.let { ((it % 360) + 360) % 360 },
                    c.dbl("kmh")?.takeIf { it >= 0 }, c.dbl("etaMin")?.roundToInt()?.takeIf { it >= 0 })
            }
            return RadarInfo(j.optLong("at", times.lastOrNull() ?: 0L), j.optString("source", "NOAA MRMS radar").ifBlank { "NOAA MRMS radar" },
                j.optInt("stepMin", 10).coerceIn(1, 60), j.optInt("zMax", 10).coerceIn(4, 12), times, home, cells)
        }
    }
}

/** A web-map camera: centre, zoom (fractional), the view in px, and k = px per tile px. */
class RadarView(val lat: Double, val lon: Double, val z: Float, val w: Float, val h: Float, val k: Float) {
    val world = 256f * k * 2f.pow(z)
    val mcx = mx(lon); val mcy = my(lat)
    fun mx(lon: Double) = ((lon + 180) / 360 * world).toFloat()
    fun my(lat: Double): Float { val s = sin(Math.toRadians(lat.coerceIn(-85.0, 85.0))); return ((0.5 - ln((1 + s) / (1 - s)) / (4 * PI)) * world).toFloat() }
    fun xy(lat: Double, lon: Double): Offset { var dx = mx(lon) - mcx; if (dx > world / 2) dx -= world; if (dx < -world / 2) dx += world; return Offset(w / 2 + dx, h / 2 + (my(lat) - mcy)) }
    /** The view moved by a drag of (dx, dy) px. */
    fun panned(dx: Float, dy: Float, zoom: Float = 1f): RadarView {
        val nz = (z + (ln(zoom.toDouble()) / ln(2.0)).toFloat()).coerceIn(3f, 11f)
        val x = (mcx - dx) / world; val y = ((mcy - dy) / world).coerceIn(0.001f, 0.999f)
        val lo = x * 360.0 - 180; val la = Math.toDegrees(atan2(kotlin.math.sinh(PI * (1 - 2 * y)), 1.0))
        return RadarView(la, ((lo + 540) % 360) - 180, nz, w, h, k)
    }
    /** The tiles that cover the view at tile zoom tz: (x, y) pairs, x already wrapped. */
    fun tiles(tz: Int): List<Triple<Int, Int, Int>> {
        val n = 1 shl tz; val ts = world / n
        val x0 = floor((mcx - w / 2) / ts).toInt(); val x1 = floor((mcx + w / 2) / ts).toInt()
        val y0 = floor((mcy - h / 2) / ts).toInt().coerceAtLeast(0); val y1 = floor((mcy + h / 2) / ts).toInt().coerceAtMost(n - 1)
        return buildList { for (ty in y0..y1) for (tx in x0..x1) add(Triple(tx, ((tx % n) + n) % n, ty)) }
    }
}

object RadarMath {
    /** Where a cell will be after min minutes on its heading and speed (flat earth: fine for an hour of a storm). */
    fun ahead(c: RadarCell, min: Double): Pair<Double, Double>? {
        val h = c.heading ?: return null; val v = c.kmh ?: return null
        val d = v * min / 60.0; val r = Math.toRadians(h)
        return (c.lat + d * cos(r) / 111.32) to (c.lon + d * sin(r) / (111.32 * cos(Math.toRadians(c.lat)).coerceAtLeast(0.05)))
    }
    /** km east and north of home. */
    fun offsetKm(home: Pair<Double, Double>, lat: Double, lon: Double): Pair<Double, Double> =
        ((lon - home.second) * 111.32 * cos(Math.toRadians(home.first))) to ((lat - home.first) * 111.32)
    fun distKm(home: Pair<Double, Double>, lat: Double, lon: Double) = offsetKm(home, lat, lon).let { hypot(it.first, it.second) }

    /** Minutes until the cell passes within reachKm of home on its present track, or null if it misses or is already gone past. */
    fun etaMin(c: RadarCell, home: Pair<Double, Double>, reachKm: Double = 12.0): Int? {
        c.etaMin?.let { return it }
        val h = c.heading ?: return null; val v = c.kmh?.takeIf { it > 3 } ?: return null
        val (px, py) = offsetKm(home, c.lat, c.lon)
        val r = Math.toRadians(h); val ux = sin(r); val uy = cos(r)
        val along = -(px * ux + py * uy)                // km to the closest point along the track
        if (hypot(px, py) <= reachKm) return 0
        if (along <= 0) return null
        val miss = abs(px * uy - py * ux)               // km off home at the closest point
        if (miss > reachKm) return null
        val enter = along - sqrt(reachKm * reachKm - miss * miss)
        return (enter / v * 60).roundToInt().coerceAtLeast(0)
    }

    private val COMPASS = listOf("N", "NE", "E", "SE", "S", "SW", "W", "NW")
    fun compass(deg: Double) = COMPASS[(((deg % 360) + 360) % 360 / 45.0).roundToInt() % 8]
    /** The bearing from home to a point, degrees from north. */
    fun bearing(home: Pair<Double, Double>, lat: Double, lon: Double) = offsetKm(home, lat, lon).let { (x, y) -> (Math.toDegrees(atan2(x, y)) + 360) % 360 }

    fun strength(dbz: Int) = when { dbz >= 60 -> "Severe storm"; dbz >= 50 -> "Strong storm"; dbz >= 45 -> "Storm"; dbz >= 35 -> "Heavy rain"; else -> "Rain" }

    /**
     * The one line under the map: the storm that matters most to home. A cell headed here wins (soonest first); then the
     * strongest one within 80 km; nothing worth saying is null.
     */
    fun headline(cells: List<RadarCell>, home: Pair<Double, Double>?): String? {
        if (home == null || cells.isEmpty()) return null
        val coming = cells.mapNotNull { c -> etaMin(c, home)?.let { c to it } }.filter { it.second <= 120 && it.first.dbz >= 35 }.minByOrNull { it.second }
        if (coming != null) {
            val (c, eta) = coming
            val mi = (distKm(home, c.lat, c.lon) * 0.621371).roundToInt()
            return if (eta <= 5) "${strength(c.dbz)} over you now" + (c.heading?.let { ", moving ${compass(it)}" } ?: "")
            else "${strength(c.dbz)} $mi mi ${compass(bearing(home, c.lat, c.lon))}, here in about ${roundEta(eta)}" + (c.kmh?.let { " (${(it * 0.621371).roundToInt()} mph)" } ?: "")
        }
        val near = cells.filter { it.dbz >= 45 && distKm(home, it.lat, it.lon) <= 80 }.maxByOrNull { it.dbz } ?: return null
        val mi = (distKm(home, near.lat, near.lon) * 0.621371).roundToInt()
        return "${strength(near.dbz)} $mi mi ${compass(bearing(home, near.lat, near.lon))}" + (near.heading?.let { ", moving ${compass(it)}" + if (etaMin(near, home) == null) ", missing you" else "" } ?: "")
    }
    private fun roundEta(m: Int) = when { m < 60 -> "${((m + 2) / 5 * 5).coerceAtLeast(5)} min"; m < 90 -> "an hour"; else -> "${(m + 15) / 30 / 2.0}".removeSuffix(".0") + " hours" }

    /** "10 min ago", "1 hr 10 min ago" for a frame time. */
    fun ago(t: Long, now: Long): String {
        val m = ((now - t) / 60_000L).coerceAtLeast(0L).toInt()
        return when { m < 2 -> "now"; m < 60 -> "$m min ago"; else -> "${m / 60} hr" + (if (m % 60 >= 5) " ${m % 60} min" else "") + " ago" }
    }

    /** Playback: frame index and the crossfade into the next one for a clock in seconds. Each frame shows stepS, the newest holds. */
    fun play(n: Int, sec: Double, stepS: Double = 0.42, holdS: Double = 1.4): Pair<Int, Float> {
        if (n <= 1) return 0 to 0f
        val loop = (n - 1) * stepS + holdS
        val t = sec % loop
        if (t >= (n - 1) * stepS) return n - 1 to 0f
        val i = (t / stepS).toInt(); val f = ((t / stepS) - i).toFloat()
        // hold most of the step, then a quick blend: frames read as steps in time, not a smear
        val fade = ((f - 0.6f) / 0.4f).coerceIn(0f, 1f)
        return i to fade * fade * (3 - 2 * fade)
    }
}

// ---------------------------------------------------------------- drawing

/** The reflectivity scale under the map: NWS-like colours, light to severe. */
val RadarScale = listOf(Color(0xFF04E9E7), Color(0xFF02FD02), Color(0xFF01C501), Color(0xFFFDF802), Color(0xFFFD9500), Color(0xFFFD0000), Color(0xFFBC0000), Color(0xFFF800FD))
fun cellColor(dbz: Int) = when { dbz >= 60 -> Color(0xFFF800FD); dbz >= 50 -> Color(0xFFFD0000); dbz >= 45 -> Color(0xFFFD9500); dbz >= 35 -> Color(0xFFFDF802); else -> Color(0xFF02FD02) }

/** Draw one layer of tiles over the view; a missing tile is left out (the layer under it shows). */
fun DrawScope.radarTiles(v: RadarView, tz: Int, alpha: Float, get: (Int, Int, Int) -> ImageBitmap?) {
    if (alpha <= 0.001f) return
    val n = 1 shl tz; val ts = v.world / n
    for ((tx, wx, ty) in v.tiles(tz)) {
        val img = get(tz, wx, ty) ?: continue
        val left = v.w / 2 + (tx * ts - v.mcx); val top = v.h / 2 + (ty * ts - v.mcy)
        drawImage(img, dstOffset = IntOffset(left.roundToInt(), top.roundToInt()), dstSize = IntSize(ts.roundToInt() + 1, ts.roundToInt() + 1), alpha = alpha)
    }
}

/**
 * The whole map: dark ground, road tiles, the radar frame (crossfading into the next), storm tracks, home.
 * pulse: 0..1, a slow clock for the home ring and the storm cores.
 */
fun DrawScope.radarScene(
    v: RadarView, roadZ: Int, radarZ: Int, road: (Int, Int, Int) -> ImageBitmap?,
    frameA: ((Int, Int, Int) -> ImageBitmap?)?, frameB: ((Int, Int, Int) -> ImageBitmap?)?, mix: Float,
    cells: List<RadarCell>, home: Pair<Double, Double>?, pulse: Float, accent: Color, tracks: Boolean = true,
) {
    drawRect(Color(0xFF070B12))
    radarTiles(v, roadZ, 0.62f, road)
    // a faint vignette keeps the radar colours the brightest thing on the map
    drawRect(Brush.radialGradient(listOf(Color.Transparent, Color(0x99050810)), center = Offset(v.w / 2, v.h / 2), radius = maxOf(v.w, v.h) * 0.75f))
    if (frameA != null) radarTiles(v, radarZ, 0.86f * (1f - mix), frameA)
    if (frameB != null && mix > 0f) radarTiles(v, radarZ, 0.86f * mix, frameB)

    val u = (v.k * 1.6f).coerceAtLeast(1f)   // ~1 dp
    if (tracks) for (c in cells) {
        if (c.dbz < 40) continue
        val col = cellColor(c.dbz)
        val at = v.xy(c.lat, c.lon)
        if (at.x < -60 * u || at.y < -60 * u || at.x > v.w + 60 * u || at.y > v.h + 60 * u) continue
        val end = RadarMath.ahead(c, 60.0)
        if (end != null && (c.kmh ?: 0.0) >= 5) {
            val e = v.xy(end.first, end.second)
            // the track: dashed, fading out toward the hour mark, with a dot every 15 minutes
            drawLine(Brush.linearGradient(listOf(col.copy(alpha = 0.95f), col.copy(alpha = 0.15f)), at, e), at, e, strokeWidth = 2.2f * u,
                cap = StrokeCap.Round, pathEffect = PathEffect.dashPathEffect(floatArrayOf(6f * u, 5f * u)))
            for (q in 1..4) {
                val p = RadarMath.ahead(c, q * 15.0)!!.let { v.xy(it.first, it.second) }
                drawCircle(Color(0xFF070B12), 2.8f * u, p); drawCircle(col.copy(alpha = 1f - q * 0.18f), 1.9f * u, p)
            }
            // an arrowhead at the hour mark
            val ang = atan2((e.y - at.y).toDouble(), (e.x - at.x).toDouble())
            val head = Path().apply {
                moveTo(e.x + (cos(ang) * 7 * u).toFloat(), e.y + (sin(ang) * 7 * u).toFloat())
                lineTo(e.x + (cos(ang + 2.5) * 6 * u).toFloat(), e.y + (sin(ang + 2.5) * 6 * u).toFloat())
                lineTo(e.x + (cos(ang - 2.5) * 6 * u).toFloat(), e.y + (sin(ang - 2.5) * 6 * u).toFloat()); close()
            }
            drawPath(head, col.copy(alpha = 0.55f))
        }
        // the core: a ring that breathes, stronger cells ring wider
        val r = (5f + (c.dbz - 40).coerceIn(0, 25) * 0.25f) * u
        drawCircle(col.copy(alpha = 0.22f * (1f - pulse)), r * (1.4f + pulse * 1.6f), at)
        drawCircle(col, r, at, style = Stroke(1.8f * u))
        drawCircle(Color.White.copy(alpha = 0.9f), 1.6f * u, at)
    }
    if (home != null) {
        val h = v.xy(home.first, home.second)
        drawCircle(accent.copy(alpha = 0.35f * (1f - pulse)), (6f + 16f * pulse) * u, h)
        drawCircle(Color(0xFF070B12), 6.5f * u, h)
        drawCircle(accent, 4.5f * u, h)
        drawCircle(Color.White, 1.8f * u, h)
    }
}

/** The frame strip under the map: a tick per frame, the shown one lit, the newest marked; f = the crossfade toward the next. */
fun DrawScope.radarStrip(n: Int, i: Int, f: Float, ready: (Int) -> Boolean, accent: Color, dim: Color) {
    if (n <= 0) return
    val gap = size.width / n; val cy = size.height / 2
    drawLine(dim.copy(alpha = 0.35f), Offset(gap / 2, cy), Offset(size.width - gap / 2, cy), strokeWidth = size.height * 0.12f, cap = StrokeCap.Round)
    val pos = (i + f).coerceAtMost((n - 1).toFloat())
    drawLine(accent.copy(alpha = 0.55f), Offset(gap / 2, cy), Offset(gap / 2 + pos * gap, cy), strokeWidth = size.height * 0.12f, cap = StrokeCap.Round)
    for (k in 0 until n) {
        val x = gap / 2 + k * gap
        val lit = k <= pos
        drawCircle(if (!ready(k)) dim.copy(alpha = 0.3f) else if (lit) accent else dim, size.height * (if (k == n - 1) 0.26f else 0.17f), Offset(x, cy))
    }
    drawCircle(accent.copy(alpha = 0.3f), size.height * 0.5f, Offset(gap / 2 + pos * gap, cy))
    drawCircle(Color.White, size.height * 0.2f, Offset(gap / 2 + pos * gap, cy))
}
