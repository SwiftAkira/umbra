package app.umbra.vpn

import android.app.AppOpsManager
import android.content.Context
import android.location.Criteria
import android.location.Location
import android.location.LocationManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.os.SystemClock

/** Android test providers are device-wide. Only install them for an explicit
 * request bound to this live VPN session. All provider operations run on main. */
@Suppress("DEPRECATION")
class ExitLocation(private val context: Context) {
    private val handler = Handler(Looper.getMainLooper())
    private val manager = context.getSystemService(LocationManager::class.java)
    private val providers = listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER)
    // Android may kill the process without onDestroy. Record only provider
    // names, never the exit IP or coordinates, so we can clean up on re-entry.
    private val prefs = context.getSharedPreferences("umbra.mock", Context.MODE_PRIVATE)
    private val installed = mutableSetOf<String>()
    private var session: Long? = null
    private var lat = 0.0
    private var lon = 0.0
    private val tick = Runnable { publish() }
    private val listener = VpnState.Listener { phase, _ ->
        if (phase != VpnState.Phase.CONNECTED) handler.post { stop() }
    }

    init {
        installed.addAll(providers.filter { prefs.getBoolean(it, false) })
        if (installed.isNotEmpty()) stop()
        VpnState.addListener(listener)
    }

    fun close() {
        VpnState.removeListener(listener)
        stop()
    }

    private fun selected(): Boolean {
        val ops = context.getSystemService(AppOpsManager::class.java) ?: return false
        return ops.checkOpNoThrow(AppOpsManager.OPSTR_MOCK_LOCATION,
            Process.myUid(), context.packageName) == AppOpsManager.MODE_ALLOWED
    }

    fun apply(since: Long?, latitude: Double, longitude: Double): String {
        if (since == null) return stop()
        if (since != VpnState.since || VpnState.phase != VpnState.Phase.CONNECTED) return "off"
        if (latitude !in -90.0..90.0 || longitude !in -180.0..180.0 ||
            (latitude == 0.0 && longitude == 0.0)) return stop("unavailable")
        session = since
        lat = latitude
        lon = longitude
        return publish()
    }

    private fun publish(): String {
        handler.removeCallbacks(tick)
        if (session == null || VpnState.since != session || VpnState.phase != VpnState.Phase.CONNECTED)
            return stop()
        val lm = manager ?: return stop("unavailable")
        try {
            if (!selected()) return stop("setup")
            if (Build.VERSION.SDK_INT >= 28 && !lm.isLocationEnabled) return stop("disabled")
            for (name in providers) {
                if (name !in installed) {
                    val gps = name == LocationManager.GPS_PROVIDER
                    lm.addTestProvider(name, !gps, gps, false, false, false, false, false,
                        Criteria.POWER_LOW, if (gps) Criteria.ACCURACY_FINE else Criteria.ACCURACY_COARSE)
                    installed.add(name)
                    prefs.edit().putBoolean(name, true).apply()
                    lm.setTestProviderEnabled(name, true)
                }
                lm.setTestProviderLocation(name, Location(name).apply {
                    latitude = lat
                    longitude = lon
                    accuracy = 5000f // IP geolocation is approximate, never a precise fix.
                    time = System.currentTimeMillis()
                    elapsedRealtimeNanos = SystemClock.elapsedRealtimeNanos()
                })
            }
        } catch (_: SecurityException) {
            return stop("setup")
        } catch (_: RuntimeException) {
            return stop("error")
        }
        handler.postDelayed(tick, 5000)
        return "active"
    }

    private fun stop(status: String = "off"): String {
        handler.removeCallbacks(tick)
        session = null
        lat = 0.0
        lon = 0.0
        var failed = false
        for (name in installed.toList()) {
            try {
                manager?.removeTestProvider(name)
                installed.remove(name)
            } catch (_: IllegalArgumentException) {
                installed.remove(name) // already removed by Android
            } catch (_: RuntimeException) {
                failed = true
            }
            if (name !in installed) prefs.edit().remove(name).apply()
        }
        return if (failed) "error" else status
    }
}
