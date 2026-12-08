package ai.jarvis.phone
import androidx.compose.ui.unit.sp
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.TextStyle

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.ui.unit.dp
import kotlin.math.roundToInt
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.composed
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.semantics.heading
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

// the swatches keep clear of the status colours and the RAM blue (Looks.ACCENTS)
private val HUES = Looks.ACCENTS.map { it.hue }
private val HUE_NAMES = Looks.ACCENTS.map { it.name }

@Composable
fun SettingsScreen(state: AppState, top: Int, bottom: Int) {
    val born = remember { System.currentTimeMillis() }
    val list = rememberLazyListState()
    val scope = rememberCoroutineScope()
    val keys = remember(state.resident) { SettingsMap.layout(state.resident) }
    // a jump (app search, the tour's Show me): scroll there and ring the panel for a moment
    var landed by remember { mutableStateOf<Pair<String, Long>?>(null) }
    LaunchedEffect(SettingsMap.jump, keys) {
        val code = SettingsMap.jump ?: return@LaunchedEffect
        SettingsMap.jump = null
        val i = keys.indexOf(code).takeIf { it >= 0 } ?: return@LaunchedEffect
        delay(120)
        runCatching { list.animateScrollToItem(i) }
        landed = code to System.currentTimeMillis()
    }
    // the chip for the group in view: the last head at or above the top of the list
    val inView by remember(keys) { derivedStateOf {
        // at the very end the last group may never reach the top, so it counts as in view
        val upTo = if (list.canScrollForward) list.firstVisibleItemIndex else keys.lastIndex
        keys.take(upTo + 1).lastOrNull { it.startsWith("head:") }?.removePrefix("head:")?.let { n -> SettingsGroup.values().firstOrNull { it.name == n } }
            ?: SettingsGroup.values().first()
    } }
    LazyColumn(Modifier.fillMaxSize(), state = list, contentPadding = PaddingValues(start = 14.dp, end = 14.dp, top = top.dp, bottom = bottom.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        keys.forEachIndexed { i, k ->
            item(key = k) {
                when {
                    k == "chips" -> GroupChips(inView, Modifier.rise(0, born)) { g -> scope.launch { runCatching { list.animateScrollToItem(keys.indexOf("head:${g.name}")) } } }
                    k.startsWith("head:") -> SettingsGroup.values().first { it.name == k.removePrefix("head:") }.let { g ->
                        SectionHead(g.title, modifier = Modifier.rise(i.coerceAtMost(6), born).semantics { heading() })
                    }
                    else -> SettingsPanelFor(k, state, Modifier.rise(i.coerceAtMost(6), born).landed(k, landed))
                }
            }
        }
    }
}

// .chips on top of You: one per group, the one in view lit; a tap scrolls to that group's head
@Composable
private fun GroupChips(on: SettingsGroup?, modifier: Modifier, pick: (SettingsGroup) -> Unit) {
    val p = LocalPalette.current
    Row(modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        SettingsGroup.values().forEach { g ->
            val lit = g == on
            Box(Modifier.tap(kind = TICK, scale = 0.94f) { pick(g) }.heightIn(min = 44.dp).clip(RoundedCornerShape(50))
                .background(if (lit) p.accent.copy(alpha = 0.14f) else p.s1).border(1.dp, if (lit) p.accent.copy(alpha = 0.5f) else p.line, RoundedCornerShape(50))
                .padding(horizontal = 16.dp).semantics { contentDescription = "Go to ${g.title}"; selected = lit }, contentAlignment = Alignment.Center) {
                Text(g.chip, style = TextStyle(fontSize = 14.sp, fontWeight = FontWeight.Medium, color = if (lit) p.ink else p.mut), maxLines = 1)
            }
        }
    }
}

// the panel a jump landed on: an accent ring that fades over two seconds (a still ring for a second with animations off)
private fun Modifier.landed(code: String, landed: Pair<String, Long>?): Modifier = composed {
    val p = LocalPalette.current
    val motion = rememberMotionOn()
    val a = remember { Animatable(0f) }
    LaunchedEffect(landed) {
        if (landed?.first != code) return@LaunchedEffect
        a.snapTo(1f)
        if (motion) a.animateTo(0f, tween(2000, delayMillis = 400)) else { delay(1200); a.snapTo(0f) }
    }
    drawBehind {
        if (a.value > 0f) drawRoundRect(p.accent.copy(alpha = 0.8f * a.value), Offset(-3.dp.toPx(), -3.dp.toPx()),
            Size(size.width + 6.dp.toPx(), size.height + 6.dp.toPx()), CornerRadius(23.dp.toPx()), style = Stroke(2.dp.toPx()))
    }
}

// Heads-ups that live on their own screens, so they can be found from here
@Composable
private fun ElsewherePanel(mod: Modifier) {
    val p = LocalPalette.current
    val haptic = rememberHaptics()
    Panel("LNK-09", "Elsewhere in the app", mod) {
        Text("These are set where you use them.", style = TextStyle(fontSize = 12.5.sp, lineHeight = 17.sp, color = p.mut))
        LinkRow("Smart weather alerts", "Weather page · rain soon, severe weather, big forecast changes, clear nights", first = true) { haptic(TAP); WidgetNav.pending = "weather" }
        LinkRow("Reminders", "Ops → Reminders · get home, leave home, when the rain stops") { haptic(TAP); WidgetNav.pending = "reminders" }
    }
}

// You → Help: the what's-new tour again
@Composable
private fun HelpPanel(mod: Modifier) {
    val p = LocalPalette.current
    val haptic = rememberHaptics()
    Panel("HLP-08", "Help and what's new", mod) {
        Text("A short tour of what changed in this version. It shows once after an update; replay it any time.", style = TextStyle(fontSize = 13.5.sp, lineHeight = 19.sp, color = p.mut))
        Btn("Show what's new", BtnKind.S, Modifier.fillMaxWidth().padding(top = 12.dp), glyph = G.Spark) { haptic(TAP); WhatsNew.replay = true }
    }
}

// a row that opens another screen: title, where it is, a chevron
@Composable
private fun LinkRow(title: String, sub: String, first: Boolean = false, go: () -> Unit) {
    val p = LocalPalette.current
    Column {
        if (!first) Box(Modifier.fillMaxWidth().height(1.dp).background(p.line))
        Row(Modifier.fillMaxWidth().tap(kind = null, scale = 0.98f) { go() }.heightIn(min = 56.dp).padding(vertical = 8.dp)
            .semantics(mergeDescendants = true) { }, verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(title, style = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.Medium, color = p.ink))
                Text(sub, style = TextStyle(fontSize = 12.5.sp, lineHeight = 17.sp, color = p.mut))
            }
            Spacer(Modifier.width(12.dp))
            Glyph(G.Chev, p.mut, 18.dp)
        }
    }
}

