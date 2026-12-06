package ai.jarvis.phone

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.BitmapFactory
import android.graphics.RuntimeShader
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Build
import android.util.LruCache
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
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
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.ShaderBrush
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.asin
import kotlin.math.atan
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.ln
import kotlin.math.log2
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt
import kotlin.math.tan

// The trip globe: Jarvis's planned drive drawn on a lit, spinning Earth that flies down to the route and lands on the road map.
// The world outline is Natural Earth (public domain, assets/world.bin from scripts/make-phone-world.js); the road and traffic
// tiles come from the PC's own TomTom tile cache (/api/map). The phone's location is read on the phone, used on this screen
// only, and never sent anywhere.

/** Opens the globe from anywhere (the trip card, or after Jarvis plans a drive in chat). */
object GlobeNav { var open by mutableStateOf(false) }

// ---------------------------------------------------------------- data
data class GPoint(val lat: Double, val lon: Double)
data class GStop(val name: String, val kinds: List<String>, val lat: Double, val lon: Double, val km: Double?, val at: Long?)
data class GWeather(val lat: Double, val lon: Double, val words: String?, val severe: Boolean)
data class GSpan(val from: Int, val to: Int, val kind: String, val delayMin: Double)
data class GTrip(
    val dest: String, val origin: GPoint?, val originName: String, val destPt: GPoint?, val route: List<GPoint>, val traffic: List<GSpan>,
    val stops: List<GStop>, val weather: List<GWeather>, val km: Double?, val travelMin: Int?, val leaveAt: Long?, val arriveAt: Long?, val advice: String?,
) {
    companion object {
        fun parse(j: JSONObject): GTrip? {
            val p = j.optJSONObject("plan") ?: return null
            val m = p.optJSONObject("map") ?: JSONObject()
            fun pt(o: JSONObject?) = o?.let { if (it.has("lat") && it.has("lon")) GPoint(it.optDouble("lat"), it.optDouble("lon")) else null }
            fun lng(o: JSONObject, k: String) = if (o.has(k) && !o.isNull(k)) o.optLong(k) else null
            val pts = m.optJSONArray("points") ?: JSONArray()
            val route = (0 until pts.length()).mapNotNull { pts.optJSONArray(it)?.let { a -> GPoint(a.optDouble(0), a.optDouble(1)) } }
            val objs = { a: JSONArray? -> if (a == null) emptyList() else (0 until a.length()).mapNotNull { a.optJSONObject(it) } }
            return GTrip(
                dest = p.optString("dest"), origin = pt(m.optJSONObject("origin")), originName = m.optJSONObject("origin")?.optString("name") ?: "Start",
                destPt = pt(m.optJSONObject("dest")), route = route,
                traffic = objs(m.optJSONArray("traffic")).map { GSpan(it.optInt("from"), it.optInt("to"), it.optString("kind"), it.optDouble("delayMin", 0.0)) },
                stops = objs(m.optJSONArray("stops")).map { s -> GStop(s.optString("name"), (s.optJSONArray("kinds") ?: JSONArray()).let { a -> (0 until a.length()).map { a.optString(it) } }, s.optDouble("lat"), s.optDouble("lon"), if (s.isNull("km")) null else s.optDouble("km"), lng(s, "at")) },
                weather = objs(m.optJSONArray("weather")).map { GWeather(it.optDouble("lat"), it.optDouble("lon"), if (it.isNull("words")) null else it.optString("words"), it.optBoolean("severe")) },
                km = if (p.isNull("km")) null else p.optDouble("km"), travelMin = lng(p, "travelMin")?.toInt(), leaveAt = lng(p, "leaveAt"), arriveAt = lng(p, "arriveAt"),
                advice = if (p.isNull("advice")) null else p.optString("advice"),
            )
        }
    }
}

/** Natural Earth, read once: every point as a unit vector (x, y, z), rings and lines by offset. */
class World(val land: Shapes, val lakes: Shapes, val borders: Shapes, val states: Shapes, val cities: List<City>) {
    class Shapes(val xyz: FloatArray, val starts: IntArray)   // starts has one extra entry: the end
    class City(val name: String, val pop: Int, val lat: Double, val lon: Double, val x: Float, val y: Float, val z: Float)
    companion object {
        @Volatile private var cached: World? = null
        suspend fun load(ctx: Context): World = cached ?: withContext(Dispatchers.Default) {
            val b = ByteBuffer.wrap(ctx.assets.open("world.bin").use { it.readBytes() }).order(ByteOrder.LITTLE_ENDIAN)
            b.position(4)
            val shapes = HashMap<Int, Shapes>()
            var cities = emptyList<City>()
            while (b.hasRemaining()) {
                val kind = b.get().toInt() and 0xFF
                val n = b.int
                if (kind == 5) {
                    cities = List(n) {
                        val lon = b.short / 32767.0 * 180; val lat = b.short / 32767.0 * 90; val pop = b.int
                        val len = b.get().toInt() and 0xFF; val nb = ByteArray(len); b.get(nb)
                        val v = unit(lat, lon); City(String(nb), pop, lat, lon, v[0], v[1], v[2])
                    }
                } else {
                    val starts = IntArray(n + 1); val all = ArrayList<Float>(n * 32)
                    for (i in 0 until n) {
                        starts[i] = all.size / 3
                        val m = b.short.toInt() and 0xFFFF
                        repeat(m) { val lon = b.short / 32767.0 * 180; val lat = b.short / 32767.0 * 90; val v = unit(lat, lon); all.add(v[0]); all.add(v[1]); all.add(v[2]) }
                    }
                    starts[n] = all.size / 3
                    shapes[kind] = Shapes(all.toFloatArray(), starts)
                }
            }
            val empty = Shapes(FloatArray(0), IntArray(1))
            World(shapes[1] ?: empty, shapes[2] ?: empty, shapes[3] ?: empty, shapes[4] ?: empty, cities).also { cached = it }
        }
        fun unit(lat: Double, lon: Double): FloatArray {
            val f = Math.toRadians(lat); val l = Math.toRadians(lon)
            return floatArrayOf((cos(f) * cos(l)).toFloat(), (cos(f) * sin(l)).toFloat(), sin(f).toFloat())
        }
    }
}

