package ai.jarvis.phone

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.launch
import kotlin.math.log10
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sqrt

// The studio page (Studio*.kt): over everything, like the recap, from the drawer. Five rooms: Pads (play and sample),
// Steps (the drum pattern), Keys (piano roll for bass and keys), Tracks (record the mic) and Mix (faders, EQ, comp, sends,
// export). The Jarvis line along the bottom takes words or voice ("make a trap beat with chords").

object StudioNav { var open by mutableStateOf(false) }

private val PAD_COLORS = listOf(Color(0xFFFF5468), Color(0xFFFFB347), Color(0xFFFFE066), Color(0xFF3DEBA0), Color(0xFF38D6E8), Color(0xFF7C9CFF), Color(0xFFB98CFF), Color(0xFFFF7AC6))
private val RECORD_RED = Color(0xFFFF3B4E)

@Composable
fun StudioScreen(state: AppState, onClose: () -> Unit) {
    val p = LocalPalette.current
    val ctx = LocalContext.current
    val haptic = rememberHaptics()
    val scope = rememberCoroutineScope()
    LaunchedEffect(Unit) { Studio.ensure(ctx) }
    // the audio thread runs only while this page is showing and the app is in front
    val life = LocalLifecycleOwner.current
    DisposableEffect(life) {
        Studio.startAudio(ctx)
        val obs = LifecycleEventObserver { _, e ->
            when (e) {
                Lifecycle.Event.ON_STOP -> { Studio.stop(); Studio.save(); Studio.stopAudio() }
                Lifecycle.Event.ON_START -> Studio.startAudio(ctx)
                else -> {}
            }
        }
        life.lifecycle.addObserver(obs)
        onDispose { life.lifecycle.removeObserver(obs); Studio.stop(); Studio.save(); Studio.stopAudio() }
    }
    val close = { onClose() }
    BackHandler { close() }

    val tick = Studio.tick
    val song = Studio.song
    var room by rememberSaveable { mutableIntStateOf(0) }
    var projects by remember { mutableStateOf(false) }
    var exporting by remember { mutableStateOf(false) }
    // the playhead and meters, read from the engine every frame
    var frame by remember { mutableLongStateOf(0L) }
    var meterTick by remember { mutableIntStateOf(0) }
    // about 15 times a second, and only while something is sounding, so the page isn't recomposed every frame for nothing
    LaunchedEffect(Unit) {
        var n = 0
        while (true) {
            withFrameNanos { }
            if (++n % 4 != 0) continue
            val e = Studio.engine
            if (Studio.playing) frame = e.pos
            if (Studio.playing || Studio.recording >= 0 || Studio.sampling >= 0 || e.masterPeak > 0.0005f) meterTick++
        }
    }
    val step = if (Studio.playing) (frame / song.stepFrames()).toInt().coerceIn(0, song.loopSteps() - 1) else -1

    val mic = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { ok -> if (!ok) state.toast("The studio needs the microphone to record") }
    val hasMic = { ctx.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED }
    val withMic = { run: () -> Unit -> if (hasMic()) run() else mic.launch(Manifest.permission.RECORD_AUDIO) }
    val record = { t: Int ->
        withMic {
            haptic(TAP)
            if (!Studio.record(ctx, t, StudioStore.nudge(ctx))) state.toast("Couldn't open the microphone")
        }
    }

    Box(Modifier.fillMaxSize().background(p.bg)) {
        Column(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding().imePadding()) {
            // ---------- head ----------
            Row(Modifier.fillMaxWidth().padding(start = 14.dp, end = 14.dp, top = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                IconBtn(G.Back, "Close the studio") { close() }
                Spacer(Modifier.width(12.dp))
                Column(Modifier.weight(1f).tap(kind = TICK) { projects = true }.semantics { contentDescription = "Project ${song.name}. Open projects" }) {
                    Text(song.name, style = TextStyle(fontSize = 20.sp, fontWeight = FontWeight.SemiBold, letterSpacing = (-0.2).sp, color = p.ink), maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text("${song.bpm.roundToInt()} BPM · ${song.keyName()} · ${song.bars} bar${if (song.bars == 1) "" else "s"}", style = monoStyle(11.5f, p.fnt), maxLines = 1)
                }
                IconBtn(G.Up, "Export") { exporting = true }
                Spacer(Modifier.width(8.dp))
                CodeChip("STU")
            }
            Transport(song, step, onRecord = { record(firstEmpty(song)) })
            Seg(listOf("Pads", "Steps", "Keys", "Tracks", "Mix"), room, Modifier.padding(horizontal = 14.dp).padding(top = 8.dp)) { room = it }
            Box(Modifier.weight(1f).fillMaxWidth()) {
                when (room) {
                    0 -> PadsRoom(song, tick, meterTick, withMic, state)
                    1 -> StepsRoom(song, tick, step)
                    2 -> KeysRoom(song, tick, step)
                    3 -> TracksRoom(song, tick, frame, meterTick, record)
                    else -> MixRoom(song, tick, meterTick)
                }
            }
            JarvisLine(state, onAction = { a ->
                when (a) {
                    StudioCommands.Play -> Studio.play(ctx)
                    StudioCommands.Stop -> Studio.stop()
                    is StudioCommands.Record -> record(a.track)
                    StudioCommands.Export -> exporting = true
                }
            })
        }
        if (projects) ProjectsSheet(state, onClose = { projects = false })
        if (exporting) ExportSheet(state, onClose = { exporting = false }, run = { passes, stems ->
            scope.launch {
                val uri = runCatching { Studio.export(ctx, passes, stems) }.getOrNull()
                exporting = false
                if (uri == null) { state.toast("Export didn't finish"); return@launch }
                state.toast("Saved to Music › Jarvis Studio" + if (stems) ", with stems" else "")
                runCatching {
                    ctx.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("audio/wav").putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION), "Share ${song.name}")
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                }
            }
        })
    }
}

private fun firstEmpty(s: Song) = (0 until AUDIO_TRACKS).firstOrNull { !s.hasAudio(it) } ?: 0

