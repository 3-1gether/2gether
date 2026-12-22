package app.twogether

import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.Executor

/**
 * Where a call's sound goes (docs/calls-api.md, App bridge): the earpiece, the speaker, wired
 * headphones or a Bluetooth headset. In a call (communication mode, turned on by the WebView)
 * its sound follows the communication device, whether the WebView plays it as a call or as media.
 * [changed] gets the page's state: {"routes": [{"id", "type", "name"}], "current": id}.
 */
class AudioRoutes(private val audio: AudioManager, private val changed: (String) -> Unit) {
    private class Route(val id: String, val type: String, val name: String, val device: AudioDeviceInfo?)

    private val main = Handler(Looper.getMainLooper())
    private var active = false
    private var video = false
    private var defaulted = false

    private val devices = object : AudioDeviceCallback() {
        override fun onAudioDevicesAdded(added: Array<out AudioDeviceInfo>) = report()
        override fun onAudioDevicesRemoved(removed: Array<out AudioDeviceInfo>) = report()
    }
    private val communication: Any? =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) AudioManager.OnCommunicationDeviceChangedListener { report() } else null

    fun start(video: Boolean) {
        this.video = video
        if (active) return
        active = true
        defaulted = false
        audio.registerAudioDeviceCallback(devices, main)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            audio.addOnCommunicationDeviceChangedListener(Executor(main::post), communication as AudioManager.OnCommunicationDeviceChangedListener)
        }
    }

    fun stop() {
        if (!active) return
        active = false
        audio.unregisterAudioDeviceCallback(devices)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            audio.removeOnCommunicationDeviceChangedListener(communication as AudioManager.OnCommunicationDeviceChangedListener)
            audio.clearCommunicationDevice()
        } else {
            @Suppress("DEPRECATION")
            audio.isSpeakerphoneOn = false
            @Suppress("DEPRECATION")
            audio.stopBluetoothSco()
        }
    }

    /** The page asks once its microphone is on (the WebView has chosen a device by then). The
     *  first time in a call, the default, as in WhatsApp: a headset if one is connected, else the
     *  earpiece for a voice call and the speaker for a video call. */
    fun request() {
        if (!active) return
        if (!defaulted) {
            defaulted = true
            val routes = routes()
            val pick = routes.firstOrNull { it.type == "bluetooth" } ?: routes.firstOrNull { it.type == "wired" }
                ?: routes.firstOrNull { it.type == if (video) "speaker" else "earpiece" }
            if (pick != null) set(pick.id)
        }
        report()
    }

    fun set(id: String) {
        if (!active) return
        val route = routes().firstOrNull { it.id == id } ?: return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            route.device?.let(audio::setCommunicationDevice)
        } else {
            @Suppress("DEPRECATION")
            when (route.type) {
                "bluetooth" -> {
                    audio.isSpeakerphoneOn = false
                    audio.startBluetoothSco()
                    audio.isBluetoothScoOn = true
                }
                else -> {
                    audio.stopBluetoothSco()
                    audio.isBluetoothScoOn = false
                    audio.isSpeakerphoneOn = route.type == "speaker"
                }
            }
            main.postDelayed(::report, 1000) // Bluetooth connects a moment later
        }
        report()
    }

    private fun report() {
        if (!active) return
        val routes = routes()
        val current = current(routes)
        val list = JSONArray()
        for (r in routes) list.put(JSONObject().put("id", r.id).put("type", r.type).put("name", r.name))
        changed(JSONObject().put("routes", list).put("current", current ?: JSONObject.NULL).toString())
    }

    private fun routes(): List<Route> {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            return audio.availableCommunicationDevices
                .mapNotNull { d -> type(d.type)?.let { Route(d.id.toString(), it, d.productName?.toString().orEmpty(), d) } }
                .distinctBy { it.type + "\n" + it.name } // a headset may be listed as both Bluetooth Classic and LE
        }
        val outputs = audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
        val wired = outputs.any { type(it.type) == "wired" }
        val bluetooth = outputs.firstOrNull { it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO }
        return buildList {
            // Plugged-in headphones take over from the earpiece.
            if (wired) add(Route("wired", "wired", "", null))
            else if (outputs.any { it.type == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE }) add(Route("earpiece", "earpiece", "", null))
            add(Route("speaker", "speaker", "", null))
            if (bluetooth != null) add(Route("bluetooth", "bluetooth", bluetooth.productName?.toString().orEmpty(), null))
        }
    }

    @Suppress("DEPRECATION")
    private fun current(routes: List<Route>): String? {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val d = audio.communicationDevice ?: return null
            return routes.firstOrNull { it.device?.id == d.id }?.id
                ?: routes.firstOrNull { it.type == type(d.type) && it.name == d.productName?.toString().orEmpty() }?.id
        }
        val type = when {
            audio.isBluetoothScoOn -> "bluetooth"
            audio.isSpeakerphoneOn -> "speaker"
            else -> null
        }
        return (routes.firstOrNull { it.type == type } ?: routes.firstOrNull { it.type == "wired" || it.type == "earpiece" })?.id
    }

    private fun type(t: Int) = when (t) {
        AudioDeviceInfo.TYPE_BUILTIN_EARPIECE -> "earpiece"
        AudioDeviceInfo.TYPE_BUILTIN_SPEAKER -> "speaker"
        AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_WIRED_HEADPHONES, AudioDeviceInfo.TYPE_USB_HEADSET -> "wired"
        AudioDeviceInfo.TYPE_BLUETOOTH_SCO, AudioDeviceInfo.TYPE_BLE_HEADSET, AudioDeviceInfo.TYPE_HEARING_AID -> "bluetooth"
        else -> null
    }
}
