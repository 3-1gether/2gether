package app.twogether

import java.net.InetAddress
import java.net.ServerSocket
import java.security.cert.CertificateException
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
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
        // Missed without the caller (an older server): just stop ringing.
        assertEquals(Cancelled("id1"), parsePush(mapOf("type" to "cancelled", "id" to "id1", "missed" to "1")))
    }

    @Test
    fun parsesHelpersInput() {
        assertEquals(RemoteGesture(0.5f, 0.25f, 0.5f, 0.25f, 40), parseRemoteInput("""{"type":"tap","x":0.5,"y":0.25,"ms":40}"""))
        assertEquals(RemoteGesture(0f, 1f, 1f, 0f, 3000), parseRemoteInput("""{"type":"swipe","x":0,"y":1,"x2":1,"y2":0,"ms":99999}"""))
        assertEquals(RemoteKey("home"), parseRemoteInput("""{"type":"key","key":"home"}"""))
        // Off the screen, not a number, unknown: nothing.
        assertNull(parseRemoteInput("""{"type":"tap","x":1.5,"y":0.5}"""))
        assertNull(parseRemoteInput("""{"type":"tap","x":"a","y":0.5}"""))
        assertNull(parseRemoteInput("""{"type":"swipe","x":0,"y":0}"""))
        assertNull(parseRemoteInput("""{"type":"key","key":"power"}"""))
        assertNull(parseRemoteInput("""{"type":"type","text":"x"}"""))
        assertNull(parseRemoteInput("not json"))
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
            val account = CallsAccount("http://127.0.0.1:${server.localPort}/", "s3cret", null)
            assertEquals(204, account.decline("id1"))
            assertEquals(204, account.addPushToken("tok:en\"1", "1.1 (2)"))
            assertEquals(204, account.removePushToken("tok:en/1"))
            serving.join()
        }
        assertEquals(
            listOf(
                "POST /calls-api/v1/calls/id1/decline Bearer s3cret  ",
                """POST /calls-api/v1/push Bearer s3cret application/json {"token":"tok:en\"1","platform":"android","version":"1.1 (2)"}""",
                "DELETE /calls-api/v1/push/tok%3Aen%2F1 Bearer s3cret  ",
            ),
            seen,
        )
        assertEquals(0, CallsAccount("http://127.0.0.1:1", "s", null).decline("id1"))
    }

    @Test
    fun trustsOnlyThePinnedSelfSignedCertificate() {
        val cert = CertificateFactory.getInstance("X.509").generateCertificate(SELF_SIGNED.byteInputStream()) as X509Certificate
        val chain = arrayOf(cert)
        PinnedTrust(fingerprint(cert.encoded)).checkServerTrusted(chain, "ECDHE_ECDSA")
        assertThrows(CertificateException::class.java) {
            PinnedTrust("00:11").checkServerTrusted(chain, "ECDHE_ECDSA")
        }
    }

    private companion object {
        const val SELF_SIGNED = """-----BEGIN CERTIFICATE-----
MIIBYTCCAQagAwIBAgIUQVYRXiJdDO2udzuaSJhBQ2AXLJQwCgYIKoZIzj0EAwIw
FTETMBEGA1UEAwwKdmNoYXQtdGVzdDAgFw0yNjEyMTIyMTE3MDVaGA8yMTI2MTEx
ODIxMTcwNVowFTETMBEGA1UEAwwKdmNoYXQtdGVzdDBZMBMGByqGSM49AgEGCCqG
SM49AwEHA0IABEsqk8FEABzoEYhPlsCJwn6ahwZ3EDziNpbcof78eOzCadQnWjvT
AGqwCJRgOwBPJTdDHFJoxy+26sNWbJ01U+2jMjAwMB0GA1UdDgQWBBTpKU6c2ZuR
cdT2KNIIoQQQ3+i1lTAPBgNVHRMBAf8EBTADAQH/MAoGCCqGSM49BAMCA0kAMEYC
IQDRfqjv9X+zGke93MBVO1fmaxsV2tKV7iLb+wAtzCfbLAIhAJiaxDW37S1JGt7O
2g+gs9OStGbOnjsdxai64Sa6di0t
-----END CERTIFICATE-----
"""
    }
}
