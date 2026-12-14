package app.twogether

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.content.ContextCompat

/**
 * Keeps an ongoing meeting or call alive while the app is in the background: Android stops camera
 * and microphone access for background apps unless a foreground service of that type runs.
 */
class MeetingService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.hasExtra(EXTRA_TITLE) == true) {
            title = intent.getStringExtra(EXTRA_TITLE)
            text = intent.getStringExtra(EXTRA_TEXT)
        }
        // Only the types whose permission we hold may be claimed; audio playback always.
        var types = ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
        // The camera and microphone types exist from Android 11; Android 10 needs only media playback.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            if (granted(Manifest.permission.RECORD_AUDIO)) types = types or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
            if (granted(Manifest.permission.CAMERA)) types = types or ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA
        }
        if (projecting) types = types or ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
        startForeground(
            NOTIFICATION_ID,
            notification(
                title ?: getString(R.string.in_meeting),
                if (projecting) getString(if (controlled) R.string.sharing_controlled else R.string.sharing_screen) else text,
            ),
            types,
        )
        onProjecting?.let {
            onProjecting = null
            it()
        }
        return START_NOT_STICKY
    }

    private fun granted(p: String) = ContextCompat.checkSelfPermission(this, p) == PackageManager.PERMISSION_GRANTED

    private fun notification(title: String, text: String?): Notification {
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL, getString(R.string.channel_name), NotificationManager.IMPORTANCE_LOW)
        )
        val open = PendingIntent.getActivity(
            this, 0,
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE,
        )
        val builder = Notification.Builder(this, CHANNEL)
        if (projecting) {
            val stop = PendingIntent.getActivity(
                this, 1,
                Intent(this, MainActivity::class.java).setAction(MainActivity.ACTION_STOP_SHARING).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
                PendingIntent.FLAG_IMMUTABLE,
            )
            builder.addAction(Notification.Action.Builder(null, getString(R.string.stop_sharing), stop).build())
        }
        return builder
            .setSmallIcon(R.drawable.ic_call)
            .setContentTitle(title)
            .setContentText(text)
            .setContentIntent(open)
            .setOngoing(true)
            .setCategory(Notification.CATEGORY_CALL)
            .build()
    }

    companion object {
        private const val CHANNEL = "meeting"
        private const val NOTIFICATION_ID = 1
        private const val EXTRA_TITLE = "title"
        private const val EXTRA_TEXT = "text"
        private var title: String? = null
        private var text: String? = null
        private var running = false
        private var projecting = false
        private var controlled = false
        private var onProjecting: (() -> Unit)? = null

        /** "In a meeting" with the group's name, or "In a call". */
        fun start(context: Context, title: String, text: String?) {
            running = true
            ContextCompat.startForegroundService(
                context,
                Intent(context, MeetingService::class.java).putExtra(EXTRA_TITLE, title).putExtra(EXTRA_TEXT, text),
            )
        }

        /** Re-claims service types after the user granted camera or microphone. */
        fun refresh(context: Context) {
            if (running) ContextCompat.startForegroundService(context, Intent(context, MeetingService::class.java))
        }

        /** Claims screen capture too, then [ready]: Android 14+ allows capturing only after that. */
        fun startProjection(context: Context, ready: () -> Unit) {
            projecting = true
            onProjecting = ready
            running = true
            ContextCompat.startForegroundService(context, Intent(context, MeetingService::class.java))
        }

        /** Whether the people helping can control the phone, for the notification. */
        fun controlled(context: Context, on: Boolean) {
            controlled = on
            refresh(context)
        }

        fun stopProjection(context: Context) {
            if (!projecting) return
            projecting = false
            controlled = false
            onProjecting = null
            refresh(context)
        }

        fun stop(context: Context) {
            projecting = false
            onProjecting = null
            if (!running) return
            running = false
            context.stopService(Intent(context, MeetingService::class.java))
        }
    }
}
