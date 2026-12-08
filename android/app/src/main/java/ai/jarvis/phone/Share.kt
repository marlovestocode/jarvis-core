package ai.jarvis.phone

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

// Share to Jarvis: a link, some text or a photo sent from any app's share sheet. ShareActivity takes it in (a see-through
// activity that only reads the intent), keeps it in memory, and opens Jarvis. Nothing goes to the PC until the app is unlocked
// and you pick what to do with it on the sheet: summarize it, ask about it, or save it to the "Saved" list. A photo is copied
// to this app's cache only until it is sent or dismissed.

/** What was shared. [url] is set for a link; [file] for a photo (a private cache copy); [from] is the sending app's name. */
data class Shared(val kind: Kind, val text: String, val title: String = "", val url: String? = null, val file: File? = null, val from: String = "") {
    enum class Kind { Link, Text, Photo }
}

object Share {
    /** Waiting for the sheet (Shell shows it once the app is unlocked). */
    var pending by mutableStateOf<Shared?>(null)
    const val SAVED_LIST = "Saved"
    private const val TEXT_MAX = 2000   // what the PC's /api/chat takes (server.js TEXT_MAX)
    private const val ITEM_MAX = 200    // one list item (lists/store.js MAX_ITEM)
    private val URL = Regex("""https?://[^\s<>"']+""", RegexOption.IGNORE_CASE)

    /**
     * Shared text → a link when it is a web address, alone or with a few words around it (Chrome sends the address, many apps
     * send "Title https://..."); otherwise plain text. Null when there is nothing in it.
     */
    fun fromText(text: String?, subject: String?, from: String = ""): Shared? {
        val t = text?.trim().orEmpty()
        val s = subject?.trim().orEmpty()
        if (t.isEmpty()) return null
        val m = URL.find(t)
        if (m != null) {
            val url = m.value.trimEnd('.', ',', ')', ']', '!', '?', ';', ':')
            val rest = (t.removeRange(m.range)).trim().trim('-', '–', '—', '|', ':').trim()
            // a long piece of writing that happens to hold a link is still text
            if (rest.length <= 160) return Shared(Shared.Kind.Link, t, title = s.ifEmpty { rest }.take(160), url = url, from = from)
        }
        return Shared(Shared.Kind.Text, t, title = s.take(160), from = from)
    }

    /** The chat message for "Summarize". */
    fun summarize(s: Shared): String = when (s.kind) {
        Shared.Kind.Link -> "Summarize this page for me" + (if (s.title.isNotEmpty()) " (\"${s.title}\")" else "") + ": ${s.url}"
        else -> fit("Summarize this for me:\n\n", s.text)
    }

    /** The chat message for a question about a link or text. */
    fun ask(s: Shared, question: String): String {
        val q = question.trim().ifEmpty { "What is this?" }
        return when (s.kind) {
            Shared.Kind.Link -> "$q\n\nAbout this page" + (if (s.title.isNotEmpty()) " (\"${s.title}\")" else "") + ": ${s.url}"
            else -> fit("$q\n\nAbout this text:\n\n", s.text)
        }
    }

    /** One line for the Saved list: "Title — https://..." for a link, the first 200 characters on one line for text. */
    fun item(s: Shared): String {
        val one = { x: String -> x.replace(Regex("\\s+"), " ").trim() }
        if (s.kind == Shared.Kind.Link) {
            val url = s.url.orEmpty()
            val title = one(s.title)
            val room = ITEM_MAX - url.length - 3
            return if (title.isEmpty() || room < 12) url.take(ITEM_MAX) else "${ellipsize(title, room)} — $url"
        }
        return ellipsize(one(s.text), ITEM_MAX)
    }

    private fun fit(head: String, body: String) = head + ellipsize(body.trim(), TEXT_MAX - head.length)
    private fun ellipsize(s: String, max: Int) = if (s.length <= max) s else s.take(max - 1).trimEnd() + "…"

    /** The sending app's name, from the activity's referrer ("android-app://com.android.chrome" → "Chrome"); empty if unknown. */
    fun appName(ctx: Context, referrer: Uri?): String {
        val pkg = referrer?.takeIf { it.scheme == "android-app" }?.host ?: return ""
        if (pkg == ctx.packageName) return ""
        return runCatching { ctx.packageManager.getApplicationLabel(ctx.packageManager.getApplicationInfo(pkg, 0)).toString() }.getOrDefault("")
    }

    /** The cache copy of a shared photo; one at a time, replaced by the next share. */
    fun photoFile(ctx: Context) = File(File(ctx.cacheDir, "shared").apply { mkdirs() }, "photo")

    /** Done with what was shared: forget it and delete any photo copy. */
    fun clear() { pending?.file?.delete(); pending = null }
}

