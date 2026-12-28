package app.twogether

import android.media.AudioAttributes
import android.view.KeyEvent
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.net.URLEncoder
import java.security.MessageDigest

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
    /** What to call the caller: "Mom (mom)"; the username stays visible, as anyone can pick any name. */
    val shown: String get() = if (name.isEmpty()) from else "$name ($from)"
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

/** Letters of the Arabic script, as Persian names have: an English voice can't read them. */
private fun arabicScript(s: String) = s.any { Character.UnicodeScript.of(it.code) == Character.UnicodeScript.ARABIC }

/**
 * Who a voice says is calling, and in which language ("en" or "fa"), for [CallerVoice]: in the app's
 * language [ui], or Persian for a name in Persian. Without a Persian voice ([speaks]), in English,
 * with the username if the name is in Persian; null if there's nothing a voice here can read.
 */
fun spokenCaller(call: Incoming, ui: String, speaks: (String) -> Boolean): Pair<String, String>? {
    val who = call.name.ifEmpty { call.from }
    val lang = if (arabicScript(who)) "fa" else ui
    if (speaks(lang)) return lang to who
    val readable = listOf(who, call.from).firstOrNull { !arabicScript(it) } ?: return null
    return ("en" to readable).takeIf { speaks("en") }
}

/** How often [text] fits into [ringing] ms with pauses of [gap] ms, for [CallerVoice], by how long it takes to say:
 *  "Mom is calling." took 1.1 s. */
fun spokenTimes(text: String, ringing: Long, gap: Long) = (ringing / (gap + text.length * 80L)).toInt().coerceAtLeast(1)

/** Same scheme, host and port (default ports filled in); false if either isn't a URL. */
fun sameOrigin(a: String?, b: String?): Boolean {
    val origin = origin(a)
    return origin != null && origin == origin(b)
}

/** A plain host or a bracketed IPv6 address, and a port: what java.net.URI took for a host too, nothing Chromium might read as another. */
private val AUTHORITY = Regex("""([A-Za-z0-9.-]+|\[[0-9A-Fa-f:.]+\])(?::([0-9]{0,5}))?""")

/** From [linkServer] alone, never the path or query: java.net.URI refuses characters there that Chromium loads ("|", "^", "{", a space). */
private fun origin(url: String?): String? {
    val server = linkServer(url?.trim() ?: return null) ?: return null
    val scheme = server.substringBefore("://")
    val (host, port) = AUTHORITY.matchEntire(server.substring(scheme.length + 3).dropLast(1))?.destructured ?: return null
    val number = port.toIntOrNull() ?: if (scheme == "https") 443 else 80
    return if (number in 1..65535) "$scheme://${host.lowercase()}:$number" else null
}

/** The server's calls web app, which rings by itself. */
fun isCallsPage(url: String?, server: String): Boolean {
    if (!sameOrigin(url, server)) return false
    val path = url!!.trim().substringAfter("://").dropWhile { it !in "/\\?#" }.takeWhile { it !in "?#" }
    return path == "/calls" || path.startsWith("/calls/")
}

/**
 * Whether a call is heard at the call volume (else at the media volume), from the kinds of sound
 * ([AudioAttributes] usages) playing on the phone now. The WebView plays it as a call if the
 * microphone was on when it started, else as media. Call sound first: only a call plays that, while
 * media can be another app's. While nothing plays, [callMode] (the WebView turns it on with the microphone).
 */
fun heardAsCall(playing: Collection<Int>, callMode: Boolean): Boolean = when {
    AudioAttributes.USAGE_VOICE_COMMUNICATION in playing -> true
    AudioAttributes.USAGE_MEDIA in playing -> false
    else -> callMode
}

fun isVolumeKey(keyCode: Int) =
    keyCode == KeyEvent.KEYCODE_VOLUME_UP || keyCode == KeyEvent.KEYCODE_VOLUME_DOWN || keyCode == KeyEvent.KEYCODE_VOLUME_MUTE

