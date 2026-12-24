@file:OptIn(ExperimentalMaterial3Api::class)

package hu.transtrack.app

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.ui.platform.LocalView
import android.content.Context
import android.content.res.Configuration
import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.WindowCompat
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter

@Composable fun Page(title: String, action: @Composable () -> Unit = {}, content: LazyListScope.() -> Unit) = LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(top = WindowInsets.statusBars.asPaddingValues().calculateTopPadding() + 20.dp, bottom = 24.dp)) {
    item { Row(Modifier.fillMaxWidth().padding(start = 18.dp, end = 10.dp, top = 8.dp, bottom = 8.dp), Arrangement.SpaceBetween, Alignment.CenterVertically) { Text(title, Modifier.weight(1f), style = type.headlineLarge, fontWeight = FontWeight.Bold); action() } }
    content()
}
private fun LazyListScope.title(text: String) = item { Text(text, Modifier.padding(start = 18.dp, end = 18.dp, top = 22.dp, bottom = 8.dp), color = colors.primary, style = type.titleMedium, fontWeight = FontWeight.Bold) }
@Composable private fun Box(content: @Composable ColumnScope.() -> Unit) = Surface(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 5.dp), MaterialTheme.shapes.large, colors.surfaceContainer) { Column(Modifier.padding(vertical = 6.dp), content = content) }

@Composable fun AlertsScreen(app: AppState) = Live(app, "alerts", every = 60, title = say("Zavarok")) { all ->
    Page(say("Zavarok")) {
        for (g in all.list("groups")) {
            title("${g.s("title")} (${g.list("items").size})")
            items(g.list("items"), { it.s("key") }) { a ->
                Column(Modifier.padding(horizontal = 14.dp, vertical = 4.dp)) {
                    for (t in a.list("trips")) TextButton({ app.show(Sheet.Trip(t.s("id"), "", ""), over = false) }) { Text(t.s("text")) }
                    Notice(a)
                    if (a.s("sub").isNotEmpty()) Small(a.s("sub"), Modifier.padding(14.dp, 4.dp))
                }
            }
        }
        if (all.list("groups").isEmpty()) item { Empty(say("Jelenleg nincs közzétett zavar.")) }
    }
}

@Composable private fun Languages(app: AppState) = Box(Modifier) {
    var open by remember { mutableStateOf(false) }
    TextButton({ open = true }) { Glyph(R.drawable.i_lang, say("Nyelv"), Modifier.size(20.dp)); Spacer(Modifier.width(8.dp)); Text(Words.names.first { it.first == Words.lang }.second) }
    DropdownMenu(open, { open = false }) { for ((lang, name) in Words.names) DropdownMenuItem({ Text(name, fontWeight = if (lang == Words.lang) FontWeight.Bold else null) }, { open = false; app.speak(lang) }) }
}

@Composable fun StatsScreen(app: AppState) = Live(app, "stats", every = 10, title = say("Az ország most")) { s ->
    Page(say("Az ország most"), { Languages(app) }) {
        item {
            Row(Modifier.padding(horizontal = 18.dp)) {
                for ((value, name) in listOf(s.s("total") to say("jármű úton"), (if (s.s("total") == "0") "–" else "${s.optInt("share")}%") to say("5 percen belül pontos"))) Column(Modifier.weight(1f)) { Text(value, style = type.displaySmall, fontWeight = FontWeight.ExtraBold); Small(name) }
            }
        }
        title(say("Járműtípusok"))
        item {
            Box {
                for (m in s.list("modes")) Row(Modifier.padding(16.dp, 9.dp), Arrangement.spacedBy(13.dp), Alignment.CenterVertically) {
                    val badge = m.o("badge") ?: continue
                    ModeIcon(badge, 34.dp)
                    Column(Modifier.weight(1f)) { Text(badge.s("text"), fontWeight = FontWeight.SemiBold); Small(m.s("sub")) }
                    Column(horizontalAlignment = Alignment.End) { Text(m.s("count"), fontWeight = FontWeight.SemiBold); if (m.optInt("share") >= 0) Small(say("{}% pontos", m.optInt("share"))) }
                }
            }
            Small(say("Az átlagsebesség csak a mozgó járművekre vonatkozik. A metrók helyét a menetrend adja."), Modifier.padding(20.dp, 6.dp))
        }
        if (s.list("reasons").isNotEmpty()) { title(say("Miért késnek a vonatok?")); item { Box { for (r in s.list("reasons")) Row(Modifier.padding(16.dp, 7.dp), Arrangement.spacedBy(12.dp)) { Text(r.s("name"), Modifier.weight(1f)); Text(r.s("value"), fontWeight = FontWeight.SemiBold) } } } }
        title(say("Leggyorsabb")); items(s.list("fastest")) { VehicleRow(app, it) }
        title(say("Legtöbbet késik")); items(s.list("latest")) { VehicleRow(app, it) }
    }
}

