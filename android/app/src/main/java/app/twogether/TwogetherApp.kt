package app.twogether

import android.app.Application

/** Sets up Firebase before anything else runs, also when a push starts the app (Push). */
class TwogetherApp : Application() {
    override fun onCreate() {
        super.onCreate()
        // Certificates trusted by older versions (trust on first use, gone): none may linger.
        val prefs = getSharedPreferences(MainActivity.PREFS, MODE_PRIVATE)
        val pins = prefs.all.keys.filter { it.startsWith("pin:") }
        if (pins.isNotEmpty()) prefs.edit().apply { pins.forEach { remove(it) } }.apply()
        // Before a push can ring: the process died ringing louder, and the alarm volume stayed at its highest.
        Ringer.restoreAlarmVolume(this)
        Push.startFirebase(this)
        Push.renewOldToken(this)
    }
}
