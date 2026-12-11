package ai.jarvis.phone

import ai.jarvis.phone.MeasureActivity.Stage as S
import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Matrix
import android.opengl.GLES11Ext
import android.opengl.GLES20
import android.opengl.GLSurfaceView
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import com.google.ar.core.ArCoreApk
import com.google.ar.core.Camera
import com.google.ar.core.Config
import com.google.ar.core.Coordinates2d
import com.google.ar.core.DepthPoint
import com.google.ar.core.Frame
import com.google.ar.core.Plane
import com.google.ar.core.Point
import com.google.ar.core.Session
import com.google.ar.core.TrackingFailureReason
import com.google.ar.core.TrackingState
import com.google.ar.core.exceptions.CameraNotAvailableException
import com.google.ar.core.exceptions.UnavailableDeviceNotCompatibleException
import com.google.ar.core.exceptions.UnavailableUserDeclinedInstallationException
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.segmentation.subject.SubjectSegmentation
import com.google.mlkit.vision.segmentation.subject.SubjectSegmenterOptions
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer
import javax.microedition.khronos.egl.EGLConfig
import javax.microedition.khronos.opengles.GL10
import kotlin.math.hypot

/**
 * Measure (owner's ask, 2026-12-11): point at something, press the shutter, and Jarvis gives its length end to end.
 *
 * Everything stays on the phone (owner's rule: "Keep it all local"). ARCore tracks the phone in 3D on the device; Cloud
 * Anchors, Geospatial and every other cloud mode stay off. The shutter freezes the frame; ML Kit's subject cut-out, run on
 * the phone, finds the object and MeasureMath.ends picks its two tips. Each tip is found in 3D by an ARCore hit test (a
 * found surface, then the depth map, then a feature point, then the nearest surface stretched out), and the length is the
 * straight line between them. Drag either end, or tap where an end should be, to fix it. Nothing goes to the PC.
 */
class MeasureActivity : ComponentActivity() {
    enum class Stage { Starting, NoAr, Live, Finding, Result }

    internal val state by lazy { Jarvis.state(applicationContext) }

    var stage by mutableStateOf(Stage.Starting); private set
    var problem by mutableStateOf<String?>(null); private set
    /** What to do right now while live: move slowly, more light, and so on. Null: a surface is found. */
    var coach by mutableStateOf<String?>("Move the phone slowly side to side."); private set
    var a by mutableStateOf<P2?>(null); private set
    var b by mutableStateOf<P2?>(null); private set
    var meters by mutableStateOf<Float?>(null); private set
    var sure by mutableStateOf(true); private set
    var from by mutableStateOf<Float?>(null); private set
    /** Card mode: the length comes from a card's long edge ([c1]–[c2], 85.6 mm) held beside the object. No depth needed. */
    var card by mutableStateOf(false); private set
    var c1 by mutableStateOf<P2?>(null); private set
    var c2 by mutableStateOf<P2?>(null); private set

    private var session: Session? = null
    private var installAsked = false
    /** Whether this phone gives ARCore's depth map; without it, held objects can't be judged, only ones on a surface. */
    private var depthOn = false
    private var gl: GLSurfaceView? = null
    internal val renderer = MeasureRenderer(this)

    private val askCamera = registerForActivityResult(ActivityResultContracts.RequestPermission()) { ok ->
        if (!ok) { stage = Stage.NoAr; problem = "Measuring needs the camera. You can allow it in the app's settings." }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        setContent { JarvisTheme(state) { MeasureScreen(this) } }
        if (!hasCamera()) askCamera.launch(Manifest.permission.CAMERA)
    }

    private fun hasCamera() = ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED

    override fun onResume() {
        super.onResume()
        if (!hasCamera() || stage == Stage.NoAr) return
        if (session == null) {
            try {
                // ARCore lives in "Google Play Services for AR"; if it's missing, Android asks him before anything installs
                if (ArCoreApk.getInstance().requestInstall(this, !installAsked) == ArCoreApk.InstallStatus.INSTALL_REQUESTED) { installAsked = true; return }
                session = Session(this).also { configure(it) }
            } catch (e: UnavailableUserDeclinedInstallationException) {
                return noAr("Measuring needs Google Play Services for AR. It runs on the phone; nothing is uploaded.")
            } catch (e: UnavailableDeviceNotCompatibleException) {
                return noAr("This phone doesn't support ARCore, so it can't measure in 3D.")
            } catch (e: Exception) {
                return noAr("ARCore couldn't start: ${e.message ?: e.javaClass.simpleName}")
            }
        }
        try { session?.resume() } catch (e: CameraNotAvailableException) { session = null; return noAr("The camera is busy in another app. Close it and try again.") }
        renderer.session = session
        if (stage == Stage.Starting) stage = Stage.Live
        if (stage != Stage.Live) retake()   // a frozen frame doesn't survive the camera closing
        gl?.onResume()
    }

