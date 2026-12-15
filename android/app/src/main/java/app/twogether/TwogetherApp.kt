package app.twogether

import android.app.Application

/** Sets up Firebase before anything else runs, also when a push starts the app (Push). */
class TwogetherApp : Application() {
    override fun onCreate() {
        super.onCreate()
        Push.startFirebase(this)
    }
}
