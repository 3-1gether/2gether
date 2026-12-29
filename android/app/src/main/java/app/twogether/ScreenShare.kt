package app.twogether

import android.content.Context
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.Image
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.os.Handler
import android.os.HandlerThread
import android.os.SystemClock
import android.util.Base64
import android.util.DisplayMetrics
import android.view.Display
import java.io.ByteArrayOutputStream
import kotlin.math.max
import kotlin.math.min

/**
 * The screen, for the calls web app (docs/calls-api.md, App bridge): the WebView can't capture it
 * (it has no getDisplayMedia), so Android's MediaProjection does. Each changed frame goes to
 * [send] as a base64 JPEG, at most [FPS] a second; the page draws them and sends them as video.
 * [ended] once it stops, whether asked to or from Android's own controls.
 */
class ScreenShare(
    context: Context,
    private val projection: MediaProjection,
    private val send: (String) -> Unit,
    private val ended: () -> Unit,
) {
    private val thread = HandlerThread("screen").apply { start() }
    private val handler = Handler(thread.looper)
    private val displays = context.getSystemService(DisplayManager::class.java)
    private var reader: ImageReader
    private val display: VirtualDisplay
    private var last = 0L
    private var scheduled = false
    @Volatile private var stopped = false
    /** Reused for every frame; only on [thread]. */
    private var whole: Bitmap? = null

    /** The phone turned: the capture takes the new shape, so the others see it the right way up. */
    private val turned = object : DisplayManager.DisplayListener {
        override fun onDisplayChanged(id: Int) {
            if (id != Display.DEFAULT_DISPLAY || stopped) return
            val (w, h, dpi) = size()
            if (w == reader.width && h == reader.height) return
            val old = reader
            reader = reader(w, h)
            display.resize(w, h, dpi)
            display.surface = reader.surface
            old.close()
        }

        override fun onDisplayAdded(id: Int) {}
        override fun onDisplayRemoved(id: Int) {}
    }

    init {
        val (w, h, dpi) = size()
        reader = reader(w, h)
        // Android 14 wants the callback before the capture starts.
        projection.registerCallback(object : MediaProjection.Callback() {
            override fun onStop() = stop()
        }, handler)
        // Nullable since the API 36 SDK: then clean up, without onStop's ended(), and let the caller know.
        display = projection.createVirtualDisplay(
            "2gether-screen", w, h, dpi, DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, reader.surface, null, handler,
        ) ?: run {
            stopped = true
            projection.stop()
            reader.close()
            thread.quitSafely()
            throw IllegalStateException("Android made no virtual display")
        }
        displays.registerDisplayListener(turned, handler)
    }

    /** The whole screen as it is now, scaled down to [MAX_SIDE] at most (even sizes for the encoder). */
    private fun size(): Triple<Int, Int, Int> {
        val m = DisplayMetrics()
        @Suppress("DEPRECATION") // the whole screen, which the window metrics of Android 11+ give only per window
        displays.getDisplay(Display.DEFAULT_DISPLAY).getRealMetrics(m)
        val scale = min(1f, MAX_SIDE.toFloat() / max(m.widthPixels, m.heightPixels))
        return Triple((m.widthPixels * scale).toInt() and 1.inv(), (m.heightPixels * scale).toInt() and 1.inv(), m.densityDpi)
    }

    private fun reader(w: Int, h: Int) =
        ImageReader.newInstance(w, h, PixelFormat.RGBA_8888, 2).apply { setOnImageAvailableListener({ grab() }, handler) }

    /** At most [FPS] frames a second; after a pause the newest one, so a still screen ends up current. */
    private fun grab() {
        if (stopped) return
        val wait = last + 1000 / FPS - SystemClock.elapsedRealtime()
        if (wait > 0) {
            if (!scheduled) {
                scheduled = true
                handler.postDelayed({ scheduled = false; grab() }, wait)
            }
            return
        }
        val image = runCatching { reader.acquireLatestImage() }.getOrNull() ?: return // also from a reader just replaced
        last = SystemClock.elapsedRealtime()
        val jpeg = image.use(::encode)
        send(Base64.encodeToString(jpeg, Base64.NO_WRAP))
    }

    private fun encode(image: Image): ByteArray {
        val plane = image.planes[0]
        val width = plane.rowStride / plane.pixelStride // rows may be padded beyond the image's width
        val padded = whole?.takeIf { it.width == width && it.height == image.height }
            ?: Bitmap.createBitmap(width, image.height, Bitmap.Config.ARGB_8888).also { whole = it }
        padded.copyPixelsFromBuffer(plane.buffer)
        val bitmap = if (width == image.width) padded else Bitmap.createBitmap(padded, 0, 0, image.width, image.height)
        return ByteArrayOutputStream().also { bitmap.compress(Bitmap.CompressFormat.JPEG, QUALITY, it) }.toByteArray()
    }

    fun stop() {
        if (stopped) return
        stopped = true
        displays.unregisterDisplayListener(turned)
        projection.stop()
        handler.post {
            display.release()
            reader.close()
            thread.quitSafely()
        }
        ended()
    }

    private companion object {
        const val FPS = 10
        const val MAX_SIDE = 1280
        const val QUALITY = 70
    }
}
