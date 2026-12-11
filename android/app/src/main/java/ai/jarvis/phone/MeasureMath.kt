package ai.jarvis.phone

import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

// The math behind Measure (Measure.kt), kept free of Android and ARCore so the JVM tests can check it.
// Lengths are metres (ARCore's unit); screen points are view pixels with y down.

data class V3(val x: Float, val y: Float, val z: Float) {
    operator fun minus(o: V3) = V3(x - o.x, y - o.y, z - o.z)
    operator fun plus(o: V3) = V3(x + o.x, y + o.y, z + o.z)
    operator fun times(k: Float) = V3(x * k, y * k, z * k)
    infix fun dot(o: V3) = x * o.x + y * o.y + z * o.z
    fun length() = sqrt(this dot this)
}

data class P2(val x: Float, val y: Float)

object MeasureMath {
    fun distance(a: V3, b: V3): Float = (a - b).length()

    /**
     * A length as he'd say it: inches under a foot ("7.3 in · 18.5 cm"), feet and inches past that
     * ("3 ft 4.5 in · 1.02 m"). Halves of an inch are as fine as the camera can honestly tell.
     */
    fun words(m: Float): String {
        val inches = m / 0.0254f
        val cm = m * 100f
        val metric = if (cm < 100f) "${one(cm)} cm" else "${two(m)} m"
        if (inches < 12f) return "${one(inches)} in · $metric"
        var ft = (inches / 12f).toInt()
        var rest = ((inches - ft * 12f) * 2f).roundToInt() / 2f
        if (rest >= 12f) { ft += 1; rest = 0f }
        val inPart = if (rest == rest.toInt().toFloat()) rest.toInt().toString() else rest.toString()
        return "$ft ft $inPart in · $metric"
    }

    /** The same length for a screen reader and for Jarvis: "7.3 inches, 18.5 centimetres". */
    fun spoken(m: Float): String {
        val inches = m / 0.0254f
        return if (inches < 12f) "${one(inches)} inches, ${one(m * 100f)} centimetres"
        else words(m).replace(" ft ", " feet ").replace(" in · ", " inches, ").replace(" cm", " centimetres").replace(" m", " metres")
    }

    private fun one(v: Float) = ((v * 10f).roundToInt() / 10f).toString()
    private fun two(v: Float) = String.format(java.util.Locale.US, "%.2f", v)

    /**
     * The object's two ends from a cut-out mask (one confidence per pixel, rows top to bottom, [w] wide): the two
     * points of the object farthest apart along its long axis. The long axis is the main direction of the object's
     * pixels; the end points sit at the object's least and greatest reach along it, beside the axis where the object's
     * pixels there are closest to it, so a round tip gives its middle, not a corner.
     * Null when there's too little object to tell (under [minShare] of the frame). Points are in mask pixels.
     */
    fun ends(mask: FloatArray, w: Int, h: Int, threshold: Float = 0.5f, minShare: Float = 0.002f): Pair<P2, P2>? {
        if (w <= 0 || h <= 0 || mask.size < w * h) return null
        var n = 0; var sx = 0.0; var sy = 0.0
        for (y in 0 until h) for (x in 0 until w) if (mask[y * w + x] >= threshold) { n++; sx += x; sy += y }
        if (n < maxOf(8, (w * h * minShare).toInt())) return null
        val mx = sx / n; val my = sy / n
        var cxx = 0.0; var cyy = 0.0; var cxy = 0.0
        for (y in 0 until h) for (x in 0 until w) if (mask[y * w + x] >= threshold) {
            val dx = x - mx; val dy = y - my
            cxx += dx * dx; cyy += dy * dy; cxy += dx * dy
        }
        // the direction of most spread: the main eigenvector of the 2x2 covariance
        val angle = 0.5 * atan2(2 * cxy, cxx - cyy)
        val ux = cos(angle); val uy = sin(angle)
        var lo = Double.MAX_VALUE; var hi = -Double.MAX_VALUE
        for (y in 0 until h) for (x in 0 until w) if (mask[y * w + x] >= threshold) {
            val t = (x - mx) * ux + (y - my) * uy
            if (t < lo) lo = t
            if (t > hi) hi = t
        }
        // among the pixels near each extreme, the one closest to the axis sets how far off the axis the tip sits;
        // the tip itself is at the extreme's full reach
        val band = maxOf(1.5, (hi - lo) * 0.02)
        var aOff = Double.MAX_VALUE; var aSide = 0.0
        var bOff = Double.MAX_VALUE; var bSide = 0.0
        for (y in 0 until h) for (x in 0 until w) if (mask[y * w + x] >= threshold) {
            val dx = x - mx; val dy = y - my
            val t = dx * ux + dy * uy
            val side = -dx * uy + dy * ux
            if (t <= lo + band && abs(side) < aOff) { aOff = abs(side); aSide = side }
            if (t >= hi - band && abs(side) < bOff) { bOff = abs(side); bSide = side }
        }
        fun at(t: Double, side: Double) = P2((mx + t * ux - side * uy).toFloat(), (my + t * uy + side * ux).toFloat())
        return at(lo, aSide) to at(hi, bSide)
    }