/** A search field and its results; asks once the typing pauses. */
@Composable private fun Finder(app: AppState, command: String, hint: String, leading: @Composable () -> Unit = { Glyph(R.drawable.i_search, tint = soft) }, focus: Boolean = false, content: LazyListScope.(JSONObject) -> Unit) {
    var text by rememberSaveable { mutableStateOf("") }
    var found by remember { mutableStateOf<JSONObject?>(null) }
    var problem by remember { mutableStateOf<String?>(null) }
    val field = remember { FocusRequester() }
    if (focus) LaunchedEffect(Unit) { field.requestFocus() }
    LaunchedEffect(text, Words.lang) {
        val q = text.trim()
        if (q.length < 2) { found = null; problem = null; return@LaunchedEffect }
        delay(350)
        try { found = app.page.ask(command, json("q" to q)); problem = null } catch (e: CancellationException) { throw e } catch (e: Exception) { problem = e.message }
    }
    Column(Modifier.fillMaxSize().statusBarsPadding().imePadding()) {
        TextField(text, { text = it }, Modifier.fillMaxWidth().padding(14.dp, 12.dp).focusRequester(field), singleLine = true, shape = CircleShape, placeholder = { Text(hint) }, leadingIcon = leading,
            trailingIcon = { if (text.isNotEmpty()) IconButton({ text = "" }) { Glyph(R.drawable.i_close, say("Törlés")) } },
            colors = TextFieldDefaults.colors(focusedIndicatorColor = androidx.compose.ui.graphics.Color.Transparent, unfocusedIndicatorColor = androidx.compose.ui.graphics.Color.Transparent, focusedContainerColor = colors.surfaceContainerHigh, unfocusedContainerColor = colors.surfaceContainerHigh))
        val f = found; val wrong = problem
        when {
            wrong != null -> Empty(wrong)
            text.trim().length < 2 -> Empty(say("Írj be legalább két betűt."))
            f == null -> LinearProgressIndicator(Modifier.fillMaxWidth().padding(horizontal = 18.dp))
            f.list("stops").isEmpty() && f.list("rows").isEmpty() -> Empty(say("Nincs találat erre: „{}”.", text.trim()))
            else -> LazyColumn { content(f) }
        }
    }
}
@Composable private fun StopRow(stop: JSONObject, pick: () -> Unit) = Row(Modifier.fillMaxWidth().clickable(onClick = pick).padding(18.dp, 13.dp), Arrangement.spacedBy(13.dp), Alignment.CenterVertically) {
    Row(Modifier.widthIn(min = 46.dp), Arrangement.spacedBy((-9).dp)) { for (m in stop.list("modes")) ModeIcon(m) }
    Text(stop.s("name"), fontWeight = FontWeight.Medium)
}

@Composable fun SearchScreen(app: AppState) = Finder(app, "search", say("Állomás, megálló vagy járat")) { f ->
    val stops = { if (f.list("stops").isNotEmpty()) { title(say("Megállók")); items(f.list("stops")) { s -> StopRow(s) { app.show(Sheet.Board(s.s("id")), over = false) } } } }
    val cars = { if (f.list("rows").isNotEmpty()) { title(say("Járművek")); items(f.list("rows")) { VehicleRow(app, it) } } }
    if (f.b("stopsFirst")) { stops(); cars() } else { cars(); stops() }
}

// ---- Route planner

private val BUDAPEST: ZoneId = ZoneId.of("Europe/Budapest")
private val WHEN get() = DateTimeFormatter.ofPattern(if (Words.lang == "en") "d MMM HH:mm" else "MMM d. HH:mm", Words.locale)

