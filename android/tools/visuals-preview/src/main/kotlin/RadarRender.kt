import ai.jarvis.phone.*
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.toComposeImageBitmap
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.jetbrains.skia.Bitmap
import org.jetbrains.skia.ColorAlphaType
import org.jetbrains.skia.ImageInfo
import java.io.File
import kotlin.math.*

// The radar card with made-up tiles: a dark road grid and a line of storms moving east toward home, so the drawing, the storm
// tracks and the frame loop can be checked without the PC. The real tiles come from the PC (POST /api/map, layer radar).

private val HOME = 32.45 to -99.73
private val STORMS = listOf(Triple(32.55, -100.35, 58.0), Triple(32.15, -100.55, 50.0), Triple(32.95, -100.1, 44.0), Triple(31.9, -99.1, 40.0))
private const val KMH = 45.0

private fun latOf(z: Int, y: Double) = Math.toDegrees(atan(sinh(PI * (1 - 2 * y / (1 shl z)))))
private fun lonOf(z: Int, x: Double) = x / (1 shl z) * 360.0 - 180

private fun tile(px: (Double, Double) -> Int): ImageBitmap {
    val b = Bitmap(); b.allocPixels(ImageInfo.makeN32(256, 256, ColorAlphaType.UNPREMUL))
    val bytes = ByteArray(256 * 256 * 4)
    for (j in 0 until 256) for (i in 0 until 256) {
        val c = px(i / 256.0, j / 256.0); val o = (j * 256 + i) * 4
        bytes[o] = (c and 0xFF).toByte(); bytes[o + 1] = (c shr 8 and 0xFF).toByte(); bytes[o + 2] = (c shr 16 and 0xFF).toByte(); bytes[o + 3] = (c ushr 24).toByte()
    }
    b.installPixels(bytes); return b.asComposeImageBitmap()
}
private fun Bitmap.asComposeImageBitmap() = org.jetbrains.skia.Image.makeFromBitmap(this).toComposeImageBitmap()

private val roads = HashMap<String, ImageBitmap>()
fun fakeRoad(z: Int, x: Int, y: Int): ImageBitmap = roads.getOrPut("$z/$x/$y") {
    tile { u, v ->
        val la = latOf(z, y + v); val lo = lonOf(z, x + u)
        val hwy = min(abs(la - 32.45) * 30, abs(lo + 99.73) * 30) < 0.12 || abs((la - 32.45) - (lo + 99.73) * 0.6) * 40 < 0.12
        val grid = (abs(la * 8 - (la * 8).roundToInt()) < 0.015) || (abs(lo * 8 - (lo * 8).roundToInt()) < 0.015)
        val town = hypot(la - 32.45, (lo + 99.73) * 0.85) < 0.08
        when { hwy -> 0xFF3A4A60.toInt(); town -> 0xFF1A2230.toInt(); grid -> 0xFF161D28.toInt(); else -> 0xFF0E131B.toInt() }
    }
}

private fun dbzColor(d: Double): Int {
    val c = when { d < 18 -> return 0; d < 25 -> 0x04E9E7; d < 30 -> 0x019FF4; d < 35 -> 0x02FD02; d < 40 -> 0x01C501; d < 45 -> 0xFDF802; d < 50 -> 0xFD9500; d < 55 -> 0xFD0000; d < 60 -> 0xBC0000; else -> 0xF800FD }
    return (0xFF shl 24) or c
}
private val radars = HashMap<String, ImageBitmap>()
fun fakeRadar(minAgo: Int): (Int, Int, Int) -> ImageBitmap? = { z, x, y ->
    radars.getOrPut("$minAgo/$z/$x/$y") {
        tile { u, v ->
            val la = latOf(z, y + v); val lo = lonOf(z, x + u)
            var d = 0.0
            for ((sla, slo, peak) in STORMS) {
                val dl = KMH * (-minAgo) / 60.0 / (111.32 * cos(Math.toRadians(sla)))
                val dx = (lo - (slo + dl)) * 94; val dy = (la - sla) * 111 * 1.8   // stretched north-south: a line of cells
                val r = hypot(dx, dy)
                d = max(d, peak * exp(-r * r / 520.0) + 8 * sin(lo * 40 + la * 23 + minAgo * 0.1).absoluteValue * exp(-r * r / 3000.0))
            }
            dbzColor(d)
        }
    }
}

@Composable
fun RadarPreviewCard(sec: Float) {
    val times = (0 until 6).map { 50 - it * 10 }   // minutes ago, oldest first
    val (i, f) = RadarMath.play(times.size, sec.toDouble())
    val cells = STORMS.map { (la, lo, pk) -> RadarCell(la, lo, pk.roundToInt(), 90.0, KMH, null) }
    Column(Modifier.fillMaxSize().background(Color(0xFF05080D)).padding(14.dp)) {
        Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(20.dp)).background(Color(0xFF0F1824))) {
            Row(Modifier.fillMaxWidth().padding(16.dp, 14.dp, 16.dp, 10.dp)) {
                Text("RADAR", Modifier.weight(1f), color = Muted, fontSize = 11.sp)
                Text("7:${"%02d".format(50 - times[i])} PM  ·  ${if (times[i] < 2) "now" else "${times[i]} min ago"}", color = if (i == times.lastIndex) Ink else Sun, fontSize = 11.sp, fontFamily = Mono)
            }
            val pulse = (sec / 2.6f) % 1f
            Canvas(Modifier.fillMaxWidth().height(240.dp).clipToBounds()) {
                val v = RadarView(HOME.first, HOME.second, 7.2f, size.width, size.height, density / 1.6f)
                radarScene(v, 7, 7, ::fakeRoad, fakeRadar(times[i]), times.getOrNull(i + 1)?.let { fakeRadar(it) }, f, cells, HOME, pulse, Color(0xFF4FE0FF), tracks = i == times.lastIndex)
            }
            Column(Modifier.padding(16.dp, 12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Canvas(Modifier.fillMaxWidth().height(22.dp)) { radarStrip(times.size, i, f, { true }, Color(0xFF4FE0FF), Faint) }
                Text(RadarMath.headline(cells, HOME) ?: "No storms near you.", color = Sun, fontSize = 14.sp)
                Text("Dashed lines: where each storm is headed in the next hour, a dot every 15 min · NOAA MRMS", color = Faint, fontSize = 10.sp, fontFamily = Mono)
            }
        }
    }
}

fun renderRadar(out: File) {
    val frames = (0 until 70).map { 0.001f + it * 0.05f }
    for ((n, t) in frames.withIndex()) shot(out, "radar-%03d".format(n), 840, 1000, 2f, listOf(t)) {
        RadarPreviewCard(t)
    }
}
