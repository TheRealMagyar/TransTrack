# Called from the page and from Rust by name.
-keep class hu.transtrack.app.Core { *; }
-keepclassmembers class * { @android.webkit.JavascriptInterface <methods>; }
