package app.twogether

import android.app.Activity
import android.app.KeyguardManager
import android.app.LocaleManager
import android.app.NotificationManager
import android.app.UiModeManager
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioManager
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Rect
import android.hardware.camera2.CameraManager
import android.net.Uri
import android.os.LocaleList
import android.os.SystemClock
import android.provider.MediaStore
import android.provider.Settings
import android.view.KeyEvent
import android.webkit.WebStorage
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.runner.lifecycle.ActivityLifecycleMonitorRegistry
import androidx.test.runner.lifecycle.Stage
import androidx.test.uiautomator.By
import androidx.test.uiautomator.Configurator
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiObject2
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.regex.Pattern
import kotlin.concurrent.thread

/** What the computer running the tests does (tests/android-e2e.mjs): Sam, and Google's part. */
object Computer {
    private const val DOOR = "http://localhost:8541"

    fun ask(path: String, body: String = ""): String {
        val c = URL("$DOOR$path").openConnection() as HttpURLConnection
        c.requestMethod = "POST"
        c.connectTimeout = 5_000
        c.readTimeout = 40_000
        c.doOutput = true
        c.outputStream.use { it.write(body.toByteArray()) }
        if (c.responseCode >= 400) throw AssertionError(c.errorStream.reader().readText())
        return c.inputStream.reader().readText()
    }
}

/** Sam, in a browser. */
object Sam {
    fun callsGrandma(kind: String = "Video") = taps("$kind call Grandma")
    fun taps(label: String) = Computer.ask("/sam/tap", label)
    fun sees(text: String) = Computer.ask("/sam/sees", text)
    fun hearsAndSeesGrandma() = Computer.ask("/sam/hears-and-sees")
    fun hearsGrandma() = Computer.ask("/sam/hears-and-sees", "sound")
    fun draws() = Computer.ask("/sam/draws")
}

/** Grandma's phone, used as a person uses it: what the screen says, taps, keys, and what is heard. */
object Phone {
    private const val PIN = "2580"
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    val context: Context = instrumentation.targetContext
    val ui: UiDevice = UiDevice.getInstance(instrumentation).also {
        Configurator.getInstance().waitForIdleTimeout = 0 // the ringing screen never stands still: [wait] waits
    }
    val audio: AudioManager = context.getSystemService(AudioManager::class.java)
    private val notifications = context.getSystemService(NotificationManager::class.java)

    fun shell(command: String): String = ui.executeShellCommand(command)

    /** Android's own question before every share: yes, all of it. */
    fun sharesTheScreen() {
        wait("Android's question") { ui.currentPackageName == "com.android.systemui" }
        tap("Share screen")
    }

    /** Android's photo chooser: taps the picture, and "Done" where it asks for that. */
    fun choosesTheFirstPhoto() {
        wait("the photos") { ui.currentPackageName != context.packageName }
        wait("the photo to be chosen", 40) {
            if (nowSees("Crop the photo")) return@wait true
            fun next() = ui.findObject(By.text("Done")) ?: ui.findObject(By.desc(Pattern.compile("(?i)(photo|image|media item) taken .*")))
            val before = next()?.visibleCenter
            SystemClock.sleep(1000) // it slides in, and its banners come and go: a tap beside a moving picture closes it
            next()?.takeIf { it.visibleCenter == before }?.click()
            null
        }
    }

    // ---------- what the screen says ----------

    private fun find(pattern: Pattern): UiObject2? = ui.findObject(By.text(pattern)) ?: ui.findObject(By.desc(pattern))

    /** What the whole screen says, for a failed test's message. */
    fun says(): String = ui.findObjects(By.text(Pattern.compile("(?s).+"))).mapNotNull { runCatching { it.text }.getOrNull() }.joinToString(" | ")

    fun <T> wait(what: String, seconds: Int = 20, check: () -> T?): T {
        val end = SystemClock.elapsedRealtime() + seconds * 1000
        while (SystemClock.elapsedRealtime() < end) {
            runCatching(check).getOrNull()?.takeIf { it != false }?.let { return it }
            SystemClock.sleep(100)
        }
        throw AssertionError("Grandma waited for $what. The screen: ${says()}")
    }

