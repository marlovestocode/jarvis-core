package ai.jarvis.phone

import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import com.google.android.gms.auth.api.phone.SmsRetriever
import com.google.android.gms.common.api.CommonStatusCodes
import com.google.android.gms.common.api.Status
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

// Borrowing the phone mid-task (docs/superpowers/specs/2026-12-08-phone-borrow-design.md): a task on the PC waits for one thing
// from this phone. The request card on the Agent screen says, in the app's own words, what is asked and what will be sent; the
// model's reason is shown only as a quote. Nothing is read in the background: a texted code comes through Google's SMS User Consent
// prompt ("Allow Jarvis to read this one message?", no READ_SMS), a photo is taken or picked by him, the location is one fix taken
// when he taps, and every answer goes only after his fingerprint (State.answerPhone). Decline sends nothing.

/** A task on the PC needs this phone: a high-priority notification that opens the Agent screen (WidgetNav place "agent"). */
object TaskPhoneAlert {
    const val CHANNEL = "task-phone"
    private const val ID = 4330

    /** [text]: the PC's words ("Log in to the bank: needs your phone"), only when the unlocked app had them; the lock screen
     *  shows the public version without them. Null (the background check, which only knows a count): a plain line. */
    fun show(ctx: Context, text: String?) {
        if (!LeaveAlarm.allowed(ctx)) return
        val nm = ctx.getSystemService(NotificationManager::class.java) ?: return
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "Tasks that need your phone", NotificationManager.IMPORTANCE_HIGH).apply {
            description = "A task on your PC is waiting for a code, a photo, your location or your OK. Nothing is sent until you approve it."
        })
        val open = PendingIntent.getActivity(ctx, 15, Intent(ctx, MainActivity::class.java)
            .putExtra(WidgetNav.OPEN, "agent").putExtra(WidgetNav.TOKEN, WidgetNav.token(ctx))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val title = "A task needs your phone"
        val words = text?.trim()?.take(200).orEmpty().ifEmpty { "Open Jarvis to see what it is waiting for." }
        val public = Notification.Builder(ctx, CHANNEL).setSmallIcon(R.drawable.ic_mono).setContentTitle(title).build()
        val b = Notification.Builder(ctx, CHANNEL).setSmallIcon(R.drawable.ic_mono).setCategory(Notification.CATEGORY_REMINDER)
            .setContentTitle(title).setContentText(words).setShowWhen(true).setAutoCancel(true).setContentIntent(open)
            .setVisibility(Notification.VISIBILITY_PRIVATE).setPublicVersion(public)
        nm.notify(ID, b.build())
    }

    fun clear(ctx: Context) { ctx.getSystemService(NotificationManager::class.java)?.cancel(ID) }
}

/** Only Google Play services' own consent screen may be opened from the SMS broadcast, with no URI grants (intent redirection). */
private fun consentSafe(ctx: Context, i: Intent): Boolean {
    val c = i.component ?: i.resolveActivity(ctx.packageManager) ?: return false
    if (c.packageName != "com.google.android.gms") return false
    i.flags = i.flags and (Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
        Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION or Intent.FLAG_GRANT_PREFIX_URI_PERMISSION).inv()
    return true
}

/**
 * Waits up to 5 minutes for one text while the code card shows (SMS User Consent API). When it comes, Android asks him whether
 * Jarvis may read that one message; onText gets it only if he allows. onState: a line for the card. Without Play services
 * nothing happens here and the typed field is the way.
 */
@Composable
private fun SmsConsent(key: String, from: String?, onText: (String) -> Unit, onState: (String) -> Unit) {
    val ctx = LocalContext.current
    val text by rememberUpdatedState(onText)
    val state by rememberUpdatedState(onState)
    val consent = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { res ->
        val msg = if (res.resultCode == Activity.RESULT_OK) res.data?.getStringExtra(SmsRetriever.EXTRA_SMS_MESSAGE) else null
        if (msg != null) text(msg) else state("Not read. Type the code below.")
    }
    DisposableEffect(key) {
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(c: Context, intent: Intent) {
                if (intent.action != SmsRetriever.SMS_RETRIEVED_ACTION) return
                val extras = intent.extras ?: return
                @Suppress("DEPRECATION") val status = extras.get(SmsRetriever.EXTRA_STATUS) as? Status ?: return
                when (status.statusCode) {
                    CommonStatusCodes.SUCCESS -> {
                        @Suppress("DEPRECATION") val ask = extras.getParcelable<Intent>(SmsRetriever.EXTRA_CONSENT_INTENT) ?: return
                        if (consentSafe(c, ask)) runCatching { consent.launch(ask) }.onFailure { state("Type the code below.") }
                    }
                    CommonStatusCodes.TIMEOUT -> state("Stopped waiting for the text. Type the code below.")
                }
            }
        }
        val started = runCatching {
            ContextCompat.registerReceiver(ctx, receiver, IntentFilter(SmsRetriever.SMS_RETRIEVED_ACTION), SmsRetriever.SEND_PERMISSION, null, ContextCompat.RECEIVER_EXPORTED)
            SmsRetriever.getClient(ctx).startSmsUserConsent(Agent.senderNumber(from)).addOnFailureListener { state("Type the code below.") }
        }.isSuccess
        state(if (started) "Waiting for the text. Android will ask before Jarvis reads it." else "Type the code below.")
        onDispose { runCatching { ctx.unregisterReceiver(receiver) } }
    }
}