// ---------- transport: to the top, play/stop, record, tempo, click ----------
@Composable
private fun Transport(song: Song, step: Int, onRecord: () -> Unit) {
    val p = LocalPalette.current
    val ctx = LocalContext.current
    val haptic = rememberHaptics()
    var tempo by remember { mutableStateOf(false) }
    Row(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        RoundKey(G.Back, "Back to the top", p.s3, p.ink) { haptic(TICK); Studio.toTop() }
        val on = Studio.playing
        RoundKey(if (on) G.X else G.Play, if (on) "Stop" else "Play", p.accent, p.accInk, big = true) { haptic(TAP); if (on) Studio.stop() else Studio.play(ctx) }
        val rec = Studio.recording >= 0
        RoundKey(null, if (rec) "Stop recording" else "Record", if (rec) RECORD_RED else p.s3, if (rec) Color.White else RECORD_RED) { if (rec) { haptic(TAP); Studio.stopRecording() } else onRecord() }
        Spacer(Modifier.width(4.dp))
        Column(Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("${song.bpm.roundToInt()}", Modifier.tap(kind = TICK) { tempo = true }.semantics { contentDescription = "Tempo ${song.bpm.roundToInt()} BPM, change" },
                    style = monoStyle(22f, p.ink, FontWeight.Medium))
                Text(" BPM", style = monoStyle(11f, p.mut))
                Spacer(Modifier.weight(1f))
                Text(when { Studio.counting -> "COUNT-IN"; Studio.recording >= 0 -> "REC ${song.channels[CH_AUDIO + Studio.recording].name.uppercase()}"; step >= 0 -> "${step / STEPS_PER_BAR + 1}.${step % STEPS_PER_BAR / 4 + 1}.${step % 4 + 1}"; else -> "STOPPED" },
                    style = monoStyle(11.5f, if (Studio.recording >= 0) RECORD_RED else p.mut, FontWeight.Medium))
            }
            // four beat lights
            Row(Modifier.padding(top = 4.dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                for (b in 0 until 4) Box(Modifier.weight(1f).height(4.dp).clip(RoundedCornerShape(2.dp)).background(if (step >= 0 && (step % STEPS_PER_BAR) / 4 == b) (if (b == 0) p.accent else p.acc2) else p.line))
            }
        }
        Box(Modifier.tap(kind = TICK) { Studio.edit { metronome = !metronome } }.size(44.dp).clip(RoundedCornerShape(14.dp)).background(if (song.metronome) p.accent.copy(alpha = 0.16f) else p.s2)
            .border(1.dp, if (song.metronome) p.accent.copy(alpha = 0.5f) else p.line, RoundedCornerShape(14.dp))
            .semantics { contentDescription = "Metronome"; role = Role.Switch; stateDescription = if (song.metronome) "On" else "Off" }, contentAlignment = Alignment.Center) {
            Glyph(G.Clock, if (song.metronome) p.accent else p.mut, 18.dp)
        }
    }
    if (tempo) TempoDialog(song) { tempo = false }
}

@Composable
private fun RoundKey(g: G?, label: String, bg: Color, fg: Color, big: Boolean = false, onClick: () -> Unit) {
    val s = if (big) 56.dp else 46.dp
    Box(Modifier.tap(kind = null, scale = 0.9f, onClick = onClick).size(s).clip(CircleShape).background(bg).semantics { contentDescription = label; role = Role.Button }, contentAlignment = Alignment.Center) {
        if (g != null) Glyph(g, fg, if (big) 22.dp else 18.dp, stroke = 2.2f) else Box(Modifier.size(16.dp).clip(CircleShape).background(fg))
    }
}

@Composable
private fun TempoDialog(song: Song, onClose: () -> Unit) {
    val p = LocalPalette.current
    val haptic = rememberHaptics()
    val taps = remember { mutableStateListOf<Long>() }
    AlertDialog(onDismissRequest = onClose, containerColor = p.s3, confirmButton = { TextButton(onClose) { Text("Done", color = p.accent) } },
        title = { Text("Tempo", color = p.ink) },
        text = {
            Column {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Btn("−5", modifier = Modifier.weight(1f)) { Studio.edit { bpm = (bpm - 5).coerceAtLeast(40f) } }
                    Btn("−1", modifier = Modifier.weight(1f)) { Studio.edit { bpm = (bpm - 1).coerceAtLeast(40f) } }
                    Text("${Studio.song.bpm.roundToInt()}", Modifier.width(64.dp), style = monoStyle(24f, p.ink, FontWeight.Medium), textAlign = TextAlign.Center)
                    Btn("+1", modifier = Modifier.weight(1f)) { Studio.edit { bpm = (bpm + 1).coerceAtMost(240f) } }
                    Btn("+5", modifier = Modifier.weight(1f)) { Studio.edit { bpm = (bpm + 5).coerceAtMost(240f) } }
                }
                Spacer(Modifier.height(12.dp))
                Btn("Tap tempo", BtnKind.S, Modifier.fillMaxWidth()) {
                    val now = System.currentTimeMillis()
                    if (taps.isNotEmpty() && now - taps.last() > 2000) taps.clear()
                    taps.add(now); if (taps.size > 6) taps.removeAt(0)
                    if (taps.size >= 3) { val avg = (taps.last() - taps.first()).toFloat() / (taps.size - 1); Studio.edit { bpm = (60_000f / avg).coerceIn(40f, 240f).roundToInt().toFloat() } }
                }
                Spacer(Modifier.height(12.dp))
                Text("Key", style = monoStyle(11f, p.mut))
                Row(Modifier.horizontalScroll(rememberScrollState()).padding(top = 6.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    listOf("C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B").forEachIndexed { i, k ->
                        Pick(k, song.key == i) { Studio.edit { key = i } }
                    }
                }
                Row(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Pick("Minor", song.minor) { Studio.edit { minor = true } }
                    Pick("Major", !song.minor) { Studio.edit { minor = false } }
                }
            }
        })
}

@Composable
private fun Pick(text: String, on: Boolean, onClick: () -> Unit) {
    val p = LocalPalette.current
    val haptic = rememberHaptics()
    Text(text, Modifier.tap(kind = TICK, scale = 0.94f, onClick = onClick).heightIn(min = 36.dp).clip(RoundedCornerShape(10.dp))
        .background(if (on) p.accent.copy(alpha = 0.18f) else p.s2).border(1.dp, if (on) p.accent.copy(alpha = 0.6f) else p.line, RoundedCornerShape(10.dp))
        .padding(horizontal = 12.dp, vertical = 8.dp).semantics { stateDescription = if (on) "Selected" else "" },
        style = TextStyle(fontSize = 13.sp, fontWeight = FontWeight.Medium, color = if (on) p.ink else p.mut))
}

