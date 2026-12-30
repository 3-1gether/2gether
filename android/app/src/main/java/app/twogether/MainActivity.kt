package app.twogether

import android.Manifest
import android.annotation.SuppressLint
import android.app.AlertDialog
import android.app.LocaleManager
import android.app.NotificationManager
import android.app.PictureInPictureParams
import android.app.UiModeManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Rect
import android.hardware.camera2.CameraManager
import android.media.AudioManager
import android.media.projection.MediaProjectionConfig
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.net.http.SslError
import android.os.Build
import android.os.Bundle
import android.os.LocaleList
import android.os.PowerManager
import android.os.SystemClock
import android.provider.Settings
import android.security.NetworkSecurityPolicy
import android.util.Rational
import android.view.KeyEvent
import android.view.View
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.SslErrorHandler
import android.webkit.WebMessage
import android.webkit.WebMessagePort
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import com.google.android.play.core.appupdate.AppUpdateInfo
import com.google.android.play.core.appupdate.AppUpdateManagerFactory
import com.google.android.play.core.appupdate.AppUpdateOptions
import com.google.android.play.core.install.InstallStateUpdatedListener
import com.google.android.play.core.install.model.AppUpdateType
import com.google.android.play.core.install.model.InstallStatus
import com.google.android.play.core.install.model.UpdateAvailability
import androidx.core.content.ContextCompat
import androidx.core.view.WindowCompat
import androidx.lifecycle.Lifecycle
import java.security.SecureRandom
import java.util.concurrent.ConcurrentHashMap
import kotlin.math.roundToInt
import org.json.JSONArray

/**
 * A thin shell around the server's web UI: it adds what a browser tab lacks on a phone
 * (runtime permissions, staying alive in the background, picture-in-picture, file
 * pickers) and leaves everything else to the web page.
 */
class MainActivity : ComponentActivity() {
    private lateinit var web: WebView
    private lateinit var setup: View
    private lateinit var offline: View

    /** The server being connected to, saved only once its page is there: until then the picker stays on the screen, and shows
     *  what's wrong with the address, to correct it; success starts a fresh history. */
    @Volatile private var connecting: String? = null
        set(server) {
            field = server
            val on = server != null
            web.removeCallbacks(giveUp)
            if (on) {
                web.postDelayed(giveUp, ANSWER_MS)
                findViewById<View>(R.id.error).visibility = View.GONE
            }
            findViewById<View>(R.id.server).isEnabled = !on
            findViewById<Button>(R.id.connect).apply {
                isEnabled = !on
                setText(if (on) R.string.connecting else R.string.connect)
            }
        }
    private val giveUp = Runnable { loadFailed(null, getString(R.string.no_answer)) }
    private var failedUrl: String? = null
    private val prefs by lazy { getSharedPreferences(PREFS, MODE_PRIVATE) }
    /** The server whose pages this shows. */
    private val currentServer get() = connecting ?: prefs.getString(KEY_SERVER, null)
    private val audio by lazy { getSystemService(AudioManager::class.java) }

    /** The main frame's URL, readable from the JavaScript bridge's thread. */
    @Volatile private var pageUrl: String? = null

    /** A call in the calls web app (TwogetherNative.callState); voice calls also use the proximity sensor. */
    private var inCall = false
    private var proximity: PowerManager.WakeLock? = null

    /** Where the call's sound goes; the page shows it (nativeAudio) and chooses. */
    private val routes by lazy {
        AudioRoutes(audio) { state -> web.evaluateJavascript("typeof nativeAudio === 'function' && nativeAudio($state)", null) }
    }

    /** The screen being shared in the call, and the page's end of its message channel. */
    private var screen: ScreenShare? = null
    /** Whether the call goes to picture-in-picture while the screen is shared: the page asks before
     *  each share (off unless chosen, as the window would be in the shared screen too). */
    private var pipWhileSharing = true
    private var screenPort: WebMessagePort? = null
    /** What the others draw on the shared screen. */
    private val pointer by lazy { Pointer(this) }