/** The request card at the top of a task that waits on this phone. */
@Composable
fun PhoneRequestCard(state: AppState, t: AgentTask, r: AgentRequest) {
    val motion = rememberMotionOn()
    val busy = state.agentActing != null
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    // the countdown: each second, or every half minute in whole minutes when motion is reduced
    LaunchedEffect(r.expires, motion) { while (true) { now = System.currentTimeMillis(); delay(if (motion) 1000L else 30_000L) } }
    val left = r.expires - now
    val stepLabel = t.steps.firstOrNull { it.id == r.step }?.label.orEmpty()
    val glyph = when (r.kind) { "code" -> G.Lock; "photo" -> G.Camera; "location" -> G.Pin; else -> G.Check }
    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(Sun.copy(alpha = 0.08f)).border(0.6.dp, Sun.copy(alpha = 0.5f), RoundedCornerShape(14.dp)).padding(12.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Glyph(glyph, Sun, 20.dp)
            Spacer(Modifier.width(8.dp))
            Text("${t.title} needs your phone", Modifier.weight(1f).semantics { heading() }, style = MaterialTheme.typography.titleSmall.copy(color = Ink), maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
        Spacer(Modifier.height(6.dp))
        Text(Agent.askWords(r), style = MaterialTheme.typography.bodyLarge.copy(color = Ink, fontWeight = FontWeight.SemiBold))
        if (stepLabel.isNotEmpty()) Text("For the step: $stepLabel", style = MaterialTheme.typography.bodySmall.copy(color = Muted))
        if (r.why.isNotEmpty()) {
            Spacer(Modifier.height(6.dp))
            // the model's words: a quote, never a button or the headline
            Row(Modifier.semantics(mergeDescendants = true) { contentDescription = "Jarvis's reason, in his words: ${r.why}" }) {
                Box(Modifier.width(2.dp).heightIn(min = 18.dp).background(Faint))
                Spacer(Modifier.width(8.dp))
                Text("“${r.why}”", style = MaterialTheme.typography.bodySmall.copy(color = Muted, fontStyle = FontStyle.Italic))
            }
        }
        Spacer(Modifier.height(6.dp))
        Text(Agent.leftWords(left, motion), Modifier.semantics { contentDescription = Agent.leftWords(left, motion = false) },
            style = monoStyle(11.5f, if (left <= 60_000) Warn else Faint))
        Spacer(Modifier.height(10.dp))
        if (left <= 0) Text("This request ran out. The task paused on the PC; tap Resume there or here and it asks again.", style = MaterialTheme.typography.bodySmall.copy(color = Muted))
        else when (r.kind) {
            "code" -> CodeAnswer(state, t, r, busy)
            "photo" -> PhotoAnswer(state, t, r, busy)
            "location" -> LocationAnswer(state, t, r, busy)
            else -> {
                val next = Agent.nextLabel(t, r.step)
                Text(if (next.isNotEmpty()) "Next it will: $next" else "This is the task's last step.", style = MaterialTheme.typography.bodyMedium.copy(color = Ink))
                Spacer(Modifier.height(10.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Btn(Agent.sendWord(r.kind), BtnKind.P, glyph = G.Check, enabled = !busy) { state.answerPhone(t, r) }
                    Btn("Decline", BtnKind.G, enabled = !busy) { state.declinePhone(t.id, r.step) }
                }
            }
        }
        Spacer(Modifier.height(6.dp))
        Text("Nothing is sent until you approve it with your fingerprint.", style = MaterialTheme.typography.bodySmall.copy(color = Faint))
    }
}

@Composable
private fun CodeAnswer(state: AppState, t: AgentTask, r: AgentRequest, busy: Boolean) {
    var typed by remember(r.step, r.expires) { mutableStateOf("") }
    var others by remember(r.step, r.expires) { mutableStateOf<List<String>>(emptyList()) }
    var line by remember(r.step, r.expires) { mutableStateOf("") }
    SmsConsent("${t.id}:${r.step}:${r.expires}", r.from, onText = { sms ->
        val g = SmsCode.extract(sms)
        if (g.best != null) { typed = g.best; others = g.others; line = "From the text you allowed. Check it, then send." }
        else line = "No code found in that text. Type it below."
    }, onState = { line = it })
    if (line.isNotEmpty()) Text(line, style = MaterialTheme.typography.bodySmall.copy(color = Muted))
    val code = SmsCode.typed(typed)
    if (code != null) {
        Spacer(Modifier.height(6.dp))
        Text(code, Modifier.semantics { contentDescription = "Code ${code.toList().joinToString(" ")}" }, style = monoStyle(28f, Ink, FontWeight.SemiBold, track = 3f))
    }
    if (others.isNotEmpty()) {
        Spacer(Modifier.height(6.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) { for (o in others) Chip(o, LocalPalette.current.accent) { typed = o } }
    }
    Spacer(Modifier.height(8.dp))
    Field(typed, { typed = it.take(12) }, "Type it instead", MaterialTheme.typography.bodyLarge,
        keyboard = KeyboardOptions(keyboardType = KeyboardType.Ascii, imeAction = ImeAction.Done))
    Spacer(Modifier.height(10.dp))
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Btn(Agent.sendWord("code"), BtnKind.P, glyph = G.Check, enabled = !busy && code != null) { if (code != null) state.answerPhone(t, r, value = code) }
        Btn("Decline", BtnKind.G, enabled = !busy) { state.declinePhone(t.id, r.step) }
    }
}

@Composable
private fun PhotoAnswer(state: AppState, t: AgentTask, r: AgentRequest, busy: Boolean) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var shot by remember(r.step, r.expires) { mutableStateOf<Pair<String, ImageBitmap?>?>(null) }
    var line by remember { mutableStateOf("") }
    fun take(uri: Uri, temp: File?) {
        scope.launch {
            val got = withContext(Dispatchers.Default) { runCatching { photoJpeg(ctx, uri) to photoThumb(ctx, uri) }.getOrNull() }
            temp?.delete()   // the photo never stays on the phone
            val b64 = got?.first
            if (b64 == null) line = "That photo could not be opened." else { shot = b64 to got?.second; line = "" }
        }
    }
    val camera = rememberCamera("task.jpg", onShot = { uri, f -> take(uri, f) }, onFail = { line = it })
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri -> if (uri != null) take(uri, null) }
    val s = shot
    if (s != null) {
        s.second?.let { Image(it, "The photo that will be sent", Modifier.fillMaxWidth().heightIn(max = 220.dp).clip(RoundedCornerShape(12.dp)), contentScale = ContentScale.Fit) }
        Spacer(Modifier.height(10.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Btn(Agent.sendWord("photo"), BtnKind.P, glyph = G.Check, enabled = !busy) { state.answerPhone(t, r, imageB64 = s.first) }
            Btn("Retake", BtnKind.S, enabled = !busy) { shot = null; camera() }
        }
    } else Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Btn("Take photo", BtnKind.P, glyph = G.Camera, enabled = !busy) { camera() }
        Btn("Pick one", BtnKind.S, glyph = G.Image, enabled = !busy) { picker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }
    }
    if (line.isNotEmpty()) { Spacer(Modifier.height(6.dp)); Text(line, style = MaterialTheme.typography.bodySmall.copy(color = Muted)) }
    Spacer(Modifier.height(8.dp))
    Btn("Decline", BtnKind.G, enabled = !busy) { state.declinePhone(t.id, r.step) }
}