// ---------- Pads ----------
@Composable
private fun PadsRoom(song: Song, tick: Int, meter: Int, withMic: (() -> Unit) -> Unit, state: AppState) {
    val p = LocalPalette.current
    val ctx = LocalContext.current
    val haptic = rememberHaptics()
    var sel by rememberSaveable { mutableIntStateOf(0) }
    var recPads by remember { mutableStateOf(Studio.engine.recordPads) }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 14.dp)) {
        // 2 rows of 4: the kit, playable; a long press picks a pad to edit
        for (row in 0 until 2) Row(Modifier.fillMaxWidth().padding(bottom = 10.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            for (c in 0 until 4) {
                val i = row * 4 + c
                PadKey(i, sel == i, song.padSample[i] != null, Modifier.weight(1f), onHit = { Studio.engine.hit(StudioEngine.PadHit(i, 0.9f)) }, onPick = { haptic(TICK); sel = i })
            }
        }
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text("Record pads into the pattern", style = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.Medium, color = p.ink))
                Text("While it plays, hits land on the nearest 16th", style = TextStyle(fontSize = 12.5.sp, color = p.mut))
            }
            Switch(recPads, "Record pads into the pattern") { recPads = it; Studio.engine.recordPads = it }
        }
        Text("KIT", Modifier.padding(top = 14.dp), style = monoStyle(11f, p.mut, FontWeight.Medium, 0.14f))
        Row(Modifier.horizontalScroll(rememberScrollState()).padding(top = 6.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Kit.entries.forEach { k -> Pick(k.label, song.kit == k) { Studio.edit { kit = k } } }
        }
        Panel("PAD-${sel + 1}", Pad.entries[sel].label, Modifier.padding(top = 14.dp, bottom = 16.dp), status = if (song.padSample[sel] != null) "Your sample" else song.kit.label, statusColor = PAD_COLORS[sel]) {
            Knob("Level", song.padLevel[sel], 0f..1.5f, { "${(it * 100).roundToInt()}%" }) { v -> song.padLevel[sel] = v; Studio.bump() }
            Knob("Tune", song.padTune[sel].toFloat(), -12f..12f, { (if (it > 0) "+" else "") + it.roundToInt() + " st" }, steps = 23) { v -> song.padTune[sel] = v.roundToInt(); Studio.bump() }
            val sampling = Studio.sampling == sel
            Row(Modifier.fillMaxWidth().padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Btn(if (sampling) "Stop" else "Sample with mic", if (sampling) BtnKind.D else BtnKind.S, Modifier.weight(1f), glyph = G.Mic) {
                    if (sampling) Studio.stopSampling() else withMic { if (!Studio.sample(ctx, sel)) state.toast("Couldn't open the microphone") }
                }
                if (song.padSample[sel] != null) Btn("Kit sound", BtnKind.G) {
                    val before = song.padSample[sel]
                    song.padSample[sel] = null; Studio.bump()
                    Undo.offer("${Pad.entries[sel].label} back to the kit") { song.padSample[sel] = before; Studio.bump() }
                }
            }
            if (sampling) { Spacer(Modifier.height(10.dp)); LevelBar(Studio.inLevel, meter) ; Text("Make the sound now. It stops by itself after 2 seconds.", Modifier.padding(top = 6.dp), style = TextStyle(fontSize = 12.5.sp, color = p.mut)) }
        }
    }
}

@Composable
private fun PadKey(i: Int, selected: Boolean, sampled: Boolean, modifier: Modifier, onHit: () -> Unit, onPick: () -> Unit) {
    val p = LocalPalette.current
    val c = PAD_COLORS[i]
    var down by remember { mutableStateOf(false) }
    val shape = RoundedCornerShape(18.dp)
    Box(modifier.aspectRatio(1f).clip(shape).background(c.copy(alpha = if (down) 0.55f else 0.16f)).border(if (selected) 2.dp else 1.dp, c.copy(alpha = if (selected) 0.9f else 0.4f), shape)
        // the hit fires on touch-down, not on release, so pads feel like an instrument
        .pointerInput(i) { detectTapGestures(onPress = { onHit(); down = true; tryAwaitRelease(); down = false }, onLongPress = { onPick() }) }
        .semantics { contentDescription = "${Pad.entries[i].label} pad" + if (sampled) ", your sample" else ""; role = Role.Button },
        contentAlignment = Alignment.BottomStart) {
        Column(Modifier.padding(10.dp)) {
            Text(Pad.entries[i].short, style = monoStyle(12f, if (down) p.bg else p.ink, FontWeight.SemiBold))
            if (sampled) Text("MIC", style = monoStyle(9.5f, c))
        }
    }
}