/**
 * The share target. It has no screen of its own (the see-through Quick theme): it reads what was shared, copies a photo
 * into the cache while it still has permission to read it, then hands over to MainActivity and closes.
 */
class ShareActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val i = intent
        val from = Share.appName(this, referrer)
        if (i?.action != Intent.ACTION_SEND) return done(null)
        val stream = if (android.os.Build.VERSION.SDK_INT >= 33) i.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
            else @Suppress("DEPRECATION") (i.getParcelableExtra(Intent.EXTRA_STREAM) as? Uri)
        if (i.type?.startsWith("image/") == true && stream != null) {
            val ctx = applicationContext
            Thread {
                val f = Share.photoFile(ctx)
                val ok = runCatching { copyCapped(stream, f, 30L shl 20) }.getOrDefault(false)
                val s = if (ok) Shared(Shared.Kind.Photo, i.getStringExtra(Intent.EXTRA_TEXT).orEmpty().trim(), file = f, from = from) else { f.delete(); null }
                runOnUiThread { done(s) }
            }.start()
        } else done(Share.fromText(i.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString(), i.getStringExtra(Intent.EXTRA_SUBJECT), from))
    }

    /** Copies at most [max] bytes; false when the photo is bigger than that or can't be read. */
    private fun copyCapped(uri: Uri, to: File, max: Long): Boolean {
        val input = contentResolver.openInputStream(uri) ?: return false
        input.use { src ->
            to.outputStream().use { out ->
                val buf = ByteArray(64 * 1024)
                var total = 0L
                while (true) {
                    val n = src.read(buf)
                    if (n < 0) break
                    total += n
                    if (total > max) return false
                    out.write(buf, 0, n)
                }
            }
        }
        return to.length() > 0
    }

    private fun done(s: Shared?) {
        if (s == null) android.widget.Toast.makeText(this, "Jarvis can take a link, some text or a photo.", android.widget.Toast.LENGTH_SHORT).show()
        else {
            Share.pending?.file?.takeIf { it != s.file }?.delete()
            Share.pending = s
            startActivity(Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }
        finish()
    }
}

