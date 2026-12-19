package app.twogether

import android.Manifest
import android.annotation.SuppressLint
import android.app.AlertDialog
import android.app.DownloadManager
import android.app.LocaleManager
import android.app.NotificationManager
import android.app.PictureInPictureParams
import android.app.UiModeManager
import android.content.ContentValues
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Bitmap
import android.media.AudioManager
import android.media.projection.MediaProjectionConfig
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.net.http.SslError
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.LocaleList
import android.os.PowerManager
import android.os.SystemClock
import android.provider.MediaStore
import android.provider.Settings
import android.util.Base64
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
import android.widget.Toast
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
import java.io.File
import java.net.URI
import kotlin.concurrent.thread
import kotlin.math.roundToInt
import org.json.JSONArray

/**
 * A thin shell around the server's web UI: it adds what a browser tab lacks on a phone
 * (runtime permissions, staying alive in the background, picture-in-picture, file
 * transfer, self-signed certificates) and leaves everything else to the web page.
 */
class MainActivity : ComponentActivity() {
    private lateinit var web: WebView
    private lateinit var setup: View
    private lateinit var offline: View

    /** Connecting from the server picker: a failure shows it again, success starts a fresh history. */
    private var fromPicker = false
    private var failedUrl: String? = null
    private val prefs by lazy { getSharedPreferences(PREFS, MODE_PRIVATE) }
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
    @Volatile private var pipWhileSharing = true
    /** The video the small window shows, in pixels ([CallsBridge.setPipShape]); 0×0 for none. */
    private var pipVideo = 0 to 0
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

    /** A newer APK offered by the server, until the user is asked (not during a call). */
    private var update: Updater.Offer? = null
    /** The Play build's updates come from Google Play: an update it has, until the user is asked. */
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
    /** Looks for an update now and then every hour while the app is on screen. */
    private val updateTimer = object : Runnable {
        override fun run() {
            checkForUpdate()
            web.postDelayed(this, UPDATE_CHECK_MS)
        }
    }

    /** The web page's pending camera/microphone request, while Android asks the user. */
    private var pendingPermission: PermissionRequest? = null
    private var pendingFiles: ValueCallback<Array<Uri>>? = null

