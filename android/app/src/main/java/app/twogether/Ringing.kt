package app.twogether

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import androidx.core.app.NotificationCompat
import androidx.core.app.Person
import androidx.core.content.ContextCompat
import androidx.core.graphics.drawable.IconCompat
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import java.io.File
import java.net.URI
import java.security.MessageDigest
import kotlin.concurrent.thread

/**
 * Push registration for calls (docs/calls-api.md, Push): the web app hands over its server and
 * session; this keeps them in private storage and tells the server this device's FCM token.
 */
object Push {
    private const val KEY_SERVER = "calls.server"
    private const val KEY_SESSION = "calls.session"
    private const val KEY_TOKEN = "calls.token"

    private fun prefs(context: Context) = context.getSharedPreferences(MainActivity.PREFS, Context.MODE_PRIVATE)

    /** False when the app was built without google-services.json: then only the open web app rings. */
    fun available(context: Context) = runCatching { FirebaseApp.getApps(context).isNotEmpty() }.getOrDefault(false)

    /** The signed-in calls account, or null. */
    fun account(context: Context): CallsAccount? {
        val prefs = prefs(context)
        val server = prefs.getString(KEY_SERVER, null) ?: return null
        val session = prefs.getString(KEY_SESSION, null) ?: return null
        val host = runCatching { URI(server).authority }.getOrNull()
        return CallsAccount(server, session, prefs.getString("${MainActivity.KEY_PIN}$host", null))
    }

    fun register(context: Context, server: String, session: String) {
        prefs(context).edit().putString(KEY_SERVER, server).putString(KEY_SESSION, session).apply()
        if (!available(context)) return
        val app = context.applicationContext
        FirebaseMessaging.getInstance().token.addOnSuccessListener { token -> thread { sendToken(app, token) } }
    }

    /** Blocking. Also called when FCM rotates the token. */
    fun sendToken(context: Context, token: String) {
        val account = account(context) ?: return
        if (account.addPushToken(token) in 200..299) prefs(context).edit().putString(KEY_TOKEN, token).apply()
    }

    /** Blocking, so the server forgets the token before the page signs the session out. */
    fun unregister(context: Context) {
        val token = prefs(context).getString(KEY_TOKEN, null)
        if (token != null) account(context)?.removePushToken(token)
        prefs(context).edit().remove(KEY_SERVER).remove(KEY_SESSION).remove(KEY_TOKEN).apply()
    }
}

class CallMessagingService : FirebaseMessagingService() {
    override fun onNewToken(token: String) = Push.sendToken(this, token)

    override fun onMessageReceived(message: RemoteMessage) {
        when (val push = parsePush(message.data)) {
            is Incoming -> {
                val account = Push.account(this) ?: return
                if (!sameOrigin(push.server, account.server)) return
                if (isCallsPage(MainActivity.resumedUrl, account.server)) return // the page rings itself
                Ringer.ring(this, push, account.server, Avatars.get(this, account, push.from, push.avatar))
            }
            is Cancelled -> Ringer.stop(this, push.id)
            null -> {}
        }
    }
}

/** Callers' pictures, cached per server and user: only a new picture is downloaded. */
object Avatars {
    /** Blocking (a download is at most a few seconds): the picture's file, or null. */
    fun get(context: Context, account: CallsAccount, user: String, version: Long): File? {
        if (version <= 0) return null
        val key = MessageDigest.getInstance("SHA-256").digest("${account.server}\n$user".toByteArray())
            .joinToString("") { "%02x".format(it) }
        val dir = File(context.cacheDir, "avatars/$key")
        val file = File(dir, "$version.jpg")
        if (file.exists()) return file
        val bytes = account.picture(user, version) ?: return null
        dir.mkdirs()
        dir.listFiles()?.forEach { it.delete() } // older pictures of this user
        val tmp = File(dir, "$version.tmp")
        tmp.writeBytes(bytes)
        return file.takeIf { tmp.renameTo(it) }
    }

    /** Null for anything that isn't a reasonably sized image, so a crafted file can't exhaust memory. */
    fun decode(file: File): Bitmap? {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(file.path, bounds)
        if (bounds.outWidth !in 1..MAX_SIDE || bounds.outHeight !in 1..MAX_SIDE) return null
        return BitmapFactory.decodeFile(file.path)
    }

    private const val MAX_SIDE = 1024 // the web app sends up to 1024x1024
}

