package ai.jarvis.phone

import androidx.compose.ui.focus.focusRequester
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.ExifInterface
import android.net.Uri
import android.util.Base64
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.Locale

// Grocery prices on the lists (the PC's src/core/prices): each item's best price from the owner's own receipts, the total at each usual
// store, the usual items one tap away, quick-add suggestions, and receipts read by the PC. Every button here does a real action on the PC.

fun usd(v: Double) = String.format(Locale.US, "$%.2f", v)
private fun JSONArray?.objs(): List<JSONObject> = if (this == null) emptyList() else (0 until length()).mapNotNull { optJSONObject(it) }
private fun JSONObject.num(k: String): Double? = if (has(k) && !isNull(k)) optDouble(k).takeIf { !it.isNaN() } else null

data class ItemPrice(val price: Double?, val store: String?, val old: Boolean, val regional: Double?, val unit: String?, val delta: Double?, val pct: Int?, val avg: Double?)
data class Insight(val kind: String, val tone: String, val text: String)
data class StoreTotal(val store: String, val total: Double, val priced: Int, val missing: Int)
data class Usual(val name: String, val count: Int, val due: Boolean, val price: Double?, val store: String?)
data class PricedList(val items: Map<String, ItemPrice>, val stores: List<StoreTotal>, val cheapest: String?, val total: Double, val priced: Int, val estimated: Int, val unknown: Int, val usuals: List<Usual>, val insights: List<Insight>) {
    companion object {
        /** The PC's /api/list answer, or null when that PC has no price book (an older Jarvis). */
        fun parse(j: JSONObject): PricedList? {
            val p = j.optJSONObject("priced") ?: return null
            val items = p.optJSONArray("items").objs().associate { r ->
                val best = r.optJSONObject("best"); val reg = r.optJSONObject("regional"); val ch = r.optJSONObject("change")
                r.optString("text") to ItemPrice(best?.num("price"), best?.optString("store"), best?.optBoolean("old") ?: false, reg?.num("price"), reg?.optString("unit"),
                    ch?.num("delta"), ch?.optInt("pct"), r.optJSONObject("avg")?.num("price"))
            }
            val stores = p.optJSONArray("stores").objs().map { StoreTotal(it.optString("store"), it.optDouble("total", 0.0), it.optInt("priced"), it.optInt("missing")) }
            val usuals = j.optJSONArray("usuals").objs().map { Usual(it.optString("name"), it.optInt("count"), it.optBoolean("due"), it.num("price"), it.optString("store").ifEmpty { null }) }
            val insights = p.optJSONArray("insights").objs().map { Insight(it.optString("kind"), it.optString("tone"), it.optString("text")) }
            return PricedList(items, stores, p.optString("cheapest").ifEmpty { null }.takeIf { !p.isNull("cheapest") }, p.optDouble("total", 0.0), p.optInt("priced"), p.optInt("estimated"), p.optInt("unknown"), usuals, insights)
        }
    }
}
data class PriceHistory(val name: String, val buys: List<Triple<String, Double, String>>, val regional: String?) {
    companion object {
        fun parse(j: JSONObject) = PriceHistory(
            j.optString("name"),
            j.optJSONArray("buys").objs().map { Triple(it.optString("store"), it.optDouble("price"), it.optString("date")) },
            j.optJSONObject("regional")?.let { r -> "${usd(r.optDouble("price"))} per ${r.optString("unit")} (South average, ${r.optString("month")})" },
        )
    }
}
data class ReceiptLine(val text: String, val name: String, val price: String, val qty: Int, val known: Boolean)
data class ReceiptDraft(val store: String, val date: String, val lines: List<ReceiptLine>, val total: Double?) {
    companion object {
        fun parse(j: JSONObject) = ReceiptDraft(
            j.optString("store"), if (j.isNull("date")) "" else j.optString("date"),
            j.optJSONArray("lines").objs().map { ReceiptLine(it.optString("text"), it.optString("name"), String.format(Locale.US, "%.2f", it.optDouble("price")), it.optInt("qty", 1), it.optBoolean("known")) },
            j.num("total"),
        )
    }
}

