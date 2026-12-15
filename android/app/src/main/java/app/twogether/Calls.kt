package app.twogether

import android.annotation.SuppressLint
import android.view.KeyEvent
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.net.URLEncoder
import java.security.GeneralSecurityException
import java.security.KeyStore
import java.security.MessageDigest
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import javax.net.ssl.HostnameVerifier
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509TrustManager

// The one-to-one calls protocol (docs/calls-api.md) without Android types, so unit tests run it.

/** An FCM data message from the server. */
sealed interface CallPush
/** `from` is the caller's username; `name` the name they chose, empty if none; `avatar` their picture's version, 0 if none;
 *  [loud]: the caller asks for the ringing call to ring at full volume, even on silent. */
data class Incoming(
    val id: String,
    val from: String,
    val video: Boolean,
    val server: String,
    val name: String = "",
    val avatar: Long = 0,
    val loud: Boolean = false,
) : CallPush {
    /** What to call the caller. */
    val shown: String get() = name.ifEmpty { from }
}
/** Stop ringing for [id]; [missed] is the call, when the user missed it (not declined or answered elsewhere). */
data class Cancelled(val id: String, val missed: Incoming? = null) : CallPush

private val CALL_ID = Regex("[A-Za-z0-9_-]{1,64}")

/** Null for anything malformed: the id ends up in URLs and API paths. */
fun parsePush(data: Map<String, String>): CallPush? {
    val id = data["id"]?.takeIf { CALL_ID.matches(it) } ?: return null
    return when (data["type"]) {
        "incoming" -> call(id, data)
        "cancelled" -> Cancelled(id, if (data["missed"] == "1") call(id, data) else null)
        else -> null
    }
}

private fun call(id: String, data: Map<String, String>): Incoming? {
    // FCM rejects the key "from"; servers send "caller" ("from" is accepted too).
    val from = (data["caller"] ?: data["from"])?.takeIf { it.isNotEmpty() } ?: return null
    val server = data["server"] ?: return null
    return Incoming(id, from, data["video"] == "1", server, data["name"]?.trim().orEmpty(), data["avatar"]?.toLongOrNull() ?: 0, data["loud"] == "1")
}

/**
 * How the phone rings, for the caller to see (docs/calls-api.md, Ring status). [mode] is AudioManager's
 * ringer mode (0 silent, 1 vibrate, 2 normal), [volume] of [max] the ring's volume, [filter]
 * NotificationManager's interruption filter (above 1: Do Not Disturb).
 */
fun ringerReport(blocked: Boolean, loud: Boolean, mode: Int, volume: Int, max: Int, filter: Int): String {
    val ringer = when {
        blocked -> "blocked"
        loud -> "loud"
        mode == 0 -> "silent"
        mode == 1 -> "vibrate"
        volume <= 0 -> "silent"
        else -> "sound"
    }
    val percent = if (max > 0) (volume * 100 / max).coerceIn(0, 100) else 0
    return """{"ringer":"$ringer","volume":$percent,"dnd":${filter > 1}}"""
}

/** Same scheme, host and port (default ports filled in); false if either isn't a URL. */
fun sameOrigin(a: String?, b: String?): Boolean {
    val origin = origin(a)
    return origin != null && origin == origin(b)
}

private fun origin(url: String?): String? {
    if (url == null) return null
    val uri = runCatching { URI(url.trim()) }.getOrNull() ?: return null
    val scheme = uri.scheme?.lowercase() ?: return null
    val host = uri.host?.lowercase() ?: return null
    val port = if (uri.port != -1) uri.port else if (scheme == "https") 443 else 80
    return "$scheme://$host:$port"
}

/** The server's calls web app, which rings by itself. */
fun isCallsPage(url: String?, server: String): Boolean {
    if (!sameOrigin(url, server)) return false
    val path = URI(url!!.trim()).path ?: ""
    return path == "/calls" || path.startsWith("/calls/")
}

fun isVolumeKey(keyCode: Int) =
    keyCode == KeyEvent.KEYCODE_VOLUME_UP || keyCode == KeyEvent.KEYCODE_VOLUME_DOWN || keyCode == KeyEvent.KEYCODE_VOLUME_MUTE

fun acceptUrl(server: String, id: String) = "${server.trimEnd('/')}/calls/#accept=$id"

/** Calls [user] back from the web app (a missed-call notification). */
fun callUrl(server: String, user: String, video: Boolean) =
    "${server.trimEnd('/')}/calls/#call=${URLEncoder.encode(user, "UTF-8").replace("+", "%20")}&video=${if (video) 1 else 0}"

fun apiUrl(server: String, path: String) = "${server.trimEnd('/')}/calls-api/v1/$path"

/** The calls API as the signed-in user; [pin] is the certificate fingerprint the user trusted for the server. */
class CallsAccount(val server: String, val session: String, val pin: String?) {
    /** [version] is this app's, as the back office shows it: "1.1 (2)". */
    fun addPushToken(token: String, version: String, device: String) =
        send("POST", apiUrl(server, "push"), """{"token":${json(token)},"platform":"android","version":${json(version)},"device":${json(device)}}""")

    fun removePushToken(token: String) = send("DELETE", apiUrl(server, "push/" + URLEncoder.encode(token, "UTF-8")))

