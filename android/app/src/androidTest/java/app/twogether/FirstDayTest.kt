package app.twogether

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Setting 2gether up: the server's address, invites, and what goes wrong on the way. */
class FirstDayTest : Grandma() {
    private fun connectsTo(address: String) {
        Phone.write(address)
        Phone.tap("Connect")
    }

    @Test
    fun typesWrongAddressesUntilItWorks() {
        opensTheApp()
        Phone.sees("2gether has no central server")
        connectsTo("I don't know :/")
        Phone.sees("That doesn't look like a server address.")
        connectsTo("http://localhost:8541") // a website, but not 2gether
        Phone.sees("This address isn't a 2gether server.")
        connectsTo("http://localhost:1") // nobody there
        Phone.sees("Couldn't reach the server")
        connectsTo("localhost:8543") // https, but anyone could have made its certificate
        Phone.sees("This server's certificate isn't valid, so 2gether won't connect to it.")
        connectsTo("http://localhost:8540")
        Phone.sees("Password")
    }

    /** Whatever is wrong with the address, she stays on the screen where she typed it, and can correct it there. */
    @Test
    fun correctsTheAddressOnTheSameScreen() {
        opensTheApp()
        connectsTo("http://localhost:85400") // a digit too many: no address has that
        Phone.sees("That doesn't look like a server address.")
        connectsTo("http://localhost:8544") // another website, which has a page for every address
        Phone.sees("This address isn't a 2gether server.")
        connectsTo("http://localhost:8545") // never answers
        Phone.sees("Connecting…")
        assertTrue("the address is gone", Phone.nowSees("localhost:8545"))
        Phone.sees("Couldn't reach the server. Check the address", 40)
        connectsTo("http://localhost:8540")
        Phone.sees("Password")
        assertFalse("still on the server screen", Phone.nowSees("How to set up a server"))
    }

    @Test
    fun opensTheGuideForSettingUpAServer() {
        opensTheApp()
        Phone.tap("How to set up a server")
        Phone.wait("the browser") { Phone.ui.currentPackageName != Phone.context.packageName }
    }

    @Test
    fun usedInviteNoLongerWorks() {
        val link = Computer.ask("/link")
        signsIn(link)
        Phone.forgetEverything()
        opensTheApp()
        Phone.write(link)
        Phone.tap("Connect")
        Phone.sees("This sign-in link has expired or was already used.")
    }

    @Test
    fun staysSignedInAfterClosingTheApp() {
        signsIn()
        Phone.closeApp()
        Phone.openApp()
        Phone.sees("Sam")
    }

    @Test
    fun noConnectionThenTriesAgain() {
        signsIn()
        Phone.closeApp()
        Computer.ask("/network", "off")
        Phone.openApp()
        Phone.sees("Couldn't reach the server")
        assertFalse("offered another server", Phone.nowSees("Change server"))
        Phone.tap("Try again")
        Phone.sees("Couldn't reach the server")
        Computer.ask("/network", "on")
        Phone.tap("Try again")
        Phone.sees("Sam")
    }

    /** A link in a message can name any server: 2gether asks before it goes there. */
    @Test
    fun linkToAnotherServerAsksFirst() {
        signsIn()
        Phone.openLink("twogether://localhost:8543/calls/")
        Phone.sees("Connect to localhost:8543?")
        Phone.tap("Cancel")
        Phone.sees("Sam")
        Phone.openLink("twogether://localhost:8543/calls/")
        Phone.tap("Connect")
        Phone.sees("This server's certificate isn't valid, so 2gether won't connect to it.")
    }

    @Test
    fun linkToAnotherServerOpensTheClosedApp() {
        signsIn()
        Phone.closeApp()
        Phone.openLink("twogether://localhost:8543/calls/")
        Phone.sees("Connect to localhost:8543?")
        Phone.tap("Cancel")
        Phone.sees("Sam")
    }

    /** Her first link, right after installing the app: no question about a server she can't know. */
    @Test
    fun linkBeforeAnyServer() {
        Phone.openLink("twogether://localhost:8543/calls/")
        allowsNotifications()
        Phone.sees("This server's certificate isn't valid, so 2gether won't connect to it.") // so it went there
        assertFalse("asked first", Phone.nowSees("Connect to localhost:8543?"))
    }

    /** The address she typed was wrong, and she closed the app before trying another. */
    @Test
    fun correctsAWrongAddressTheNextDay() {
        opensTheApp()
        connectsTo("localhost:8549")
        Phone.sees("Couldn't reach the server")
        Phone.closeApp()
        Phone.openApp()
        Phone.sees("Paste the invite link")
        connectsTo(Computer.ask("/link"))
        Phone.sees("Sam")
    }

    /** Her server's certificate stops being valid: no way around it, but she can choose another server. */
    @Test
    fun certificateNoLongerValid() {
        Phone.usesServer("https://localhost:8543/")
        opensTheApp()
        Phone.sees("certificate isn't valid")
        Phone.tap("Change server")
        Phone.sees("Paste the invite link")
    }

    @Test
    fun backLeavesTheApp() {
        opensTheApp()
        Phone.sees("Paste the invite link")
        Phone.ui.pressBack()
        Phone.seesNoMore("Paste the invite link")
        signsIn()
        Phone.tap("Settings")
        Phone.sees("Change password")
        Phone.ui.pressBack()
        Phone.sees("Sam")
        Phone.ui.pressBack()
        Phone.wait("the home screen") { Phone.ui.currentPackageName != Phone.context.packageName }
    }

    /** Another server gets the camera and microphone only if she says so. */
    @Test
    fun anotherServerAsksForTheCameraAgain() {
        talksWithSam()
        Phone.tap("End call")
        Sam.sees("Call ended")
        Phone.tap("Settings")
        Phone.scrollTo("Sign out").click()
        Phone.sees("Sign out?")
        Phone.tap("Sign out")
        Phone.write(Computer.ask("/other-link"))
        Phone.tap("Connect")
        Phone.sees("Choose your password")
        Phone.writePassword("correct horse")
        Phone.tap("Set password and sign in")
        Phone.sees("Contacts")
        Phone.tap("Settings")
        Phone.tap("Sound and camera check")
        Phone.sees("Allow localhost:8542 to use the camera and microphone?")
        Phone.tap("Don't allow")
        Phone.seesNoMore("Allow localhost:8542")
        assertFalse("the camera is on", Phone.nowSees("the bar moves when your microphone hears you"))
    }
}