fun acceptUrl(server: String, id: String) = "${server.trimEnd('/')}/calls/#accept=$id"

/** Calls [user] back from the web app (a missed-call notification). */
fun callUrl(server: String, user: String, video: Boolean) =
    "${server.trimEnd('/')}/calls/#call=${URLEncoder.encode(user, "UTF-8").replace("+", "%20")}&video=${if (video) 1 else 0}"

/** A twogether:// link's fragment, kept only for an invite (#u=…&code=…): any web page can open
 *  these links, and #call=, #accept= or #decline= would make the page call or answer at once. */
fun linkFragment(fragment: String?): String? = fragment?.takeIf { it.startsWith("u=") }

/** A twogether:// link's text as the https URL to load, cut at the first "#" as the WebView cuts it: a Uri built in parts can hold "#call=" in its path. */
fun linkUrl(link: String): String? {
    if (!link.startsWith("twogether://")) return null
    val url = "https" + link.removePrefix("twogether")
    val fragment = linkFragment(url.substringAfter('#', "")) ?: return url.substringBefore('#')
    return url.substringBefore('#') + "#" + fragment
}

/** The server ("https://host:port/") in a URL's text, ending where Chromium ends it; null with user info ("family.example:443@evil.example" is evil.example). */
fun linkServer(url: String): String? {
    val scheme = url.substringBefore("://", "").lowercase() // the picker takes "HTTPS://family.example" too
    if (scheme != "http" && scheme != "https") return null
    val authority = url.substring(scheme.length + 3).takeWhile { it !in "/\\?#" }
    return if ('@' in authority) null else "$scheme://$authority/"
}

/** A link, maybe in the middle of a message pasted whole. */
private val LINK = Regex("""(https?|twogether)://[^\s<>"]+""", RegexOption.IGNORE_CASE)

/**
 * The page to open for what was typed or pasted as the server's address: its calls page, or what an
 * invite or sign-in link opens there (docs/calls-api.md, Invite links). Null if it's no address.
 */
fun typedUrl(text: String): String? {
    val link = LINK.find(text)?.value?.trimEnd('.', ',', ')') ?: text.trim()
    val url = when {
        "://" !in link -> "https://$link"
        link.startsWith("twogether:", ignoreCase = true) -> "https" + link.substring("twogether".length)
        else -> link
    }
    val server = linkServer(url) ?: return null
    if (origin(server) == null) return null // the WebView shows an empty page for it, without an error
    val page = url.substring(server.length - 1)
    val path = page.takeWhile { it !in "?#" }
    val query = page.substringBefore('#').substringAfter('?', "")
    val invite = when {
        path.startsWith("/invite/") -> "u=" + path.removePrefix("/invite/").replace("+", "%2B") + if (query.isEmpty()) "" else "&$query"
        query.startsWith("u=") -> query
        else -> linkFragment(page.substringAfter('#', "")) ?: return "${server}calls/"
    }
    return "${server}calls/#$invite"
}

/** web/photo.js's colours behind the first letter of someone without a photo. */
private val NAME_COLOURS = longArrayOf(0xFFAC5E39, 0xFF2B8241, 0xFF2D7E86, 0xFF3D66B8, 0xFF3D3DB8, 0xFF7A3DB8, 0xFFB83DAD, 0xFFB83D66)

/** The same colour for [name] as in the web app (nameColour in web/photo.js). */
fun nameColour(name: String): Int =
    NAME_COLOURS[name.codePoints().reduce(0) { h, c -> (h * 31 + c) % 1009 } % NAME_COLOURS.size].toInt()

/** A push counts only from [server]'s own Firebase project, as a server used earlier can name this one: [sender] must be the saved [senderId], fetched from [of] (null: saved by an older version). */
fun ownPush(sender: String?, senderId: String?, of: String?, server: String): Boolean =
    sender != null && sender == senderId && (of == null || sameOrigin(of, server))

