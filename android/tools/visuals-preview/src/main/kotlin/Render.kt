import ai.jarvis.phone.*
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.ImageComposeScene
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.jetbrains.skia.EncodedImageFormat
import java.io.File
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.foundation.layout.Arrangement

fun shot(dir: File, name: String, w: Int, h: Int, d: Float, times: List<Float>, content: @Composable () -> Unit) {
    val scene = ImageComposeScene(w, h, Density(d), content = content)
    times.forEachIndexed { i, t ->
        val img = scene.render((t * 1e9).toLong())
        val f = if (times.size == 1) File(dir, "$name.png") else File(dir, "$name-%03d.png".format(i))
        f.writeBytes(img.encodeToData(EncodedImageFormat.PNG)!!.bytes)
    }
    scene.close()
}

@Composable
fun MockPanel() {
    Column(Modifier.fillMaxWidth().padding(16.dp).background(Color(0xCC0F1824), RoundedCornerShape(20.dp)).border(1.dp, Color(0x1A96D2FF), RoundedCornerShape(20.dp)).padding(18.dp)) {
        Text("WX-01  Weather", color = Color(0xFF93A6BB), fontSize = 11.sp)
        Text("72°", color = Color(0xFFE8F3FF), fontSize = 54.sp)
        Text("Text on top stays readable", color = Color(0xFF93A6BB), fontSize = 14.sp)
    }
}

