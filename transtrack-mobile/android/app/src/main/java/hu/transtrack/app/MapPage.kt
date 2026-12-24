package hu.transtrack.app

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.roundToInt

/** The Rust library in core/. */
object Core {
    init { System.loadLibrary("transtrack") }
    /** Answers "/path?query" with { status, type, body }. Waits for the network: never call it on the main thread. */
    @JvmStatic external fun request(url: String): Array<ByteArray>?
    @JvmStatic external fun pause()
}

// Short names for reading what the page sends; every text in it arrives ready to print.
fun JSONObject.s(key: String): String = if (isNull(key)) "" else optString(key)
fun JSONObject.b(key: String) = optBoolean(key)
fun JSONObject.o(key: String): JSONObject? = optJSONObject(key)
fun JSONObject.list(key: String): List<JSONObject> = optJSONArray(key).orEmpty()
fun JSONArray?.orEmpty(): List<JSONObject> = this?.let { a -> List(a.length()) { a.getJSONObject(it) } } ?: emptyList()
fun json(vararg pairs: Pair<String, Any?>) = JSONObject().apply { for ((k, v) in pairs) if (v != null) put(k, v) }

private const val HOST = "appassets.androidplatform.net"

data class Focus(val mode: String = "", val following: Boolean = true, val loading: Boolean = false)

/** The page that draws the map and works out the data; the native screens ask it by name. */
@SuppressLint("SetJavaScriptEnabled")
class MapPage(private val activity: Activity, private val scope: CoroutineScope) {
    var status by mutableStateOf(say("Kapcsolódás…")); private set
    var note by mutableStateOf(""); private set
    /** What is on screen comes from the phone's own storage. */
    var offline by mutableStateOf(false); private set
    var focus by mutableStateOf(Focus()); private set
    var onVehicle: (id: String, day: String, vehicle: String) -> Unit = { _, _, _ -> }
    var onStop: (String) -> Unit = {}

    private val waiting = HashMap<Int, CompletableDeferred<JSONObject>>()
    private val ready = CompletableDeferred<Unit>()
    private var count = 0
    private var inset = 0 to 0

    val web = WebView(activity).apply {
        // Without this Compose measures it as wrap_content, and a WebView then lays the page out with zero height.
        layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.allowFileAccess = false
        settings.allowContentAccess = false
        settings.setSupportZoom(false)
        settings.textZoom = 100
        isVerticalScrollBarEnabled = false; isHorizontalScrollBarEnabled = false
        overScrollMode = WebView.OVER_SCROLL_NEVER
        addJavascriptInterface(Host(), "TTHost")
        webViewClient = Client()
        loadUrl("https://$HOST/index.html?lang=${Words.lang}")
    }

    /** Runs one of the commands at the end of web/app.js. */
    suspend fun ask(name: String, args: JSONObject = JSONObject()): JSONObject {
        ready.await()
        val n = ++count; val reply = CompletableDeferred<JSONObject>()
        waiting[n] = reply
        web.evaluateJavascript("TT.ask($n, '$name', $args); 0", null)
        try {
            val r = reply.await()
            return r.o("data") ?: throw Exception(r.s("error").ifEmpty { say("Belső hiba történt") })
        } finally { waiting.remove(n) }
    }
    fun tell(name: String, args: JSONObject = JSONObject()) { scope.launch { runCatching { ask(name, args) } } }

    /** The bars above and the bars or sheet below, in dp: the map centres things in between. */
    fun setInset(top: Float = inset.first.toFloat(), bottom: Float = inset.second.toFloat()) {
        val new = top.roundToInt() to bottom.roundToInt()
        if (new == inset) return
        inset = new
        if (ready.isCompleted) tell("inset", json("top" to new.first, "bottom" to new.second))
    }

    /** In the background nothing is asked from the network. */
    fun sleep() { scope.launch { if (ready.isCompleted) runCatching { ask("sleep") }; withContext(Dispatchers.IO) { Core.pause() }; if (asleep) web.onPause() } ; asleep = true }
    fun wake() { asleep = false; web.onResume(); tell("wake") }
    private var asleep = false

    private inner class Host {
        @JavascriptInterface fun post(text: String) { web.post { receive(JSONObject(text)) } }
    }
    private fun receive(m: JSONObject) {
        when (m.s("type")) {
            "reply" -> waiting[m.optInt("n")]?.complete(m)
            "status" -> { status = m.s("text"); note = m.s("note"); offline = m.b("offline") }
            "focus" -> focus = Focus(m.s("mode"), m.b("following"), m.b("loading"))
            "vehicle" -> onVehicle(m.s("id"), m.s("day"), m.s("vehicle"))
            "stop" -> onStop(m.s("id"))
            "ready" -> { ready.complete(Unit); tell("inset", json("top" to inset.first, "bottom" to inset.second)) }
        }
    }

    private inner class Client : WebViewClient() {
        // Called on a background thread, so waiting for the network is fine here.
        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
            val url = request.url
            if (url.host != HOST) return null
            val (status, type, body) = Core.request(url.encodedPath + (url.encodedQuery?.let { "?$it" } ?: "")) ?: return null
            val code = String(status).toInt()
            return WebResourceResponse(String(type).substringBefore(';'), "utf-8", code, if (code == 200) "OK" else "Error", mapOf("Cache-Control" to "no-store"), body.inputStream())
        }
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            if (request.url.host == HOST) return false
            openLink(activity, request.url.toString())
            return true
        }
        /** Android may end the page's process to get memory back; everything starts again. */
        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean { activity.recreate(); return true }
    }
}

fun openLink(activity: Activity, url: String) {
    if (url.startsWith("https://")) runCatching { activity.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) }
}