/** The incoming-call notification: full-screen on the lock screen, ringtone until answered or 45 s. */
object Ringer {
    const val ACTION_STOP = "app.twogether.STOP_RINGING"
    const val EXTRA_ID = "call"
    const val EXTRA_FROM = "from"
    const val EXTRA_NAME = "name"
    const val EXTRA_AVATAR = "avatar"
    const val EXTRA_VIDEO = "video"
    const val EXTRA_SERVER = "server"
    const val EXTRA_DEADLINE = "deadline"
    private const val CHANNEL = "ringing"
    private const val NOTIFICATION_ID = 2
    private const val RING_MS = 45_000L

    fun ring(context: Context, call: Incoming, server: String, picture: File? = null) {
        if (isRinging(context, call.id)) return // FCM may deliver twice
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) return
        val manager = context.getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL, context.getString(R.string.ringing_channel), NotificationManager.IMPORTANCE_HIGH).apply {
                setSound(
                    RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE),
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build(),
                )
                enableVibration(true)
                vibrationPattern = longArrayOf(0, 1000, 1000)
                lockscreenVisibility = Notification.VISIBILITY_PUBLIC
            }
        )
        val code = call.id.hashCode()
        val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        val screen = PendingIntent.getActivity(
            context, code,
            Intent(context, IncomingCallActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                .putExtra(EXTRA_ID, call.id)
                .putExtra(EXTRA_FROM, call.from)
                .putExtra(EXTRA_NAME, call.name)
                .putExtra(EXTRA_AVATAR, picture?.path)
                .putExtra(EXTRA_VIDEO, call.video)
                .putExtra(EXTRA_SERVER, server)
                .putExtra(EXTRA_DEADLINE, SystemClock.elapsedRealtime() + RING_MS),
            flags,
        )
        val accept = PendingIntent.getActivity(context, code, acceptIntent(context, server, call.id), flags)
        val decline = PendingIntent.getBroadcast(context, code, declineIntent(context, call.id), flags)
        val face = picture?.let(Avatars::decode)
        val caller = Person.Builder().setName(call.shown).setImportant(true)
            .apply { if (face != null) setIcon(IconCompat.createWithBitmap(face)) }
            .build()
        val notification = NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_call)
            .setContentText(context.getString(if (call.video) R.string.incoming_video else R.string.incoming_voice))
            .setStyle(NotificationCompat.CallStyle.forIncomingCall(caller, decline, accept).setIsVideo(call.video))
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setFullScreenIntent(screen, true)
            .setContentIntent(screen)
            .setOngoing(true)
            .setTimeoutAfter(RING_MS)
            .build()
        notification.flags = notification.flags or Notification.FLAG_INSISTENT // loop the ringtone
        manager.notify(call.id, NOTIFICATION_ID, notification)
    }

    /** Stops ringing for [id] and closes its incoming-call screen. */
    fun stop(context: Context, id: String) {
        context.getSystemService(NotificationManager::class.java).cancel(id, NOTIFICATION_ID)
        context.sendBroadcast(Intent(ACTION_STOP).setPackage(context.packageName).putExtra(EXTRA_ID, id))
    }

    /** Stops every ringing call: the calls page, once open, rings by itself. */
    fun stopAll(context: Context) {
        for (n in context.getSystemService(NotificationManager::class.java).activeNotifications) {
            if (n.id == NOTIFICATION_ID) stop(context, n.tag ?: continue)
        }
    }

    fun isRinging(context: Context, id: String) =
        context.getSystemService(NotificationManager::class.java).activeNotifications
            .any { it.id == NOTIFICATION_ID && it.tag == id }

    /** Opens the call in the web app, which accepts and joins it; [MainActivity] stops the ringing. */
    fun acceptIntent(context: Context, server: String, id: String) =
        Intent(context, MainActivity::class.java)
            .setData(Uri.parse(acceptUrl(server, id)))
            .putExtra(EXTRA_ID, id)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

    fun declineIntent(context: Context, id: String) =
        Intent(context, DeclineReceiver::class.java).putExtra(EXTRA_ID, id)
}

/** Decline without opening the app. */
class DeclineReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val id = intent.getStringExtra(Ringer.EXTRA_ID) ?: return
        Ringer.stop(context, id)
        val account = Push.account(context) ?: return
        val done = goAsync()
        thread {
            try {
                account.decline(id)
            } finally {
                done.finish()
            }
        }
    }
}