/** One settings panel by its code (SettingsMap.PANELS). [mod] carries the arrival animation and the jump highlight. */
@Composable
@OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)
private fun SettingsPanelFor(code: String, state: AppState, mod: Modifier) {
    val p = LocalPalette.current
    val haptic = rememberHaptics()
    when (code) {
        "APR-02" -> {
            Panel("APR-02", "Appearance", mod) {
                // .thm: the design's three looks
                val look = when { state.materialYou -> "wall"; state.disc -> "disc"; state.hue in 250f..262f -> "violet"; state.hue in 182f..198f -> "reactor"; else -> "custom" }
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    ThemeChip("Reactor", Color(0xFF4FE0FF), Color(0xFF05080D), look == "reactor", Modifier.weight(1f)) { state.changeLook("Look: Reactor") { state.disc = false; state.materialYou = false; state.hue = 190f } }
                    ThemeChip("Disc", Color(0xFFF0C674), Color(0xFF0A0806), look == "disc", Modifier.weight(1f)) { state.changeLook("Look: Disc") { state.disc = true; state.materialYou = false } }
                    ThemeChip("Violet", Color(0xFFA98BFF), Color(0xFF07060D), look == "violet", Modifier.weight(1f)) { state.changeLook("Look: Violet") { state.disc = false; state.materialYou = false; state.hue = 256f } }
                }
                // .sw: any accent, so a custom colour can always be picked again after trying a look
                Row(Modifier.fillMaxWidth().padding(top = 14.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text("Accent", Modifier.weight(1f), style = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.Medium, color = p.ink))
                    // the looks above are presets; say so when the user's own colour is in use
                    if (look == "custom") Text("Custom · ${HUES.indexOfFirst { kotlin.math.abs(state.hue - it) < 6f }.takeIf { it >= 0 }?.let { HUE_NAMES[it] } ?: "your colour"}", style = monoStyle(12f, p.accent))
                }
                // two rows of four, so every slot is a full 44 dp target
                HUES.indices.chunked(4).forEach { rowIdx -> Row(Modifier.fillMaxWidth()) {
                    rowIdx.forEach { idx -> val h = HUES[idx]
                        val on = !state.disc && !state.materialYou && kotlin.math.abs(state.hue - h) < 6f
                        val c = Looks.accent(h)
                        // eight equal slots across the row, each a 44 dp target with a 30 dp swatch; the chosen one gets a ring
                        Box(Modifier.weight(1f).height(44.dp).tap(kind = TICK, scale = 0.9f, role = Role.RadioButton) { state.changeLook("Accent: ${HUE_NAMES[idx]}") { state.disc = false; state.materialYou = false; state.hue = h } }
                            .semantics { contentDescription = "${HUE_NAMES[idx]} accent"; selected = on; role = Role.RadioButton }, contentAlignment = Alignment.Center) {
                            Box(Modifier.size(36.dp).border(2.dp, if (on) c else Color.Transparent, RoundedCornerShape(50)).padding(5.dp).clip(RoundedCornerShape(50)).background(c))
                        }
                    }
                } }
                Row(Modifier.fillMaxWidth().padding(top = 14.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("Glow", style = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.Medium, color = p.ink))
                        Text("How bright live elements shine", style = TextStyle(fontSize = 12.5.sp, color = p.mut))
                    }
                    Text("${(state.glow * 100).roundToInt()}%", style = monoStyle(13f, p.mut))
                }
                var glowFrom by remember { mutableStateOf<Float?>(null) }   // the glow before this drag, for Undo
                Slider(value = state.glow, onValueChange = { v -> if (glowFrom == null) glowFrom = state.glow; state.glow = v }, valueRange = 0f..1f,
                    onValueChangeFinished = {
                        val g0 = glowFrom; glowFrom = null; state.saveLook()
                        if (g0 != null && g0 != state.glow) Undo.offer("Glow ${(state.glow * 100).roundToInt()}%") { state.glow = g0; state.saveLook() }
                    },
                    colors = SliderDefaults.colors(thumbColor = p.accent, activeTrackColor = p.accent, inactiveTrackColor = p.s3, activeTickColor = Color.Transparent, inactiveTickColor = Color.Transparent), modifier = Modifier.fillMaxWidth(),
                    thumb = { Box(Modifier.size(22.dp).clip(RoundedCornerShape(50)).background(p.accent)) })
                SetRow("Wallpaper colors", "Material You picks the accent from your wallpaper", state.materialYou, undo = false) { haptic(TICK); state.changeLook(Undo.switched("Wallpaper colors", it)) { state.materialYou = it; if (it) state.disc = false } }
                SetRow("True black", "Pure black behind everything. Saves battery on this OLED screen.", state.amoled, undo = false) { haptic(TICK); state.changeLook(Undo.switched("True black", it)) { state.amoled = it } }
                Box(Modifier.fillMaxWidth().height(1.dp).background(p.line))
                Row(Modifier.fillMaxWidth().padding(top = 14.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("Night dim", style = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.Medium, color = p.ink))
                        Text("Black ground, softer text and a low glow. Alerts keep their colours.", style = TextStyle(fontSize = 12.5.sp, lineHeight = 17.sp, color = p.mut))
                    }
                }
                Seg(Looks.Dim.values().map { it.label }, state.dim.ordinal, Modifier.padding(top = 8.dp)) { i -> val d = Looks.Dim.values()[i]; if (d != state.dim) state.changeLook("Night dim: ${d.label}") { state.dim = d } }
                if (state.dim == Looks.Dim.Sunset) {
                    val today = state.weather?.days?.firstOrNull()
                    val now = java.time.LocalTime.now().let { it.hour * 60 + it.minute }
                    val on = Looks.isNight(today?.sunrise, today?.sunset, now)
                    Text(Looks.dimNote(on, today?.sunrise, today?.sunset) + if (today == null) " (no sky data yet, so 8 pm to 7 am)" else " · today's ${if (on) "sunrise" else "sunset"}",
                        Modifier.padding(top = 0.dp), style = monoStyle(12f, p.mut))
                }
            }
        }
        "FEL-06" -> {
            Panel("FEL-06", "Feel", mod, status = when { Feel.haptics && Feel.sounds -> "Touch + sound"; Feel.haptics -> "Touch"; Feel.sounds -> "Sound"; else -> "Off" },
                statusColor = if (Feel.haptics || Feel.sounds) Good else p.mut) {
                SetRow("Haptics", "A light touch when he listens, hears you, answers, and when you unlock or check something off.", Feel.haptics, first = true) { Feel.turnHaptics(it) }
                SetRow("Sounds", "Soft tones for the same moments. Never on silent or vibrate.", Feel.sounds) { Feel.turnSounds(it) }
            }
        }
        "VOX-03" -> {
            Panel("VOX-03", "Voice", mod, status = if (state.readAloud) "Aloud" else "Quiet", statusColor = if (state.readAloud) Good else p.mut) {
                SetRow("Read replies aloud", "Typed questions too. Spoken ones are always answered aloud.", state.readAloud, first = true) { haptic(TICK); state.readAloud = it; state.saveLook() }
                VoiceStyleSettings(state)
            }
        }
        "HND-05" -> {
            val ctx = androidx.compose.ui.platform.LocalContext.current
            Panel("HND-05", "Hands-free", mod, status = if (state.followUp) "Follow-ups" else "One question", statusColor = if (state.followUp) Good else p.mut) {
                SetRow("Listen for a follow-up", "After he answers, the line stays lit a few seconds so you can keep talking.", state.followUp, first = true) { haptic(TICK); state.followUp = it; state.saveHandsFree() }
                SetRow("Quiet when on silent", "On silent or vibrate, answers show as text unless headphones or the car are connected.", state.quietOnSilent) { haptic(TICK); state.quietOnSilent = it; state.saveHandsFree() }
                Text("Open it without the app: hold the side key (set Jarvis as your digital assistant), add the Jarvis tile to quick settings, or long-press the app icon and pick Listen. The mic is only on while the line shows. The same long-press has Weather, Add grocery and Briefing.",
                    Modifier.padding(top = 10.dp), style = TextStyle(fontSize = 12.5.sp, lineHeight = 17.sp, color = p.mut))
                Text("With Jarvis as the digital assistant app, the side key also reads what's on screen, so he can summarize it, draft a reply or find the dates. He reads it only when you summon him, and nothing goes to your PC until you pick what to do. Turn off \"Use text from screen\" in that same setting to keep the side key to listening.",
                    Modifier.padding(top = 8.dp), style = TextStyle(fontSize = 12.5.sp, lineHeight = 17.sp, color = p.mut))
                Column(Modifier.padding(top = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Btn("Set the side key", BtnKind.S, Modifier.fillMaxWidth(), glyph = G.Mic) {
                        haptic(TAP)
                        // the phone's own "Digital assistant app" setting; Samsung's side-key setting then offers it
                        runCatching { ctx.startActivity(android.content.Intent(android.provider.Settings.ACTION_VOICE_INPUT_SETTINGS).addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)) }
                            .recoverCatching { ctx.startActivity(android.content.Intent(android.provider.Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS).addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)) }
                    }
                    if (android.os.Build.VERSION.SDK_INT >= 33) Btn("Add the quick-settings tile", BtnKind.S, Modifier.fillMaxWidth(), glyph = G.Plus) {
                        haptic(TAP)
                        val sbm = ctx.getSystemService(android.app.StatusBarManager::class.java)
                        sbm.requestAddTileService(android.content.ComponentName(ctx, JarvisTileService::class.java), "Jarvis",
                            android.graphics.drawable.Icon.createWithResource(ctx, R.drawable.widget_mic), ctx.mainExecutor) { }
                    }
                    // quick actions (QuickActions.kt): the phone asks about one tile at a time, so each answer asks the next
                    if (android.os.Build.VERSION.SDK_INT >= 33) Btn("Add weather, grocery and briefing tiles", BtnKind.S, Modifier.fillMaxWidth(), glyph = G.Plus) {
                        haptic(TAP)
                        val sbm = ctx.getSystemService(android.app.StatusBarManager::class.java)
                        val tiles = listOf(QuickActions.WEATHER to WeatherTileService::class.java, QuickActions.GROCERY to GroceryTileService::class.java,
                            QuickActions.BRIEFING to BriefingTileService::class.java)
                        fun ask(i: Int) {
                            val (a, cls) = tiles.getOrNull(i) ?: return
                            sbm.requestAddTileService(android.content.ComponentName(ctx, cls), a.short,
                                android.graphics.drawable.Icon.createWithResource(ctx, a.icon), ctx.mainExecutor) { ask(i + 1) }
                        }
                        ask(0)
                    }
                }
            }
        }
        "GST-07" -> {
            // gesture shortcuts (Gestures.kt). "Display over other apps" is checked again each time the app comes back from settings.
            val ctx = androidx.compose.ui.platform.LocalContext.current
            var canOpen by remember { mutableStateOf(Gestures.canOpen(ctx)) }
            androidx.lifecycle.compose.LifecycleResumeEffect(Unit) { canOpen = Gestures.canOpen(ctx); GestureService.sync(ctx); onPauseOrDispose { } }
            fun allowOverlay() = runCatching {
                ctx.startActivity(android.content.Intent(android.provider.Settings.ACTION_MANAGE_OVERLAY_PERMISSION, android.net.Uri.parse("package:" + ctx.packageName))
                    .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK))
            }
            val backReady = Gestures.backTap && canOpen
            Panel("GST-07", "Gestures", mod, status = when {
                    backReady && Gestures.flipMute -> "Tap + flip"; backReady -> "Back tap"; Gestures.backTap -> "Needs a permission"; Gestures.flipMute -> "Flip"; else -> "Off" },
                statusColor = if (Gestures.backTap && !canOpen) Warn else if (backReady || Gestures.flipMute) Good else p.mut) {
                SetRow("Flip to mute", "Turn the phone face down and he stops talking. His sounds and alert tones stay quiet until you pick it up. Severe weather still sounds.",
                    Gestures.flipMute, first = true) { haptic(TICK); Gestures.turnFlip(it) }
                SetRow("Double-tap the back", "Two quick taps on the back opens the listening line. Watches only while the screen is on, and pauses in battery saver.",
                    Gestures.backTap) { on -> haptic(TICK); Gestures.turnBackTap(ctx, on); if (on && !canOpen) allowOverlay() }
                if (Gestures.backTap && !canOpen) Column(Modifier.padding(top = 4.dp, bottom = 4.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text("Android only lets Jarvis open from a tap if it may display over other apps. Nothing is drawn over your apps but the listening line.",
                        style = TextStyle(fontSize = 12.5.sp, lineHeight = 17.sp, color = p.mut))
                    Btn("Allow display over other apps", BtnKind.S, Modifier.fillMaxWidth(), glyph = G.Lock) { haptic(TAP); allowOverlay() }
                }
                if (Gestures.backTap) SetRow("Catch lighter taps", "Turn off if it opens by itself on a bumpy ride.", Gestures.lightTaps) { haptic(TICK); Gestures.turnLightTaps(it); GestureService.sync(ctx) }
                Text("Steadiest option: Samsung's Good Lock app has RegiStar → Back-Tap action. Set it to open the Jarvis Listen shortcut; it uses the phone's own tap sensor and no extra battery.",
                    Modifier.padding(top = 10.dp), style = TextStyle(fontSize = 12.5.sp, lineHeight = 17.sp, color = p.mut))
            }
        }
        "NDG-07" -> {
            val ctx = androidx.compose.ui.platform.LocalContext.current
            androidx.compose.runtime.LaunchedEffect(Unit) { Nudges.init(ctx) }
            Panel("NDG-07", "Nudges", mod, status = when { !Nudges.on -> "Off"; Nudges.quiet -> "On · quiet at night"; else -> "On" },
                statusColor = if (Nudges.on) Good else p.mut) {
                SetRow("Speak up when it helps", "Leave early when traffic is bad, rain when you head out, your PC working hard or running hot. A few a day at most.", Nudges.on, first = true) { haptic(TICK); Nudges.turnOn(ctx, it) }
                if (Nudges.on) SetRow("Quiet hours", "Nothing from 10 PM to 7 AM, except a leave-by less than an hour away.", Nudges.quiet) { haptic(TICK); Nudges.turnQuiet(ctx, it) }
            }
        }
        "PLC-07" -> PlacesPanel(mod)
        "LNK-09" -> ElsewherePanel(mod)
        "PRV-04" -> {
            val ask = androidx.activity.compose.rememberLauncherForActivityResult(androidx.activity.result.contract.ActivityResultContracts.RequestMultiplePermissions()) { got ->
                state.tripHere = got.values.any { it }; state.saveTripHere()
            }
            Panel("PRV-04", "Privacy", mod, status = "On this phone", statusColor = Good) {
                if (!state.resident) SetRow("Start trips where I am", "Sends this phone's location to your PC only with a drive question. Off: trips start from home.", state.tripHere, first = true) { on ->
                    haptic(TICK)
                    if (on) ask.launch(arrayOf(android.Manifest.permission.ACCESS_FINE_LOCATION, android.Manifest.permission.ACCESS_COARSE_LOCATION))
                    else { state.tripHere = false; state.saveTripHere() }
                }
                var histOff by remember { mutableStateOf(false) }
                SetRow("Keep chat history", "Saved only on this phone, encrypted, opened with your fingerprint.",
                    state.chatHistory.enabled && !histOff, first = state.resident, undo = false) { on -> haptic(TICK); if (on) { histOff = false; state.setHistory(true) } else { histOff = true } }
                if (histOff) Column(Modifier.padding(top = 4.dp, bottom = 4.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Btn("Turn off and delete every saved chat", BtnKind.D, Modifier.fillMaxWidth(), glyph = G.Trash) { haptic(REJECT); state.setHistory(false); histOff = false }
                    Text("Pinned answers go too. The chat on screen now stays until you close Jarvis.", style = TextStyle(fontSize = 12.5.sp, color = p.mut))
                }
            }
        }
        "MEM-07" -> {
            Panel("MEM-07", "Jarvis knows", mod, status = if (state.knows != null) "Open" else "Fingerprint", statusColor = if (state.knows != null) Good else p.mut) {
                Text("Everything he's learned about you from your chats. Fix what's wrong, or make him forget it.", style = TextStyle(fontSize = 13.5.sp, lineHeight = 19.sp, color = p.mut))
                Btn("See what he knows", BtnKind.S, Modifier.fillMaxWidth().padding(top = 12.dp), glyph = G.Spark) { haptic(TAP); state.openKnows() }
            }
        }
        "LOG-07" -> ErrorLogPanel(state, mod)
        "BAK-10" -> BackupPanel(state, mod)
        "DEV-01" -> {
            var confirm by remember { mutableStateOf(false) }
            Panel("DEV-01", "This phone", mod, status = if (state.linked == false) "PC offline" else "Trusted", statusColor = if (state.linked == false) Warn else Good) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Orb(52.dp, mood = state.mood)
                    Spacer(Modifier.width(14.dp))
                    Column {
                        Text(if (state.resident) "Paired as a family phone" else "Paired with your PC", style = TextStyle(fontSize = 16.sp, fontWeight = FontWeight.SemiBold, color = p.ink))
                        Text("Key held in this phone's secure chip · ${state.host}", style = TextStyle(fontSize = 13.sp, color = p.mut), maxLines = 2)
                    }
                }
                Column(Modifier.padding(top = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Btn("Lock now", BtnKind.S, Modifier.fillMaxWidth(), glyph = G.Lock) { Feel.cue(Cue.Lock); state.lock() }
                    Btn(if (confirm) "Tap again to unpair" else "Unpair this phone", BtnKind.D, Modifier.fillMaxWidth(), glyph = G.Power) { if (confirm) { haptic(REJECT); state.unpair() } else confirm = true }
                    if (confirm) Text("Deletes this phone's keys. Also remove it on the PC (Settings → Phone).", style = TextStyle(fontSize = 12.5.sp, color = p.mut))
                }
            }
        }
        "HLP-08" -> HelpPanel(mod)
    }
}

