package ai.jarvis.phone

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.json.JSONArray
import java.net.URI

/**
 * Chat that shows its work: the web pages a reply was built from, as small cards under the answer. The PC sends them with the reply
 * ({ reply, sources: [{ n?, title, site, url }] }, src/core/tools/web.js sourcesOf) only when that turn searched the web. A card opens the page in the
 * browser; only http(s) addresses with no user:password part are kept, and the site shown is the address's own host, never a title's claim.
 */
data class Source(val title: String, val site: String, val url: String, val n: Int? = null)

object Sources {
    fun parse(a: JSONArray?): List<Source> {
        if (a == null) return emptyList()
        val out = mutableListOf<Source>()
        for (i in 0 until a.length()) {
            val o = a.optJSONObject(i) ?: continue
            val url = o.optString("url")
            val u = runCatching { URI(url) }.getOrNull() ?: continue
            if ((u.scheme != "https" && u.scheme != "http") || u.host.isNullOrEmpty() || u.userInfo != null) continue
            if (out.any { it.url == url }) continue
            val site = u.host.removePrefix("www.")
            val n = o.optInt("n", 0).takeIf { it in 1..99 }
            out += Source(o.optString("title").trim().ifEmpty { site }.take(140), site, url, n)
            if (out.size == 6) break
        }
        return out
    }

    private val HEAD = Regex("""^\s*(?:#{1,4}\s*)?(?:\*\*|__)?\s*sources?\s*(?:\*\*|__)?\s*:?\s*(?:\*\*|__)?\s*$""", RegexOption.IGNORE_CASE)
    private val ITEM = Regex("""^\s*(?:[-*•]|\d{1,2}[.)]|\[\d{1,2}])\s+\S|^\s*https?://""")

    /** The reply without its own "Sources" list at the end, when the cards show the same links. Anything after it that is not a list stays put. */
    fun withoutList(text: String): String {
        val lines = text.replace("\r", "").split("\n")
        val at = lines.indexOfLast { HEAD.matches(it) }
        if (at <= 0) return text
        val rest = lines.drop(at + 1).filter { it.isNotBlank() }
        if (rest.isEmpty() || !rest.all { ITEM.containsMatchIn(it) }) return text
        return lines.take(at).joinToString("\n").trimEnd()
    }
}

@Composable
fun SourceCards(sources: List<Source>, modifier: Modifier = Modifier) {
    if (sources.isEmpty()) return
    val p = LocalPalette.current
    val ctx = LocalContext.current
    Column(modifier.fillMaxWidth().padding(top = 10.dp)) {
        Text("SOURCES · ${sources.size}", Modifier.padding(start = 4.dp, bottom = 6.dp), style = monoStyle(10.5f, p.fnt, FontWeight.Medium, 0.14f))
        Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            for (s in sources) {
                val shape = RoundedCornerShape(14.dp)
                Column(Modifier.tap(scale = 0.95f) { runCatching { ctx.startActivity(android.content.Intent(android.content.Intent.ACTION_VIEW, android.net.Uri.parse(s.url))) } }
                    .width(184.dp).heightIn(min = 76.dp).clip(shape).background(p.s1).border(1.dp, p.line2, shape).padding(horizontal = 12.dp, vertical = 10.dp)
                    .semantics { contentDescription = "Open ${s.title}, ${s.site}" }) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        // the site's first letter in the accent, and the reply's [n] beside it when it cited this one
                        Box(Modifier.size(18.dp).clip(RoundedCornerShape(5.dp)).background(p.accent.copy(alpha = 0.16f)), contentAlignment = Alignment.Center) {
                            Text(s.site.firstOrNull { it.isLetterOrDigit() }?.uppercase() ?: "•", style = monoStyle(10f, p.accent, FontWeight.Medium))
                        }
                        Spacer(Modifier.width(7.dp))
                        Text(s.site, Modifier.weight(1f), style = monoStyle(10.5f, p.mut), maxLines = 1, overflow = TextOverflow.Ellipsis)
                        s.n?.let { Text("[$it]", style = monoStyle(10.5f, p.accent)) }
                    }
                    Spacer(Modifier.height(6.dp))
                    Text(s.title, style = TextStyle(fontSize = 13.sp, lineHeight = 17.sp, color = p.ink), maxLines = 2, overflow = TextOverflow.Ellipsis)
                }
            }
        }
    }
}