/** A list on the Do tab, with prices when the PC has them. Tap the header to open it. */
@Composable
fun GroceryListCard(state: AppState, l: ListInfo) {
    val p = LocalPalette.current
    val haptic = rememberHaptics()
    var open by rememberSaveable(l.name) { mutableStateOf(false) }
    var text by rememberSaveable(l.name) { mutableStateOf("") }
    val pr = state.priced[l.name]
    // a widget tap that named this list: open it, and put the cursor in the add box or start the receipt camera
    val addFocus = remember { androidx.compose.ui.focus.FocusRequester() }
    var scanNow by remember { mutableStateOf(false) }
    LaunchedEffect(WidgetNav.list) {
        if (WidgetNav.list != l.name) return@LaunchedEffect
        WidgetNav.list = null
        if (!open) { open = true; state.openList(l.name) }
        when (WidgetNav.listMode) {
            "add" -> { kotlinx.coroutines.delay(350); runCatching { addFocus.requestFocus() } }
            "scan" -> scanNow = true
        }
        WidgetNav.listMode = ""
    }
    Glass(Modifier.fillMaxWidth().animateContentSize()) {
        Row(Modifier.fillMaxWidth().clickable { haptic(TICK); open = !open; if (open) state.openList(l.name) }, verticalAlignment = Alignment.CenterVertically) {
            Icon(Ic.List, p.accentSoft, 20.dp)
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) {
                Text(l.name, style = MaterialTheme.typography.titleMedium)
                if (pr != null && (pr.priced + pr.estimated) > 0) Text(
                    "≈ ${usd(pr.total)}" + (pr.cheapest?.let { " · cheapest at $it" } ?: ""),
                    style = MaterialTheme.typography.labelMedium.copy(color = p.accentSoft),
                )
            }
            Text("${l.count}", style = MaterialTheme.typography.titleMedium.copy(fontFamily = Mono, color = Muted))
        }
        AnimatedVisibility(open) {
            Column(Modifier.padding(top = 12.dp)) {
                state.receipt?.let { ReceiptReview(state, it, l.name); Spacer(Modifier.height(12.dp)) }
                if (state.reading) { Text("Jarvis is reading the receipt… about half a minute.", style = MaterialTheme.typography.bodyMedium.copy(color = p.accentSoft)); Spacer(Modifier.height(10.dp)) }
                UndoBars(state, l.name)
                // what is worth knowing about this list, worked out on the PC from your own prices
                val notes = pr?.insights.orEmpty()
                if (notes.isNotEmpty()) {
                    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(Color.White.copy(alpha = 0.04f)).padding(horizontal = 14.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        for (n in notes) Row(verticalAlignment = Alignment.Top) {
                            Box(Modifier.padding(top = 7.dp)) { Dot(when (n.tone) { "good" -> Good; "warn" -> Warn; "muted" -> Faint; else -> p.accentSoft }, 6.dp) }
                            Spacer(Modifier.width(10.dp))
                            Text(n.text, style = MaterialTheme.typography.bodyMedium.copy(color = if (n.tone == "muted") Muted else Ink))
                        }
                    }
                    Spacer(Modifier.height(12.dp))
                }

                // quick add, with known items offered while typing
                Field(text, { text = it; state.suggest(it) }, "Add items (commas for several)", MaterialTheme.typography.bodyLarge, keyboard = KeyboardOptions(imeAction = ImeAction.Done),
                    onDone = { if (text.isNotBlank()) { haptic(TAP); state.addItems(l.name, text); text = ""; state.suggestions.clear() } }, inner = Modifier.focusRequester(addFocus))
                if (state.suggestions.isNotEmpty() && text.isNotBlank()) {
                    Spacer(Modifier.height(8.dp))
                    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        for (s in state.suggestions.toList()) Chip(s, p.accent) {
                            haptic(TAP)
                            val before = text.substringBeforeLast(',', "").trim()
                            if (before.isNotEmpty()) state.addItems(l.name, before)
                            state.addOne(l.name, s); text = ""
                        }
                    }
                }

                // the usual items not on the list: one tap each, or all that are due
                val usuals = pr?.usuals.orEmpty()
                if (usuals.isNotEmpty()) {
                    Spacer(Modifier.height(14.dp))
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Label("Usual", Modifier.weight(1f), color = Faint)
                        val due = usuals.count { it.due }
                        Text(if (due > 0) "Add $due due" else "Add all", Modifier.clip(RoundedCornerShape(50)).clickable(enabled = state.acting == null) { haptic(CONFIRM); state.addUsual(l.name, all = due == 0) }.padding(horizontal = 10.dp, vertical = 4.dp),
                            style = MaterialTheme.typography.labelMedium.copy(color = p.accentSoft))
                    }
                    Spacer(Modifier.height(6.dp))
                    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        for (u in usuals) Chip(u.name + (u.price?.let { " · ${usd(it)}" } ?: ""), if (u.due) p.accent else Muted, dot = u.due) { haptic(TAP); state.addOne(l.name, u.name) }
                    }
                }

                // the items, each with its best price
                Spacer(Modifier.height(10.dp))
                val items = state.listItems[l.name]
                if (items == null) Text("Loading…", style = MaterialTheme.typography.bodyMedium)
                else if (items.isEmpty()) Text("Empty. Tap a usual item above, or say \"add my usual\".", style = MaterialTheme.typography.bodyMedium)
                for (it in items.orEmpty()) ItemRow(state, l.name, it, pr?.items?.get(it))

                // what the list costs at each usual store
                val stores = pr?.stores.orEmpty().filter { it.priced > 0 }
                if (stores.isNotEmpty()) {
                    Spacer(Modifier.height(12.dp)); HudLine(); Spacer(Modifier.height(10.dp))
                    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        for (s in stores) Pill("${s.store} ${usd(s.total)}" + (if (s.missing > 0) " · ${s.missing} unpriced" else ""), if (s.store == pr?.cheapest) Good else Muted)
                    }
                }

                Spacer(Modifier.height(12.dp))
                ListButtons(state, l.name, hasItems = !items.isNullOrEmpty(), scanNow = scanNow) { scanNow = false }
            }
        }
    }
}

