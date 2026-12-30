package app.twogether

import android.graphics.Color
import android.media.AudioManager
import android.os.SystemClock
import android.view.KeyEvent
import org.json.JSONObject
import androidx.test.uiautomator.By
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalTime

/** Someone calls while 2gether isn't open on Grandma's phone. */
class RingingTest : Grandma() {
    @Test
    fun answersWhileUsingThePhoneForSomethingElse() {
        signsIn()
        Phone.home()
        Sam.callsGrandma()
        Phone.sees("Incoming video call")
        Phone.sees("Sam")
        Phone.starts("ringing", Phone::rings)
        Sam.sees("The phone is ringing")
        Phone.tap("Video") // Android's own word for answering a video call
        allowsCameraAndMicrophone()
        Sam.hearsAndSeesGrandma()
        Phone.stops("ringing", Phone::rings)
        Phone.tap("End call")
        Sam.sees("Call ended")
    }

    @Test
    fun declinesFromTheNotification() {
        signsIn()
        Phone.home()
        Sam.callsGrandma("Voice")
        Phone.sees("Incoming voice call")
        Phone.starts("ringing", Phone::rings)
        Phone.tap("Decline")
        Phone.stops("ringing", Phone::rings)
        Sam.sees("Call declined")
        Phone.seesNoMore("Incoming voice call")
    }

    /** The open app rings by itself; once she goes elsewhere, she can still answer or decline. */
    @Test
    fun leavesTheAppWhileItRings() {
        signsIn()
        Sam.callsGrandma()
        Phone.sees("Decline")
        Phone.starts("ringing", Phone::rings)
        Phone.home()
        Phone.sees("Incoming video call")
        assertTrue("it rings on", Phone.rings())
        Phone.tap("Decline")
        Sam.sees("Call declined")
        Phone.stops("ringing", Phone::rings)
    }

    /** Sam has a photo: it fills the lock screen, so she knows who it is without reading. */
    @Test
    fun seesSamsPhotoOnTheLockedPhone() {
        Computer.ask("/sam/photo")
        signsIn()
        Phone.lock()
        Sam.callsGrandma()
        Phone.sees("Incoming video call")
        Phone.wait("Sam's photo") { Phone.shareOfScreen { Color.red(it) > 180 && Color.green(it) in 60..160 && Color.blue(it) < 60 } > 0.3 }
        Phone.tap("Decline")
        Sam.sees("Call declined")
    }

    /** A slow phone, busy while the app opens: put away as soon as she's signed in, it still rings. */
    @Test
    fun ringsOnASlowPhoneRightAfterSigningIn() {
        Phone.busy { signsIn() }
        Phone.home()
        Sam.callsGrandma("Voice")
        Phone.sees("Incoming voice call")
        Phone.starts("ringing", Phone::rings)
        Phone.tap("Decline")
        Sam.sees("Call declined")
    }

    /** She taps the notification itself, with the phone held sideways. */
    @Test
    fun opensTheRingingScreenFromTheNotification() {
        signsIn()
        Phone.home()
        Phone.ui.setOrientationLandscape()
        try {
            Sam.callsGrandma("Voice")
            Phone.tap("Incoming voice call")
            Phone.tap("Accept")
            allowsCameraAndMicrophone(video = false)
            Sam.hearsGrandma()
        } finally {
            Phone.ui.setOrientationNatural()
            Phone.ui.unfreezeRotation()
        }
    }

    /** She turns the phone while it rings: the screen turns with it, but isn't built anew. A tap on Accept in that moment was lost. */
    @Test
    fun turnsThePhoneOnItsSideWhileItRings() = turnsWhileItRings(onItsSide = true)

    /** And upright: Sam's letter, left out where there's no room for it, is there again. */
    @Test
    fun turnsThePhoneUprightWhileItRings() = turnsWhileItRings(onItsSide = false)

    private fun turnsWhileItRings(onItsSide: Boolean) {
        fun turns(side: Boolean) = if (side) Phone.ui.setOrientationLandscape() else Phone.ui.setOrientationNatural()
        fun isOnItsSide() = Phone.ui.displayWidth > Phone.ui.displayHeight
        signsIn()
        Phone.home()
        try {
            turns(!onItsSide)
            Sam.callsGrandma("Voice")
            Phone.tap("Incoming voice call")
            Phone.sees("Accept")
            Phone.wait("the ringing screen to be as the phone is held") { isOnItsSide() != onItsSide }
            SystemClock.sleep(1_000)
            val screen = Phone.wait("the ringing screen") { runCatching { Phone.ringingScreen() }.getOrNull() }
            turns(onItsSide)
            Phone.wait("the screen to turn") { isOnItsSide() == onItsSide }
            SystemClock.sleep(1_000)
            assertSame("the ringing screen", screen, Phone.ringingScreen())
            if (!onItsSide) Phone.wait("Sam's letter") { Phone.ui.findObject(By.text("S")) }
            Phone.sees("Decline")
            Phone.tap("Accept")
            allowsCameraAndMicrophone(video = false)
            Sam.hearsGrandma()
        } finally {
            Phone.ui.setOrientationNatural()
            Phone.ui.unfreezeRotation()
        }
    }

