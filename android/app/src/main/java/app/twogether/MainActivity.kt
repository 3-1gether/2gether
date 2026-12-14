package app.twogether

import android.Manifest
import android.annotation.SuppressLint
import android.app.AlertDialog
import android.app.DownloadManager
import android.app.LocaleManager
import android.app.NotificationManager
import android.app.PictureInPictureParams
import android.app.UiModeManager
import android.content.BroadcastReceiver
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Bitmap
import android.media.AudioManager
import android.net.Uri
import android.net.http.SslError
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.LocaleList
import android.os.PowerManager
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
import androidx.core.content.ContextCompat
import androidx.core.view.WindowCompat
import androidx.lifecycle.Lifecycle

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

    /** Set when /calls/ is missing (a Galène server): its front page is shown instead. */
    private var noCallsApp = false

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
        web = findViewById(R.id.web)
        setup = findViewById(R.id.setup)
        offline = findViewById(R.id.offline)
        findViewById<Button>(R.id.retry).setOnClickListener {
            load(failedUrl ?: (prefs.getString(KEY_SERVER, "") + CALLS))
        }
        configureWebView()
        findViewById<Button>(R.id.connect).setOnClickListener { connectFromForm() }
        findViewById<EditText>(R.id.server).apply {
            setText(prefs.getString(KEY_SERVER, ""))
            setOnEditorActionListener { _, _, _ -> connectFromForm(); true }
        }
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                when {
                    setup.visibility == View.VISIBLE -> finish()
                    offline.visibility == View.VISIBLE -> moveTaskToBack(true)
                    inGroup || inCall -> AlertDialog.Builder(this@MainActivity)
                        .setMessage(if (inCall) R.string.leave_call else R.string.leave_meeting)
                        .setPositiveButton(R.string.leave) { _, _ -> leave() }
                        .setNegativeButton(android.R.string.cancel, null)
                        .show()
                    else -> back()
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
        open(intent)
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
    }

    override fun onPause() {
        resumedUrl = null
        super.onPause()
    }

    override fun onDestroy() {
        followCallVolume(false)
        MeetingService.stop(this)
        releaseProximity()
        web.destroy()
        super.onDestroy()
    }

    /** A twogether:// link, or a call accepted from the notification (an https link); true if it was one. */
    private fun open(intent: Intent?): Boolean {
        intent?.getStringExtra(Ringer.EXTRA_ID)?.let { Ringer.stop(this, it) } // accepted from the notification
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

    /** Back through the page history; from the first page, out of the app, as other apps do.
     *  The server picker only comes with signing out (TwogetherNative.signedOut). */
    private fun back() {
        if (web.canGoBack()) web.goBack() else moveTaskToBack(true)
    }

    /** Leaves the call (the calls page stays) or the meeting. */
    private fun leave() {
        when {
            inCall -> web.evaluateJavascript("hangup()", null)
            web.canGoBack() -> web.goBack()
            else -> load(prefs.getString(KEY_SERVER, "") + CALLS)
        }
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

    private val inGroup: Boolean
        get() = Uri.parse(web.url ?: "").path?.startsWith("/group/") == true

    /** Group pages and calls keep the screen on and the call alive in the background. */
    private fun onPageChanged(url: String?) {
        pageUrl = url
        if (lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) showing(url)
        val path = Uri.parse(url ?: "").path ?: ""
        if (path.startsWith("/group/") || inCall) {
            window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            if (inCall) {
                MeetingService.start(this, getString(R.string.in_call), null)
            } else {
                MeetingService.start(this, getString(R.string.in_meeting), path.removePrefix("/group/").trimEnd('/'))
            }
        } else {
            window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            MeetingService.stop(this)
        }
    }

    /** The resumed activity shows [url]. */
    private fun showing(url: String?) {
        resumedUrl = url
        // The calls page rings by itself (the server re-sends ringing calls when it connects),
        // and the server doesn't tell this device's push token when the page answers.
        val server = Push.account(this)?.server ?: return
        if (isCallsPage(url, server)) Ringer.stopAll(this)
    }

    /**
     * During a call the volume keys set the phone's call volume, as in other calling apps, on
     * every phone and whatever else plays. Picture-in-picture and the lock screen set it too
     * (Android does that whenever the phone is in call mode, which the WebView turns on for echo
     * cancelling).
     */
    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        val direction = when (keyCode) {
            KeyEvent.KEYCODE_VOLUME_UP -> AudioManager.ADJUST_RAISE
            KeyEvent.KEYCODE_VOLUME_DOWN -> AudioManager.ADJUST_LOWER
            else -> return super.onKeyDown(keyCode, event)
        }
        if (!inCall) return super.onKeyDown(keyCode, event)
        audio.adjustStreamVolume(AudioManager.STREAM_VOICE_CALL, direction, AudioManager.FLAG_SHOW_UI)
        return true
    }

    override fun onKeyUp(keyCode: Int, event: KeyEvent): Boolean =
        (inCall && (keyCode == KeyEvent.KEYCODE_VOLUME_UP || keyCode == KeyEvent.KEYCODE_VOLUME_DOWN)) ||
            super.onKeyUp(keyCode, event)

    /** The media volume before the call, while media follows the call volume; -1 otherwise. */
    private var mediaVolumeBefore = -1

    private val callVolumeChanged = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (intent.getIntExtra(EXTRA_VOLUME_STREAM_TYPE, -1) == AudioManager.STREAM_VOICE_CALL) setMediaToCallVolume()
        }
    }

    /**
     * The WebView plays the call as media on some phones and as a voice call on others (even
     * from one call to the next), so during a call the media volume follows the call volume,
     * and goes back to what it was after.
     */
    private fun followCallVolume(on: Boolean) {
        if (on == (mediaVolumeBefore >= 0)) return
        if (on) {
            mediaVolumeBefore = audio.getStreamVolume(AudioManager.STREAM_MUSIC)
            ContextCompat.registerReceiver(this, callVolumeChanged, IntentFilter(VOLUME_CHANGED), ContextCompat.RECEIVER_NOT_EXPORTED)
            setMediaToCallVolume()
        } else {
            unregisterReceiver(callVolumeChanged)
            runCatching { audio.setStreamVolume(AudioManager.STREAM_MUSIC, mediaVolumeBefore, 0) }
            mediaVolumeBefore = -1
        }
    }

    private fun setMediaToCallVolume() {
        val volume = mediaVolumeFor(
            audio.getStreamVolume(AudioManager.STREAM_VOICE_CALL),
            audio.getStreamMaxVolume(AudioManager.STREAM_VOICE_CALL),
            audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC),
        )
        runCatching { audio.setStreamVolume(AudioManager.STREAM_MUSIC, volume, 0) }
    }

    private fun setInCall(active: Boolean, video: Boolean) {
        inCall = active
        followCallVolume(active)
        releaseProximity()
        val power = getSystemService(PowerManager::class.java)
        if (active && !video && power.isWakeLockLevelSupported(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK)) {
            proximity = power.newWakeLock(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK, "twogether:proximity")
                .apply { acquire(CALL_MAX_MS) }
        }
        onPageChanged(web.url)
    }

    private fun releaseProximity() {
        // Leaves the screen off until the phone is away from the ear.
        proximity?.takeIf { it.isHeld }?.release(PowerManager.RELEASE_FLAG_WAIT_FOR_NO_PROXIMITY)
        proximity = null
    }

    override fun onUserLeaveHint() {
        super.onUserLeaveHint()
        if (inGroup || inCall) {
            enterPictureInPictureMode(PictureInPictureParams.Builder().setAspectRatio(Rational(16, 9)).build())
        }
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
                if (noCallsApp) {
                    noCallsApp = false
                    // Replaces the 404 in the history, so back doesn't land on it again.
                    view.evaluateJavascript("location.replace('/')", null)
                }
                onPageChanged(url)
            }

            override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
                if (request.isForMainFrame && response.statusCode == 404 && request.url.path == "/$CALLS") noCallsApp = true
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
     * Galène servers often run with a self-signed certificate. The user may trust one after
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
        @JavascriptInterface
        fun registerPush(server: String, session: String) {
            if (!fromServer(server)) return
            Push.register(this@MainActivity, server, session)
            runOnUiThread { askFullScreenCalls() }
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
        private const val KEY_SERVER = "server"
        private const val CALLS = "calls/"
        private const val CALL_MAX_MS = 12 * 60 * 60 * 1000L // a call's token lifetime
        // Sent by Android on every volume change (AudioManager's hidden VOLUME_CHANGED_ACTION).
        private const val VOLUME_CHANGED = "android.media.VOLUME_CHANGED_ACTION"
        private const val EXTRA_VOLUME_STREAM_TYPE = "android.media.EXTRA_VOLUME_STREAM_TYPE"

        /** The page shown while this activity is resumed, so the messaging service knows the page rings. */
        @Volatile var resumedUrl: String? = null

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