    override fun onPause() {
        super.onPause()
        gl?.onPause()
        session?.pause()
    }

    override fun onDestroy() {
        renderer.session = null
        session?.close(); session = null
        super.onDestroy()
    }

    private fun noAr(why: String) { stage = Stage.NoAr; problem = why }

    /** Local-only: plane finding and depth on; cloud anchors, geospatial and the rest stay at their default, off. */
    private fun configure(s: Session) {
        val c = Config(s)
        c.planeFindingMode = Config.PlaneFindingMode.HORIZONTAL_AND_VERTICAL
        depthOn = s.isDepthModeSupported(Config.DepthMode.AUTOMATIC)
        c.depthMode = if (depthOn) Config.DepthMode.AUTOMATIC else Config.DepthMode.DISABLED
        renderer.depthOn = depthOn
        c.focusMode = Config.FocusMode.AUTO
        c.cloudAnchorMode = Config.CloudAnchorMode.DISABLED
        c.geospatialMode = Config.GeospatialMode.DISABLED
        s.configure(c)
    }

    internal fun attach(view: GLSurfaceView?) {
        gl = view
        if (view != null && session != null) view.onResume()
    }

    // ---- from the GL thread ----

    internal fun onTracking(words: String?) = runOnUiThread { coach = words }

    internal fun onSnapped(small: Bitmap, scale: Float) = runOnUiThread { findEnds(small, scale) }

    // ---- his actions ----

    fun close() = finish()

    /** The shutter: freeze this frame and find the object in it. */
    fun shoot() {
        if (stage != Stage.Live) return
        problem = null; a = null; b = null; meters = null
        stage = Stage.Finding
        Feel.cue(Cue.Send)
        renderer.snap = true
    }

    /** Back to the moving view. */
    fun retake() {
        a = null; b = null; meters = null; problem = null; c1 = null; c2 = null
        renderer.frozen = false
        stage = if (stage == Stage.NoAr) Stage.NoAr else Stage.Live
    }

    /** Clear both ends so the next two taps set them. */
    fun tapEnds() {
        a = null; b = null; meters = null
        problem = "Tap one end of the object, then the other."
    }

    /** Card mode on: a second line to drag onto the card's long edge; off: back to depth. */
    fun toggleCard(viewW: Float, viewH: Float) {
        card = !card
        if (card && (c1 == null || c2 == null)) { c1 = P2(viewW * 0.3f, viewH * 0.78f); c2 = P2(viewW * 0.7f, viewH * 0.78f) }
        remeasure()
    }

    /** A tap on the frozen frame: sets an end that's missing, or moves the nearer end there. */
    fun tapAt(p: P2) {
        if (stage != Stage.Result) return
        val ea = a; val eb = b
        if (card && ea != null && eb != null) { val k = nearest(p, Float.MAX_VALUE); if (k != 0) { drag(k, p); remeasure() }; return }
        when {
            ea == null -> { a = p; problem = "Now tap the other end." }
            eb == null -> { b = p; remeasure() }
            hypot(p.x - ea.x, p.y - ea.y) <= hypot(p.x - eb.x, p.y - eb.y) -> { a = p; remeasure() }
            else -> { b = p; remeasure() }
        }
    }

    /** Dragging an end: which one is grabbed (the nearer, within reach), then where it goes. */
    fun grab(p: P2, reach: Float): Int = nearest(p, reach)
    fun drag(which: Int, p: P2) { when (which) { 1 -> a = p; 2 -> b = p; 3 -> c1 = p; 4 -> c2 = p } }

    /** Which handle is nearest [p] within [reach]: 1, 2 the object's ends; 3, 4 the card's (card mode); 0 none. */
    private fun nearest(p: P2, reach: Float): Int {
        val hs = listOf(a, b, if (card) c1 else null, if (card) c2 else null)
        var best = 0; var bd = reach
        for ((i, h) in hs.withIndex()) if (h != null) { val d = hypot(p.x - h.x, p.y - h.y); if (d <= bd) { bd = d; best = i + 1 } }
        return best
    }

