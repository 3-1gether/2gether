package app.twogether

import android.app.NotificationManager
import android.content.Context
import android.content.res.Configuration
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import java.util.Locale

/**
 * Says who is calling ("Mom is calling") while the phone rings, for someone who doesn't see well: a
 * switch in the calls settings, off by default. By the phone's own text-to-speech, offline, at the
 * ring volume, or at the alarm volume with Ring louder.
 */
object CallerVoice {
    private const val KEY = "ringer.say-caller"
    private const val SAY = "say"
    private const val GAP = "gap"
    /** The ringtone alone first, so that the voice doesn't startle; then a pause between two. */
    private const val FIRST_MS = 1500L
    private const val GAP_MS = 5000L
    /** With the pauses, less than the 45 seconds a call rings. */
    private const val TIMES = 5

    /** The call it speaks for, and its voice. */
    private var speaking: Pair<Incoming, TextToSpeech>? = null
    private var focus: AudioFocusRequest? = null

    private fun prefs(context: Context) = context.getSharedPreferences(MainActivity.PREFS, Context.MODE_PRIVATE)

    fun on(context: Context) = prefs(context).getBoolean(KEY, false)

    fun set(context: Context, on: Boolean) = prefs(context).edit().putBoolean(KEY, on).apply()

    /** Speaks for [call], if it's switched on, until [stop] or the ringing's end. Not on silent,
     *  vibrate or Do Not Disturb, unless it's [Incoming.loud], which also makes a voice speaking louder. */
    @Synchronized
    fun start(context: Context, call: Incoming) {
        if (!on(context) || !call.loud && (silent(context) || speaking?.first?.id == call.id)) return
        val app = context.applicationContext // the ringing may outlive the screen
        stop(app)
        // The answer comes later, on the main thread, which then waits for this lock.
        speaking = call to TextToSpeech(app) { status -> if (status == TextToSpeech.SUCCESS) speak(app, call) }
        Handler(Looper.getMainLooper()).postDelayed({ if (speaking?.first === call) stop(app) }, Ringer.RING_MS)
    }

    private fun silent(context: Context) =
        context.getSystemService(AudioManager::class.java).ringerMode != AudioManager.RINGER_MODE_NORMAL ||
            context.getSystemService(NotificationManager::class.java).currentInterruptionFilter > NotificationManager.INTERRUPTION_FILTER_ALL

    /** Stops, if it speaks for call [id] (null: for any). */
    @Synchronized
    fun stop(context: Context, id: String? = null) {
        val (call, tts) = speaking ?: return
        if (id != null && call.id != id) return
        speaking = null
        tts.stop()
        tts.shutdown()
        quiet(context, false)
    }

    /** All of it queued at once: the phone's text-to-speech plays it even if Android freezes this process meanwhile. */
    @Synchronized
    private fun speak(app: Context, call: Incoming) {
        val tts = speaking?.takeIf { it.first === call }?.second ?: return // over meanwhile
        val ui = if (app.resources.configuration.locales[0].language == "fa") "fa" else "en"
        val (lang, who) = spokenCaller(call, ui) { tts.isLanguageAvailable(Locale.forLanguageTag(it)) >= TextToSpeech.LANG_AVAILABLE } ?: return
        val locale = Locale.forLanguageTag(lang)
        tts.language = locale
        // A voice on the phone, not one that sends the name to a server.
        if (tts.voice?.isNetworkConnectionRequired != false) {
            tts.voice = tts.voices.orEmpty().firstOrNull {
                it.locale.language == locale.language && !it.isNetworkConnectionRequired && TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED !in it.features
            } ?: return
        }
        val words = app.createConfigurationContext(Configuration(app.resources.configuration).apply { setLocale(locale) })
        val text = words.getString(R.string.says_calling, who)
        tts.setAudioAttributes(attributes(call.loud))
        tts.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(id: String) = lower(app, call, id == SAY)
            override fun onDone(id: String) = lower(app, call, false)
            @Deprecated("Deprecated in Java")
            override fun onError(id: String) = lower(app, call, false)
        })
        repeat(TIMES) {
            tts.playSilentUtterance(if (it == 0) FIRST_MS else GAP_MS, TextToSpeech.QUEUE_ADD, GAP)
            tts.speak(text, TextToSpeech.QUEUE_ADD, null, SAY)
        }
    }

    private fun lower(app: Context, call: Incoming, on: Boolean) {
        Handler(Looper.getMainLooper()).post { synchronized(this) { if (speaking?.first === call) quiet(app, on) } }
    }

    /** The ringtone low under the voice: the app's own itself, the notification's by asking Android
     *  for the sound (refused to an app in the background on Android 15+: the voice speaks over it). */
    private fun quiet(context: Context, on: Boolean) {
        Ringer.lower(on)
        val audio = context.getSystemService(AudioManager::class.java)
        focus?.let(audio::abandonAudioFocusRequest)
        focus = null
        if (!on) return
        focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
            .setAudioAttributes(attributes(speaking?.first?.loud == true)).build().also(audio::requestAudioFocus)
    }

    private fun attributes(loud: Boolean) = AudioAttributes.Builder()
        .setUsage(if (loud) AudioAttributes.USAGE_ALARM else AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build()
}