// ---------------------------------------------------------------- camera
/** One zoom for both views: z is a web-map zoom level. Below GLOBE_Z the globe draws; above MAP_Z the road map; between, both fade. */
private const val GLOBE_Z = 5.2f
private const val MAP_Z = 6.2f
private const val TILE = 256f

private class Cam(val lat: Double, val lon: Double, val z: Float, val w: Float, val h: Float, val k: Float) {
    // the globe radius that matches the map's ground scale at the centre
    val r: Float = (TILE * k * 2f.pow(z) / (2 * PI * cos(Math.toRadians(lat.coerceIn(-80.0, 80.0))))).toFloat()
    private val f0 = Math.toRadians(lat); private val l0 = Math.toRadians(lon)
    val ex = (-sin(l0)).toFloat(); val ey = cos(l0).toFloat()
    val nx = (-sin(f0) * cos(l0)).toFloat(); val ny = (-sin(f0) * sin(l0)).toFloat(); val nz = cos(f0).toFloat()
    val vx = (cos(f0) * cos(l0)).toFloat(); val vy = (cos(f0) * sin(l0)).toFloat(); val vz = sin(f0).toFloat()
    val cx = w / 2; val cy = h / 2
    // web mercator world size in px, and the centre in world px
    val world = TILE * k * 2f.pow(z)
    val mcx = mx(lon); val mcy = my(lat)
    fun mx(lon: Double) = ((lon + 180) / 360 * world).toFloat()
    fun my(lat: Double): Float { val s = sin(Math.toRadians(lat.coerceIn(-85.0, 85.0))); return ((0.5 - ln((1 + s) / (1 - s)) / (4 * PI)) * world).toFloat() }
    fun mapXY(lat: Double, lon: Double): Offset { var dx = mx(lon) - mcx; if (dx > world / 2) dx -= world; if (dx < -world / 2) dx += world; return Offset(cx + dx, cy + (my(lat) - mcy)) }
}