fun main(args: Array<String>) {
    val out = File(args[0]).apply { mkdirs() }
    val which = args.getOrNull(1) ?: "all"
    val frames = (0 until 48).map { 0.001f + it / 16f }   // 3 s at 16 fps
    if (which == "all" || which == "icons") {
        val skies = Sky.values().toList()
        shot(out, "icons", 1100, 400, 2f, if (which == "icons") listOf(0.01f, 0.3f) else frames) {
            Column(Modifier.fillMaxSize().background(Color(0xFF0A1119)).padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                for (day in listOf(true, false)) Row(horizontalArrangement = Arrangement.spacedBy(14.dp), verticalAlignment = Alignment.CenterVertically) {
                    skies.forEach { WxIcon(it, day, 52.dp) }
                }
                Row(horizontalArrangement = Arrangement.spacedBy(18.dp), verticalAlignment = Alignment.CenterVertically) {
                    skies.forEach { WxIcon(it, true, 20.dp) }
                }
            }
        }
    }
    if (which == "all" || which == "live") {
        // states toggle at 0.5 s so frames show the motion
        shot(out, "live", 900, 180, 2f, if (which == "live") listOf(0.01f, 0.45f, 0.62f, 0.75f, 1.0f, 2.0f, 2.6f, 3.4f) else frames) {
            val clk = rememberClock(true)
            val on = clk.value in 0.5f..2.3f
            val n = if (clk.value > 0.5f) 3 else 0
            Row(Modifier.fillMaxSize().background(Color(0xFF0A1119)).padding(18.dp), horizontalArrangement = Arrangement.spacedBy(26.dp), verticalAlignment = Alignment.CenterVertically) {
                CheckMorph(on, size = 40.dp)
                LockMorph(on, size = 40.dp)
                BellSwing(n, size = 40.dp)
                RefreshSpin(on, size = 40.dp)
                MicLive(on, 0.7f, size = 40.dp)
                DrawIn("M20 6 9 17l-5-5", size = 40.dp, key = on)
            }
        }
    }
    if (which == "all" || which == "charts") {
        val cpu = listOf(22f, 25f, 31f, 28f, 35f, 52f, 61f, 47f, 38f, 33f, 41f, 37f, 29f, 26f, 30f, 34f)
        val ram = listOf(58f, 58f, 59f, 61f, 61f, 63f, 66f, 66f, 64f, 63f, 63f, 62f, 62f, 61f, 61f, 61f)
        val temps = listOf(72, 71, 69, 66, 63, 61, 60, 59, 58, 58, 59, 62)
        val rain = listOf(0, 0, 5, 10, 30, 55, 70, 65, 40, 20, 5, 0)
        val labs = listOf("Now", "8p", "9p", "10p", "11p", "12a", "1a", "2a", "3a", "4a", "5a", "6a")
        shot(out, "charts", 800, 1000, 2f, if (which == "charts") listOf(0.01f, 0.5f, 2.6f) else frames) {
            Column(Modifier.fillMaxSize().background(Color(0xFF0A1119)).padding(16.dp), verticalArrangement = Arrangement.spacedBy(18.dp)) {
                TempRainChart(temps, rain, labs, Modifier.fillMaxWidth().height(150.dp))
                LineChart(listOf(ChartSeries("CPU", cpu, Color(0xFF4FE0FF), fill = true), ChartSeries("RAM", ram, RamSeries)), Modifier.fillMaxWidth().height(120.dp), format = { "${it.toInt()}%" }, min = 0f, max = 100f)
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceEvenly) {
                    ArcGauge(0.34f, "34%", "CPU", size = 100.dp)
                    ArcGauge(0.61f, "61%", "RAM", size = 100.dp, color = RamSeries)
                    ArcGauge(0.91f, "88°", "GPU °C", size = 100.dp, hot = true)
                }
                for ((lo, hi) in listOf(58 to 74, 55 to 66, 50 to 67)) DayRange(lo, hi, 48, 76, Modifier.fillMaxWidth().height(14.dp), now = if (lo == 58) 72 else null)
            }
        }
        // a tap on the 7th hour (temps) and the 6th sample (cpu): the readouts hold after a tap
        val scene = ImageComposeScene(800, 700, Density(2f)) {
            Column(Modifier.fillMaxSize().background(Color(0xFF0A1119)).padding(16.dp), verticalArrangement = Arrangement.spacedBy(18.dp)) {
                TempRainChart(temps, rain, labs, Modifier.fillMaxWidth().height(150.dp), animate = false)
                LineChart(listOf(ChartSeries("CPU", cpu, Color(0xFF4FE0FF), fill = true), ChartSeries("RAM", ram, RamSeries)), Modifier.fillMaxWidth().height(120.dp), format = { "${it.toInt()}%" }, min = 0f, max = 100f, animate = false)
            }
        }
        scene.render(1_000_000L)
        for ((x, y) in listOf(32f + 736f * 6.5f / 12f to 150f, 32f + 736f * 6f / 15f to 450f)) {
            scene.sendPointerEvent(androidx.compose.ui.input.pointer.PointerEventType.Press, androidx.compose.ui.geometry.Offset(x, y))
            scene.sendPointerEvent(androidx.compose.ui.input.pointer.PointerEventType.Release, androidx.compose.ui.geometry.Offset(x, y))
        }
        File(out, "charts-scrub.png").writeBytes(scene.render(2_000_000_000L).encodeToData(EncodedImageFormat.PNG)!!.bytes)
        scene.close()
    }

    if (which == "radar") renderRadar(out)
    if (which == "stormicon") shot(out, "stormicon", 760, 300, 2f, (0 until 112).map { 0.001f + it * 0.05f }) {
        Row(Modifier.fillMaxSize().background(Color(0xFF0A1119)).padding(20.dp), horizontalArrangement = Arrangement.spacedBy(24.dp), verticalAlignment = Alignment.CenterVertically) {
            WxIcon(Sky.Storm, true, 110.dp); WxIcon(Sky.Storm, false, 56.dp); WxIcon(Sky.Storm, true, 28.dp); WxIcon(Sky.Storm, true, 18.dp)
        }
    }
    if (which == "storm") shot(out, "storm", 360, 640, 1.5f, (0 until 180).map { 0.001f + it * 0.05f }) {
        Box(Modifier.fillMaxSize().background(Color(0xFF05080D))) { WeatherAmbient(Sky.Storm, false, Modifier.fillMaxSize()); Column(Modifier.align(Alignment.BottomCenter)) { MockPanel() } }
    }
    if (which == "all" || which == "ambient") for ((s, day) in listOf(Sky.Clear to true, Sky.Clear to false, Sky.PartCloud to true, Sky.Cloudy to true, Sky.Fog to true, Sky.Drizzle to false, Sky.Rain to true, Sky.Storm to false, Sky.Snow to true)) {
        val name = "amb-${s.name.lowercase()}-${if (day) "day" else "night"}"
        val times = if (which == "ambient") listOf(0.001f, 1.5f, 3.2f, 5.0f, 6.0f) else frames
        shot(out, name, 360, 640, 1.5f, times) {
            Box(Modifier.fillMaxSize().background(Color(0xFF05080D))) {
                WeatherAmbient(s, day, Modifier.fillMaxSize())
                Column(Modifier.align(androidx.compose.ui.Alignment.BottomCenter)) { MockPanel() }
            }
        }
    }
}
