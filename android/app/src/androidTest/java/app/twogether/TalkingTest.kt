package app.twogether

import android.graphics.Color
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.view.KeyEvent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test

/** Grandma and Sam talk, and she does other things with her phone meanwhile. */
class TalkingTest : Grandma() {
    @Test
    fun callsSamFromTheApp() {
        signsIn()
        Phone.tap("Voice call Sam")
        allowsCameraAndMicrophone(video = false)
        Sam.sees("Grandma")
        Sam.taps("Accept")
        Sam.hearsGrandma()
        Sam.taps("End call")
        Phone.sees("Call ended")
    }

    @Test
    fun samDoesNotWantToTalk() {
        signsIn()
        Phone.tap("Video call Sam")
        allowsCameraAndMicrophone()
        Phone.sees("Ringing")
        Sam.taps("Decline")
        Phone.sees("Call declined")
    }

    /** She looks something up during the call: Sam stays in a small window, and the call goes on. */
    @Test
    fun usesAnotherAppDuringTheCall() {
        talksWithSam()
        Phone.home()
        val window = Phone.wait("the small window") { Phone.smallWindow() }
        assertTrue("upright, as she holds the phone: $window", window.height() > window.width())
        Sam.hearsAndSeesGrandma()
        Phone.openNotifications()
        Phone.sees("In a call")
        Phone.tap("In a call")
        Phone.wait("the whole screen again") { Phone.smallWindow() == null }
        Sam.hearsAndSeesGrandma()
        Phone.home()
        Phone.wait("the small window") { Phone.smallWindow() }
        Sam.taps("End call")
        Phone.wait("the small window to close") { Phone.smallWindow() == null }
    }

    @Test
    fun backAndLinksDoNotEndTheCall() {
        talksWithSam()
        repeat(3) { Phone.ui.pressBack() }
        Phone.openLink("twogether://localhost:8543/calls/")
        assertFalse(Phone.nowSees("Connect to localhost:8543?"))
        Sam.hearsAndSeesGrandma()
        Phone.sees("End call")
    }

    /** The volume keys change how loud she hears Sam, whichever volume Android plays the call at. */
    @Test
    fun volumeKeysChangeTheCallAndNothingElse() {
        talksWithSam()
        val heard = Phone.wait("Sam's voice") { Phone.heardAt(AudioManager.STREAM_VOICE_CALL, AudioManager.STREAM_MUSIC) }
        val volumes = { listOf(AudioManager.STREAM_VOICE_CALL, AudioManager.STREAM_MUSIC, AudioManager.STREAM_RING, AudioManager.STREAM_ALARM).associateWith(Phone.audio::getStreamVolume) }
        val before = volumes()
        Phone.ui.pressKeyCode(KeyEvent.KEYCODE_VOLUME_DOWN)
        Phone.wait("Sam to get quieter", 5) { volumes()[heard]!! < before[heard]!! }
        assertEquals("only Sam", before - heard, volumes() - heard)
        Phone.ui.pressKeyCode(KeyEvent.KEYCODE_VOLUME_UP)
        Phone.wait("Sam to get louder", 5) { volumes() == before }
    }

    /** A voice call is heard at the ear, until she wants it aloud. */
    @Test
    fun speakerButton() {
        assumeTrue("a phone with a speaker at the ear", Phone.audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS).any { it.type == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE })
        signsIn()
        Sam.callsGrandma("Voice")
        Phone.tap("Accept")
        allowsCameraAndMicrophone(video = false)
        Sam.hearsGrandma()
        Phone.wait("the sound at the ear") { Phone.audio.communicationDevice?.type == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE }
        Phone.tap("Speaker")
        Phone.wait("the sound aloud") { Phone.audio.communicationDevice?.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }
        Phone.tap("Speaker")
        Phone.wait("the sound at the ear again") { Phone.audio.communicationDevice?.type == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE }
    }

    @Test
    fun someoneElseCallsMeanwhile() {
        talksWithSam()
        Computer.ask("/mina/calls", "video")
        Phone.sees("Mina")
        assertFalse("no ringing into the call", Phone.rings())
        Phone.tap("Decline")
        Phone.seesNoMore("Mina")
        Sam.hearsAndSeesGrandma()
    }

    /** Sam helps her with the phone: sees her screen and points at things on it. */
    @Test
    fun samSeesHerScreenAndPointsAtThings() {
        Phone.shell("appops set ${Phone.context.packageName} SYSTEM_ALERT_WINDOW allow")
        talksWithSam()
        Sam.taps("More options")
        Sam.taps("Ask to see their screen")
        Phone.sees("Sam wants to see your screen")
        Phone.tap("Show my screen")
        Phone.sharesTheScreen()
        Sam.sees("Grandma's screen")
        Phone.home()
        Phone.sees("Chrome")
        Sam.hearsAndSeesGrandma()
        val ink = { Phone.shareOfScreen { Color.red(it) > 200 && Color.green(it) < 110 && Color.blue(it) < 110 } }
        val before = ink()
        Sam.draws()
        Phone.wait("Sam's line on the screen", 5) { ink() > before + 0.001 }
        Phone.wait("the line to fade", 15) { ink() <= before + 0.0005 }
        Phone.openNotifications()
        Phone.sees("Sharing your screen")
        Phone.tap("Stop sharing")
        Phone.sees("End call")
        Sam.hearsAndSeesGrandma()
    }

    @Test
    fun changesHerMindAboutSharing() {
        talksWithSam()
        Phone.tap("More options")
        Phone.tap("Share your screen")
        Phone.tap("Show my screen")
        Phone.wait("Android's question") { Phone.ui.currentPackageName == "com.android.systemui" }
        Phone.tap("Cancel")
        Phone.sees("End call")
        assertFalse(Phone.nowSees("You're sharing your screen"))
        Sam.hearsAndSeesGrandma()
    }
}