    private fun findEnds(small: Bitmap, scale: Float) {
        val seg = SubjectSegmentation.getClient(SubjectSegmenterOptions.Builder().enableForegroundConfidenceMask().build())
        seg.process(InputImage.fromBitmap(small, 0))
            .addOnSuccessListener { r ->
                val mask: FloatBuffer? = r.foregroundConfidenceMask
                val ends = mask?.let { buf ->
                    buf.rewind()
                    val arr = FloatArray(buf.remaining()).also { buf.get(it) }
                    MeasureMath.ends(arr, small.width, small.height)
                }
                if (stage != Stage.Finding) return@addOnSuccessListener
                stage = Stage.Result
                if (ends == null || !MeasureMath.plausible(ends.first, ends.second, small.width, small.height)) {
                    problem = "I couldn't pick out the object on its own. Tap one end of it, then the other."; return@addOnSuccessListener
                }
                a = MeasureMath.toView(ends.first, scale); b = MeasureMath.toView(ends.second, scale)
                remeasure()
            }
            .addOnFailureListener {
                // the cut-out model comes with Google Play services and may still be downloading on a first run
                if (stage != Stage.Finding) return@addOnFailureListener
                stage = Stage.Result
                problem = "Tap one end of the object, then the other."
            }
            .addOnCompleteListener { seg.close(); small.recycle() }
    }

    /** Finds both ends in 3D on the frozen frame and shows the straight-line length between them. */
    fun remeasure() {
        val ea = a ?: return; val eb = b ?: return
        if (card) {
            val k1 = c1; val k2 = c2
            val m = if (k1 != null && k2 != null) MeasureMath.byCard(ea, eb, k1, k2) else null
            meters = m; sure = true; from = null
            problem = if (m == null) "Drag the white line onto the card's long edge." else null
            if (m != null) Feel.cue(Cue.Check)
            return
        }
        val view = gl ?: return
        view.queueEvent {
            val r = renderer.measure(ea, eb)
            runOnUiThread {
                if (a != ea || b != eb || card) return@runOnUiThread   // moved again meanwhile, or card mode took over
                if (r == null) {
                    meters = null
                    problem = if (depthOn) "I couldn't judge how far away it is. Tap Use a card and hold a card beside it, or retake after moving the phone side to side for 2 to 3 seconds."
                        else "This phone can't judge depth on something held up. Set it on a table or the floor, then retake."
                    return@runOnUiThread
                }
                meters = r.meters
                sure = r.sure
                from = r.from
                problem = null
                Feel.cue(Cue.Check)
            }
        }
    }

    companion object {
        fun open(ctx: Context) = ctx.startActivity(Intent(ctx, MeasureActivity::class.java))
    }
}

/**
 * Draws the camera picture ARCore gives (a full-screen quad over its external texture), keeps the last frame for hit
 * tests, and reads the shown picture back once for the shutter. All on the GL thread.
 */
internal class MeasureRenderer(private val host: MeasureActivity) : GLSurfaceView.Renderer {
    @Volatile var session: Session? = null
    @Volatile var snap = false
    @Volatile var frozen = false
    /** With the depth map, held objects can be measured: no need to wait for a found surface. */
    @Volatile var depthOn = false

    private var tex = 0
    private var prog = 0
    private var texSet = false
    private var w = 0
    private var h = 0
    private var frame: Frame? = null
    /** A copy of ARCore's depth map (millimetres, rows of [w]). ARCore hands the map out only briefly per frame. */
    private class DepthCopy(val w: Int, val h: Int, val mm: ShortArray)
    private var depthLive: DepthCopy? = null
    // fixed at the shutter, so every re-measure of the frozen frame reads the same numbers
    private var depthShot: DepthCopy? = null
    private var toPicture: FloatArray? = null
    private val shotView = FloatArray(16)
    private val shotProj = FloatArray(16)
    private var shotTracking = false
    private var depthTick = 0
    private var tick = 0
    private var lastWords: String? = "start"
    private val quad: FloatBuffer = direct(floatArrayOf(-1f, -1f, 1f, -1f, -1f, 1f, 1f, 1f))
    private val uv: FloatBuffer = direct(FloatArray(8))