// ---------------------------------------------------------------- the screen
@SuppressLint("MissingPermission")
@Composable
fun TripGlobeScreen(state: AppState, onClose: () -> Unit) {
    val ctx = LocalContext.current
    val p = LocalPalette.current
    val haptic = rememberHaptics()
    val scope = rememberCoroutineScope()
    val k = LocalDensity.current.density / 1.6f   // tiles drawn a little larger than 1:1 on a dense phone screen
    BackHandler { onClose() }

    var world by remember { mutableStateOf<World?>(null) }
    var trip by remember { mutableStateOf<GTrip?>(null) }
    var loaded by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(Unit) { world = World.load(ctx) }
    LaunchedEffect(Unit) {
        runCatching { state.tripData() }.onSuccess { trip = GTrip.parse(it); loaded = true }.onFailure { error = it.message ?: "Could not reach the PC."; loaded = true }
    }

    // camera, animated: the fly-in starts far out over home and settles on the route
    val lat = remember { Animatable(20f) }
    val lon = remember { Animatable(-60f) }
    val zoom = remember { Animatable(0.6f) }
    val draw = remember { Animatable(0f) }      // how much of the route is drawn
    val pins = remember { Animatable(0f) }      // stops popping in, one after another
    var spin by remember { mutableStateOf(true) }
    var follow by remember { mutableStateOf(false) }
    var size by remember { mutableStateOf(IntSize(1, 1)) }
    var frame by remember { mutableLongStateOf(0L) }
    LaunchedEffect(Unit) { while (true) withFrameNanos { frame = it } }
    LaunchedEffect(spin, frame) { if (spin) lon.snapTo(lon.value + 0.08f) }

    fun fitZoom(t: GTrip): Triple<Float, Float, Float>? {
        val pts = t.route.ifEmpty { listOfNotNull(t.origin, t.destPt) }
        if (pts.isEmpty()) return null
        val la = pts.map { it.lat }; val lo = pts.map { it.lon }
        val cLat = ((la.min() + la.max()) / 2).toFloat(); val cLon = ((lo.min() + lo.max()) / 2).toFloat()
        val c0 = Cam(cLat.toDouble(), cLon.toDouble(), 0f, size.width.toFloat(), size.height.toFloat(), k)
        val spanX = max(1f, abs(c0.mx(lo.max()) - c0.mx(lo.min()))); val spanY = max(1f, abs(c0.my(la.min()) - c0.my(la.max())))
        val z = log2(min(size.width * 0.78f / spanX, size.height * 0.52f / spanY)).coerceIn(3f, 15.5f)
        return Triple(cLat, cLon, z)
    }
    suspend fun flyTo(tLat: Float, tLon: Float, tZ: Float, ms: Int = 3600) {
        val ease = CubicBezierEasing(0.45f, 0f, 0.15f, 1f)
        var dl = tLon - lon.value; while (dl > 180) dl -= 360; while (dl < -180) dl += 360
        scope.launch { lat.animateTo(tLat, tween(ms, easing = ease)) }
        scope.launch { lon.animateTo(lon.value + dl, tween(ms, easing = ease)) }
        // zoom lags the turn a little, so the Earth turns first and then dives
        zoom.animateTo(tZ, tween(ms + 300, delayMillis = 250, easing = CubicBezierEasing(0.6f, 0f, 0.2f, 1f)))
    }
    // the sequence: spin, turn to the trip, dive, draw the road, drop the stops
    LaunchedEffect(loaded, size) {
        if (!loaded || size.width <= 1) return@LaunchedEffect
        val t = trip
        kotlinx.coroutines.delay(900)
        spin = false
        val fit = t?.let { fitZoom(it) }
        if (fit == null) { val h = state.home; if (h != null) flyTo(h.first.toFloat(), h.second.toFloat(), 2.2f, 2600); return@LaunchedEffect }
        haptic(TICK)
        flyTo(fit.first, fit.second, fit.third)
        draw.animateTo(1f, tween(1800, easing = CubicBezierEasing(0.3f, 0f, 0.2f, 1f)))
        haptic(CONFIRM)
        pins.animateTo((t.stops.size + 1).toFloat(), tween(220 * (t.stops.size + 1), easing = LinearEasing))
    }

    // live location: on the phone only, while this screen is open and only if allowed
    var me by remember { mutableStateOf<Location?>(null) }
    var allowed by remember { mutableStateOf(ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED) }
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { r -> allowed = r.values.any { it } }
    DisposableEffect(allowed) {
        val lm = ctx.getSystemService(Context.LOCATION_SERVICE) as LocationManager
        val l = LocationListener { me = it }
        if (allowed) {
            runCatching { lm.getLastKnownLocation(LocationManager.GPS_PROVIDER) ?: lm.getLastKnownLocation(LocationManager.NETWORK_PROVIDER) }.getOrNull()?.let { me = it }
            for (prov in listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER)) runCatching { if (lm.isProviderEnabled(prov)) lm.requestLocationUpdates(prov, 1000L, 2f, l, android.os.Looper.getMainLooper()) }
        }
        onDispose { runCatching { lm.removeUpdates(l) } }
    }
    LaunchedEffect(follow, me) { val m = me; if (follow && m != null) { lat.animateTo(m.latitude.toFloat(), tween(600)); lon.animateTo(m.longitude.toFloat(), tween(600)) } }

    val tiles = remember { TileStore(scope, state) }
    val guide = remember(trip, me) { trip?.let { t -> me?.let { Guide.of(t, it) } } }

    Box(Modifier.fillMaxSize().background(Color(0xFF020308))) {
        Canvas(Modifier.fillMaxSize()
            .pointerInput(Unit) { detectTapGestures(onDoubleTap = { scope.launch { spin = false; follow = false; zoom.animateTo((zoom.value + 1.2f).coerceAtMost(17f), tween(450)) } }) }
            .pointerInput(Unit) {
                detectTransformGestures { _, pan, gz, _ ->
                    spin = false; follow = false
                    val cam = Cam(lat.value.toDouble(), lon.value.toDouble(), zoom.value, size.width.toFloat(), size.height.toFloat(), k)
                    scope.launch {
                        zoom.snapTo((zoom.value + log2(gz)).coerceIn(0.4f, 17f))
                        if (zoom.value < MAP_Z) {
                            // the globe turns under the finger
                            lon.snapTo(lon.value - Math.toDegrees((pan.x / cam.r).toDouble()).toFloat() / max(0.25f, cos(Math.toRadians(lat.value.toDouble())).toFloat()))
                            lat.snapTo((lat.value + Math.toDegrees((pan.y / cam.r).toDouble()).toFloat()).coerceIn(-80f, 80f))
                        } else {
                            lon.snapTo(lon.value - pan.x / cam.world * 360f)
                            val y = cam.mcy - pan.y
                            lat.snapTo(Math.toDegrees(atan(kotlin.math.sinh(PI * (1 - 2 * y / cam.world)))).toFloat().coerceIn(-80f, 80f))
                        }
                    }
                }
            }
        ) {
            size = IntSize(this.size.width.toInt(), this.size.height.toInt())
            @Suppress("UNUSED_EXPRESSION") frame
            val cam = Cam(lat.value.toDouble(), lon.value.toDouble(), zoom.value, this.size.width, this.size.height, k)
            val mapA = ((zoom.value - GLOBE_Z) / (MAP_Z - GLOBE_Z)).coerceIn(0f, 1f)
            stars(this, frame)
            if (mapA < 1f) world?.let { globe(this, cam, it, 1f - mapA, p.accent, p.glow2, frame) }
            if (mapA > 0f) roadMap(this, cam, tiles, mapA)
            trip?.let { tripLayer(this, cam, it, draw.value, pins.value, mapA, p.accent, frame) }
            me?.let { meDot(this, cam, it, mapA, frame) }
        }

        // top bar
        Row(Modifier.fillMaxWidth().statusBarsPadding().padding(horizontal = 14.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            RoundButton("✕") { haptic(TICK); onClose() }
            Spacer(Modifier.width(10.dp))
            Column(Modifier.weight(1f)) {
                Label("Trip globe", color = p.accentSoft)
                Text(trip?.dest?.ifEmpty { null } ?: if (!loaded) "Loading…" else "No trip planned", style = MaterialTheme.typography.titleMedium, maxLines = 1)
            }
            RoundButton("⌖", lit = follow) {
                haptic(TAP)
                if (!allowed) ask.launch(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION))
                else { follow = !follow; if (follow) scope.launch { spin = false; zoom.animateTo(max(zoom.value, 13f), tween(900)) } }
            }
            Spacer(Modifier.width(8.dp))
            RoundButton("◎") { haptic(TAP); follow = false; spin = false; trip?.let { t -> fitZoom(t)?.let { f -> scope.launch { flyTo(f.first, f.second, f.third, 1400) } } } }
        }

        // the plan card rises once the road is drawn
        AnimatedVisibility(draw.value > 0.6f || (loaded && trip == null), Modifier.align(Alignment.BottomCenter), enter = fadeIn(tween(400)) + slideInVertically(tween(500)) { it / 3 }, exit = fadeOut()) {
            Column(Modifier.fillMaxWidth().navigationBarsPadding().padding(14.dp).clip(RoundedCornerShape(26.dp)).background(Color(0xE60C0B14))
                .border(0.7.dp, Brush.verticalGradient(listOf(p.accent.copy(alpha = 0.45f), Color.Transparent)), RoundedCornerShape(26.dp)).padding(18.dp)) {
                val t = trip
                if (t == null) {
                    Text(error ?: "No trip planned. Ask Jarvis: \"plan a trip to Dallas Saturday at 9\".", style = MaterialTheme.typography.bodyMedium)
                } else {
                    if (guide != null) GuideBlock(guide, t) else PlanBlock(t)
                }
            }
        }
    }
}