// .thm button: a swatch of the look's ground with its accent glowing in the middle
@Composable
private fun ThemeChip(name: String, color: Color, face: Color, on: Boolean, modifier: Modifier, pick: () -> Unit) {
    val p = LocalPalette.current
    val shape = RoundedCornerShape(16.dp)
    Column(modifier.tap(kind = CONFIRM, scale = 0.95f, role = Role.RadioButton, onClick = pick).clip(shape).background(p.s1).border(if (on) 2.dp else 1.dp, if (on) p.accent else p.line, shape).padding(10.dp)
        .semantics { contentDescription = "$name theme"; selected = on }, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Box(Modifier.fillMaxWidth().height(42.dp).clip(RoundedCornerShape(10.dp)).background(face), contentAlignment = Alignment.Center) {
            Canvas(Modifier.size(36.dp)) { drawCircle(Brush.radialGradient(listOf(color.copy(alpha = 0.7f), Color.Transparent)), size.minDimension / 2); drawCircle(color, 11.dp.toPx()) }
        }
        Text(name, style = TextStyle(fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = p.ink))
    }
}

// a theme choice drawn as a small Disc: its face, a bezel in the theme's color, a lit centre. The chosen one gets a
// colored edge that springs in.
@Composable
private fun ThemeTile(name: String, sub: String, color: Color, face: Color, on: Boolean, modifier: Modifier, pick: () -> Unit) {
    val lit by animateFloatAsState(if (on) 1f else 0f, spring(Spring.DampingRatioMediumBouncy, Spring.StiffnessLow), label = "tile")
    val shape = RoundedCornerShape(18.dp)
    Column(modifier.tap(kind = CONFIRM, scale = 0.94f, role = Role.RadioButton, onClick = pick).clip(shape)
        .background(Brush.verticalGradient(listOf(color.copy(alpha = 0.06f + 0.10f * lit), Color.White.copy(alpha = 0.02f))))
        .border((0.6f + 1.2f * lit).dp, color.copy(alpha = 0.18f + 0.6f * lit), shape).padding(14.dp)) {
        Canvas(Modifier.size(46.dp)) {
            val r = size.minDimension / 2
            drawCircle(face, r)
            drawCircle(Brush.sweepGradient(listOf(color, color.copy(alpha = 0.35f), color, color.copy(alpha = 0.35f), color)), r - 2.dp.toPx(), style = Stroke(2.4.dp.toPx()))
            for (i in 0 until 24) {
                val a = Math.toRadians(i * 15.0)
                val o = Offset(center.x + Math.cos(a).toFloat() * r * 0.62f, center.y + Math.sin(a).toFloat() * r * 0.62f)
                drawCircle(color.copy(alpha = 0.25f + 0.3f * lit), 0.9.dp.toPx(), o)
            }
            drawCircle(Brush.radialGradient(listOf(Color.White, color, color.copy(alpha = 0f)), center, r * 0.42f), r * 0.42f)
        }
        Spacer(Modifier.height(10.dp))
        Text(name, style = MaterialTheme.typography.titleMedium)
        Text(sub, style = MaterialTheme.typography.bodyMedium)
    }
}