    fun decline(id: String) = send("POST", apiUrl(server, "calls/$id/decline"))

    /** [report] from [ringerReport]. */
    fun ringer(id: String, report: String) = send("POST", apiUrl(server, "calls/$id/ringer"), report)

    /**
     * Blocking: the server's Firebase app IDs (GET config's "firebase", JSON), null if it has none;
     * a failure if it couldn't be asked.
     */
    fun firebase(): Result<String?> = runCatching {
        val conn = connect(apiUrl(server, "config"), pin)
        try {
            conn.connectTimeout = TIMEOUT_MS
            conn.readTimeout = TIMEOUT_MS
            if (conn.responseCode != 200) throw IOException("HTTP ${conn.responseCode}")
            JSONObject(conn.inputStream.use { String(it.readBytes()) }).optJSONObject("firebase")?.toString()
        } finally {
            conn.disconnect()
        }
    }

    /** Blocking, a few seconds at most: a user's picture (a small JPEG), or null. */
    fun picture(user: String, version: Long): ByteArray? {
        val name = URLEncoder.encode(user, "UTF-8").replace("+", "%20")
        val conn = runCatching { URL(apiUrl(server, "avatars/$name?v=$version")).openConnection() as HttpURLConnection }
            .getOrNull() ?: return null
        return try {
            if (pin != null && conn is HttpsURLConnection) trustPinned(conn, pin)
            // Short: the phone doesn't ring until this returns.
            conn.connectTimeout = PICTURE_MS
            conn.readTimeout = PICTURE_MS
            conn.setRequestProperty("Authorization", "Bearer $session")
            if (conn.responseCode != 200 || conn.contentLengthLong !in 1..MAX_PICTURE) return null
            conn.inputStream.use { it.readBytes() }
        } catch (e: IOException) {
            null
        } catch (e: GeneralSecurityException) {
            null
        } finally {
            conn.disconnect()
        }
    }

    /** Blocking; the HTTP status, or 0 if the server couldn't be reached. */
    fun send(method: String, url: String, body: String? = null): Int {
        val conn = runCatching { URL(url).openConnection() as HttpURLConnection }.getOrNull() ?: return 0
        return try {
            if (pin != null && conn is HttpsURLConnection) trustPinned(conn, pin)
            conn.connectTimeout = TIMEOUT_MS
            conn.readTimeout = TIMEOUT_MS
            conn.requestMethod = method
            conn.setRequestProperty("Authorization", "Bearer $session")
            if (method == "POST") {
                // Always a Content-Length, even when empty: some proxies refuse a POST without one.
                val bytes = (body ?: "").toByteArray()
                if (body != null) conn.setRequestProperty("Content-Type", "application/json")
                conn.doOutput = true
                conn.setFixedLengthStreamingMode(bytes.size)
                conn.outputStream.use { it.write(bytes) }
            }
            conn.responseCode
        } catch (e: IOException) {
            0
        } catch (e: GeneralSecurityException) {
            0
        } finally {
            conn.disconnect()
        }
    }

    private companion object {
        // Short: a decline runs inside a broadcast receiver's time limit.
        const val TIMEOUT_MS = 5000
        const val PICTURE_MS = 2000
        const val MAX_PICTURE = 256L * 1024 // the server's limit

        fun json(s: String) = "\"" + s.replace("\\", "\\\\").replace("\"", "\\\"") + "\""
    }
}

/** The same fingerprint format the WebView's certificate prompt shows and pins. */
fun fingerprint(der: ByteArray): String =
    MessageDigest.getInstance("SHA-256").digest(der).joinToString(":") { "%02X".format(it) }

/** A connection to [url] that also trusts the certificate the user pinned for the server. */
fun connect(url: String, pin: String?): HttpURLConnection {
    val conn = URL(url).openConnection() as HttpURLConnection
    if (pin != null && conn is HttpsURLConnection) trustPinned(conn, pin)
    return conn
}

private fun trustPinned(conn: HttpsURLConnection, pin: String) {
    val tls = SSLContext.getInstance("TLS")
    tls.init(null, arrayOf(PinnedTrust(pin)), null)
    conn.sslSocketFactory = tls.socketFactory
    val usual = conn.hostnameVerifier
    // A pinned self-signed certificate rarely names the host; the pin identifies the server instead.
    conn.hostnameVerifier = HostnameVerifier { host, session ->
        usual.verify(host, session) ||
            runCatching { fingerprint(session.peerCertificates[0].encoded) == pin }.getOrDefault(false)
    }
}

/** The system's trust, plus the one certificate the user trusted for this server in the WebView. */
@SuppressLint("CustomX509TrustManager") // delegates to the system; only adds the user's pin, as the WebView does
class PinnedTrust(private val pin: String) : X509TrustManager {
    private val system = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm())
        .apply { init(null as KeyStore?) }
        .trustManagers.filterIsInstance<X509TrustManager>().first()

    override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {
        try {
            system.checkServerTrusted(chain, authType)
        } catch (e: CertificateException) {
            if (chain.isEmpty() || fingerprint(chain[0].encoded) != pin) throw e
        }
    }

    override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) =
        system.checkClientTrusted(chain, authType)

    override fun getAcceptedIssuers(): Array<X509Certificate> = system.acceptedIssuers
}