// ---------- Steps ----------
@Composable
private fun StepsRoom(song: Song, tick: Int, step: Int) {
    val p = LocalPalette.current
    val haptic = rememberHaptics()
    var page by rememberSaveable { mutableIntStateOf(0) }
    if (page >= song.bars) page = 0
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 14.dp)) {
        BarPages(song.bars, page, step) { page = it }
        val cell = 1f / STEPS_PER_BAR
        for (pad in 0 until PADS) Row(Modifier.fillMaxWidth().padding(bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(Pad.entries[pad].short, Modifier.width(44.dp), style = monoStyle(10.5f, PAD_COLORS[pad], FontWeight.Medium))
            Row(Modifier.weight(1f), horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                for (s in 0 until STEPS_PER_BAR) {
                    val at = page * STEPS_PER_BAR + s
                    val v = song.drums[pad][at]
                    val now = step == at
                    val beat = s % 4 == 0
                    Box(Modifier.weight(1f).height(30.dp).clip(RoundedCornerShape(6.dp))
                        .background(when { v > 0f -> PAD_COLORS[pad].copy(alpha = 0.35f + 0.6f * v); now -> p.line2; beat -> p.s3; else -> p.s2 })
                        .border(1.dp, if (now) p.ink.copy(alpha = 0.6f) else Color.Transparent, RoundedCornerShape(6.dp))
                        .pointerInput(pad, at, tick) {
                            detectTapGestures(
                                onTap = { haptic(TICK); Studio.edit { drums[pad][at] = if (drums[pad][at] > 0f) 0f else 0.8f } },
                                // a long press cycles accent → normal → ghost
                                onLongPress = { haptic(TAP); Studio.edit { drums[pad][at] = when { drums[pad][at] >= 0.95f -> 0.45f; drums[pad][at] in 0.01f..0.5f -> 0.8f; else -> 1f } } },
                            )
                        }
                        .semantics { contentDescription = "${Pad.entries[pad].label}, step ${s + 1}"; stateDescription = when { v >= 0.95f -> "Accent"; v > 0.5f -> "On"; v > 0f -> "Ghost"; else -> "Off" }; role = Role.Button })
                }
            }
        }
        if (cell > 0f) Text("Tap a step to turn it on. Hold it for accent, then ghost.", Modifier.padding(top = 4.dp), style = TextStyle(fontSize = 12.5.sp, color = p.fnt))
        Knob("Swing", song.swing * 100f, 50f..75f, { "${it.roundToInt()}%" }) { v -> Studio.edit { swing = v / 100f } }
        Text("LENGTH", Modifier.padding(top = 8.dp), style = monoStyle(11f, p.mut, FontWeight.Medium, 0.14f))
        Row(Modifier.padding(top = 6.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            listOf(1, 2, 4, 8, 16).forEach { b -> Pick("$b bar${if (b == 1) "" else "s"}", song.bars == b) {
                Studio.edit {
                    // growing the loop copies what's there into the new bars, so the beat keeps going
                    if (b > bars) for (r in drums) for (s in bars * STEPS_PER_BAR until b * STEPS_PER_BAR) if (r[s] == 0f) r[s] = r[s % (bars * STEPS_PER_BAR)]
                    bars = b
                }
            } }
        }
        Row(Modifier.fillMaxWidth().padding(top = 12.dp, bottom = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Btn("Humanize", BtnKind.S, Modifier.weight(1f)) {
                val before = song.drums.map { it.copyOf() }
                Studio.edit { StudioWriter.humanize(this, (version % 1000).toInt()) }
                Undo.offer("Humanized the drums") { Studio.edit { before.forEachIndexed { i, r -> r.copyInto(drums[i]) } } }
            }
            Btn("Clear", BtnKind.D, Modifier.weight(1f)) {
                val before = song.drums.map { it.copyOf() }
                Studio.edit { drums.forEach { it.fill(0f) } }
                Undo.offer("Cleared the drums") { Studio.edit { before.forEachIndexed { i, r -> r.copyInto(drums[i]) } } }
            }
        }
    }
}

@Composable
private fun BarPages(bars: Int, page: Int, step: Int, onPick: (Int) -> Unit) {
    if (bars <= 1) return
    Row(Modifier.horizontalScroll(rememberScrollState()).padding(bottom = 10.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        for (b in 0 until bars) Pick("Bar ${b + 1}" + if (step >= 0 && step / STEPS_PER_BAR == b) " ▸" else "", page == b) { onPick(b) }
    }
}

// ---------- Keys: the piano roll ----------
@Composable
private fun KeysRoom(song: Song, tick: Int, step: Int) {
    val p = LocalPalette.current
    val haptic = rememberHaptics()
    var ch by rememberSaveable { mutableIntStateOf(CH_KEYS) }
    var page by rememberSaveable { mutableIntStateOf(0) }
    var len by rememberSaveable { mutableIntStateOf(2) }
    if (page >= song.bars) page = 0
    val lo = if (ch == CH_BASS) 24 else 48
    val hi = lo + 35
    val notes = remember(tick, ch) { song.notes(ch) }
    Column(Modifier.fillMaxSize().padding(horizontal = 14.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Pick("Keys", ch == CH_KEYS) { ch = CH_KEYS }
            Pick("Bass", ch == CH_BASS) { ch = CH_BASS }
            Spacer(Modifier.weight(1f))
            Btn(if (ch == CH_BASS) "Write bass" else "Write chords", BtnKind.S, glyph = G.Spark) {
                val before = song.notes(ch)
                Studio.edit { if (ch == CH_BASS) StudioWriter.bass(this, null) else StudioWriter.chords(this, null) }
                Undo.offer(if (ch == CH_BASS) "Wrote a bassline" else "Wrote chords") { Studio.song.setNotes(ch, before); Studio.bump() }
            }
        }
        Row(Modifier.horizontalScroll(rememberScrollState()).padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Patch.ALL.forEach { pt -> Pick(pt.name, song.patch(ch).name == pt.name) { Studio.edit { if (ch == CH_BASS) bassPatch = pt.name else keysPatch = pt.name } } }
        }
        Row(Modifier.padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Text("NOTE", style = monoStyle(11f, p.mut, FontWeight.Medium, 0.14f))
            listOf(1 to "1/16", 2 to "1/8", 4 to "1/4", 8 to "1/2", 16 to "Bar").forEach { (l, t) -> Pick(t, len == l) { len = l } }
        }
        Spacer(Modifier.height(8.dp))
        BarPages(song.bars, page, step) { page = it }
        val rowH = 22.dp
        Row(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState())) {
            // note names: tap to hear the note
            Column(Modifier.width(40.dp)) {
                for (n in hi downTo lo) {
                    val black = (n % 12) in intArrayOf(1, 3, 6, 8, 10)
                    Box(Modifier.height(rowH).fillMaxWidth().background(if (black) p.s1 else p.s3)
                        .pointerInput(n, ch) { detectTapGestures(onPress = { Studio.engine.hit(StudioEngine.KeyOn(ch, n)); tryAwaitRelease(); Studio.engine.hit(StudioEngine.KeyOff(ch, n)) }) }
                        .semantics { contentDescription = "Play ${noteName(n)}"; role = Role.Button }, contentAlignment = Alignment.CenterStart) {
                        if (n % 12 == 0 || song.inKey(n) && n % 12 == song.key) Text(noteName(n), Modifier.padding(start = 4.dp), style = monoStyle(9.5f, if (n % 12 == song.key) p.accent else p.mut))
                    }
                }
            }
            val accent = p.accent; val grid = p.line; val strong = p.line2; val inKey = p.s2; val outKey = p.bg; val play = p.ink
            Canvas(Modifier.weight(1f).height(rowH * (hi - lo + 1))
                .pointerInput(ch, page, len, tick) {
                    detectTapGestures { o ->
                        val cw = size.width / STEPS_PER_BAR.toFloat(); val rh = size.height / (hi - lo + 1).toFloat()
                        val s = page * STEPS_PER_BAR + (o.x / cw).toInt().coerceIn(0, STEPS_PER_BAR - 1)
                        val n = hi - (o.y / rh).toInt().coerceIn(0, hi - lo)
                        val cur = Studio.song.notes(ch)
                        val hit = cur.firstOrNull { it.pitch == n && s >= it.step && s < it.step + it.len }
                        haptic(TICK)
                        if (hit != null) Studio.song.setNotes(ch, cur - hit)
                        else { Studio.song.setNotes(ch, cur + StudioNote(s, len.coerceAtMost(Studio.song.loopSteps() - s), n)); Studio.engine.hit(StudioEngine.KeyOn(ch, n, 0.7f)); Studio.engine.hit(StudioEngine.KeyOff(ch, n)) }
                        Studio.bump()
                    }
                }
                .semantics { contentDescription = "Piano roll, bar ${page + 1}. Tap a square to add a note, tap a note to remove it. ${notes.count { it.step / STEPS_PER_BAR == page }} notes in this bar." }) {
                val cw = size.width / STEPS_PER_BAR; val rh = size.height / (hi - lo + 1)
                for (n in hi downTo lo) { val y = (hi - n) * rh; drawRect(if (song.inKey(n)) inKey else outKey, Offset(0f, y), Size(size.width, rh)); drawLine(grid, Offset(0f, y), Offset(size.width, y), 1f) }
                for (s in 0..STEPS_PER_BAR) drawLine(if (s % 4 == 0) strong else grid, Offset(s * cw, 0f), Offset(s * cw, size.height), if (s % 4 == 0) 2f else 1f)
                if (step >= 0 && step / STEPS_PER_BAR == page) drawRect(play.copy(alpha = 0.10f), Offset((step % STEPS_PER_BAR) * cw, 0f), Size(cw, size.height))
                for (nt in notes) {
                    if (nt.pitch !in lo..hi) continue
                    val a = nt.step - page * STEPS_PER_BAR; val b = a + nt.len
                    if (b <= 0 || a >= STEPS_PER_BAR) continue
                    val x0 = a.coerceAtLeast(0) * cw; val x1 = b.coerceAtMost(STEPS_PER_BAR) * cw
                    drawRoundRect(accent.copy(alpha = 0.45f + 0.5f * nt.vel), Offset(x0 + 1.5f, (hi - nt.pitch) * rh + 1.5f), Size(x1 - x0 - 3f, rh - 3f), CornerRadius(5f))
                }
            }
        }
    }
}

// ---------- Tracks: recording ----------
@Composable
private fun TracksRoom(song: Song, tick: Int, frame: Long, meter: Int, record: (Int) -> Unit) {
    val p = LocalPalette.current
    val ctx = LocalContext.current
    val haptic = rememberHaptics()
    var nudge by remember { mutableIntStateOf(StudioStore.nudge(ctx)) }
    var rename by remember { mutableIntStateOf(-1) }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(start = 14.dp, end = 14.dp, bottom = 16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        item(key = "in") {
            Panel("IN", "Input", status = Studio.inputName, statusColor = if (Studio.recording >= 0) RECORD_RED else Good) {
                LevelBar(Studio.inLevel, meter)
                Row(Modifier.fillMaxWidth().padding(top = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("Count-in", style = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.Medium, color = p.ink))
                        Text("A bar of clicks before recording from the top", style = TextStyle(fontSize = 12.5.sp, color = p.mut))
                    }
                    Switch(song.countIn, "Count-in") { v -> Studio.edit { countIn = v } }
                }
                Knob("Latency nudge", nudge.toFloat(), -120f..120f, { "${it.roundToInt()} ms" }) { v -> nudge = v.roundToInt(); StudioStore.setNudge(ctx, nudge) }
                Text("Recordings line up by the phone's own timing. If a take still sounds early or late, nudge it here. Wear headphones so the beat doesn't bleed into the mic.",
                    style = TextStyle(fontSize = 12.5.sp, lineHeight = 17.sp, color = p.fnt))
            }
        }
        items((0 until AUDIO_TRACKS).toList(), key = { "t$it" }) { t ->
            val c = song.channels[CH_AUDIO + t]
            val a = song.audio[t]
            val rec = Studio.recording == t
            val shape = RoundedCornerShape(16.dp)
            Column(Modifier.fillMaxWidth().clip(shape).background(p.s2).border(1.dp, if (rec) RECORD_RED.copy(alpha = 0.7f) else p.line, shape).padding(10.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(c.name, Modifier.weight(1f).tap(kind = TICK) { rename = t }.semantics { contentDescription = "${c.name}, rename" },
                        style = TextStyle(fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = p.ink), maxLines = 1)
                    SmallToggle("M", c.mute, Sun, "Mute ${c.name}") { Studio.edit { set(CH_AUDIO + t) { it.copy(mute = !it.mute) } } }
                    Spacer(Modifier.width(6.dp))
                    SmallToggle("S", c.solo, Good, "Solo ${c.name}") { Studio.edit { set(CH_AUDIO + t) { it.copy(solo = !it.solo) } } }
                    Spacer(Modifier.width(6.dp))
                    if (a != null) Box(Modifier.tap {
                        val before = song.audio[t]; song.audio[t] = null; Studio.bump()
                        Undo.offer("Deleted the take on ${c.name}") { Studio.song.audio[t] = before; Studio.bump() }
                    }.size(36.dp).semantics { contentDescription = "Delete the take on ${c.name}"; role = Role.Button }, contentAlignment = Alignment.Center) { Glyph(G.Trash, p.mut, 16.dp) }
                    Box(Modifier.tap { if (rec) Studio.stopRecording() else record(t) }.size(40.dp).clip(CircleShape).background(if (rec) RECORD_RED else RECORD_RED.copy(alpha = 0.14f))
                        .semantics { contentDescription = if (rec) "Stop recording" else "Record on ${c.name}"; role = Role.Button }, contentAlignment = Alignment.Center) {
                        Box(Modifier.size(if (rec) 12.dp else 14.dp).clip(if (rec) RoundedCornerShape(2.dp) else CircleShape).background(if (rec) Color.White else RECORD_RED))
                    }
                }
                Wave(a, song.loopFrames(), if (Studio.playing) frame else -1, if (rec) RECORD_RED else p.accent, Modifier.padding(top = 8.dp))
            }
        }
    }
    if (rename >= 0) RenameDialog("Track name", song.channels[CH_AUDIO + rename].name, onClose = { rename = -1 }) { name -> val t = rename; Studio.edit { set(CH_AUDIO + t) { it.copy(name = name.ifBlank { Song.defaultName(CH_AUDIO + t) }) } } }
}

@Composable
private fun Wave(a: FloatArray?, loop: Long, frame: Long, color: Color, modifier: Modifier) {
    val p = LocalPalette.current
    // peaks for 120 columns, worked out once per take
    val peaks = remember(a, loop) {
        if (a == null) null else FloatArray(120) { c ->
            val from = (c * loop / 120).toInt(); val to = minOf(a.size, ((c + 1) * loop / 120).toInt())
            var m = 0f; var i = from; while (i < to) { m = maxOf(m, kotlin.math.abs(a[i])); i += 4 }; m
        }
    }
    Canvas(modifier.fillMaxWidth().height(44.dp).clip(RoundedCornerShape(10.dp)).background(p.s1)) {
        val w = size.width / 120f; val mid = size.height / 2
        if (peaks == null) drawLine(p.line2, Offset(0f, mid), Offset(size.width, mid), 1f)
        else for (c in 0 until 120) { val h = (sqrt(peaks[c]) * mid).coerceAtLeast(1f); drawRect(color.copy(alpha = 0.8f), Offset(c * w + 0.5f, mid - h), Size(w - 1f, h * 2)) }
        if (frame >= 0 && loop > 0) { val x = size.width * frame / loop; drawLine(p.ink, Offset(x, 0f), Offset(x, size.height), 2f) }
    }
}

@Composable
private fun LevelBar(level: Float, meter: Int) {
    val p = LocalPalette.current
    val db = gainToDb(level).coerceIn(-60f, 0f)
    val frac = (db + 60f) / 60f
    Box(Modifier.fillMaxWidth().height(8.dp).clip(RoundedCornerShape(4.dp)).background(p.line).semantics { contentDescription = "Input level ${db.roundToInt()} dB"  }) {
        Box(Modifier.fillMaxWidth(frac).fillMaxHeight().background(if (level > 0.9f) Warn else if (level > 0.5f) Sun else Good))
    }
}

@Composable
private fun SmallToggle(t: String, on: Boolean, color: Color, label: String, onClick: () -> Unit) {
    val p = LocalPalette.current
    val haptic = rememberHaptics()
    Box(Modifier.tap(kind = TICK, role = Role.Switch, onClick = onClick).size(32.dp).clip(RoundedCornerShape(8.dp)).background(if (on) color.copy(alpha = 0.85f) else p.s3)
        .semantics { contentDescription = label; role = Role.Switch; stateDescription = if (on) "On" else "Off" }, contentAlignment = Alignment.Center) {
        Text(t, style = monoStyle(12f, if (on) p.bg else p.mut, FontWeight.SemiBold))
    }
}

@Composable
private fun RenameDialog(title: String, now: String, onClose: () -> Unit, onSave: (String) -> Unit) {
    val p = LocalPalette.current
    var v by remember { mutableStateOf(now) }
    AlertDialog(onDismissRequest = onClose, containerColor = p.s3,
        confirmButton = { TextButton({ onSave(v.trim().take(40)); onClose() }) { Text("Save", color = p.accent) } },
        dismissButton = { TextButton(onClose) { Text("Cancel", color = p.mut) } },
        title = { Text(title, color = p.ink) },
        text = { TextLine(v, "Name", { v = it.take(40) }) })
}

@Composable
private fun TextLine(value: String, hint: String, onChange: (String) -> Unit, onDone: (() -> Unit)? = null, modifier: Modifier = Modifier) {
    val p = LocalPalette.current
    val shape = RoundedCornerShape(14.dp)
    Box(modifier.fillMaxWidth().clip(shape).background(p.s2).border(1.dp, p.line2, shape).padding(horizontal = 14.dp).heightIn(min = 48.dp), contentAlignment = Alignment.CenterStart) {
        if (value.isEmpty()) Text(hint, style = TextStyle(fontSize = 15.sp, color = p.fnt), maxLines = 1, overflow = TextOverflow.Ellipsis)
        BasicTextField(value, onChange, singleLine = true, textStyle = TextStyle(fontSize = 15.sp, color = p.ink), cursorBrush = SolidColor(p.accent),
            keyboardOptions = KeyboardOptions(imeAction = if (onDone != null) ImeAction.Send else ImeAction.Done),
            keyboardActions = KeyboardActions(onSend = { onDone?.invoke() }),
            modifier = Modifier.fillMaxWidth().semantics { contentDescription = hint })
    }
}

// ---------- Mix ----------
@Composable
private fun MixRoom(song: Song, tick: Int, meter: Int) {
    val p = LocalPalette.current
    var sel by rememberSaveable { mutableIntStateOf(CH_DRUMS) }
    val shown = remember(tick) { (0 until CHANNELS).filter { it < CH_AUDIO || song.hasAudio(it - CH_AUDIO) } }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        LazyRow(contentPadding = PaddingValues(horizontal = 14.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            items(shown, key = { it }) { c -> Strip(song, c, sel == c, meter) { sel = c } }
            item(key = "master") { MasterStrip(song, meter) }
        }
        if (sel !in shown) sel = CH_DRUMS
        val c = song.channels[sel]
        Column(Modifier.padding(horizontal = 14.dp)) {
            Panel("CH-${sel + 1}", "${c.name} · EQ", Modifier.padding(top = 12.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("Low cut (90 Hz)", Modifier.weight(1f), style = TextStyle(fontSize = 15.sp, color = p.ink))
                    Switch(c.eq.lowCut, "Low cut") { v -> Studio.edit { set(sel) { it.copy(eq = it.eq.copy(lowCut = v)) } } }
                }
                Knob("Low", c.eq.low, -12f..12f, ::dbText) { v -> Studio.edit { set(sel) { it.copy(eq = it.eq.copy(low = v.snap())) } } }
                Knob("Mid", c.eq.mid, -12f..12f, ::dbText) { v -> Studio.edit { set(sel) { it.copy(eq = it.eq.copy(mid = v.snap())) } } }
                Knob("Mid frequency", log10(c.eq.midHz), log10(200f)..log10(6000f), { "${10f.pow(it).roundToInt()} Hz" }) { v -> Studio.edit { set(sel) { it.copy(eq = it.eq.copy(midHz = 10f.pow(v))) } } }
                Knob("High", c.eq.high, -12f..12f, ::dbText) { v -> Studio.edit { set(sel) { it.copy(eq = it.eq.copy(high = v.snap())) } } }
            }
            Panel("CMP", "${c.name} · Compressor", Modifier.padding(top = 12.dp), status = if (c.comp.on && Studio.engine.compMeters[sel] > 0.1f) "−${"%.1f".format(Studio.engine.compMeters[sel])} dB" else "", statusColor = Sun) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("On", Modifier.weight(1f), style = TextStyle(fontSize = 15.sp, color = p.ink))
                    Switch(c.comp.on, "Compressor") { v -> Studio.edit { set(sel) { it.copy(comp = it.comp.copy(on = v)) } } }
                }
                Knob("Threshold", c.comp.threshold, -40f..0f, ::dbText) { v -> Studio.edit { set(sel) { it.copy(comp = it.comp.copy(threshold = v)) } } }
                Knob("Ratio", c.comp.ratio, 1.5f..10f, { "%.1f:1".format(it) }) { v -> Studio.edit { set(sel) { it.copy(comp = it.comp.copy(ratio = v)) } } }
                Knob("Attack", c.comp.attackMs, 0.5f..80f, { "${"%.1f".format(it)} ms" }) { v -> Studio.edit { set(sel) { it.copy(comp = it.comp.copy(attackMs = v)) } } }
                Knob("Release", c.comp.releaseMs, 30f..600f, { "${it.roundToInt()} ms" }) { v -> Studio.edit { set(sel) { it.copy(comp = it.comp.copy(releaseMs = v)) } } }
                Knob("Make-up", c.comp.makeup, 0f..18f, ::dbText) { v -> Studio.edit { set(sel) { it.copy(comp = it.comp.copy(makeup = v)) } } }
            }
            Panel("FX", "${c.name} · Sends", Modifier.padding(top = 12.dp)) {
                Knob("Reverb", c.reverb, 0f..1f, { "${(it * 100).roundToInt()}%" }) { v -> Studio.edit { set(sel) { it.copy(reverb = v) } } }
                Knob("Delay", c.delay, 0f..1f, { "${(it * 100).roundToInt()}%" }) { v -> Studio.edit { set(sel) { it.copy(delay = v) } } }
                Knob("Pan", c.pan, -1f..1f, { when { it < -0.02f -> "L${(-it * 100).roundToInt()}"; it > 0.02f -> "R${(it * 100).roundToInt()}"; else -> "C" } }) { v -> Studio.edit { set(sel) { it.copy(pan = if (kotlin.math.abs(v) < 0.04f) 0f else v) } } }
            }
            Panel("MST", "Master", Modifier.padding(top = 12.dp, bottom = 16.dp), status = if (Studio.engine.limiting > 0.2f) "Limiting −${"%.1f".format(Studio.engine.limiting)} dB" else "", statusColor = Sun) {
                Knob("Output", song.masterGain, -12f..6f, ::dbText) { v -> Studio.edit { masterGain = v.snap() } }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("Glue compressor", style = TextStyle(fontSize = 15.sp, color = p.ink))
                        Text("2:1 on the mix, slow attack, to pull it together", style = TextStyle(fontSize = 12.5.sp, color = p.mut))
                    }
                    Switch(song.glue, "Glue compressor") { v -> Studio.edit { glue = v } }
                }
                Knob("Reverb size", song.reverbSize, 0f..1f, { "${(it * 100).roundToInt()}%" }) { v -> Studio.edit { reverbSize = v } }
                Text("DELAY TIME", Modifier.padding(top = 6.dp), style = monoStyle(11f, p.mut, FontWeight.Medium, 0.14f))
                Row(Modifier.padding(top = 6.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    listOf(0.5f to "1/8", 0.75f to "1/8 dotted", 1f to "1/4", 1.5f to "1/4 dotted").forEach { (b, t) -> Pick(t, song.delayBeats == b) { Studio.edit { delayBeats = b } } }
                }
                Text("A look-ahead limiter at −0.3 dB is always last, so exports never clip.", Modifier.padding(top = 10.dp), style = TextStyle(fontSize = 12.5.sp, color = p.fnt))
            }
        }
    }
}

