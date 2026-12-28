package app.twogether

import android.media.AudioAttributes
import java.net.InetAddress
import java.net.ServerSocket
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.concurrent.thread

class CallsTest {
    @Test
    fun parsesIncomingAndCancelled() {
        val server = "https://host:8443"
        assertEquals(
            Incoming("AbC-_09xyzAbC-_09xyzAb", "alice", true, server),
            parsePush(mapOf("type" to "incoming", "id" to "AbC-_09xyzAbC-_09xyzAb", "from" to "alice", "video" to "1", "server" to server)),
        )
        assertEquals(
            Incoming("id1", "bob", false, server),
            parsePush(mapOf("type" to "incoming", "id" to "id1", "from" to "bob", "video" to "0", "server" to server)),
        )
        assertEquals(Cancelled("id1"), parsePush(mapOf("type" to "cancelled", "id" to "id1")))
        // Missed: who called, for the notification and "Call back".
        assertEquals(
            Cancelled("id1", Incoming("id1", "alice", true, server, "Alice", 7)),
            parsePush(mapOf("type" to "cancelled", "id" to "id1", "missed" to "1", "caller" to "alice", "name" to "Alice",
                "avatar" to "7", "video" to "1", "server" to server)),
        )
        // Again, louder: the caller asked for it.
        assertEquals(
            Incoming("id1", "bob", false, server, loud = true),
            parsePush(mapOf("type" to "incoming", "id" to "id1", "from" to "bob", "video" to "0", "server" to server, "loud" to "1")),
        )
        // Missed without the caller (an older server): just stop ringing.
        assertEquals(Cancelled("id1"), parsePush(mapOf("type" to "cancelled", "id" to "id1", "missed" to "1")))
    }

    @Test
    fun ringerReports() {
        // Normal ringer mode (2) at 5 of 7, no Do Not Disturb (1).
        assertEquals("""{"ringer":"sound","volume":71,"dnd":false}""", ringerReport(false, false, 2, 5, 7, 1))
        assertEquals("""{"ringer":"silent","volume":0,"dnd":false}""", ringerReport(false, false, 2, 0, 7, 1))
        assertEquals("""{"ringer":"vibrate","volume":0,"dnd":true}""", ringerReport(false, false, 1, 0, 7, 2))
        assertEquals("""{"ringer":"silent","volume":0,"dnd":false}""", ringerReport(false, false, 0, 0, 7, 0))
        // Louder rings on the alarm stream whatever the ringer mode; nothing rings with notifications off.
        assertEquals("""{"ringer":"loud","volume":100,"dnd":false}""", ringerReport(false, true, 0, 7, 7, 1))
        assertEquals("""{"ringer":"blocked","volume":100,"dnd":true}""", ringerReport(true, true, 2, 7, 7, 4))
    }

    @Test
    fun nightsEndTheNextDayOrTheSameOne() {
        val hours = { from: Int, to: Int -> (0..23).filter { isNight(from, to, it) } }
        assertEquals(listOf(0, 1, 2, 3, 4, 5, 6, 22, 23), hours(22, 7))
        assertEquals(listOf(9, 10), hours(9, 11))
        assertEquals(emptyList<Int>(), hours(22, 22))
    }

    @Test
    fun saysTheCallerInALanguageTheVoiceReads() {
        val both = { _: String -> true }
        val english = { lang: String -> lang == "en" }
        fun call(name: String, from: String = "mom") = Incoming("c1", from, false, "https://family.example/", name)
        assertEquals("en" to "Mom", spokenCaller(call("Mom"), "en", both))
        assertEquals("en" to "mom", spokenCaller(call(""), "en", both)) // no name: the username
        assertEquals("fa" to "مامان", spokenCaller(call("مامان"), "en", both)) // a Persian name, whatever the app's language
        assertEquals("fa" to "Mom", spokenCaller(call("Mom"), "fa", both))
        // No Persian voice: English, with the username for a name it can't read.
        assertEquals("en" to "Mom", spokenCaller(call("Mom"), "fa", english))
        assertEquals("en" to "mom", spokenCaller(call("مامان"), "fa", english))
        assertNull(spokenCaller(call("مامان", "مامان"), "fa", english))
        assertNull(spokenCaller(call("Mom"), "en") { false })
    }

    @Test
    fun saysTheCallerUntilTheRingingEnds() {
        assertEquals(13, spokenTimes("Mom is calling.", 43_500, 2000)) // about every 3 seconds
        assertTrue(spokenTimes("Grandmother Maryam from Shiraz is calling.", 43_500, 2000) in 7..9) // longer to say
        assertEquals(1, spokenTimes("a".repeat(1000), 43_500, 2000))
    }

