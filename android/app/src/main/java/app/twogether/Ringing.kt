package app.twogether

import android.Manifest
import android.annotation.SuppressLint
import android.app.KeyguardManager
import android.app.LocaleManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.Ringtone
import android.media.RingtoneManager
import android.media.VolumeProvider
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.core.app.Person
import androidx.core.content.ContextCompat
import androidx.core.graphics.drawable.IconCompat
import com.google.android.gms.tasks.Tasks
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import org.json.JSONObject
import java.io.File
import java.security.MessageDigest
import kotlin.concurrent.thread

/**
 * Push registration for calls (docs/calls-api.md, Push): the web app hands over its server and
 * session; this keeps them in private storage and tells the server this device's FCM token.
 * Firebase is set up with the server's own project (its public IDs, from GET config), so one app
 * rings for any server.
 */
object Push {
    private const val KEY_SERVER = "calls.server"
    private const val KEY_SESSION = "calls.session"
    /** The token last given to [KEY_TOKEN_SERVER]. */
    private const val KEY_TOKEN = "calls.token"
    /** The server that has (or may have) the current FCM token: another gets a new one ([sendToken]),
     *  and never this one ([unregister]). */
    private const val KEY_TOKEN_SERVER = "calls.token-server"
    /** The Firebase project (sender ID) of [KEY_TOKEN_SERVER]'s token: each project has its own token. */
    private const val KEY_TOKEN_PROJECT = "calls.token-project"
    private const val KEY_FIREBASE = "calls.firebase"
    /** The server [KEY_FIREBASE] was fetched from; absent while it's one an older version saved. */
    private const val KEY_FIREBASE_SERVER = "calls.firebase-server"

    private fun prefs(context: Context) = context.getSharedPreferences(MainActivity.PREFS, Context.MODE_PRIVATE)

    /** False until Firebase is set up (a server without it: only the open web app rings). */
    fun available(context: Context) = runCatching { FirebaseApp.getApps(context).isNotEmpty() }.getOrDefault(false)

    /** Sets up Firebase with the saved server's project, if any. At every start (TwogetherApp). */
    fun startFirebase(context: Context) {
        val ids = prefs(context).getString(KEY_FIREBASE, null) ?: return
        if (available(context)) return
        runCatching { FirebaseApp.initializeApp(context, options(context, JSONObject(ids))) }
    }

    private fun options(context: Context, ids: JSONObject) = FirebaseOptions.Builder()
        .setProjectId(ids.getString("projectId"))
        .setGcmSenderId(ids.getString("senderId"))
        .setApplicationId(appId(context, ids))
        .setApiKey(mine(context, ids).getString("apiKey"))
        .build()

    /** This package's IDs (the APK and the Play app have their own); servers before 1.9 only give the APK's. */
    private fun mine(context: Context, ids: JSONObject): JSONObject = ids.optJSONObject("apps")?.optJSONObject(context.packageName) ?: ids

    private fun appId(context: Context, ids: JSONObject) = mine(context, ids).optString("appId")

    /** The signed-in calls account, or null. */
    fun account(context: Context): CallsAccount? {
        val prefs = prefs(context)
        val server = prefs.getString(KEY_SERVER, null) ?: return null
        val session = prefs.getString(KEY_SESSION, null) ?: return null
        return CallsAccount(server, session)
    }

    /** [ready] runs (on a background thread) once Firebase is set up, if it can be. */
    fun register(context: Context, server: String, session: String, ready: () -> Unit) {
        prefs(context).edit().putString(KEY_SERVER, server).putString(KEY_SESSION, session).apply()
        val app = context.applicationContext
        thread {
            // The server's Firebase project, as it says now (unreachable: the one saved last), with the server it's of ([sentBy]).
            CallsAccount(server, session).firebase().onSuccess { ids ->
                prefs(app).edit().apply { if (ids == null) remove(KEY_FIREBASE) else putString(KEY_FIREBASE, ids) }
                    .putString(KEY_FIREBASE_SERVER, server).apply()
            }
            startFirebase(app)
            // shortcut: another server's project only takes over at the next start (Firebase is set
            // up once per process); restart the process here if switching servers must ring at once.
            if (!projectSetUp(app)) return@thread
            ready()
            sendToken(app)
        }
    }