    override fun onSurfaceCreated(unused: GL10?, config: EGLConfig?) {
        GLES20.glClearColor(0f, 0f, 0f, 1f)
        val t = IntArray(1); GLES20.glGenTextures(1, t, 0); tex = t[0]
        GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, tex)
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_WRAP_S, GLES20.GL_CLAMP_TO_EDGE)
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_WRAP_T, GLES20.GL_CLAMP_TO_EDGE)
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_LINEAR)
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_MAG_FILTER, GLES20.GL_LINEAR)
        prog = program(VS, FS)
        texSet = false
        frame = null
    }

    override fun onSurfaceChanged(unused: GL10?, width: Int, height: Int) {
        w = width; h = height
        GLES20.glViewport(0, 0, width, height)
        session?.setDisplayGeometry(host.display?.rotation ?: 0, width, height)
    }

    override fun onDrawFrame(unused: GL10?) {
        GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT)
        val s = session ?: return
        if (!texSet) { s.setCameraTextureName(tex); s.setDisplayGeometry(host.display?.rotation ?: 0, w, h); texSet = true }
        val f = if (frozen && frame != null) frame!! else try { s.update().also { frame = it } } catch (e: Exception) { return }
        if (f.hasDisplayGeometryChanged() || !frozen) f.transformCoordinates2d(Coordinates2d.OPENGL_NORMALIZED_DEVICE_COORDINATES, quad, Coordinates2d.TEXTURE_NORMALIZED, uv)
        if (f.timestamp == 0L) return
        draw()
        if (!frozen) {
            coach(s, f.camera)
            if (depthOn && depthTick++ % 4 == 0) copyDepth(f)?.let { depthLive = it }
        }
        if (snap) { snap = false; frozen = true; keepShot(f); readBack() }
    }

    /** At the shutter: the depth map (this frame's, else the last live one), the camera, and view → picture mapping. */
    private fun keepShot(f: Frame) {
        depthShot = copyDepth(f) ?: depthLive
        val cam = f.camera
        shotTracking = cam.trackingState == TrackingState.TRACKING
        cam.getViewMatrix(shotView, 0); cam.getProjectionMatrix(shotProj, 0, 0.05f, 100f)
        toPicture = try {
            val v = floatArrayOf(0f, 0f, w.toFloat(), 0f, 0f, h.toFloat())
            val n = FloatArray(6)
            f.transformCoordinates2d(Coordinates2d.VIEW, v, Coordinates2d.IMAGE_NORMALIZED, n)
            MeasureMath.affine(P2(n[0], n[1]), P2(n[2], n[3]), P2(n[4], n[5]), w, h)
        } catch (e: Exception) { null }
    }

    private fun copyDepth(f: Frame): DepthCopy? {
        val img = try { f.acquireDepthImage16Bits() } catch (e: Exception) { return null }
        try {
            val plane = img.planes[0]
            val buf = plane.buffer.order(ByteOrder.LITTLE_ENDIAN)
            val dw = img.width; val dh = img.height
            val out = ShortArray(dw * dh)
            for (y in 0 until dh) for (x in 0 until dw) out[y * dw + x] = buf.getShort(y * plane.rowStride + x * plane.pixelStride)
            return DepthCopy(dw, dh, out)
        } catch (e: Exception) {
            return null
        } finally {
            img.close()
        }
    }

    private fun draw() {
        GLES20.glDisable(GLES20.GL_DEPTH_TEST)
        GLES20.glUseProgram(prog)
        GLES20.glActiveTexture(GLES20.GL_TEXTURE0)
        GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, tex)
        val pos = GLES20.glGetAttribLocation(prog, "a_Pos"); val tc = GLES20.glGetAttribLocation(prog, "a_Tex")
        quad.position(0); uv.position(0)
        GLES20.glVertexAttribPointer(pos, 2, GLES20.GL_FLOAT, false, 0, quad)
        GLES20.glVertexAttribPointer(tc, 2, GLES20.GL_FLOAT, false, 0, uv)
        GLES20.glEnableVertexAttribArray(pos); GLES20.glEnableVertexAttribArray(tc)
        GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4)
        GLES20.glDisableVertexAttribArray(pos); GLES20.glDisableVertexAttribArray(tc)
    }

    /** About four times a second: what he should do to get a good reading. */
    private fun coach(s: Session, cam: Camera) {
        if (tick++ % 15 != 0) return
        val words = if (cam.trackingState != TrackingState.TRACKING) when (cam.trackingFailureReason) {
            TrackingFailureReason.INSUFFICIENT_LIGHT -> "Too dark. Turn on a light."
            TrackingFailureReason.EXCESSIVE_MOTION -> "Slow down a little."
            TrackingFailureReason.INSUFFICIENT_FEATURES -> "Point at something with more texture, like the table edge."
            TrackingFailureReason.CAMERA_UNAVAILABLE -> "The camera is busy."
            else -> "Move the phone slowly side to side."
        } else if (!depthOn && s.getAllTrackables(Plane::class.java).none { it.trackingState == TrackingState.TRACKING && it.subsumedBy == null }) "Keep moving slowly. Looking for the surface…"
        else null
        if (words != lastWords) { lastWords = words; host.onTracking(words) }
    }

    /** The frame as shown, cut to a third of the screen's size for the object cut-out. */
    private fun readBack() {
        if (w <= 0 || h <= 0) return
        val buf = ByteBuffer.allocateDirect(w * h * 4).order(ByteOrder.nativeOrder())
        GLES20.glReadPixels(0, 0, w, h, GLES20.GL_RGBA, GLES20.GL_UNSIGNED_BYTE, buf)
        val full = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        buf.rewind(); full.copyPixelsFromBuffer(buf)
        val k = 1f / 3f
        val small = Bitmap.createBitmap(full, 0, 0, w, h, Matrix().apply { postScale(k, -k) }, true)   // GL rows run bottom up
        full.recycle()
        host.onSnapped(small, w.toFloat() / small.width)
    }

    /**
     * Where a screen point is in 3D on the frozen frame, and how it was found. Prefers a found surface under the point,
     * then the depth map, then a feature point with a known facing, then the largest found surface stretched out.
     */
    /** [from]: how far the object was from the camera, in metres, when that was read (shown so a bad reading is easy to spot). */
    data class Reading(val meters: Float, val sure: Boolean, val from: Float?)

    /**
     * The straight-line length between two screen points on the frozen frame. First, depth readings inside the object
     * (along the line between the ends, away from the tips) give its distance from the camera. If each end's own hit
     * sits at about that distance, the ends are used as they are (an object lying on a table, seen at a slant).
     * Otherwise an end slipped past the object onto whatever is behind it (a can held up in front of a wall), so both
     * ends go on the plane facing the camera at the object's distance.
     */
    fun measure(a: P2, b: P2): Reading? {
        if (frame == null || !shotTracking) return null
        val view = shotView; val proj = shotProj
        val inside = (0 until 11).map { i -> val t = 0.1f + 0.8f * i / 10f; P2(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t) }
        // the depth map first (a reading for nearly every pixel, held objects too); hit tests where it has none
        val readings = ArrayList<Float>()
        val mapped = depthMap(inside)
        for ((i, p) in inside.withIndex()) {
            val d = mapped.getOrNull(i)
            if (d != null && d > 0f) { readings += d; continue }
            val hit = locate(p, inside = true) ?: continue
            readings += MeasureMath.depth(view, hit.first)
        }
        val obj = MeasureMath.objectDepth(readings)
        val ha = locate(a); val hb = locate(b)
        // numbers only (no image), for tuning over adb logcat -s JarvisMeasure
        android.util.Log.i("JarvisMeasure", "view ${w}x$h ends (${a.x.toInt()},${a.y.toInt()})-(${b.x.toInt()},${b.y.toInt()}) px=${hypot(b.x - a.x, b.y - a.y).toInt()} " +
            "map=${mapped.count { it > 0f }}/${mapped.size} depth=${depthShot?.let { "${it.w}x${it.h}" }} readings=$readings obj=$obj " +
            "endA=${ha?.second}@${ha?.let { MeasureMath.depth(view, it.first) }} endB=${hb?.second}@${hb?.let { MeasureMath.depth(view, it.first) }}")
        if (ha != null && hb != null && (obj == null || MeasureMath.endsAgree(MeasureMath.depth(view, ha.first), MeasureMath.depth(view, hb.first), obj.meters)))
            return Reading(MeasureMath.distance(ha.first, hb.first), MeasureMath.sure(ha.second, hb.second), obj?.meters ?: MeasureMath.depth(view, ha.first))
        if (obj == null) return null
        val (pos, fwd) = MeasureMath.camera(view) ?: return null
        val onPlane = pos + fwd * obj.meters
        val ra = MeasureMath.screenRay(a.x, a.y, w, h, view, proj) ?: return null
        val rb = MeasureMath.screenRay(b.x, b.y, w, h, view, proj) ?: return null
        val pa = MeasureMath.rayPlane(ra.first, ra.second, onPlane, fwd) ?: return null
        val pb = MeasureMath.rayPlane(rb.first, rb.second, onPlane, fwd) ?: return null
        return Reading(MeasureMath.distance(pa, pb), obj.steady && readings.size >= 5, obj.meters)
    }

    /**
     * ARCore's depth map at each screen point, in metres along the view (0 where it has no reading). Empty when the
     * phone has no depth or this frame has none yet. The map is the device's own, computed on the phone.
     */
    private fun depthMap(pts: List<P2>): FloatArray {
        val d = depthShot ?: return FloatArray(0)
        val t = toPicture ?: return FloatArray(0)
        return FloatArray(pts.size) { i ->
            val n = MeasureMath.apply(t, pts[i])
            val cx = (n.x * d.w).toInt(); val cy = (n.y * d.h).toInt()
            // the middle reading of a 5x5 patch, so one bad pixel doesn't decide it
            val near = ArrayList<Float>(25)
            for (dy in -2..2) for (dx in -2..2) {
                val x = cx + dx; val y = cy + dy
                if (x !in 0 until d.w || y !in 0 until d.h) continue
                val mm = d.mm[y * d.w + x].toInt() and 0xFFFF
                if (mm > 0) near += mm / 1000f
            }
            MeasureMath.median(near) ?: 0f
        }
    }

    /** [inside]: a reading on the object itself, so any feature point counts and the surface is never stretched out. */
    fun locate(p: P2, inside: Boolean = false): Pair<V3, MeasureMath.Hit>? {
        val f = frame ?: return null
        if (!shotTracking) return null
        val hits = try { f.hitTest(p.x, p.y) } catch (e: Exception) { emptyList() }
        for (hit in hits) {
            val t = hit.trackable
            val pose = hit.hitPose
            if (t is Plane && t.trackingState == TrackingState.TRACKING && t.isPoseInPolygon(pose)) return V3(pose.tx(), pose.ty(), pose.tz()) to MeasureMath.Hit.Surface
            if (t is DepthPoint && t.trackingState == TrackingState.TRACKING) return V3(pose.tx(), pose.ty(), pose.tz()) to MeasureMath.Hit.Depth
        }
        for (hit in hits) {
            val t = hit.trackable
            if (t is Point && (inside || t.orientationMode == Point.OrientationMode.ESTIMATED_SURFACE_NORMAL)) { val pose = hit.hitPose; return V3(pose.tx(), pose.ty(), pose.tz()) to MeasureMath.Hit.Point }
        }
        if (inside) return null
        val s = session ?: return null
        val plane = s.getAllTrackables(Plane::class.java)
            .filter { it.trackingState == TrackingState.TRACKING && it.subsumedBy == null }
            .maxByOrNull { it.extentX * it.extentZ } ?: return null
        val (o, d) = MeasureMath.screenRay(p.x, p.y, w, h, shotView, shotProj) ?: return null
        val c = plane.centerPose
        val n = c.yAxis
        val on = MeasureMath.rayPlane(o, d, V3(c.tx(), c.ty(), c.tz()), V3(n[0], n[1], n[2])) ?: return null
        return on to MeasureMath.Hit.Extended
    }

    private fun program(vs: String, fs: String): Int {
        fun shader(type: Int, src: String) = GLES20.glCreateShader(type).also { GLES20.glShaderSource(it, src); GLES20.glCompileShader(it) }
        return GLES20.glCreateProgram().also {
            GLES20.glAttachShader(it, shader(GLES20.GL_VERTEX_SHADER, vs))
            GLES20.glAttachShader(it, shader(GLES20.GL_FRAGMENT_SHADER, fs))
            GLES20.glLinkProgram(it)
        }
    }

    private companion object {
        fun direct(v: FloatArray): FloatBuffer = ByteBuffer.allocateDirect(v.size * 4).order(ByteOrder.nativeOrder()).asFloatBuffer().apply { put(v); position(0) }
        const val VS = "attribute vec4 a_Pos;\nattribute vec2 a_Tex;\nvarying vec2 v_Tex;\nvoid main() { gl_Position = a_Pos; v_Tex = a_Tex; }"
        const val FS = "#extension GL_OES_EGL_image_external : require\nprecision mediump float;\nvarying vec2 v_Tex;\nuniform samplerExternalOES u_Tex;\nvoid main() { gl_FragColor = texture2D(u_Tex, v_Tex); }"
    }
}