@Composable fun PlanScreen(app: AppState) {
    val store = LocalContext.current.getSharedPreferences("plan", Context.MODE_PRIVATE)
    val load = { k: String -> store.getString(k, null)?.let { runCatching { JSONObject(it) }.getOrNull() } }
    var from by remember { mutableStateOf(load("from")) }
    var to by remember { mutableStateOf(load("to")) }
    var direct by remember { mutableStateOf(store.getBoolean("direct", false)) }
    var at by rememberSaveable { mutableStateOf<Long?>(null) }
    var picking by remember { mutableStateOf<String?>(null) }
    var timing by remember { mutableStateOf(false) }
    LaunchedEffect(from, to, direct) { store.edit().putString("from", from?.toString()).putString("to", to?.toString()).putBoolean("direct", direct).apply() }

    Page(say("Útvonal")) {
        item {
            Box {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        for ((key, name, place) in listOf(Triple("from", say("Honnan"), from), Triple("to", say("Hová"), to))) Row(Modifier.fillMaxWidth().clickable { picking = key }.padding(16.dp, 14.dp), Arrangement.spacedBy(12.dp)) {
                            Text(name, Modifier.width(62.dp), color = soft); Text(place?.s("name")?.let { say(it) } ?: say("Válassz megállót"), color = if (place == null) soft else colors.onSurface, fontWeight = if (place == null) null else FontWeight.SemiBold)
                        }
                    }
                    IconButton({ val f = from; from = to; to = f }, Modifier.padding(end = 6.dp)) { Glyph(R.drawable.i_swap, say("Irány megfordítása")) }
                }
            }
            Row(Modifier.padding(horizontal = 18.dp), Arrangement.spacedBy(8.dp)) {
                FilterChip(at == null, { at = null }, { Text(say("Indulás most")) })
                FilterChip(at != null, { timing = true }, { Text(at?.let { WHEN.format(Instant.ofEpochSecond(it).atZone(BUDAPEST)) } ?: say("Később")) })
                FilterChip(direct, { direct = !direct }, { Text(say("Közvetlen")) })
            }
        }
        val a = from; val b = to
        if (a == null || b == null) item { Empty(say("Add meg, honnan hová mennél. A térképen csak azok a járművek maradnak, amelyek odavisznek.")) }
        else item(key = "$a$b$at$direct") {
            Live(app, "plan", json("from" to a, "to" to b, "at" to at, "direct" to direct), every = 20) { plan ->
                val name = "${say(a.s("name"))} → ${say(b.s("name"))}"
                Column {
                    Small(plan.s("hint"), Modifier.padding(20.dp, 10.dp))
                    for (j in plan.list("items")) JourneyView(app, j, name)
                    if (plan.list("items").isEmpty()) Empty(plan.s("empty"))
                    if (plan.list("underway").isNotEmpty()) Text(say("Már úton vannak oda"), Modifier.padding(18.dp, 14.dp, 18.dp, 6.dp), color = colors.primary, style = type.titleMedium, fontWeight = FontWeight.Bold)
                    for (j in plan.list("underway")) JourneyView(app, j, name)
                }
            }
        }
    }

    picking?.let { which ->
        val pick = { p: JSONObject -> val small = json("name" to p.s("name"), "lat" to p.optDouble("lat"), "lon" to p.optDouble("lon")); if (which == "from") from = small else to = small; picking = null }
        Dialog({ picking = null }, DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
            // The dialog is a window of its own, so its status bar icons need the theme's colour too.
            val view = LocalView.current; val dark = isSystemInDarkTheme()
            SideEffect { (view.parent as? DialogWindowProvider)?.window?.let { WindowCompat.getInsetsController(it, view).run { isAppearanceLightStatusBars = !dark; isAppearanceLightNavigationBars = !dark } } }
            Surface(Modifier.fillMaxSize()) {
                Finder(app, "places", if (which == "from") say("Honnan indulsz?") else say("Hová mész?"), { IconButton({ picking = null }) { Glyph(R.drawable.i_back, say("Vissza")) } }, focus = true) { f -> items(f.list("stops")) { s -> StopRow(s) { pick(s) } } }
                if (which == "from") Box(Modifier.fillMaxSize().navigationBarsPadding().imePadding().padding(18.dp), Alignment.BottomEnd) {
                    ExtendedFloatingActionButton({ app.scope.launch { app.whereAmI()?.let { pick(json("name" to "Jelenlegi helyem", "lat" to it.latitude, "lon" to it.longitude)) } } }) { Glyph(R.drawable.i_here); Spacer(Modifier.width(10.dp)); Text(if (app.locating) say("Keresem…") else say("Jelenlegi helyem")) }
                }
            }
        }
    }
    if (timing) WhenDialog(at, { timing = false }) { at = it; timing = false }
}