    /**
     * Whether ends found by the cut-out can be trusted: not when either touches the frame's edge (the cut-out took
     * something bigger than the view, like the whole person holding the object, or the object runs out of frame).
     */
    fun plausible(a: P2, b: P2, w: Int, h: Int, margin: Float = 0.015f): Boolean {
        val mx = w * margin; val my = h * margin
        fun inside(p: P2) = p.x > mx && p.x < w - 1 - mx && p.y > my && p.y < h - 1 - my
        return inside(a) && inside(b)
    }

    /** A bank, ID or gift card's long edge (ISO/IEC 7810 ID-1): 85.60 mm. */
    const val CARD_M = 0.0856f

    /**
     * The length from a card held beside the object, in the same plane: the object's ends [a]–[b] against the card's
     * long edge [c1]–[c2] in the same picture. Null when the card line is too short to trust (under [minPx]).
     */
    fun byCard(a: P2, b: P2, c1: P2, c2: P2, minPx: Float = 40f): Float? {
        val card = kotlin.math.hypot(c2.x - c1.x, c2.y - c1.y)
        if (card < minPx) return null
        return kotlin.math.hypot(b.x - a.x, b.y - a.y) / card * CARD_M
    }

    /** View → a picture's normalised coordinates, from where three view corners land: (0,0), (w,0), (0,h). */
    fun affine(p00: P2, pW0: P2, p0H: P2, w: Int, h: Int): FloatArray =
        floatArrayOf((pW0.x - p00.x) / w, (p0H.x - p00.x) / h, p00.x, (pW0.y - p00.y) / w, (p0H.y - p00.y) / h, p00.y)
    fun apply(t: FloatArray, p: P2) = P2(t[0] * p.x + t[1] * p.y + t[2], t[3] * p.x + t[4] * p.y + t[5])

    /** Mask pixels → view pixels, when the mask was cut from a copy of the view [scale] times smaller. */
    fun toView(p: P2, scale: Float) = P2((p.x + 0.5f) * scale, (p.y + 0.5f) * scale)

    /** Where a ray from [origin] along [dir] meets the plane through [onPlane] facing [normal]; null when parallel or behind. */
    fun rayPlane(origin: V3, dir: V3, onPlane: V3, normal: V3): V3? {
        val d = dir dot normal
        if (abs(d) < 1e-6f) return null
        val t = ((onPlane - origin) dot normal) / d
        if (t <= 0f) return null
        return origin + dir * t
    }

    /**
     * The ray through a screen point, from the camera's view and projection matrices (column-major, as OpenGL and
     * ARCore give them). Returns the point on the near plane and the unit direction into the scene.
     */
    fun screenRay(x: Float, y: Float, viewW: Int, viewH: Int, view: FloatArray, proj: FloatArray): Pair<V3, V3>? {
        val vp = mul(proj, view)
        val inv = invert(vp) ?: return null
        val nx = 2f * x / viewW - 1f
        val ny = 1f - 2f * y / viewH
        val near = unproject(inv, nx, ny, -1f) ?: return null
        val far = unproject(inv, nx, ny, 1f) ?: return null
        val d = far - near
        val len = d.length()
        if (len < 1e-9f) return null
        return near to d * (1f / len)
    }

    private fun unproject(inv: FloatArray, x: Float, y: Float, z: Float): V3? {
        val rx = inv[0] * x + inv[4] * y + inv[8] * z + inv[12]
        val ry = inv[1] * x + inv[5] * y + inv[9] * z + inv[13]
        val rz = inv[2] * x + inv[6] * y + inv[10] * z + inv[14]
        val rw = inv[3] * x + inv[7] * y + inv[11] * z + inv[15]
        if (abs(rw) < 1e-12f) return null
        return V3(rx / rw, ry / rw, rz / rw)
    }

