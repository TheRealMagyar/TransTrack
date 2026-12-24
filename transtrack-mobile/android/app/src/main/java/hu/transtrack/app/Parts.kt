package hu.transtrack.app

import androidx.activity.compose.LocalActivity
import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import org.json.JSONObject

val type @Composable get() = MaterialTheme.typography
val colors @Composable get() = MaterialTheme.colorScheme
val soft @Composable get() = MaterialTheme.colorScheme.onSurfaceVariant
/** "#rrggbb", as the page sends it. */
fun hex(text: String) = Color(android.graphics.Color.parseColor(text.ifEmpty { "#0a3fa8" }))
private val dark @Composable get() = androidx.compose.foundation.isSystemInDarkTheme()
@Composable fun tone(name: String): Color = when (name) {
    "late" -> colors.error
    "warn" -> if (dark) Color(0xFFFFC061) else Color(0xFF8F5200)
    "ok" -> if (dark) Color(0xFF6CDCA0) else Color(0xFF0B7340)
    else -> colors.onSurface
}

@Composable fun Glyph(icon: Int, name: String? = null, modifier: Modifier = Modifier, tint: Color = LocalContentColor.current) = Icon(painterResource(icon), name, modifier, tint)
@Composable fun Small(text: String, modifier: Modifier = Modifier, color: Color = soft, lines: Int = Int.MAX_VALUE) = Text(text, modifier, color, style = type.bodyMedium, maxLines = lines, overflow = TextOverflow.Ellipsis)

@Composable fun ModeIcon(badge: JSONObject, size: Dp = 30.dp, faded: Boolean = false) {
    val icon = when (badge.s("mode")) { "train" -> R.drawable.i_train; "hev" -> R.drawable.i_hev; "metro" -> R.drawable.i_metro; "tram" -> R.drawable.i_tram; "trolley" -> R.drawable.i_trolley; "coach" -> R.drawable.i_coach; "ferry" -> R.drawable.i_ferry; else -> R.drawable.i_bus }
    Box(Modifier.size(size).clip(CircleShape).background(if (faded) colors.outlineVariant else hex(badge.s("color"))), Alignment.Center) { Glyph(icon, null, Modifier.size(size * 0.56f), if (faded) soft else hex(badge.s("ink"))) }
}
@Composable fun LineBadge(badge: JSONObject) = Box(Modifier.widthIn(46.dp, 88.dp).heightIn(min = 30.dp).clip(RoundedCornerShape(9.dp)).background(hex(badge.s("color"))).padding(horizontal = 8.dp), Alignment.Center) {
    Text(badge.s("text"), color = hex(badge.s("ink")), style = type.labelLarge, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
}
@Composable fun PlatformSign(text: String) = Box(Modifier.defaultMinSize(28.dp, 26.dp).clip(RoundedCornerShape(7.dp)).background(Color(0xFF0A3FA8)).padding(horizontal = 7.dp).semantics { contentDescription = say("Vágány: {}", text) }, Alignment.Center) { Text(text, color = Color.White, style = type.labelMedium, fontWeight = FontWeight.Bold) }
@Composable fun Flag(text: String) = Box(Modifier.clip(RoundedCornerShape(6.dp)).background(colors.error).padding(horizontal = 7.dp, vertical = 1.dp)) { Text(text, color = colors.onError, style = type.labelMedium, fontWeight = FontWeight.Bold) }

/** A clock time with the timetable's own struck out below it when they differ. */
@Composable fun ClockTime(j: JSONObject, modifier: Modifier = Modifier, late: Boolean = j.b("late"), color: Color = LocalContentColor.current) = Column(modifier, horizontalAlignment = Alignment.End) {
    Text(j.s("time"), color = if (late) colors.error else color, fontWeight = FontWeight.SemiBold)
    if (j.s("was").isNotEmpty()) Text(j.s("was"), color = soft, style = type.bodySmall, textDecoration = TextDecoration.LineThrough)
}

@Composable fun VehicleRow(app: AppState, row: JSONObject) = Row(Modifier.fillMaxWidth().clickable { app.show(row) }.padding(horizontal = 18.dp, vertical = 11.dp), Arrangement.spacedBy(13.dp), Alignment.CenterVertically) {
    row.o("badge")?.let { LineBadge(it) }
    Column(Modifier.weight(1f), Arrangement.spacedBy(2.dp)) {
        Text(row.s("title"), fontWeight = FontWeight.SemiBold)
        if (row.s("flag").isNotEmpty()) Flag(row.s("flag"))
        if (row.s("sub").isNotEmpty()) Small(row.s("sub"))
    }
    Column(horizontalAlignment = Alignment.End) {
        if (row.has("time")) ClockTime(row)
        row.o("delay")?.let { Text(it.s("text"), color = tone(it.s("tone")), style = type.labelLarge) }
        if (row.s("end").isNotEmpty()) Small(row.s("end"))
    }
    if (row.s("platform").isNotEmpty()) PlatformSign(row.s("platform"))
}

@Composable fun Notice(n: JSONObject, modifier: Modifier = Modifier) {
    val activity = LocalActivity.current
    var open by remember { mutableStateOf(false) }
    val more = n.s("text").isNotEmpty() || n.s("url").startsWith("https:")
    Surface(modifier.fillMaxWidth(), RoundedCornerShape(16.dp), if (dark) Color(0xFF332A12) else Color(0xFFFFF1CF), if (dark) Color(0xFFF3E6C4) else Color(0xFF3A2A00)) {
        Column(Modifier.clickable(more) { open = !open }.animateContentSize().padding(14.dp), Arrangement.spacedBy(8.dp)) {
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) { Glyph(R.drawable.i_alerts, null, Modifier.size(20.dp)); Text(n.s("title"), Modifier.weight(1f), style = type.bodyMedium, fontWeight = FontWeight.Medium); if (more) Small(if (open) say("Kevesebb") else say("Bővebben"), color = LocalContentColor.current.copy(alpha = 0.7f)) }
            if (open) { if (n.s("text").isNotEmpty()) Text(n.s("text"), style = type.bodyMedium); if (n.s("url").startsWith("https:")) TextButton({ activity?.let { openLink(it, n.s("url")) } }) { Text(say("Részletek megnyitása")) } }
        }
    }
}

