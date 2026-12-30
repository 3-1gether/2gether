package app.twogether

import android.animation.ObjectAnimator
import android.animation.PropertyValuesHolder
import android.app.KeyguardManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.os.Bundle
import android.os.SystemClock
import android.text.SpannableStringBuilder
import android.text.style.ImageSpan
import android.util.TypedValue
import android.view.KeyEvent
import android.view.View
import android.widget.Button
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import java.io.File

/** The incoming-call screen the notification opens full-screen, also over the lock screen. */
class IncomingCallActivity : ComponentActivity() {
    private var id = ""
    /** Whose first letter shows, without a picture of them. */
    private var initialOf: String? = null

    private val ended = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (intent.getStringExtra(Ringer.EXTRA_ID) == id) finish()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        ContextCompat.registerReceiver(this, ended, IntentFilter(Ringer.ACTION_STOP), ContextCompat.RECEIVER_NOT_EXPORTED)
        id = intent.getStringExtra(Ringer.EXTRA_ID) ?: ""
        val server = intent.getStringExtra(Ringer.EXTRA_SERVER)
        if (server == null || !Ringer.isRinging(this, id)) {
            finish() // answered, declined or timed out meanwhile
            return
        }
        setContentView(R.layout.activity_incoming_call)
        val from = intent.getStringExtra(Ringer.EXTRA_FROM).orEmpty()
        val name = intent.getStringExtra(Ringer.EXTRA_NAME).orEmpty()
        val label = name.ifEmpty { from }
        findViewById<TextView>(R.id.caller).text = label
        val video = intent.getBooleanExtra(Ringer.EXTRA_VIDEO, false)
        val kind = findViewById<TextView>(R.id.kind)
        // The username stays visible: anyone can pick any name.
        kind.text = getString(if (video) R.string.incoming_video else R.string.incoming_voice).let { if (name.isEmpty()) it else "$from · $it" }
        // Clear of the phone's own buttons at the bottom, which Android lays over the app.
        val content = findViewById<View>(R.id.content)
        val space = content.paddingTop
        ViewCompat.setOnApplyWindowInsetsListener(content) { _, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            content.setPadding(space + bars.left, space + bars.top, space + bars.right, space + bars.bottom)
            insets
        }
        val face = intent.getStringExtra(Ringer.EXTRA_AVATAR)?.let { Avatars.decode(File(it)) }
        if (face != null) {
            // The caller's picture over the whole screen; the name and buttons at the bottom, over a shade.
            findViewById<ImageView>(R.id.photo).apply {
                setImageBitmap(face)
                visibility = View.VISIBLE
            }
            findViewById<View>(R.id.shade).visibility = View.VISIBLE
            findViewById<View>(R.id.avatar).visibility = View.GONE
            findViewById<View>(R.id.gap).visibility = View.GONE
            kind.setTextColor(getColor(R.color.call_fg))
        } else {
            initialOf = label
            showInitial(label)
            ObjectAnimator.ofPropertyValuesHolder(
                findViewById<View>(R.id.pulse), PropertyValuesHolder.ofFloat(View.SCALE_X, 1f, 1.22f),
                PropertyValuesHolder.ofFloat(View.SCALE_Y, 1f, 1.22f), PropertyValuesHolder.ofFloat(View.ALPHA, 1f, 0f),
            ).apply {
                duration = 1600
                repeatCount = ObjectAnimator.INFINITE
                start()
            }
        }
        for (button in listOf(R.id.accept, R.id.answer)) findViewById<View>(button).setOnClickListener { accept(server) }
        findViewById<View>(R.id.decline).setOnClickListener {
            sendBroadcast(Ringer.declineIntent(this, id))
            finish()
        }
        val sign = if (video) R.drawable.ic_video else R.drawable.ic_phone
        findViewById<ImageButton>(R.id.accept).setImageResource(sign)
        if (prefs(this).getBoolean(KEY_SIMPLE, false)) {
            findViewById<View>(R.id.accept_column).visibility = View.GONE
            findViewById<Button>(R.id.answer).apply {
                visibility = View.VISIBLE
                contentDescription = text
                // The icon beside the word: a drawableStart would stick to the wide button's edge.
                text = SpannableStringBuilder("\u00A0\u2002").append(text).apply {
                    setSpan(ImageSpan(context, sign, ImageSpan.ALIGN_CENTER), 0, 1, 0)
                }
            }
        }
        val left = intent.getLongExtra(Ringer.EXTRA_DEADLINE, 0) - SystemClock.elapsedRealtime()
        window.decorView.postDelayed({ finish() }, left.coerceAtLeast(0))
    }

    /** The phone is turned: the same screen goes on, as a tap on Accept while it's built anew would be lost. */
    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        initialOf?.let(::showInitial)
    }

    /** A volume key stops the louder ring (Ring louder); otherwise Android sets the ring volume. */
    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean =
        (isVolumeKey(keyCode) && Ringer.silenceLoud(this)) || super.onKeyDown(keyCode, event)

    override fun onDestroy() {
        unregisterReceiver(ended)
        super.onDestroy()
    }

    /** The call itself runs in the web app, which isn't shown over the lock screen: unlock first. */
    private fun accept(server: String) {
        val open = {
            startActivity(Ringer.acceptIntent(this, server, id))
            finish()
        }
        val keyguard = getSystemService(KeyguardManager::class.java)
        if (!keyguard.isKeyguardLocked) return open()
        keyguard.requestDismissKeyguard(this, object : KeyguardManager.KeyguardDismissCallback() {
            override fun onDismissSucceeded() = open()
        })
    }

    /** The caller without a picture: their first letter in their colour, as large as in the web app. */
    private fun showInitial(label: String) {
        val screen = resources.displayMetrics
        val circle = findViewById<View>(R.id.avatar)
        val onItsSide = screen.heightPixels < 480 * screen.density // the name and buttons need the room
        circle.visibility = if (onItsSide) View.GONE else View.VISIBLE
        if (onItsSide) return
        val size = minOf(screen.widthPixels * .6f, screen.heightPixels * .3f, 260 * screen.density)
        circle.layoutParams = circle.layoutParams.apply { width = size.toInt(); height = size.toInt() }
        findViewById<TextView>(R.id.initial).apply {
            text = if (label.isEmpty()) "?" else String(Character.toChars(label.codePointAt(0))).uppercase()
            setTextSize(TypedValue.COMPLEX_UNIT_PX, size * .4f)
            backgroundTintList = ColorStateList.valueOf(nameColour(label))
        }
    }

    companion object {
        private const val KEY_SIMPLE = "incoming.simple"

        /** Simple mode, as the calls page last said. */
        fun setSimple(context: Context, on: Boolean) = prefs(context).edit().putBoolean(KEY_SIMPLE, on).apply()
    }
}