    @Test
    fun volumeKeysSetTheVolumeTheCallIsHeardAt() {
        val call = AudioAttributes.USAGE_VOICE_COMMUNICATION
        val media = AudioAttributes.USAGE_MEDIA
        assertTrue(heardAsCall(listOf(call), true))
        assertTrue(heardAsCall(listOf(media, call), true)) // another app's music, or a tone
        assertFalse(heardAsCall(listOf(media), true)) // the WebView played the call as media
        assertFalse(heardAsCall(listOf(media), false))
        assertTrue(heardAsCall(emptyList(), true)) // nobody has answered yet
        assertFalse(heardAsCall(emptyList(), false))
        assertTrue(heardAsCall(listOf(AudioAttributes.USAGE_ASSISTANCE_SONIFICATION), true)) // a key's click
    }

    @Test
    fun callBackLinks() {
        assertEquals("https://h:8443/calls/#call=alice&video=1", callUrl("https://h:8443/", "alice", true))
        assertEquals("https://h/calls/#call=a%20b%26c&video=0", callUrl("https://h", "a b&c", false))
    }

    @Test
    fun rejectsMalformedPushes() {
        val ok = mapOf("type" to "incoming", "id" to "id1", "from" to "bob", "video" to "1", "server" to "https://h")
        assertNull(parsePush(ok - "server"))
        assertNull(parsePush(ok - "from"))
        assertNull(parsePush(ok + ("from" to "")))
        assertNull(parsePush(ok - "id"))
        assertNull(parsePush(ok + ("type" to "ringing")))
        // The id goes into URLs and API paths.
        assertNull(parsePush(ok + ("id" to "../x")))
        assertNull(parsePush(ok + ("id" to "a#decline=b")))
        assertNull(parsePush(ok + ("id" to "")))
        assertNull(parsePush(mapOf("type" to "cancelled", "id" to "a/b")))
    }

    @Test
    fun matchesOrigins() {
        assertTrue(sameOrigin("https://host:8443", "https://host:8443/"))
        assertTrue(sameOrigin("https://Host:8443/calls/#accept=x", "https://host:8443"))
        assertTrue(sameOrigin("https://host", "https://host:443/"))
        assertTrue(sameOrigin("http://host/", "http://host:80"))
        assertTrue(sameOrigin("https://[::1]:8443/", "https://[::1]:8443"))
        assertFalse(sameOrigin("https://host:8443", "https://host"))
        assertFalse(sameOrigin("http://host:8443", "https://host:8443"))
        assertFalse(sameOrigin("https://host.evil", "https://host"))
        assertFalse(sameOrigin("https://host@evil/", "https://host"))
        assertFalse(sameOrigin(null, "https://host"))
        assertFalse(sameOrigin(null, null))
        assertFalse(sameOrigin("not a url", "not a url"))
        assertFalse(sameOrigin("about:blank", "about:blank"))
        assertTrue(sameOrigin("HTTPS://Host/", "https://host"))
        assertTrue(sameOrigin("https://host:/", "https://host:0443"))
        assertFalse(sameOrigin("https://host:99999999999/", "https://host"))
        assertFalse(sameOrigin("https:///", "https:///"))
    }

    @Test
    fun readsTheServerWhateverFollowsIt() {
        val server = "https://family.example"
        // Chromium loads these; java.net.URI refused them, and the page was no longer the server's.
        for (odd in listOf("|", " ", "^", "{}", "%", "\"")) {
            assertTrue(odd, sameOrigin("https://family.example/calls/?x=$odd", server))
            assertTrue(odd, sameOrigin("https://family.example/a${odd}b#$odd", "$server/"))
            assertTrue(odd, sameOrigin("https://family.example?$odd", server))
            assertTrue(odd, isCallsPage("https://family.example/calls/?x=$odd#$odd", server))
            assertTrue(odd, isCallsPage("https://family.example/calls/a${odd}b", server))
            assertFalse(odd, isCallsPage("https://family.example/a${odd}b/calls/", server))
            assertFalse(odd, sameOrigin("https://evil.example/calls/?x=$odd", server))
            // In the server itself they make it another, or none.
            assertFalse(odd, sameOrigin("https://family.example$odd/calls/", server))
            assertFalse(odd, sameOrigin("https://family.example${odd}.evil.example/", server))
            assertFalse(odd, sameOrigin("https://family.example${odd}@evil.example/", server))
        }
        // Look-alikes stay someone else's: user info, a tab (Chromium drops it), an escaped dot (Chromium reads it).
        assertFalse(sameOrigin("https://family.example@evil.example/?x=|", server))
        assertFalse(sameOrigin("https://family.example:443@evil.example/calls/", server))
        assertFalse(sameOrigin("https://family.example\t.evil.example/", server))
        assertFalse(sameOrigin("https://family.example%2eevil.example/", server))
        assertFalse(sameOrigin("https://family.example.evil.example/?x=|", server))
        assertFalse(sameOrigin("https:/family.example/?x=://family.example", server))
        // A backslash ends the server, as Chromium's slash: what follows isn't user info.
        assertFalse(sameOrigin("https://evil.example\\@family.example/?x=|", server))
        assertTrue(sameOrigin("https://family.example\\@evil.example/?x=|", server))
    }

