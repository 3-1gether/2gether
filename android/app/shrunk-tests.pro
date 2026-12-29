# Only for -Pshrunk: the phone tests run inside the app and use these libraries from it, so there
# they stay whole. The app's own code, Firebase and the rest are made smaller as for Google Play.
-keep class kotlin.** { *; }
-keep class androidx.tracing.** { *; }
