package ai.jarvis.phone

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.spring
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

private val SUGGEST = listOf("How does my day look?", "Will it rain this week?", "How is my PC doing?", "Any reminders today?")

@OptIn(ExperimentalFoundationApi::class)
@Composable
fun ChatScreen(state: AppState, top: Int, bottom: Int) {
    val p = LocalPalette.current
    val list = rememberLazyListState()
    val clip = LocalClipboardManager.current
    val haptic = rememberHaptics()
    LaunchedEffect(state.chat.size, state.thinking) { if (state.chat.isNotEmpty()) list.animateScrollToItem(state.chat.size + if (state.thinking) 1 else 0) }
    Column(Modifier.fillMaxSize()) {
        LazyColumn(Modifier.weight(1f).fillMaxWidth(), state = list, contentPadding = PaddingValues(start = 18.dp, end = 18.dp, top = top.dp, bottom = 16.dp), verticalArrangement = Arrangement.spacedBy(18.dp)) {
            if (state.chat.isEmpty()) item {
                Column(Modifier.fillMaxWidth().padding(top = 40.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                    Orb(96.dp)
                    Spacer(Modifier.height(18.dp))
                    Text("Ask Jarvis anything", style = MaterialTheme.typography.titleLarge)
                    Spacer(Modifier.height(6.dp))
                    Text("Read-only from the phone: it looks things up, it doesn't change anything.", style = MaterialTheme.typography.bodyMedium.copy(fontSize = 13.sp))
                    Spacer(Modifier.height(24.dp))
                    for (s in SUGGEST) {
                        Glass(Modifier.fillMaxWidth().padding(vertical = 5.dp), onClick = { state.send(s) }, radius = 18.dp, pad = 14.dp) {
                            Text(s, style = MaterialTheme.typography.bodyLarge.copy(fontSize = 15.sp))
                        }
                    }
                }
            }
            items(state.chat, key = { it.id }) { m ->
                AnimatedVisibility(true, enter = fadeIn() + slideInVertically(spring(Spring.DampingRatioLowBouncy, Spring.StiffnessMediumLow)) { it / 3 }) {
                    val copy = Modifier.combinedClickable(onClick = {}, onLongClick = { clip.setText(AnnotatedString(m.text)); haptic(CONFIRM) })
                    if (m.mine) Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.CenterEnd) {
                        Text(m.text, copy.widthIn(max = 300.dp).clip(RoundedCornerShape(22.dp, 22.dp, 6.dp, 22.dp))
                            .background(Brush.verticalGradient(listOf(p.accent.copy(alpha = 0.55f), p.accent.copy(alpha = 0.32f)))).padding(horizontal = 16.dp, vertical = 11.dp),
                            style = MaterialTheme.typography.bodyLarge.copy(color = Color.White))
                    } else Row(copy) {
                        Box(Modifier.padding(top = 4.dp).size(8.dp).clip(CircleShape).background(if (m.notice) Sun else p.accent))
                        Spacer(Modifier.size(12.dp))
                        Column(Modifier.weight(1f)) {
                            if (m.notice) { Label("For you", color = Sun); Spacer(Modifier.height(6.dp)) }
                            Rich(m.text)
                        }
                    }
                }
            }
            if (state.thinking) item {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Orb(28.dp, thinking = true)
                    Spacer(Modifier.size(10.dp))
                    Text(state.step.ifEmpty { "Thinking" }.let { if (it.endsWith("…")) it else "$it…" }, style = MaterialTheme.typography.labelMedium.copy(color = p.accentSoft))
                }
            }
        }
        Composer(state, bottom)
    }
}

@Composable
private fun Composer(state: AppState, bottom: Int) {
    val p = LocalPalette.current
    val haptic = rememberHaptics()
    var text by remember { mutableStateOf("") }
    val send = { if (text.isNotBlank() && !state.thinking) { haptic(TAP); state.send(text); text = "" } }
    Row(Modifier.fillMaxWidth().padding(start = 14.dp, end = 14.dp, bottom = bottom.dp, top = 6.dp), verticalAlignment = Alignment.Bottom) {
        Box(Modifier.weight(1f).heightIn(min = 48.dp).clip(RoundedCornerShape(24.dp)).background(Color.White.copy(alpha = 0.07f)).border(0.6.dp, Hairline, RoundedCornerShape(24.dp)).padding(horizontal = 18.dp, vertical = 13.dp)) {
            if (text.isEmpty()) Text("Message Jarvis", style = MaterialTheme.typography.bodyLarge.copy(color = Faint))
            BasicTextField(text, { text = it.take(2000) }, textStyle = MaterialTheme.typography.bodyLarge, cursorBrush = SolidColor(p.accent), maxLines = 6,
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Send), keyboardActions = KeyboardActions(onSend = { send() }), modifier = Modifier.fillMaxWidth())
        }
        Spacer(Modifier.size(8.dp))
        val ready = text.isNotBlank() && !state.thinking
        Box(Modifier.size(48.dp).clip(CircleShape).background(if (ready) p.accent else Color.White.copy(alpha = 0.07f)).clickable(enabled = ready) { send() }, contentAlignment = Alignment.Center) {
            Icon(Ic.Send, if (ready) Color.White else Faint, 20.dp)
        }
    }
}