@Composable fun Empty(text: String, retry: (() -> Unit)? = null) = Column(Modifier.fillMaxWidth().padding(28.dp), Arrangement.spacedBy(12.dp), Alignment.CenterHorizontally) {
    Text(text, color = soft, textAlign = TextAlign.Center); retry?.let { FilledTonalButton(it) { Text(say("Újra")) } }
}

/** Asks the page for something now, and again every few seconds while it is on screen. A failed refresh keeps what is already there. With a [title] it is a whole screen, which has its heading before the first answer too. */
@Composable fun Live(app: AppState, command: String, args: JSONObject = JSONObject(), lead: Boolean = false, every: Long = 5, title: String? = null, content: @Composable (JSONObject) -> Unit) {
    var value by remember { mutableStateOf<JSONObject?>(null) }
    var problem by remember { mutableStateOf<String?>(null) }
    var attempt by remember { mutableIntStateOf(0) }
    var fresh by remember { mutableStateOf(lead) }
    LaunchedEffect(attempt, Words.lang) {
        while (true) {
            try {
                value = app.page.ask(command, JSONObject(args.toString()).put("fresh", fresh)); fresh = false
            } catch (e: CancellationException) { throw e } catch (e: Exception) { if (value == null) problem = e.message }
            delay(every * 1000)
        }
    }
    val now = value; val wrong = problem
    val waiting = @Composable { if (wrong != null) Empty(wrong) { problem = null; attempt++ } else Box(Modifier.fillMaxWidth().padding(40.dp), Alignment.Center) { CircularProgressIndicator() } }
    if (now != null) content(now) else if (title != null) Page(title) { item { waiting() } } else waiting()
}