    private val askPermissions =
        registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { _ ->
            val request = pendingPermission ?: return@registerForActivityResult
            pendingPermission = null
            grantWhatWeHave(request)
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
        if (!BuildConfig.SELF_UPDATE) playUpdates.registerListener(playDownloaded)
        web = findViewById(R.id.web)
        setup = findViewById(R.id.setup)
        offline = findViewById(R.id.offline)
        findViewById<Button>(R.id.retry).setOnClickListener {
            load(failedUrl ?: (prefs.getString(KEY_SERVER, "") + CALLS))
        }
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
                    // The page's dialogs first, the top one a press (calls.js closeTopDialog).
                    else -> web.evaluateJavascript("typeof closeTopDialog === 'function' && closeTopDialog()") {
                        if (it != "true") pageBack()
                    }
                }
            }
        })
        if (savedInstanceState != null && web.restoreState(savedInstanceState) != null) {
            web.visibility = View.VISIBLE // recreated (e.g. a new language): the same pages
        } else if (!open(intent)) {
            val server = prefs.getString(KEY_SERVER, null)
            if (server == null) showSetup(null) else load(server + CALLS)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            askPermissions.launch(arrayOf(Manifest.permission.POST_NOTIFICATIONS))
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (intent.action == ACTION_STOP_SHARING) screen?.stop() else open(intent)
    }

    /** uiMode changes are handled here, not by a restart, so a call survives a theme change: recolour the system bars. */
    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        val night = newConfig.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
        @Suppress("DEPRECATION") // ignored from Android 15 (edge to edge), still used before
        window.statusBarColor = getColor(R.color.bg)
        @Suppress("DEPRECATION")
        window.navigationBarColor = getColor(R.color.bg)
        WindowCompat.getInsetsController(window, window.decorView).apply {
            isAppearanceLightStatusBars = !night
            isAppearanceLightNavigationBars = !night
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        web.saveState(outState)
    }

    override fun onResume() {
        super.onResume()
        showing(if (web.visibility == View.VISIBLE) pageUrl else null)
        web.removeCallbacks(updateTimer)
        updateTimer.run()
    }

    override fun onPause() {
        resumedUrl = null
        web.removeCallbacks(updateTimer)
        super.onPause()
    }

    override fun onDestroy() {
        screen?.stop()
        routes.stop()
        MeetingService.stop(this)
        releaseProximity()
        if (!BuildConfig.SELF_UPDATE) playUpdates.unregisterListener(playDownloaded)
        web.destroy()
        super.onDestroy()
    }

    /** A twogether:// link, or a call accepted from the notification (an https link); true if it was one. */
    private fun open(intent: Intent?): Boolean {
        intent?.getStringExtra(Ringer.EXTRA_ID)?.let { Ringer.stop(this, it) } // accepted from the notification
        intent?.getStringExtra(Missed.EXTRA_ID)?.let { Missed.cancel(this, it) } // called back or opened from it
        val data = intent?.data ?: return false
        val uri = when (data.scheme) {
            "twogether" -> data.buildUpon().scheme("https").build()
            "http", "https" -> data
            else -> return false
        }
        val server = "${uri.scheme}://${uri.encodedAuthority}/"
        if (sameOrigin(server, prefs.getString(KEY_SERVER, null))) {
            load(uri.toString())
            return true
        }
        // Any web page can open a twogether:// link: only the user may point the app at another server.
        AlertDialog.Builder(this)
            .setTitle(getString(R.string.switch_server_title, uri.encodedAuthority))
            .setMessage(R.string.switch_server)
            .setPositiveButton(R.string.connect) { _, _ ->
                prefs.edit().putString(KEY_SERVER, server).apply()
                load(uri.toString())
            }
            .setNegativeButton(android.R.string.cancel) { _, _ ->
                if (web.url == null) { // nothing open yet: what a plain start would show
                    val saved = prefs.getString(KEY_SERVER, null)
                    if (saved == null) showSetup(null) else load(saved + CALLS)
                }
            }
            .setCancelable(false)
            .show()
        return true
    }

    private fun connectFromForm() {
        var server = findViewById<EditText>(R.id.server).text.toString().trim()
        if (server.isEmpty()) return
        if (!server.contains("://")) server = "https://$server"
        if (!server.endsWith("/")) server += "/"
        if (!URLUtil.isNetworkUrl(server)) {
            showSetup(getString(R.string.bad_address))
            return
        }
        prefs.edit().putString(KEY_SERVER, server).apply()
        fromPicker = true
        load(server + CALLS)
    }

    /** Back when no dialog of the page is open: never out of a call (only its red button hangs up);
     *  otherwise back a page. */
    private fun pageBack() {
        if (!inCall) back()
    }

    /** Back through the page history; from the first page, out of the app, as other apps do.
     *  The server picker only comes with signing out (TwogetherNative.signedOut). */
    private fun back() {
        if (web.canGoBack()) web.goBack() else moveTaskToBack(true)
    }

    private fun load(url: String) {
        setup.visibility = View.GONE
        offline.visibility = View.GONE
        web.visibility = View.VISIBLE
        web.loadUrl(url)
    }

    /** The page at [url] couldn't be loaded: the picker while connecting from it, else a retry screen. */
    private fun loadFailed(url: String?, message: String) {
        if (fromPicker) {
            fromPicker = false
            showSetup(message)
            return
        }
        failedUrl = url
        MeetingService.stop(this)
        web.visibility = View.GONE
        offline.visibility = View.VISIBLE
        findViewById<TextView>(R.id.offline_text).text = message
    }

    private fun showSetup(error: String?) {
        MeetingService.stop(this)
        web.visibility = View.GONE
        offline.visibility = View.GONE
        setup.visibility = View.VISIBLE
        findViewById<TextView>(R.id.error).apply {
            text = error ?: ""
            visibility = if (error == null) View.GONE else View.VISIBLE
        }
    }

    /** A call keeps the screen on and stays alive in the background. */
    private fun onPageChanged(url: String?) {
        pageUrl = url
        // On the calls page the keys set how loud calls ring; elsewhere, Android's default (media).
        val server = prefs.getString(KEY_SERVER, null)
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
     * During a call the volume keys set the volume the call is heard at. In call mode (the WebView
     * turns it on with the microphone) Android always sets the call volume, but the WebView plays
     * the call as media when the microphone wasn't open as its sound started, and switches it to
     * media after a microphone or camera change (crbug.com/40275979, 394710088, 40866811); only
     * [AudioManager.isMusicActive] counts players that are playing. While it rings louder, a key
     * stops that ring. Otherwise [volumeControlStream] decides.
     */
    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        val direction = when (keyCode) {
            KeyEvent.KEYCODE_VOLUME_UP -> AudioManager.ADJUST_RAISE
            KeyEvent.KEYCODE_VOLUME_DOWN -> AudioManager.ADJUST_LOWER
            else -> return super.onKeyDown(keyCode, event)
        }
        if (Ringer.silenceLoud(this)) return true
        if (!inCall) return super.onKeyDown(keyCode, event)
        val stream = if (audio.isMusicActive) AudioManager.STREAM_MUSIC else AudioManager.STREAM_VOICE_CALL
        audio.adjustStreamVolume(stream, direction, AudioManager.FLAG_SHOW_UI)
        return true
    }

    override fun onKeyUp(keyCode: Int, event: KeyEvent): Boolean =
        (inCall && (keyCode == KeyEvent.KEYCODE_VOLUME_UP || keyCode == KeyEvent.KEYCODE_VOLUME_DOWN)) ||
            super.onKeyUp(keyCode, event)

    private fun setInCall(active: Boolean, video: Boolean) {
        inCall = active
        callActive = active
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

    /** Android's question, for the whole screen: Android 14+ would otherwise offer "a single app" first. */
    private fun screenCaptureIntent(): Intent {
        val projections = getSystemService(MediaProjectionManager::class.java)
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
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
        pointer.stop()
        MeetingService.stopProjection(this)
    }

    /** Whether the server offers a newer version of the app: when the app comes to the front and
     *  hourly while it's on screen, at most once an hour (it may stay open for days); one put off
     *  with "Later" waits a day. */
    private fun checkForUpdate() {
        if (!BuildConfig.SELF_UPDATE) return checkPlayUpdate()
        val server = prefs.getString(KEY_SERVER, null) ?: return
        val now = SystemClock.elapsedRealtime()
        if (lastUpdateCheck != 0L && now - lastUpdateCheck < UPDATE_CHECK_MS) return
        if (lastUpdateCheck == 0L) Updater.file(this).delete() // the last update's download, installed by now
        lastUpdateCheck = now
        val pin = prefs.getString("$KEY_PIN${runCatching { URI(server).authority }.getOrNull()}", null)
        val current = packageManager.getPackageInfo(packageName, 0).longVersionCode
        thread {
            val offer = Updater.check(server, pin, current) ?: return@thread
            runOnUiThread {
                if (offer.code == putOff && SystemClock.elapsedRealtime() - putOffAt < PUT_OFF_MS) return@runOnUiThread
                update = offer
                offerUpdate()
            }
        }
    }

    /** The Play build's check, at the same times: Play's own dialog suggests an update, which then
     *  downloads while the app is used. "No thanks", or "Later" for the restart, waits a day. */
    private fun checkPlayUpdate() {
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

    private fun offerPlayUpdate() {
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

    private fun offerUpdate() {
        if (!BuildConfig.SELF_UPDATE) return offerPlayUpdate()
        val offer = update ?: return
        if (inCall || isFinishing) return // once the call is over
        update = null
        val mine = packageManager.getPackageInfo(packageName, 0).versionName
        AlertDialog.Builder(this)
            .setTitle(R.string.update_title)
            .setMessage(getString(R.string.update_text, offer.name, mine))
            .setPositiveButton(R.string.update_now) { _, _ -> downloadUpdate() }
            .setNegativeButton(R.string.update_later) { _, _ ->
                putOff = offer.code
                putOffAt = SystemClock.elapsedRealtime()
            }
            .show()
    }

    private fun downloadUpdate() {
        val server = prefs.getString(KEY_SERVER, null) ?: return
        val pin = prefs.getString("$KEY_PIN${runCatching { URI(server).authority }.getOrNull()}", null)
        val progress = AlertDialog.Builder(this).setMessage(R.string.update_downloading).setCancelable(false).show()
        val apk = Updater.file(this).apply { parentFile?.mkdirs() }
        thread {
            val error = Updater.download(server, pin, apk)
            runOnUiThread {
                progress.dismiss()
                val failed = error ?: runCatching { Updater.install(this, apk) }.exceptionOrNull()?.let { it.message ?: it.toString() }
                if (failed != null) Toast.makeText(this, getString(R.string.update_failed, failed), Toast.LENGTH_LONG).show()
            }
        }
    }

    private fun releaseProximity() {
        // Leaves the screen off until the phone is away from the ear.
        proximity?.takeIf { it.isHeld }?.release(PowerManager.RELEASE_FLAG_WAIT_FOR_NO_PROXIMITY)
        proximity = null
    }

    override fun onUserLeaveHint() {
        super.onUserLeaveHint()
        if (inCall && (screen == null || pipWhileSharing)) {
            enterPictureInPictureMode(pipParams())
        }
    }

    /** The small window in the video's shape; with none (a voice call), the screen's, as the phone is held. */
    private fun pipParams(): PictureInPictureParams {
        val (w, h) = pipVideo.takeIf { it.first > 0 && it.second > 0 }
            // The whole screen even while in the small window (the activity's own size is the window then).
            ?: if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) windowManager.maximumWindowMetrics.bounds.let { it.width() to it.height() }
            else resources.displayMetrics.let { it.widthPixels to it.heightPixels }
        // Android takes 2.39:1 to 1:2.39 and crashes the app beyond (PictureInPictureParams.Builder).
        val ratio = (w.toFloat() / h).coerceIn(0.42f, 2.39f)
        return PictureInPictureParams.Builder().setAspectRatio(Rational((ratio * 1000).roundToInt(), 1000)).build()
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
            setSupportMultipleWindows(false)
        }
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false)
        web.addJavascriptInterface(BlobSaver(), "twogetherAndroid")
        web.addJavascriptInterface(CallsBridge(), "TwogetherNative")

        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val target = request.url
                val home = Uri.parse(prefs.getString(KEY_SERVER, "") ?: "")
                if (target.scheme in listOf("http", "https") && target.authority == home.authority) return false
                // Links to other sites (an auth portal, a recording) open in the browser.
                runCatching { startActivity(Intent(Intent.ACTION_VIEW, target)) }
                return true
            }

            override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
                pageUrl = url
                if (inCall) setInCall(false, true) // a new document: the call's page is gone
            }

            override fun onPageFinished(view: WebView, url: String?) {
                if (fromPicker && url != null && url.startsWith("http")) {
                    fromPicker = false
                    view.clearHistory() // back never returns to the previous server's pages
                }
                onPageChanged(url)
            }

            override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
                if (request.isForMainFrame && response.statusCode == 404 && request.url.path == "/$CALLS") showSetup(getString(R.string.not_twogether))
            }

            override fun doUpdateVisitedHistory(view: WebView, url: String?, isReload: Boolean) = onPageChanged(url)

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: android.webkit.WebResourceError) {
                if (request.isForMainFrame) {
                    loadFailed(request.url.toString(), getString(R.string.cannot_reach, error.description))
                }
            }

            override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) =
                trustOnFirstUse(handler, error)
        }

        web.webChromeClient = object : WebChromeClient() {
            // A blank one: the default is a grey play button over each video until it starts.
            override fun getDefaultVideoPoster(): Bitmap = Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888)

            override fun onPermissionRequest(request: PermissionRequest) {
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

        web.setDownloadListener { url, userAgent, contentDisposition, mimeType, _ ->
            val name = URLUtil.guessFileName(url, contentDisposition, mimeType)
            if (url.startsWith("blob:")) {
                // File transfer hands us an in-page blob; only the page can read it.
                web.evaluateJavascript(blobScript(url, name, mimeType), null)
            } else {
                val request = DownloadManager.Request(Uri.parse(url))
                    .setMimeType(mimeType)
                    .addRequestHeader("User-Agent", userAgent)
                    .addRequestHeader("Cookie", CookieManager.getInstance().getCookie(url) ?: "")
                    .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                    .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name)
                getSystemService(DownloadManager::class.java).enqueue(request)
                Toast.makeText(this, getString(R.string.downloading, name), Toast.LENGTH_SHORT).show()
            }
        }
    }

    /** The page wants the camera and/or microphone: ask Android first if needed. */
    private fun askFor(request: PermissionRequest) {
        val needed = request.resources.mapNotNull {
            when (it) {
                PermissionRequest.RESOURCE_VIDEO_CAPTURE -> Manifest.permission.CAMERA
                PermissionRequest.RESOURCE_AUDIO_CAPTURE -> Manifest.permission.RECORD_AUDIO
                else -> null
            }
        }.filter { ContextCompat.checkSelfPermission(this, it) != PackageManager.PERMISSION_GRANTED }
        if (needed.isEmpty()) {
            grantWhatWeHave(request)
        } else {
            pendingPermission?.deny()
            pendingPermission = request
            askPermissions.launch(needed.toTypedArray())
        }
    }

    private fun grantWhatWeHave(request: PermissionRequest) {
        val ok = request.resources.filter {
            when (it) {
                PermissionRequest.RESOURCE_VIDEO_CAPTURE -> has(Manifest.permission.CAMERA)
                PermissionRequest.RESOURCE_AUDIO_CAPTURE -> has(Manifest.permission.RECORD_AUDIO)
                else -> false
            }
        }
        if (ok.isEmpty()) request.deny() else request.grant(ok.toTypedArray())
    }

    private fun has(permission: String) =
        ContextCompat.checkSelfPermission(this, permission) == PackageManager.PERMISSION_GRANTED

    /**
     * Servers run at home often have a self-signed certificate. The user may trust one after
     * seeing its fingerprint; it is then pinned for that host, and a different certificate
     * later is reported instead of silently accepted.
     */
    private fun trustOnFirstUse(handler: SslErrorHandler, error: SslError) {
        val host = Uri.parse(error.url).authority ?: ""
        val der = error.certificate.x509Certificate?.encoded
        if (der == null) {
            handler.cancel()
            return
        }
        val fingerprint = fingerprint(der)
        val pinned = prefs.getString("$KEY_PIN$host", null)
        if (pinned == fingerprint) {
            handler.proceed()
            return
        }
        val message = if (pinned == null) R.string.untrusted_certificate else R.string.changed_certificate
        AlertDialog.Builder(this)
            .setTitle(host)
            .setMessage(getString(message, fingerprint))
            .setPositiveButton(R.string.trust) { _, _ ->
                prefs.edit().putString("$KEY_PIN$host", fingerprint).apply()
                handler.proceed()
            }
            .setNegativeButton(android.R.string.cancel) { _, _ ->
                handler.cancel()
                loadFailed(error.url, getString(R.string.certificate_rejected))
            }
            .setCancelable(false)
            .show()
    }

    /** Receives files the page reads out of blob: URLs and saves them to Downloads. */
    private inner class BlobSaver {
        @JavascriptInterface
        fun save(base64: String, name: String, mimeType: String) {
            val values = ContentValues().apply {
                put(MediaStore.Downloads.DISPLAY_NAME, name)
                put(MediaStore.Downloads.MIME_TYPE, mimeType.ifEmpty { "application/octet-stream" })
            }
            val saved = runCatching {
                val uri = contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)!!
                contentResolver.openOutputStream(uri)!!.use { it.write(Base64.decode(base64, Base64.DEFAULT)) }
            }.isSuccess
            runOnUiThread {
                val text = if (saved) getString(R.string.saved, name) else getString(R.string.save_failed, name)
                Toast.makeText(this@MainActivity, text, Toast.LENGTH_SHORT).show()
            }
        }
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
            if (fromServer()) Push.unregister(this@MainActivity)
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
        fun ring(id: String): String = if (fromServer()) Ringer.ringHere(this@MainActivity, id, false) else ""

        @JavascriptInterface
        fun stopRinging() {
            if (fromServer()) Ringer.stopHere(this@MainActivity)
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

        /** Asks Android (each time), then sends the screen to the page over a message port ('twogether-screen'). */
        @JavascriptInterface
        fun startScreenShare() {
            if (fromServer()) runOnUiThread {
                if (inCall && screen == null) askScreen.launch(screenCaptureIntent())
            }
        }

        /** Before a share: whether the others stay in a small window meanwhile ([pipWhileSharing]). */
        @JavascriptInterface
        fun setSharingPip(on: Boolean) {
            if (fromServer()) pipWhileSharing = on
        }

        /** The video the small window shows, in pixels (portrait from a phone held upright); 0×0 for none. */
        @JavascriptInterface
        fun setPipShape(width: Int, height: Int) {
            if (fromServer()) runOnUiThread {
                pipVideo = width to height
                if (isInPictureInPictureMode) setPictureInPictureParams(pipParams())
            }
        }

        @JavascriptInterface
        fun stopScreenShare() {
            if (fromServer()) runOnUiThread { screen?.stop() }
        }

        /** Whether the app is on screen: while it isn't, the phone rings for calls, not the page. */
        @JavascriptInterface
        fun onScreen() = resumedUrl != null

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

        private fun fromServer(server: String? = null): Boolean {
            val home = prefs.getString(KEY_SERVER, null)
            return sameOrigin(pageUrl, home) && (server == null || sameOrigin(server, home))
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
        const val KEY_PIN = "pin:"
        /** Of the coordinates in one drawn batch: the page sends at most 800. */
        private const val MAX_POINTS = 800
        /** "Stop sharing" on the call's notification. */
        const val ACTION_STOP_SHARING = "app.twogether.STOP_SHARING"
        private const val KEY_SERVER = "server"
        private const val CALLS = "calls/"
        /** For whoever has the app but no server yet. */
        private const val SETUP_GUIDE = "https://github.com/3-1gether/2gether/blob/main/docs/server-setup.md"
        private const val CALL_MAX_MS = 12 * 60 * 60 * 1000L // a call's token lifetime

        private const val UPDATE_CHECK_MS = 60 * 60 * 1000L
        private const val PUT_OFF_MS = 24 * 60 * 60 * 1000L
        /** For the whole process, not this activity (recreated on rotation): the last update check,
         *  and the version put off with "Later" and when. */
        private var lastUpdateCheck = 0L
        private var putOff = 0L
        private var putOffAt = 0L

        /** The page shown while this activity is resumed, so the messaging service knows the page rings. */
        @Volatile var resumedUrl: String? = null

        /** In a call: someone else calling is the calls page's call waiting, not a ringing notification. */
        @Volatile var callActive = false

        /** Page-side half of [BlobSaver]: reads the blob and hands it over as base64. */
        private fun blobScript(url: String, name: String, mimeType: String): String {
            val q = { s: String -> org.json.JSONObject.quote(s) }
            return """
                (async () => {
                  const blob = await (await fetch(${q(url)})).blob();
                  const reader = new FileReader();
                  reader.onload = () => twogetherAndroid.save(reader.result.split(',')[1] || '', ${q(name)}, ${q(mimeType)} || blob.type);
                  reader.readAsDataURL(blob);
                })();
            """.trimIndent()
        }
    }
}
