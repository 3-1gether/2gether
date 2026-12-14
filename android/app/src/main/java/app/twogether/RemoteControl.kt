package app.twogether

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.content.Intent
import android.graphics.Path
import android.view.accessibility.AccessibilityEvent

/**
 * Ask for help (docs/calls-api.md, App bridge): while this phone shares its screen in a call, the
 * people helping can tap, swipe and press Back, Home and Recent apps on it. The user turns this
 * on once in Android's accessibility settings; it acts only on [perform], which [MainActivity]
 * calls only while the screen is shared, and reads nothing on the screen.
 */
class RemoteControl : AccessibilityService() {
    override fun onServiceConnected() {
        instance = this
    }

    override fun onUnbind(intent: Intent?): Boolean {
        instance = null
        return super.onUnbind(intent)
    }

    override fun onDestroy() {
        instance = null
        super.onDestroy()
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {}

    override fun onInterrupt() {}

    companion object {
        @Volatile private var instance: RemoteControl? = null

        /** Turned on in the accessibility settings. */
        val enabled: Boolean get() = instance != null

        /** [input] on a screen of [width]×[height] pixels, as it is now. */
        fun perform(input: RemoteInput, width: Int, height: Int) {
            val service = instance ?: return
            when (input) {
                is RemoteKey -> service.performGlobalAction(
                    when (input.key) {
                        "back" -> GLOBAL_ACTION_BACK
                        "home" -> GLOBAL_ACTION_HOME
                        else -> GLOBAL_ACTION_RECENTS
                    }
                )
                is RemoteGesture -> {
                    val path = Path().apply {
                        moveTo(input.x * (width - 1), input.y * (height - 1))
                        if (input.x2 != input.x || input.y2 != input.y) lineTo(input.x2 * (width - 1), input.y2 * (height - 1))
                    }
                    val stroke = GestureDescription.StrokeDescription(path, 0, input.ms)
                    service.dispatchGesture(GestureDescription.Builder().addStroke(stroke).build(), null, null)
                }
            }
        }
    }
}
