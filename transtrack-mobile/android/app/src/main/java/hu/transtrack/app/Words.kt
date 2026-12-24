package hu.transtrack.app

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import org.json.JSONObject
import java.util.Locale

/** The language of the app. Texts are written in Hungarian in the code; web/en.json gives the English for each. */
object Words {
    val names = listOf("hu" to "Magyar", "en" to "English")
    /** Screens that show a text follow a change by themselves. */
    var lang by mutableStateOf("hu")
    val locale: Locale get() = Locale.forLanguageTag(if (lang == "en") "en-GB" else "hu")
    val english by lazy { Core.request("/en.json")?.let { JSONObject(String(it[2])) } ?: JSONObject() }
}

/** `{}` in the text stands for the values, in order. */
fun say(text: String, vararg values: Any?): String {
    val words = if (Words.lang == "en") Words.english.optString(text, text) else text
    return values.fold(words) { t, v -> t.replaceFirst("{}", v.toString()) }
}
