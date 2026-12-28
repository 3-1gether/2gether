package app.twogether

import android.app.ActivityManager
import android.app.NotificationManager
import android.content.Context
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import java.time.LocalTime

/**
 * Blinks the camera light while the phone rings, for someone who doesn't hear well: a switch in the
 * calls settings, off by default. On silent and vibrate too; not through Do Not Disturb, unless the
 * caller rings louder, and never in their night ([setNight]). Two short blinks every second and a half: never fast, which could hurt
 * people with photosensitive epilepsy.
 */
object CallerFlash {
    private const val KEY = "ringer.flash"
    private const val KEY_NIGHT_FROM = "night.from"
    private const val KEY_NIGHT_TO = "night.to"
    /** Light on, off, on, off, in milliseconds. */
    private val BLINKS = longArrayOf(120, 200, 120, 1060)
    /** Out of sight Android may freeze the app 10 seconds after the push, maybe with the light on:
     *  no longer than this then. Longer while the app shows, as over the lock screen. */
    private const val HIDDEN_MS = 8_000L

    private val main = Handler(Looper.getMainLooper())
    /** The call it blinks for. */
    private var call: String? = null
    private var lit = false

    private fun prefs(context: Context) = context.getSharedPreferences(MainActivity.PREFS, Context.MODE_PRIVATE)

    fun on(context: Context) = prefs(context).getBoolean(KEY, false)

    fun set(context: Context, on: Boolean) = prefs(context).edit().putBoolean(KEY, on).apply()

    /** The night chosen in the calls settings, in hours of this phone's clock. */
    fun setNight(context: Context, from: Int, to: Int) = prefs(context).edit().putInt(KEY_NIGHT_FROM, from).putInt(KEY_NIGHT_TO, to).apply()

    /** Until the page says, the night is the server's usual one. */
    private fun night(context: Context) = prefs(context).run { isNight(getInt(KEY_NIGHT_FROM, 22), getInt(KEY_NIGHT_TO, 7), LocalTime.now().hour) }

    /** The back camera with a light, or null. Turning it on needs no permission. */
    fun light(context: Context): String? = runCatching {
        val cameras = context.getSystemService(CameraManager::class.java)
        cameras.cameraIdList.firstOrNull {
            val camera = cameras.getCameraCharacteristics(it)
            camera[CameraCharacteristics.FLASH_INFO_AVAILABLE] == true && camera[CameraCharacteristics.LENS_FACING] == CameraCharacteristics.LENS_FACING_BACK
        }
    }.getOrNull()

    /** Blinks for call [id], if it's switched on, until [stop] or the ringing's end. */
    @Synchronized
    fun start(context: Context, id: String, loud: Boolean) {
        val app = context.applicationContext // the ringing may outlive the screen
        if (!on(app) || night(app) || call == id) return
        if (!loud && app.getSystemService(NotificationManager::class.java).currentInterruptionFilter > NotificationManager.INTERRUPTION_FILTER_ALL) return
        val camera = light(app) ?: return
        stop(app)
        call = id
        val began = SystemClock.elapsedRealtime()
        var step = 0
        main.post(object : Runnable {
            override fun run() = synchronized(CallerFlash) {
                if (call != id) return
                val time = SystemClock.elapsedRealtime() - began
                val on = step % 2 == 0
                if (on && (time > Ringer.RING_MS || time > HIDDEN_MS && !visible()) || !shine(app, camera, on)) return stop(app)
                main.postDelayed(this, BLINKS[step++ % BLINKS.size])
                Unit
            }
        })
    }

    /** Stops, if it blinks for call [id] (null: for any). */
    @Synchronized
    fun stop(context: Context, id: String? = null) {
        if (call == null || id != null && call != id) return
        call = null
        if (lit) light(context)?.let { shine(context, it, false) }
    }

    /** False if the light can't be had: another app has the camera, or the battery is too low. */
    private fun shine(context: Context, camera: String, on: Boolean): Boolean = runCatching {
        context.getSystemService(CameraManager::class.java).setTorchMode(camera, on)
        lit = on
    }.isSuccess

    private fun visible() = ActivityManager.RunningAppProcessInfo().also(ActivityManager::getMyMemoryState)
        .importance <= ActivityManager.RunningAppProcessInfo.IMPORTANCE_VISIBLE
}

/** Whether [hour] is in the night [from] an hour [to] another, the next day if it comes first; the same twice is no night. */
fun isNight(from: Int, to: Int, hour: Int) = if (from <= to) hour in from until to else hour >= from || hour < to