/** Ready-made parts such as the calendar follow the phone's language; in here they follow the app's. */
@Composable private fun InLanguage(content: @Composable () -> Unit) {
    val setup = Configuration(LocalConfiguration.current).apply { setLocale(Words.locale) }
    CompositionLocalProvider(LocalConfiguration provides setup, LocalContext provides LocalContext.current.createConfigurationContext(setup), content = content)
}

@Composable private fun WhenDialog(at: Long?, close: () -> Unit, pick: (Long) -> Unit) {
    val start = remember { (at?.let(Instant::ofEpochSecond) ?: Instant.now()).atZone(BUDAPEST) }
    val date = rememberDatePickerState(start.toLocalDate().atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli()); val time = rememberTimePickerState(start.hour, start.minute, true)
    var clock by remember { mutableStateOf(false) }
    val done = { val day = date.selectedDateMillis?.let { Instant.ofEpochMilli(it).atZone(ZoneOffset.UTC).toLocalDate() } ?: LocalDate.now(BUDAPEST); pick(day.atTime(LocalTime.of(time.hour, time.minute)).atZone(BUDAPEST).toEpochSecond()) }
    if (!clock) DatePickerDialog(close, { TextButton({ clock = true }) { Text(say("Tovább")) } }) { InLanguage { DatePicker(date) } }
    else AlertDialog(close, { TextButton(done) { Text(say("Kész")) } }, text = { InLanguage { TimeInput(time) } }, title = { Text(say("Indulás ideje")) })
}

@Composable private fun JourneyView(app: AppState, j: JSONObject, name: String) = Box {
    Row(Modifier.fillMaxWidth().padding(16.dp, 6.dp), Arrangement.SpaceBetween, Alignment.CenterVertically) { Text(j.s("time"), style = type.titleLarge, fontWeight = FontWeight.Bold); Small("${j.s("duration")}, ${j.s("changes")}") }
    for (l in j.list("legs")) {
        val badge = l.o("badge")
        if (badge == null) Row(Modifier.padding(28.dp, 4.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) { Glyph(R.drawable.i_walk, null, Modifier.size(18.dp), soft); Small(l.s("walk")) }
        else Row(Modifier.fillMaxWidth().clickable { app.show(Sheet.Trip(l.s("id"), l.s("day"), ""), over = false) }.padding(16.dp, 8.dp), Arrangement.spacedBy(13.dp)) {
            LineBadge(badge)
            Column(Modifier.weight(1f), Arrangement.spacedBy(4.dp)) {
                for ((time, stop, sign) in listOf(Triple("start", "from", "fromPlatform"), Triple("end", "to", "toPlatform"))) Row(horizontalArrangement = Arrangement.spacedBy(9.dp), verticalAlignment = Alignment.CenterVertically) { Text(l.s(time), fontWeight = FontWeight.Bold); Text(l.s(stop), Modifier.weight(1f)); if (l.s(sign).isNotEmpty()) PlatformSign(l.s(sign)) }
                Small(l.s("sub"))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) { l.o("delay")?.let { Text(it.s("text"), color = if (it.s("tone") == "plain") soft else tone(it.s("tone")), style = type.labelLarge) }; if (l.s("flag").isNotEmpty()) Flag(l.s("flag")) }
                Small(l.s("where"))
            }
        }
    }
    TextButton({ app.showJourney(j.s("key"), name) }, Modifier.padding(horizontal = 6.dp)) { Glyph(R.drawable.i_list, null, Modifier.size(20.dp)); Spacer(Modifier.width(8.dp)); Text(say("Mutasd a térképen")) }
}