    /** a × b for column-major 4x4 matrices. */
    fun mul(a: FloatArray, b: FloatArray): FloatArray {
        val r = FloatArray(16)
        for (c in 0 until 4) for (row in 0 until 4) {
            var s = 0f
            for (k in 0 until 4) s += a[k * 4 + row] * b[c * 4 + k]
            r[c * 4 + row] = s
        }
        return r
    }

    /** The inverse of a 4x4 matrix (either layout; the inverse keeps it), or null when it has none. */
    fun invert(m: FloatArray): FloatArray? {
        val a = DoubleArray(16) { m[it].toDouble() }
        val inv = DoubleArray(16)
        inv[0] = a[5] * a[10] * a[15] - a[5] * a[11] * a[14] - a[9] * a[6] * a[15] + a[9] * a[7] * a[14] + a[13] * a[6] * a[11] - a[13] * a[7] * a[10]
        inv[4] = -a[4] * a[10] * a[15] + a[4] * a[11] * a[14] + a[8] * a[6] * a[15] - a[8] * a[7] * a[14] - a[12] * a[6] * a[11] + a[12] * a[7] * a[10]
        inv[8] = a[4] * a[9] * a[15] - a[4] * a[11] * a[13] - a[8] * a[5] * a[15] + a[8] * a[7] * a[13] + a[12] * a[5] * a[11] - a[12] * a[7] * a[9]
        inv[12] = -a[4] * a[9] * a[14] + a[4] * a[10] * a[13] + a[8] * a[5] * a[14] - a[8] * a[6] * a[13] - a[12] * a[5] * a[10] + a[12] * a[6] * a[9]
        inv[1] = -a[1] * a[10] * a[15] + a[1] * a[11] * a[14] + a[9] * a[2] * a[15] - a[9] * a[3] * a[14] - a[13] * a[2] * a[11] + a[13] * a[3] * a[10]
        inv[5] = a[0] * a[10] * a[15] - a[0] * a[11] * a[14] - a[8] * a[2] * a[15] + a[8] * a[3] * a[14] + a[12] * a[2] * a[11] - a[12] * a[3] * a[10]
        inv[9] = -a[0] * a[9] * a[15] + a[0] * a[11] * a[13] + a[8] * a[1] * a[15] - a[8] * a[3] * a[13] - a[12] * a[1] * a[11] + a[12] * a[3] * a[9]
        inv[13] = a[0] * a[9] * a[14] - a[0] * a[10] * a[13] - a[8] * a[1] * a[14] + a[8] * a[2] * a[13] + a[12] * a[1] * a[10] - a[12] * a[2] * a[9]
        inv[2] = a[1] * a[6] * a[15] - a[1] * a[7] * a[14] - a[5] * a[2] * a[15] + a[5] * a[3] * a[14] + a[13] * a[2] * a[7] - a[13] * a[3] * a[6]
        inv[6] = -a[0] * a[6] * a[15] + a[0] * a[7] * a[14] + a[4] * a[2] * a[15] - a[4] * a[3] * a[14] - a[12] * a[2] * a[7] + a[12] * a[3] * a[6]
        inv[10] = a[0] * a[5] * a[15] - a[0] * a[7] * a[13] - a[4] * a[1] * a[15] + a[4] * a[3] * a[13] + a[12] * a[1] * a[7] - a[12] * a[3] * a[5]
        inv[14] = -a[0] * a[5] * a[14] + a[0] * a[6] * a[13] + a[4] * a[1] * a[14] - a[4] * a[2] * a[13] - a[12] * a[1] * a[6] + a[12] * a[2] * a[5]
        inv[3] = -a[1] * a[6] * a[11] + a[1] * a[7] * a[10] + a[5] * a[2] * a[11] - a[5] * a[3] * a[10] - a[9] * a[2] * a[7] + a[9] * a[3] * a[6]
        inv[7] = a[0] * a[6] * a[11] - a[0] * a[7] * a[10] - a[4] * a[2] * a[11] + a[4] * a[3] * a[10] + a[8] * a[2] * a[7] - a[8] * a[3] * a[6]
        inv[11] = -a[0] * a[5] * a[11] + a[0] * a[7] * a[9] + a[4] * a[1] * a[11] - a[4] * a[3] * a[9] - a[8] * a[1] * a[7] + a[8] * a[3] * a[5]
        inv[15] = a[0] * a[5] * a[10] - a[0] * a[6] * a[9] - a[4] * a[1] * a[10] + a[4] * a[2] * a[9] + a[8] * a[1] * a[6] - a[8] * a[2] * a[5]
        val det = a[0] * inv[0] + a[1] * inv[4] + a[2] * inv[8] + a[3] * inv[12]
        if (abs(det) < 1e-18) return null
        return FloatArray(16) { (inv[it] / det).toFloat() }
    }