@Composable
private fun ItemRow(state: AppState, list: String, item: String, price: ItemPrice?) {
    val p = LocalPalette.current
    val haptic = rememberHaptics()
    var open by remember(item) { mutableStateOf(false) }
    // the tick draws in first, then the item leaves the list
    var ticked by remember(item) { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    Column(Modifier.fillMaxWidth()) {
        Row(Modifier.fillMaxWidth().padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            // the circle checks it off (bought); the rest of the row opens its prices
            Box(Modifier.size(40.dp).clip(CircleShape).clickable(enabled = !ticked) { Feel.cue(Cue.Check); ticked = true; scope.launch { delay(420); state.checkItem(list, item) } }
                .semantics { contentDescription = "Got $item" }, contentAlignment = Alignment.Center) {
                CheckMorph(ticked, p.accent, 24.dp)
            }
            Spacer(Modifier.width(4.dp))
            Row(Modifier.weight(1f).clip(RoundedCornerShape(12.dp)).clickable { haptic(TICK); open = !open; if (open) state.loadHistory(item) }.padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(item, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f), maxLines = 2, overflow = TextOverflow.Ellipsis)
                when {
                    price?.price != null -> Column(horizontalAlignment = Alignment.End) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            // moved since the last price at that store: ▲ dearer, ▼ cheaper
                            price.delta?.let { d -> Text((if (d > 0) "▲ " else "▼ ") + usd(kotlin.math.abs(d)) + "  ", style = MaterialTheme.typography.labelMedium.copy(fontFamily = Mono, color = if (d > 0) Warn else Good)) }
                            Text(usd(price.price), style = MaterialTheme.typography.bodyLarge.copy(fontFamily = Mono, color = if (price.old) Muted else Ink))
                        }
                        val vsAvg = price.avg?.takeIf { it > 0 }?.let { a -> ((price.price - a) / a * 100).toInt() }
                        Text((price.store ?: "") + (if (price.old) " · old" else "") + (vsAvg?.takeIf { kotlin.math.abs(it) >= 3 }?.let { " · ${if (it < 0) "" else "+"}$it% vs area" } ?: ""),
                            style = MaterialTheme.typography.labelMedium.copy(color = Faint))
                    }
                    price?.regional != null -> Column(horizontalAlignment = Alignment.End) {
                        Text("~${usd(price.regional)}", style = MaterialTheme.typography.bodyLarge.copy(fontFamily = Mono, color = Muted))
                        Text("area avg" + (price.unit?.let { " per $it" } ?: ""), style = MaterialTheme.typography.labelMedium.copy(color = Faint))
                    }
                    else -> Text("—", style = MaterialTheme.typography.bodyMedium.copy(color = Faint))
                }
            }
        }
        AnimatedVisibility(open) {
            val h = state.history[item]
            Column(Modifier.padding(start = 44.dp, bottom = 8.dp)) {
                when {
                    h == null -> Text("Loading…", style = MaterialTheme.typography.labelMedium)
                    h.buys.isEmpty() && h.regional == null -> Text("No price yet. Scan a receipt that has it, or tell Jarvis what it cost.", style = MaterialTheme.typography.labelMedium)
                    else -> {
                        for ((store, v, date) in h.buys.take(8)) Row(Modifier.fillMaxWidth().padding(vertical = 2.dp)) {
                            Text(store, style = MaterialTheme.typography.labelMedium, modifier = Modifier.weight(1f))
                            Text(date, style = MaterialTheme.typography.labelMedium.copy(color = Faint))
                            Spacer(Modifier.width(10.dp))
                            Text(usd(v), style = MaterialTheme.typography.labelMedium.copy(fontFamily = Mono))
                        }
                        h.regional?.let { Text(it, style = MaterialTheme.typography.labelMedium.copy(color = Faint)) }
                    }
                }
            }
        }
    }
}

