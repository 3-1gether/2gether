package app.twogether

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.input.InputManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.util.DisplayMetrics
import android.view.Display
import android.view.View
import android.view.WindowManager
import android.view.WindowManager.LayoutParams

/**
 * What the others draw on the screen this phone shares (docs/calls-api.md, Drawing on a shared
 * screen), over every app: strokes in fractions of the whole screen, the way it's captured, that
 * fade after a few seconds. It never takes a touch. Needs "Display over other apps".
 */
class Pointer(private val context: Context) {
    private val windows = context.getSystemService(WindowManager::class.java)
    private var view: Strokes? = null
    private val handler = Handler(Looper.getMainLooper())
    /** No window once the strokes have faded: only while it draws is it over the other apps. */
    private val faded = Runnable { stop() }

    fun allowed() = Settings.canDrawOverlays(context)

    /** [points]: x, y pairs from 0 to 1; [start] begins a new stroke. UI thread. */
    fun draw(points: FloatArray, start: Boolean) {
        if (!allowed()) return
        val v = view ?: Strokes(context).also {
            val params = LayoutParams(
                LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT, LayoutParams.TYPE_APPLICATION_OVERLAY,
                LayoutParams.FLAG_NOT_FOCUSABLE or LayoutParams.FLAG_NOT_TOUCHABLE or
                    LayoutParams.FLAG_LAYOUT_IN_SCREEN or LayoutParams.FLAG_LAYOUT_NO_LIMITS,
                PixelFormat.TRANSLUCENT,
            )
            params.layoutInDisplayCutoutMode = LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
            // Android 12+ lets touches through another app's overlay only up to this opacity of the window, whatever it draws (FLAG_NOT_TOUCHABLE).
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) params.alpha = context.getSystemService(InputManager::class.java).maximumObscuringOpacityForTouch
            if (runCatching { windows.addView(it, params) }.isFailure) return
            view = it
        }
        v.add(points, start)
        handler.removeCallbacks(faded)
        handler.postDelayed(faded, HOLD_MS + FADE_MS)
    }

    /** Sharing stopped, or nothing left to show. UI thread. */
    fun stop() {
        handler.removeCallbacks(faded)
        view?.let { runCatching { windows.removeView(it) } }
        view = null
    }
}

private class Strokes(context: Context) : View(context) {
    private class Stroke(val path: Path, var last: Long, var empty: Boolean = true)

    private val strokes = ArrayList<Stroke>()
    private val displays = context.getSystemService(DisplayManager::class.java)
    private val density = resources.displayMetrics.density
    private val outline = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
        strokeWidth = 9 * density
        color = 0xFFFFFFFF.toInt()
    }
    private val ink = Paint(outline).apply {
        strokeWidth = 5 * density
        color = 0xFFFF3B30.toInt()
    }
    private val origin = IntArray(2)

    fun add(points: FloatArray, start: Boolean) {
        val m = DisplayMetrics()
        @Suppress("DEPRECATION") // the whole screen, as ScreenShare captures it
        displays.getDisplay(Display.DEFAULT_DISPLAY).getRealMetrics(m)
        getLocationOnScreen(origin)
        val stroke = if (start || strokes.isEmpty()) Stroke(Path(), 0).also { strokes.add(it) } else strokes.last()
        for (i in 0 until points.size / 2) {
            val x = points[2 * i].coerceIn(0f, 1f) * m.widthPixels - origin[0]
            val y = points[2 * i + 1].coerceIn(0f, 1f) * m.heightPixels - origin[1]
            if (stroke.empty) {
                stroke.path.moveTo(x, y)
                stroke.path.lineTo(x + 0.1f, y) // a tap shows as a dot
                stroke.empty = false
            } else {
                stroke.path.lineTo(x, y)
            }
        }
        stroke.last = SystemClock.uptimeMillis()
        invalidate()
    }

    override fun onDraw(canvas: Canvas) {
        val now = SystemClock.uptimeMillis()
        strokes.removeAll { now - it.last > HOLD_MS + FADE_MS }
        for (s in strokes) {
            val age = now - s.last
            val alpha = if (age < HOLD_MS) 255 else (255 * (HOLD_MS + FADE_MS - age) / FADE_MS).toInt().coerceIn(0, 255)
            outline.alpha = alpha
            ink.alpha = alpha
            canvas.drawPath(s.path, outline)
            canvas.drawPath(s.path, ink)
        }
        val oldest = strokes.minOfOrNull { it.last } ?: return
        // Nothing changes until the first one fades; every frame drawn here is one more to share.
        if (now - oldest < HOLD_MS) postInvalidateDelayed(oldest + HOLD_MS - now) else postInvalidateOnAnimation()
    }
}

// As the drawer sees them (calls.ts DRAW_HOLD and DRAW_FADE).
private const val HOLD_MS = 2000L
private const val FADE_MS = 1000L
