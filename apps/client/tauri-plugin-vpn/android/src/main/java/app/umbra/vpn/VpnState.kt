package app.umbra.vpn

import java.util.concurrent.CopyOnWriteArrayList

/**
 * Process-wide tunnel state shared by [UmbraVpnService] (which changes it) and
 * [VpnPlugin] (which reports it to the UI and waits on it).
 * The service runs in the app's main process, so a plain singleton is enough.
 */
object VpnState {
    enum class Phase(val wire: String) {
        DISCONNECTED("disconnected"),
        CONNECTING("connecting"),
        CONNECTED("connected"),
        DISCONNECTING("disconnecting"),
        ERROR("error"),
    }

    fun interface Listener {
        fun onChange(phase: Phase, error: String?)
    }

    @Volatile
    var phase: Phase = Phase.DISCONNECTED
        private set

    @Volatile
    var error: String? = null
        private set

    /** Epoch millis when the tunnel came up, null when not connected */
    @Volatile
    var since: Long? = null
        private set

    private val listeners = CopyOnWriteArrayList<Listener>()

    @Synchronized
    fun set(phase: Phase, error: String? = null) {
        this.phase = phase
        this.error = error
        this.since = when (phase) {
            Phase.CONNECTED -> since ?: System.currentTimeMillis()
            else -> null
        }
        for (l in listeners) {
            try {
                l.onChange(phase, error)
            } catch (_: Throwable) {
            }
        }
    }

    fun addListener(l: Listener) {
        listeners.add(l)
    }

    fun removeListener(l: Listener) {
        listeners.remove(l)
    }
}