    /** At every start (TwogetherApp): an install updated from build 19 or older, signed in but with no
     *  [KEY_TOKEN_SERVER], may have given its token to another server: a new one at once ([sendToken]),
     *  not when the calls page next opens, which may be never for a phone that only takes calls. */
    fun renewOldToken(context: Context) {
        if (account(context) == null || prefs(context).contains(KEY_TOKEN_SERVER)) return
        val app = context.applicationContext
        thread { runCatching { sendToken(app) } } // an error must not crash every start
    }

    /** Whether Firebase is set up with the project saved last (not an earlier server's, until the next start). */
    private fun projectSetUp(context: Context): Boolean {
        val ids = prefs(context).getString(KEY_FIREBASE, null) ?: return false
        return available(context) && FirebaseApp.getInstance().options.applicationId == appId(context, JSONObject(ids))
    }

    /** Whether a push's [sender] (RemoteMessage.from: its Firebase project's number) is the project saved for [server] ([ownPush]). */
    fun sentBy(context: Context, sender: String?, server: String): Boolean {
        val prefs = prefs(context)
        val senderId = prefs.getString(KEY_FIREBASE, null)?.let { runCatching { JSONObject(it).getString("senderId") }.getOrNull() }
        return ownPush(sender, senderId, prefs.getString(KEY_FIREBASE_SERVER, null), server)
    }

    /** Blocking: gives the signed-in server this phone's FCM token. Also called when FCM rotates the token. */
    @Synchronized
    fun sendToken(context: Context) {
        val account = account(context) ?: return
        if (!projectSetUp(context)) return
        val prefs = prefs(context)
        val messaging = FirebaseMessaging.getInstance()
        val project = FirebaseApp.getInstance().options.gcmSenderId
        // A token no other server had: a server registering this phone's token on another server
        // takes the phone off its owner's account there, and has it ring for its own calls.
        if (needsNewToken(prefs.getString(KEY_TOKEN_SERVER, null), prefs.getString(KEY_TOKEN_PROJECT, null), account.server, project)) {
            if (runCatching { Tasks.await(messaging.deleteToken()) }.isFailure) return
            prefs.edit().putString(KEY_TOKEN_SERVER, account.server).putString(KEY_TOKEN_PROJECT, project).remove(KEY_TOKEN).apply()
        }
        val token = runCatching { Tasks.await(messaging.token) }.getOrNull() ?: return
        if (account.addPushToken(token, appVersion(context), deviceId(context, account.server)) in 200..299) prefs.edit().putString(KEY_TOKEN, token).apply()
    }

    /** This phone's ID for [server]: ANDROID_ID (per signing key, user and phone: the same after a reinstall) hashed with it. */
    @SuppressLint("HardwareIds") // only hashed: no server gets it, nor another server's ID
    private fun deviceId(context: Context, server: String): String =
        deviceId(Settings.Secure.getString(context.contentResolver, Settings.Secure.ANDROID_ID).orEmpty(), server)

    /** "1.1 (2)": the version name and code, as the back office shows them. */
    fun appVersion(context: Context): String {
        val info = context.packageManager.getPackageInfo(context.packageName, 0)
        return "${info.versionName} (${info.longVersionCode})"
    }

    /** Blocking, so the server forgets the token before the page signs the session out. */
    fun unregister(context: Context) {
        val prefs = prefs(context)
        val account = account(context)
        // Only the server the token was given to, not one register() named since: the token and
        // its server read at once, as sendToken may be replacing both.
        val saved = prefs.all
        val token = (saved[KEY_TOKEN] as? String)?.takeIf { sameOrigin(saved[KEY_TOKEN_SERVER] as? String, account?.server) }
        if (token != null) account?.removePushToken(token)
        prefs.edit().remove(KEY_SERVER).remove(KEY_SESSION).remove(KEY_TOKEN).apply()
    }
}