    @Test
    fun recognisesTheCallsPage() {
        val server = "https://host:8443"
        assertTrue(isCallsPage("https://host:8443/calls/", server))
        assertTrue(isCallsPage("https://host:8443/calls/#accept=x", server))
        assertTrue(isCallsPage("https://host:8443/calls", "$server/"))
        assertFalse(isCallsPage("https://host:8443/group/calls/", server))
        assertFalse(isCallsPage("https://host:8443/callsx", server))
        assertFalse(isCallsPage("https://other:8443/calls/", server))
        assertFalse(isCallsPage(null, server))
    }

    @Test
    fun buildsUrls() {
        assertEquals("https://host:8443/calls/#accept=id1", acceptUrl("https://host:8443", "id1"))
        assertEquals("https://host:8443/calls/#accept=id1", acceptUrl("https://host:8443/", "id1"))
        assertEquals("https://host/calls-api/v1/push", apiUrl("https://host/", "push"))
    }

    @Test
    fun keepsOnlyInviteFragments() {
        assertEquals("u=mom&code=abc", linkFragment("u=mom&code=abc"))
        assertEquals("u=mom&signin=abc", linkFragment("u=mom&signin=abc"))
        assertNull(linkFragment("call=mom&video=1"))
        assertNull(linkFragment("accept=id1"))
        assertNull(linkFragment("decline=id1"))
        assertNull(linkFragment("settings"))
        assertNull(linkFragment(""))
        assertNull(linkFragment(null))
    }

    @Test
    fun readsLinksAsTheWebViewWill() {
        // An invite survives: in the fragment, or the query of the intent: URLs of the calls page and the server's /invite/.
        assertEquals("https://family.example/calls/#u=alice&code=abc", linkUrl("twogether://family.example/calls/#u=alice&code=abc"))
        assertEquals("https://family.example/calls/?u=alice&signin=abc", linkUrl("twogether://family.example/calls/?u=alice&signin=abc"))
        assertEquals("https://family.example:8443/calls/?x=1", linkUrl("twogether://family.example:8443/calls/?x=1"))
        // What a Uri built in parts calls its path (and no fragment) calls or answers in the WebView.
        assertEquals("https://family.example/calls/", linkUrl("twogether://family.example/calls/#call=eve&video=1"))
        assertEquals("https://family.example/calls/", linkUrl("twogether://family.example/calls/#accept=id1"))
        assertEquals("https://family.example/calls/", linkUrl("twogether://family.example/calls/#decline=id1"))
        assertEquals("https://family.example/calls/?x=1", linkUrl("twogether://family.example/calls/?x=1#call=eve"))
        assertEquals("https://family.example", linkUrl("twogether://family.example#call=eve"))
        // The first "#" starts the fragment, whatever follows.
        assertEquals("https://family.example/calls/", linkUrl("twogether://family.example/calls/#\tcall=eve#u=alice"))
        assertNull(linkUrl("twogether:/calls/#u=alice"))
        assertNull(linkUrl("https://family.example/calls/"))
    }

