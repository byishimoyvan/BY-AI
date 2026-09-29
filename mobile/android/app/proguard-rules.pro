# BY AI Android ProGuard rules.
# Keep the JavaScript bridge methods referenced from the companion UI.
-keepclassmembers class ai.by.mobile.MainActivity$ByaiBridge {
    @android.webkit.JavascriptInterface <methods>;
}
-keep class ai.by.mobile.** { *; }