private fun Float.snap() = if (kotlin.math.abs(this) < 0.25f) 0f else (this * 2).roundToInt() / 2f
private fun dbText(v: Float) = StudioCommands.fmtDb(v)
/** Fader travel to dB and back: a square-law taper, +6 dB at the top, unity at about 70%. */
private fun faderDb(pos: Float): Float = gainToDb(pos * pos * 2f).coerceIn(-60f, 6f)
private fun faderPos(db: Float): Float = sqrt(dbToGain(db) / 2f).coerceIn(0f, 1f)

@Composable
private fun Strip(song: Song, c: Int, selected: Boolean, meter: Int, onPick: () -> Unit) {
    val p = LocalPalette.current
    val haptic = rememberHaptics()
    val set = song.channels[c]
    val level = Studio.engine.meters[c]
    val shape = RoundedCornerShape(16.dp)
    Column(Modifier.width(76.dp).clip(shape).background(if (selected) p.s3 else p.s2).border(1.dp, if (selected) p.accent.copy(alpha = 0.6f) else p.line, shape)
        .tap(kind = TICK, onClick = onPick).padding(vertical = 10.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Text(set.name, style = monoStyle(10.5f, if (selected) p.ink else p.mut, FontWeight.Medium), maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(horizontal = 6.dp))
        Spacer(Modifier.height(8.dp))
        Fader(set.volume, level, "${set.name} volume") { v -> Studio.edit { set(c) { it.copy(volume = v) } } }
        Text(StudioCommands.fmtDb(set.volume).removeSuffix(" dB"), Modifier.padding(top = 6.dp), style = monoStyle(10.5f, p.mut))
        Row(Modifier.padding(top = 6.dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            SmallToggle("M", set.mute, Sun, "Mute ${set.name}") { Studio.edit { set(c) { it.copy(mute = !it.mute) } } }
            SmallToggle("S", set.solo, Good, "Solo ${set.name}") { Studio.edit { set(c) { it.copy(solo = !it.solo) } } }
        }
    }
}

@Composable
private fun MasterStrip(song: Song, meter: Int) {
    val p = LocalPalette.current
    val shape = RoundedCornerShape(16.dp)
    Column(Modifier.width(76.dp).clip(shape).background(p.s3).border(1.dp, p.accent.copy(alpha = 0.35f), shape).padding(vertical = 10.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Text("MASTER", style = monoStyle(10.5f, p.accent, FontWeight.Medium))
        Spacer(Modifier.height(8.dp))
        Fader(song.masterGain, Studio.engine.masterPeak, "Master volume") { v -> Studio.edit { masterGain = v.coerceAtMost(6f) } }
        Text(StudioCommands.fmtDb(song.masterGain).removeSuffix(" dB"), Modifier.padding(top = 6.dp), style = monoStyle(10.5f, p.mut))
        Spacer(Modifier.height(38.dp))
    }
}

@Composable
private fun Fader(db: Float, level: Float, label: String, onChange: (Float) -> Unit) {
    val p = LocalPalette.current
    val h: Dp = 150.dp
    var pos by remember { mutableFloatStateOf(faderPos(db)) }
    LaunchedEffect(db) { pos = faderPos(db) }
    Row(Modifier.height(h), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        // the meter: dBFS from -48 to 0, the top 6 dB amber, a clip red
        val m = ((gainToDb(level).coerceIn(-48f, 0f) + 48f) / 48f)
        Box(Modifier.width(6.dp).fillMaxHeight().clip(RoundedCornerShape(3.dp)).background(p.line), contentAlignment = Alignment.BottomCenter) {
            Box(Modifier.fillMaxWidth().fillMaxHeight(m).background(if (level >= 0.98f) Warn else if (m > 0.875f) Sun else Good))
        }
        Box(Modifier.width(36.dp).fillMaxHeight()
            .pointerInput(label) { detectVerticalDragGestures { ch, dy -> ch.consume(); pos = (pos - dy / size.height).coerceIn(0f, 1f); onChange(faderDb(pos).let { if (kotlin.math.abs(it) < 0.4f) 0f else it }) } }
            .pointerInput(label + "2") { detectTapGestures(onDoubleTap = { pos = faderPos(0f); onChange(0f) }) }
            .semantics { contentDescription = "$label ${StudioCommands.fmtDb(db)}" }) {
            Canvas(Modifier.fillMaxSize()) {
                val x = size.width / 2
                drawLine(p.line2, Offset(x, 0f), Offset(x, size.height), 4f)
                val uy = size.height * (1f - faderPos(0f)); drawLine(p.mut.copy(alpha = 0.5f), Offset(x - 10f, uy), Offset(x + 10f, uy), 2f)
                val y = size.height * (1f - pos)
                drawRoundRect(p.ink, Offset(x - size.width * 0.42f, y - 9f), Size(size.width * 0.84f, 18f), CornerRadius(6f))
                drawLine(p.bg, Offset(x - size.width * 0.3f, y), Offset(x + size.width * 0.3f, y), 2f)
            }
        }
    }
}

/** A labelled horizontal control (the app's slider look) with its value on the right. */
@OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)
@Composable
private fun Knob(label: String, value: Float, range: ClosedFloatingPointRange<Float>, fmt: (Float) -> String, steps: Int = 0, onChange: (Float) -> Unit) {
    val p = LocalPalette.current
    Column(Modifier.fillMaxWidth().padding(top = 6.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(label, Modifier.weight(1f), style = TextStyle(fontSize = 14.sp, color = p.ink))
            Text(fmt(value), style = monoStyle(12.5f, p.mut))
        }
        Slider(value = value.coerceIn(range.start, range.endInclusive), onValueChange = onChange, valueRange = range, steps = steps,
            colors = SliderDefaults.colors(thumbColor = p.accent, activeTrackColor = p.accent, inactiveTrackColor = p.s3, activeTickColor = Color.Transparent, inactiveTickColor = Color.Transparent),
            modifier = Modifier.fillMaxWidth().height(36.dp).semantics { contentDescription = label; stateDescription = fmt(value) },
            thumb = { Box(Modifier.size(20.dp).clip(RoundedCornerShape(50)).background(p.accent)) })
    }
}

// ---------- Jarvis in the studio ----------
@Composable
private fun JarvisLine(state: AppState, onAction: (StudioCommands.Action) -> Unit) {
    val p = LocalPalette.current
    val ctx = LocalContext.current
    val haptic = rememberHaptics()
    val scope = rememberCoroutineScope()
    var text by remember { mutableStateOf("") }
    var said by remember { mutableStateOf<String?>(null) }
    val hear = remember { Hear(ctx) }
    var listening by remember { mutableStateOf(false) }
    DisposableEffect(Unit) { onDispose { hear.destroy() } }
    val run = { words: String ->
        if (words.isNotBlank()) {
            val before = Studio.song.toJson().toString()
            val audio = Studio.song.audio.copyOf(); val pads = Studio.song.padSample.copyOf()
            val r = StudioCommands.run(Studio.song, words)
            said = r.said
            if (r.changed) {
                Studio.bump()
                Undo.offer(r.said.take(48)) {
                    val back = Song.fromJson(org.json.JSONObject(before)).also { s -> audio.copyInto(s.audio); pads.copyInto(s.padSample) }
                    Studio.open(ctx, back)
                }
            }
            r.action?.let(onAction)
            text = ""
        }
    }
    val askMic = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { ok -> if (!ok) state.toast("Jarvis needs the microphone to hear you") }
    Column(Modifier.fillMaxWidth().background(p.bar).padding(horizontal = 14.dp, vertical = 10.dp)) {
        said?.let { Text(it, Modifier.padding(bottom = 8.dp), style = TextStyle(fontSize = 13.sp, lineHeight = 18.sp, color = p.accentSoft), maxLines = 3) }
        if (listening && hear.partial.isNotBlank()) Text(hear.partial, Modifier.padding(bottom = 8.dp), style = TextStyle(fontSize = 13.sp, color = p.mut))
        Row(verticalAlignment = Alignment.CenterVertically) {
            TextLine(text, "Tell Jarvis: make a trap beat with chords", { text = it.take(160) }, onDone = { run(text) }, modifier = Modifier.weight(1f))
            Spacer(Modifier.width(8.dp))
            Box(Modifier.tap(kind = null) {
                if (listening) { haptic(TICK); hear.stop(); return@tap }
                if (ctx.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) { askMic.launch(Manifest.permission.RECORD_AUDIO); return@tap }
                if (!hear.available) { state.toast("Speech recognition isn't available on this phone"); return@tap }
                haptic(TAP); listening = true
                scope.launch { val w = runCatching { hear.listen() }.getOrDefault(""); listening = false; run(w) }
            }.size(48.dp).clip(CircleShape).background(if (listening) p.accent else p.s3).border(1.dp, p.line2, CircleShape)
                .semantics { contentDescription = if (listening) "Stop listening" else "Talk to Jarvis about the beat"; role = Role.Button }, contentAlignment = Alignment.Center) {
                Glyph(G.Mic, if (listening) p.accInk else p.accent, 20.dp)
            }
        }
    }
}

// ---------- projects ----------
@Composable
private fun ProjectsSheet(state: AppState, onClose: () -> Unit) {
    val p = LocalPalette.current
    val ctx = LocalContext.current
    val haptic = rememberHaptics()
    var ver by remember { mutableIntStateOf(0) }
    val list = remember(ver) { Studio.save(); StudioStore.list(ctx) }
    var rename by remember { mutableStateOf(false) }
    AlertDialog(onDismissRequest = onClose, containerColor = p.s3, confirmButton = { TextButton(onClose) { Text("Close", color = p.accent) } },
        title = { Text("Projects", color = p.ink) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                Text("NEW", style = monoStyle(11f, p.mut, FontWeight.Medium, 0.14f))
                Row(Modifier.horizontalScroll(rememberScrollState()).padding(top = 6.dp, bottom = 12.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Pick("Empty", false) { Studio.open(ctx, Song("Untitled ${list.size + 1}")); onClose() }
                    Genre.entries.forEach { g -> Pick(g.label, false) {
                        val s = Song("${g.label} ${list.size + 1}").also { StudioWriter.beat(it, g); StudioWriter.chords(it, g); StudioWriter.bass(it, g) }
                        Studio.open(ctx, s); onClose()
                    } }
                }
                Btn("Rename this project", BtnKind.S, Modifier.fillMaxWidth()) { rename = true }
                Spacer(Modifier.height(12.dp))
                list.forEach { e ->
                    val open = e.id == Studio.song.id
                    Row(Modifier.fillMaxWidth().tap(kind = TICK) { if (!open) { StudioStore.load(ctx, e.id)?.let { Studio.open(ctx, it) }; onClose() } }.heightIn(min = 52.dp)
                        .semantics(mergeDescendants = true) { contentDescription = "${e.name}, ${e.bpm} BPM" + if (open) ", open now" else "" }, verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text(e.name, style = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.Medium, color = if (open) p.accent else p.ink), maxLines = 1)
                            Text("${e.bpm} BPM · ${e.bars} bars · ${ago(e.modified)}", style = monoStyle(11f, p.fnt))
                        }
                        if (!open) Box(Modifier.tap {
                            val gone = StudioStore.load(ctx, e.id)
                            StudioStore.delete(ctx, e.id); ver++
                            if (gone != null) Undo.offer("Deleted ${e.name}") { StudioStore.save(ctx, gone, (0 until AUDIO_TRACKS).toList(), (0 until PADS).toList()); ver++ }
                        }.size(40.dp).semantics { contentDescription = "Delete ${e.name}"; role = Role.Button }, contentAlignment = Alignment.Center) { Glyph(G.Trash, p.mut, 16.dp) }
                    }
                }
            }
        })
    if (rename) RenameDialog("Project name", Studio.song.name, onClose = { rename = false }) { n -> Studio.edit { name = n.ifBlank { "Untitled" } }; Studio.save(); ver++ }
}

