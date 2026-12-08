package ai.jarvis.phone

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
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
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch

/**
 * You > Backup (Backup.kt): save settings, the look, places and reminders to a file, or bring them back from one.
 * Saving asks for a passphrase first, then where to put the file; restoring asks for the file first, then its passphrase.
 */
@Composable
fun BackupPanel(state: AppState, modifier: Modifier = Modifier) {
    val ctx = LocalContext.current
    val p = LocalPalette.current
    val haptic = rememberHaptics()
    val scope = rememberCoroutineScope()
    var mode by remember { mutableStateOf<String?>(null) }   // "save", "restore" or null
    var file by remember { mutableStateOf<android.net.Uri?>(null) }
    var pass by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var msg by remember { mutableStateOf<Pair<String, Boolean>?>(null) }   // words, and whether it went well
    var tick by remember { mutableIntStateOf(0) }
    val last = remember(tick) { Backup.lastSaved(ctx) }
    val now = remember(tick, Places.version) { Backup.current(ctx) }

    fun done(words: String, ok: Boolean) { msg = words to ok; busy = false; if (ok) { mode = null; pass = ""; file = null }; tick++; haptic(if (ok) TICK else REJECT) }

    val saveTo = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/octet-stream")) { uri ->
        if (uri == null) return@rememberLauncherForActivityResult
        busy = true; msg = null
        scope.launch {
            val chars = pass.toCharArray()
            runCatching { Backup.save(ctx, uri, chars) }
                .onSuccess { done("Saved ${it.words()}. Keep the passphrase somewhere safe: without it the file can't be opened.", true) }
                .onFailure { done("Couldn't save there. Try another folder.", false) }
            chars.fill(' ')
        }
    }
    val pick = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri == null) return@rememberLauncherForActivityResult
        file = uri; mode = "restore"; pass = ""; msg = null
    }

    Panel("BAK-08", "Backup", modifier, status = if (last > 0) ago(last).let { if (it == "now") "Saved just now" else "Saved $it ago" } else "Not saved yet", statusColor = if (last > 0) Good else p.mut) {
        Text("Your look, voice, feel, gestures, nudges, places and reminders, in one file you keep. Use it after a reinstall or on a new phone: pair with your PC first, then restore.",
            style = TextStyle(fontSize = 13.5.sp, lineHeight = 19.sp, color = p.mut))
        Text("This phone now: ${now.words()}", Modifier.padding(top = 8.dp), style = monoStyle(12f, p.mut))

        when (mode) {
            "save" -> Column(Modifier.padding(top = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                PassField(pass, "Passphrase for this backup") { pass = it }
                Text("The file holds your places and home, so it's locked with this. Jarvis can't recover it for you.",
                    style = TextStyle(fontSize = 12.5.sp, lineHeight = 17.sp, color = p.mut))
                Btn(if (busy) "Saving…" else "Choose where to save", BtnKind.P, Modifier.fillMaxWidth(), glyph = G.Check,
                    enabled = !busy && pass.length >= BackupFile.MIN_PASS) { haptic(TAP); saveTo.launch(BackupFile.fileName(java.time.LocalDate.now())) }
                if (pass.isNotEmpty() && pass.length < BackupFile.MIN_PASS) Text("At least ${BackupFile.MIN_PASS} characters.", style = monoStyle(12f, Warn))
                Btn("Cancel", BtnKind.G, Modifier.fillMaxWidth()) { mode = null; pass = "" }
            }
            "restore" -> Column(Modifier.padding(top = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                PassField(pass, "Passphrase you saved it with") { pass = it }
                Text("Restoring replaces this phone's settings, places and reminders with the ones in the file. Chats, your PC pairing and anything kept on your PC aren't touched.",
                    style = TextStyle(fontSize = 12.5.sp, lineHeight = 17.sp, color = p.mut))
                Btn(if (busy) "Restoring…" else "Restore", BtnKind.P, Modifier.fillMaxWidth(), glyph = G.Refresh, enabled = !busy && pass.isNotEmpty() && file != null) {
                    haptic(TAP)
                    val uri = file ?: return@Btn
                    busy = true; msg = null
                    scope.launch {
                        val chars = pass.toCharArray()
                        runCatching { Backup.restore(ctx, state, uri, chars) }
                            .onSuccess { done("Restored ${it.words()}.", true) }
                            .onFailure { e -> done((e as? BackupFile.Problem)?.message ?: "Couldn't read that file.", false) }
                        chars.fill(' ')
                    }
                }
                Btn("Cancel", BtnKind.G, Modifier.fillMaxWidth()) { mode = null; pass = ""; file = null }
            }
            else -> Column(Modifier.padding(top = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Btn("Save a backup", BtnKind.S, Modifier.fillMaxWidth(), glyph = G.Check) { haptic(TAP); mode = "save"; pass = ""; msg = null }
                Btn("Restore from a backup", BtnKind.S, Modifier.fillMaxWidth(), glyph = G.Refresh) { haptic(TAP); msg = null; pick.launch(arrayOf("*/*")) }
            }
        }
        msg?.let { (words, ok) -> Text(words, Modifier.padding(top = 10.dp), style = TextStyle(fontSize = 13.sp, lineHeight = 18.sp, color = if (ok) Good else Warn)) }
    }
}

@Composable
private fun PassField(value: String, hint: String, onChange: (String) -> Unit) {
    val p = LocalPalette.current
    var show by remember { mutableStateOf(false) }
    val shape = RoundedCornerShape(14.dp)
    Row(Modifier.fillMaxWidth().clip(shape).background(p.s2).border(1.dp, if (value.isNotEmpty()) p.accent.copy(alpha = 0.55f) else p.line2, shape)
        .padding(start = 14.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.weight(1f).heightIn(min = 48.dp), contentAlignment = Alignment.CenterStart) {
            if (value.isEmpty()) Text(hint, style = TextStyle(fontSize = 15.sp, color = p.fnt))
            BasicTextField(value, { onChange(it.take(128)) }, singleLine = true, textStyle = TextStyle(fontSize = 15.sp, color = p.ink), cursorBrush = SolidColor(p.accent),
                visualTransformation = if (show) VisualTransformation.None else PasswordVisualTransformation(),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, autoCorrectEnabled = false),
                modifier = Modifier.fillMaxWidth().semantics { contentDescription = hint })
        }
        Box(Modifier.tap(kind = TICK) { show = !show }.heightIn(min = 48.dp).padding(horizontal = 10.dp), contentAlignment = Alignment.Center) {
            Text(if (show) "Hide" else "Show", style = monoStyle(12f, p.accent))
        }
    }
}
