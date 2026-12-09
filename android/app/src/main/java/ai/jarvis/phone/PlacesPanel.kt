package ai.jarvis.phone

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch

// You → Places: save where you are as a place, name it, pick what kind it is, leave it a note, and choose whether arriving
// there gives a quiet heads-up. Location is read only on this phone and never sent anywhere.

private val KINDS = PlaceKind.entries.toList()
private val SIZE_NAMES = listOf("Small", "Medium", "Large")

@Composable
fun PlacesPanel(modifier: Modifier = Modifier) {
    val ctx = LocalContext.current
    val p = LocalPalette.current
    val haptic = rememberHaptics()
    val scope = rememberCoroutineScope()
    val v = Places.version
    val places = remember(v) { Places.all(ctx) }
    val here = remember(v) { Places.here(ctx)?.first?.id }
    var editing by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var msg by remember { mutableStateOf<String?>(null) }
    var perms by remember { mutableIntStateOf(0) }
    val canLocate = remember(perms) { PlaceWatch.canLocate(ctx) }
    val always = remember(perms) { PlaceWatch.inBackground(ctx) }

    fun addHere() {
        scope.launch {
            busy = true; msg = null
            val fix = PlaceWatch.fixNow(ctx)
            busy = false
            if (fix == null) { msg = "Couldn't find where you are. Turn on location and try again."; return@launch }
            val (name, kind) = PlaceMath.suggestName(Places.all(ctx))
            val pl = Place(java.util.UUID.randomUUID().toString().take(8), name, kind, fix.latitude, fix.longitude)
            Places.upsert(ctx, pl); Places.feed(ctx, fix)
            editing = pl.id
        }
    }
    val askNow = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { got -> perms++; if (got.values.any { it }) addHere() else msg = "Jarvis needs location to know where you are." }
    // on Android 11 and later this opens the app's location page, where "Allow all the time" is
    val askAlways = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { perms++; PlaceWatch.sync(ctx) }

    Panel("PLC-07", "Places", modifier, status = when { places.isEmpty() -> "None yet"; always -> "Heads-up on"; else -> "In the app" },
        statusColor = if (always && places.isNotEmpty()) Good else p.mut) {
        Text(if (places.isEmpty()) "Save the places you go. When you're at one, Home shows what matters there: your grocery list at the store, the drive home at work. Where you are stays on this phone."
            else "When you're at one of these, Home shows a card for it. Where you are stays on this phone.",
            Modifier.padding(bottom = 8.dp), style = TextStyle(fontSize = 12.5.sp, lineHeight = 17.sp, color = p.mut))
        places.forEach { pl ->
            PlaceRow(pl, here == pl.id, editing == pl.id, onTap = { haptic(TICK); editing = if (editing == pl.id) null else pl.id },
                onMoveHere = {
                    scope.launch {
                        val fix = PlaceWatch.fixNow(ctx) ?: run { msg = "Couldn't find where you are."; return@launch }
                        Places.upsert(ctx, pl.copy(lat = fix.latitude, lon = fix.longitude)); Places.feed(ctx, fix); msg = "${pl.name} moved to where you are."
                    }
                },
                onDelete = { haptic(REJECT); Places.remove(ctx, pl.id); editing = null })
        }
        Column(Modifier.padding(top = 10.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Btn(if (busy) "Finding you…" else "Save where I am", BtnKind.S, Modifier.fillMaxWidth(), glyph = G.Plus, enabled = !busy) {
                haptic(TAP)
                if (canLocate) addHere() else askNow.launch(arrayOf(android.Manifest.permission.ACCESS_FINE_LOCATION, android.Manifest.permission.ACCESS_COARSE_LOCATION))
            }
            if (places.isNotEmpty() && canLocate && !always) {
                Text("For a heads-up when you arrive with Jarvis closed, allow location all the time. Without it, the card shows when you open the app.",
                    style = TextStyle(fontSize = 12.5.sp, lineHeight = 17.sp, color = p.mut))
                Btn("Allow all the time", BtnKind.G, Modifier.fillMaxWidth(), glyph = G.Pin) { haptic(TAP); askAlways.launch(android.Manifest.permission.ACCESS_BACKGROUND_LOCATION) }
            }
            msg?.let { Text(it, style = TextStyle(fontSize = 12.5.sp, color = p.mut)) }
        }
    }
}

@Composable
private fun PlaceRow(pl: Place, isHere: Boolean, open: Boolean, onTap: () -> Unit, onMoveHere: () -> Unit, onDelete: () -> Unit) {
    val ctx = LocalContext.current
    val p = LocalPalette.current
    val haptic = rememberHaptics()
    fun put(x: Place) = Places.upsert(ctx, x)
    Column {
        Box(Modifier.fillMaxWidth().height(1.dp).background(p.line))
        Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).tap(scale = 0.98f, onClick = onTap).padding(vertical = 8.dp)
            .semantics { contentDescription = "${pl.name}, ${pl.kind.label}" + (if (isHere) ", you're here" else "") + if (open) ". Close" else ". Edit" },
            verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(34.dp).clip(RoundedCornerShape(10.dp)).background(p.s3), contentAlignment = Alignment.Center) { Glyph(placeGlyph(pl.kind), if (isHere) p.accent else p.mut, 18.dp) }
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) {
                Text(pl.name, style = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.Medium, color = p.ink), maxLines = 1)
                Text(listOfNotNull(pl.kind.label, SIZE_NAMES.getOrNull(PlaceMath.RADII.indexOf(pl.radiusM))?.lowercase()?.let { "$it area" }, if (pl.notify) "heads-up" else null).joinToString(" · "),
                    style = TextStyle(fontSize = 12.5.sp, color = p.mut), maxLines = 1)
            }
            if (isHere) Chip("Here", Good)
            Glyph(if (open) G.X else G.Chev, p.mut, 16.dp, Modifier.padding(start = 8.dp))
        }
        if (open) Column(Modifier.padding(bottom = 12.dp)) {
            var name by remember(pl.id) { mutableStateOf(pl.name) }
            var note by remember(pl.id) { mutableStateOf(pl.note) }
            Field(name, { name = it.take(40); if (name.isNotBlank()) put(pl.copy(name = name.trim())) }, "Name", TextStyle(fontSize = 15.sp))
            Spacer(Modifier.height(10.dp))
            Text("KIND", style = monoStyle(10.5f, p.mut, track = 0.08f))
            Seg(KINDS.map { it.label }, KINDS.indexOf(pl.kind)) { i -> put(pl.copy(kind = KINDS[i])) }
            Text("AREA", style = monoStyle(10.5f, p.mut, track = 0.08f))
            Seg(SIZE_NAMES, PlaceMath.RADII.indexOf(pl.radiusM).takeIf { it >= 0 } ?: 1) { i -> put(pl.copy(radiusM = PlaceMath.RADII[i])) }
            Field(note, { note = it.take(160); put(pl.copy(note = note.trim())) }, "A note for when you're here", TextStyle(fontSize = 15.sp))
            SetRow("Heads-up when I arrive", "A quiet notification with this place's card, if there's a note or a list in it.", pl.notify, first = true) { haptic(TICK); put(pl.copy(notify = it)) }
            Row(Modifier.fillMaxWidth().padding(top = 6.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Btn("Move here", BtnKind.S, Modifier.weight(1f), glyph = G.Pin, onClick = onMoveHere)
                Btn("Delete", BtnKind.D, Modifier.weight(1f), glyph = G.Trash, onClick = onDelete)
            }
        }
    }
}
