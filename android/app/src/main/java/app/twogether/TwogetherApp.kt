package app.twogether

import android.app.Application

/** Sets up Firebase before anything else runs, also when a push starts the app (Push). */
class TwogetherApp : Application() {
    override fun onCreate() {
        super.onCreate()
        // Before a push can ring: the process died ringing louder, and the alarm volume stayed at its highest.
        Ringer.restoreAlarmVolume(this)
        Push.startFirebase(this)
        Push.renewOldToken(this)
    }
}