/**
 * The sheet for something shared, over whatever screen is open. Shell shows it only while unlocked, so a share made while
 * Jarvis is locked waits for the fingerprint. [toChat] opens the chat, where the answer arrives.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ShareSheet(state: AppState, toChat: () -> Unit, toList: (String) -> Unit) {
    val s = Share.pending
    val p = LocalPalette.current
    val haptic = rememberHaptics()
    val ctx = LocalContext.current
    val scope = androidx.compose.runtime.rememberCoroutineScope()
    var question by remember(s) { mutableStateOf("") }
    var asking by remember(s) { mutableStateOf(false) }
    var thumb by remember(s) { mutableStateOf<ImageBitmap?>(null) }
    LaunchedEffect(s) {
        val f = s?.file ?: return@LaunchedEffect
        thumb = withContext(Dispatchers.Default) { runCatching { photoThumb(ctx, Uri.fromFile(f), 640) }.getOrNull() }
    }
    val close = { haptic(TAP); Share.clear() }
    Scrim(s != null) { close() }
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.BottomCenter) {
        AnimatedVisibility(s != null, enter = slideInVertically(tween(420)) { it } + fadeIn(tween(300)), exit = slideOutVertically(tween(320)) { it } + fadeOut(tween(240))) {
            val item = s ?: Shared(Shared.Kind.Text, "")
            val shape = RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp)
            Column(Modifier.fillMaxWidth().clip(shape).background(Brush.verticalGradient(listOf(p.s2, p.bg))).border(1.dp, p.line2, shape)
                .clickable(remember { MutableInteractionSource() }, null) {}
                .navigationBarsPadding().imePadding().padding(start = 20.dp, end = 20.dp, top = 18.dp, bottom = 16.dp)) {
                Label(if (item.from.isNotEmpty()) "Shared from ${item.from}" else "Shared with Jarvis", color = p.accentSoft)
                Spacer(Modifier.height(10.dp))
                when (item.kind) {
                    Shared.Kind.Photo -> {
                        val t = thumb
                        Box(Modifier.fillMaxWidth().heightIn(max = 220.dp).clip(RoundedCornerShape(18.dp)).background(p.s1).border(0.6.dp, p.line, RoundedCornerShape(18.dp))
                            .semantics { contentDescription = "The shared photo" }, contentAlignment = Alignment.Center) {
                            if (t != null) Image(t, null, Modifier.fillMaxWidth().heightIn(max = 220.dp), contentScale = ContentScale.Fit)
                            else Text("Opening the photo…", Modifier.padding(28.dp), style = MaterialTheme.typography.labelMedium.copy(color = Faint))
                        }
                        if (item.text.isNotEmpty()) { Spacer(Modifier.height(8.dp)); Text(item.text, style = MaterialTheme.typography.bodySmall.copy(color = Muted), maxLines = 2, overflow = TextOverflow.Ellipsis) }
                    }
                    Shared.Kind.Link -> {
                        if (item.title.isNotEmpty()) Text(item.title, style = MaterialTheme.typography.titleMedium.copy(color = Ink), maxLines = 2, overflow = TextOverflow.Ellipsis)
                        Text(hostOf(item.url.orEmpty()), style = MaterialTheme.typography.labelMedium.copy(color = p.accentSoft), maxLines = 1)
                    }
                    Shared.Kind.Text -> Text(item.text, style = MaterialTheme.typography.bodyMedium.copy(color = Ink), maxLines = 5, overflow = TextOverflow.Ellipsis)
                }
                Spacer(Modifier.height(14.dp))
                // one question at a time (the PC answers one per phone): wait for the answer in progress
                val busy = state.thinking
                if (busy) { Text("Jarvis is still answering. This is ready when he's done.", style = MaterialTheme.typography.labelMedium.copy(color = Muted)); Spacer(Modifier.height(10.dp)) }
                val send = { q: String ->
                    haptic(CONFIRM)
                    if (item.kind == Shared.Kind.Photo) {
                        val f = item.file
                        Share.pending = null   // keep the file until the photo is read, then delete it
                        toChat()
                        if (f != null) scope.launch { sharedPhoto(ctx, state, f)?.let { (jpeg, small) -> state.askPhoto(jpeg, small, q) } }
                    } else { Share.clear(); toChat(); state.send(q) }
                }
                if (asking) {
                    Field(question, { question = it.take(400) }, if (item.kind == Shared.Kind.Photo) "What do you want to know about it?" else "Ask Jarvis about it",
                        MaterialTheme.typography.bodyLarge, keyboard = KeyboardOptions(imeAction = ImeAction.Send),
                        onDone = { if (question.isNotBlank() && !busy) send(if (item.kind == Shared.Kind.Photo) question.trim() else Share.ask(item, question)) })
                    Spacer(Modifier.height(10.dp))
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Action("Ask", p.accent, question.isNotBlank() && !busy) { send(if (item.kind == Shared.Kind.Photo) question.trim() else Share.ask(item, question)) }
                        Action("Back", Muted) { haptic(TAP); asking = false }
                    }
                } else FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    when (item.kind) {
                        Shared.Kind.Photo -> {
                            Action("What's this?", p.accent, !busy) { send(item.text) }
                            Action("Ask about it", p.accentSoft) { haptic(TAP); asking = true }
                            if (!state.resident) Action("Read as a receipt", Good) {
                                haptic(CONFIRM)
                                val f = item.file
                                Share.pending = null
                                if (f != null) scope.launch { sharedPhoto(ctx, state, f)?.let { (jpeg, _) -> state.readReceipt(jpeg) } }
                                toList(WidgetSnapshot.groceryList(state.lists.map { it.name }).orEmpty())
                            }
                        }
                        else -> {
                            Action("Summarize", p.accent, !busy) { send(Share.summarize(item)) }
                            Action("Ask about it", p.accentSoft) { haptic(TAP); asking = true }
                            Action("Save for later", Good) { haptic(CONFIRM); val line = Share.item(item); Share.clear(); state.saveShared(Share.SAVED_LIST, line) }
                        }
                    }
                    Action("Dismiss", Muted) { close() }
                }
            }
        }
    }
}

@Composable
private fun Action(text: String, color: androidx.compose.ui.graphics.Color, enabled: Boolean = true, onClick: () -> Unit) {
    val c = if (enabled) color else Faint
    Text(text, Modifier.tap(enabled, kind = null) { onClick() }.clip(RoundedCornerShape(50)).background(c.copy(alpha = 0.12f))
        .border(0.6.dp, c.copy(alpha = 0.45f), RoundedCornerShape(50)).padding(horizontal = 16.dp, vertical = 11.dp),
        style = MaterialTheme.typography.labelLarge.copy(color = if (enabled) Ink else Faint), maxLines = 1)
}

/** The cached photo as the PC takes it (Photo.kt) plus the chat's thumbnail, then the cache copy is deleted. Null (and a toast)
 *  when it can't be opened. */
private suspend fun sharedPhoto(ctx: Context, state: AppState, f: File): Pair<String, ImageBitmap?>? {
    val r = withContext(Dispatchers.Default) {
        runCatching { val u = Uri.fromFile(f); photoJpeg(ctx, u)?.let { it to photoThumb(ctx, u) } }.getOrNull()
    }
    f.delete()
    if (r == null) state.toast("That photo could not be opened.")
    return r
}

/** "https://www.example.com/a/b" → "example.com". */
internal fun hostOf(url: String): String = runCatching { Uri.parse(url).host }.getOrNull()?.removePrefix("www.")?.ifEmpty { null } ?: url.take(60)