@Composable
private fun RoundButton(text: String, lit: Boolean = false, onClick: () -> Unit) {
    val p = LocalPalette.current
    Box(Modifier.size(44.dp).tap(onClick = onClick).clip(CircleShape).background(if (lit) p.accent.copy(alpha = 0.3f) else Color(0xCC12101A)).border(0.7.dp, if (lit) p.accent else Hairline, CircleShape), contentAlignment = Alignment.Center) {
        Text(text, style = MaterialTheme.typography.titleMedium.copy(color = if (lit) p.accentSoft else Ink))
    }
}

private val HM = java.text.SimpleDateFormat("h:mm a", java.util.Locale.US)
private fun hm(t: Long?) = if (t == null) "—" else HM.format(java.util.Date(t))
private fun dur(m: Int?) = when { m == null -> "—"; m < 60 -> "$m min"; else -> "${m / 60} h ${m % 60} min" }
private fun mi(km: Double?) = if (km == null) "—" else "${(km * 0.621371).roundToInt()} mi"

@Composable
private fun PlanBlock(t: GTrip) {
    Row(Modifier.fillMaxWidth()) {
        Readout("Leave", hm(t.leaveAt), Modifier.weight(1f))
        Readout("Arrive", hm(t.arriveAt), Modifier.weight(1f))
        Readout("Drive", dur(t.travelMin), Modifier.weight(1f))
        Readout("Distance", mi(t.km), Modifier.weight(1f))
    }
    t.leaveAt?.let { at ->
        val left = (at - System.currentTimeMillis()) / 60000
        if (left in 0..1440) { Spacer(Modifier.height(10.dp)); Text(if (left < 60) "Leave in $left min" else "Leave in ${left / 60} h ${left % 60} min", style = MaterialTheme.typography.titleMedium.copy(color = Sun)) }
    }
    t.advice?.let { Spacer(Modifier.height(8.dp)); Text(it, style = MaterialTheme.typography.bodyMedium) }
    if (t.stops.isNotEmpty()) {
        Spacer(Modifier.height(12.dp)); HudLine(); Spacer(Modifier.height(8.dp))
        for (s in t.stops.take(4)) Row(Modifier.fillMaxWidth().padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            Dot(stopColor(s.kinds))
            Spacer(Modifier.width(10.dp))
            Text(s.name, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium, maxLines = 1)
            Text("${mi(s.km)} · ${hm(s.at)}", style = MaterialTheme.typography.labelMedium.copy(fontFamily = Mono))
        }
    }
    val bad = t.weather.filter { it.severe }
    if (bad.isNotEmpty()) { Spacer(Modifier.height(8.dp)); Text("⚠ ${bad.first().words ?: "Severe weather"} on the way", style = MaterialTheme.typography.bodyMedium.copy(color = Warn)) }
}

@Composable
private fun GuideBlock(g: Guide, t: GTrip) {
    val p = LocalPalette.current
    if (g.offRouteKm > 1.0 && g.doneKm < 0.5) { PlanBlock(t); return }   // not on the road yet: the plan, with the leave-by line
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(if (g.offRouteKm > 1.0) "Off the planned route" else "On route", style = MaterialTheme.typography.labelLarge.copy(color = if (g.offRouteKm > 1.0) Warn else Good, fontWeight = FontWeight.SemiBold))
        Spacer(Modifier.weight(1f))
        g.speedMph?.let { Text("$it mph", style = MaterialTheme.typography.labelLarge.copy(fontFamily = Mono)) }
    }
    Spacer(Modifier.height(10.dp))
    Row(Modifier.fillMaxWidth()) {
        Readout("Left", mi(g.leftKm), Modifier.weight(1f))
        Readout("Arrive", hm(g.eta), Modifier.weight(1f))
        Readout("Done", "${(100 * g.doneKm / max(0.1, g.doneKm + g.leftKm)).roundToInt()}%", Modifier.weight(1f))
    }
    Spacer(Modifier.height(10.dp))
    // progress along the whole drive
    Box(Modifier.fillMaxWidth().height(6.dp).clip(CircleShape).background(Hairline)) {
        Box(Modifier.fillMaxWidth((g.doneKm / max(0.1, g.doneKm + g.leftKm)).toFloat().coerceIn(0f, 1f)).height(6.dp).clip(CircleShape).background(Brush.horizontalGradient(listOf(p.accent, p.accentSoft))))
    }
    g.next?.let { s ->
        Spacer(Modifier.height(12.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
            Dot(stopColor(s.kinds), 9.dp); Spacer(Modifier.width(10.dp))
            Column(Modifier.weight(1f)) {
                Text("Next: ${s.name}", style = MaterialTheme.typography.titleSmall, maxLines = 1)
                Text(s.kinds.joinToString(" + "), style = MaterialTheme.typography.labelMedium)
            }
            Text("in ${mi(g.nextKm)}", style = MaterialTheme.typography.titleSmall.copy(fontFamily = Mono, color = p.accentSoft))
        }
    }
}

private fun stopColor(kinds: List<String>): Color = when {
    kinds.any { it.contains("fuel") || it.contains("gas") } -> Sun
    kinds.any { it.contains("food") || it.contains("meal") } -> Color(0xFFFF8FB1)
    kinds.any { it.contains("rest") } -> Color(0xFF7FD4FF)
    else -> Good
}

