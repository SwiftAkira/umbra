package app.umbra.vpn

import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.SystemClock
import android.util.Log
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import xraybridge.Xraybridge

/**
 * Runs in the VPN service, including when Android suspends the WebView.
 * Only watch underlying networks. Monitoring the VPN itself would feed a
 * successful restart right back into the recovery loop.
 */
internal class LinkRecovery(
    private val manager: ConnectivityManager,
    private val status: (LinkRecovery, Boolean) -> Unit,
    private val restart: (LinkRecovery, Long) -> Unit,
) : ConnectivityManager.NetworkCallback() {
    private val probes = ScheduledThreadPoolExecutor(1) { r -> Thread(r, "umbra-link") }.apply {
        removeOnCancelPolicy = true
    }
    private val links = mutableSetOf<Network>()
    private val policy = RepairBudget()
    private var pending: ScheduledFuture<*>? = null
    private var revision = 0L
    private var closed = false
    private var registered = false
    private var unhealthy = false

    private fun healthy() {
        policy.healthy()
        if (unhealthy) status(this, true)
        unhealthy = false
        schedule(90)
    }

    @Synchronized fun shouldRestart(id: Long) = current(id) && unhealthy

    @Synchronized fun start() {
        if (closed) return
        try {
            manager.registerNetworkCallback(NetworkRequest.Builder()
                .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                .addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
                .build(), this)
            registered = true
        } catch (e: RuntimeException) {
            Log.w("umbra", "Network callbacks unavailable", e)
        }
        schedule(60)
    }

    @Synchronized override fun onAvailable(network: Network) {
        if (!closed && links.add(network)) schedule(3)
    }

    @Synchronized override fun onLost(network: Network) {
        if (closed || !links.remove(network)) return
        if (links.isEmpty()) cancel() else schedule(3)
    }

    // Reuse the UI's successful checks. No extra periodic requests while the
    // app is awake. A failed check brings the next independent check forward.
    @Synchronized fun observed(ok: Boolean) {
        if (closed || (registered && links.isEmpty())) return
        if (ok) {
            healthy()
        } else if (pending?.getDelay(TimeUnit.SECONDS)?.let { it > 4 } == true) {
            schedule(4)
        }
    }

    private fun cancel() {
        revision++
        pending?.cancel(false)
        pending = null
    }

    private fun schedule(seconds: Long) {
        cancel()
        val id = revision
        pending = probes.schedule({ checkLink(id) }, seconds, TimeUnit.SECONDS)
    }

    @Synchronized private fun current(id: Long) =
        !closed && id == revision && (!registered || links.isNotEmpty()) && VpnState.phase == VpnState.Phase.CONNECTED

    private fun checkLink(id: Long) {
        if (!current(id)) return
        // Only a failed primary check needs a second, independent target.
        // Both are hosts Umbra already uses through the tunnel.
        val ok = try {
            Xraybridge.measureDelay("https://www.google.com/generate_204", 5000L) >= 0 ||
                (current(id) && Xraybridge.measureDelay("https://ipwho.is/", 5000L) >= 0)
        } catch (_: Exception) {
            // A bridge exception isn't evidence that the route is broken.
            synchronized(this) { if (current(id)) schedule(30) }
            return
        }
        synchronized(this) {
            if (!current(id)) return
            if (ok) {
                healthy()
            } else {
                val repair = policy.failed(SystemClock.elapsedRealtime())
                schedule(if (repair) 15 else policy.nextCheckSeconds())
                if (repair) {
                    unhealthy = true
                    restart(this, revision)
                } else if (unhealthy) {
                    status(this, false)
                }
            }
        }
    }

    @Synchronized fun close() {
        if (closed) return
        closed = true
        cancel()
        if (registered) try { manager.unregisterNetworkCallback(this) } catch (_: RuntimeException) {}
        probes.shutdownNow()
    }
}

/** Two failed rounds, then at most two restarts per outage. Keep checking
 * afterwards, so a real success can re-arm recovery. */
internal class RepairBudget {
    private var failures = 0
    private var attempts = 0
    private var nextAllowed = 0L

    fun healthy() {
        failures = 0
        attempts = 0
    }

    fun failed(now: Long): Boolean {
        failures++
        if (failures < 2 || attempts >= 2 || now < nextAllowed) return false
        failures = 0
        attempts++
        nextAllowed = now + 60_000
        return true
    }

    fun nextCheckSeconds(): Long = when {
        attempts >= 2 -> 60
        failures < 2 -> 4
        else -> 15
    }
}
