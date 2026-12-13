package app.twogether

import android.app.KeyguardManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Outline
import android.os.Bundle
import android.os.SystemClock
import android.view.View
import android.view.ViewOutlineProvider
import android.widget.Button
import android.widget.ImageView
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.core.content.ContextCompat
import java.io.File

/** The incoming-call screen the notification opens full-screen, also over the lock screen. */
class IncomingCallActivity : ComponentActivity() {
    private var id = ""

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
        findViewById<TextView>(R.id.caller).text = name.ifEmpty { from }
        intent.getStringExtra(Ringer.EXTRA_AVATAR)?.let { Avatars.decode(File(it)) }?.let { face ->
            findViewById<ImageView>(R.id.avatar).apply {
                setImageBitmap(face)
                scaleType = ImageView.ScaleType.CENTER_CROP
                val side = (112 * resources.displayMetrics.density).toInt()
                layoutParams = layoutParams.apply { width = side; height = side }
                outlineProvider = object : ViewOutlineProvider() {
                    override fun getOutline(view: View, outline: Outline) = outline.setOval(0, 0, view.width, view.height)
                }
                clipToOutline = true
            }
        }
        val video = intent.getBooleanExtra(Ringer.EXTRA_VIDEO, false)
        val kind = getString(if (video) R.string.incoming_video else R.string.incoming_voice)
        // The username stays visible: anyone can pick any name.
        findViewById<TextView>(R.id.kind).text = if (name.isEmpty()) kind else "$from · $kind"
        findViewById<Button>(R.id.accept).setOnClickListener { accept(server) }
        findViewById<Button>(R.id.decline).setOnClickListener {
            sendBroadcast(Ringer.declineIntent(this, id))
            finish()
        }
        val left = intent.getLongExtra(Ringer.EXTRA_DEADLINE, 0) - SystemClock.elapsedRealtime()
        window.decorView.postDelayed({ finish() }, left.coerceAtLeast(0))
    }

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
}