@Composable
private fun MeasureScreen(m: MeasureActivity) {
    val p = LocalPalette.current
    Box(Modifier.fillMaxSize().background(Color.Black)) {
        if (m.stage != S.NoAr) AndroidView(factory = { c ->
            GLSurfaceView(c).apply {
                preserveEGLContextOnPause = true
                setEGLContextClientVersion(2)
                setEGLConfigChooser(8, 8, 8, 8, 16, 0)
                setRenderer(m.renderer)
                renderMode = GLSurfaceView.RENDERMODE_CONTINUOUSLY
                m.attach(this)
            }
        }, modifier = Modifier.fillMaxSize(), onRelease = { m.attach(null) })

        if (m.stage == S.Result) Ends(m)

        // top: close and the name
        Row(Modifier.fillMaxWidth().statusBarsPadding().padding(horizontal = 12.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.tap(scale = 0.88f, onClick = m::close).size(48.dp).clip(CircleShape).background(Color.Black.copy(alpha = 0.45f))
                .semantics { contentDescription = "Close Measure" }, contentAlignment = Alignment.Center) { Glyph(G.X, Color.White, 16.dp) }
            Spacer(Modifier.width(12.dp))
            Text("MEASURE", style = monoStyle(12f, Color.White.copy(alpha = 0.85f), track = 0.24f))
        }

        // bottom: what to do or the result, then the buttons
        Column(Modifier.align(Alignment.BottomCenter).fillMaxWidth()
            .background(Brush.verticalGradient(0f to Color.Transparent, 0.35f to Color.Black.copy(alpha = 0.55f), 1f to Color.Black.copy(alpha = 0.8f)))
            .navigationBarsPadding().padding(top = 40.dp, bottom = 16.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp)) {
            val meters = m.meters
            val (label, body) = when {
                m.problem != null -> "MEASURE" to m.problem!!
                m.stage == S.Starting -> "MEASURE" to "Starting the camera…"
                m.stage == S.Live -> "MEASURE" to (m.coach ?: "Ready. Fit the whole object in view and press the button.")
                m.stage == S.Finding -> "FINDING THE ENDS" to "One moment…"
                meters != null -> (if (m.sure) "LENGTH" else "LENGTH · ROUGH") to MeasureMath.words(meters)
                else -> "MEASURE" to "Measuring…"
            }
            val spoken = if (meters != null && m.problem == null) "Length ${MeasureMath.spoken(meters)}" + if (m.sure) "" else ", rough" else body
            Column(Modifier.padding(horizontal = 14.dp).fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(p.s2.copy(alpha = 0.92f))
                .border(1.dp, p.line2, RoundedCornerShape(18.dp)).semantics { liveRegion = LiveRegionMode.Polite; contentDescription = spoken }
                .padding(horizontal = 16.dp, vertical = 12.dp)) {
                Text(label, style = monoStyle(10.5f, p.accent, track = 0.18f), maxLines = 1)
                val big = meters != null && m.problem == null && m.stage == S.Result
                Text(body, Modifier.padding(top = 4.dp), style = TextStyle(fontSize = if (big) 26.sp else 15.5.sp, lineHeight = if (big) 32.sp else 22.sp,
                    color = p.ink, fontWeight = if (big) FontWeight.SemiBold else FontWeight.Normal))
                if (big && !m.sure && !m.card) Text("The depth readings were uneven, so this may be off by a few cm. Hold still and move the phone a little longer before the shot.",
                    Modifier.padding(top = 4.dp), style = TextStyle(fontSize = 13.sp, lineHeight = 18.sp, color = p.mut))
                val away = m.from
                if (big && away != null && !m.card) Text("Measured from ${MeasureMath.words(away).substringAfter("· ")} away.", Modifier.padding(top = 4.dp), style = TextStyle(fontSize = 13.sp, color = p.mut))
                if (m.stage == S.Result && m.card) Text("Hold a bank or ID card flat beside the object, then drag the white line onto its long edge.", Modifier.padding(top = 4.dp), style = TextStyle(fontSize = 13.sp, lineHeight = 18.sp, color = p.mut))
                else if (m.stage == S.Result && m.problem == null) Text("Drag an end, or tap where it should be. For close-up things, Use a card is the most accurate.", Modifier.padding(top = 4.dp), style = TextStyle(fontSize = 13.sp, color = p.mut))
            }
            when (m.stage) {
                S.Live, S.Finding, S.Starting -> Shutter(m)
                S.Result -> {
                    val cfg = androidx.compose.ui.platform.LocalConfiguration.current
                    val dens = androidx.compose.ui.platform.LocalDensity.current
                    val vw = with(dens) { cfg.screenWidthDp.dp.toPx() }; val vh = with(dens) { cfg.screenHeightDp.dp.toPx() }
                    Row(Modifier.padding(horizontal = 14.dp).fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Pill("Retake", Modifier.weight(1f), m::retake)
                        Pill("Tap ends", Modifier.weight(1f), m::tapEnds)
                        Pill(if (m.card) "No card" else "Use a card", Modifier.weight(1f)) { m.toggleCard(vw, vh) }
                    }
                }
                S.NoAr -> Pill("Close", Modifier.padding(horizontal = 14.dp).fillMaxWidth(), m::close)
            }
        }
    }
}