    @Test
    fun readsALinksServerAsTheWebViewWill() {
        assertEquals("https://family.example/", linkServer("https://family.example/calls/#accept=id1"))
        assertEquals("https://family.example:8443/", linkServer("https://family.example:8443"))
        assertEquals("http://family.example/", linkServer("http://family.example?x=1"))
        // "#", "?" and "\" end the server as "/" does: what follows isn't user info.
        assertEquals("https://family.example/", linkServer("https://family.example#@evil.example/"))
        assertEquals("https://family.example/", linkServer("https://family.example?@evil.example/"))
        assertEquals("https://evil.example/", linkServer("https://evil.example\\@family.example/"))
        // Reads as family.example, is evil.example.
        assertNull(linkServer("https://family.example:443@evil.example/calls/"))
        assertNull(linkServer("https://family.example@evil.example"))
        // Chromium skips the extra slashes: evil.example. Refused by what reads the server next.
        assertEquals("https:///", linkServer("https:///evil.example/"))
        assertNull(serverName("https:///"))
        assertNull(linkServer("https:/family.example/?x=://evil.example"))
        assertNull(linkServer("twogether://family.example/"))
        assertEquals("https://Family.Example/", linkServer("HTTPS://Family.Example/calls/"))
    }

    @Test
    fun coloursNamesAsTheWebAppDoes() {
        // From nameColour in web/photo.js.
        for ((name, colour) in mapOf("Sam" to 0xFF7A3DB8, "alice" to 0xFFB83DAD, "مادربزرگ" to 0xFFB83DAD, "😀 Mina" to 0xFF7A3DB8, "Grandma" to 0xFF3D66B8, "" to 0xFFAC5E39))
            assertEquals(name, colour.toInt(), nameColour(name))
    }

    @Test
    fun readsATypedOrPastedAddress() {
        // An address, however it's typed.
        for (typed in listOf("family.example", " family.example/ ", "https://family.example", "HTTPS://family.example/calls/", "https://family.example/calls/?x=1"))
            assertEquals("https://family.example/calls/", typedUrl(typed))
        assertEquals("https://family.example:8443/calls/", typedUrl("family.example:8443"))
        assertEquals("http://family.example/calls/", typedUrl("http://family.example")) // refused by load(): says why
        // The invite and sign-in links people get, alone or in a message.
        val invite = "https://family.example:8443/calls/#u=alice&code=a-B_1"
        for (pasted in listOf("https://family.example:8443/invite/alice?code=a-B_1", "Join us:\nhttps://family.example:8443/invite/alice?code=a-B_1. See you!",
            "family.example:8443/invite/alice?code=a-B_1", invite, "https://family.example:8443/calls/?u=alice&code=a-B_1", "twogether://family.example:8443/calls/#u=alice&code=a-B_1"))
            assertEquals(invite, typedUrl(pasted))
        assertEquals("https://family.example/calls/#u=alice&signin=abc", typedUrl("https://family.example/invite/alice?signin=abc"))
        assertEquals("https://family.example/calls/#u=al%2Bice", typedUrl("https://family.example/invite/al+ice"))
        // Never one that calls or answers.
        for (acts in listOf("#call=eve&video=1", "#accept=id1", "#decline=id1"))
            assertEquals("https://family.example/calls/", typedUrl("https://family.example/calls/$acts"))
        for (wrong in listOf("", "https://", "my server", "ftp://family.example", "https://family.example@evil.example/",
            "family.example:84436", "family.example:0", "family.example:99999999999", "family.example:port"))
            assertNull(wrong, typedUrl(wrong))
    }

    @Test
    fun takesPushesOnlyFromTheServersProject() {
        val server = "https://family.example"
        assertTrue(ownPush("123456789012", "123456789012", "https://family.example/", server))
        // Saved by an older version: no server with it until the next registration.
        assertTrue(ownPush("123456789012", "123456789012", null, server))
        // Another project's (a server used earlier), naming this server.
        assertFalse(ownPush("210987654321", "123456789012", "https://family.example/", server))
        assertFalse(ownPush("210987654321", "123456789012", null, server))
        // The project saved is still the earlier server's.
        assertFalse(ownPush("123456789012", "123456789012", "https://evil.example/", server))
        // No project saved: nothing is this server's.
        assertFalse(ownPush("123456789012", null, null, server))
        assertFalse(ownPush(null, null, null, server))
    }

    @Test
    fun givesEachServerItsOwnDeviceId() {
        // The hex SHA-256 of ANDROID_ID, "\n" and the server: 64 letters and digits, as servers take.
        assertEquals("39430d56d2983592d6078823f148423ad6bc20904dcaff43a90e1b79128885f2", deviceId("0123456789abcdef", "https://family.example"))
        // Another server's tells it nothing about this one's.
        assertEquals("2b9917418bdee7fc482586f8eed2bbaf1a2824b6a7a852f9fa6550d9574601e0", deviceId("0123456789abcdef", "https://calls.example"))
        // None for a phone without one, rather than one shared by all of them.
        assertEquals("", deviceId("", "https://family.example"))
    }