@Composable
private fun ExportSheet(state: AppState, onClose: () -> Unit, run: (Int, Boolean) -> Unit) {
    val p = LocalPalette.current
    var passes by remember { mutableIntStateOf(2) }
    var stems by remember { mutableStateOf(false) }
    val busy = Studio.exportProgress >= 0f
    val secs = Studio.song.loopFrames() * passes / STUDIO_RATE
    AlertDialog(onDismissRequest = { if (!busy) onClose() }, containerColor = p.s3,
        confirmButton = { TextButton({ if (!busy) run(passes, stems) }) { Text(if (busy) "Exporting ${(Studio.exportProgress * 100).roundToInt()}%" else "Export", color = p.accent) } },
        dismissButton = { if (!busy) TextButton(onClose) { Text("Cancel", color = p.mut) } },
        title = { Text("Export", color = p.ink) },
        text = {
            Column {
                Text("24-bit WAV, 48 kHz, to Music › Jarvis Studio. You can share it straight after.", style = TextStyle(fontSize = 13.sp, lineHeight = 18.sp, color = p.mut))
                Text("LOOP TIMES", Modifier.padding(top = 12.dp), style = monoStyle(11f, p.mut, FontWeight.Medium, 0.14f))
                Row(Modifier.padding(top = 6.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) { listOf(1, 2, 4, 8).forEach { n -> Pick("×$n", passes == n) { passes = n } } }
                Text("${secs / 60}:${"%02d".format(secs % 60)} plus the reverb tail", Modifier.padding(top = 6.dp), style = monoStyle(11.5f, p.fnt))
                Row(Modifier.fillMaxWidth().padding(top = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("Stems too", style = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.Medium, color = p.ink))
                        Text("Each channel as its own file, with its effects, for mixing elsewhere", style = TextStyle(fontSize = 12.5.sp, color = p.mut))
                    }
                    Switch(stems, "Stems too") { stems = it }
                }
                if (busy) { Spacer(Modifier.height(10.dp)); Meter(Studio.exportProgress) }
            }
        })
}