/**
 * The device ID [server] (as saved) gets: the hex SHA-256 of [androidId] and the server, the same
 * after a reinstall, so the server keeps one entry per phone. Each server its own: a server drops a
 * device ID's entries from every account, so one that knew another's could take the phone off it.
 * "" without an ANDROID_ID: the server goes by the token alone.
 */
fun deviceId(androidId: String, server: String): String = if (androidId.isEmpty()) "" else
    MessageDigest.getInstance("SHA-256").digest("$androidId\n$server".toByteArray()).joinToString("") { "%02x".format(it) }

/**
 * Whether the FCM token must be replaced before [server] gets it: one given to another server
 * ([tokenServer]; null: none noted, as by build 19 and older) or under another Firebase project
 * ([tokenProject]; each has its own token, which an earlier server may have) may be another's.
 */
fun needsNewToken(tokenServer: String?, tokenProject: String?, server: String, project: String?) =
    !sameOrigin(tokenServer, server) || tokenProject != project

/** How long, and how many, calls this phone finished are remembered ([finishedCalls]). */
private const val FINISHED_MS = 10 * 60 * 1000L
private const val MAX_FINISHED = 16

/** [saved]'s calls ("id@ms", separated by spaces) finished at most FINISHED_MS before [now]; a clock set back drops them. */
private fun finished(saved: String?, now: Long): List<Pair<String, Long>> = saved.orEmpty().split(' ').mapNotNull {
    val at = it.substringAfter('@', "").toLongOrNull() ?: return@mapNotNull null
    (it.substringBefore('@') to at).takeIf { now - at in 0 until FINISHED_MS }
}

/** The calls this phone finished, to save: [saved]'s with [id] (only a call ID) finished at [now], the latest MAX_FINISHED. */
fun finishedCalls(saved: String?, now: Long, id: String): String =
    (finished(saved, now).filter { it.first != id } + listOfNotNull((id to now).takeIf { CALL_ID.matches(id) }))
        .takeLast(MAX_FINISHED).joinToString(" ") { "${it.first}@${it.second}" }

fun isFinished(saved: String?, now: Long, id: String) = finished(saved, now).any { it.first == id }

/**
 * How the switch-server question names [server] ("host" or "host:port"); null for an address it
 * mustn't offer: user info ("family.example:443@evil.example" is evil.example) or anything
 * java.net.URI won't read as a plain host, which Chromium might read differently ("a\b.example").
 * shortcut: also refuses hosts with "_" or non-ASCII letters; loosen it if real servers have them.
 */
fun serverName(server: String): String? {
    if (origin(server) == null) return null
    val uri = runCatching { URI(server) }.getOrNull() ?: return null
    if (uri.rawUserInfo != null) return null
    val host = uri.host ?: return null
    return if (uri.port == -1) host else "$host:${uri.port}"
}

fun apiUrl(server: String, path: String) = "${server.trimEnd('/')}/calls-api/v1/$path"

/** The calls API as the signed-in user, over a connection the system trusts (no exceptions). */
class CallsAccount(val server: String, val session: String) {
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
        val conn = URL(apiUrl(server, "config")).openConnection() as HttpURLConnection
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
            // Short: the phone doesn't ring until this returns.
            conn.connectTimeout = PICTURE_MS
            conn.readTimeout = PICTURE_MS
            conn.setRequestProperty("Authorization", "Bearer $session")
            if (conn.responseCode != 200 || conn.contentLengthLong !in 1..MAX_PICTURE) return null
            conn.inputStream.use { it.readBytes() }
        } catch (e: IOException) {
            null
        } finally {
            conn.disconnect()
        }
    }

    /** Blocking; the HTTP status, or 0 if the server couldn't be reached. */
    fun send(method: String, url: String, body: String? = null): Int {
        val conn = runCatching { URL(url).openConnection() as HttpURLConnection }.getOrNull() ?: return 0
        return try {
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