// ---------------------------------------------------------------- guidance (all on the phone)
class Guide(val doneKm: Double, val leftKm: Double, val offRouteKm: Double, val eta: Long?, val next: GStop?, val nextKm: Double?, val speedMph: Int?) {
    companion object {
        fun of(t: GTrip, me: Location): Guide? {
            if (t.route.size < 2) return null
            val cum = DoubleArray(t.route.size)
            for (i in 1 until t.route.size) cum[i] = cum[i - 1] + km(t.route[i - 1], t.route[i])
            var best = 0; var bestD = Double.MAX_VALUE
            val here = GPoint(me.latitude, me.longitude)
            for (i in t.route.indices) { val d = km(here, t.route[i]); if (d < bestD) { bestD = d; best = i } }
            val total = t.km ?: cum.last()
            val scale = if (cum.last() > 0) total / cum.last() else 1.0
            val done = cum[best] * scale; val left = max(0.0, total - done)
            val minPerKm = (t.travelMin ?: 0).toDouble() / max(1.0, total)
            val eta = if (minPerKm > 0) System.currentTimeMillis() + (left * minPerKm * 60000).toLong() else null
            val next = t.stops.filter { (it.km ?: -1.0) > done }.minByOrNull { it.km ?: Double.MAX_VALUE }
            val speed = if (me.hasSpeed()) (me.speed * 2.23694).roundToInt() else null
            return Guide(done, left, bestD, eta, next, next?.km?.let { it - done }, speed)
        }
        fun km(a: GPoint, b: GPoint): Double {
            val r = 6371.0; val dLat = Math.toRadians(b.lat - a.lat); val dLon = Math.toRadians(b.lon - a.lon)
            val h = sin(dLat / 2).pow(2) + cos(Math.toRadians(a.lat)) * cos(Math.toRadians(b.lat)) * sin(dLon / 2).pow(2)
            return 2 * r * asin(sqrt(h.coerceIn(0.0, 1.0)))
        }
    }
}

// ---------------------------------------------------------------- tiles
private class TileStore(val scope: CoroutineScope, val state: AppState) {
    val cache = LruCache<String, ImageBitmap>(160)
    val inflight = HashSet<String>()
    val missing = HashSet<String>()
    val gate = Semaphore(6)
    @Volatile var pauseUntil = 0L
    var version by mutableIntStateOf(0)
    fun get(layer: String, z: Int, x: Int, y: Int): ImageBitmap? {
        val key = "$layer/$z/$x/$y"
        cache.get(key)?.let { return it }
        if (key in inflight || key in missing || System.currentTimeMillis() < pauseUntil) return null
        inflight.add(key)
        scope.launch {
            val got = gate.withPermit { runCatching { state.mapTile(layer, z, x, y) } }
            // the PC said slow down (429): wait a little and ask again later, never mark the tile as missing
            if ((got.exceptionOrNull() as? ApiError)?.status == 429) { pauseUntil = System.currentTimeMillis() + 10_000; inflight.remove(key); return@launch }
            val bmp = got.getOrNull()?.let { b -> withContext(Dispatchers.Default) { BitmapFactory.decodeByteArray(b, 0, b.size)?.asImageBitmap() } }
            inflight.remove(key)
            if (bmp != null) { cache.put(key, bmp); version++ } else missing.add(key)
        }
        return null
    }
    // a lower zoom's tile stands in while the sharp one loads
    fun fallback(layer: String, z: Int, x: Int, y: Int): Pair<ImageBitmap, IntArray>? {
        var zz = z; var xx = x; var yy = y; var d = 0
        while (zz > 2 && d < 4) { zz--; d++; xx /= 2; yy /= 2; cache.get("$layer/$zz/$xx/$yy")?.let { return it to intArrayOf(d, x - (xx shl d), y - (yy shl d)) } }
        return null
    }
}

private fun roadMap(ds: DrawScope, cam: Cam, tiles: TileStore, alpha: Float) = with(ds) {
    @Suppress("UNUSED_EXPRESSION") tiles.version
    val z = floor(cam.z).toInt().coerceIn(2, 17)
    val n = 1 shl z
    val ts = cam.world / n
    val x0 = floor((cam.mcx - cam.cx) / ts).toInt(); val x1 = floor((cam.mcx + cam.cx) / ts).toInt()
    val y0 = floor((cam.mcy - cam.cy) / ts).toInt().coerceAtLeast(0); val y1 = floor((cam.mcy + cam.cy) / ts).toInt().coerceAtMost(n - 1)
    drawRect(Color(0xFF0B0D14), alpha = alpha)
    for (layer in listOf("road", "flow")) {
        if (layer == "flow" && z < 7) continue
        for (ty in y0..y1) for (tx in x0..x1) {
            val wx = ((tx % n) + n) % n
            val left = cam.cx + (tx * ts - cam.mcx); val top = cam.cy + (ty * ts - cam.mcy)
            val dst = IntOffset(left.roundToInt(), top.roundToInt()); val dsz = IntSize(ts.roundToInt() + 1, ts.roundToInt() + 1)
            val img = tiles.get(layer, z, wx, ty)
            if (img != null) drawImage(img, dstOffset = dst, dstSize = dsz, alpha = alpha * if (layer == "flow") 0.85f else 1f)
            else if (layer == "road") tiles.fallback(layer, z, wx, ty)?.let { (b, sub) ->
                val part = 256 shr sub[0]
                drawImage(b, srcOffset = IntOffset(sub[1] * part, sub[2] * part), srcSize = IntSize(part, part), dstOffset = dst, dstSize = dsz, alpha = alpha)
            }
        }
    }
}

