@file:OptIn(ExperimentalMaterial3Api::class)

package hu.transtrack.app

import androidx.activity.compose.BackHandler
import androidx.compose.animation.*
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch
import org.json.JSONObject

private val TABS = listOf(Triple(Screen.Map, "Térkép", R.drawable.i_list), Triple(Screen.Plan, "Útvonal", R.drawable.i_plan), Triple(Screen.Alerts, "Zavarok", R.drawable.i_alerts), Triple(Screen.Stats, "Adatok", R.drawable.i_stats), Triple(Screen.Search, "Keresés", R.drawable.i_search))

@Composable fun Root(app: AppState) {
    val messages = remember { SnackbarHostState() }
    LaunchedEffect(app.problem) { app.problem?.let { messages.showSnackbar(it); app.problem = null } }
    BackHandler(app.screen != Screen.Map || app.stack.isNotEmpty() || app.journey != null) {
        when {
            app.screen != Screen.Map -> app.screen = Screen.Map
            app.page.focus.mode.isNotEmpty() -> app.focus("")
            app.stack.isNotEmpty() -> app.back()
            else -> app.endJourney()
        }
    }
    Scaffold(snackbarHost = { SnackbarHost(messages) }, contentWindowInsets = WindowInsets(0), bottomBar = {
        NavigationBar { for ((screen, name, icon) in TABS) NavigationBarItem(app.screen == screen, { app.screen = screen }, { Glyph(icon) }, label = { Text(say(name)) }) }
    }) { bars ->
        Box(Modifier.padding(bars).consumeWindowInsets(bars).fillMaxSize()) {
            // The map stays alive under the other screens, so it is never loaded twice.
            MapScreen(app)
            if (app.screen != Screen.Map) Surface(Modifier.fillMaxSize()) {
                Column {
                    Box(Modifier.weight(1f)) { when (app.screen) { Screen.Plan -> PlanScreen(app); Screen.Alerts -> AlertsScreen(app); Screen.Stats -> StatsScreen(app); Screen.Search -> SearchScreen(app); Screen.Map -> {} } }
                    // On the map its own note says this.
                    if (app.page.offline) Surface(Modifier.fillMaxWidth(), color = colors.errorContainer) { Text(app.page.note, Modifier.padding(18.dp, 9.dp), style = type.bodyMedium, fontWeight = FontWeight.Medium) }
                }
            }
        }
    }
}