class CallMessagingService : FirebaseMessagingService() {
    override fun onNewToken(token: String) = Push.sendToken(this)

    override fun onMessageReceived(message: RemoteMessage) {
        when (val push = parsePush(message.data)) {
            is Incoming -> {
                val account = Push.account(this) ?: return
                if (!sameOrigin(push.server, account.server)) return
                if (!Push.sentBy(this, message.from, account.server)) return // push.server is only what the sender wrote
                // Ring louder can come late (queued on the server), for a call over here. A plain
                // push still rings: adding someone to a call again rings them with its ID.
                if (push.loud && Ringer.finished(this, push.id)) return
                if (MainActivity.callActive) return // the call's page shows it: call waiting
                val open = { isCallsPage(MainActivity.resumedUrl, account.server) }
                val report = if (open() && push.loud) {
                    // The page shows the call and the app rings for it (Ringer.ringHere): louder.
                    Ringer.ringHere(this, push.id, true)?.also { Ringer.sayHere(this, push) } ?: return
                } else {
                    Ringer.expect(push)
                    if (open()) return // its page rings ([Ringer.ringHere]), until it leaves the screen ([Ringer.leave])
                    val picture = Avatars.get(this, account, push.from, push.avatar)
                    Ringer.ring(this, push, account.server, picture) ?: return // or declined or answered while the picture came (up to 2 s)
                }
                // The caller sees whether it's heard; 404: the call is over, and this push came late.
                if (account.ringer(push.id, report) == 404) Ringer.finish(this, push.id)
            }
            is Cancelled -> {
                Ringer.finish(this, push.id)
                val call = push.missed ?: return
                val account = Push.account(this) ?: return
                if (!sameOrigin(call.server, account.server)) return
                if (!Push.sentBy(this, message.from, account.server)) return
                // The page shows it, unless it's behind the lock screen: there it resumes for a moment as the ringing screen closes.
                if (isCallsPage(MainActivity.resumedUrl, account.server) && !getSystemService(KeyguardManager::class.java).isKeyguardLocked) return
                Missed.notify(this, call, account.server, Avatars.get(this, account, call.from, call.avatar))
            }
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

/**
 * The incoming-call notification: full-screen on the lock screen, ringtone until answered or 45 s.
 * One lock for all of it, as calls come and end on different threads. Nothing under it may wait for
 * another thread: a ring that can't be stopped is worse than none.
 */
object Ringer {
    const val ACTION_STOP = "app.twogether.STOP_RINGING"
    /** To [DeclineReceiver]: the ringing's time is over, or its notification was dismissed; that declines nothing. */
    const val ACTION_GONE = "app.twogether.RINGING_GONE"
    const val EXTRA_ID = "call"
    const val EXTRA_FROM = "from"
    const val EXTRA_NAME = "name"
    const val EXTRA_AVATAR = "avatar"
    const val EXTRA_VIDEO = "video"
    const val EXTRA_SERVER = "server"
    const val EXTRA_DEADLINE = "deadline"
    private const val CHANNEL = "ringing"
    /** The caller asked for it louder: the ringtone on the alarm stream, which plays on silent and
     *  vibrate too, played by [louden]. The channel is silent: some phones kept its own alarm sound
     *  quiet on silent (1.4 and 1.5's "ringing-loud"). */
    private const val LOUD_CHANNEL = "ringing-louder"
    private const val OLD_LOUD_CHANNEL = "ringing-loud"
    private const val KEY_ALARM_VOLUME = "ringer.alarm-volume"
    /** The calls over on this phone ([finishedCalls]). */
    private const val KEY_FINISHED = "ringer.finished"
    private const val NOTIFICATION_ID = 2
    const val RING_MS = 45_000L
    /** The louder ring playing, and its call. */
    @Volatile private var loud: Pair<String, Ringtone>? = null
    /** Has the volume keys while it rings louder ([takeVolumeKeys]). */
    private var keys: MediaSession? = null
    /** The call the open app rings for ([ringHere]), and its ringtone (null: Do Not Disturb). */
    @Volatile private var here: Pair<String, Ringtone?>? = null

    /** The latest call to ring for, as its push told it, and until when ([leave]). */
    @Volatile private var expected: Pair<Incoming, Long>? = null

    fun expect(call: Incoming) {
        expected = call to SystemClock.elapsedRealtime() + RING_MS
    }

    /** The app leaves the screen while its page may be ringing ([ringHere]): the notification rings
     *  instead, to answer or decline from. (With notifications off, the page's ringing goes on.) */
    fun leave(context: Context) {
        val (call, until) = expected ?: return
        if (SystemClock.elapsedRealtime() > until) return
        val account = Push.account(context) ?: return
        val app = context.applicationContext
        if (!app.getSystemService(NotificationManager::class.java).areNotificationsEnabled()) return
        thread {
            val picture = Avatars.get(app, account, call.from, call.avatar)
            if (expected?.first?.id != call.id || MainActivity.resumedUrl != null) return@thread // over meanwhile, or the app is open again
            val report = ring(app, call.copy(loud = loud?.first == call.id), account.server, picture) ?: return@thread
            if (account.ringer(call.id, report) == 404) finish(app, call.id)
        }
    }

    /** Rings for [call] (again, louder, if it's [Incoming.loud]); what the caller is told
     *  ([ringerReport]), or null for a call already ringing, or over before it could ring louder. */
    @Synchronized
    fun ring(context: Context, call: Incoming, server: String, picture: File? = null): String? {
        if (if (call.loud) finished(context, call.id) else isRinging(context, call.id)) return null // FCM may deliver twice, or late
        if (here?.first == call.id) stopHere(context) // the app went to the background: the notification rings
        val manager = context.getSystemService(NotificationManager::class.java)
        val audio = context.getSystemService(AudioManager::class.java)
        val report = { blocked: Boolean ->
            val stream = if (call.loud) AudioManager.STREAM_ALARM else AudioManager.STREAM_RING
            ringerReport(blocked, call.loud, audio.ringerMode, audio.getStreamVolume(stream), audio.getStreamMaxVolume(stream), manager.currentInterruptionFilter)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) return report(true)
        val words = context.inAppLanguage()
        manager.deleteNotificationChannel(OLD_LOUD_CHANNEL)
        for ((id, name) in listOf(CHANNEL to R.string.ringing_channel, LOUD_CHANNEL to R.string.loud_ringing_channel)) manager.createNotificationChannel(
            NotificationChannel(id, words.getString(name), NotificationManager.IMPORTANCE_HIGH).apply {
                if (id == CHANNEL) setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE), attributes(AudioAttributes.USAGE_NOTIFICATION_RINGTONE))
                else setSound(null, null)
                enableVibration(true)
                vibrationPattern = longArrayOf(0, 1000, 1000)
                lockscreenVisibility = Notification.VISIBILITY_PUBLIC
            }
        )
        val channel = if (call.loud) LOUD_CHANNEL else CHANNEL
        if (!manager.areNotificationsEnabled() || manager.getNotificationChannel(channel)?.importance == NotificationManager.IMPORTANCE_NONE) {
            return report(true)
        }
        if (call.loud) louden(context, audio, call.id)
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
        val notification = NotificationCompat.Builder(words, channel) // Android may still write its buttons in the phone's language
            .setSmallIcon(R.drawable.ic_call)
            .setContentText(words.getString(if (call.video) R.string.incoming_video else R.string.incoming_voice))
            .setStyle(NotificationCompat.CallStyle.forIncomingCall(caller, decline, accept).setIsVideo(call.video))
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setFullScreenIntent(screen, true)
            .setContentIntent(screen)
            .setOngoing(true)
            .setTimeoutAfter(RING_MS)
            // Android ends the ringing then even if it has frozen this app, whose own timers stand still.
            .setDeleteIntent(PendingIntent.getBroadcast(context, code, declineIntent(context, call.id).setAction(ACTION_GONE), flags))
            .build()
        notification.flags = notification.flags or Notification.FLAG_INSISTENT // loop the ringtone
        manager.notify(call.id, NOTIFICATION_ID, notification) // a louder one replaces it, and its sound
        CallerVoice.start(context, call)
        CallerFlash.start(context, call.id, call.loud)
        return report(false)
    }

    /**
     * Rings for [id] while the open app's page shows the call: the phone's ringtone at the ring
     * volume and vibration, as the notification rings in the background (not the page's tone, at the
     * media volume, which plays on silent). [loud]: Ring louder, as [louden]. What the caller is told,
     * or null if it was over before it could ring louder.
     */
    @Synchronized
    fun ringHere(screen: Context, id: String, loud: Boolean): String? {
        if (loud && finished(screen, id)) return null
        val context = screen.applicationContext // the ringing may outlive the screen
        val manager = context.getSystemService(NotificationManager::class.java)
        val audio = context.getSystemService(AudioManager::class.java)
        val stream = if (loud) AudioManager.STREAM_ALARM else AudioManager.STREAM_RING
        val report = { ringerReport(false, loud, audio.ringerMode, audio.getStreamVolume(stream), audio.getStreamMaxVolume(stream), manager.currentInterruptionFilter) }
        if (!loud && MainActivity.resumedUrl == null) { // it left the screen as the call came
            leave(context)
            return report()
        }
        if (here?.first != id) {
            stopHere(context)
            // Do Not Disturb would hold the notification's sound back too.
            val ring = if (manager.currentInterruptionFilter > NotificationManager.INTERRUPTION_FILTER_ALL) null
            else RingtoneManager.getRingtone(context, RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE))?.apply {
                audioAttributes = attributes(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                isLooping = true
                play()
            }
            if (ring != null && audio.ringerMode != AudioManager.RINGER_MODE_SILENT) {
                vibrator(context).vibrate(VibrationEffect.createWaveform(longArrayOf(0, 1000, 1000), 0))
            }
            here = id to ring
            Handler(Looper.getMainLooper()).postDelayed({ if (here?.first == id) stopHere(context) }, RING_MS)
        }
        if (loud) {
            here?.second?.stop()
            louden(context, audio, id)
        }
        CallerFlash.start(context, id, loud)
        return report()
    }

    /** Says who calls, for the call [ringHere] rings for ([CallerVoice]). */
    @Synchronized
    fun sayHere(context: Context, call: Incoming) {
        if (here?.first == call.id) CallerVoice.start(context, call)
    }

    /** The app's own ringtones low while the caller's name is said ([CallerVoice]), then as they were. */
    @Synchronized
    fun lower(on: Boolean) {
        for (ring in listOfNotNull(here?.second, loud?.second)) ring.volume = if (on) 0.15f else 1f
    }

    /** Stops [ringHere]'s ringing, louder too. */
    @Synchronized
    fun stopHere(context: Context) {
        val (id, ring) = here ?: return
        here = null
        ring?.stop()
        vibrator(context).cancel()
        CallerVoice.stop(context, id)
        CallerFlash.stop(context, id)
        if (loud?.first == id) stop(context, id)
    }

    /**
     * A volume key while it rings louder: the louder ring stops, as phones silence a ringing call
     * (Android would set the media volume: it leaves the alarm stream out). True if it was ringing.
     */
    @Synchronized
    fun silenceLoud(context: Context): Boolean {
        val id = loud?.first ?: return false
        endLoud(context)
        if (here?.first == id) vibrator(context).cancel()
        CallerVoice.stop(context, id)
        CallerFlash.stop(context, id)
        return true
    }

    /** The louder ring's sound off, and what came with it. */
    private fun endLoud(context: Context) {
        loud?.second?.stop()
        loud = null
        keys?.release()
        keys = null
        context.stopService(Intent(context, RingService::class.java))
        restoreAlarmVolume(context)
    }

    /**
     * While it rings louder, a volume key silences it over any app and the lock screen too: Android
     * gives the keys to a playing media session whose sound is elsewhere, and to nobody for the
     * alarm stream. The app's own screens get them first ([silenceLoud]).
     */
    private fun takeVolumeKeys(context: Context) {
        keys?.release()
        keys = MediaSession(context, "ringing").apply {
            setCallback(object : MediaSession.Callback() {}, Handler(Looper.getMainLooper())) // without one the keys don't arrive
            setPlaybackToRemote(object : VolumeProvider(VOLUME_CONTROL_RELATIVE, 1, 1) {
                override fun onAdjustVolume(direction: Int) {
                    if (direction != 0) silenceLoud(context) // 0: the key's release
                }
            })
            setPlaybackState(PlaybackState.Builder().setState(PlaybackState.STATE_PLAYING, 0, 1f).build())
            isActive = true
        }
        // The keys and timers need this app awake: without a service Android freezes it 10 seconds
        // after the push. Allowed for some minutes after a high-priority push; else it does without.
        runCatching { context.startService(Intent(context, RingService::class.java)) }
    }

    /** Always the application's: Android cancels only a vibration started through the same
     *  vibrator, and each context has its own (an activity's cancel() left the ring vibrating). */
    private fun vibrator(context: Context): Vibrator =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) context.applicationContext.getSystemService(VibratorManager::class.java).defaultVibrator
        else @Suppress("DEPRECATION") context.applicationContext.getSystemService(Vibrator::class.java)