// ---------------------------------------------------------------- drawing: sky, globe, trip, me
private val STARS = run { val r = java.util.Random(7); FloatArray(600) { r.nextFloat() } }
private fun stars(ds: DrawScope, frame: Long) = with(ds) {
    drawRect(Brush.radialGradient(listOf(Color(0xFF0A0F24), Color(0xFF020308)), center = Offset(size.width * 0.3f, size.height * 0.2f), radius = size.maxDimension))
    val t = frame / 1e9f
    for (i in 0 until 200) {
        val x = STARS[i * 3] * size.width; val y = STARS[i * 3 + 1] * size.height; val m = STARS[i * 3 + 2]
        drawCircle(Color.White, radius = 0.6f + m * 1.4f, center = Offset(x, y), alpha = (0.25f + 0.5f * m) * (0.75f + 0.25f * sin(t * (0.6f + m * 2f) + i)))
    }
}

// AGSL: the ocean as a lit sphere with a soft specular glint and a fresnel rim, and the night side with its terminator
private const val OCEAN = """
uniform float2 c; uniform float r; uniform float3 sun; layout(color) uniform half4 deep; layout(color) uniform half4 day; layout(color) uniform half4 rim;
half4 main(float2 p) {
  float2 q = (p - c) / r; float d = dot(q, q);
  if (d > 1.0) return half4(0);
  float3 n = float3(q.x, -q.y, sqrt(1.0 - d));
  float lit = smoothstep(-0.18, 0.25, dot(n, sun));
  float3 h = normalize(sun + float3(0, 0, 1));
  float spec = pow(max(dot(n, h), 0.0), 60.0) * lit;
  float fres = pow(1.0 - n.z, 3.0);
  half3 col = mix(deep.rgb * 0.35, day.rgb, lit) + half3(spec * 0.55) + rim.rgb * fres * (0.35 + 0.65 * lit);
  return half4(col, 1.0);
}"""
private const val NIGHT = """
uniform float2 c; uniform float r; uniform float3 sun;
half4 main(float2 p) {
  float2 q = (p - c) / r; float d = dot(q, q);
  if (d > 1.0) return half4(0);
  float3 n = float3(q.x, -q.y, sqrt(1.0 - d));
  float dark = 1.0 - smoothstep(-0.2, 0.18, dot(n, sun));
  return half4(0.0, 0.01, 0.04, 0.62 * dark);
}"""

private fun sunVector(cam: Cam): FloatArray {
    val now = java.util.Calendar.getInstance(java.util.TimeZone.getTimeZone("UTC"))
    val doy = now.get(java.util.Calendar.DAY_OF_YEAR)
    val hours = now.get(java.util.Calendar.HOUR_OF_DAY) + now.get(java.util.Calendar.MINUTE) / 60.0
    val decl = 23.44 * sin(2 * PI * (doy - 81) / 365.0)
    val v = World.unit(decl, (12 - hours) * 15)
    return floatArrayOf(v[0] * cam.ex + v[1] * cam.ey, v[0] * cam.nx + v[1] * cam.ny + v[2] * cam.nz, v[0] * cam.vx + v[1] * cam.vy + v[2] * cam.vz)
}

private fun shader(src: String): Any? = if (Build.VERSION.SDK_INT >= 33) RuntimeShader(src) else null
private val oceanShader by lazy { shader(OCEAN) }
private val nightShader by lazy { shader(NIGHT) }