    @Test
    fun replacesTheTokenForAnotherServerOrProject() {
        val server = "https://family.example/"
        assertFalse(needsNewToken(server, "111", "https://family.example", "111")) // the same, as the page names it
        assertTrue(needsNewToken(null, null, server, "111")) // build 19 and older noted no server
        assertTrue(needsNewToken("https://calls.example/", "111", server, "111"))
        // Back under another project: its token may be the one an earlier server got.
        assertTrue(needsNewToken(server, "222", server, "111"))
        assertTrue(needsNewToken(server, null, server, "111"))
    }

    @Test
    fun remembersFinishedCallsForTenMinutes() {
        val t = 1_800_000_000_000L
        var saved = finishedCalls(null, t, "id1")
        assertTrue(isFinished(saved, t + 1000, "id1"))
        assertFalse(isFinished(saved, t + 1000, "id2"))
        assertTrue(isFinished(saved, t + 10 * 60_000 - 1, "id1"))
        assertFalse(isFinished(saved, t + 10 * 60_000, "id1"))
        assertFalse("a clock set back", isFinished(saved, t - 1, "id1"))
        // The latest 16; one finished again counts from then.
        for (i in 2..17) saved = finishedCalls(saved, t + i, "id$i")
        assertFalse(isFinished(saved, t + 20, "id1"))
        assertTrue(isFinished(saved, t + 20, "id2"))
        saved = finishedCalls(saved, t + 5 * 60_000, "id2")
        assertTrue(isFinished(saved, t + 12 * 60_000, "id2"))
        assertFalse(isFinished(saved, t + 12 * 60_000, "id4"))
        // Only call IDs, saved "id@ms" separated by spaces: anything else is dropped.
        assertEquals("", finishedCalls("junk @ a@b id9@x", t, "a b@1"))
        assertEquals("id1@$t", finishedCalls("", t, "id1"))
        assertFalse(isFinished(finishedCalls(null, t, ""), t, ""))
    }

    @Test
    fun namesTheServerToSwitchTo() {
        assertEquals("family.example", serverName("https://family.example/"))
        assertEquals("family.example:8443", serverName("https://family.example:8443/"))
        assertEquals("[::1]:8443", serverName("https://[::1]:8443/"))
        // Reads as family.example, is evil.example.
        assertNull(serverName("https://family.example:443@evil.example/"))
        assertNull(serverName("https://family.example@evil.example/"))
        // Chromium reads a backslash as a slash: evil.example.
        assertNull(serverName("https://evil.example\\.family.example/"))
        assertNull(serverName("https:///"))
    }

    @Test
    fun sendsApiRequests() {
        val seen = mutableListOf<String>()
        val server = ServerSocket(0, 0, InetAddress.getLoopbackAddress())
        // A minimal HTTP/1.1 server (android.jar hides the JDK's): records requests, answers 204.
        val serving = thread {
            repeat(3) {
                server.accept().use { socket ->
                    val input = socket.getInputStream().bufferedReader()
                    val (method, path) = input.readLine().split(" ")
                    val headers = generateSequence { input.readLine()?.takeIf { it.isNotEmpty() } }
                        .associate { it.substringBefore(":").lowercase() to it.substringAfter(":").trim() }
                    val body = CharArray(headers["content-length"]?.toInt() ?: 0).also { input.read(it) }
                    // An empty POST gets the platform's default content type; only a body's type matters.
                    val type = headers["content-type"].takeIf { body.isNotEmpty() } ?: ""
                    seen += listOf(method, path, headers["authorization"], type, String(body)).joinToString(" ")
                    socket.getOutputStream().write("HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n".toByteArray())
                }
            }
        }
        server.use {
            val account = CallsAccount("http://127.0.0.1:${server.localPort}/", "s3cret")
            assertEquals(204, account.decline("id1"))
            assertEquals(204, account.addPushToken("tok:en\"1", "1.1 (2)", "a1b2"))
            assertEquals(204, account.removePushToken("tok:en/1"))
            serving.join()
        }
        assertEquals(
            listOf(
                "POST /calls-api/v1/calls/id1/decline Bearer s3cret  ",
                """POST /calls-api/v1/push Bearer s3cret application/json {"token":"tok:en\"1","platform":"android","version":"1.1 (2)","device":"a1b2"}""",
                "DELETE /calls-api/v1/push/tok%3Aen%2F1 Bearer s3cret  ",
            ),
            seen,
        )
        assertEquals(0, CallsAccount("http://127.0.0.1:1", "s").decline("id1"))
    }
}