// "Got milk · Undo" after a check-off, and "Saved 12 prices · Undo" after a receipt; each goes after a few seconds
@Composable
private fun UndoBars(state: AppState, list: String) {
    val p = LocalPalette.current
    val haptic = rememberHaptics()
    val c = state.checked
    LaunchedEffect(c) { if (c != null) { delay(6000); if (state.checked == c) state.checked = null } }
    val r = state.savedReceipt
    LaunchedEffect(r) { if (r != null) { delay(10000); if (state.savedReceipt == r) state.savedReceipt = null } }
    if (c != null && c.first == list) UndoBar("Got ${c.second}", p.accentSoft) { haptic(TAP); state.uncheck() }
    if (r != null) UndoBar(r.second, p.accentSoft) { haptic(TAP); state.undoReceipt(list) }
}

@Composable
private fun UndoBar(text: String, color: Color, onUndo: () -> Unit) {
    Row(Modifier.fillMaxWidth().padding(bottom = 10.dp).clip(RoundedCornerShape(14.dp)).background(Color.White.copy(alpha = 0.05f)).padding(horizontal = 14.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(text, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
        Text("Undo", Modifier.clip(RoundedCornerShape(50)).clickable(onClick = onUndo).padding(horizontal = 10.dp, vertical = 4.dp), style = MaterialTheme.typography.labelMedium.copy(color = color))
    }
}

@Composable
fun Chip(text: String, color: Color, dot: Boolean = false, onClick: () -> Unit) {
    Row(Modifier.clip(RoundedCornerShape(50)).background(color.copy(alpha = 0.10f)).border(0.6.dp, color.copy(alpha = 0.40f), RoundedCornerShape(50)).clickable(onClick = onClick).padding(horizontal = 12.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically) {
        if (dot) { Dot(color, 6.dp); Spacer(Modifier.width(6.dp)) }
        Text("+ $text", style = MaterialTheme.typography.labelLarge.copy(color = Ink), maxLines = 1)
    }
}

// Scan a receipt with the camera, or pick a photo of one; and clear the list (which asks for the fingerprint first)
@Composable
private fun ListButtons(state: AppState, list: String, hasItems: Boolean, scanNow: Boolean = false, scanned: () -> Unit = {}) {
    val p = LocalPalette.current
    val haptic = rememberHaptics()
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var shot by remember { mutableStateOf<File?>(null) }
    fun send(uri: Uri, temp: File?) {
        scope.launch {
            val b64 = withContext(Dispatchers.Default) { runCatching { receiptJpeg(ctx, uri) }.getOrNull() }
            temp?.delete()   // the photo never stays on the phone
            if (b64 == null) state.note = "That photo could not be opened." else state.readReceipt(b64)
        }
    }
    val camera = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { ok ->
        val f = shot; shot = null
        if (ok && f != null) send(FileProvider.getUriForFile(ctx, "${ctx.packageName}.receipts", f), f) else f?.delete()
    }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri -> if (uri != null) send(uri, null) }
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        val scan = {
            if (!state.reading) {
                haptic(TAP)
                val dir = File(ctx.cacheDir, "receipts").apply { mkdirs() }
                val f = File(dir, "receipt.jpg").apply { delete() }
                shot = f
                camera.launch(FileProvider.getUriForFile(ctx, "${ctx.packageName}.receipts", f))
            }
        }
        LaunchedEffect(scanNow) { if (scanNow && !state.resident) { scanned(); scan() } }
        if (!state.resident) Chip("Scan receipt", p.accent) { scan() }
        if (!state.resident) Chip("From photos", Muted) { if (!state.reading) { haptic(TAP); picker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) } }
        Spacer(Modifier.weight(1f))
        if (hasItems) Text("Clear list", Modifier.clip(RoundedCornerShape(50)).clickable(enabled = state.acting == null) { haptic(TAP); state.clearList(list) }.padding(horizontal = 6.dp, vertical = 6.dp),
            style = MaterialTheme.typography.labelMedium.copy(color = Warn))
    }
}