// You > Voice: whose voice, how fast, how long an answer (VoiceStyle.kt). Each change is saved at once.
@Composable
@OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)
private fun VoiceStyleSettings(state: AppState) {
    val p = LocalPalette.current
    val haptic = rememberHaptics()
    val title = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.Medium, color = p.ink)
    val sub = TextStyle(fontSize = 12.5.sp, lineHeight = 17.sp, color = p.mut)
    Box(Modifier.fillMaxWidth().height(1.dp).background(p.line))
    Text("Speaking voice", Modifier.padding(top = 12.dp), style = title)
    Text(if (state.voiceSource == VoiceSource.Jarvis) "His own voice, made on your PC. If the PC can't be reached, the phone's voice reads instead."
        else "A voice installed on this phone. Works with the PC asleep.", style = sub)
    val sources = VoiceSource.values().toList()
    Seg(sources.map { it.label }, sources.indexOf(state.voiceSource), Modifier.padding(top = 6.dp)) { i ->
        haptic(TICK); if (sources[i] != state.voiceSource) state.changeVoice("Speaking voice: ${sources[i].label}") { state.voiceSource = sources[i] }
    }
    if (state.voiceSource == VoiceSource.Phone) {
        var voices by remember { mutableStateOf<List<PhoneVoiceOption>?>(null) }
        androidx.compose.runtime.LaunchedEffect(Unit) { voices = state.voice.phone.voices() }
        var open by remember { mutableStateOf(false) }
        val list = voices
        val current = list?.firstOrNull { it.name == state.phoneVoice }?.label ?: "Phone default"
        Box(Modifier.padding(bottom = 12.dp)) {
            Btn(when { list == null -> "Finding phone voices…"; list.isEmpty() -> "No English voice on this phone"; else -> "Phone voice: $current" },
                BtnKind.S, Modifier.fillMaxWidth(), glyph = G.Vol, enabled = !list.isNullOrEmpty()) { haptic(TAP); open = true }
            androidx.compose.material3.DropdownMenu(open, { open = false }) {
                (listOf(PhoneVoiceOption("", "Phone default")) + list.orEmpty()).forEach { o ->
                    androidx.compose.material3.DropdownMenuItem(text = { Text(o.label) }, onClick = {
                        haptic(TICK); open = false; state.changeVoice("Phone voice: ${o.label}") { state.phoneVoice = o.name.ifEmpty { null } }
                        state.say("Good evening. This is how I'll sound.")
                    })
                }
            }
        }
    }
    Box(Modifier.fillMaxWidth().height(1.dp).background(p.line))
    Row(Modifier.fillMaxWidth().padding(top = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text("Speed", style = title)
            Text("How fast replies are read", style = sub)
        }
        Text(SpeechRate.label(state.speechRate), style = monoStyle(13f, p.mut))
    }
    val steps = SpeechRate.STEPS
    var rateFrom by remember { mutableStateOf<Float?>(null) }   // the speed before this drag, for Undo
    Slider(value = steps.indexOf(state.speechRate).coerceAtLeast(0).toFloat(),
        onValueChange = { v -> if (rateFrom == null) rateFrom = state.speechRate; state.speechRate = steps[v.roundToInt().coerceIn(0, steps.lastIndex)] },
        valueRange = 0f..steps.lastIndex.toFloat(), steps = steps.size - 2, onValueChangeFinished = {
            val r0 = rateFrom; rateFrom = null; state.saveVoiceStyle(); state.say("Good evening. This is how I'll sound.")
            if (r0 != null && r0 != state.speechRate) Undo.offer("Speed: ${SpeechRate.label(state.speechRate)}") { state.speechRate = r0; state.saveVoiceStyle() }
        },
        colors = SliderDefaults.colors(thumbColor = p.accent, activeTrackColor = p.accent, inactiveTrackColor = p.s3, activeTickColor = Color.Transparent, inactiveTickColor = Color.Transparent),
        modifier = Modifier.fillMaxWidth().semantics { contentDescription = "Speaking speed, ${SpeechRate.label(state.speechRate)}" },
        thumb = { Box(Modifier.size(22.dp).clip(RoundedCornerShape(50)).background(p.accent)) })
    Box(Modifier.fillMaxWidth().padding(top = 6.dp).height(1.dp).background(p.line))
    Text("Answers", Modifier.padding(top = 12.dp), style = title)
    Text(when (state.answerLength) {
        AnswerLength.Short -> "A sentence or three, the answer first."
        AnswerLength.Normal -> "As long as the question needs."
        AnswerLength.Detailed -> "The reasoning and specifics too."
    } + " Typed and spoken questions.", style = sub)
    val lengths = AnswerLength.values().toList()
    Seg(lengths.map { it.label }, lengths.indexOf(state.answerLength), Modifier.padding(top = 6.dp)) { i ->
        haptic(TICK); if (lengths[i] != state.answerLength) state.changeVoice("Answers: ${lengths[i].label}") { state.answerLength = lengths[i] }
    }
}

// Undo (Undo.kt) for Appearance: everything it sets, put back as it was before the change
private fun AppState.changeLook(words: String, change: () -> Unit) {
    val hue0 = hue; val disc0 = disc; val you0 = materialYou; val glow0 = glow; val amoled0 = amoled; val dim0 = dim
    change(); saveLook()
    Undo.offer(words) { hue = hue0; disc = disc0; materialYou = you0; glow = glow0; amoled = amoled0; dim = dim0; saveLook() }
}

// and for the speaking voice, speed and answer length
private fun AppState.changeVoice(words: String, change: () -> Unit) {
    val src0 = voiceSource; val voice0 = phoneVoice; val rate0 = speechRate; val len0 = answerLength
    change(); saveVoiceStyle()
    Undo.offer(words) { voiceSource = src0; phoneVoice = voice0; speechRate = rate0; answerLength = len0; saveVoiceStyle() }
}