@Composable private fun MapScreen(app: AppState) = BoxWithConstraints(Modifier.fillMaxSize()) {
    val page = app.page; val density = LocalDensity.current; val high = maxHeight
    val sheet = rememberStandardBottomSheetState(SheetValue.Hidden, skipHiddenState = false)
    val state = rememberBottomSheetScaffoldState(sheet)
    val focused = page.focus.mode.isNotEmpty(); val open = app.stack.isNotEmpty()
    val peek = if (focused) 284.dp else high * 0.48f
    val top = WindowInsets.statusBars.asPaddingValues().calculateTopPadding()

    LaunchedEffect(open, app.stack.lastOrNull(), focused) { if (open) sheet.partialExpand() else if (sheet.currentValue != SheetValue.Hidden) sheet.hide() }
    // Swiped away by hand.
    LaunchedEffect(sheet) { var was = SheetValue.Hidden; snapshotFlow { sheet.currentValue }.collectLatest { if (it == SheetValue.Hidden && was != SheetValue.Hidden) app.close(); was = it } }
    LaunchedEffect(open, peek, top) { page.setInset((top + 60.dp).value, if (open) peek.value else 84f) }

    BottomSheetScaffold(scaffoldState = state, sheetPeekHeight = peek, sheetContainerColor = colors.surfaceContainerLow, sheetContent = {
        Box(Modifier.fillMaxWidth().height(high - top - 40.dp)) {
            val last = app.stack.lastOrNull()
            key(last) {
                when (last) {
                    Sheet.Vehicles -> Live(app, "list") { VehiclesPage(app, it) }
                    is Sheet.Trip -> Live(app, "trip", json("id" to last.id, "day" to last.day, "vehicle" to last.vehicle), lead = true) { TripPage(app, it) }
                    is Sheet.Board -> Live(app, "board", json("id" to last.id), lead = true, every = 15) { BoardPage(app, it) }
                    null -> {}
                }
            }
        }
    }) {
        Box(Modifier.fillMaxSize()) {
            AndroidView({ page.web }, Modifier.fillMaxSize())
            Column(Modifier.statusBarsPadding().padding(top = 6.dp), Arrangement.spacedBy(8.dp)) {
                if (focused) FocusBar(app) else if (app.journey == null) Chips(app)
                if (page.note.isNotEmpty()) Surface(Modifier.padding(horizontal = 14.dp), MaterialTheme.shapes.large, colors.errorContainer, shadowElevation = 3.dp) { Text(page.note, Modifier.padding(14.dp, 9.dp), style = type.bodyMedium) }
            }
            if (!open) Row(Modifier.align(Alignment.BottomCenter).fillMaxWidth().padding(14.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
                LiveBar(app, Modifier.weight(1f))
                FloatingActionButton({ app.scope.launch { app.whereAmI()?.let { page.tell("show", json("lat" to it.latitude, "lon" to it.longitude, "zoom" to 14.5)) } } }) { if (app.locating) CircularProgressIndicator(Modifier.size(22.dp), strokeWidth = 2.5.dp) else Glyph(R.drawable.i_here, say("Saját helyem")) }
            }
        }
    }
}

/** How many vehicles are live, or the journey that is on the map. */
@Composable private fun LiveBar(app: AppState, modifier: Modifier) = Surface({ if (app.journey == null) app.show(Sheet.Vehicles, over = false) }, modifier.height(56.dp), shape = CircleShape, color = colors.surfaceContainerHigh, shadowElevation = 4.dp) {
    Row(Modifier.padding(start = 20.dp, end = 8.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
        val journey = app.journey
        if (journey != null) {
            Glyph(R.drawable.i_plan, tint = colors.primary); Text(journey, Modifier.weight(1f), fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis)
            IconButton(app::endJourney) { Glyph(R.drawable.i_close, say("Minden jármű újra")) }
        } else {
            Box(Modifier.size(10.dp).clip(CircleShape).background(tone(if (app.page.note.isEmpty()) "ok" else "warn"))); Text(app.page.status, Modifier.weight(1f), fontWeight = FontWeight.SemiBold)
            Glyph(R.drawable.i_right, say("Járművek listája"), Modifier.padding(12.dp), soft)
        }
    }
}

/** Which kinds of vehicle are on the map. */
@Composable private fun Chips(app: AppState) {
    var modes by remember { mutableStateOf(emptyList<JSONObject>()) }
    LaunchedEffect(Words.lang) { runCatching { modes = app.page.ask("modes").list("modes") } }
    Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 14.dp), Arrangement.spacedBy(8.dp)) {
        for (m in modes) {
            val badge = m.o("badge") ?: continue; val on = m.b("on")
            Surface(selected = on, onClick = { app.scope.launch { runCatching { modes = app.page.ask("setMode", json("mode" to badge.s("mode"), "on" to !on)).list("modes") } } }, shape = CircleShape, color = if (on) colors.surfaceContainerLowest else colors.surfaceContainerHighest, shadowElevation = 3.dp) {
                Row(Modifier.height(42.dp).padding(start = 6.dp, end = 14.dp), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) { ModeIcon(badge, faded = !on); Text(badge.s("text"), color = if (on) colors.onSurface else soft, style = type.labelLarge) }
            }
        }
    }
}