    private fun attributes(usage: Int) =
        AudioAttributes.Builder().setUsage(usage).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build()

    /** The ringtone on the alarm stream at full volume (the volume as it was is kept until the
     *  ringing stops), for [RING_MS] at most.
     *  shortcut: played by this process with a plain service ([RingService]), not a foreground one, so
     *  it stops if Android ends the process meanwhile; change that if phones turn out to cut it short. */
    @SuppressLint("ApplySharedPref") // on disk before the volume rises: a process that dies ringing gives it back at its next start (TwogetherApp)
    private fun louden(context: Context, audio: AudioManager, id: String) {
        val prefs = context.getSharedPreferences(MainActivity.PREFS, Context.MODE_PRIVATE)
        if (!prefs.contains(KEY_ALARM_VOLUME)) prefs.edit().putInt(KEY_ALARM_VOLUME, audio.getStreamVolume(AudioManager.STREAM_ALARM)).commit()
        runCatching { audio.setStreamVolume(AudioManager.STREAM_ALARM, audio.getStreamMaxVolume(AudioManager.STREAM_ALARM), 0) }
        if (loud?.first == id) return // asked again
        loud?.second?.stop()
        // Android falls back to a built-in ringtone when the phone's own can't be played.
        val ring = RingtoneManager.getRingtone(context, RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)) ?: return
        loud = id to ring // before it plays: whatever happens, it can be stopped
        ring.audioAttributes = attributes(AudioAttributes.USAGE_ALARM)
        ring.isLooping = true
        ring.play()
        takeVolumeKeys(context.applicationContext)
        Handler(Looper.getMainLooper()).postDelayed({ if (loud?.first == id) stop(context, id) }, RING_MS)
    }

    /** Stops ringing for [id], the sound first, and closes its incoming-call screen. */
    @Synchronized
    fun stop(context: Context, id: String) {
        if (loud?.first == id) endLoud(context)
        context.getSystemService(NotificationManager::class.java).cancel(id, NOTIFICATION_ID)
        CallerVoice.stop(context, id)
        CallerFlash.stop(context, id)
        context.sendBroadcast(Intent(ACTION_STOP).setPackage(context.packageName).putExtra(EXTRA_ID, id))
        restoreAlarmVolume(context) // also when no ringtone was found to play
    }

    /** [id] is over on this phone (declined, answered, cancelled, missed, or gone from the server): it
     *  stops ringing, and Ring louder for it, which can come late, rings no more ([finished]). */
    @Synchronized
    fun finish(context: Context, id: String) {
        if (expected?.first?.id == id) expected = null
        if (here?.first == id) stopHere(context)
        stop(context, id)
        val prefs = context.getSharedPreferences(MainActivity.PREFS, Context.MODE_PRIVATE)
        prefs.edit().putString(KEY_FINISHED, finishedCalls(prefs.getString(KEY_FINISHED, null), System.currentTimeMillis(), id)).apply()
    }

    /** Whether [id] is over on this phone ([finish]). */
    fun finished(context: Context, id: String) = isFinished(
        context.getSharedPreferences(MainActivity.PREFS, Context.MODE_PRIVATE).getString(KEY_FINISHED, null), System.currentTimeMillis(), id,
    )

    /** The alarm volume as it was before a louder ring, unless one is ringing. Android 17 lets no app out of sight set it,
     *  so it's kept until that worked: also at the app's start, and whenever it comes to the front. */
    fun restoreAlarmVolume(context: Context) {
        if (loud != null) return // another call's: it gives the volume back when it stops
        val prefs = context.getSharedPreferences(MainActivity.PREFS, Context.MODE_PRIVATE)
        val volume = prefs.getInt(KEY_ALARM_VOLUME, -1)
        if (volume >= 0) {
            val audio = context.getSystemService(AudioManager::class.java)
            runCatching { audio.setStreamVolume(AudioManager.STREAM_ALARM, volume, 0) }
            if (audio.getStreamVolume(AudioManager.STREAM_ALARM) == volume) prefs.edit().remove(KEY_ALARM_VOLUME).apply()
        }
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
            .putExtra(MainActivity.EXTRA_SECRET, MainActivity.intentSecret(context))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

    fun declineIntent(context: Context, id: String) =
        Intent(context, DeclineReceiver::class.java).putExtra(EXTRA_ID, id)
}

