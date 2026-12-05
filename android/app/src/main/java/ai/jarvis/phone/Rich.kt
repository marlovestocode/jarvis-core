package ai.jarvis.phone

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.net.URI

// Jarvis's replies, formatted: headings, lists, code, bold and italic, and links. Text only, nothing runs. A link opens only for
// http(s) without a user:password part, and always shows its site, so the words can't hide where it goes.
private fun safeUrl(s: String): URI? = runCatching { URI(s) }.getOrNull()?.takeIf { (it.scheme == "https" || it.scheme == "http") && it.host != null && it.userInfo == null }
private fun siteOf(u: URI) = u.host.removePrefix("www.")

private val INLINE = Regex("""\*\*(.+?)\*\*|__(.+?)__|`([^`]+)`|\[([^\]]{1,200})\]\((https?://[^\s)]+)\)|(https?://[^\s<>()]+[^\s<>().,;:!?'"])|(?<![*\w])\*(?!\s)(.+?)(?<!\s)\*(?!\w)""")

@Composable
fun inline(text: String, base: Color = Ink): AnnotatedString {
    val p = LocalPalette.current
    val linkStyle = TextLinkStyles(SpanStyle(color = p.accentSoft, textDecoration = TextDecoration.Underline))
    return buildAnnotatedString {
        var i = 0
        for (m in INLINE.findAll(text)) {
            append(text.substring(i, m.range.first))
            val g = m.groupValues
            when {
                g[1].isNotEmpty() || g[2].isNotEmpty() -> withStyle(SpanStyle(fontWeight = FontWeight.SemiBold, color = Color.White)) { append(g[1].ifEmpty { g[2] }) }
                g[3].isNotEmpty() -> withStyle(SpanStyle(fontFamily = Mono, fontSize = 13.sp, background = Color.White.copy(alpha = 0.08f), color = p.accentSoft)) { append(" ${g[3]} ") }
                g[4].isNotEmpty() -> {
                    val u = safeUrl(g[5])
                    if (u == null) append(g[4]) else {
                        withLink(LinkAnnotation.Url(u.toString(), linkStyle)) { append(g[4]) }
                        withStyle(SpanStyle(fontFamily = Mono, fontSize = 11.sp, color = Faint)) { append(" ${siteOf(u)}") }
                    }
                }
                g[6].isNotEmpty() -> { val u = safeUrl(g[6]); if (u == null) append(g[6]) else withLink(LinkAnnotation.Url(u.toString(), linkStyle)) { append(siteOf(u) + (u.path.takeIf { it.length > 1 }?.let { if (it.length > 24) it.take(23) + "…" else it } ?: "")) } }
                g[7].isNotEmpty() -> withStyle(SpanStyle(fontStyle = FontStyle.Italic)) { append(g[7]) }
            }
            i = m.range.last + 1
        }
        append(text.substring(i))
    }
}

@Composable
fun Rich(text: String, modifier: Modifier = Modifier) {
    val p = LocalPalette.current
    val body = MaterialTheme.typography.bodyLarge
    Column(modifier, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        val lines = text.replace("\r", "").split("\n")
        var k = 0
        val para = StringBuilder()
        @Composable fun flush() { if (para.isNotBlank()) Text(inline(para.toString().trim()), style = body); para.clear() }
        while (k < lines.size) {
            val ln = lines[k]
            val t = ln.trim()
            when {
                t.startsWith("```") -> {
                    flush()
                    val code = StringBuilder()
                    k++
                    while (k < lines.size && !lines[k].trim().startsWith("```")) { code.appendLine(lines[k]); k++ }
                    Text(code.toString().trimEnd(), Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(Color.White.copy(alpha = 0.06f)).padding(12.dp),
                        style = MaterialTheme.typography.labelMedium.copy(color = Ink, fontSize = 12.5.sp, lineHeight = 18.sp))
                }
                Regex("""^#{1,4}\s+""").containsMatchIn(t) -> { flush(); Text(inline(t.replace(Regex("""^#{1,4}\s+"""), "")), style = MaterialTheme.typography.titleMedium, modifier = Modifier.padding(top = 4.dp)) }
                Regex("""^([-*•]|\d{1,2}[.)])\s+""").containsMatchIn(t) -> {
                    flush()
                    val m = Regex("""^([-*•]|\d{1,2}[.)])\s+""").find(t)!!
                    val mark = if (m.groupValues[1].first().isDigit()) m.groupValues[1].trimEnd(')', '.') + "." else "•"
                    Row {
                        Text(mark, style = body.copy(color = p.accent, fontFamily = if (mark == "•") null else Mono), modifier = Modifier.width(22.dp))
                        Text(inline(t.substring(m.range.last + 1)), style = body)
                    }
                }
                t.isEmpty() -> flush()
                else -> { if (para.isNotEmpty()) para.append(' '); para.append(t) }
            }
            k++
        }
        flush()
    }
}
