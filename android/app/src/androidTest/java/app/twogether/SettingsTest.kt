package app.twogether

import android.content.ContentValues
import android.graphics.Bitmap
import android.graphics.Color
import android.media.AudioManager
import android.os.SystemClock
import android.provider.MediaStore
import org.junit.Assert.assertTrue
import org.junit.Test

/** What she changes in the settings, and what it does outside the page: notifications, the app's own screens. */
class SettingsTest : Grandma() {
    /** Her phone speaks English, she reads Persian: the call too, wherever it shows. */
    @Test
    fun persianEverywhere() {
        signsIn()
        Phone.tap("Settings")
        Phone.scrollTo("Language System").click()
        Phone.tap("فارسی")
        Phone.sees("تنظیمات")
        Phone.closeApp()
        Sam.callsGrandma()
        Phone.sees("تماس تصویری ورودی") // Android writes the two buttons in the phone's language
        Sam.taps("Cancel call")
        Phone.openNotifications()
        Phone.sees("تماس تصویری بی‌پاسخ")
        Phone.sees("تماس مجدد")
        Phone.home()
        Phone.lock()
        Sam.taps("Voice call Grandma")
        Phone.sees("تماس صوتی ورودی")
        Phone.tap("رد کردن")
        Sam.sees("Call declined")
    }

    @Test
    fun darkTheme() {
        signsIn()
        val dark = { Phone.shareOfScreen { Color.red(it) + Color.green(it) + Color.blue(it) < 200 } }
        assertTrue("light at first", dark() < 0.5)
        Phone.tap("Settings")
        Phone.tap("Theme System")
        Phone.tap("Dark")
        Phone.wait("the page to go dark") { dark() > 0.7 }
        Phone.scrollTo("Sign out").click()
        Phone.tap("Sign out")
        Phone.sees("Paste the invite link")
        Phone.wait("the app's own screen dark too") { dark() > 0.7 }
    }

    /** A clock with 24 hours, and when she sleeps, picked from the list of hours Android opens. */
    @Test
    fun herClockAndHerNight() {
        signsIn()
        Phone.tap("Settings")
        Phone.tap("Show the time in 12 hours")
        Phone.tap("24 hours (14:30)")
        Phone.sees("22:00 – 07:00").click()
        Phone.tap("22:00")
        Phone.tap("20:00")
        Phone.tap("Save")
        Phone.sees("20:00 – 07:00")
    }

    /** Does the phone ring? She tries it before anyone calls. */
    @Test
    fun soundAndCameraCheck() {
        signsIn()
        Phone.tap("Settings")
        Phone.tap("Sound and camera check")
        allowsCameraAndMicrophone()
        Phone.sees("the bar moves when your microphone hears you")
        Phone.tap("Play the ringtone")
        Phone.starts("ringing", Phone::rings)
        Phone.sees("Your phone rings")
        Phone.tap("Stop")
        Phone.stops("ringing", Phone::rings)
        Phone.setRinger(AudioManager.RINGER_MODE_SILENT)
        Phone.tap("Play the ringtone")
        Phone.sees("Your phone is on silent: calls make no sound.")
    }

    /** One "Don't allow" is enough: the check then says what's missing, instead of asking on. */
    @Test
    fun noCameraAndMicrophoneForTheCheck() {
        signsIn()
        Phone.tap("Settings")
        Phone.tap("Sound and camera check")
        Phone.tap("Don't allow")
        Phone.sees("Couldn't use the camera")
        Phone.sees("Couldn't use the microphone")
    }

    @Test
    fun choosesAPhotoOfHerself() {
        val picture = Bitmap.createBitmap(400, 400, Bitmap.Config.ARGB_8888).apply { eraseColor(Color.rgb(255, 128, 0)) }
        val images = Phone.context.contentResolver
        val file = images.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, ContentValues().apply {
            put(MediaStore.Images.Media.DISPLAY_NAME, "grandma.png")
            put(MediaStore.Images.Media.MIME_TYPE, "image/png")
        })!!
        images.openOutputStream(file)!!.use { picture.compress(Bitmap.CompressFormat.PNG, 100, it) }
        try {
            signsIn()
            Phone.tap("Settings")
            Phone.tap("Your profile: Grandma. Change your name or photo")
            Phone.tap("Change photo")
            Phone.wait("the photos") { Phone.ui.currentPackageName != Phone.context.packageName }
            Phone.ui.pressBack() // not now
            Phone.wait("the photos to go") { Phone.ui.currentPackageName == Phone.context.packageName }
            SystemClock.sleep(1000) // they slide away, and would take the next tap
            Phone.tap("Change photo")
            Phone.choosesTheFirstPhoto()
            Phone.tap("Use photo")
            Phone.sees("Your photo was changed.")
            Phone.sees("Remove photo")
        } finally {
            images.delete(file, null, null)
        }
    }

    @Test
    fun websiteOpensInTheBrowser() {
        signsIn()
        Phone.tap("Settings")
        Phone.scrollTo("Website").click()
        Phone.wait("the browser") { Phone.ui.currentPackageName != Phone.context.packageName }
    }
}