private fun globe(ds: DrawScope, cam: Cam, w: World, alpha: Float, accent: Color, glow: Color, frame: Long) = with(ds) {
    val c = Offset(cam.cx, cam.cy); val r = cam.r
    val sun = sunVector(cam)
    // atmosphere
    drawCircle(Brush.radialGradient(0.80f to Color.Transparent, 0.86f to glow.copy(alpha = 0.35f * alpha), 1f to Color.Transparent, center = c, radius = r * 1.18f), r * 1.18f, c)
    // ocean
    val oc = oceanShader
    if (oc != null && Build.VERSION.SDK_INT >= 33) {
        val s = oc as RuntimeShader
        s.setFloatUniform("c", cam.cx, cam.cy); s.setFloatUniform("r", r); s.setFloatUniform("sun", sun[0], sun[1], sun[2])
        s.setColorUniform("deep", Color(0xFF020814).toArgb()); s.setColorUniform("day", Color(0xFF0B2A4A).toArgb()); s.setColorUniform("rim", glow.toArgb())
        drawCircle(ShaderBrush(s), r, c, alpha = alpha)
    } else drawCircle(Brush.radialGradient(listOf(Color(0xFF123A63), Color(0xFF041022)), center = c + Offset(-r * 0.3f, -r * 0.3f), radius = r * 1.4f), r, c, alpha = alpha)
    // graticule
    val grid = Path()
    for (latG in -75..75 step 15) ring(grid, cam, (0..72).map { World.unit(latG.toDouble(), it * 5.0 - 180) })
    for (lonG in -180 until 180 step 15) ring(grid, cam, (0..36).map { World.unit(it * 5.0 - 90, lonG.toDouble()) })
    drawPath(grid, Color.White, alpha = 0.05f * alpha, style = Stroke(0.8f))
    // land, lakes, borders
    val land = shapesPath(w.land, cam, true)
    drawPath(land, Brush.radialGradient(listOf(Color(0xFF1C3A34), Color(0xFF0E1E22)), center = c + Offset(-r * 0.25f, -r * 0.35f), radius = r * 1.5f), alpha = alpha)
    drawPath(land, accent.copy(alpha = 0.75f), alpha = alpha, style = Stroke(1.3f, join = StrokeJoin.Round))
    drawPath(land, accent.copy(alpha = 0.18f), alpha = alpha, style = Stroke(5f, join = StrokeJoin.Round))
    drawPath(shapesPath(w.lakes, cam, true), Color(0xFF0B2A4A), alpha = alpha)
    drawPath(shapesPath(w.borders, cam, false), Color.White, alpha = 0.28f * alpha, style = Stroke(0.9f))
    if (cam.z > 2.6f) drawPath(shapesPath(w.states, cam, false), Color.White, alpha = 0.14f * alpha * ((cam.z - 2.6f) / 0.8f).coerceIn(0f, 1f), style = Stroke(0.7f, pathEffect = PathEffect.dashPathEffect(floatArrayOf(4f, 4f))))
    // night side, then city lights on it
    val nt = nightShader
    if (nt != null && Build.VERSION.SDK_INT >= 33) {
        val s = nt as RuntimeShader
        s.setFloatUniform("c", cam.cx, cam.cy); s.setFloatUniform("r", r); s.setFloatUniform("sun", sun[0], sun[1], sun[2])
        drawCircle(ShaderBrush(s), r, c, alpha = alpha)
    }
    val labels = cam.z > 2.0f
    val minPop = when { cam.z < 2f -> 3_000_000; cam.z < 3f -> 1_000_000; cam.z < 4f -> 400_000; else -> 100_000 }
    val paint = android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG).apply { textSize = 11.sp.toPx(); color = android.graphics.Color.argb((200 * alpha).toInt(), 230, 228, 245) }
    var shown = 0
    for (ct in w.cities) {
        val z = ct.x * cam.vx + ct.y * cam.vy + ct.z * cam.vz
        if (z < 0.05f) continue
        val sx = cam.cx + (ct.x * cam.ex + ct.y * cam.ey) * r; val sy = cam.cy - (ct.x * cam.nx + ct.y * cam.ny + ct.z * cam.nz) * r
        if (sx < 0 || sy < 0 || sx > size.width || sy > size.height) continue
        val night = 1f - ((ct.x * cam.ex + ct.y * cam.ey) * sun[0] + (ct.x * cam.nx + ct.y * cam.ny + ct.z * cam.nz) * sun[1] + z * sun[2] + 0.15f).coerceIn(0f, 0.35f) / 0.35f
        val big = min(1f, ct.pop / 5_000_000f)
        if (night > 0.2f) drawCircle(Color(0xFFFFC879), radius = 1.2f + 3f * big, center = Offset(sx, sy), alpha = alpha * night * (0.5f + 0.5f * big), blendMode = BlendMode.Plus)
        if (labels && ct.pop >= minPop && shown < 40) {
            shown++
            drawCircle(Color.White, 1.8f, Offset(sx, sy), alpha = 0.8f * alpha)
            drawContext.canvas.nativeCanvas.drawText(ct.name, sx + 5f, sy - 4f, paint)
        }
    }
}

/** A ring or line onto the globe: points behind the Earth are pulled to its edge so fills stay closed. */
private fun ring(path: Path, cam: Cam, pts: List<FloatArray>) {
    var first = true; var anyFront = false
    val tmp = ArrayList<Offset>(pts.size)
    for (v in pts) {
        val x = v[0] * cam.ex + v[1] * cam.ey; val y = v[0] * cam.nx + v[1] * cam.ny + v[2] * cam.nz; val z = v[0] * cam.vx + v[1] * cam.vy + v[2] * cam.vz
        if (z >= 0) anyFront = true
        val (px, py) = if (z >= 0) x to y else { val m = hypot(x, y).coerceAtLeast(1e-6f); x / m to y / m }
        tmp.add(Offset(cam.cx + px * cam.r, cam.cy - py * cam.r))
    }
    if (!anyFront) return
    for (o in tmp) { if (first) { path.moveTo(o.x, o.y); first = false } else path.lineTo(o.x, o.y) }
}

private fun shapesPath(s: World.Shapes, cam: Cam, closed: Boolean): Path {
    val path = Path()
    val xyz = s.xyz
    for (i in 0 until s.starts.size - 1) {
        val a = s.starts[i]; val b = s.starts[i + 1]
        var front = false
        var j = a
        // a cheap reject: rings entirely on the far side
        while (j < b) { if (xyz[j * 3] * cam.vx + xyz[j * 3 + 1] * cam.vy + xyz[j * 3 + 2] * cam.vz > -0.02f) { front = true; break }; j += 4 }
        if (!front) continue
        var started = false; var prevBack = false
        for (q in a until b) {
            val vx = xyz[q * 3]; val vy = xyz[q * 3 + 1]; val vz = xyz[q * 3 + 2]
            var x = vx * cam.ex + vy * cam.ey; var y = vx * cam.nx + vy * cam.ny + vz * cam.nz
            val z = vx * cam.vx + vy * cam.vy + vz * cam.vz
            val back = z < 0
            if (back) { if (!closed) { prevBack = true; continue }; val m = hypot(x, y).coerceAtLeast(1e-6f); x /= m; y /= m }
            val sx = cam.cx + x * cam.r; val sy = cam.cy - y * cam.r
            if (!started || (!closed && prevBack)) { path.moveTo(sx, sy); started = true } else path.lineTo(sx, sy)
            prevBack = false
        }
        if (closed && started) path.close()
    }
    return path
}

private fun project(cam: Cam, g: GPoint, mapA: Float): Offset? {
    if (mapA >= 1f) return cam.mapXY(g.lat, g.lon)
    val v = World.unit(g.lat, g.lon)
    val z = v[0] * cam.vx + v[1] * cam.vy + v[2] * cam.vz
    val gl = if (z < 0) null else Offset(cam.cx + (v[0] * cam.ex + v[1] * cam.ey) * cam.r, cam.cy - (v[0] * cam.nx + v[1] * cam.ny + v[2] * cam.nz) * cam.r)
    if (mapA <= 0f) return gl
    val m = cam.mapXY(g.lat, g.lon)
    return if (gl == null) m else Offset(gl.x + (m.x - gl.x) * mapA, gl.y + (m.y - gl.y) * mapA)
}