    fun sees(text: String, seconds: Int = 20): UiObject2 = wait("“$text”", seconds) { find(Pattern.compile("(?s).*\\Q$text\\E.*")) }
    fun nowSees(text: String) = find(Pattern.compile("(?s).*\\Q$text\\E.*")) != null
    fun seesNoMore(text: String, seconds: Int = 20) = wait("“$text” to go", seconds) { !nowSees(text) }

    /** Taps what says exactly this (Android puts a sign before some words): a button rather than a title of the same words. */
    fun tap(text: String, seconds: Int = 20) = wait("“$text” to tap", seconds) {
        val exactly = Pattern.compile("[^\\p{L}\\p{N}]*\\Q$text\\E[^\\p{L}\\p{N}]*", Pattern.CASE_INSENSITIVE)
        val all = (ui.findObjects(By.text(exactly)) + ui.findObjects(By.desc(exactly))).filter { "inputmethod" !in it.applicationPackage } // the keyboard has "Settings" too
        val button = all.firstOrNull { it.isClickable } ?: all.firstOrNull() ?: return@wait null
        val place = button.visibleBounds
        SystemClock.sleep(150)
        if (button.visibleBounds != place) return@wait null // still sliding in
        button.click()
        true
    }.let {}

    /** Answers a question that only comes once on a phone, if it comes. */
    fun answerIfAsked(answer: String, seconds: Int = 3) {
        runCatching { tap(answer, seconds) }
    }

    /** Scrolls down until it's there. */
    fun scrollTo(text: String): UiObject2 = wait("“$text” further down", 30) {
        val exactly = Pattern.compile("\\Q$text\\E")
        (ui.findObject(By.text(exactly)) ?: ui.findObject(By.desc(exactly)))?.takeIf { it.visibleBounds.height() > 20 }
            ?: null.also { ui.swipe(ui.displayWidth / 2, ui.displayHeight * 3 / 4, ui.displayWidth / 2, ui.displayHeight / 2, 20) }
    }

    fun write(text: String) = writeIn(text) { true }
    fun writePassword(text: String) = writeIn(text) { it == ui.findObjects(By.clazz("android.widget.EditText")).last() } // below the username

    private fun writeIn(text: String, field: (UiObject2) -> Boolean) = wait("a field to write in") {
        ui.findObjects(By.clazz("android.widget.EditText")).firstOrNull(field)?.let {
            it.text = text
            true
        }
    }.let {}

    /** Pulls down the notifications. */
    fun openNotifications() = ui.openNotification()

    /** Whether a small window with the call is on the screen, over whatever else is there. */
    fun smallWindow(): Rect? = instrumentation.uiAutomation.windows.firstOrNull { it.isInPictureInPictureMode }?.let { w -> Rect().also(w::getBoundsInScreen) }

    /** How much of the screen, or of a [part] of it, has a colour like this one, from 0 to 1 (every tenth point is looked at). */
    fun shareOfScreen(part: Rect? = null, like: (Int) -> Boolean): Double {
        val picture = instrumentation.uiAutomation.takeScreenshot().copy(Bitmap.Config.ARGB_8888, false)
        val area = part ?: Rect(0, 0, picture.width, picture.height)
        var hits = 0
        var all = 0
        for (y in area.top until area.bottom step 10) for (x in area.left until area.right step 10) {
            all++
            if (like(picture.getPixel(x, y))) hits++
        }
        return hits.toDouble() / all
    }

    /** Her own picture in the call is there, and not black: twice, as Sam's shows through while it fades in.
     *  (Seen once: Android named it "Unable to play media." The picture itself decides.) */
    fun seesHerself() = wait("her own picture, not black") {
        fun there() = ui.findObjects(By.text(Pattern.compile("Your camera|Unable to play media\\."))).map { it.visibleBounds }.firstOrNull { it.width() > 100 && it.height() > 100 }
            ?.takeIf { shareOfScreen(it) { c -> Color.red(c) + Color.green(c) + Color.blue(c) < 60 } < 0.5 }
        there()?.let { SystemClock.sleep(1_000); there() }
    }

    // ---------- what is heard ----------

    /** Which of these volumes a sound plays at now. */
    fun heardAt(vararg streams: Int) = audio.activePlaybackConfigurations.map { it.audioAttributes.volumeControlStream }.firstOrNull { it in streams }