@Composable
private fun LocationAnswer(state: AppState, t: AgentTask, r: AgentRequest, busy: Boolean) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var fix by remember(r.step, r.expires) { mutableStateOf<android.location.Location?>(null) }
    var finding by remember { mutableStateOf(false) }
    var line by remember { mutableStateOf("") }
    // one fix, taken when he taps; no background location is asked for
    fun find() {
        scope.launch {
            finding = true; line = ""
            val got = PlaceWatch.fixNow(ctx)
            finding = false
            if (got == null) line = "Couldn't find where you are. Turn on location and try again." else fix = got
        }
    }
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { got ->
        if (got.values.any { it }) find() else line = "Jarvis needs location permission to find where you are. Nothing was sent."
    }
    val f = fix
    if (f != null) {
        val at = "${Agent.coord(f.latitude)}, ${Agent.coord(f.longitude)}"
        Text(at, Modifier.semantics { contentDescription = "Latitude ${Agent.coord(f.latitude)}, longitude ${Agent.coord(f.longitude)}" }, style = monoStyle(15f, Ink, FontWeight.SemiBold))
        if (f.hasAccuracy()) Text("Within about ${f.accuracy.toInt()} m. This exact spot is what will be sent.", style = MaterialTheme.typography.bodySmall.copy(color = Muted))
        Spacer(Modifier.height(10.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Btn(Agent.sendWord("location"), BtnKind.P, glyph = G.Check, enabled = !busy) { state.answerPhone(t, r, lat = f.latitude, lon = f.longitude) }
            Btn("Decline", BtnKind.G, enabled = !busy) { state.declinePhone(t.id, r.step) }
        }
    } else {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Btn(if (finding) "Finding you…" else "Find me", BtnKind.P, glyph = G.Pin, enabled = !busy && !finding) {
                if (PlaceWatch.canLocate(ctx)) find()
                else ask.launch(arrayOf(android.Manifest.permission.ACCESS_FINE_LOCATION, android.Manifest.permission.ACCESS_COARSE_LOCATION))
            }
            Btn("Decline", BtnKind.G, enabled = !busy) { state.declinePhone(t.id, r.step) }
        }
    }
    if (line.isNotEmpty()) { Spacer(Modifier.height(6.dp)); Text(line, style = MaterialTheme.typography.bodySmall.copy(color = Muted)) }
}