    /** The power button at the very moment a call comes, before and after: she can always answer or decline. */
    @Test
    fun locksThePhoneAsTheCallComes() {
        signsIn()
        for (moment in 0L..600L step 150) {
            Sam.callsGrandma("Voice")
            SystemClock.sleep(moment)
            Phone.lock()
            Phone.sees("Incoming voice call")
            Phone.starts("ringing", Phone::rings)
            Phone.tap("Decline")
            Sam.sees("Call declined")
            Phone.stops("ringing", Phone::rings)
            Phone.unlock()
            Phone.sees("Contacts")
        }
    }

    @Test
    fun answersOnTheLockedPhone() {
        signsIn()
        Phone.lock()
        Sam.callsGrandma()
        Phone.sees("Incoming video call")
        assertTrue("the screen lights up", Phone.ui.isScreenOn)
        Phone.sees("Sam")
        Phone.starts("ringing", Phone::rings)
        Phone.tap("Accept")
        Phone.typesThePin()
        allowsCameraAndMicrophone()
        Sam.hearsAndSeesGrandma()
        Phone.stops("ringing", Phone::rings)
    }

    @Test
    fun declinesOnTheLockedPhone() {
        signsIn()
        Phone.lock()
        Sam.callsGrandma("Voice")
        Phone.sees("Incoming voice call")
        Phone.starts("ringing", Phone::rings)
        Phone.tap("Decline")
        Phone.stops("ringing", Phone::rings)
        Sam.sees("Call declined")
        Phone.seesNoMore("Incoming voice call")
    }

    @Test
    fun missesACallAndCallsBack() {
        signsIn()
        Phone.home()
        Sam.callsGrandma()
        Phone.starts("ringing", Phone::rings)
        Sam.taps("Cancel call")
        Phone.stops("ringing", Phone::rings)
        Phone.openNotifications()
        Phone.sees("Missed video call")
        Phone.sees("Sam")
        Phone.tap("Call back")
        allowsCameraAndMicrophone()
        Sam.taps("Accept with video")
        Sam.hearsAndSeesGrandma()
        Phone.openNotifications()
        assertFalse("the missed call is done", Phone.nowSees("Missed video call"))
    }

    @Test
    fun nobodyAnswersInTime() {
        signsIn()
        Phone.lock()
        Sam.callsGrandma("Voice")
        Phone.starts("ringing", Phone::rings)
        Sam.sees("No answer")
        Phone.stops("ringing", Phone::rings)
        Phone.sees("Missed voice call", 30)
    }

    /** The phone lost its connection while it rang, so nobody can tell it that the call is over. */
    @Test
    fun stopsRingingByItself() {
        signsIn()
        Phone.closeApp()
        Sam.callsGrandma()
        Phone.starts("ringing", Phone::rings)
        Phone.stopDelivering()
        Phone.wait("the ringing to end after 45 seconds", 60) { !Phone.rings() }
        Phone.seesNoMore("Incoming video call")
    }

    @Test
    fun answersOnAnotherDevice() {
        signsIn()
        Phone.home()
        Sam.callsGrandma()
        Phone.starts("ringing", Phone::rings)
        Computer.ask("/elsewhere", "accept")
        Phone.stops("ringing", Phone::rings)
        Phone.openNotifications()
        assertFalse("not a missed call", Phone.nowSees("Missed video call"))
    }

    @Test
    fun silentPhoneRingsLouderWhenSamAsks() {
        sleeps(0, 0)
        signsIn()
        val alarm = Phone.audio.getStreamVolume(AudioManager.STREAM_ALARM)
        Phone.setRinger(AudioManager.RINGER_MODE_SILENT)
        Phone.home()
        Sam.callsGrandma()
        Phone.sees("Incoming video call")
        Sam.sees("The phone is on silent")
        Sam.taps("Ring louder")
        Phone.starts("ringing out loud", Phone::ringsLoud)
        assertEquals("as loud as it gets", Phone.audio.getStreamMaxVolume(AudioManager.STREAM_ALARM), Phone.audio.getStreamVolume(AudioManager.STREAM_ALARM))
        Sam.sees("The phone is ringing loudly")
        Phone.ui.pressKeyCode(KeyEvent.KEYCODE_VOLUME_DOWN) // in the home screen
        Phone.stops("ringing out loud", Phone::ringsLoud)
        Phone.tap("Decline")
        Sam.sees("Call declined")
        Phone.openApp()
        Phone.sees("Contacts")
        Phone.wait("the alarm clock as loud as before", 5) { Phone.audio.getStreamVolume(AudioManager.STREAM_ALARM) == alarm }
    }

