package app.twogether

import android.app.Activity
import android.app.PendingIntent
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build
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
    const val ACTION_STATUS = "app.twogether.INSTALL_STATUS"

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

    /** Hands [apk] to Android's installer, which asks the user; the outcome comes to
     *  [MainActivity] as an [ACTION_STATUS] intent. */
    fun install(activity: Activity, apk: File) {
        val installer = activity.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
            setAppPackageName(activity.packageName)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED) // asked anyway the first time
            }
        }
        installer.openSession(installer.createSession(params)).use { session ->
            apk.inputStream().use { input ->
                session.openWrite("2gether.apk", 0, apk.length()).use { out ->
                    input.copyTo(out)
                    session.fsync(out)
                }
            }
            val status = PendingIntent.getActivity(
                activity, 0, Intent(activity, MainActivity::class.java).setAction(ACTION_STATUS),
                // Mutable: the installer adds the outcome.
                PendingIntent.FLAG_MUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
            session.commit(status.intentSender)
        }
    }

    private const val TIMEOUT_MS = 10_000
}
