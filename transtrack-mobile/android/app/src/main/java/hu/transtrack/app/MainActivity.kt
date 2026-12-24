package hu.transtrack.app

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.location.Location
import android.location.LocationManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.CancellationSignal
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.dynamicDarkColorScheme
import androidx.compose.material3.dynamicLightColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.ContextCompat
import androidx.core.location.LocationManagerCompat
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject

enum class Screen { Map, Plan, Alerts, Stats, Search }

/** What the sheet over the map can show. */
sealed interface Sheet {
    data object Vehicles : Sheet
    data class Trip(val id: String, val day: String, val vehicle: String) : Sheet
    data class Board(val id: String) : Sheet
}

class AppState(val page: MapPage, val scope: CoroutineScope, private val activity: MainActivity) {
    var screen by mutableStateOf(Screen.Map)
    val stack = mutableStateListOf<Sheet>()
    /** The journey whose vehicles alone are on the map. */
    var journey by mutableStateOf<String?>(null); private set
    var problem by mutableStateOf<String?>(null)
    var locating by mutableStateOf(false); private set

    init {
        page.onVehicle = { id, day, vehicle ->
            val next = Sheet.Trip(id, day, vehicle)
            // In focus the vehicle has begun its next trip: the sheet goes along with it.
            if (page.focus.mode.isNotEmpty() && stack.lastOrNull() is Sheet.Trip) stack[stack.lastIndex] = next else show(next, over = false)
        }
        page.onStop = { show(Sheet.Board(it)) }
    }

    /** Opens something over the map. From another page of the sheet, the way back is kept. */
    fun show(next: Sheet, over: Boolean = true) {
        screen = Screen.Map
        if (!over) stack.clear()
        stack += next
    }
    fun show(row: JSONObject) = show(Sheet.Trip(row.s("id"), row.s("day"), row.s("vehicle")))
    fun back() { if (stack.size > 1) stack.removeAt(stack.lastIndex) else close() }
    fun close() { if (stack.isNotEmpty()) { stack.clear(); page.tell("clear") } }

    fun showJourney(key: String, name: String) {
        close(); journey = name; screen = Screen.Map
        page.tell("onMap", json("key" to key, "fresh" to true))
    }
    fun endJourney() { journey = null; page.tell("endPlan") }
    fun focus(mode: String) = scope.launch { try { page.ask("focus", json("mode" to mode)) } catch (e: Exception) { problem = e.message } }

    fun speak(lang: String) {
        activity.getSharedPreferences("app", Context.MODE_PRIVATE).edit().putString("lang", lang).apply()
        Words.lang = lang
        page.tell("language", json("name" to lang))
    }

    suspend fun whereAmI(): Location? {
        if (locating) return null
        locating = true
        try {
            if (!activity.mayLocate()) { problem = say("A helyed meghatározásához engedélyezd a helyadatokat a telefon beállításaiban."); return null }
            val here = withTimeoutOrNull(20_000) { activity.location() }
            if (here == null) problem = say("Nem sikerült meghatározni a helyedet.") else page.tell("me", json("lat" to here.latitude, "lon" to here.longitude))
            return here
        } finally { locating = false }
    }
}

class MainActivity : ComponentActivity() {
    private val scope = kotlinx.coroutines.MainScope()
    private lateinit var app: AppState
    private var asked: CompletableDeferred<Boolean>? = null
    private val permission = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { r -> asked?.complete(r.values.any { it }) }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        Core.request("/api/keep?dir=" + Uri.encode(noBackupFilesDir.path + "/kept"))
        Words.lang = getSharedPreferences("app", MODE_PRIVATE).getString("lang", null) ?: "hu"
        app = AppState(MapPage(this, scope), scope, this)
        setContent {
            val dark = isSystemInDarkTheme(); val context = LocalContext.current
            val colors = when {
                Build.VERSION.SDK_INT >= 31 -> if (dark) dynamicDarkColorScheme(context) else dynamicLightColorScheme(context)
                dark -> darkColorScheme(primary = Color(0xFF8DB4FF))
                else -> lightColorScheme(primary = Color(0xFF0A3FA8))
            }
            MaterialTheme(colors) { Root(app) }
        }
    }
    /** Dark mode switched while running: only the colours change, the map stays. The bars' icons do not follow by themselves. */
    override fun onConfigurationChanged(newConfig: Configuration) { super.onConfigurationChanged(newConfig); enableEdgeToEdge() }
    override fun onStart() { super.onStart(); app.page.wake() }
    override fun onStop() { app.page.sleep(); super.onStop() }
    override fun onDestroy() { super.onDestroy(); app.page.web.destroy() }

    suspend fun mayLocate(): Boolean {
        val both = arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)
        if (both.any { ContextCompat.checkSelfPermission(this, it) == PackageManager.PERMISSION_GRANTED }) return true
        return CompletableDeferred<Boolean>().also { asked = it; permission.launch(both) }.await()
    }
    @Suppress("MissingPermission") // Asked for in mayLocate().
    suspend fun location(): Location? {
        val manager = getSystemService(Context.LOCATION_SERVICE) as LocationManager
        val fine = ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
        val provider = listOf("fused", LocationManager.NETWORK_PROVIDER, LocationManager.GPS_PROVIDER).firstOrNull { (it != LocationManager.GPS_PROVIDER || fine) && it in manager.allProviders && manager.isProviderEnabled(it) } ?: return null
        val found = CompletableDeferred<Location?>(); val stop = CancellationSignal()
        LocationManagerCompat.getCurrentLocation(manager, provider, stop, mainExecutor) { found.complete(it) }
        try { return found.await() } finally { stop.cancel() }
    }
}