    /** How far in front of the camera a world point is (along the view direction), from the view matrix. */
    fun depth(view: FloatArray, p: V3): Float = -(view[2] * p.x + view[6] * p.y + view[10] * p.z + view[14])

    /** The camera's position and the unit direction it looks, in world space, from the view matrix. */
    fun camera(view: FloatArray): Pair<V3, V3>? {
        val inv = invert(view) ?: return null
        val f = V3(-inv[8], -inv[9], -inv[10])
        val len = f.length()
        if (len < 1e-9f) return null
        return V3(inv[12], inv[13], inv[14]) to f * (1f / len)
    }

    fun median(v: List<Float>): Float? {
        if (v.isEmpty()) return null
        val s = v.sorted()
        return if (s.size % 2 == 1) s[s.size / 2] else (s[s.size / 2 - 1] + s[s.size / 2]) / 2f
    }

    /**
     * The object's distance from the camera, from depth readings taken inside it (between its ends, away from the
     * tips, where a hit can slip past the edge onto the wall behind). The median, so a few strays don't move it;
     * null with fewer than [min] readings. [steady] says whether the readings agree (the middle half within 15%).
     */
    data class Depth(val meters: Float, val steady: Boolean)
    fun objectDepth(readings: List<Float>, min: Int = 3): Depth? {
        val r = readings.filter { it > 0.08f && it < 4f }   // hand-held measuring; past this ARCore's scale has gone wrong (seen at 7 to 50 m)
        if (r.size < min) return null
        val m = median(r) ?: return null
        val s = r.sorted()
        val q1 = s[s.size / 4]; val q3 = s[(s.size * 3) / 4]
        return Depth(m, (q3 - q1) / m <= 0.15f)
    }

    /**
     * Whether the ends' own 3D hits can be trusted: each lies within 25% of the object's depth. When an end slips onto
     * the wall or floor behind (a can held up in the air), it fails this and the ends go on the facing plane instead.
     */
    fun endsAgree(depthA: Float, depthB: Float, objectDepth: Float): Boolean =
        abs(depthA - objectDepth) <= 0.25f * objectDepth && abs(depthB - objectDepth) <= 0.25f * objectDepth

    /**
     * How sure the reading is, from how each end was found: both on a found surface or the depth map → Good;
     * either from the surface stretched out past what's been seen, or a lone feature point → Rough.
     */
    enum class Hit { Surface, Depth, Point, Extended }

    fun sure(a: Hit, b: Hit): Boolean = a != Hit.Extended && b != Hit.Extended && a != Hit.Point && b != Hit.Point
}

/** The on-screen ruler's math (Ruler.kt). */
object RulerMath {
    const val PREFS = "jarvis.ruler"
    const val CAL_KEY = "scale"

    /**
     * Pixels per inch along the screen's height. ydpi is the panel's real density; a few phones report a rounded or
     * wrong one, so when it's more than 25% off the density bucket, the bucket is used. Then his card-check [scale].
     */
    fun ppi(ydpi: Float, densityDpi: Float, scale: Float): Float {
        val base = if (ydpi > 0f && densityDpi > 0f && kotlin.math.abs(ydpi - densityDpi) / densityDpi <= 0.25f) ydpi else densityDpi.coerceAtLeast(1f)
        return base * scale
    }

    fun toMeters(px: Float, ppi: Float): Float = px / ppi * 0.0254f

    /** One nudge of the card check: 0.25% a step, kept within ±15%. */
    fun nudge(scale: Float, up: Boolean): Float = (scale * if (up) 1.0025f else 1f / 1.0025f).coerceIn(0.85f, 1.15f)
}