    private fun playing(usage: Int) = audio.activePlaybackConfigurations.any { it.audioAttributes.usage == usage }
    fun rings() = playing(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
    fun ringsLoud() = playing(AudioAttributes.USAGE_ALARM)
    fun starts(what: String, heard: () -> Boolean) = wait("the phone to start: $what") { heard() }
    fun stops(what: String, heard: () -> Boolean) = wait("the phone to stop: $what", 5) { !heard() }

    fun speaks() = audio.activePlaybackConfigurations.any { it.audioAttributes.contentType == AudioAttributes.CONTENT_TYPE_SPEECH }

    /** Nothing rings, and nothing says that someone calls, for as long as a message may take. */
    fun staysQuiet() {
        val end = SystemClock.elapsedRealtime() + 4_000
        while (SystemClock.elapsedRealtime() < end) {
            if (rings() || ringsLoud() || nowSees("Incoming")) throw AssertionError("The phone rings. The screen: ${says()}")
            SystemClock.sleep(100)
        }
    }

    fun buzzes() = shell("dumpsys vibrator_manager").substringAfter("CurrentVibration", "").lineSequence().firstOrNull()?.contains("null") == false

    /** The camera light, as it goes on and off while [during] runs: how often it lit up. */
    fun blinks(during: () -> Unit): Int {
        var lit = 0
        val cameras = context.getSystemService(CameraManager::class.java)
        val watch = object : CameraManager.TorchCallback() {
            override fun onTorchModeChanged(camera: String, on: Boolean) { if (on) lit++ }
        }
        cameras.registerTorchCallback(context.mainExecutor, watch)
        try { during() } finally { cameras.unregisterTorchCallback(watch) }
        return lit
    }

    /** A slow phone: while [during] runs, the app gets to its screen only every second and a half. */
    fun busy(during: () -> Unit) {
        val until = SystemClock.elapsedRealtime() + 20_000
        var done = false
        val work = thread { while (!done && SystemClock.elapsedRealtime() < until) { instrumentation.runOnMainSync { SystemClock.sleep(1500) }; SystemClock.sleep(20) } }
        try { during() } finally { done = true; work.join() }
    }

    fun photograph(name: String) = shell("screencap -p /data/local/tmp/$name.png")

    // ---------- the phone itself ----------

    /** The switch on the phone's side. */
    fun setRinger(mode: Int) = shell("cmd audio set-ringer-mode ${when (mode) { AudioManager.RINGER_MODE_SILENT -> "SILENT"; AudioManager.RINGER_MODE_VIBRATE -> "VIBRATE"; else -> "NORMAL" }}")
    fun doNotDisturb(on: Boolean) = shell("cmd notification set_dnd ${if (on) "priority" else "off"}")

    fun home() = ui.pressHome()
    /** Swipes up to the home screen; again, as anyone would, when the phone didn't take it for that. */
    fun swipesHome() = wait("the home screen") {
        ui.swipe(ui.displayWidth / 2, ui.displayHeight - 5, ui.displayWidth / 2, ui.displayHeight / 3, 15)
        SystemClock.sleep(1500)
        // A slow phone takes the swipe for "show the open apps": not home yet.
        smallWindow() != null || (ui.currentPackageName != context.packageName && !nowSees("Screenshot"))
    }.let {}

    private val lockScreen = context.getSystemService(KeyguardManager::class.java)

    /** Presses the power button of a phone with a PIN, as most have. */
    fun lock() {
        if (!lockScreen.isDeviceSecure) shell("locksettings set-pin $PIN")
        ui.pressKeyCode(KeyEvent.KEYCODE_POWER)
        wait("the phone to lock") { !ui.isScreenOn && lockScreen.isDeviceLocked }
    }

    /** Android asks for the PIN: types it. */
    fun typesThePin() {
        sees("Enter PIN")
        shell("input text $PIN")
        shell("input keyevent ${KeyEvent.KEYCODE_ENTER}")
        wait("the phone to unlock") { !lockScreen.isKeyguardLocked }
        popUpsMayBeInvisible = true
    }

    /** After unlocking from an app on the lock screen, its own camera too, Android 17 (emulator 37.2) shows no
     *  app's pop-ups until it's locked again. */
    private var popUpsMayBeInvisible = true

    fun unlock() {
        ui.wakeUp()
        if (lockScreen.isDeviceLocked) {
            shell("wm dismiss-keyguard")
            typesThePin()
        }
        if (lockScreen.isDeviceSecure) shell("locksettings clear --old $PIN")
        if (popUpsMayBeInvisible) {
            ui.pressKeyCode(KeyEvent.KEYCODE_POWER)
            wait("the screen to go off") { !ui.isScreenOn }
            SystemClock.sleep(1_000)
            ui.wakeUp()
            popUpsMayBeInvisible = false
        }
        shell("wm dismiss-keyguard")
    }

    /** Taps 2gether's icon. */
    fun openApp() {
        context.startActivity(context.packageManager.getLaunchIntentForPackage(context.packageName)!!.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    /** Android's own camera app, which takes the camera from whoever has it. */
    fun opensTheCamera() {
        context.startActivity(Intent(MediaStore.INTENT_ACTION_STILL_IMAGE_CAMERA).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        wait("the camera app to have the camera") {
            // Its two questions, the first time on a phone: where photos were taken.
            for (answer in listOf("NEXT", "Don’t allow")) runCatching { ui.findObject(By.text(answer))?.click() }
            usesTheCamera("com.android.camera2") && run { SystemClock.sleep(1_500); usesTheCamera("com.android.camera2") } // not between two questions
        }
    }

    /** Another app, which has nothing to do with the camera. */
    fun opensTheSettings() = context.startActivity(Intent(Settings.ACTION_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))

    fun usesTheCamera(app: String = context.packageName) = shell("dumpsys media.camera").contains("Client Package Name: $app,")

    /** Taps a link in a message. */
    fun openLink(link: String) {
        context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(link)).setPackage(context.packageName).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    private fun screens(): List<Activity> {
        var all = emptyList<Activity>()
        instrumentation.runOnMainSync {
            val monitor = ActivityLifecycleMonitorRegistry.getInstance()
            all = Stage.entries.filter { it != Stage.DESTROYED }.flatMap { monitor.getActivitiesInStage(it) }
        }
        return all
    }

    /** The screen that rings: another one once it was built anew. */
    fun ringingScreen() = screens().single { it is IncomingCallActivity }

    /** Swipes the app away in the overview. */
    fun closeApp() {
        home()
        for (screen in screens()) screen.finishAndRemoveTask()
        wait("the app to close") { screens().isEmpty() }
    }

    /** As just installed: no server, nobody signed in. */
    fun forgetEverything() {
        closeApp()
        notifications.cancelAll()
        context.getSystemService(LocaleManager::class.java).applicationLocales = LocaleList.getEmptyLocaleList()
        context.getSystemService(UiModeManager::class.java).setApplicationNightMode(UiModeManager.MODE_NIGHT_AUTO)
        context.getSharedPreferences("twogether", Context.MODE_PRIVATE).edit().clear().commit()
        instrumentation.runOnMainSync { WebStorage.getInstance().deleteAllData() }
    }

    /** As if the app had worked with this server until now. */
    fun usesServer(address: String) {
        context.getSharedPreferences("twogether", Context.MODE_PRIVATE).edit().putString("server", address).commit()
    }

    // ---------- Google's part: brings the server's messages to the app, as Android does ----------

    private var delivery: Thread? = null
    @Volatile private var delivering = false

    fun startDelivering() {
        delivering = true
        delivery = thread {
            while (delivering) runCatching { nextMessage() }.getOrNull()?.let(::deliver)
        }
    }

    fun stopDelivering() {
        delivering = false
        delivery?.join()
        delivery = null
    }

    private fun nextMessage(): JSONObject? = Computer.ask("/ring").takeIf { it.isNotEmpty() }?.let(::JSONObject)

    /** With [stopDelivering]: the message Google holds for the phone. */
    fun heldBack(): JSONObject = wait("a message", 10, ::nextMessage)

    fun deliver(message: JSONObject, sender: String = "123456789012") {
        val intent = Intent("com.google.android.c2dm.intent.RECEIVE")
            .setClassName(context, "com.google.firebase.iid.FirebaseInstanceIdReceiver")
            .addFlags(Intent.FLAG_RECEIVER_FOREGROUND)
            .putExtra("from", sender)
            .putExtra("google.message_id", "test-${SystemClock.elapsedRealtimeNanos()}")
        for (key in message.keys()) intent.putExtra(key, message.getString(key))
        context.sendBroadcast(intent)
    }
}