/** This in the language chosen in the settings, for notifications and the voice: Android gives it to the app's screens only. */
fun Context.inAppLanguage(): Context {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return this
    val chosen = getSystemService(LocaleManager::class.java).applicationLocales
    return if (chosen.isEmpty) this else createConfigurationContext(Configuration(resources.configuration).apply { setLocales(chosen) })
}

/** "Missed voice call" from someone, with "Call back", as phones show for their own calls. */
object Missed {
    const val EXTRA_ID = "missed"
    private const val CHANNEL = "missed"
    private const val NOTIFICATION_ID = 3

    fun notify(context: Context, call: Incoming, server: String, picture: File? = null) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) return
        val manager = context.getSystemService(NotificationManager::class.java)
        val words = context.inAppLanguage()
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL, words.getString(R.string.missed_channel), NotificationManager.IMPORTANCE_DEFAULT)
        )
        val code = call.id.hashCode()
        val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        val app = Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK).putExtra(EXTRA_ID, call.id)
            .putExtra(MainActivity.EXTRA_SECRET, MainActivity.intentSecret(context))
        val open = PendingIntent.getActivity(context, code, app, flags)
        val back = PendingIntent.getActivity(context, code, Intent(app).setData(Uri.parse(callUrl(server, call.from, call.video))), flags)
        val notification = NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_call)
            .setContentTitle(words.getString(if (call.video) R.string.missed_video else R.string.missed_voice))
            .setContentText(call.shown)
            .apply { picture?.let(Avatars::decode)?.let(::setLargeIcon) }
            .setCategory(NotificationCompat.CATEGORY_MISSED_CALL)
            .setContentIntent(open)
            .setAutoCancel(true)
            .addAction(R.drawable.ic_call, words.getString(R.string.call_back), back)
            .build()
        manager.notify(call.id, NOTIFICATION_ID, notification)
    }

    /** Called back or opened from the notification: it goes, as auto-cancel does only for a tap on it. */
    fun cancel(context: Context, id: String) =
        context.getSystemService(NotificationManager::class.java).cancel(id, NOTIFICATION_ID)
}

/** Decline without opening the app. */
class DeclineReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val id = intent.getStringExtra(Ringer.EXTRA_ID) ?: return
        Ringer.finish(context, id)
        if (intent.action == Ringer.ACTION_GONE) return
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

/** Keeps the app awake while it rings louder ([Ringer]), so that keys and timers can end it. */
class RingService : Service() {
    override fun onBind(intent: Intent?) = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int) = START_NOT_STICKY
}