@Composable
private fun Shutter(m: MeasureActivity) {
    val p = LocalPalette.current
    val ready = m.stage == S.Live
    Box(Modifier.tap(enabled = ready, scale = 0.9f, onClick = m::shoot).size(76.dp).graphicsLayer { alpha = if (ready) 1f else 0.5f }
        .clip(CircleShape).background(p.s2.copy(alpha = 0.9f)).border(3.dp, p.accent, CircleShape)
        .semantics { contentDescription = "Measure what's in view" }, contentAlignment = Alignment.Center) {
        Glyph(G.Ruler, p.accent, 30.dp, stroke = 2f)
    }
}

@Composable
private fun Pill(text: String, modifier: Modifier, onClick: () -> Unit) {
    val p = LocalPalette.current
    Box(modifier.tap(scale = 0.95f, onClick = onClick).height(48.dp).clip(RoundedCornerShape(14.dp)).background(p.s2.copy(alpha = 0.92f))
        .border(1.dp, p.line2, RoundedCornerShape(14.dp)), contentAlignment = Alignment.Center) {
        Text(text, style = TextStyle(fontSize = 15.sp, color = p.ink))
    }
}

/** The two ends as handles, the line between, and the length on it. Drag a handle; tap to set or move an end. */
@Composable
private fun Ends(m: MeasureActivity) {
    val p = LocalPalette.current
    val tm = rememberTextMeasurer()
    var held by remember { mutableStateOf(0) }
    Canvas(Modifier.fillMaxSize()
        .pointerInput(Unit) { detectTapGestures { o -> m.tapAt(P2(o.x, o.y)) } }
        .pointerInput(Unit) {
            detectDragGestures(
                onDragStart = { o -> held = m.grab(P2(o.x, o.y), 48.dp.toPx()) },
                onDrag = { change, _ -> if (held != 0) { change.consume(); m.drag(held, P2(change.position.x, change.position.y)) } },
                onDragEnd = { if (held != 0) m.remeasure(); held = 0 },
                onDragCancel = { held = 0 })
        }
        .semantics { contentDescription = "The object's two ends. Drag an end, or tap where it should be." }) {
        val a = m.a; val b = m.b
        val ring = 14.dp.toPx()
        if (a != null && b != null) {
            drawLine(Color.Black.copy(alpha = 0.5f), Offset(a.x, a.y), Offset(b.x, b.y), strokeWidth = 5.dp.toPx())
            drawLine(p.accent, Offset(a.x, a.y), Offset(b.x, b.y), strokeWidth = 2.5.dp.toPx())
        }
        for ((i, e) in listOf(a, b).withIndex()) if (e != null) {
            val c = Offset(e.x, e.y)
            drawCircle(p.accent.copy(alpha = if (held == i + 1) 0.35f else 0.2f), radius = ring + 10.dp.toPx(), center = c)
            drawCircle(Color.White, radius = ring, center = c, style = Stroke(2.dp.toPx()))
            drawCircle(p.accent, radius = 4.dp.toPx(), center = c)
        }
        val k1 = m.c1; val k2 = m.c2
        if (m.card && k1 != null && k2 != null) {
            drawLine(Color.Black.copy(alpha = 0.5f), Offset(k1.x, k1.y), Offset(k2.x, k2.y), strokeWidth = 5.dp.toPx())
            drawLine(Color.White, Offset(k1.x, k1.y), Offset(k2.x, k2.y), strokeWidth = 2.5.dp.toPx())
            for ((i, e) in listOf(k1, k2).withIndex()) {
                val c = Offset(e.x, e.y)
                drawCircle(Color.White.copy(alpha = if (held == i + 3) 0.35f else 0.18f), radius = ring + 10.dp.toPx(), center = c)
                drawCircle(Color.White, radius = ring, center = c, style = Stroke(2.dp.toPx()))
            }
            val t = tm.measure("card 3.37 in", TextStyle(fontSize = 13.sp, color = Color.White), maxLines = 1)
            drawText(t, topLeft = Offset((k1.x + k2.x) / 2f - t.size.width / 2f, minOf(k1.y, k2.y) - ring - t.size.height - 6.dp.toPx()))
        }
        val meters = m.meters
        if (a != null && b != null && meters != null) {
            val t = tm.measure(MeasureMath.words(meters), TextStyle(fontSize = 15.sp, color = p.ink, fontWeight = FontWeight.SemiBold), maxLines = 1)
            val padH = 12.dp.toPx(); val padV = 7.dp.toPx()
            val w = t.size.width + 2 * padH; val h = t.size.height + 2 * padV
            val mid = Offset((a.x + b.x) / 2f, (a.y + b.y) / 2f)
            val left = (mid.x - w / 2).coerceIn(8.dp.toPx(), maxOf(8.dp.toPx(), size.width - w - 8.dp.toPx()))
            val top = (mid.y - h - 18.dp.toPx()).coerceAtLeast(80.dp.toPx())
            drawRoundRect(p.s1.copy(alpha = 0.92f), Offset(left, top), Size(w, h), CornerRadius(h / 2))
            drawRoundRect(p.accent.copy(alpha = 0.8f), Offset(left, top), Size(w, h), CornerRadius(h / 2), style = Stroke(1.dp.toPx()))
            drawText(t, topLeft = Offset(left + padH, top + padV))
        }
    }
}