@Composable private fun FocusBar(app: AppState) = Row(Modifier.fillMaxWidth().padding(horizontal = 14.dp), Arrangement.SpaceBetween, Alignment.CenterVertically) {
    val focus = app.page.focus
    if (focus.loading) Surface(shape = CircleShape, shadowElevation = 3.dp) { Row(Modifier.height(48.dp).padding(horizontal = 18.dp), Arrangement.spacedBy(10.dp), Alignment.CenterVertically) { CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.5.dp); Text(say("3D nézet betöltése…"), style = type.labelLarge) } }
    else if (!focus.following) Button({ app.page.tell("refollow") }, elevation = ButtonDefaults.elevatedButtonElevation()) { Glyph(R.drawable.i_here, null, Modifier.size(20.dp)); Spacer(Modifier.width(8.dp)); Text(say("Vissza a járműhöz")) }
    else Spacer(Modifier)
    Surface({ app.focus("") }, Modifier.size(48.dp), shape = CircleShape, shadowElevation = 3.dp) { Box(contentAlignment = Alignment.Center) { Glyph(R.drawable.i_close, say("Kilépés a fókuszból")) } }
}

// ---- The pages of the sheet

@Composable private fun Header(app: AppState, content: @Composable ColumnScope.() -> Unit) = Row(Modifier.fillMaxWidth().padding(start = 18.dp, end = 10.dp, bottom = 8.dp), Arrangement.spacedBy(8.dp)) {
    if (app.stack.size > 1) FilledTonalIconButton(app::back) { Glyph(R.drawable.i_back, say("Vissza")) }
    Column(Modifier.weight(1f), Arrangement.spacedBy(3.dp), content = content)
    IconButton(app::close) { Glyph(R.drawable.i_close, say("Bezárás")) }
}

@Composable private fun VehiclesPage(app: AppState, list: JSONObject) = Column {
    Header(app) { Text(say("A térképen"), style = type.headlineSmall, fontWeight = FontWeight.Bold); Small(say("{} jármű, a legnagyobb késéssel elöl", list.optInt("total"))) }
    LazyColumn { items(list.list("rows"), { it.s("key") }) { VehicleRow(app, it); HorizontalDivider(Modifier.padding(start = 77.dp)) }; if (list.s("note").isNotEmpty()) item { Empty(list.s("note")) } }
}

@Composable private fun BoardPage(app: AppState, board: JSONObject) = Column {
    Header(app) { Text(board.s("name"), style = type.headlineSmall, fontWeight = FontWeight.Bold); Small(say("Következő indulások")) }
    LazyColumn {
        items(board.list("alerts")) { Notice(it, Modifier.padding(horizontal = 18.dp, vertical = 4.dp)) }
        items(board.list("rows"), { it.s("key") }) { VehicleRow(app, it); HorizontalDivider(Modifier.padding(start = 77.dp)) }
        if (board.list("rows").isEmpty()) item { Empty(say("A következő órákban nincs indulás.")) }
    }
}

