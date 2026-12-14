package app.twogether

import android.app.Activity
import android.content.Intent
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.security.GeneralSecurityException

/**
 * Updates from the server the app uses (docs/calls-api.md, Android app updates): at start the
 * app asks whether it offers a newer APK; if the user agrees, downloads it and has Android
 * install it over this one (Android only accepts it signed with the same key).
 */
object Updater {
    class Offer(val code: Long, val name: String)

    /** Blocking: the server's APK if it's newer than this app, else null (also when unreachable). */
    fun check(server: String, pin: String?, current: Long): Offer? {
        val conn = runCatching { connect(apiUrl(server, "app/android"), pin) }.getOrNull() ?: return null
        return try {
            conn.connectTimeout = TIMEOUT_MS
            conn.readTimeout = TIMEOUT_MS
            if (conn.responseCode != 200) return null
            val json = JSONObject(conn.inputStream.use { String(it.readBytes()) })
            Offer(json.getLong("versionCode"), json.optString("versionName")).takeIf { it.code > current }
        } catch (e: Exception) { // IO, TLS or a malformed answer: no update this time
            null
        } finally {
            conn.disconnect()
        }
    }

    /** Blocking: the APK into [file]; null when done, else what went wrong. */
    fun download(server: String, pin: String?, file: File): String? {
        val conn = runCatching { connect(apiUrl(server, "app/android.apk"), pin) }.getOrElse { return it.toString() }
        return try {
            conn.connectTimeout = TIMEOUT_MS
            conn.readTimeout = TIMEOUT_MS * 3
            if (conn.responseCode != 200) return "HTTP ${conn.responseCode}"
            conn.inputStream.use { input -> file.outputStream().use { input.copyTo(it) } }
            null
        } catch (e: IOException) {
            e.message ?: e.toString()
        } catch (e: GeneralSecurityException) {
            e.message ?: e.toString()
        } finally {
            conn.disconnect()
        }
    }

    /** Where the download goes (res/xml/files.xml shares it with the installer); the next start clears it. */
    fun file(activity: Activity) = File(activity.cacheDir, "updates/2gether.apk")

    /** Hands [apk] to Android's installer, which asks the user, installs it, and ends with
     *  "App installed" and an Open button that starts the new version. */
    fun install(activity: Activity, apk: File) {
        val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.files", apk)
        activity.startActivity(
            Intent(Intent.ACTION_VIEW)
                .setDataAndType(uri, "application/vnd.android.package-archive")
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION),
        )
    }

    private const val TIMEOUT_MS = 10_000
}