private fun tripLayer(ds: DrawScope, cam: Cam, t: GTrip, drawn: Float, pins: Float, mapA: Float, accent: Color, frame: Long) = with(ds) {
    val pts = t.route.mapNotNull { project(cam, it, mapA) }
    if (pts.size >= 2 && drawn > 0f) {
        val upto = max(2, (pts.size * drawn).toInt())
        val path = Path().apply { moveTo(pts[0].x, pts[0].y); for (i in 1 until upto) lineTo(pts[i].x, pts[i].y) }
        val wide = if (mapA > 0.5f) 1f else 0.6f
        drawPath(path, accent.copy(alpha = 0.25f), style = Stroke(16f * wide, cap = StrokeCap.Round, join = StrokeJoin.Round))
        drawPath(path, Brush.linearGradient(listOf(accent, Color(0xFF7FE7FF)), start = pts.first(), end = pts[upto - 1]), style = Stroke(6f * wide, cap = StrokeCap.Round, join = StrokeJoin.Round))
        // traffic over the drawn part
        for (s in t.traffic) {
            if (s.from >= upto) continue
            val tp = Path(); var started = false
            for (i in s.from..min(s.to, upto - 1)) { if (i !in pts.indices) continue; if (!started) { tp.moveTo(pts[i].x, pts[i].y); started = true } else tp.lineTo(pts[i].x, pts[i].y) }
            drawPath(tp, if (s.delayMin >= 5 || s.kind.contains("jam")) Warn else Sun, style = Stroke(6f * wide, cap = StrokeCap.Round))
        }
        // a light runs along the finished route
        if (drawn >= 1f) {
            val ph = ((frame / 1e9) % 4.0 / 4.0).toFloat()
            val i = (ph * (pts.size - 1)).toInt().coerceIn(0, pts.size - 1)
            drawCircle(Color.White, 9f, pts[i], alpha = 0.35f, blendMode = BlendMode.Plus); drawCircle(Color.White, 3.5f, pts[i])
        }
        // the head while drawing
        if (drawn < 1f) drawCircle(Color.White, 6f, pts[upto - 1], blendMode = BlendMode.Plus)
    }
    val paint = android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG).apply { textSize = 12.sp.toPx(); color = android.graphics.Color.WHITE; isFakeBoldText = true; setShadowLayer(6f, 0f, 0f, android.graphics.Color.BLACK) }
    fun pin(at: Offset, col: Color, label: String, grow: Float) {
        if (grow <= 0f) return
        val g = grow.coerceIn(0f, 1f)
        drawCircle(col.copy(alpha = 0.3f), 18f * g, at); drawCircle(col, 8f * g, at); drawCircle(Color.White, 3f * g, at)
        if (g > 0.8f) drawContext.canvas.nativeCanvas.drawText(label, at.x + 12f, at.y - 10f, paint)
    }
    t.origin?.let { o -> project(cam, o, mapA)?.let { pin(it, Good, t.originName, if (drawn > 0f) 1f else 0f) } }
    t.stops.forEachIndexed { i, s -> project(cam, GPoint(s.lat, s.lon), mapA)?.let { pin(it, stopColor(s.kinds), s.name, pins - i) } }
    t.destPt?.let { d -> project(cam, d, mapA)?.let { at ->
        val g = (pins - t.stops.size).coerceIn(0f, 1f)
        if (g > 0f) { val pulse = ((frame / 1e9) % 2.0 / 2.0).toFloat(); drawCircle(accent, 14f + 30f * pulse, at, alpha = (1f - pulse) * 0.6f * g) }
        pin(at, accent, t.dest, g)
    } }
    if (mapA > 0.5f) for (w in t.weather) if (w.words != null && (w.severe || cam.z > 8f)) project(cam, GPoint(w.lat, w.lon), mapA)?.let {
        val wp = android.graphics.Paint(paint).apply { textSize = 10.sp.toPx(); color = if (w.severe) Warn.toArgb() else android.graphics.Color.argb(210, 180, 220, 255); isFakeBoldText = false }
        drawContext.canvas.nativeCanvas.drawText(w.words, it.x + 8f, it.y + 16f, wp)
    }
}

private fun meDot(ds: DrawScope, cam: Cam, me: Location, mapA: Float, frame: Long) = with(ds) {
    val at = project(cam, GPoint(me.latitude, me.longitude), mapA) ?: return@with
    val blue = Color(0xFF4DA3FF)
    if (mapA > 0.5f && me.hasAccuracy()) {
        val pxPerM = cam.world / (40075016.0 * cos(Math.toRadians(me.latitude))).toFloat()
        drawCircle(blue.copy(alpha = 0.12f), (me.accuracy * pxPerM).coerceIn(10f, 400f), at)
    }
    val pulse = ((frame / 1e9) % 1.6 / 1.6).toFloat()
    drawCircle(blue, 10f + 26f * pulse, at, alpha = (1f - pulse) * 0.5f)
    if (me.hasBearing() && me.hasSpeed() && me.speed > 1.5f) {
        val a = Math.toRadians(me.bearing.toDouble())
        val tip = Offset(at.x + 24f * sin(a).toFloat(), at.y - 24f * cos(a).toFloat())
        val l = Offset(at.x + 9f * sin(a - 2.4).toFloat(), at.y - 9f * cos(a - 2.4).toFloat()); val rr = Offset(at.x + 9f * sin(a + 2.4).toFloat(), at.y - 9f * cos(a + 2.4).toFloat())
        drawPath(Path().apply { moveTo(tip.x, tip.y); lineTo(l.x, l.y); lineTo(rr.x, rr.y); close() }, blue.copy(alpha = 0.6f))
    }
    drawCircle(Color.White, 10f, at); drawCircle(blue, 7f, at)
}