@Composable private fun TripPage(app: AppState, trip: JSONObject) {
    val badge = trip.o("badge") ?: return; val color = hex(badge.s("color")); val stops = trip.list("stops")
    Column {
        Header(app) {
            Row(horizontalArrangement = Arrangement.spacedBy(9.dp), verticalAlignment = Alignment.CenterVertically) { LineBadge(badge); Small(trip.s("kind"), lines = 1) }
            Text(trip.s("to"), style = type.headlineSmall, fontWeight = FontWeight.Bold, maxLines = 2)
            if (trip.s("from").isNotEmpty()) Small(say("Innen: {}", trip.s("from")), lines = 1)
            if (trip.b("replacement")) Flag(say("Pótlóbusz"))
            if (trip.b("cancelled")) Flag(say("Nem közlekedik"))
        }
        LazyColumn(contentPadding = PaddingValues(bottom = 24.dp)) {
            item {
                Column(Modifier.padding(horizontal = 18.dp), Arrangement.spacedBy(14.dp)) {
                    if (trip.list("big").isNotEmpty()) Row { for (b in trip.list("big")) Column(Modifier.weight(1f)) { Text(b.s("value"), color = tone(b.s("tone")), style = type.headlineMedium, fontWeight = FontWeight.ExtraBold); Small(b.s("name")) } }
                    if (trip.b("live")) Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) { FocusButton(app, "flat", say("Fókusz"), R.drawable.i_here, Modifier.weight(1f)); if (trip.b("deep")) FocusButton(app, "deep", "3D", R.drawable.i_cube, Modifier.weight(1f)) }
                    if (!trip.b("cancelled")) LinearProgressIndicator({ trip.optDouble("done", 0.0).toFloat() }, Modifier.fillMaxWidth(), color = color, trackColor = colors.surfaceVariant)
                    Column { if (trip.s("age").isNotEmpty()) Age(trip.s("age"), trip.optLong("ts")); if (trip.s("atStop").isNotEmpty()) Text(say("Megállóban: {}", trip.s("atStop")), style = type.bodyMedium) }
                    for (a in trip.list("alerts")) Notice(a)
                    Spacer(Modifier)
                }
            }
            itemsIndexed(stops, { _, s -> s.s("key") }) { i, s -> StopRow(app, s, color, i == 0, i == stops.lastIndex, trip.b("cancelled")) }
            item { Column(Modifier.padding(18.dp), Arrangement.spacedBy(8.dp)) { for (f in trip.list("facts")) Row(horizontalArrangement = Arrangement.spacedBy(14.dp)) { Small(f.s("name"), Modifier.weight(0.4f)); Text(f.s("value"), Modifier.weight(0.6f), style = type.bodyMedium, fontWeight = FontWeight.Medium) } } }
        }
    }
}
@Composable private fun FocusButton(app: AppState, mode: String, name: String, icon: Int, modifier: Modifier) {
    val on = app.page.focus.mode == mode
    val inside: @Composable RowScope.() -> Unit = { Glyph(icon, null, Modifier.size(20.dp)); Spacer(Modifier.width(8.dp)); Text(name) }
    if (on) Button({ app.focus("") }, modifier, content = inside) else FilledTonalButton({ app.focus(mode) }, modifier, content = inside)
}
@Composable private fun StopRow(app: AppState, s: JSONObject, color: Color, first: Boolean, last: Boolean, off: Boolean) {
    val past = s.b("past"); val next = s.b("next"); val pale = colors.outlineVariant; val ground = colors.surfaceContainerLow; val ink = if (past) soft else colors.onSurface
    Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min).clickable(s.s("id").isNotEmpty()) { app.show(Sheet.Board(s.s("id"))) }.padding(horizontal = 18.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
        ClockTime(s, Modifier.width(50.dp), s.b("late") && !past, ink)
        Box(Modifier.width(14.dp).fillMaxHeight().drawBehind {
            val x = size.width / 2; val y = size.height / 2
            if (!first) drawLine(if (past || next) pale else color, Offset(x, 0f), Offset(x, y), 4.dp.toPx())
            if (!last) drawLine(if (past) pale else color, Offset(x, y), Offset(x, size.height), 4.dp.toPx())
            drawCircle(if (past) pale else color, 7.dp.toPx()); if (!next) drawCircle(ground, 4.dp.toPx())
        })
        Text(s.s("name"), Modifier.weight(1f).heightIn(min = 48.dp).wrapContentHeight(), color = ink, fontWeight = if (next) FontWeight.Bold else null, textDecoration = if (s.b("gone")) TextDecoration.LineThrough else null)
        if (s.b("gone") && !off) Flag(say("kimarad"))
        if (s.s("platform").isNotEmpty()) Text(s.s("platform"), color = soft, style = type.labelLarge)
    }
}

/** How old the position is, counted on every second. */
@Composable private fun Age(text: String, ts: Long) {
    if (ts == 0L) return Small(text)
    val now by produceState(System.currentTimeMillis() / 1000) { while (true) { delay(1000); value = System.currentTimeMillis() / 1000 } }
    val s = maxOf(0, now - ts)
    Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) { Small("$text:"); Text(if (s < 120) say("{} másodperces", s) else if (s < 7200) say("{} perces", s / 60) else say("{} órás", s / 3600), color = tone(if (s > 60) "warn" else "ok"), style = type.bodyMedium, fontWeight = FontWeight.SemiBold) }
}