    @Test
    fun louderRingOnTheLockedPhoneStopsWithAVolumeKeyAndWithDecline() {
        sleeps(0, 0)
        signsIn()
        Phone.setRinger(AudioManager.RINGER_MODE_VIBRATE)
        Phone.lock()
        Sam.callsGrandma("Voice")
        Phone.sees("Incoming voice call")
        Sam.sees("The phone is on vibrate")
        Sam.taps("Ring louder")
        Phone.starts("ringing out loud", Phone::ringsLoud)
        Phone.ui.pressKeyCode(KeyEvent.KEYCODE_VOLUME_UP)
        Phone.stops("ringing out loud", Phone::ringsLoud)
        Phone.sees("Incoming voice call")
        Phone.tap("Decline")
        Sam.sees("Call declined")
        Phone.stops("ringing", Phone::ringsLoud)
    }

    @Test
    fun doNotDisturbKeepsQuiet() {
        signsIn()
        Phone.doNotDisturb(true)
        Phone.home()
        Sam.callsGrandma()
        Sam.sees("Do Not Disturb is on")
        assertFalse(Phone.rings())
    }

    /** "Ring louder" that comes after she declined must not start it again. */
    @Test
    fun lateMessageDoesNotRingAgain() {
        signsIn()
        Phone.home()
        Phone.stopDelivering()
        Sam.callsGrandma()
        val message = Phone.heldBack()
        Phone.deliver(message)
        Phone.starts("ringing", Phone::rings)
        Phone.tap("Decline")
        Phone.stops("ringing", Phone::rings)
        Phone.deliver(message.put("loud", "1"))
        Phone.staysQuiet()
    }

    /** Only the server she uses may ring her phone. */
    @Test
    fun strangersServerCannotRing() {
        signsIn()
        Phone.home()
        Phone.stopDelivering()
        Sam.callsGrandma()
        val message = Phone.heldBack()
        Phone.deliver(message, sender = "999999999999")
        Phone.deliver(JSONObject(message.toString()).put("server", "https://stranger.example"))
        Phone.staysQuiet()
    }

    @Test
    fun saysWhoIsCallingAndBlinks() {
        sleeps(0, 0)
        signsIn()
        Phone.tap("Settings")
        Phone.scrollTo("Say who is calling").click()
        Phone.scrollTo("Blink while it rings").click()
        Phone.home()
        val blinks = Phone.blinks {
            Sam.callsGrandma()
            Phone.starts("speaking", Phone::speaks)
            Phone.tap("Decline")
            Phone.stops("speaking", Phone::speaks)
            Phone.stops("ringing", Phone::rings)
        }
        assertTrue("the light blinks ($blinks)", blinks >= 2)
        Sam.sees("Call declined")
    }

    /** In her night the phone still rings, but Sam can't make it louder, and the light stays off. */
    @Test
    fun atNightItRingsNoLouderAndDoesNotBlink() {
        val hour = LocalTime.now().hour
        sleeps((hour + 23) % 24, (hour + 2) % 24)
        signsIn()
        Phone.tap("Settings")
        Phone.scrollTo("Blink while it rings").click()
        Phone.setRinger(AudioManager.RINGER_MODE_SILENT)
        Phone.home()
        val blinks = Phone.blinks {
            Sam.callsGrandma()
            Phone.sees("Incoming video call")
            Sam.sees("The phone is on silent")
            Sam.taps("Ring louder")
            Sam.sees("It's quiet time for Grandma now")
            SystemClock.sleep(3_000)
            assertFalse("still on silent", Phone.ringsLoud())
            Phone.tap("Decline")
        }
        assertEquals("no light", 0, blinks)
    }

    @Test
    fun simpleModeHasOneAnswerButton() {
        signsIn()
        Phone.tap("Settings")
        Phone.scrollTo("Simple mode").click()
        Phone.lock()
        Sam.callsGrandma()
        Phone.sees("Incoming video call")
        assertFalse(Phone.nowSees("Accept"))
        Phone.tap("Answer")
        Phone.typesThePin()
        allowsCameraAndMicrophone()
        Sam.hearsAndSeesGrandma()
    }

    /** She signed out: the phone is nobody's any more. */
    @Test
    fun signedOutPhoneDoesNotRing() {
        signsIn()
        Phone.tap("Settings")
        Phone.scrollTo("Sign out").click()
        Phone.sees("Sign out?")
        Phone.tap("Sign out")
        Phone.sees("Paste the invite link")
        Phone.home()
        Sam.callsGrandma()
        Phone.staysQuiet()
    }
}