    private val askScreen =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            val data = result.data
            if (result.resultCode != RESULT_OK || data == null || !inCall || screen != null) return@registerForActivityResult
            // Android 14+ captures only with a foreground service of that type already running.
            MeetingService.startProjection(this) { startScreen(result.resultCode, data) }
        }

    /** Updates come from Google Play: an update it has, until the user is asked (not during a call). */
    private var playUpdate: AppUpdateInfo? = null
    /** Play downloaded the update while the app was in use: restarting installs it. */
    private var playReady = false
    private val playUpdates by lazy { AppUpdateManagerFactory.create(this) }
    private val playUpdateFlow =
        registerForActivityResult(ActivityResultContracts.StartIntentSenderForResult()) {
            if (it.resultCode != RESULT_OK) putOffAt = SystemClock.elapsedRealtime() // "No thanks"
        }
    private val playDownloaded = InstallStateUpdatedListener {
        if (it.installStatus() == InstallStatus.DOWNLOADED) {
            playReady = true
            offerUpdate()
        }
    }
    /** The cameras in use, by any app. Android tells which right after registering, and on every change. */
    private val camerasInUse = ConcurrentHashMap.newKeySet<String>()
    private val cameraWatch = object : CameraManager.AvailabilityCallback() {
        override fun onCameraAvailable(id: String) { camerasInUse.remove(id) }
        override fun onCameraUnavailable(id: String) { camerasInUse.add(id) }
    }
    /** Looks for an update now and then every hour while the app is on screen. */
    private val updateTimer = object : Runnable {
        override fun run() {
            checkForUpdate()
            web.postDelayed(this, UPDATE_CHECK_MS)
        }
    }

    /** The web page's pending camera/microphone request, while Android or [mediaQuestion] asks the user. */
    private var pendingPermission: PermissionRequest? = null
    /** "Allow family.example to use the camera and microphone?", while it's open. */
    private var mediaQuestion: AlertDialog? = null
    /** When the user last answered: after a no the page asks again at once, for the microphone and the camera each. */
    private var mediaAnsweredAt = 0L
    private var pendingFiles: ValueCallback<Array<Uri>>? = null

    private val askPermissions =
        registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { granted ->
            // Not while the app's own question is open: this answers something else (the notifications' question, an earlier request).
            val request = pendingPermission?.takeIf { mediaQuestion == null } ?: return@registerForActivityResult
            // Android's question was the one for this server too: no second one.
            answered(request, granted[Manifest.permission.CAMERA] == true || granted[Manifest.permission.RECORD_AUDIO] == true)
            MeetingService.refresh(this)
        }

    private val pickFiles =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            pendingFiles?.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data))
            pendingFiles = null
        }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)
        playUpdates.registerListener(playDownloaded)
        getSystemService(CameraManager::class.java).registerAvailabilityCallback(cameraWatch, null)
        web = findViewById(R.id.web)
        setup = findViewById(R.id.setup)
        offline = findViewById(R.id.offline)
        findViewById<Button>(R.id.retry).setOnClickListener {
            load(failedUrl ?: (prefs.getString(KEY_SERVER, "") + CALLS))
        }
        findViewById<View>(R.id.change_server).setOnClickListener { showSetup(null) }
        configureWebView()
        findViewById<Button>(R.id.connect).setOnClickListener { connectFromForm() }
        findViewById<View>(R.id.setup_guide).setOnClickListener {
            runCatching { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(SETUP_GUIDE))) }
        }
        findViewById<EditText>(R.id.server).apply {
            setText(prefs.getString(KEY_SERVER, ""))
            setOnEditorActionListener { _, _, _ -> connectFromForm(); true }
        }
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                when {
                    setup.visibility == View.VISIBLE -> finish()
                    offline.visibility == View.VISIBLE -> moveTaskToBack(true)
                    // The page's dialogs first, the top one a press (calls.ts closeTopDialog).
                    else -> web.evaluateJavascript("typeof closeTopDialog === 'function' && closeTopDialog()") {
                        if (it != "true") pageBack()
                    }
                }
            }
        })
        // Once: the server in use before the app asked (1.9.6 and older) had the camera and microphone already, so no question for it.
        if (!prefs.contains(KEY_MEDIA_SERVER)) prefs.edit().putString(KEY_MEDIA_SERVER, prefs.getString(KEY_SERVER, "")).apply()
        val restored = savedInstanceState?.let { web.restoreState(it) }
        // Recreated under an error or setup screen: its blank page ([stopPage]) isn't one to show, so a plain start.
        val blank = restored?.currentItem?.url == BLANK
        if (restored != null && !blank) {
            web.visibility = View.VISIBLE // recreated (e.g. a new language): the same pages
        } else if (blank || !open(intent)) {
            val server = prefs.getString(KEY_SERVER, null)
            if (server?.let(::serverName) == null) showSetup(null) else load(server + CALLS)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && !has(Manifest.permission.POST_NOTIFICATIONS)) {
            askPermissions.launch(arrayOf(Manifest.permission.POST_NOTIFICATIONS))
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (intent.action == ACTION_STOP_SHARING) screen?.stop() else open(intent)
    }

    /** uiMode changes are handled here, not by a restart, so a call survives a theme change: recolour what isn't the page. */
    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        if (!isInPictureInPictureMode) updateSmallWindow() // turned: its shape too
        val night = newConfig.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
        @Suppress("DEPRECATION") // ignored from Android 15 (edge to edge), still used before
        window.statusBarColor = getColor(R.color.bg)
        @Suppress("DEPRECATION")
        window.navigationBarColor = getColor(R.color.bg)
        WindowCompat.getInsetsController(window, window.decorView).apply {
            isAppearanceLightStatusBars = !night
            isAppearanceLightNavigationBars = !night
        }
        // The app's own screens keep the colours they were made with.
        (setup.parent as View).setBackgroundColor(getColor(R.color.bg))
        for ((id, color) in listOf(
            R.id.title to R.color.fg, R.id.setup_hint to R.color.muted, R.id.server to R.color.fg, R.id.error to R.color.danger,
            R.id.setup_guide to R.color.accent, R.id.offline_text to R.color.fg, R.id.change_server to R.color.accent,
            R.id.connect to R.color.on_accent, R.id.retry to R.color.on_accent,
        )) findViewById<TextView>(id).setTextColor(getColor(color))
        findViewById<EditText>(R.id.server).setHintTextColor(getColor(R.color.muted))
        for ((id, shape) in listOf(R.id.server to R.drawable.field, R.id.connect to R.drawable.button, R.id.retry to R.drawable.button)) {
            findViewById<View>(id).background = getDrawable(shape)
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        web.saveState(outState)
    }

    override fun onResume() {
        super.onResume()
        Ringer.restoreAlarmVolume(this)
        showing(if (web.visibility == View.VISIBLE) pageUrl else null)
        updateTimer.run()
    }

    override fun onPause() {
        resumedUrl = null
        web.removeCallbacks(updateTimer)
        super.onPause()
    }

    override fun onStop() {
        Ringer.leave(this)
        super.onStop()
    }

    override fun onDestroy() {
        if (inCall) callActive = false // this activity's call dies with it; another's (a newer activity's) isn't its to clear
        denyPending()
        screen?.stop()
        routes.stop()
        MeetingService.stop(this)
        releaseProximity()
        playUpdates.unregisterListener(playDownloaded)
        getSystemService(CameraManager::class.java).unregisterAvailabilityCallback(cameraWatch)
        web.removeCallbacks(giveUp)
        web.destroy()
        super.onDestroy()
    }

    /** A twogether:// link, or a call accepted from the notification (an https link); false if there
     *  was none or it was refused (onCreate then starts as usual). */
    private fun open(intent: Intent?): Boolean {
        // Only the app's own (notifications): this activity is exported, so any app could send one.
        val own = intent?.getStringExtra(EXTRA_SECRET) == intentSecret(this)
        if (own) {
            intent?.getStringExtra(Ringer.EXTRA_ID)?.let { Ringer.finish(this, it) } // accepted from the notification
            intent?.getStringExtra(Missed.EXTRA_ID)?.let { Missed.cancel(this, it) } // called back or opened from it
        }
        // The link's text, which is what the WebView reads: another app's Uri, built in parts, can say otherwise.
        val link = intent?.data?.toString() ?: return false
        val url = when (link.substringBefore(':')) {
            // Any web page can open these: never during a call (a new page ends it), and never to call or answer.
            "twogether" -> {
                if (inCall) return true
                linkUrl(link) ?: return false
            }
            "http", "https" -> if (own) link else return false
            else -> return false
        }
        val server = linkServer(url) ?: return false // "family.example:443@evil.example" is evil.example
        val saved = currentServer
        if (sameOrigin(server, saved)) {
            load(url)
            return true
        }
        val name = serverName(server) ?: return false
        val connect = {
            findViewById<EditText>(R.id.server).setText(server) // the picker shows the server in use
            connect(server, url)
        }
        // A new app has no server to keep: the first link, someone's invitation, just works.
        if (saved == null) {
            connect()
            return true
        }
        // Any web page can open a twogether:// link: only the user may point the app at another server.
        AlertDialog.Builder(this)
            .setTitle(getString(R.string.switch_server_title, name))
            .setMessage(R.string.switch_server)
            .setPositiveButton(R.string.connect) { _, _ -> connect() }
            .setNegativeButton(android.R.string.cancel) { _, _ ->
                if (web.url == null) load(saved + CALLS) // nothing open yet: what a plain start would show
            }
            .setCancelable(false)
            .show()
        return true
    }

    private fun connectFromForm() {
        val field = findViewById<EditText>(R.id.server)
        if (field.text.isBlank()) return
        val url = typedUrl(field.text.toString())
        val server = url?.let(::linkServer) ?: return showSetup(getString(R.string.bad_address))
        connect(server, url)
    }

    private fun connect(server: String, url: String) {
        connecting = server
        prefs.edit().remove(KEY_SERVER).apply() // maybe mistyped: left before it answers, the next start asks again
        load(url)
    }

    /** Back when no dialog of the page is open: never out of a call (only its red button hangs up);
     *  otherwise through the page history, and from its first page out of the app, as other apps do.
     *  The server picker only comes with signing out (TwogetherNative.signedOut). */
    private fun pageBack() {
        if (inCall) return
        if (web.canGoBack()) web.goBack() else moveTaskToBack(true)
    }

    private fun load(url: String) {
        // Release builds are https only (network_security_config.xml): say so, not the WebView's error code.
        if (URLUtil.isHttpUrl(url) && !NetworkSecurityPolicy.getInstance().isCleartextTrafficPermitted) {
            return loadFailed(url, getString(R.string.https_only), unusable = true)
        }
        setup.visibility = if (connecting != null) View.VISIBLE else View.GONE
        offline.visibility = View.GONE
        web.visibility = if (connecting != null) View.INVISIBLE else View.VISIBLE
        web.loadUrl(url)
    }

    /** The page at [url] (null: retry opens the calls page) couldn't be loaded: the picker while connecting from it, else a retry screen;
     *  for an [unusable] server (an invalid certificate, plain http), whose retry can't help, the picker too. */
    private fun loadFailed(url: String?, message: String, unusable: Boolean = false) {
        if (connecting != null) return showSetup(message)
        failedUrl = url
        stopPage()
        web.visibility = View.GONE
        offline.visibility = View.VISIBLE
        findViewById<TextView>(R.id.offline_text).text = message
        findViewById<View>(R.id.change_server).visibility = if (unusable) View.VISIBLE else View.GONE
    }

    private fun showSetup(error: String?) {
        connecting = null
        stopPage()
        web.visibility = View.GONE
        offline.visibility = View.GONE
        setup.visibility = View.VISIBLE
        findViewById<TextView>(R.id.error).apply {
            text = error ?: ""
            visibility = if (error == null) View.GONE else View.VISIBLE
        }
    }

    /** An error or setup screen covers the page: it ends, as a call in it would go on unseen, with the
     *  microphone, the camera and a shared screen. */
    private fun stopPage() {
        if (inCall) setInCall(false, true) // as the page's callState('idle')
        denyPending()
        web.loadUrl(BLANK)
    }

    /** A call keeps the screen on and stays alive in the background. */
    private fun onPageChanged(url: String?) {
        pageUrl = url
        // On the calls page the keys set how loud calls ring; elsewhere, Android's default (media).
        val server = currentServer
        volumeControlStream = if (server != null && isCallsPage(url, server)) AudioManager.STREAM_RING else AudioManager.USE_DEFAULT_STREAM_TYPE
        if (lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) showing(url)
        if (inCall) {
            window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            MeetingService.start(this)
        } else {
            window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            MeetingService.stop(this)
            // The call is over: close the small window, as phone apps do.
            if (isInPictureInPictureMode) moveTaskToBack(false)
        }
    }

    /** The resumed activity shows [url]. */
    private fun showing(url: String?) {
        resumedUrl = url
        // The calls page rings by itself (the server re-sends ringing calls when it connects),
        // and the server doesn't tell this device's push token when the page answers.
        val server = Push.account(this)?.server ?: return
        if (!isCallsPage(url, server)) return
        Ringer.stopAll(this)
        web.evaluateJavascript("typeof appShown === 'function' && appShown()", null) // the page rings now
    }

    /**
     * During a call the volume keys set the volume the call is heard at, the call's or the media's
     * ([heardAsCall]): Android alone would always take the call volume in call mode. While it rings
     * louder, a key stops that ring. Otherwise [volumeControlStream] decides.
     */
    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        val direction = when (keyCode) {
            KeyEvent.KEYCODE_VOLUME_UP -> AudioManager.ADJUST_RAISE
            KeyEvent.KEYCODE_VOLUME_DOWN -> AudioManager.ADJUST_LOWER
            else -> return super.onKeyDown(keyCode, event)
        }
        if (Ringer.silenceLoud(this)) return true
        if (!inCall) return super.onKeyDown(keyCode, event)
        if (heardAsCall(audio.activePlaybackConfigurations.map { it.audioAttributes.usage }, audio.mode == AudioManager.MODE_IN_COMMUNICATION)) {
            // "Suggested": Android 13 and older then take a Bluetooth headset's own call volume when one is in use.
            audio.adjustSuggestedStreamVolume(direction, AudioManager.STREAM_VOICE_CALL, AudioManager.FLAG_SHOW_UI)
        } else {
            audio.adjustStreamVolume(AudioManager.STREAM_MUSIC, direction, AudioManager.FLAG_SHOW_UI)
        }
        return true
    }

    override fun onKeyUp(keyCode: Int, event: KeyEvent): Boolean =
        (inCall && (keyCode == KeyEvent.KEYCODE_VOLUME_UP || keyCode == KeyEvent.KEYCODE_VOLUME_DOWN)) ||
            super.onKeyUp(keyCode, event)

    private fun setInCall(active: Boolean, video: Boolean) {
        inCall = active
        callActive = active
        updateSmallWindow()
        if (active) {
            routes.start(video)
        } else {
            routes.stop()
            screen?.stop()
        }
        releaseProximity()
        val power = getSystemService(PowerManager::class.java)
        if (active && !video && power.isWakeLockLevelSupported(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK)) {
            proximity = power.newWakeLock(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK, "twogether:proximity")
                .apply { acquire(CALL_MAX_MS) }
        }
        onPageChanged(web.url)
        if (!active) offerUpdate()
    }

    /** Android's question: for the [whole] screen only (Android 14+ would otherwise offer "a single app" first), or with every choice. */
    private fun screenCaptureIntent(whole: Boolean): Intent {
        val projections = getSystemService(MediaProjectionManager::class.java)
        return if (whole && Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            projections.createScreenCaptureIntent(MediaProjectionConfig.createConfigForDefaultDisplay())
        } else {
            projections.createScreenCaptureIntent()
        }
    }

    /** Shares the screen once the user allowed it and the foreground service claims it. */
    private fun startScreen(code: Int, data: Intent) {
        if (!inCall || screen != null) return MeetingService.stopProjection(this)
        val projection = runCatching { getSystemService(MediaProjectionManager::class.java).getMediaProjection(code, data) }.getOrNull()
            ?: return MeetingService.stopProjection(this)
        val origin = Uri.parse(pageUrl ?: return MeetingService.stopProjection(this)).let { "${it.scheme}://${it.encodedAuthority}" }
        val ports = web.createWebMessageChannel()
        val port = ports[0]
        screen = runCatching {
            ScreenShare(
                this, projection,
                send = { frame -> runOnUiThread { if (screenPort === port) port.postMessage(WebMessage(frame)) } },
                ended = { runOnUiThread { screenEnded(port) } },
            )
        }.getOrNull() ?: return MeetingService.stopProjection(this)
        screenPort = port
        updateSmallWindow()
        web.postWebMessage(WebMessage("twogether-screen", arrayOf(ports[1])), Uri.parse(origin))
    }

    private fun screenEnded(port: WebMessagePort) {
        if (screenPort !== port) return
        runCatching {
            port.postMessage(WebMessage("end"))
            port.close()
        }
        screenPort = null
        screen = null
        updateSmallWindow()
        pointer.stop()
        MeetingService.stopProjection(this)
    }

    /** Whether Google Play has a newer version: when the app comes to the front and hourly while
     *  it's on screen, at most once an hour (it may stay open for days). Play's own dialog suggests
     *  it, then it downloads while the app is used. "No thanks", or "Later" for the restart, waits a
     *  day. (A build not installed from Play, as from Android Studio, gets no update.) */
    private fun checkForUpdate() {
        val now = SystemClock.elapsedRealtime()
        if (lastUpdateCheck != 0L && now - lastUpdateCheck < UPDATE_CHECK_MS) return
        lastUpdateCheck = now
        playUpdates.appUpdateInfo.addOnSuccessListener { info ->
            if (putOffAt != 0L && SystemClock.elapsedRealtime() - putOffAt < PUT_OFF_MS) return@addOnSuccessListener
            if (info.installStatus() == InstallStatus.DOWNLOADED) {
                playReady = true
            } else if (info.updateAvailability() == UpdateAvailability.UPDATE_AVAILABLE &&
                info.isUpdateTypeAllowed(AppUpdateType.FLEXIBLE)
            ) {
                playUpdate = info
            }
            offerUpdate()
        }
    }

    private fun offerUpdate() {
        if (inCall || isFinishing) return // once the call is over
        playUpdate?.let {
            playUpdate = null
            playUpdates.startUpdateFlowForResult(it, playUpdateFlow, AppUpdateOptions.newBuilder(AppUpdateType.FLEXIBLE).build())
        }
        if (!playReady) return
        playReady = false
        AlertDialog.Builder(this)
            .setTitle(R.string.update_title)
            .setMessage(R.string.update_ready)
            .setPositiveButton(R.string.update_now) { _, _ -> playUpdates.completeUpdate() }
            .setNegativeButton(R.string.update_later) { _, _ -> putOffAt = SystemClock.elapsedRealtime() }
            .show()
    }

    private fun releaseProximity() {
        // Leaves the screen off until the phone is away from the ear.
        proximity?.takeIf { it.isHeld }?.release(PowerManager.RELEASE_FLAG_WAIT_FOR_NO_PROXIMITY)
        proximity = null
    }

    private fun wantsSmallWindow() = inCall && (screen == null || pipWhileSharing)

    /** Before Android 12; since then the phone opens the small window by itself ([updateSmallWindow]). */
    override fun onUserLeaveHint() {
        super.onUserLeaveHint()
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S && wantsSmallWindow()) enterPictureInPictureMode(pipParams().build())
    }

    /** Tells Android in advance whether leaving the app opens the small window: asked only then, a slow phone
     *  doesn't answer within Android's half second, and the call disappears. */
    private fun updateSmallWindow() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return
        val params = pipParams().setAutoEnterEnabled(wantsSmallWindow()).build()
        // Throws on a phone without small windows, and once this screen is gone: the page's last word comes after she closed it.
        runCatching { setPictureInPictureParams(params) }
    }

    /** The small window in this phone's shape, as it's held: upright on a phone held upright. */
    private fun pipParams(): PictureInPictureParams.Builder {
        val (w, h) = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) windowManager.maximumWindowMetrics.bounds.let { it.width() to it.height() }
            else resources.displayMetrics.let { it.widthPixels to it.heightPixels }
        // Android takes 2.39:1 to 1:2.39 and crashes the app beyond (PictureInPictureParams.Builder).
        val ratio = (w.toFloat() / h).coerceIn(0.42f, 2.39f)
        return PictureInPictureParams.Builder().setAspectRatio(Rational((ratio * 1000).roundToInt(), 1000))
            .setSourceRectHint(Rect(0, 0, w, h)) // the whole screen shrinks into it: else Android shows a card with the app's icon first
    }

    override fun onPictureInPictureModeChanged(isInPictureInPictureMode: Boolean, newConfig: Configuration) {
        super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig)
        // Lets the page hide its toolbars in the small window.
        web.evaluateJavascript(
            "document.documentElement.classList.toggle('pip', $isInPictureInPictureMode)", null
        )
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configureWebView() {
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
        }
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false)
        web.addJavascriptInterface(CallsBridge(), "TwogetherNative")

        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val target = request.url
                val home = Uri.parse(currentServer ?: "")
                if (target.scheme in listOf("http", "https") && target.authority == home.authority) return false
                // Links to other sites open in the browser.
                runCatching { startActivity(Intent(Intent.ACTION_VIEW, target)) }
                return true
            }

            override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
                pageUrl = url
                if (inCall) setInCall(false, true) // a new document: the call's page is gone
                if (sameOrigin(url, connecting)) { // it answers: longer for a slow line
                    web.removeCallbacks(giveUp)
                    web.postDelayed(giveUp, PAGE_MS)
                }
            }

            override fun onPageFinished(view: WebView, url: String?) {
                if (url != null && url.startsWith("http")) {
                    val pages = view.copyBackForwardList()
                    // Back never returns to the previous server's pages, nor to the blank one an error screen left ([stopPage]).
                    val afterBlank = pages.currentIndex > 0 && pages.getItemAtIndex(pages.currentIndex - 1).url == BLANK
                    if (afterBlank) view.clearHistory()
                    if (sameOrigin(url, connecting)) {
                        // Other websites have a page for this address too, some for any: a function that every version of the calls page has tells (calls.ts).
                        view.evaluateJavascript("typeof signedIn === 'function'") { connected(it == "true") }
                    }
                }
                onPageChanged(url)
            }

            private fun connected(twogether: Boolean) {
                val server = connecting ?: return
                if (!twogether) return showSetup(getString(R.string.not_twogether))
                prefs.edit().putString(KEY_SERVER, server).apply()
                connecting = null
                web.clearHistory()
                // Of a pasted invite, only the server stays in the field: its code works once.
                findViewById<EditText>(R.id.server).setText(server)
                setup.visibility = View.GONE
                web.visibility = View.VISIBLE
            }

            override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
                if (!request.isForMainFrame) return
                if (response.statusCode == 404 && request.url.path == "/$CALLS") showSetup(getString(R.string.not_twogether))
                else if (connecting != null) showSetup(getString(R.string.cannot_reach, "HTTP ${response.statusCode}"))
            }

            override fun doUpdateVisitedHistory(view: WebView, url: String?, isReload: Boolean) = onPageChanged(url)

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: android.webkit.WebResourceError) {
                if (request.isForMainFrame) {
                    loadFailed(request.url.toString(), getString(R.string.cannot_reach, error.description))
                }
            }

            // Never an exception for an invalid certificate: one tap on a fake Wi-Fi would hand it the calls.
            override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) {
                handler.cancel()
                // No address to retry: this comes for a picture or a request of the page too, and Android doesn't say which.
                loadFailed(null, getString(R.string.certificate_rejected), unusable = true)
            }
        }

        web.webChromeClient = object : WebChromeClient() {
            // A blank one: the default is a grey play button over each video until it starts.
            override fun getDefaultVideoPoster(): Bitmap = Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888)

            override fun onPermissionRequest(request: PermissionRequest) {
                // Only the server's pages, not a frame of another site in them.
                if (!sameOrigin(request.origin.toString(), currentServer)) return request.deny()
                runOnUiThread { askFor(request) }
            }

            override fun onShowFileChooser(
                view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams,
            ): Boolean {
                pendingFiles?.onReceiveValue(null)
                pendingFiles = callback
                return runCatching { pickFiles.launch(params.createIntent()) }.isSuccess.also {
                    if (!it) pendingFiles = null
                }
            }
        }
    }

    /** The page wants the camera and/or microphone: ask Android first if needed, and the user once for each server. */
    private fun askFor(request: PermissionRequest) {
        val wanted = request.resources.mapNotNull(::permissionFor)
        if (wanted.isEmpty()) return request.deny() // neither the camera nor the microphone: nothing to give, so nothing to ask
        val needed = wanted.filter { !has(it) }
        val origin = request.origin.toString()
        if (needed.isEmpty() && sameOrigin(origin, prefs.getString(KEY_MEDIA_SERVER, null))) return grantWhatWeHave(request)
        if (SystemClock.elapsedRealtime() - mediaAnsweredAt < SAME_ANSWER_MS) return request.deny()
        denyPending()
        pendingPermission = request
        // Android's own question is the one for this server too: no second one.
        if (needed.isNotEmpty()) return askPermissions.launch(needed.toTypedArray())
        val name = serverName(origin)
        if (name == null || isFinishing) return answered(request, false) // no name to ask about, or no screen to ask on
        // Android's permissions were given for another server: a link can point the app at a stranger's.
        mediaQuestion = AlertDialog.Builder(this)
            .setMessage(getString(R.string.allow_media, name))
            .setPositiveButton(R.string.allow) { _, _ -> answered(request, true) }
            .setNegativeButton(R.string.dont_allow) { _, _ -> answered(request, false) }
            .setCancelable(false)
            .show()
    }

    /** The user's answer to the pending [request]: [allow] makes its server the one allowed, and no other server gets anything. */
    private fun answered(request: PermissionRequest, allow: Boolean) {
        if (pendingPermission !== request) return // denied meanwhile: another request came
        pendingPermission = null
        mediaQuestion = null
        mediaAnsweredAt = SystemClock.elapsedRealtime()
        val origin = request.origin.toString()
        if (allow) prefs.edit().putString(KEY_MEDIA_SERVER, origin).apply()
        if (sameOrigin(origin, prefs.getString(KEY_MEDIA_SERVER, null))) grantWhatWeHave(request) else request.deny()
    }

    /** Denies the request still waiting for an answer, so the page isn't left waiting: another came, or the activity is going. */
    private fun denyPending() {
        mediaQuestion?.dismiss()
        mediaQuestion = null
        pendingPermission?.deny()
        pendingPermission = null
    }

    private fun grantWhatWeHave(request: PermissionRequest) {
        val ok = request.resources.filter { r -> permissionFor(r)?.let(::has) == true }
        if (ok.isEmpty()) request.deny() else request.grant(ok.toTypedArray())
    }

    /** Android's permission for what the page asks of the WebView, or null. */
    private fun permissionFor(resource: String) = when (resource) {
        PermissionRequest.RESOURCE_VIDEO_CAPTURE -> Manifest.permission.CAMERA
        PermissionRequest.RESOURCE_AUDIO_CAPTURE -> Manifest.permission.RECORD_AUDIO
        else -> null
    }

    private fun has(permission: String) =
        ContextCompat.checkSelfPermission(this, permission) == PackageManager.PERMISSION_GRANTED

    /** The page shown is the configured server's (and so is [server], if given): only its pages may
     *  use the JavaScript bridges. Never on the main thread: it may wait for that. */
    private fun fromServer(server: String? = null): Boolean {
        // A page runs at once, but the main thread, busy on a slow phone, tells [pageUrl] later. With none open before, the one
        // asking is the one being opened: without this wait, a phone signed in just then wouldn't ring.
        val until = SystemClock.elapsedRealtime() + 10_000
        while ((pageUrl == null || pageUrl == BLANK) && SystemClock.elapsedRealtime() < until) SystemClock.sleep(50)
        val home = currentServer
        return sameOrigin(pageUrl, home) && (server == null || sameOrigin(server, home))
    }

    /**
     * window.TwogetherNative for the calls web app (docs/calls-api.md, Android bridge). Only pages of
     * the configured server may use it.
     */
    private inner class CallsBridge {
        /** "1.9.1 (11)": Settings shows it at the bottom. */
        @JavascriptInterface
        fun appVersion(): String = Push.appVersion(this@MainActivity)

        @JavascriptInterface
        fun registerPush(server: String, session: String) {
            if (!fromServer(server)) return
            Push.register(this@MainActivity, server, session) { runOnUiThread { askFullScreenCalls() } }
        }

        /** Returns once the server has dropped this device's token (or couldn't be reached). */
        @JavascriptInterface
        fun unregisterPush() {
            // Only the page of the server the phone rings for: another server's (signing out a dead session of its own, say) mustn't end that.
            if (fromServer(Push.account(this@MainActivity)?.server)) Push.unregister(this@MainActivity)
        }

        @JavascriptInterface
        fun callState(state: String) = callState(state, true)

        /** The user signed out: the server picker, to stay or connect elsewhere. */
        @JavascriptInterface
        fun signedOut() {
            if (fromServer()) runOnUiThread { showSetup(null) }
        }

        @JavascriptInterface
        fun callState(state: String, video: Boolean) {
            if (fromServer()) runOnUiThread { setInCall(state == "incall", video) }
        }

        /** Rings for a call the page shows (Ringer.ringHere); what the caller is told, as JSON. */
        @JavascriptInterface
        fun ring(id: String): String = if (fromServer()) Ringer.ringHere(this@MainActivity, id, false).orEmpty() else ""

        /** Says who calls, for the call [ring] rings for, if that's switched on: [name] as they chose it, or "", [from] their username. */
        @JavascriptInterface
        fun sayCaller(id: String, name: String, from: String) {
            if (fromServer()) Ringer.sayHere(this@MainActivity, Incoming(id, from, false, "", name.trim()))
        }

        /** Settings, Say who is calling ([CallerVoice]). */
        @JavascriptInterface
        fun saysCaller() = CallerVoice.on(this@MainActivity)

        @JavascriptInterface
        fun setSayCaller(on: Boolean) {
            if (fromServer()) CallerVoice.set(this@MainActivity, on)
        }

        /** Settings, Blink while it rings ([CallerFlash]): "on", "off", or "" on a phone without a light. */
        @JavascriptInterface
        fun ringFlash(): String = when {
            CallerFlash.light(this@MainActivity) == null -> ""
            CallerFlash.on(this@MainActivity) -> "on"
            else -> "off"
        }

        @JavascriptInterface
        fun setRingFlash(on: Boolean) {
            if (fromServer()) CallerFlash.set(this@MainActivity, on)
        }

        /** Settings, Your night, in hours of this phone's clock: the light doesn't blink then. */
        @JavascriptInterface
        fun setNight(from: Int, to: Int) {
            if (fromServer()) CallerFlash.setNight(this@MainActivity, from, to)
        }

        @JavascriptInterface
        fun stopRinging() {
            if (fromServer()) Ringer.stopHere(this@MainActivity)
        }

        /** The page shows incoming call [id] no more (answered or declined in it, or over): it rings
         *  no more here, nor for a Ring louder push that comes late (Ringer.finish). */
        @JavascriptInterface
        fun incomingOver(id: String) {
            if (fromServer()) Ringer.finish(this@MainActivity, id)
        }

        /** The call's audio routes, answered with the page's nativeAudio(). */
        @JavascriptInterface
        fun audioRoutes() {
            if (fromServer()) runOnUiThread { if (inCall) routes.request() }
        }

        @JavascriptInterface
        fun setAudioRoute(id: String) {
            if (fromServer()) runOnUiThread { if (inCall) routes.set(id) }
        }

        /** Asks Android (each time) for the whole screen, then sends it to the page over a message port ('twogether-screen'):
         *  someone asked to see it, to follow along from app to app. */
        @JavascriptInterface
        fun startScreenShare() = askForScreen(whole = true)

        /** As [startScreenShare], with Android's every choice (a single app too): sharing on one's own. */
        @JavascriptInterface
        fun startScreenShareWithChoice() = askForScreen(whole = false)

        private fun askForScreen(whole: Boolean) {
            if (fromServer()) runOnUiThread {
                if (inCall && screen == null) askScreen.launch(screenCaptureIntent(whole))
            }
        }

        /** Before a share: whether the others stay in a small window meanwhile ([pipWhileSharing]). */
        @JavascriptInterface
        fun setSharingPip(on: Boolean) {
            if (fromServer()) runOnUiThread {
                pipWhileSharing = on
                updateSmallWindow()
            }
        }

        @JavascriptInterface
        fun stopScreenShare() {
            if (fromServer()) runOnUiThread { screen?.stop() }
        }

        /** Whether the app is on screen: while it isn't, the phone rings for calls, not the page. */
        @JavascriptInterface
        fun onScreen() = resumedUrl != null

        /** Whether no app uses a camera: the page may open its own again from the small window, too. */
        @JavascriptInterface
        fun cameraFree() = fromServer() && camerasInUse.isEmpty()

        /** Whether the others' drawing can show over every app ("Display over other apps"). */
        @JavascriptInterface
        fun canDrawOnScreen() = fromServer() && pointer.allowed()

        /** Android's "Display over other apps" switch for this app. */
        @JavascriptInterface
        fun allowDrawOnScreen() {
            if (fromServer()) runOnUiThread {
                runCatching { startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:$packageName"))) }
            }
        }

        /** Someone drew on the shared screen: [points] a JSON array of x, y fractions of the screen;
         *  false if it can't show (no permission). */
        @JavascriptInterface
        fun drawOnScreen(points: String, start: Boolean): Boolean {
            if (!fromServer() || !pointer.allowed()) return false
            val xy = runCatching { JSONArray(points) }.getOrNull() ?: return true
            val n = minOf(xy.length(), MAX_POINTS) and 1.inv()
            val array = FloatArray(n) { xy.optDouble(it, 0.0).toFloat() }
            runOnUiThread { if (screen != null) pointer.draw(array, start) }
            return true
        }

        /** Simple mode (the calls settings): one large Answer button over the lock screen too. */
        @JavascriptInterface
        fun setSimple(on: Boolean) {
            if (fromServer()) IncomingCallActivity.setSimple(this@MainActivity, on)
        }

        /** The language chosen in the calls settings ("en", "fa" or "system") for the app's own screens. */
        @JavascriptInterface
        fun setLanguage(lang: String) {
            // shortcut: Android 10-12 have no per-app language, so there the app's own screens follow the device; the web pages still follow the choice.
            if (!fromServer() || Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
            val locales = if (lang == "en" || lang == "fa") LocaleList.forLanguageTags(lang) else LocaleList.getEmptyLocaleList()
            runOnUiThread { getSystemService(LocaleManager::class.java).applicationLocales = locales }
        }

        /** The theme chosen in the calls settings ("light", "dark" or "system") for the app's own screens. */
        @JavascriptInterface
        fun setTheme(theme: String) {
            // shortcut: Android 10-11 have no per-app night mode, so there the app's own screens follow the system; the web pages still follow the choice.
            if (!fromServer() || Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return
            val mode = when (theme) {
                "light" -> UiModeManager.MODE_NIGHT_NO
                "dark" -> UiModeManager.MODE_NIGHT_YES
                else -> UiModeManager.MODE_NIGHT_AUTO
            }
            getSystemService(UiModeManager::class.java).setApplicationNightMode(mode)
        }
    }

    /** Once per start of the app: without it (Android 14+, not granted to apps from outside the
     *  Play Store), calls don't show on the lock screen. */
    private var askedFullScreen = false

    /** Asks for full-screen calls over the lock screen until they're allowed. */
    private fun askFullScreenCalls() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE || !Push.available(this)) return
        if (getSystemService(NotificationManager::class.java).canUseFullScreenIntent()) return
        if (askedFullScreen) return
        askedFullScreen = true
        AlertDialog.Builder(this)
            .setMessage(R.string.full_screen_calls)
            .setPositiveButton(R.string.open_settings) { _, _ ->
                runCatching {
                    startActivity(Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, Uri.parse("package:$packageName")))
                }
            }
            .setNegativeButton(R.string.not_now, null)
            .show()
    }

    companion object {
        const val PREFS = "twogether"
        /** Of the coordinates in one drawn batch: the page sends at most 800. */
        private const val MAX_POINTS = 800
        /** "Stop sharing" on the call's notification. */
        const val ACTION_STOP_SHARING = "app.twogether.STOP_SHARING"
        /** On the app's own intents that open a page ([intentSecret]). */
        const val EXTRA_SECRET = "secret"
        private const val KEY_SECRET = "intent-secret"
        private const val KEY_SERVER = "server"
        /** The one server the user let use the camera and microphone ("": none yet). */
        private const val KEY_MEDIA_SERVER = "media-server"
        private const val SAME_ANSWER_MS = 2_000L
        /** How long a server may take to answer while connecting, and then to bring its page. */
        private const val ANSWER_MS = 20_000L
        private const val PAGE_MS = 60_000L
        private const val CALLS = "calls/"
        /** What the WebView holds while an error or setup screen is up ([stopPage]). */
        private const val BLANK = "about:blank"
        /** For whoever has the app but no server yet. */
        private const val SETUP_GUIDE = "https://github.com/3-1gether/2gether/blob/main/docs/server-setup.md"
        private const val CALL_MAX_MS = 12 * 60 * 60 * 1000L // a call's token lifetime

        private const val UPDATE_CHECK_MS = 60 * 60 * 1000L
        private const val PUT_OFF_MS = 24 * 60 * 60 * 1000L
        /** For the whole process, not this activity (recreated on rotation): the last update check,
         *  and when an update was put off. */
        private var lastUpdateCheck = 0L
        private var putOffAt = 0L

        /** The page shown while this activity is resumed, so the messaging service knows the page rings. */
        @Volatile var resumedUrl: String? = null

        /** In a call: someone else calling is the calls page's call waiting, not a ringing notification. */
        @Volatile var callActive = false

        /** Random, made once per install: the notifications' intents carry it, as other apps can't
         *  read a PendingIntent's extras, so only they may open a call (#accept=, #call=). */
        @Synchronized
        fun intentSecret(context: Context): String {
            val prefs = prefs(context)
            prefs.getString(KEY_SECRET, null)?.let { return it }
            val secret = ByteArray(32).also { SecureRandom().nextBytes(it) }.joinToString("") { "%02x".format(it) }
            prefs.edit().putString(KEY_SECRET, secret).apply()
            return secret
        }
    }
}