// The receipt as the PC read it: fix the store, names and prices, drop a wrong line, then save. Nothing is kept until Save.
@Composable
private fun ReceiptReview(state: AppState, d: ReceiptDraft, list: String) {
    val p = LocalPalette.current
    val haptic = rememberHaptics()
    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(p.accent.copy(alpha = 0.06f)).border(0.6.dp, p.accent.copy(alpha = 0.35f), RoundedCornerShape(18.dp)).padding(12.dp)) {
        Label("Check the receipt", color = p.accentSoft)
        Spacer(Modifier.height(8.dp))
        Field(d.store, { state.receipt = d.copy(store = it) }, "Store, like Walmart", MaterialTheme.typography.bodyLarge)
        if (d.date.isNotEmpty()) Text(d.date, Modifier.padding(top = 6.dp, start = 4.dp), style = MaterialTheme.typography.labelMedium.copy(color = Faint))
        Spacer(Modifier.height(8.dp))
        d.lines.forEachIndexed { i, line ->
            Row(Modifier.fillMaxWidth().padding(vertical = 3.dp), verticalAlignment = Alignment.CenterVertically) {
                Field(line.name, { v -> state.receipt = d.copy(lines = d.lines.toMutableList().also { it[i] = line.copy(name = v) }) }, line.text.ifEmpty { "Item" }, MaterialTheme.typography.bodyMedium, Modifier.weight(1f))
                Spacer(Modifier.width(6.dp))
                Field(line.price, { v -> state.receipt = d.copy(lines = d.lines.toMutableList().also { it[i] = line.copy(price = v.filter { c -> c.isDigit() || c == '.' }.take(7)) }) }, "0.00",
                    MaterialTheme.typography.bodyMedium.copy(fontFamily = Mono), Modifier.width(96.dp), keyboard = KeyboardOptions(keyboardType = KeyboardType.Decimal))
                Text("✕", Modifier.clip(CircleShape).clickable { haptic(TICK); state.receipt = d.copy(lines = d.lines.filterIndexed { j, _ -> j != i }) }.padding(10.dp), style = MaterialTheme.typography.labelLarge.copy(color = Faint))
            }
        }
        val sum = d.lines.sumOf { it.price.toDoubleOrNull() ?: 0.0 }
        Spacer(Modifier.height(6.dp))
        Text("${d.lines.size} items · ${usd(sum)}" + (d.total?.let { t -> if (kotlin.math.abs(t - sum) > 0.05) " · receipt says ${usd(t)} (tax or a missed line?)" else "" } ?: ""),
            style = MaterialTheme.typography.labelMedium.copy(color = Muted))
        Spacer(Modifier.height(10.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            val ok = d.store.isNotBlank() && d.lines.any { it.name.isNotBlank() && it.price.toDoubleOrNull() != null }
            Chip("Save prices", if (ok) Good else Faint) { if (ok && state.acting == null) { haptic(CONFIRM); state.saveReceipt(d, list) } }
            Chip("Cancel", Muted) { haptic(TAP); state.receipt = null }
        }
    }
}

// A photo → a JPEG of at most 1600 px on its long side and under 1.4 MB, turned upright, as base64 (the PC takes 1.5 MB at most)
private fun receiptJpeg(ctx: Context, uri: Uri): String? {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    ctx.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
    val long = maxOf(bounds.outWidth, bounds.outHeight)
    if (long <= 0) return null
    var sample = 1
    while (long / (sample * 2) >= 1600) sample *= 2
    val raw = ctx.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = sample }) } ?: return null
    val turn = ctx.contentResolver.openInputStream(uri)?.use {
        when (ExifInterface(it).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)) {
            ExifInterface.ORIENTATION_ROTATE_90 -> 90f; ExifInterface.ORIENTATION_ROTATE_180 -> 180f; ExifInterface.ORIENTATION_ROTATE_270 -> 270f; else -> 0f
        }
    } ?: 0f
    val scale = minOf(1f, 1600f / maxOf(raw.width, raw.height))
    val m = Matrix().apply { if (scale < 1f) postScale(scale, scale); if (turn != 0f) postRotate(turn) }
    val bmp = if (scale < 1f || turn != 0f) Bitmap.createBitmap(raw, 0, 0, raw.width, raw.height, m, true) else raw
    var q = 85
    var bytes: ByteArray
    do {
        val out = ByteArrayOutputStream()
        bmp.compress(Bitmap.CompressFormat.JPEG, q, out)
        bytes = out.toByteArray(); q -= 10
    } while (bytes.size > 1_400_000 && q >= 35)
    return if (bytes.size > 1_500_000) null else Base64.encodeToString(bytes, Base64.NO_WRAP)
}
