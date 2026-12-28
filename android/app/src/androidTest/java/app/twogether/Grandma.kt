package app.twogether

import android.Manifest
import android.content.pm.PackageManager
import android.media.AudioManager
import android.os.SystemClock
import org.junit.After
import org.junit.Before
import org.junit.Rule
import org.junit.rules.TestWatcher
import org.junit.runner.Description

/** Each test starts with Grandma's phone unlocked, not on silent, the app as just installed, and nobody in a call. */
abstract class Grandma {
    /** A failed test leaves a picture of the screen in /data/local/tmp. */
    @get:Rule
    val camera = object : TestWatcher() {
        override fun failed(e: Throwable, test: Description) {
            Phone.photograph(test.methodName)
        }
    }

    @Before
    fun aNewDay() {
        Computer.ask("/reset")
        Phone.unlock()
        Phone.doNotDisturb(false)
        Phone.setRinger(AudioManager.RINGER_MODE_NORMAL)
        Phone.forgetEverything()
        Phone.startDelivering()
    }

    @After
    fun endOfTheDay() = Phone.stopDelivering()

    private fun granted(permission: String) = Phone.context.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

    /** The very first time the app opens, Android asks about notifications. */
    fun allowsNotifications() {
        if (!granted(Manifest.permission.POST_NOTIFICATIONS)) Phone.tap("Allow")
    }

    fun opensTheApp() {
        Phone.openApp()
        allowsNotifications()
    }

    /** Signs in with the message someone in the family sent, as pasted into the app. */
    fun signsIn(link: String = Computer.ask("/link")) {
        opensTheApp()
        Phone.sees("Paste the invite link")
        Phone.write("Hello Grandma, tap this: $link")
        Phone.tap("Connect")
        Phone.tap("Contacts")
        Phone.sees("Sam")
    }

    /** Her night, from an hour to another (the same twice is none), whenever the test runs. Sam's too: he calls without being asked. */
    fun sleeps(from: Int, to: Int) {
        Computer.ask("/night", """{"from": $from, "to": $to}""")
    }

    /** The first call: Android asks about the camera and microphone, once for the phone; after that
     *  only 2gether does, once for each server. */
    fun allowsCameraAndMicrophone(video: Boolean = true) {
        val missing = { !granted(Manifest.permission.RECORD_AUDIO) || video && !granted(Manifest.permission.CAMERA) }
        if (!missing()) return Phone.tap("Allow")
        while (missing()) {
            Phone.tap("While using the app")
            SystemClock.sleep(500)
        }
    }

    /** Signed in and in a video call with Sam, who hears and sees her. */
    fun talksWithSam() {
        signsIn()
        Sam.callsGrandma()
        Phone.tap("Accept with video")
        allowsCameraAndMicrophone()
        Sam.hearsAndSeesGrandma()
        Phone.sees("End call")
    }
}
